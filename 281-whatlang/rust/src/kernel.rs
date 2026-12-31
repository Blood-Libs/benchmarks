use core::str;
use whatlang::Script;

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
fn script_id(s: Script) -> u64 {
    match s {
        Script::Arabic => 0,
        Script::Armenian => 1,
        Script::Bengali => 2,
        Script::Cyrillic => 3,
        Script::Devanagari => 4,
        Script::Ethiopic => 5,
        Script::Georgian => 6,
        Script::Greek => 7,
        Script::Gujarati => 8,
        Script::Gurmukhi => 9,
        Script::Hangul => 10,
        Script::Hebrew => 11,
        Script::Hiragana => 12,
        Script::Kannada => 13,
        Script::Katakana => 14,
        Script::Khmer => 15,
        Script::Latin => 16,
        Script::Malayalam => 17,
        Script::Mandarin => 18,
        Script::Myanmar => 19,
        Script::Oriya => 20,
        Script::Sinhala => 21,
        Script::Tamil => 22,
        Script::Telugu => 23,
        Script::Thai => 24,
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"WTL1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_some = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut some_count = 0u64;
    let mut none_count = 0u64;

    for _ in 0..count {
        if pos + 2 > n {
            return None;
        }
        let rlen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pos + rlen > n {
            return None;
        }
        let slice = &data[pos..pos + rlen];
        pos += rlen;

        let res = str::from_utf8(slice).ok().and_then(whatlang::detect);
        if let Some(info) = res {
            some_count += 1;
            h = mix(h, 1);
            h = fold_bytes(h, info.lang().code().as_bytes());
            h = mix(h, script_id(info.script()));
            h = mix(h, if info.is_reliable() { 1 } else { 0 });
        } else {
            none_count += 1;
            h = mix(h, 0);
        }
    }

    if pos != n || some_count != expected_some {
        return None;
    }

    h = mix(h, some_count);
    h = mix(h, none_count);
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
