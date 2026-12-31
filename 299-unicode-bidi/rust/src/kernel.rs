use core::str;

use unicode_bidi::{BidiInfo, LTR_LEVEL, RTL_LEVEL};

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
    if &data[0..4] != b"BID1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut total_paragraphs = 0u64;
    let mut total_visual_runs = 0u64;
    let mut total_reordered_bytes = 0u64;

    for _ in 0..count {
        if pos + 3 > n {
            return None;
        }
        let mode = data[pos];
        let rlen = u16::from_le_bytes([data[pos + 1], data[pos + 2]]) as usize;
        pos += 3;
        if pos + rlen > n {
            return None;
        }
        let default_level = match mode {
            0 => None,
            1 => Some(LTR_LEVEL),
            2 => Some(RTL_LEVEL),
            _ => return None,
        };
        let s = str::from_utf8(&data[pos..pos + rlen]).ok()?;
        pos += rlen;

        // Full UAX #9 paragraph split & level resolution (P1-P3, X1-X10, W1-W7, N0-N2, I1-I2)
        let info = BidiInfo::new(s, default_level);
        let para_count = info.paragraphs.len();
        h = mix(h, para_count as u64);
        for lv in &info.levels {
            h = (h ^ (lv.number() as u64)).wrapping_mul(FNV_PRIME);
        }

        for para in &info.paragraphs {
            let ps = para.range.start;
            let pe = para.range.end;

            h = mix(h, ps as u64);
            h = mix(h, pe as u64);
            h = mix(h, para.level.number() as u64);

            // L1 reordered levels + L2 visual runs
            let (v_levels, runs) = info.visual_runs(para, para.range.clone());
            let rc = runs.len();
            h = mix(h, rc as u64);
            for lv in &v_levels[ps..pe] {
                h = (h ^ (lv.number() as u64)).wrapping_mul(FNV_PRIME);
            }
            for rr in &runs {
                h = mix(h, rr.start as u64);
                h = mix(h, rr.end as u64);
            }

            // Visually reordered UTF-8 line
            let reordered = info.reorder_line(para, para.range.clone());
            let rb = reordered.as_bytes();
            let wl = rb.len() as u64;
            total_reordered_bytes = total_reordered_bytes.wrapping_add(wl);
            h = fold_bytes(mix(h, wl), rb);

            total_paragraphs = total_paragraphs.wrapping_add(1);
            total_visual_runs = total_visual_runs.wrapping_add(rc as u64);
        }
    }

    if pos != n {
        return None;
    }

    h = mix(h, total_paragraphs);
    h = mix(h, total_visual_runs);
    h = mix(h, total_reordered_bytes);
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
