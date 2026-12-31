use ryu::Buffer;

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
fn read_u32_le(data: &[u8], at: usize) -> u64 {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as u64
}

#[inline(always)]
fn read_u64_le(data: &[u8], at: usize) -> u64 {
    u64::from_le_bytes([
        data[at],
        data[at + 1],
        data[at + 2],
        data[at + 3],
        data[at + 4],
        data[at + 5],
        data[at + 6],
        data[at + 7],
    ])
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len() as u64;
    if n < 16 {
        return REJECTED;
    }
    if &data[0..4] != b"RYU1" {
        return REJECTED;
    }
    let n_f64 = read_u32_le(data, 4);
    let n_f32 = read_u32_le(data, 8);
    let version = read_u32_le(data, 12);
    if version != 1 || n_f64 == 0 || n_f32 == 0 {
        return REJECTED;
    }
    let expected_len = 16u64
        .saturating_add(n_f64.saturating_mul(8))
        .saturating_add(n_f32.saturating_mul(4));
    if expected_len != n {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut buf = Buffer::new();
    let mut pos: usize = 16;

    for _ in 0..n_f64 {
        let bits = read_u64_le(data, pos);
        pos += 8;
        let s = buf.format(f64::from_bits(bits)).as_bytes();
        h = fold_bytes(mix(h, s.len() as u64), s);
    }

    for _ in 0..n_f32 {
        let bits32 = u32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]);
        pos += 4;
        let s = buf.format(f32::from_bits(bits32)).as_bytes();
        h = fold_bytes(mix(h, s.len() as u64), s);
    }

    h = mix(h, n_f64);
    h = mix(h, n_f32);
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
