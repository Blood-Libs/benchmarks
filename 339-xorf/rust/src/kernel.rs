use xorf::{BinaryFuse16, BinaryFuse8, Filter, Xor16, Xor8};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> u32 {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
}

#[inline]
fn read_u64_le(data: &[u8], pos: usize) -> u64 {
    u64::from_le_bytes([
        data[pos],
        data[pos + 1],
        data[pos + 2],
        data[pos + 3],
        data[pos + 4],
        data[pos + 5],
        data[pos + 6],
        data[pos + 7],
    ])
}

#[inline]
fn fold_u8_slice(mut h: u64, fps: &[u8]) -> u64 {
    for &b in fps {
        h = mix(h, b as u64);
    }
    h
}

#[inline]
fn fold_u16_slice(mut h: u64, fps: &[u16]) -> u64 {
    for &w in fps {
        h = mix(h, w as u64);
    }
    h
}

fn probe_and_fold<F: Filter<u64>>(
    mut h: u64,
    filter: &F,
    present: &[u64],
    absent: &[u64],
    rounds: usize,
) -> Option<u64> {
    let mut present_hits: u64 = 0;
    let mut absent_hits: u64 = 0;
    let mut word: u64 = 0;
    let mut bit: u32 = 0;

    for _ in 0..rounds {
        for &k in present {
            if !filter.contains(&k) {
                return None;
            }
            present_hits += 1;
            word |= 1u64 << bit;
            bit += 1;
            if bit == 64 {
                h = mix(h, word);
                word = 0;
                bit = 0;
            }
        }
        for &k in absent {
            if filter.contains(&k) {
                absent_hits += 1;
                word |= 1u64 << bit;
            }
            bit += 1;
            if bit == 64 {
                h = mix(h, word);
                word = 0;
                bit = 0;
            }
        }
    }

    if bit > 0 {
        h = mix(h, word);
    }
    h = mix(h, present_hits);
    h = mix(h, absent_hits);
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 24 {
        return REJECTED;
    }
    // ASCII magic "XRFB"
    if &data[0..4] != b"XRFB" {
        return REJECTED;
    }

    let n_small = read_u32_le(data, 4) as usize;
    let n_med = read_u32_le(data, 8) as usize;
    let n_large = read_u32_le(data, 12) as usize;
    let n_absent = read_u32_le(data, 16) as usize;
    let rounds = read_u32_le(data, 20) as usize;

    if n_small == 0 || n_small > n_med || n_med > n_large || n_absent < n_large || rounds == 0 {
        return REJECTED;
    }
    let expected = match n_large
        .checked_add(n_absent)
        .and_then(|s| s.checked_mul(8))
        .and_then(|b| b.checked_add(24))
    {
        Some(v) => v,
        None => return REJECTED,
    };
    if n != expected {
        return REJECTED;
    }

    let mut keys = Vec::with_capacity(n_large);
    let mut pos = 24usize;
    for _ in 0..n_large {
        keys.push(read_u64_le(data, pos));
        pos += 8;
    }
    let mut absent = Vec::with_capacity(n_absent);
    for _ in 0..n_absent {
        absent.push(read_u64_le(data, pos));
        pos += 8;
    }

    let k_small = &keys[..n_small];
    let a_small = &absent[..n_small];
    let k_med = &keys[..n_med];
    let a_med = &absent[..n_med];
    let k_large = &keys[..n_large];
    let a_large = &absent[..n_large];

    let mut h = FNV_OFFSET;

    // 1. Xor8 on small set
    let x8s = Xor8::from(k_small);
    h = mix(h, x8s.seed);
    h = mix(h, x8s.block_length as u64);
    h = mix(h, x8s.fingerprints.len() as u64);
    h = fold_u8_slice(h, &x8s.fingerprints);
    h = match probe_and_fold(h, &x8s, k_small, a_small, rounds) {
        Some(v) => v,
        None => return REJECTED,
    };

    // 2. BinaryFuse8 on small set
    let bf8s = match BinaryFuse8::try_from(k_small) {
        Ok(f) => f,
        Err(_) => return REJECTED,
    };
    h = mix(h, bf8s.descriptor.seed);
    h = mix(h, bf8s.descriptor.segment_length as u64);
    h = mix(h, bf8s.descriptor.segment_length_mask as u64);
    h = mix(h, bf8s.descriptor.segment_count_length as u64);
    h = mix(h, bf8s.fingerprints.len() as u64);
    h = fold_u8_slice(h, &bf8s.fingerprints);
    h = match probe_and_fold(h, &bf8s, k_small, a_small, rounds) {
        Some(v) => v,
        None => return REJECTED,
    };

    // 3. Xor16 on medium set
    let x16m = Xor16::from(k_med);
    h = mix(h, x16m.seed);
    h = mix(h, x16m.block_length as u64);
    h = mix(h, x16m.fingerprints.len() as u64);
    h = fold_u16_slice(h, &x16m.fingerprints);
    h = match probe_and_fold(h, &x16m, k_med, a_med, rounds) {
        Some(v) => v,
        None => return REJECTED,
    };

    // 4. BinaryFuse16 on medium set
    let bf16m = match BinaryFuse16::try_from(k_med) {
        Ok(f) => f,
        Err(_) => return REJECTED,
    };
    h = mix(h, bf16m.descriptor.seed);
    h = mix(h, bf16m.descriptor.segment_length as u64);
    h = mix(h, bf16m.descriptor.segment_length_mask as u64);
    h = mix(h, bf16m.descriptor.segment_count_length as u64);
    h = mix(h, bf16m.fingerprints.len() as u64);
    h = fold_u16_slice(h, &bf16m.fingerprints);
    h = match probe_and_fold(h, &bf16m, k_med, a_med, rounds) {
        Some(v) => v,
        None => return REJECTED,
    };

    // 5. BinaryFuse8 on large set
    let bf8l = match BinaryFuse8::try_from(k_large) {
        Ok(f) => f,
        Err(_) => return REJECTED,
    };
    h = mix(h, bf8l.descriptor.seed);
    h = mix(h, bf8l.descriptor.segment_length as u64);
    h = mix(h, bf8l.descriptor.segment_length_mask as u64);
    h = mix(h, bf8l.descriptor.segment_count_length as u64);
    h = mix(h, bf8l.fingerprints.len() as u64);
    h = fold_u8_slice(h, &bf8l.fingerprints);
    h = match probe_and_fold(h, &bf8l, k_large, a_large, 1) {
        Some(v) => v,
        None => return REJECTED,
    };

    // 6. Xor8 on large set
    let x8l = Xor8::from(k_large);
    h = mix(h, x8l.seed);
    h = mix(h, x8l.block_length as u64);
    h = mix(h, x8l.fingerprints.len() as u64);
    h = fold_u8_slice(h, &x8l.fingerprints);
    h = match probe_and_fold(h, &x8l, k_large, a_large, 1) {
        Some(v) => v,
        None => return REJECTED,
    };

    if h == REJECTED {
        h ^ 1
    } else {
        h
    }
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
