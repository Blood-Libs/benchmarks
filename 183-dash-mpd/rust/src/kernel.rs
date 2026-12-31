use std::time::Duration;

use dash_mpd_core::{
    BaseURL, ContentProtection, Initialization, MPD, SegmentBase, SegmentList, SegmentTemplate,
    XsDatetime,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &x in b {
        h = (h ^ (x as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(s) => fold_str(mix(h, 1), s),
    }
}

#[inline(always)]
fn fold_opt_u64(h: u64, opt: Option<u64>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(v) => mix(mix(h, 1), v),
    }
}

#[inline(always)]
fn fold_opt_i64(h: u64, opt: Option<i64>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(v) => mix(mix(h, 1), v as u64),
    }
}

#[inline(always)]
fn fold_opt_bool(h: u64, opt: Option<bool>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(v) => mix(mix(h, 1), if v { 1 } else { 0 }),
    }
}

#[inline(always)]
fn fold_opt_f64(h: u64, opt: Option<f64>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(v) => {
            let bits = if v == 0.0 { 0u64 } else { v.to_bits() };
            mix(mix(h, 1), bits)
        }
    }
}

#[inline(always)]
fn fold_opt_dur(h: u64, opt: Option<Duration>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(d) => mix(mix(mix(h, 1), d.as_secs()), d.subsec_nanos() as u64),
    }
}

#[inline(always)]
fn fold_opt_dt(h: u64, opt: Option<XsDatetime>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(dt) => mix(
            mix(mix(h, 1), dt.timestamp() as u64),
            dt.timestamp_subsec_nanos() as u64,
        ),
    }
}

fn fold_base_urls(mut h: u64, list: &[BaseURL]) -> u64 {
    h = mix(h, list.len() as u64);
    for bu in list {
        h = fold_str(h, &bu.base);
        h = fold_opt_str(h, bu.serviceLocation.as_deref());
    }
    h
}

fn fold_content_protections(mut h: u64, list: &[ContentProtection]) -> u64 {
    h = mix(h, list.len() as u64);
    for cp in list {
        h = fold_str(h, &cp.schemeIdUri);
        h = fold_opt_str(h, cp.value.as_deref());
        h = fold_opt_str(h, cp.default_KID.as_deref());
        h = mix(h, cp.cenc_pssh.len() as u64);
        for p in &cp.cenc_pssh {
            h = fold_str(h, p.content.as_deref().unwrap_or(""));
        }
        h = fold_opt_str(h, cp.msprpro.as_ref().and_then(|m| m.content.as_deref()));
    }
    h
}

fn fold_init_opt(mut h: u64, opt: Option<&Initialization>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(init) => {
            h = mix(h, 1);
            h = fold_opt_str(h, init.sourceURL.as_deref());
            fold_opt_str(h, init.range.as_deref())
        }
    }
}

fn fold_segment_base_opt(mut h: u64, opt: Option<&SegmentBase>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(sb) => {
            h = mix(h, 1);
            h = fold_opt_u64(h, sb.timescale);
            h = fold_opt_u64(h, sb.presentationTimeOffset);
            h = fold_opt_str(h, sb.indexRange.as_deref());
            h = fold_opt_bool(h, sb.indexRangeExact);
            fold_init_opt(h, sb.Initialization.as_ref())
        }
    }
}

fn fold_segment_list_opt(mut h: u64, opt: Option<&SegmentList>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(sl) => {
            h = mix(h, 1);
            h = fold_opt_u64(h, sl.timescale);
            h = fold_opt_u64(h, sl.duration);
            h = fold_init_opt(h, sl.Initialization.as_ref());
            h = mix(h, sl.segment_urls.len() as u64);
            for su in &sl.segment_urls {
                h = fold_opt_str(h, su.media.as_deref());
                h = fold_opt_str(h, su.mediaRange.as_deref());
                h = fold_opt_str(h, su.index.as_deref());
                h = fold_opt_str(h, su.indexRange.as_deref());
            }
            h
        }
    }
}

