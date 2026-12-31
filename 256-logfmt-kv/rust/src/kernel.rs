const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let text = match std::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut line_count: u64 = 0;
    let mut total_pairs: u64 = 0;

    for line in text.lines() {
        if line.is_empty() {
            continue;
        }
        line_count += 1;
        let pairs = logfmt::parse(line);
        let line_pairs = pairs.len() as u64;
        for pair in &pairs {
            let kb = pair.key.as_bytes();
            h = mix(h, kb.len() as u64);
            h = fold_bytes(h, kb);
            match &pair.val {
                Some(v) => {
                    let vb = v.as_bytes();
                    h = mix(h, 1);
                    h = fold_bytes(h, vb);
                    h = mix(h, vb.len() as u64);
                }
                None => {
                    h = mix(h, 0);
                }
            }
        }
        total_pairs += line_pairs;
        h = mix(h, line_pairs);
    }

    if line_count == 0 {
        return REJECTED;
    }

    h = mix(h, line_count);
    h = mix(h, total_pairs);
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
