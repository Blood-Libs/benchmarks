use rtcp_types::prelude::*;
use rtcp_types::{
    Compound, FciFeedbackPacketType, Fir, Nack, Packet, Pli, ReportBlock, RtcpParseError,
};
use rtp_types::extension::ExtensionBlock;
use rtp_types::prelude::*;
use rtp_types::{RtpPacket, RtpSingleByteExtension, RtpTwoByteExtension};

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

/// Zero-copy REMB (`PT=206`, `FMT=15`, `"REMB"`) FCI parser implementing `rtcp_types::FciParser`.
struct Remb<'a> {
    bitrate: u64,
    ssrc_count: u8,
    ssrc_bytes: &'a [u8],
}

impl<'a> Remb<'a> {
    #[inline]
    fn ssrcs(&self) -> impl Iterator<Item = u32> + '_ {
        self.ssrc_bytes
            .chunks_exact(4)
            .map(|c| u32::from_be_bytes([c[0], c[1], c[2], c[3]]))
    }
}

impl<'a> FciParser<'a> for Remb<'a> {
    const PACKET_TYPE: FciFeedbackPacketType = FciFeedbackPacketType::PAYLOAD;
    const FCI_FORMAT: u8 = 15;

    fn parse(data: &'a [u8]) -> Result<Self, RtcpParseError> {
        if data.len() < 8 {
            return Err(RtcpParseError::Truncated {
                expected: 8,
                actual: data.len(),
            });
        }
        if &data[0..4] != b"REMB" {
            return Err(RtcpParseError::WrongImplementation);
        }
        let ssrc_count = data[4];
        let need = 8 + (ssrc_count as usize) * 4;
        if data.len() < need {
            return Err(RtcpParseError::Truncated {
                expected: need,
                actual: data.len(),
            });
        }
        let b5 = data[5];
        let exp = (b5 >> 2) as u32;
        let mantissa =
            (((b5 & 0x03) as u64) << 16) | ((data[6] as u64) << 8) | (data[7] as u64);
        let bitrate = if mantissa == 0 {
            0
        } else if exp >= 64 || mantissa > (u64::MAX >> exp) {
            return Err(RtcpParseError::WrongImplementation);
        } else {
            mantissa << exp
        };
        Ok(Self {
            bitrate,
            ssrc_count,
            ssrc_bytes: &data[8..need],
        })
    }
}

#[inline(always)]
fn fold_report_block(mut h: u64, rb: &ReportBlock<'_>) -> u64 {
    h = mix(h, rb.ssrc() as u64);
    h = mix(h, rb.fraction_lost() as u64);
    h = mix(h, rb.cumulative_lost() as u64);
    h = mix(h, rb.extended_sequence_number() as u64);
    h = mix(h, rb.interarrival_jitter() as u64);
    h = mix(h, rb.last_sender_report_timestamp() as u64);
    mix(h, rb.delay_since_last_sender_report_timestamp() as u64)
}

#[inline]
fn fold_ext(mut h: u64, id: u8, ed: &[u8]) -> Result<u64, ()> {
    h = mix(h, id as u64);
    h = mix(h, ed.len() as u64);
    h = fold_bytes(h, ed);
    if id == 1 && ed.len() == 1 {
        let b = ed[0];
        h = mix(h, ((b & 0x80) != 0) as u64);
        h = mix(h, (b & 0x7f) as u64);
    } else if id == 2 && ed.len() == 3 {
        let ts = ((ed[0] as u64) << 16) | ((ed[1] as u64) << 8) | (ed[2] as u64);
        h = mix(h, ts);
    } else if id == 3 && ed.len() == 2 {
        let seq = u16::from_be_bytes([ed[0], ed[1]]) as u64;
        h = mix(h, seq);
    } else if id == 5 {
        if ed.is_empty() || ed.len() > 255 || !ed.iter().all(|&c| (0x21..=0x7e).contains(&c)) {
            return Err(());
        }
        h = mix(h, ed.len() as u64);
    }
    Ok(h)
}

#[inline]
fn fold_rtp_packet(mut h: u64, pkt: &[u8]) -> Result<u64, ()> {
    let rtp = RtpPacket::parse(pkt).map_err(|_| ())?;
    h = mix(h, 0x5254_5001);
    h = mix(h, rtp.version() as u64);
    h = mix(h, rtp.padding().unwrap_or(0) as u64);
    h = mix(h, rtp.marker_bit() as u64);
    h = mix(h, rtp.payload_type() as u64);
    h = mix(h, rtp.sequence_number() as u64);
    h = mix(h, rtp.timestamp() as u64);
    h = mix(h, rtp.ssrc() as u64);
    h = mix(h, rtp.n_csrcs() as u64);
    for csrc in rtp.csrc() {
        h = mix(h, csrc as u64);
    }

    if let Some(ext_res) = rtp.extension::<ExtensionBlock>() {
        let ext_block = ext_res.map_err(|_| ())?;
        let profile = ext_block.extension_id();
        h = mix(h, profile as u64);
        let mut ext_count: u64 = 0;
        if profile == 0xbede {
            let one = ext_block.try_as::<RtpSingleByteExtension>().map_err(|_| ())?;
            for (id, ed) in one.iter() {
                h = fold_ext(h, id, ed)?;
                ext_count += 1;
            }
        } else if (profile & 0xfff0) == 0x1000 {
            let two = ext_block.try_as::<RtpTwoByteExtension>().map_err(|_| ())?;
            for (id, ed) in two.iter() {
                h = fold_ext(h, id, ed)?;
                ext_count += 1;
            }
        } else {
            return Err(());
        }
        h = mix(h, ext_count);
    }

    let payload = rtp.payload();
    let plen = payload.len();
    h = mix(h, plen as u64);
    if plen > 0 {
        h = mix(h, payload[0] as u64);
        h = mix(h, payload[plen >> 1] as u64);
        h = mix(h, payload[plen - 1] as u64);
    }
    Ok(h)
}

