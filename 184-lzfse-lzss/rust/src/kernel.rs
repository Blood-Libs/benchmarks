use lzfse_rust::LzfseDecoder;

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
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

fn one_call_with(data: &[u8], decoder: &mut LzfseDecoder, out: &mut Vec<u8>) -> u64 {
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

    for _ in 0..count {
        if n - pos < 4 {
            return REJECTED;
        }
        let clen = read_u32_le(data, pos);
        pos += 4;
        if clen < 4 || clen > n - pos {
            return REJECTED;
        }
        let stream = &data[pos..pos + clen];
        pos += clen;

        out.clear();
        if decoder.decode_bytes(stream, out).is_err() {
            return REJECTED;
        }

        h = mix(h, out.len() as u64);
        h = fold_bytes(h, out);
    }

    if pos != n {
        return REJECTED;
    }
    h = mix(h, count as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut decoder = LzfseDecoder::default();
    let mut out = Vec::with_capacity(262_144);
    one_call_with(data, &mut decoder, &mut out)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut decoder = LzfseDecoder::default();
    let mut out = Vec::with_capacity(262_144);
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call_with(data, &mut decoder, &mut out);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ seed64 ^ i);
    }
    h
}
