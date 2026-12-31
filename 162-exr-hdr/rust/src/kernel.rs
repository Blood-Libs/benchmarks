use std::io::Cursor;

use exr::prelude::{read, Compression, FlatSamples, ReadChannels, ReadLayers};

const FNV_PRIME: u64 = 0x0100_0000_01B3;
const FNV_OFFSET: u64 = 0xCBF2_9CE4_8422_2325;
const REJECTED: u64 = 0xDEAD_BEEF_DEAD_BEEF;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ u64::from(byte)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn compression_code(c: Compression) -> u64 {
    match c {
        Compression::Uncompressed => 0,
        Compression::RLE => 1,
        Compression::ZIP1 => 2,
        Compression::ZIP16 => 3,
        Compression::PIZ => 4,
        Compression::PXR24 => 5,
        Compression::B44 => 6,
        Compression::B44A => 7,
        Compression::DWAA(_) => 8,
        Compression::DWAB(_) => 9,
        Compression::HTJ2K256 => 10,
        Compression::HTJ2K32 => 11,
    }
}

fn fold_exr_image(h0: u64, blob: &[u8]) -> Option<u64> {
    let image = read()
        .no_deep_data()
        .largest_resolution_level()
        .all_channels()
        .first_valid_layer()
        .all_attributes()
        .non_parallel()
        .from_buffered(Cursor::new(blob))
        .ok()?;

    let layer = &image.layer_data;
    let width = layer.size.width();
    let height = layer.size.height();
    let channels = &layer.channel_data.list;
    let ch_count = channels.len();
    if width == 0 || height == 0 || ch_count == 0 {
        return None;
    }

    let mut h = mix(h0, width as u64);
    h = mix(h, height as u64);
    h = mix(h, compression_code(layer.encoding.compression));
    h = mix(h, ch_count as u64);

    let pixel_count = width.checked_mul(height)?;
    for ch in channels {
        let name = ch.name.as_slice();
        let st_code: u64 = match &ch.sample_data {
            FlatSamples::U32(_) => 0,
            FlatSamples::F16(_) => 1,
            FlatSamples::F32(_) => 2,
        };
        if ch.sample_data.len() != pixel_count {
            return None;
        }
        h = mix(h, name.len() as u64);
        h = fold_bytes(h, name);
        h = mix(h, st_code);
    }

    // Fold every decoded pixel sample in canonical (y, x, c) order using raw IEEE 754 bit patterns.
    if ch_count == 4 {
        if let (
            FlatSamples::F16(c0),
            FlatSamples::F16(c1),
            FlatSamples::F16(c2),
            FlatSamples::F16(c3),
        ) = (
            &channels[0].sample_data,
            &channels[1].sample_data,
            &channels[2].sample_data,
            &channels[3].sample_data,
        ) {
            for idx in 0..pixel_count {
                h = (h ^ u64::from(c0[idx].to_bits())).wrapping_mul(FNV_PRIME);
                h = (h ^ u64::from(c1[idx].to_bits())).wrapping_mul(FNV_PRIME);
                h = (h ^ u64::from(c2[idx].to_bits())).wrapping_mul(FNV_PRIME);
                h = (h ^ u64::from(c3[idx].to_bits())).wrapping_mul(FNV_PRIME);
            }
            return Some(h);
        }
    } else if ch_count == 3 {
        if let (FlatSamples::F32(c0), FlatSamples::F32(c1), FlatSamples::F32(c2)) = (
            &channels[0].sample_data,
            &channels[1].sample_data,
            &channels[2].sample_data,
        ) {
            for idx in 0..pixel_count {
                h = (h ^ u64::from(c0[idx].to_bits())).wrapping_mul(FNV_PRIME);
                h = (h ^ u64::from(c1[idx].to_bits())).wrapping_mul(FNV_PRIME);
                h = (h ^ u64::from(c2[idx].to_bits())).wrapping_mul(FNV_PRIME);
            }
            return Some(h);
        }
    }

    for idx in 0..pixel_count {
        for ch in channels {
            let bits: u64 = match &ch.sample_data {
                FlatSamples::F16(v) => u64::from(v[idx].to_bits()),
                FlatSamples::F32(v) => u64::from(v[idx].to_bits()),
                FlatSamples::U32(v) => u64::from(v[idx]),
            };
            h = (h ^ bits).wrapping_mul(FNV_PRIME);
        }
    }

    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut img_count: u64 = 0;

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
        match fold_exr_image(h, blob) {
            Some(next_h) => h = next_h,
            None => return REJECTED,
        }
        img_count += 1;
    }

    if img_count == 0 {
        return REJECTED;
    }
    h = mix(h, img_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = u64::from(seed);
    for i in 0..u64::from(iters) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