fn fold_segment_template_opt(mut h: u64, opt: Option<&SegmentTemplate>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(st) => {
            h = mix(h, 1);
            h = fold_opt_u64(h, st.timescale);
            h = fold_opt_f64(h, st.duration);
            h = fold_opt_u64(h, st.startNumber);
            h = fold_opt_u64(h, st.presentationTimeOffset);
            h = fold_opt_str(h, st.initialization.as_deref());
            h = fold_opt_str(h, st.media.as_deref());
            match st.SegmentTimeline.as_ref() {
                None => mix(h, 0),
                Some(tl) => {
                    h = mix(mix(h, 1), tl.segments.len() as u64);
                    for s in &tl.segments {
                        h = fold_opt_u64(h, s.t);
                        h = mix(h, s.d);
                        h = fold_opt_i64(h, s.r);
                    }
                    h
                }
            }
        }
    }
}

fn fold_mpd(mut h: u64, mpd: &MPD) -> Option<u64> {
    h = fold_opt_str(h, mpd.id.as_deref());
    let type_tag = match mpd.mpdtype.as_deref() {
        None => 0u64,
        Some("static") => 1u64,
        Some("dynamic") => 2u64,
        Some(_) => return None,
    };
    h = mix(h, type_tag);
    h = fold_opt_str(h, mpd.profiles.as_deref());
    h = fold_opt_dur(h, mpd.mediaPresentationDuration);
    h = fold_opt_dur(h, mpd.minBufferTime);
    h = fold_opt_dur(h, mpd.minimumUpdatePeriod);
    h = fold_opt_dur(h, mpd.timeShiftBufferDepth);
    h = fold_opt_dur(h, mpd.suggestedPresentationDelay);
    h = fold_opt_dur(h, mpd.maxSegmentDuration);
    h = fold_opt_dt(h, mpd.availabilityStartTime);
    h = fold_opt_dt(h, mpd.publishTime);

    h = fold_base_urls(h, &mpd.base_url);
    h = mix(h, mpd.locations.len() as u64);
    for loc in &mpd.locations {
        h = fold_str(h, &loc.url);
    }

    h = mix(h, mpd.ProgramInformation.len() as u64);
    for pi in &mpd.ProgramInformation {
        h = fold_opt_str(h, pi.lang.as_deref());
        h = fold_opt_str(h, pi.Title.as_ref().and_then(|t| t.content.as_deref()));
        h = fold_opt_str(h, pi.Source.as_ref().and_then(|s| s.content.as_deref()));
        h = fold_opt_str(h, pi.Copyright.as_ref().and_then(|c| c.content.as_deref()));
    }

    h = mix(h, mpd.UTCTiming.len() as u64);
    for u in &mpd.UTCTiming {
        h = fold_str(h, &u.schemeIdUri);
        h = fold_opt_str(h, u.value.as_deref());
    }

    h = mix(h, mpd.periods.len() as u64);
    for p in &mpd.periods {
        h = fold_opt_str(h, p.id.as_deref());
        h = fold_opt_dur(h, p.start);
        h = fold_opt_dur(h, p.duration);
        h = fold_opt_bool(h, p.bitstreamSwitching);
        h = fold_base_urls(h, &p.BaseURL);
        h = fold_segment_template_opt(h, p.SegmentTemplate.as_ref());
        h = fold_segment_base_opt(h, p.SegmentBase.as_ref());
        h = fold_segment_list_opt(h, p.SegmentList.as_ref());

        h = mix(h, p.event_streams.len() as u64);
        for es in &p.event_streams {
            h = fold_str(h, &es.schemeIdUri);
            h = fold_opt_str(h, es.value.as_deref());
            h = fold_opt_u64(h, es.timescale);
            h = mix(h, es.event.len() as u64);
            for ev in &es.event {
                h = fold_opt_str(h, ev.id.as_deref());
                h = mix(h, ev.presentationTime.unwrap_or(0));
                h = fold_opt_u64(h, ev.duration);
                h = fold_opt_str(h, ev.messageData.as_deref());
                h = fold_opt_str(h, ev.content.as_deref());
            }
        }

        h = mix(h, p.adaptations.len() as u64);
        for a in &p.adaptations {
            h = fold_opt_str(h, a.id.as_deref());
            h = fold_opt_str(h, a.mimeType.as_deref());
            h = fold_opt_str(h, a.contentType.as_deref());
            h = fold_opt_str(h, a.lang.as_deref());
            h = fold_opt_str(h, a.codecs.as_deref());
            h = fold_opt_str(h, a.par.as_deref());
            h = fold_opt_str(h, a.frameRate.as_deref());
            h = fold_opt_u64(h, a.minBandwidth);
            h = fold_opt_u64(h, a.maxBandwidth);
            h = fold_opt_u64(h, a.minWidth);
            h = fold_opt_u64(h, a.maxWidth);
            h = fold_opt_u64(h, a.minHeight);
            h = fold_opt_u64(h, a.maxHeight);
            h = fold_opt_bool(h, a.segmentAlignment);
            h = fold_opt_bool(h, a.subsegmentAlignment);
            h = fold_opt_u64(h, a.startWithSAP);

            h = fold_content_protections(h, &a.ContentProtection);
            h = mix(h, a.Role.len() as u64);
            for d in &a.Role {
                h = fold_str(h, &d.schemeIdUri);
                h = fold_opt_str(h, d.value.as_deref());
            }
            h = mix(h, a.Accessibility.len() as u64);
            for d in &a.Accessibility {
                h = fold_str(h, &d.schemeIdUri);
                h = fold_opt_str(h, d.value.as_deref());
            }
            h = mix(h, a.AudioChannelConfiguration.len() as u64);
            for d in &a.AudioChannelConfiguration {
                h = fold_str(h, &d.schemeIdUri);
                h = fold_opt_str(h, d.value.as_deref());
            }
            h = fold_segment_template_opt(h, a.SegmentTemplate.as_ref());
            h = fold_segment_base_opt(h, a.SegmentBase.as_ref());
            h = fold_segment_list_opt(h, a.SegmentList.as_ref());

            h = mix(h, a.representations.len() as u64);
            for r in &a.representations {
                h = fold_opt_str(h, r.id.as_deref());
                h = fold_opt_u64(h, r.bandwidth);
                h = fold_opt_u64(h, r.width);
                h = fold_opt_u64(h, r.height);
                h = fold_opt_str(h, r.frameRate.as_deref());
                h = fold_opt_str(h, r.sar.as_deref());
                h = fold_opt_str(h, r.codecs.as_deref());
                h = fold_opt_str(h, r.mimeType.as_deref());
                h = fold_opt_str(h, r.audioSamplingRate.as_deref());
                h = fold_opt_u64(h, r.startWithSAP);
                h = fold_base_urls(h, &r.BaseURL);
                h = mix(h, r.AudioChannelConfiguration.len() as u64);
                for d in &r.AudioChannelConfiguration {
                    h = fold_str(h, &d.schemeIdUri);
                    h = fold_opt_str(h, d.value.as_deref());
                }
                h = fold_content_protections(h, &r.ContentProtection);
                h = fold_segment_base_opt(h, r.SegmentBase.as_ref());
                h = fold_segment_list_opt(h, r.SegmentList.as_ref());
                h = fold_segment_template_opt(h, r.SegmentTemplate.as_ref());
            }
        }
    }
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let n_docs = u32::from_be_bytes([data[0], data[1], data[2], data[3]]) as usize;
    if n_docs == 0 {
        return REJECTED;
    }
    let mut pos = 4usize;
    let mut h = mix(FNV_OFFSET, n_docs as u64);
    for _ in 0..n_docs {
        if n - pos < 4 {
            return REJECTED;
        }
        let dlen = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if dlen == 0 || dlen > n - pos {
            return REJECTED;
        }
        let xml_bytes = &data[pos..pos + dlen];
        pos += dlen;
        let xml_str = match std::str::from_utf8(xml_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let mpd = match dash_mpd_core::parse(xml_str) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };
        h = mix(h, dlen as u64);
        h = match fold_mpd(h, &mpd) {
            Some(v) => v,
            None => return REJECTED,
        };
    }
    if pos != n {
        return REJECTED;
    }
    h = mix(h, n_docs as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
