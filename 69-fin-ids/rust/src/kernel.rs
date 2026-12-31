use std::str::FromStr;

use iban::{Iban, IbanLike};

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
    if n < 16 || &data[0..4] != b"FINI" {
        return REJECTED;
    }

    let num_ibans = read_u32_le(data, 4);
    let num_luhns = read_u32_le(data, 8);
    let num_isins = read_u32_le(data, 12);
    if num_ibans == 0 || num_luhns == 0 || num_isins == 0 {
        return REJECTED;
    }

    let mut h = mix(
        mix(mix(FNV_OFFSET, num_ibans as u64), num_luhns as u64),
        num_isins as u64,
    );
    let mut pos = 16usize;

    // Phase 1: Validate ISO 13616 IBANs (electronic + paper format across 40 countries, valid + invalid)
    let mut valid_ibans = 0u64;
    let mut invalid_ibans = 0u64;
    for _ in 0..num_ibans {
        if pos >= n {
            return REJECTED;
        }
        let rlen = data[pos] as usize;
        pos += 1;
        if pos + rlen > n {
            return REJECTED;
        }
        let s = match core::str::from_utf8(&data[pos..pos + rlen]) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        pos += rlen;

        match Iban::from_str(s) {
            Ok(ib) => {
                valid_ibans += 1;
                h = mix(h, 1);
                h = fold_bytes(h, ib.country_code().as_bytes());
                h = mix(h, ib.check_digits() as u64);
                h = mix(h, ib.bban().len() as u64);
                let elec = ib.electronic_str().as_bytes();
                h = mix(h, elec.len() as u64);
                h = fold_bytes(h, elec);
            }
            Err(_) => {
                invalid_ibans += 1;
                h = mix(h, 0);
            }
        }
    }
    h = mix(h, valid_ibans);
    h = mix(h, invalid_ibans);

    // Phase 2: Validate ISO/IEC 7812-1 Luhn 16-digit PANs (valid + invalid)
    let mut valid_luhns = 0u64;
    let mut invalid_luhns = 0u64;
    for _ in 0..num_luhns {
        if pos >= n {
            return REJECTED;
        }
        let rlen = data[pos] as usize;
        pos += 1;
        if pos + rlen > n {
            return REJECTED;
        }
        let s = match core::str::from_utf8(&data[pos..pos + rlen]) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        pos += rlen;

        if luhn::valid(s) {
            valid_luhns += 1;
            h = mix(h, 1);
        } else {
            invalid_luhns += 1;
            h = mix(h, 0);
        }
    }
    h = mix(h, valid_luhns);
    h = mix(h, invalid_luhns);

    // Phase 3: Validate ISO 6166 ISINs (valid + invalid)
    let mut valid_isins = 0u64;
    let mut invalid_isins = 0u64;
    for _ in 0..num_isins {
        if pos >= n {
            return REJECTED;
        }
        let rlen = data[pos] as usize;
        pos += 1;
        if pos + rlen > n {
            return REJECTED;
        }
        let s = match core::str::from_utf8(&data[pos..pos + rlen]) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        pos += rlen;

        match isin::parse(s) {
            Ok(x) => {
                valid_isins += 1;
                h = mix(h, 1);
                h = fold_bytes(h, x.prefix().as_bytes());
                h = fold_bytes(h, x.basic_code().as_bytes());
                h = mix(h, ((x.check_digit() as u8) - b'0') as u64);
            }
            Err(_) => {
                invalid_isins += 1;
                h = mix(h, 0);
            }
        }
    }

    if pos != n {
        return REJECTED;
    }

    h = mix(h, valid_isins);
    h = mix(h, invalid_isins);
    h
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
