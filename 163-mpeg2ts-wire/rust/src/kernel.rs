use mpeg2ts_reader::demultiplex::{
    self, DemuxContext, FilterChangeset, FilterRequest, PacketFilter, PatPacketFilter,
    PmtPacketFilter,
};
use mpeg2ts_reader::descriptor::{self, iso_639_language::AudioType, CoreDescriptors};
use mpeg2ts_reader::packet::{self, Packet, Pid};
use mpeg2ts_reader::pes::{
    DataAlignment, ElementaryStreamConsumer, OriginalOrCopy, PesContents, PesError, PesHeader,
    PesLength, PesPacketFilter, PtsDts,
};
use mpeg2ts_reader::psi;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

fn audio_type_to_u8(t: AudioType) -> u8 {
    match t {
        AudioType::Undefined => 0,
        AudioType::CleanEffects => 1,
        AudioType::HearingImpaired => 2,
        AudioType::VisualImpairedCommentary => 3,
        AudioType::Reserved(v) => v,
    }
}

fn fold_core_descriptors<'buf, I>(mut h: u64, iter: I) -> Option<u64>
where
    I: Iterator<Item = Result<CoreDescriptors<'buf>, descriptor::DescriptorError>>,
{
    let mut count: u64 = 0;
    for res in iter {
        let desc = res.ok()?;
        match desc {
            CoreDescriptors::MaximumBitrate(br) => {
                h = mix(h, 14);
                h = mix(h, br.maximum_bitrate() as u64);
                h = mix(h, br.maximum_bits_per_second() as u64);
            }
            CoreDescriptors::AvcVideo(avc) => {
                h = mix(h, 40);
                h = mix(h, avc.profile_idc() as u64);
                h = mix(h, avc.level_idc() as u64);
                h = mix(h, u64::from(avc.avc_still_present()));
            }
            CoreDescriptors::ISO639Language(lang_desc) => {
                h = mix(h, 10);
                for lres in lang_desc.languages() {
                    let lang = lres.ok()?;
                    let code = lang.code();
                    h = fold_bytes(h, code.as_bytes());
                    h = mix(h, audio_type_to_u8(lang.audio_type()) as u64);
                }
            }
            CoreDescriptors::HevcVideo(u) | CoreDescriptors::UserPrivate(u) => {
                h = mix(h, u.tag as u64);
                h = mix(h, u.payload.len() as u64);
                h = fold_bytes(h, u.payload);
            }
            _ => return None,
        }
        count += 1;
    }
    Some(mix(h, count))
}

struct BenchDemuxContext {
    changeset: FilterChangeset<BenchFilterSwitch>,
    h: u64,
    pkt_count: u64,
    pat_programs: u64,
    pmt_streams: u64,
    pcr_count: u64,
    pes_packets: u64,
    pts_count: u64,
    dts_count: u64,
    null_packets: u64,
    es_bytes: u64,
    continuity_errors: u64,
    had_error: bool,
}

impl BenchDemuxContext {
    fn new() -> Self {
        Self {
            changeset: FilterChangeset::default(),
            h: FNV_OFFSET,
            pkt_count: 0,
            pat_programs: 0,
            pmt_streams: 0,
            pcr_count: 0,
            pes_packets: 0,
            pts_count: 0,
            dts_count: 0,
            null_packets: 0,
            es_bytes: 0,
            continuity_errors: 0,
            had_error: false,
        }
    }

