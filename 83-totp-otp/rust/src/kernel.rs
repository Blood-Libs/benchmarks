use std::fmt::Write;

use totp_rs::{Algorithm, Totp};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 12 || &data[0..4] != b"TOTP" {
        return REJECTED;
    }

    let n_ts = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if n_ts == 0 {
        return REJECTED;
    }
    let Some(ts_bytes) = n_ts.checked_mul(8) else {
        return REJECTED;
    };
    let Some(uris_hdr) = ts_bytes.checked_add(8) else {
        return REJECTED;
    };
    if uris_hdr + 4 > n {
        return REJECTED;
    }

    let mut timestamps = Vec::with_capacity(n_ts);
    let mut pos = 8usize;
    for _ in 0..n_ts {
        let ts = u64::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
            data[pos + 4],
            data[pos + 5],
            data[pos + 6],
            data[pos + 7],
        ]);
        timestamps.push(ts);
        pos += 8;
    }

    let n_uris = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
        as usize;
    pos += 4;
    if n_uris == 0 {
        return REJECTED;
    }

    let mut h = mix(mix(FNV_OFFSET, n_ts as u64), n_uris as u64);
    let mut total_codes: u64 = 0;
    let mut code_buf = String::with_capacity(16);

    for _ in 0..n_uris {
        if pos + 2 > n {
            return REJECTED;
        }
        let ulen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if ulen == 0 || pos + ulen > n {
            return REJECTED;
        }
        let uri = match core::str::from_utf8(&data[pos..pos + ulen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += ulen;

        let totp = match Totp::from_url(uri) {
            Ok(t) => t,
            Err(_) => return REJECTED,
        };

        let alg_tag: u64 = match totp.algorithm() {
            Algorithm::SHA1 => 1,
            Algorithm::SHA256 => 2,
            Algorithm::SHA512 => 3,
            _ => return REJECTED,
        };
        h = mix(h, alg_tag);
        h = mix(h, totp.digits() as u64);
        h = mix(h, totp.step());
        match totp.issuer() {
            Some(iss) => {
                h = mix(h, 1);
                h = fold_str(h, iss);
            }
            None => {
                h = mix(h, 0);
            }
        }
        h = fold_str(h, totp.account_name());

        for &ts in &timestamps {
            let tok = totp.generate(ts);
            code_buf.clear();
            if write!(&mut code_buf, "{tok}").is_err() {
                return REJECTED;
            }
            h = fold_str(h, &code_buf);
            total_codes += 1;
        }
    }

    if pos != n {
        return REJECTED;
    }

    mix(h, total_codes)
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
