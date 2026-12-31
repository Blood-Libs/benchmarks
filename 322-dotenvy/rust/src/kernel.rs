use std::io::Cursor;

use dotenvy::{Error, from_read_iter};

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

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 16 || &data[0..4] != b"ENV1" {
        return REJECTED;
    }
    let doc_count = read_u32_le(data, 4);
    let expected_ok = read_u32_le(data, 8);
    let expected_err = read_u32_le(data, 12);
    if doc_count == 0 {
        return REJECTED;
    }

    let mut pos: usize = 16;
    let mut h: u64 = FNV_OFFSET;
    let mut ok_entries: u64 = 0;
    let mut err_entries: u64 = 0;

    for _ in 0..doc_count {
        if pos + 5 > n {
            return REJECTED;
        }
        let flags = data[pos];
        if flags > 1 {
            return REJECTED;
        }
        let dlen = read_u32_le(data, pos + 1) as usize;
        pos += 5;
        if pos + dlen > n {
            return REJECTED;
        }
        let doc = &data[pos..pos + dlen];
        pos += dlen;

        h = mix(h, 0xD07E);
        h = mix(h, dlen as u64);

        for item in from_read_iter(Cursor::new(doc)) {
            match item {
                Ok((key, val)) => {
                    ok_entries += 1;
                    h = mix(h, 1);
                    h = fold_len_bytes(h, key.as_bytes());
                    h = fold_len_bytes(h, val.as_bytes());
                }
                Err(Error::LineParse(line, err_pos)) => {
                    err_entries += 1;
                    h = mix(h, 2);
                    h = fold_len_bytes(h, line.as_bytes());
                    h = mix(h, err_pos as u64);
                }
                Err(Error::Io(_)) => {
                    err_entries += 1;
                    h = mix(h, 3);
                }
                Err(_) => return REJECTED,
            }
        }
    }

    if pos != n || ok_entries != expected_ok || err_entries != expected_err {
        return REJECTED;
    }

    h = mix(h, ok_entries);
    h = mix(h, err_entries);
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