    #[inline(always)]
    fn fold_packet_header(&mut self, pk: &Packet<'_>) {
        self.pkt_count += 1;
        let ac = pk.adaptation_control();
        let afc = (u64::from(ac.has_adaptation_field()) << 1) | u64::from(ac.has_payload());
        let mut h = self.h;
        h = mix(h, u16::from(pk.pid()) as u64);
        h = mix(h, u64::from(pk.payload_unit_start_indicator()));
        h = mix(h, u64::from(pk.transport_priority()));
        h = mix(h, pk.continuity_counter().count() as u64);
        h = mix(h, afc);

        if let Some(af) = pk.adaptation_field() {
            h = mix(h, 1);
            h = mix(h, u64::from(af.discontinuity_indicator()));
            h = mix(h, u64::from(af.random_access_indicator()));
            h = mix(h, af.elementary_stream_priority_indicator() as u64);
            match af.pcr() {
                Ok(pcr) => {
                    h = mix(h, 1);
                    h = mix(h, pcr.base());
                    h = mix(h, pcr.extension() as u64);
                    h = mix(h, u64::from(pcr));
                    self.pcr_count += 1;
                }
                Err(packet::AdaptationFieldError::FieldNotPresent) => {
                    h = mix(h, 0);
                }
                Err(_) => {
                    self.had_error = true;
                }
            }
            match af.opcr() {
                Ok(opcr) => {
                    h = mix(h, 1);
                    h = mix(h, opcr.base());
                    h = mix(h, opcr.extension() as u64);
                }
                Err(packet::AdaptationFieldError::FieldNotPresent) => {
                    h = mix(h, 0);
                }
                Err(_) => {
                    self.had_error = true;
                }
            }
            match af.splice_countdown() {
                Ok(sc) => {
                    h = mix(h, 1);
                    h = mix(h, sc as u64);
                }
                Err(packet::AdaptationFieldError::FieldNotPresent) => {
                    h = mix(h, 0);
                }
                Err(_) => {
                    self.had_error = true;
                }
            }
            match af.transport_private_data() {
                Ok(pd) => {
                    h = mix(h, 1);
                    h = mix(h, pd.len() as u64);
                    h = fold_bytes(h, pd);
                }
                Err(packet::AdaptationFieldError::FieldNotPresent) => {
                    h = mix(h, 0);
                }
                Err(_) => {
                    self.had_error = true;
                }
            }
        } else {
            h = mix(h, 0);
        }
        self.h = h;
    }
}

struct TrackedPatFilter {
    inner: PatPacketFilter<BenchDemuxContext>,
}

impl PacketFilter for TrackedPatFilter {
    type Ctx = BenchDemuxContext;

    #[inline(always)]
    fn consume(&mut self, ctx: &mut BenchDemuxContext, pk: &Packet<'_>) {
        ctx.fold_packet_header(pk);
        self.inner.consume(ctx, pk);
    }
}

struct TrackedPmtFilter {
    inner: PmtPacketFilter<BenchDemuxContext>,
}

impl PacketFilter for TrackedPmtFilter {
    type Ctx = BenchDemuxContext;

    #[inline(always)]
    fn consume(&mut self, ctx: &mut BenchDemuxContext, pk: &Packet<'_>) {
        ctx.fold_packet_header(pk);
        self.inner.consume(ctx, pk);
    }
}

struct BenchEsConsumer {
    pid: Pid,
}

impl ElementaryStreamConsumer<BenchDemuxContext> for BenchEsConsumer {
    fn start_stream(&mut self, ctx: &mut BenchDemuxContext) {
        let mut h = ctx.h;
        h = mix(h, 0x3001);
        h = mix(h, u16::from(self.pid) as u64);
        ctx.h = h;
    }

