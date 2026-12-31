use core::str;

use deunicode::deunicode_with_tofu_cow;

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

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"DUN1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut total_out_default = 0u64;
    let mut total_out_empty = 0u64;

    for _ in 0..count {
        if pos + 2 > n {
            return None;
        }
        let rlen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pos + rlen > n {
            return None;
        }
        let s = str::from_utf8(&data[pos..pos + rlen]).ok()?;
        pos += rlen;

        // 1. Default deunicode (tofu = "[?]") via Cow fast path (zero-alloc on pure ASCII)
        let out1 = deunicode_with_tofu_cow(s, "[?]");
        let b1 = out1.as_bytes();
        total_out_default = total_out_default.wrapping_add(b1.len() as u64);
        h = fold_bytes(mix(h, b1.len() as u64), b1);

        // 2. Custom empty tofu (tofu = "") via Cow fast path
        let out2 = deunicode_with_tofu_cow(s, "");
        let b2 = out2.as_bytes();
        total_out_empty = total_out_empty.wrapping_add(b2.len() as u64);
        h = fold_bytes(mix(h, b2.len() as u64), b2);
    }

    if pos != n {
        return None;
    }

    h = mix(h, total_out_default);
    h = mix(h, total_out_empty);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
