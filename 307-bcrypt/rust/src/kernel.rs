use core::str::FromStr;

use bcrypt::{HashParts, Version, hash_with_salt, verify};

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
fn read_u16_le(data: &[u8], off: usize) -> usize {
    u16::from_le_bytes([data[off], data[off + 1]]) as usize
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"BCR1" {
        return REJECTED;
    }

    let job_count = read_u16_le(data, 4);
    let bad_count = read_u16_le(data, 6);
    let mut pos: usize = 8;
    let mut h: u64 = FNV_OFFSET;
    let mut verified_ok: u64 = 0;
    let mut verified_bad: u64 = 0;
    let mut invalid_rejected: u64 = 0;

    for _ in 0..job_count {
        if pos + 20 > n {
            return REJECTED;
        }
        let cost = data[pos] as u32;
        let ver_kind = data[pos + 1];
        let pw_len = data[pos + 2] as usize;
        let wrong_len = data[pos + 3] as usize;
        pos += 4;

        let version = match ver_kind {
            0 => Version::TwoA,
            1 => Version::TwoB,
            2 => Version::TwoX,
            3 => Version::TwoY,
            _ => return REJECTED,
        };

        let mut salt = [0u8; 16];
        salt.copy_from_slice(&data[pos..pos + 16]);
        pos += 16;

        if pos + pw_len + wrong_len > n {
            return REJECTED;
        }
        let pw = &data[pos..pos + pw_len];
        pos += pw_len;
        let wrong_pw = &data[pos..pos + wrong_len];
        pos += wrong_len;

        // 1. Hash password with fixed salt and format 60-byte MCF string
        let Ok(parts) = hash_with_salt(pw, cost, salt) else {
            return REJECTED;
        };
        let mcf = parts.format_for_version(version);
        let mcf_bytes = mcf.as_bytes();
        if mcf_bytes.len() != 60 {
            return REJECTED;
        }
        h = mix(h, cost as u64);
        h = mix(h, ver_kind as u64);
        h = fold_bytes(h, mcf_bytes);

        // 2. Parse MCF back into HashParts and verify cost & raw salt roundtrip
        let Ok(parsed) = HashParts::from_str(&mcf) else {
            return REJECTED;
        };
        if parsed.get_cost() != cost || parsed.get_salt_raw() != salt {
            return REJECTED;
        }
        h = mix(h, parsed.get_cost() as u64);
        h = fold_bytes(h, &parsed.get_salt_raw());

        // 3. Verify matching password (constant-time digest check -> true)
        match verify(pw, &mcf) {
            Ok(true) => {
                verified_ok += 1;
                h = mix(h, 1);
            }
            _ => return REJECTED,
        }

        // 4. Verify 1-byte-mismatched password (constant-time digest check -> false)
        match verify(wrong_pw, &mcf) {
            Ok(false) => {
                verified_bad += 1;
                h = mix(h, 0);
            }
            _ => return REJECTED,
        }
    }

    // 5. Malformed MCF hash rejection checks
    for _ in 0..bad_count {
        if pos + 2 > n {
            return REJECTED;
        }
        let bad_len = read_u16_le(data, pos);
        pos += 2;
        if pos + bad_len > n {
            return REJECTED;
        }
        let bad_bytes = &data[pos..pos + bad_len];
        pos += bad_len;
        let Ok(bad_str) = core::str::from_utf8(bad_bytes) else {
            return REJECTED;
        };
        if verify(b"password", bad_str).is_ok() {
            return REJECTED;
        }
        invalid_rejected += 1;
        h = mix(h, 0xbad1);
        h = mix(h, bad_len as u64);
    }

    if pos != n {
        return REJECTED;
    }
    h = mix(h, job_count as u64);
    h = mix(h, verified_ok);
    h = mix(h, verified_bad);
    h = mix(h, invalid_rejected);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}
