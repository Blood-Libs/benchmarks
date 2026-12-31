use core::str;

use data_url::{DataUrl, DataUrlError};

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
    if &data[0..4] != b"DURL" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_ok = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    let max_decoded = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as usize;
    if count == 0 || max_decoded > 4080 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut ok_count = 0u64;
    let mut err_count = 0u64;

    // Single reusable decode buffer across all records (zero reallocations).
    let mut out: Vec<u8> = Vec::with_capacity(max_decoded.saturating_add(64));

    for _ in 0..count {
        if pos + 4 > n {
            return None;
        }
        let rlen = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if pos + rlen > n {
            return None;
        }
        let slice = &data[pos..pos + rlen];
        pos += rlen;

        let s = str::from_utf8(slice).ok()?;
        match DataUrl::process(s) {
            Err(DataUrlError::NotADataUrl) => {
                err_count += 1;
                h = mix(h, 0xE1);
            }
            Err(DataUrlError::NoComma) => {
                err_count += 1;
                h = mix(h, 0xE2);
            }
            Ok(url) => {
                out.clear();
                match url.decode(|bytes| {
                    out.extend_from_slice(bytes);
                    Ok::<_, ()>(())
                }) {
                    Err(_) => {
                        err_count += 1;
                        h = mix(h, 0xE3);
                    }
                    Ok(frag) => {
                        ok_count += 1;
                        h = mix(h, 1);

                        let mime = url.mime_type();
                        let tb = mime.type_.as_bytes();
                        h = fold_bytes(mix(h, tb.len() as u64), tb);
                        let sb = mime.subtype.as_bytes();
                        h = fold_bytes(mix(h, sb.len() as u64), sb);
                        h = mix(h, mime.parameters.len() as u64);

                        h = fold_bytes(mix(h, out.len() as u64), &out);

                        if let Some(f) = frag {
                            let enc = f.to_percent_encoded();
                            let fb = enc.as_bytes();
                            h = mix(h, 1);
                            h = fold_bytes(mix(h, fb.len() as u64), fb);
                        } else {
                            h = mix(h, 0);
                        }
                    }
                }
            }
        }
    }

    if pos != n || ok_count != expected_ok {
        return None;
    }

    h = mix(h, ok_count);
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
