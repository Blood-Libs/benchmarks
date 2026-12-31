use core::str;

use eui48::MacAddress;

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
    if &data[0..4] != b"MAC1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_ok = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut ok_count = 0u64;
    let mut err_count = 0u64;

    for _ in 0..count {
        if pos >= n {
            return None;
        }
        let rlen = data[pos] as usize;
        pos += 1;
        if pos + rlen > n {
            return None;
        }
        let slice = &data[pos..pos + rlen];
        pos += rlen;

        let parsed = str::from_utf8(slice)
            .ok()
            .and_then(|s| MacAddress::parse_str(s).ok());
        if let Some(mac) = parsed {
            ok_count += 1;
            let flags = (if mac.is_unicast() { 1u64 } else { 0u64 })
                | (if mac.is_local() { 2u64 } else { 0u64 })
                | (if mac.is_broadcast() { 4u64 } else { 0u64 })
                | (if mac.is_nil() { 8u64 } else { 0u64 });
            h = mix(h, 1);
            h = mix(h, flags);

            // `eui48 1.1.0` exposes only allocating String formatters (`to_canonical`,
            // `to_hex_string`, `to_dot_string`); `Display::fmt` also calls `to_string`.
            let s1 = mac.to_canonical();
            let b1 = s1.as_bytes();
            h = fold_bytes(mix(h, b1.len() as u64), b1);

            let s2 = mac.to_hex_string();
            let b2 = s2.as_bytes();
            h = fold_bytes(mix(h, b2.len() as u64), b2);

            let s3 = mac.to_dot_string();
            let b3 = s3.as_bytes();
            h = fold_bytes(mix(h, b3.len() as u64), b3);
        } else {
            err_count += 1;
            h = mix(h, 0);
        }
    }

    if pos != n || ok_count != expected_ok {
        return None;
    }

    h = mix(h, ok_count);
    h = mix(h, err_count);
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
