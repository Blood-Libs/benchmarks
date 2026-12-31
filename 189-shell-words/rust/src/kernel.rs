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

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut sw_lines: u64 = 0;
    let mut shlex_lines: u64 = 0;
    let mut total_words: u64 = 0;

    while pos < n {
        if n - pos < 5 {
            return REJECTED;
        }
        let mode = data[pos];
        let blen = u32::from_be_bytes([
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
            data[pos + 4],
        ]) as usize;
        pos += 5;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let line_bytes = &data[pos..pos + blen];
        pos += blen;

        let line = match core::str::from_utf8(line_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        h = mix(h, mode as u64);
        h = mix(h, blen as u64);

        if mode == 0 {
            let words = match shell_words::split(line) {
                Ok(w) => w,
                Err(_) => return REJECTED,
            };
            let count = words.len() as u64;
            for arg in &words {
                let ab = arg.as_bytes();
                h = mix(h, ab.len() as u64);
                h = fold_bytes(h, ab);
                let quoted = shell_words::quote(arg);
                let qb = quoted.as_bytes();
                h = mix(h, qb.len() as u64);
                h = fold_bytes(h, qb);
            }
            h = mix(h, count);
            total_words += count;
            sw_lines += 1;
        } else if mode == 1 {
            let words = match shlex::split(line) {
                Some(w) => w,
                None => return REJECTED,
            };
            let count = words.len() as u64;
            for arg in &words {
                let ab = arg.as_bytes();
                h = mix(h, ab.len() as u64);
                h = fold_bytes(h, ab);
                let quoted = match shlex::try_quote(arg) {
                    Ok(q) => q,
                    Err(_) => return REJECTED,
                };
                let qb = quoted.as_bytes();
                h = mix(h, qb.len() as u64);
                h = fold_bytes(h, qb);
            }
            h = mix(h, count);
            total_words += count;
            shlex_lines += 1;
        } else {
            return REJECTED;
        }
    }

    let total_lines = sw_lines + shlex_lines;
    if total_lines == 0 {
        return REJECTED;
    }
    h = mix(h, sw_lines);
    h = mix(h, shlex_lines);
    h = mix(h, total_lines);
    h = mix(h, total_words);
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