#[inline]
fn fold_rtcp_compound(mut h: u64, pkt: &[u8]) -> Result<u64, ()> {
    h = mix(h, 0x5254_4350);
    let compound = Compound::parse(pkt).map_err(|_| ())?;
    let mut sub_count: u64 = 0;
    for sub_res in compound {
        let sub = sub_res.map_err(|_| ())?;
        match sub {
            Packet::Sr(sr) => {
                h = mix(h, 200);
                h = mix(h, sr.ssrc() as u64);
                h = mix(h, sr.ntp_timestamp());
                h = mix(h, sr.rtp_timestamp() as u64);
                h = mix(h, sr.packet_count() as u64);
                h = mix(h, sr.octet_count() as u64);
                h = mix(h, sr.n_reports() as u64);
                for rb in sr.report_blocks() {
                    h = fold_report_block(h, &rb);
                }
            }
            Packet::Rr(rr) => {
                h = mix(h, 201);
                h = mix(h, rr.ssrc() as u64);
                h = mix(h, rr.n_reports() as u64);
                for rb in rr.report_blocks() {
                    h = fold_report_block(h, &rb);
                }
            }
            Packet::Sdes(sdes) => {
                h = mix(h, 202);
                h = mix(h, sdes.count() as u64);
                for chunk in sdes.chunks() {
                    h = mix(h, chunk.ssrc() as u64);
                    let mut ic: u64 = 0;
                    for item in chunk.items() {
                        let val = item.value();
                        h = mix(h, item.type_() as u64);
                        h = mix(h, val.len() as u64);
                        h = fold_bytes(h, val);
                        ic += 1;
                    }
                    h = mix(h, ic);
                }
            }
            Packet::Bye(bye) => {
                h = mix(h, 203);
                h = mix(h, bye.count() as u64);
                for ssrc in bye.ssrcs() {
                    h = mix(h, ssrc as u64);
                }
                h = mix(h, bye.padding().unwrap_or(0) as u64);
                if let Some(reason) = bye.reason() {
                    h = mix(h, 1);
                    h = mix(h, reason.len() as u64);
                    h = fold_bytes(h, reason);
                } else {
                    h = mix(h, 0);
                }
            }
            Packet::TransportFeedback(tf) if tf.subtype() == 1 => {
                let nack = tf.parse_fci::<Nack>().map_err(|_| ())?;
                h = mix(h, 205);
                h = mix(h, 1);
                h = mix(h, tf.sender_ssrc() as u64);
                h = mix(h, tf.media_ssrc() as u64);
                let mut ncnt: u64 = 0;
                for seq in nack.entries() {
                    h = mix(h, seq as u64);
                    ncnt += 1;
                }
                h = mix(h, ncnt);
            }
            Packet::PayloadFeedback(pf) if pf.subtype() == 1 => {
                let _pli = pf.parse_fci::<Pli>().map_err(|_| ())?;
                h = mix(h, 206);
                h = mix(h, 1);
                h = mix(h, pf.sender_ssrc() as u64);
                h = mix(h, pf.media_ssrc() as u64);
            }
            Packet::PayloadFeedback(pf) if pf.subtype() == 4 => {
                let fir = pf.parse_fci::<Fir>().map_err(|_| ())?;
                h = mix(h, 206);
                h = mix(h, 4);
                h = mix(h, pf.sender_ssrc() as u64);
                h = mix(h, pf.media_ssrc() as u64);
                let mut fcnt: u64 = 0;
                for entry in fir.entries() {
                    h = mix(h, entry.ssrc() as u64);
                    h = mix(h, entry.sequence() as u64);
                    fcnt += 1;
                }
                h = mix(h, fcnt);
            }
            Packet::PayloadFeedback(pf) if pf.subtype() == 15 => {
                if pf.media_ssrc() != 0 {
                    return Err(());
                }
                let remb = pf.parse_fci::<Remb>().map_err(|_| ())?;
                h = mix(h, 206);
                h = mix(h, 15);
                h = mix(h, pf.sender_ssrc() as u64);
                h = mix(h, remb.bitrate);
                h = mix(h, remb.ssrc_count as u64);
                for ssrc in remb.ssrcs() {
                    h = mix(h, ssrc as u64);
                }
            }
            _ => return Err(()),
        }
        sub_count += 1;
    }
    if sub_count == 0 {
        return Err(());
    }
    Ok(mix(h, sub_count))
}

#[inline(always)]
fn is_rtcp(pkt: &[u8]) -> bool {
    pkt.len() >= 2 && (pkt[0] >> 6) == 2 && (192..=223).contains(&pkt[1])
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut rtp_count: u64 = 0;
    let mut rtcp_count: u64 = 0;
    let mut h: u64 = FNV_OFFSET;

    while pos < n {
        if n - pos < 2 {
            return REJECTED;
        }
        let flen = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if flen < 2 || n - pos < flen {
            return REJECTED;
        }
        let pkt = &data[pos..pos + flen];
        pos += flen;

        if is_rtcp(pkt) {
            match fold_rtcp_compound(h, pkt) {
                Ok(nh) => h = nh,
                Err(()) => return REJECTED,
            }
            rtcp_count += 1;
        } else {
            match fold_rtp_packet(h, pkt) {
                Ok(nh) => h = nh,
                Err(()) => return REJECTED,
            }
            rtp_count += 1;
        }
    }

    if rtp_count + rtcp_count == 0 {
        return REJECTED;
    }
    h = mix(h, rtp_count);
    h = mix(h, rtcp_count);
    mix(h, rtp_count + rtcp_count)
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
