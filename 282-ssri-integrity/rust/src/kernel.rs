use core::str;

use ssri::{Algorithm, Integrity, IntegrityOpts};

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
fn read_u16_le(data: &[u8], at: usize) -> usize {
    u16::from_le_bytes([data[at], data[at + 1]]) as usize
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> u64 {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as u64
}

#[inline(always)]
fn alg_code(alg: Algorithm) -> u64 {
    match alg {
        Algorithm::Sha512 => 512,
        Algorithm::Sha384 => 384,
        Algorithm::Sha256 => 256,
        Algorithm::Sha1 => 1,
        Algorithm::Xxh3 => 3,
        _ => 0,
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 24 {
        return None;
    }
    if &data[0..4] != b"SRI1" {
        return None;
    }
    let p1_count = read_u32_le(data, 4) as usize;
    let p1_expected_ok = read_u32_le(data, 8);
    let p2_count = read_u32_le(data, 12) as usize;
    let p2_expected_ok = read_u32_le(data, 16);
    if p1_count == 0 && p2_count == 0 {
        return None;
    }

    let mut pos = 24usize;
    let mut h = FNV_OFFSET;
    let mut p1_ok = 0u64;
    let mut p1_err = 0u64;

    // Phase 1: Multi-hash SRI parse + pick_algorithm + to_hex + canonical re-serialization
    for _ in 0..p1_count {
        if pos + 2 > n {
            return None;
        }
        let rlen = read_u16_le(data, pos);
        pos += 2;
        if pos + rlen > n {
            return None;
        }
        let slice = &data[pos..pos + rlen];
        pos += rlen;

        let parsed = str::from_utf8(slice)
            .ok()
            .and_then(|s| s.parse::<Integrity>().ok())
            .filter(|sri| !sri.hashes.is_empty());

        if let Some(sri) = parsed {
            p1_ok += 1;
            let alg = sri.pick_algorithm();
            let (hex_alg, hex_str) = sri.to_hex();
            let canon = sri.to_string();

            h = mix(h, 1);
            h = mix(h, alg_code(alg));
            h = mix(h, alg_code(hex_alg));
            let hb = hex_str.as_bytes();
            h = fold_bytes(mix(h, hb.len() as u64), hb);
            let cb = canon.as_bytes();
            h = fold_bytes(mix(h, cb.len() as u64), cb);
        } else {
            p1_err += 1;
            h = mix(h, 0);
        }
    }

    // Phase 2: End-to-end check(data) + multi-algorithm IntegrityOpts (sha256 + sha512)
    let mut p2_ok = 0u64;
    let mut p2_fail = 0u64;

    for _ in 0..p2_count {
        if pos + 4 > n {
            return None;
        }
        let sri_len = read_u16_le(data, pos);
        let pay_len = read_u16_le(data, pos + 2);
        pos += 4;
        if pos + sri_len + pay_len > n {
            return None;
        }
        let sri_slice = &data[pos..pos + sri_len];
        pos += sri_len;
        let payload = &data[pos..pos + pay_len];
        pos += pay_len;

        let sri = str::from_utf8(sri_slice)
            .ok()
            .and_then(|s| s.parse::<Integrity>().ok())
            .filter(|sri| !sri.hashes.is_empty())?;

        match sri.check(payload) {
            Ok(alg) => {
                p2_ok += 1;
                h = mix(h, 1);
                h = mix(h, alg_code(alg));
            }
            Err(_) => {
                p2_fail += 1;
                h = mix(h, 0);
            }
        }

        let generated = IntegrityOpts::new()
            .algorithm(Algorithm::Sha256)
            .algorithm(Algorithm::Sha512)
            .chain(payload)
            .result()
            .to_string();
        let gb = generated.as_bytes();
        h = fold_bytes(mix(h, gb.len() as u64), gb);
    }

    if pos != n || p1_ok != p1_expected_ok || p2_ok != p2_expected_ok {
        return None;
    }

    h = mix(h, p1_ok);
    h = mix(h, p1_err);
    h = mix(h, p2_ok);
    h = mix(h, p2_fail);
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
