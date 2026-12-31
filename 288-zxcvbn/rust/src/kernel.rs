use core::str;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"ZXV1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut ui_refs: Vec<&str> = Vec::with_capacity(4);

    for _ in 0..count {
        if pos >= n {
            return None;
        }
        let pw_len = data[pos] as usize;
        pos += 1;
        if pos + pw_len > n {
            return None;
        }
        let pw = str::from_utf8(&data[pos..pos + pw_len]).ok()?;
        pos += pw_len;

        if pos >= n {
            return None;
        }
        let ui_count = data[pos] as usize;
        pos += 1;
        ui_refs.clear();
        for _ in 0..ui_count {
            if pos >= n {
                return None;
            }
            let u_len = data[pos] as usize;
            pos += 1;
            if pos + u_len > n {
                return None;
            }
            let u_str = str::from_utf8(&data[pos..pos + u_len]).ok()?;
            ui_refs.push(u_str);
            pos += u_len;
        }

        let entropy = zxcvbn::zxcvbn(pw, &ui_refs);
        let score_u64 = u8::from(entropy.score()) as u64;
        h = mix(h, score_u64);
        h = mix(h, entropy.guesses());
    }

    if pos != n {
        return None;
    }

    h = mix(h, count as u64);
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
