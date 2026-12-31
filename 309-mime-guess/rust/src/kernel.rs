use core::str;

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
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"MGS1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_hits = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    let expected_misses = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as u64;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut hits = 0u64;
    let mut misses = 0u64;

    for _ in 0..count {
        if pos + 3 > n {
            return None;
        }
        let kind = data[pos];
        let rlen = u16::from_le_bytes([data[pos + 1], data[pos + 2]]) as usize;
        pos += 3;
        if pos + rlen > n {
            return None;
        }
        let slice = &data[pos..pos + rlen];
        pos += rlen;

        let s = str::from_utf8(slice).ok()?;
        if kind == 0 {
            let g = mime_guess::from_path(s);
            let cnt = g.count() as u64;
            if cnt > 0 {
                hits += 1;
            } else {
                misses += 1;
            }
            h = mix(h, cnt);
            for mt in g.iter_raw() {
                h = fold_len_bytes(h, mt.as_bytes());
            }
        } else if kind == 1 {
            let g = mime_guess::from_ext(s);
            let cnt = g.count() as u64;
            if cnt > 0 {
                hits += 1;
            } else {
                misses += 1;
            }
            h = mix(h, cnt);
            for mt in g.iter_raw() {
                h = fold_len_bytes(h, mt.as_bytes());
            }
        } else if kind == 2 {
            match mime_guess::get_mime_extensions_str(s) {
                Some(exts) => {
                    hits += 1;
                    h = mix(h, 1);
                    h = mix(h, exts.len() as u64);
                    for &e in exts {
                        h = fold_len_bytes(h, e.as_bytes());
                    }
                }
                None => {
                    misses += 1;
                    h = mix(h, 0);
                }
            }
        } else {
            return None;
        }
    }

    if pos != n || hits != expected_hits || misses != expected_misses {
        return None;
    }

    h = mix(h, hits);
    h = mix(h, misses);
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
