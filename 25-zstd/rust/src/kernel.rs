use ruzstd::decoding::FrameDecoder;
use ruzstd::encoding::{compress_to_vec, CompressionLevel};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let count = read_u32_le(data, 0);
    if count == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut pos: usize = 4;
    let mut decoder = FrameDecoder::new();

    for _ in 0..count {
        if pos + 4 > n {
            return REJECTED;
        }
        let clen = read_u32_le(data, pos);
        pos += 4;
        if pos + clen > n {
            return REJECTED;
        }
        let raw = &data[pos..pos + clen];
        pos += clen;

        let compressed = compress_to_vec(raw, CompressionLevel::Fastest);
        if compressed.len() < 4 || compressed.len() >= clen {
            return REJECTED;
        }

        let mut decoded = Vec::with_capacity(clen);
        if decoder.decode_all_to_vec(&compressed, &mut decoded).is_err() {
            return REJECTED;
        }
        if decoded.as_slice() != raw {
            return REJECTED;
        }

        h = mix(h, decoded.len() as u64);
        h = fold_bytes(h, &decoded);
    }

    if pos != n {
        return REJECTED;
    }
    mix(h, count as u64)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ seed64 ^ i);
    }
    h
}
