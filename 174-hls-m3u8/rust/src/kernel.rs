use m3u8_rs::{
    AlternativeMediaType, ByteRange, ClosedCaptionGroupId, HDCPLevel, InstreamId, Key, KeyMethod,
    Map, MasterPlaylist, MediaPlaylist, MediaPlaylistType, Playlist, SessionDataField, Start,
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
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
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
fn fold_bool(h: u64, b: bool) -> u64 {
    mix(h, if b { 1 } else { 0 })
}

#[inline(always)]
fn fold_f32(h: u64, v: f32) -> u64 {
    let bits = if v == 0.0f32 { 0u64 } else { v.to_bits() as u64 };
    mix(h, bits)
}

#[inline(always)]
fn fold_f64(h: u64, v: f64) -> u64 {
    let bits = if v == 0.0f64 { 0u64 } else { v.to_bits() };
    mix(h, bits)
}

#[inline(always)]
fn fold_opt_f64(h: u64, opt: Option<f64>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(v) => fold_f64(mix(h, 1), v),
    }
}

#[inline(always)]
fn fold_byterange_opt(h: u64, opt: Option<&ByteRange>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(br) => fold_opt_u64(mix(mix(h, 1), br.length), br.offset),
    }
}

fn fold_key(h0: u64, k: &Key) -> u64 {
    let mut h = mix(h0, 1);
    h = match &k.method {
        KeyMethod::None => mix(h, 0),
        KeyMethod::AES128 => mix(h, 1),
        KeyMethod::SampleAES => mix(h, 2),
        KeyMethod::Other(s) => fold_str(mix(h, 3), s),
    };
    h = fold_opt_str(h, k.uri.as_deref());
    h = fold_opt_str(h, k.iv.as_deref());
    h = fold_opt_str(h, k.keyformat.as_deref());
    fold_opt_str(h, k.keyformatversions.as_deref())
}

#[inline(always)]
fn fold_key_opt(h: u64, opt: Option<&Key>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(k) => fold_key(h, k),
    }
}

#[inline(always)]
fn fold_map_opt(h: u64, opt: Option<&Map>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(m) => fold_byterange_opt(fold_str(mix(h, 1), &m.uri), m.byte_range.as_ref()),
    }
}

#[inline(always)]
fn fold_start_opt(h: u64, opt: Option<&Start>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(s) => fold_bool(fold_f64(mix(h, 1), s.time_offset), s.precise.unwrap_or(false)),
    }
}

macro_rules! fold_dt {
    ($h:expr, $dt:expr) => {{
        let dt = $dt;
        let h1 = mix($h, 1);
        let h2 = mix(h1, dt.timestamp_millis() as u64);
        mix(h2, dt.offset().local_minus_utc() as i64 as u64)
    }};
}

macro_rules! fold_dt_opt {
    ($h:expr, $opt:expr) => {{
        match $opt {
            None => mix($h, 0),
            Some(dt) => fold_dt!($h, dt),
        }
    }};
}

