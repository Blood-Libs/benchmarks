use spdx::{Expression, Licensee};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const ACCEPTED_NAMES: [&str; 8] = [
    "MIT",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "ISC",
    "Zlib",
    "CC0-1.0",
    "Unlicense",
];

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
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

fn build_accepted() -> Option<Vec<Licensee>> {
    let mut out = Vec::with_capacity(ACCEPTED_NAMES.len());
    for name in ACCEPTED_NAMES {
        out.push(Licensee::parse(name).ok()?);
    }
    Some(out)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let Some(accepted) = build_accepted() else {
        return REJECTED;
    };

    let Ok(text) = std::str::from_utf8(data) else {
        return REJECTED;
    };

    let mut h = FNV_OFFSET;
    let mut valid_count: u64 = 0;
    let mut ok_count: u64 = 0;
    let mut line_count: u64 = 0;

    for raw_line in text.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.is_empty() {
            continue;
        }
        match Expression::parse(line) {
            Err(_) => {
                h = mix(h, 0);
            }
            Ok(expr) => {
                valid_count += 1;
                h = mix(h, 1);
                let ok = expr.evaluate(|req| accepted.iter().any(|lic| lic.satisfies(req)));
                if ok {
                    ok_count += 1;
                    h = mix(h, 1);
                    let Ok(min_reqs) = expr.minimized_requirements(accepted.iter()) else {
                        return REJECTED;
                    };
                    h = mix(h, min_reqs.len() as u64);
                    for req in min_reqs {
                        let canonical = req.to_string();
                        h = fold_str(h, &canonical);
                    }
                } else {
                    h = mix(h, 0);
                    h = mix(h, 0);
                }
            }
        }
        line_count += 1;
    }

    if line_count == 0 {
        return REJECTED;
    }
    mix(mix(mix(h, valid_count), ok_count), line_count)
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
