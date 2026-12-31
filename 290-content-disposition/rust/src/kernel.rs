use core::str;

use content_disposition::{parse_content_disposition, DispositionType};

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

/// Zero-allocation anti-path-traversal & control-character filename sanitizer
/// matching `content_disposition.sanitize_filename_into` bit-for-bit.
fn sanitize_filename_into(raw: &[u8], out: &mut [u8]) -> Option<usize> {
    let n = raw.len();
    if n == 0 {
        return None;
    }
    let mut base = 0usize;
    let mut i = n;
    while i > 0 {
        i -= 1;
        let b = raw[i];
        if b == b'/' || b == b'\\' {
            base = i + 1;
            break;
        }
    }
    if base >= n {
        return None;
    }
    let cap = out.len();
    let mut w = 0usize;
    for &b in &raw[base..n] {
        if b >= 0x20 && b != 0x7F {
            if w >= cap {
                return None;
            }
            out[w] = b;
            w += 1;
        }
    }
    let mut s = 0usize;
    while s < w && out[s] == b' ' {
        s += 1;
    }
    let mut e = w;
    while e > s && out[e - 1] == b' ' {
        e -= 1;
    }
    let final_len = e - s;
    if final_len == 0 {
        return None;
    }
    if s > 0 {
        out.copy_within(s..e, 0);
    }
    if final_len == 1 && out[0] == b'.' {
        return None;
    }
    if final_len == 2 && out[0] == b'.' && out[1] == b'.' {
        return None;
    }
    Some(final_len)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"CDIS" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_full = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    let expected_san = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as u64;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut with_full = 0u64;
    let mut with_san = 0u64;
    let mut san_buf = [0u8; 512];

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

        let s = str::from_utf8(slice).ok()?;
        let parsed = parse_content_disposition(s);

        match &parsed.disposition {
            DispositionType::Inline => {
                h = mix(h, 1);
            }
            DispositionType::Attachment => {
                h = mix(h, 2);
            }
            DispositionType::FormData => {
                h = mix(h, 3);
            }
            DispositionType::Extension(ext) => {
                let eb = ext.as_bytes();
                h = mix(h, 4);
                h = fold_bytes(mix(h, eb.len() as u64), eb);
            }
        }

        if let Some(full) = parsed.filename_full() {
            with_full += 1;
            let fb = full.as_bytes();
            h = mix(h, 1);
            h = fold_bytes(mix(h, fb.len() as u64), fb);

            if let Some(slen) = sanitize_filename_into(fb, &mut san_buf) {
                with_san += 1;
                h = mix(h, 1);
                h = fold_bytes(mix(h, slen as u64), &san_buf[..slen]);
            } else {
                h = mix(h, 0);
            }
        } else {
            h = mix(h, 0);
            h = mix(h, 0);
        }
    }

    if pos != n || with_full != expected_full || with_san != expected_san {
        return None;
    }

    h = mix(h, with_full);
    h = mix(h, with_san);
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
