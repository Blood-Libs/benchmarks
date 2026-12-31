use std::fmt::Write as _;

use phonenumber::{country, Mode};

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

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> u64 {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as u64
}

#[inline(always)]
fn read_u16_le(data: &[u8], at: usize) -> usize {
    u16::from_le_bytes([data[at], data[at + 1]]) as usize
}

#[inline(always)]
fn source_tag(s: country::Source) -> u64 {
    match s {
        country::Source::Plus => 1,
        country::Source::Idd => 2,
        country::Source::Number => 3,
        country::Source::Default => 4,
    }
}

#[inline(always)]
fn decode_country_hint(c0: u8, c1: u8) -> Option<Option<country::Id>> {
    if c0 == 0 && c1 == 0 {
        return Some(None);
    }
    let arr = [c0, c1];
    let iso = std::str::from_utf8(&arr).ok()?;
    let id = iso.parse::<country::Id>().ok()?;
    Some(Some(id))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 16 || &data[0..4] != b"PN37" {
        return REJECTED;
    }
    let ok_count = read_u32_le(data, 4);
    let err_count = read_u32_le(data, 8);
    if ok_count == 0 {
        return REJECTED;
    }

    let mut fmt_buf = String::with_capacity(96);
    let mut pos: usize = 16;
    let mut h: u64 = FNV_OFFSET;

    // Section 1: Parseable records
    for _ in 0..ok_count {
        if pos + 4 > n {
            return REJECTED;
        }
        let c0 = data[pos];
        let c1 = data[pos + 1];
        let t_len = read_u16_le(data, pos + 2);
        pos += 4;
        if pos + t_len > n {
            return REJECTED;
        }
        let t_bytes = &data[pos..pos + t_len];
        pos += t_len;

        let hint = match decode_country_hint(c0, c1) {
            Some(v) => v,
            None => return REJECTED,
        };
        let t_str = match std::str::from_utf8(t_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let num = match phonenumber::parse(hint, t_str) {
            Ok(p) => p,
            Err(_) => return REJECTED,
        };

        h = mix(h, 0x11);
        h = mix(h, num.code().value() as u64);
        h = mix(h, source_tag(num.code().source()));
        h = mix(h, num.national().value());
        h = mix(h, num.national().zeros() as u64);
        match num.extension() {
            Some(ext) => {
                let eb: &str = ext.as_ref();
                h = mix(h, 1);
                h = fold_len_bytes(h, eb.as_bytes());
            }
            None => {
                h = mix(h, 0);
            }
        }
        h = mix(h, if num.is_valid() { 1 } else { 0 });

        // Format in ALL 4 modes and fold exact formatted bytes
        fmt_buf.clear();
        if write!(&mut fmt_buf, "{}", num.format().mode(Mode::E164)).is_err() {
            return REJECTED;
        }
        h = fold_len_bytes(h, fmt_buf.as_bytes());

        fmt_buf.clear();
        if write!(&mut fmt_buf, "{}", num.format().mode(Mode::International)).is_err() {
            return REJECTED;
        }
        h = fold_len_bytes(h, fmt_buf.as_bytes());

        fmt_buf.clear();
        if write!(&mut fmt_buf, "{}", num.format().mode(Mode::National)).is_err() {
            return REJECTED;
        }
        h = fold_len_bytes(h, fmt_buf.as_bytes());

        fmt_buf.clear();
        if write!(&mut fmt_buf, "{}", num.format().mode(Mode::Rfc3966)).is_err() {
            return REJECTED;
        }
        h = fold_len_bytes(h, fmt_buf.as_bytes());
    }

    // Section 2: Malformed / unparseable records (must ALL fail)
    for _ in 0..err_count {
        if pos + 4 > n {
            return REJECTED;
        }
        let c0 = data[pos];
        let c1 = data[pos + 1];
        let t_len = read_u16_le(data, pos + 2);
        pos += 4;
        if pos + t_len > n {
            return REJECTED;
        }
        let t_bytes = &data[pos..pos + t_len];
        pos += t_len;

        let hint = match decode_country_hint(c0, c1) {
            Some(v) => v,
            None => return REJECTED,
        };
        let t_str = match std::str::from_utf8(t_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        match phonenumber::parse(hint, t_str) {
            Ok(_) => return REJECTED,
            Err(_) => {
                h = mix(h, 0xE1);
                h = mix(h, t_len as u64);
            }
        }
    }

    if pos != n {
        return REJECTED;
    }

    h = mix(h, ok_count);
    h = mix(h, err_count);
    if h == REJECTED { h ^ 1 } else { h }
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
