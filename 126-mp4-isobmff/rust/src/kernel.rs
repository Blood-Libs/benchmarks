use std::io::Cursor;

use mp4::{MediaType, Mp4Reader};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn media_type_code(mt: MediaType) -> u64 {
    match mt {
        MediaType::H264 => 1,
        MediaType::H265 => 2,
        MediaType::VP9 => 3,
        MediaType::AAC => 5,
        MediaType::TTXT => 7,
    }
}

#[inline(always)]
fn fold_sample(mut h: u64, sample: &mp4::Mp4Sample) -> u64 {
    h = mix(h, sample.start_time);
    h = mix(h, sample.duration as u64);
    h = mix(h, (sample.rendering_offset as u32) as u64);
    h = mix(h, if sample.is_sync { 1 } else { 0 });
    let blen = sample.bytes.len();
    h = mix(h, blen as u64);
    if blen > 0 {
        let b = sample.bytes.as_ref();
        h = mix(h, b[0] as u64);
        h = mix(h, b[blen / 3] as u64);
        h = mix(h, b[(2 * blen) / 3] as u64);
        h = mix(h, b[blen - 1] as u64);
    }
    h
}

fn fold_mp4(mut h: u64, mp4_slice: &[u8]) -> Result<u64, ()> {
    let mut reader = Mp4Reader::read_header(Cursor::new(mp4_slice), mp4_slice.len() as u64)
        .map_err(|_| ())?;

    h = mix(h, u32::from(reader.major_brand()) as u64);
    h = mix(h, reader.minor_version() as u64);
    let brands = reader.compatible_brands();
    h = mix(h, brands.len() as u64);
    for b in brands {
        h = mix(h, u32::from(b) as u64);
    }

    h = mix(h, reader.timescale() as u64);
    h = mix(h, reader.moov.mvhd.duration);
    h = mix(h, reader.moofs.len() as u64);
    for moof in &reader.moofs {
        h = mix(h, moof.mfhd.sequence_number as u64);
    }

    let mut track_ids: Vec<u32> = reader.tracks().keys().copied().collect();
    track_ids.sort_unstable();
    h = mix(h, track_ids.len() as u64);

    for tid in track_ids {
        let (mtype_code, width, height, sample_count) = {
            let track = reader.tracks().get(&tid).ok_or(())?;
            let mt = track.media_type().map_err(|_| ())?;
            (
                media_type_code(mt),
                track.width(),
                track.height(),
                track.sample_count(),
            )
        };
        h = mix(h, tid as u64);
        h = mix(h, mtype_code);
        h = mix(h, width as u64);
        h = mix(h, height as u64);
        h = mix(h, sample_count as u64);

        for sid in 1..=sample_count {
            let sample = reader
                .read_sample(tid, sid)
                .map_err(|_| ())?
                .ok_or(())?;
            h = fold_sample(h, &sample);
        }
    }

    Ok(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut count: u64 = 0;
    let mut h = FNV_OFFSET;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let mp4_len = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if mp4_len == 0 || n - pos < mp4_len {
            return REJECTED;
        }
        let mp4_slice = &data[pos..pos + mp4_len];
        pos += mp4_len;
        h = match fold_mp4(h, mp4_slice) {
            Ok(next) => next,
            Err(()) => return REJECTED,
        };
        count += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    mix(h, count)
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
