use core::str;

use rust_stemmers::{Algorithm, Stemmer};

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

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"SNW1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_word_bytes =
        u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    if count == 0 {
        return None;
    }

    // Pre-create all 6 Stemmers once outside the hot loop.
    let stemmers = [
        Stemmer::create(Algorithm::English),
        Stemmer::create(Algorithm::Portuguese),
        Stemmer::create(Algorithm::Spanish),
        Stemmer::create(Algorithm::French),
        Stemmer::create(Algorithm::German),
        Stemmer::create(Algorithm::Italian),
    ];

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut total_word_bytes = 0u64;
    let mut total_stem_bytes = 0u64;

    for _ in 0..count {
        if pos + 2 > n {
            return None;
        }
        let lang_id = data[pos];
        let wlen = data[pos + 1] as usize;
        pos += 2;
        if lang_id >= 6 || pos + wlen > n {
            return None;
        }
        let word_slice = &data[pos..pos + wlen];
        pos += wlen;
        total_word_bytes += wlen as u64;

        let word = str::from_utf8(word_slice).ok()?;
        let stemmed = stemmers[lang_id as usize].stem(word);
        let sb = stemmed.as_bytes();
        let slen = sb.len() as u64;
        total_stem_bytes += slen;

        h = mix(h, lang_id as u64);
        h = mix(h, slen);
        h = fold_bytes(h, sb);
    }

    if pos != n || total_word_bytes != expected_word_bytes {
        return None;
    }

    h = mix(h, count as u64);
    h = mix(h, total_stem_bytes);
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