    fn begin_packet(&mut self, ctx: &mut BenchDemuxContext, header: PesHeader<'_>) {
        ctx.pes_packets += 1;
        let pes_len = match header.pes_packet_length() {
            PesLength::Unbounded => 0u64,
            PesLength::Bounded(n) => n.get() as u64,
        };
        let mut h = ctx.h;
        h = mix(h, 0x3002);
        h = mix(h, u16::from(self.pid) as u64);
        h = mix(h, pes_len);

        match header.contents() {
            PesContents::Parsed(Some(parsed)) => {
                h = mix(h, 1);
                h = mix(h, parsed.pes_priority() as u64);
                h = mix(
                    h,
                    u64::from(parsed.data_alignment_indicator() == DataAlignment::Aligned),
                );
                h = mix(
                    h,
                    u64::from(parsed.original_or_copy() == OriginalOrCopy::Original),
                );
                match parsed.pts_dts() {
                    Ok(PtsDts::PtsOnly(Ok(pts))) => {
                        h = mix(h, 2);
                        h = mix(h, pts.value());
                        ctx.pts_count += 1;
                    }
                    Ok(PtsDts::Both {
                        pts: Ok(pts),
                        dts: Ok(dts),
                    }) => {
                        h = mix(h, 3);
                        h = mix(h, pts.value());
                        h = mix(h, dts.value());
                        ctx.pts_count += 1;
                        ctx.dts_count += 1;
                    }
                    Err(PesError::FieldNotPresent) => {
                        h = mix(h, 0);
                    }
                    _ => {
                        ctx.had_error = true;
                    }
                }
                match parsed.escr() {
                    Ok(escr) => {
                        h = mix(h, 1);
                        h = mix(h, escr.base());
                        h = mix(h, escr.extension() as u64);
                    }
                    Err(PesError::FieldNotPresent) => {
                        h = mix(h, 0);
                    }
                    Err(_) => {
                        ctx.had_error = true;
                    }
                }
                match parsed.es_rate() {
                    Ok(rate) => {
                        h = mix(h, 1);
                        h = mix(h, u32::from(rate) as u64);
                    }
                    Err(PesError::FieldNotPresent) => {
                        h = mix(h, 0);
                    }
                    Err(_) => {
                        ctx.had_error = true;
                    }
                }
                let payload = parsed.payload();
                h = mix(h, payload.len() as u64);
                h = fold_bytes(h, payload);
                ctx.es_bytes += payload.len() as u64;
            }
            PesContents::Payload(payload) => {
                h = mix(h, 2);
                h = mix(h, payload.len() as u64);
                h = fold_bytes(h, payload);
                ctx.es_bytes += payload.len() as u64;
            }
            PesContents::Parsed(None) => {
                ctx.had_error = true;
            }
        }
        ctx.h = h;
    }

    fn continue_packet(&mut self, ctx: &mut BenchDemuxContext, data: &[u8]) {
        let mut h = ctx.h;
        h = mix(h, 0x3003);
        h = mix(h, u16::from(self.pid) as u64);
        h = mix(h, data.len() as u64);
        h = fold_bytes(h, data);
        ctx.h = h;
        ctx.es_bytes += data.len() as u64;
    }

    fn end_packet(&mut self, _ctx: &mut BenchDemuxContext) {}

    fn continuity_error(&mut self, ctx: &mut BenchDemuxContext) {
        ctx.continuity_errors += 1;
    }
}

struct TrackedPesFilter {
    inner: PesPacketFilter<BenchDemuxContext, BenchEsConsumer>,
}

impl PacketFilter for TrackedPesFilter {
    type Ctx = BenchDemuxContext;

    #[inline(always)]
    fn consume(&mut self, ctx: &mut BenchDemuxContext, pk: &Packet<'_>) {
        ctx.fold_packet_header(pk);
        self.inner.consume(ctx, pk);
    }
}

struct TrackedNullFilter;

impl PacketFilter for TrackedNullFilter {
    type Ctx = BenchDemuxContext;

    #[inline(always)]
    fn consume(&mut self, ctx: &mut BenchDemuxContext, pk: &Packet<'_>) {
        ctx.fold_packet_header(pk);
        if pk.pid() == mpeg2ts_reader::STUFFING_PID {
            ctx.null_packets += 1;
        }
    }
}

enum BenchFilterSwitch {
    Pat(TrackedPatFilter),
    Pmt(TrackedPmtFilter),
    Pes(TrackedPesFilter),
    Null(TrackedNullFilter),
}

impl PacketFilter for BenchFilterSwitch {
    type Ctx = BenchDemuxContext;

