use sha3::{
    Digest, Keccak224, Keccak256, Keccak256Full, Keccak384, Keccak512,
    Sha3_224, Sha3_256, Sha3_384, Sha3_512,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const HEADER_LEN: usize = 16;
const RECORD_STRIDE: usize = 16;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = mix(h, b as u64);
    }
    h
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[inline(always)]
fn feed_chunks<D: Digest>(hasher: &mut D, msg: &[u8], chunks: u8, split_seed: usize) {
    let len = msg.len();
    if chunks == 1 || len < 4 {
        hasher.update(msg);
    } else if chunks == 2 {
        let cut = (split_seed % (len - 1)) + 1;
        hasher.update(&msg[..cut]);
        hasher.update(&msg[cut..]);
    } else if chunks == 3 {
        let c1 = (split_seed % (len / 2)) + 1;
        let c2 = c1 + (((split_seed >> 8) % (len - c1 - 1)) + 1);
        hasher.update(&msg[..c1]);
        hasher.update(&msg[c1..c2]);
        hasher.update(&msg[c2..]);
    } else {
        let step = (split_seed % 199) + 17;
        let mut pos = 0usize;
        while pos < len {
            let end = if pos + step > len { len } else { pos + step };
            hasher.update(&msg[pos..end]);
            pos = end;
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < HEADER_LEN + RECORD_STRIDE + 32 {
        return REJECTED;
    }
    if &data[0..4] != b"SH3B" {
        return REJECTED;
    }
    let record_count = read_u32_le(data, 4);
    let pool_len = read_u32_le(data, 8);
    if record_count == 0 || pool_len < 32 {
        return REJECTED;
    }
    let rec_start = HEADER_LEN;
    let records_bytes = match record_count.checked_mul(RECORD_STRIDE) {
        Some(v) => v,
        None => return REJECTED,
    };
    let pool_start = match rec_start.checked_add(records_bytes) {
        Some(v) => v,
        None => return REJECTED,
    };
    if pool_start > n || n - pool_start != pool_len {
        return REJECTED;
    }

    let pool = &data[pool_start..pool_start + pool_len];
    let mut h_s224 = Sha3_224::new();
    let mut h_s256 = Sha3_256::new();
    let mut h_s384 = Sha3_384::new();
    let mut h_s512 = Sha3_512::new();
    let mut h_k224 = Keccak224::new();
    let mut h_k256 = Keccak256::new();
    let mut h_k384 = Keccak384::new();
    let mut h_k512 = Keccak512::new();
    let mut h_kfull = Keccak256Full::new();

    let mut h = FNV_OFFSET;
    for r in 0..record_count {
        let off = rec_start + r * RECORD_STRIDE;
        let alg = data[off];
        let chunks = data[off + 1];
        let msg_off = read_u32_le(data, off + 4);
        let msg_len = read_u32_le(data, off + 8);
        let split_seed = read_u32_le(data, off + 12);
        if alg > 8 || msg_off > pool_len || pool_len - msg_off < msg_len {
            return REJECTED;
        }
        let msg = &pool[msg_off..msg_off + msg_len];
        match alg {
            0 => {
                feed_chunks(&mut h_s256, msg, chunks, split_seed);
                let d = h_s256.finalize_reset();
                h = fold_bytes(h, &d[..]);
            }
            1 => {
                feed_chunks(&mut h_s512, msg, chunks, split_seed);
                let d = h_s512.finalize_reset();
                h = fold_bytes(h, &d[..]);
            }
            2 => {
                feed_chunks(&mut h_k256, msg, chunks, split_seed);
                let d = h_k256.finalize_reset();
                h = fold_bytes(h, &d[..]);
            }
            3 => {
                feed_chunks(&mut h_s224, msg, chunks, split_seed);
                let d = h_s224.finalize_reset();
                h = fold_bytes(h, &d[..]);
            }
            4 => {
                feed_chunks(&mut h_s384, msg, chunks, split_seed);
                let d = h_s384.finalize_reset();
                h = fold_bytes(h, &d[..]);
            }
            5 => {
                feed_chunks(&mut h_k224, msg, chunks, split_seed);
                let d = h_k224.finalize_reset();
                h = fold_bytes(h, &d[..]);
            }
            6 => {
                feed_chunks(&mut h_k384, msg, chunks, split_seed);
                let d = h_k384.finalize_reset();
                h = fold_bytes(h, &d[..]);
            }
            7 => {
                feed_chunks(&mut h_k512, msg, chunks, split_seed);
                let d = h_k512.finalize_reset();
                h = fold_bytes(h, &d[..]);
            }
            _ => {
                feed_chunks(&mut h_kfull, msg, chunks, split_seed);
                let d = h_kfull.finalize_reset();
                h = fold_bytes(h, &d[..]);
            }
        }
        h = mix(h, alg as u64);
        h = mix(h, msg_len as u64);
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
