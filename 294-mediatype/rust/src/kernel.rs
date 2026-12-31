use core::str::{self, FromStr};

use mediatype::{names, MediaTypeBuf, MediaTypeError, MediaTypeList, ReadParams};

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
fn error_code(err: MediaTypeError) -> u64 {
    match err {
        MediaTypeError::InvalidTypeName => 1,
        MediaTypeError::InvalidSubtypeName => 2,
        MediaTypeError::InvalidSuffix => 3,
        MediaTypeError::InvalidParams => 4,
        MediaTypeError::InvalidParamName => 5,
        MediaTypeError::InvalidParamValue => 6,
        _ => 7,
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"MTYP" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_valid = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    let expected_errors = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as u64;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut valid_count = 0u64;
    let mut err_count = 0u64;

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
            match MediaTypeBuf::from_str(s) {
                Ok(buf) => {
                    valid_count += 1;
                    h = mix(h, 1);
                    h = fold_len_bytes(h, buf.ty().as_str().as_bytes());
                    h = fold_len_bytes(h, buf.subty().as_str().as_bytes());
                    if let Some(sfx) = buf.suffix() {
                        h = mix(h, 1);
                        h = fold_len_bytes(h, sfx.as_str().as_bytes());
                    } else {
                        h = mix(h, 0);
                    }
                    let canon = buf.canonicalize();
                    h = fold_len_bytes(h, canon.as_str().as_bytes());

                    let mut pcount = 0u64;
                    for (name, value) in buf.params() {
                        h = fold_len_bytes(h, name.as_str().as_bytes());
                        let uq = value.unquoted_str();
                        h = fold_len_bytes(h, uq.as_bytes());
                        pcount += 1;
                    }
                    h = mix(h, pcount);
                }
                Err(e) => {
                    err_count += 1;
                    h = mix(h, 0);
                    h = mix(h, error_code(e));
                }
            }
        } else if kind == 1 {
            let mut item_count = 0u64;
            for item in MediaTypeList::new(s) {
                item_count += 1;
                match item {
                    Ok(mt) => {
                        valid_count += 1;
                        h = mix(h, 2);
                        let ess = mt.essence();
                        h = fold_len_bytes(h, ess.ty.as_str().as_bytes());
                        h = fold_len_bytes(h, ess.subty.as_str().as_bytes());
                        if let Some(sfx) = ess.suffix {
                            h = mix(h, 1);
                            h = fold_len_bytes(h, sfx.as_str().as_bytes());
                        } else {
                            h = mix(h, 0);
                        }
                        if let Some(qv) = mt.get_param(names::Q) {
                            h = mix(h, 1);
                            let uq = qv.unquoted_str();
                            h = fold_len_bytes(h, uq.as_bytes());
                        } else {
                            h = mix(h, 0);
                        }
                        let mut pcount = 0u64;
                        for (name, value) in mt.params() {
                            h = fold_len_bytes(h, name.as_str().as_bytes());
                            let uq = value.unquoted_str();
                            h = fold_len_bytes(h, uq.as_bytes());
                            pcount += 1;
                        }
                        h = mix(h, pcount);
                    }
                    Err(e) => {
                        err_count += 1;
                        h = mix(h, 3);
                        h = mix(h, error_code(e));
                    }
                }
            }
            h = mix(h, item_count);
        } else {
            return None;
        }
    }

    if pos != n || valid_count != expected_valid || err_count != expected_errors {
        return None;
    }

    h = mix(h, valid_count);
    h = mix(h, err_count);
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
