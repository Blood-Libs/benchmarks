use core::hash::Hasher as _;
use twox_hash::{
    xxhash3_128::RawHasher as RawXxh3_128,
    xxhash3_64::{RawHasher as RawXxh3_64, SecretBuffer},
    XxHash32, XxHash3_128, XxHash3_64, XxHash64,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const SEED32: u32 = 0x9e37_79b1;
const SEED64: u64 = 0x9e37_79b1_85eb_ca8d;
const HEADER_LEN: usize = 16;
const EXPECTED_SECRET_LEN: usize = 192;

const CHUNKS: [usize; 16] = [
    1, 3, 7, 15, 31, 63, 64, 127,
    255, 256, 513, 1021, 2053, 4099, 8191, 16381,
];

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn mix128(h: u64, v: u128) -> u64 {
    let h = mix(h, v as u64);
    mix(h, (v >> 64) as u64)
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

fn stream_xxh32(seed: u32, payload: &[u8]) -> u32 {
    let mut h = XxHash32::with_seed(seed);
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        h.write(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    h.finish_32()
}

fn stream_xxh64(seed: u64, payload: &[u8]) -> u64 {
    let mut h = XxHash64::with_seed(seed);
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        h.write(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    h.finish()
}

fn stream_xxh3_64(payload: &[u8]) -> u64 {
    let mut h = RawXxh3_64::new(SecretBuffer::default());
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        h.write(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    h.finish()
}

fn stream_xxh3_64_seed(seed: u64, payload: &[u8]) -> Option<u64> {
    let sb = SecretBuffer::with_seed(seed, [0u8; 192]).ok()?;
    let mut h = RawXxh3_64::new(sb);
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        h.write(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    Some(h.finish())
}

fn stream_xxh3_64_seed_secret(seed: u64, secret: &[u8; 192], payload: &[u8]) -> Option<u64> {
    let sb = SecretBuffer::new(seed, secret).ok()?;
    let mut h = RawXxh3_64::new(sb);
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        h.write(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    Some(h.finish())
}

fn stream_xxh3_128(payload: &[u8]) -> u128 {
    let mut h = RawXxh3_128::new(SecretBuffer::default());
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        h.write(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    h.finish_128()
}

fn stream_xxh3_128_seed(seed: u64, payload: &[u8]) -> Option<u128> {
    let sb = SecretBuffer::with_seed(seed, [0u8; 192]).ok()?;
    let mut h = RawXxh3_128::new(sb);
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        h.write(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    Some(h.finish_128())
}

fn stream_xxh3_128_seed_secret(seed: u64, secret: &[u8; 192], payload: &[u8]) -> Option<u128> {
    let sb = SecretBuffer::new(seed, secret).ok()?;
    let mut h = RawXxh3_128::new(sb);
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        h.write(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    Some(h.finish_128())
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < HEADER_LEN + EXPECTED_SECRET_LEN + 1024 {
        return REJECTED;
    }
    if &data[0..4] != b"XXH1" {
        return REJECTED;
    }
    let payload_len = read_u32_le(data, 4);
    let slice_count = read_u32_le(data, 8);
    let secret_len = read_u32_le(data, 12);
    if secret_len != EXPECTED_SECRET_LEN
        || payload_len < 1024
        || payload_len != n - HEADER_LEN - secret_len
    {
        return REJECTED;
    }

    let secret = &data[HEADER_LEN..HEADER_LEN + secret_len];
    let secret_arr: &[u8; 192] = match secret.try_into() {
        Ok(a) => a,
        Err(_) => return REJECTED,
    };
    let payload = &data[HEADER_LEN + secret_len..n];
    let mut h = FNV_OFFSET;

    // Pass A: Full payload (one-shot + irregular chunked streaming) across all 4 algos & modes
    let a32_one = XxHash32::oneshot(SEED32, payload);
    let a32_str = stream_xxh32(SEED32, payload);
    if a32_str != a32_one {
        return REJECTED;
    }
    h = mix(h, a32_one as u64);
    h = mix(h, a32_str as u64);

    let a64_one = XxHash64::oneshot(SEED64, payload);
    let a64_str = stream_xxh64(SEED64, payload);
    if a64_str != a64_one {
        return REJECTED;
    }
    h = mix(h, a64_one);
    h = mix(h, a64_str);

    let a3_64_one = XxHash3_64::oneshot(payload);
    let a3_64_str = stream_xxh3_64(payload);
    if a3_64_str != a3_64_one {
        return REJECTED;
    }
    h = mix(h, a3_64_one);
    h = mix(h, a3_64_str);

    let a3_64_s_one = XxHash3_64::oneshot_with_seed(SEED64, payload);
    let a3_64_s_str = match stream_xxh3_64_seed(SEED64, payload) {
        Some(v) => v,
        None => return REJECTED,
    };
    if a3_64_s_str != a3_64_s_one {
        return REJECTED;
    }
    h = mix(h, a3_64_s_one);
    h = mix(h, a3_64_s_str);

    let a3_64_c_one = match XxHash3_64::oneshot_with_seed_and_secret(SEED64, secret, payload) {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    let a3_64_c_str = match stream_xxh3_64_seed_secret(SEED64, secret_arr, payload) {
        Some(v) => v,
        None => return REJECTED,
    };
    if a3_64_c_str != a3_64_c_one {
        return REJECTED;
    }
    h = mix(h, a3_64_c_one);
    h = mix(h, a3_64_c_str);

    let a3_128_one = XxHash3_128::oneshot(payload);
    let a3_128_str = stream_xxh3_128(payload);
    if a3_128_str != a3_128_one {
        return REJECTED;
    }
    h = mix128(h, a3_128_one);
    h = mix128(h, a3_128_str);

    let a3_128_s_one = XxHash3_128::oneshot_with_seed(SEED64, payload);
    let a3_128_s_str = match stream_xxh3_128_seed(SEED64, payload) {
        Some(v) => v,
        None => return REJECTED,
    };
    if a3_128_s_str != a3_128_s_one {
        return REJECTED;
    }
    h = mix128(h, a3_128_s_one);
    h = mix128(h, a3_128_s_str);

    let a3_128_c_one = match XxHash3_128::oneshot_with_seed_and_secret(SEED64, secret, payload) {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    let a3_128_c_str = match stream_xxh3_128_seed_secret(SEED64, secret_arr, payload) {
        Some(v) => v,
        None => return REJECTED,
    };
    if a3_128_c_str != a3_128_c_one {
        return REJECTED;
    }
    h = mix128(h, a3_128_c_one);
    h = mix128(h, a3_128_c_str);

    // Pass B: `slice_count` varied-length slices (`0..=512` B) exercising all short/mid/crossover fast paths
    let span = payload_len - 512;
    for k in 0..slice_count {
        let sl_len = ((k * 37) + (k >> 3)) % 513;
        let off = (k * 251) % span;
        let sl = &payload[off..off + sl_len];
        let k64 = k as u64;
        let s32 = SEED32.wrapping_add(k as u32);
        let s64 = SEED64.wrapping_add(k64.wrapping_mul(0x9e37_79b9_7f4a_7c15));

        h = mix(h, XxHash32::oneshot(s32, sl) as u64);
        h = mix(h, XxHash64::oneshot(s64, sl));
        h = mix(h, XxHash3_64::oneshot(sl));
        h = mix(h, XxHash3_64::oneshot_with_seed(s64, sl));
        let h3_64_sec = match XxHash3_64::oneshot_with_secret(secret, sl) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        h = mix(h, h3_64_sec);
        h = mix128(h, XxHash3_128::oneshot(sl));
        h = mix128(h, XxHash3_128::oneshot_with_seed(s64, sl));
        let h3_128_sec = match XxHash3_128::oneshot_with_secret(secret, sl) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        h = mix128(h, h3_128_sec);
    }

    h = mix(h, payload_len as u64);
    h = mix(h, slice_count as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s64 ^ i);
    }
    h
}
