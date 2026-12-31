use blake2::{
    Blake2b512, Blake2bMac, Blake2bMac512, Blake2s256, Blake2sMac256, Digest,
    digest::{FixedOutput, KeyInit, Update, consts::U32},
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const HEADER_LEN: usize = 24;
const EXPECTED_SLOTS: usize = 4;
const RECORD_STRIDE: usize = 16;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = mix(h, b as u64);
    }
    h
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[inline(always)]
fn next_chunk_end(pos: usize, msg_len: usize, c: usize, chunks: usize, chunk_seed: u64) -> usize {
    if c + 1 == chunks {
        return msg_len;
    }
    let rem = msg_len - pos;
    let left = chunks - c;
    let base = rem / left;
    if base == 0 {
        return pos;
    }
    let delta = ((chunk_seed.wrapping_add((c as u64).wrapping_mul(31))) % ((base as u64) + 1)) as usize;
    let step = (base >> 1) + (delta >> 1);
    pos + step
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < HEADER_LEN + 512 + RECORD_STRIDE + 32 {
        return REJECTED;
    }
    if &data[0..4] != b"B211" {
        return REJECTED;
    }
    let num_k64 = read_u32_le(data, 4);
    let num_k32 = read_u32_le(data, 8);
    let num_params = read_u32_le(data, 12);
    let record_count = read_u32_le(data, 16);
    let pool_len = read_u32_le(data, 20);
    if num_k64 != EXPECTED_SLOTS
        || num_k32 != EXPECTED_SLOTS
        || num_params != EXPECTED_SLOTS
        || record_count == 0
        || pool_len < 32
    {
        return REJECTED;
    }

    let k64_start = HEADER_LEN;
    let k32_start = k64_start + num_k64 * 64;
    let params_start = k32_start + num_k32 * 32;
    let rec_start = params_start + num_params * 32;
    let rec_bytes = match record_count.checked_mul(RECORD_STRIDE) {
        Some(v) => v,
        None => return REJECTED,
    };
    let pool_start = match rec_start.checked_add(rec_bytes) {
        Some(v) => v,
        None => return REJECTED,
    };
    if pool_start > n || n - pool_start != pool_len {
        return REJECTED;
    }

    let pool = &data[pool_start..pool_start + pool_len];
    let mut h = FNV_OFFSET;

    for r in 0..record_count {
        let off = rec_start + r * RECORD_STRIDE;
        let mode = data[off];
        let key_idx = data[off + 1] as usize;
        let key_len_sel = data[off + 2];
        let chunks = data[off + 3] as usize;
        let msg_len = read_u32_le(data, off + 4);
        let msg_off = read_u32_le(data, off + 8);
        let chunk_seed = read_u32_le(data, off + 12) as u64;

        if mode > 4 || key_idx >= EXPECTED_SLOTS || key_len_sel > 1 || chunks == 0 {
            return REJECTED;
        }
        if msg_off > pool_len || pool_len - msg_off < msg_len {
            return REJECTED;
        }

        let msg = &pool[msg_off..msg_off + msg_len];

        if mode == 0 {
            if chunks == 1 {
                let d = <Blake2b512 as Digest>::digest(msg);
                h = fold_bytes(h, &d[..]);
            } else {
                let mut ctx = <Blake2b512 as Digest>::new();
                let mut pos = 0usize;
                for c in 0..chunks {
                    let end = next_chunk_end(pos, msg_len, c, chunks, chunk_seed);
                    <Blake2b512 as Digest>::update(&mut ctx, &msg[pos..end]);
                    pos = end;
                }
                let d = <Blake2b512 as Digest>::finalize(ctx);
                h = fold_bytes(h, &d[..]);
            }
        } else if mode == 1 {
            if chunks == 1 {
                let d = <Blake2s256 as Digest>::digest(msg);
                h = fold_bytes(h, &d[..]);
            } else {
                let mut ctx = <Blake2s256 as Digest>::new();
                let mut pos = 0usize;
                for c in 0..chunks {
                    let end = next_chunk_end(pos, msg_len, c, chunks, chunk_seed);
                    <Blake2s256 as Digest>::update(&mut ctx, &msg[pos..end]);
                    pos = end;
                }
                let d = <Blake2s256 as Digest>::finalize(ctx);
                h = fold_bytes(h, &d[..]);
            }
        } else if mode == 2 {
            let key = if key_len_sel == 0 {
                let ks = k32_start + key_idx * 32;
                &data[ks..ks + 32]
            } else {
                let ks = k64_start + key_idx * 64;
                &data[ks..ks + 64]
            };
            let mut mac = match <Blake2bMac512 as KeyInit>::new_from_slice(key) {
                Ok(m) => m,
                Err(_) => return REJECTED,
            };
            if chunks == 1 {
                <Blake2bMac512 as Update>::update(&mut mac, msg);
            } else {
                let mut pos = 0usize;
                for c in 0..chunks {
                    let end = next_chunk_end(pos, msg_len, c, chunks, chunk_seed);
                    <Blake2bMac512 as Update>::update(&mut mac, &msg[pos..end]);
                    pos = end;
                }
            }
            let d = <Blake2bMac512 as FixedOutput>::finalize_fixed(mac);
            h = fold_bytes(h, &d[..]);
        } else if mode == 3 {
            let ks = k32_start + key_idx * 32;
            let key = &data[ks..ks + 32];
            let mut mac = match <Blake2sMac256 as KeyInit>::new_from_slice(key) {
                Ok(m) => m,
                Err(_) => return REJECTED,
            };
            if chunks == 1 {
                <Blake2sMac256 as Update>::update(&mut mac, msg);
            } else {
                let mut pos = 0usize;
                for c in 0..chunks {
                    let end = next_chunk_end(pos, msg_len, c, chunks, chunk_seed);
                    <Blake2sMac256 as Update>::update(&mut mac, &msg[pos..end]);
                    pos = end;
                }
            }
            let d = <Blake2sMac256 as FixedOutput>::finalize_fixed(mac);
            h = fold_bytes(h, &d[..]);
        } else {
            let ps = params_start + key_idx * 32;
            let salt = &data[ps..ps + 16];
            let pers = &data[ps + 16..ps + 32];
            let mut ctx = match Blake2bMac::<U32>::new_with_salt_and_personal(None, salt, pers) {
                Ok(c) => c,
                Err(_) => return REJECTED,
            };
            if chunks == 1 {
                <Blake2bMac<U32> as Update>::update(&mut ctx, msg);
            } else {
                let mut pos = 0usize;
                for c in 0..chunks {
                    let end = next_chunk_end(pos, msg_len, c, chunks, chunk_seed);
                    <Blake2bMac<U32> as Update>::update(&mut ctx, &msg[pos..end]);
                    pos = end;
                }
            }
            let d = <Blake2bMac<U32> as FixedOutput>::finalize_fixed(ctx);
            h = fold_bytes(h, &d[..]);
        }

        let meta = ((mode as u64) << 24) | ((chunks as u64) << 16) | (msg_len as u64);
        h = mix(h, meta);
    }

    h = mix(h, record_count as u64);
    h = mix(h, pool_len as u64);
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
