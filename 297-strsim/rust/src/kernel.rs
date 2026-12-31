use strsim::{
    damerau_levenshtein, hamming, jaro, jaro_winkler, levenshtein,
    normalized_damerau_levenshtein, normalized_levenshtein, osa_distance, sorensen_dice,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const HAMMING_ERR: u64 = u64::MAX;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn quant(score: f64) -> u64 {
    (score * 1_000_000.0).round() as u64
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"STR1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_bytes = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut total_bytes = 0u64;

    for _ in 0..count {
        if pos + 4 > n {
            return None;
        }
        let len_a = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        let len_b = u16::from_le_bytes([data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if pos + len_a + len_b > n {
            return None;
        }
        let a_bytes = &data[pos..pos + len_a];
        pos += len_a;
        let b_bytes = &data[pos..pos + len_b];
        pos += len_b;
        total_bytes += (len_a + len_b) as u64;

        let a = std::str::from_utf8(a_bytes).ok()?;
        let b = std::str::from_utf8(b_bytes).ok()?;

        let ham = match hamming(a, b) {
            Ok(d) => d as u64,
            Err(_) => HAMMING_ERR,
        };
        let lev = levenshtein(a, b) as u64;
        let nlev = quant(normalized_levenshtein(a, b));
        let osa = osa_distance(a, b) as u64;
        let dl = damerau_levenshtein(a, b) as u64;
        let ndl = quant(normalized_damerau_levenshtein(a, b));
        let jr = quant(jaro(a, b));
        let jw = quant(jaro_winkler(a, b));
        let sd = quant(sorensen_dice(a, b));

        h = mix(h, ham);
        h = mix(h, lev);
        h = mix(h, nlev);
        h = mix(h, osa);
        h = mix(h, dl);
        h = mix(h, ndl);
        h = mix(h, jr);
        h = mix(h, jw);
        h = mix(h, sd);
    }

    if pos != n || total_bytes != expected_bytes {
        return None;
    }

    h = mix(h, count as u64);
    h = mix(h, total_bytes);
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
