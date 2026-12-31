use java_properties::{LineContent, PropertiesIter};
use std::io::Cursor;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let mut h: u64 = FNV_OFFSET;
    let mut entry_count: u64 = 0;
    let mut comment_count: u64 = 0;

    let iter = PropertiesIter::new(Cursor::new(data));
    for line_res in iter {
        let line = match line_res {
            Ok(l) => l,
            Err(_) => return REJECTED,
        };
        match line.consume_content() {
            LineContent::Comment(_) => {
                comment_count += 1;
            }
            LineContent::KVPair(key, val) => {
                entry_count += 1;
                let kb = key.as_bytes();
                let vb = val.as_bytes();
                h = mix(h, kb.len() as u64);
                h = fold_bytes(h, kb);
                h = mix(h, vb.len() as u64);
                h = fold_bytes(h, vb);
            }
        }
    }

    h = mix(h, entry_count);
    h = mix(h, comment_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}