    #[inline(always)]
    fn consume(&mut self, ctx: &mut BenchDemuxContext, pk: &Packet<'_>) {
        match self {
            BenchFilterSwitch::Pat(f) => f.consume(ctx, pk),
            BenchFilterSwitch::Pmt(f) => f.consume(ctx, pk),
            BenchFilterSwitch::Pes(f) => f.consume(ctx, pk),
            BenchFilterSwitch::Null(f) => f.consume(ctx, pk),
        }
    }
}

impl DemuxContext for BenchDemuxContext {
    type F = BenchFilterSwitch;

    fn filter_changeset(&mut self) -> &mut FilterChangeset<Self::F> {
        &mut self.changeset
    }

    fn construct(&mut self, req: FilterRequest<'_, '_>) -> Self::F {
        match req {
            FilterRequest::ByPid(psi::pat::PAT_PID) => BenchFilterSwitch::Pat(TrackedPatFilter {
                inner: PatPacketFilter::default(),
            }),
            FilterRequest::Pmt {
                pid,
                program_number,
            } => {
                let mut h = self.h;
                h = mix(h, 0x1001);
                h = mix(h, program_number as u64);
                h = mix(h, u16::from(pid) as u64);
                self.h = h;
                self.pat_programs += 1;
                BenchFilterSwitch::Pmt(TrackedPmtFilter {
                    inner: PmtPacketFilter::new(pid, program_number),
                })
            }
            FilterRequest::Nit { pid } => {
                let mut h = self.h;
                h = mix(h, 0x1002);
                h = mix(h, u16::from(pid) as u64);
                self.h = h;
                BenchFilterSwitch::Null(TrackedNullFilter)
            }
            FilterRequest::ByStream {
                program_pid,
                stream_type,
                pmt,
                stream_info,
            } => {
                let mut h = self.h;
                h = mix(h, 0x2001);
                h = mix(h, u16::from(program_pid) as u64);
                h = mix(h, u16::from(pmt.pcr_pid()) as u64);
                h = mix(h, u8::from(stream_type) as u64);
                h = mix(h, u16::from(stream_info.elementary_pid()) as u64);
                match fold_core_descriptors(h, pmt.descriptors::<CoreDescriptors<'_>>()) {
                    Some(v) => h = v,
                    None => self.had_error = true,
                }
                match fold_core_descriptors(h, stream_info.descriptors::<CoreDescriptors<'_>>()) {
                    Some(v) => h = v,
                    None => self.had_error = true,
                }
                self.h = h;
                self.pmt_streams += 1;
                BenchFilterSwitch::Pes(TrackedPesFilter {
                    inner: PesPacketFilter::new(BenchEsConsumer {
                        pid: stream_info.elementary_pid(),
                    }),
                })
            }
            FilterRequest::ByPid(_) => BenchFilterSwitch::Null(TrackedNullFilter),
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < Packet::SIZE || (data.len() % Packet::SIZE) != 0 {
        return REJECTED;
    }
    let expected_pkts = (data.len() / Packet::SIZE) as u64;
    let mut ctx = BenchDemuxContext::new();
    let mut demux = demultiplex::Demultiplex::new(&mut ctx);
    demux.push(&mut ctx, data);

    if ctx.had_error
        || ctx.pkt_count != expected_pkts
        || ctx.pat_programs == 0
        || ctx.pmt_streams == 0
        || ctx.pes_packets == 0
        || ctx.continuity_errors != 0
    {
        return REJECTED;
    }

    let mut h = ctx.h;
    h = mix(h, ctx.pkt_count);
    h = mix(h, ctx.pat_programs);
    h = mix(h, ctx.pmt_streams);
    h = mix(h, ctx.pcr_count);
    h = mix(h, ctx.pes_packets);
    h = mix(h, ctx.pts_count);
    h = mix(h, ctx.dts_count);
    h = mix(h, ctx.null_packets);
    h = mix(h, ctx.es_bytes);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}