fn fold_master(h0: u64, pl: &MasterPlaylist) -> u64 {
    let mut h = mix(h0, 1);

    let mut h_var = FNV_OFFSET;
    for v in &pl.variants {
        h_var = fold_bool(h_var, v.is_i_frame);
        h_var = fold_str(h_var, &v.uri);
        h_var = mix(h_var, v.bandwidth);
        h_var = fold_opt_u64(h_var, v.average_bandwidth);
        h_var = fold_opt_str(h_var, v.codecs.as_deref());
        h_var = match &v.resolution {
            None => mix(h_var, 0),
            Some(r) => mix(mix(mix(h_var, 1), r.width), r.height),
        };
        h_var = fold_opt_f64(h_var, v.frame_rate);
        h_var = match &v.hdcp_level {
            None => mix(h_var, 0),
            Some(HDCPLevel::None) => mix(h_var, 1),
            Some(HDCPLevel::Type0) => mix(h_var, 2),
            Some(HDCPLevel::Type1) => mix(h_var, 3),
            Some(HDCPLevel::Other(s)) => fold_str(mix(h_var, 4), s),
        };
        h_var = fold_opt_str(h_var, v.audio.as_deref());
        h_var = fold_opt_str(h_var, v.video.as_deref());
        h_var = fold_opt_str(h_var, v.subtitles.as_deref());
        h_var = match &v.closed_captions {
            None => mix(h_var, 0),
            Some(ClosedCaptionGroupId::None) => mix(h_var, 1),
            Some(ClosedCaptionGroupId::GroupId(s)) => fold_str(mix(h_var, 2), s),
            Some(ClosedCaptionGroupId::Other(s)) => fold_str(mix(h_var, 3), s),
        };
    }

    let mut h_alt = FNV_OFFSET;
    for a in &pl.alternatives {
        h_alt = match &a.media_type {
            AlternativeMediaType::Audio => mix(h_alt, 0),
            AlternativeMediaType::Video => mix(h_alt, 1),
            AlternativeMediaType::Subtitles => mix(h_alt, 2),
            AlternativeMediaType::ClosedCaptions => mix(h_alt, 3),
            AlternativeMediaType::Other(s) => fold_str(mix(h_alt, 4), s),
        };
        h_alt = fold_opt_str(h_alt, a.uri.as_deref());
        h_alt = fold_str(h_alt, &a.group_id);
        h_alt = fold_opt_str(h_alt, a.language.as_deref());
        h_alt = fold_opt_str(h_alt, a.assoc_language.as_deref());
        h_alt = fold_str(h_alt, &a.name);
        h_alt = fold_bool(h_alt, a.default);
        h_alt = fold_bool(h_alt, a.autoselect);
        h_alt = fold_bool(h_alt, a.forced);
        h_alt = match &a.instream_id {
            None => mix(h_alt, 0),
            Some(InstreamId::CC(n)) => mix(mix(h_alt, 1), *n as u64),
            Some(InstreamId::Service(n)) => mix(mix(h_alt, 2), *n as u64),
            Some(InstreamId::Other(s)) => fold_str(mix(h_alt, 3), s),
        };
        h_alt = fold_opt_str(h_alt, a.characteristics.as_deref());
        h_alt = fold_opt_str(h_alt, a.channels.as_deref());
    }

    let mut h_sdata = FNV_OFFSET;
    for sd in &pl.session_data {
        h_sdata = fold_str(h_sdata, &sd.data_id);
        h_sdata = match &sd.field {
            SessionDataField::Value(s) => fold_str(mix(h_sdata, 1), s),
            SessionDataField::Uri(s) => fold_str(mix(h_sdata, 2), s),
        };
        h_sdata = fold_opt_str(h_sdata, sd.language.as_deref());
    }

    let mut h_skey = FNV_OFFSET;
    for sk in &pl.session_key {
        h_skey = fold_key(h_skey, &sk.0);
    }

    h = fold_opt_u64(h, pl.version.map(|v| v as u64));
    h = fold_bool(h, pl.independent_segments);
    h = fold_start_opt(h, pl.start.as_ref());
    h = mix(mix(h, pl.variants.len() as u64), h_var);
    h = mix(mix(h, pl.alternatives.len() as u64), h_alt);
    h = mix(mix(h, pl.session_data.len() as u64), h_sdata);
    mix(mix(h, pl.session_key.len() as u64), h_skey)
}

fn fold_media(h0: u64, pl: &MediaPlaylist, total_segs: &mut u64) -> u64 {
    let mut h = mix(h0, 2);
    for seg in &pl.segments {
        h = fold_str(h, &seg.uri);
        h = fold_f32(h, seg.duration);
        h = fold_opt_str(h, seg.title.as_deref());
        h = fold_byterange_opt(h, seg.byte_range.as_ref());
        h = fold_bool(h, seg.discontinuity);
        h = fold_key_opt(h, seg.key.as_ref());
        h = fold_map_opt(h, seg.map.as_ref());
        h = fold_dt_opt!(h, seg.program_date_time.as_ref());
        h = match &seg.daterange {
            None => mix(h, 0),
            Some(dr) => {
                let mut hd = mix(h, 1);
                hd = fold_str(hd, &dr.id);
                hd = fold_opt_str(hd, dr.class.as_deref());
                hd = fold_dt!(hd, &dr.start_date);
                hd = fold_dt_opt!(hd, dr.end_date.as_ref());
                hd = fold_opt_f64(hd, dr.duration);
                hd = fold_opt_f64(hd, dr.planned_duration);
                fold_bool(hd, dr.end_on_next)
            }
        };
    }

    let seg_count = pl.segments.len() as u64;
    *total_segs += seg_count;
    h = mix(h, seg_count);
    h = fold_opt_u64(h, pl.version.map(|v| v as u64));
    h = mix(h, pl.target_duration);
    h = mix(h, pl.media_sequence);
    h = mix(h, pl.discontinuity_sequence);
    h = fold_bool(h, pl.end_list);
    h = match &pl.playlist_type {
        None => mix(h, 0),
        Some(MediaPlaylistType::Event) => mix(h, 1),
        Some(MediaPlaylistType::Vod) => mix(h, 2),
        Some(MediaPlaylistType::Other(s)) => fold_str(mix(h, 3), s),
    };
    h = fold_bool(h, pl.i_frames_only);
    h = fold_bool(h, pl.independent_segments);
    fold_start_opt(h, pl.start.as_ref())
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut master_count: u64 = 0;
    let mut media_count: u64 = 0;
    let mut total_segs: u64 = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let blen = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + blen];
        pos += blen;

        h = mix(h, blen as u64);
        match m3u8_rs::parse_playlist_res(blob) {
            Ok(Playlist::MasterPlaylist(pl)) => {
                h = fold_master(h, &pl);
                master_count += 1;
            }
            Ok(Playlist::MediaPlaylist(pl)) => {
                h = fold_media(h, &pl, &mut total_segs);
                media_count += 1;
            }
            Err(_) => return REJECTED,
        }
    }

    let total = master_count + media_count;
    if total == 0 {
        return REJECTED;
    }
    h = mix(h, master_count);
    h = mix(h, media_count);
    h = mix(h, total);
    h = mix(h, total_segs);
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
