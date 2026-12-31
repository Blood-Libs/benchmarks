use core::str::FromStr;

use cid::multibase::Base;
use cid::{Cid, Version};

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
fn parse_cid_exact_bytes(mut bytes: &[u8]) -> Option<Cid> {
    let cid = Cid::read_bytes(&mut bytes).ok()?;
    if !bytes.is_empty() {
        return None;
    }
    Some(cid)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"CID1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_valid = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    let expected_malformed = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as u64;
    if count == 0 || expected_valid + expected_malformed != (count as u64) {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut valid_seen = 0u64;
    let mut malformed_seen = 0u64;

    for _ in 0..count {
        if pos + 3 > n {
            return None;
        }
        let kind = data[pos];
        let rec_len = u16::from_le_bytes([data[pos + 1], data[pos + 2]]) as usize;
        pos += 3;
        if pos + rec_len > n {
            return None;
        }
        let rec = &data[pos..pos + rec_len];
        pos += rec_len;

        if kind <= 3 {
            let cid = if kind <= 2 {
                let s = core::str::from_utf8(rec).ok()?;
                Cid::from_str(s).ok()?
            } else {
                parse_cid_exact_bytes(rec)?
            };
            valid_seen += 1;

            let mh = cid.hash();
            let digest = mh.digest();
            let ver_u64: u64 = cid.version().into();
            h = mix(h, kind as u64);
            h = mix(h, ver_u64);
            h = mix(h, cid.codec());
            h = mix(h, mh.code());
            h = mix(h, mh.size() as u64);
            h = fold_bytes(h, digest);

            let wire = cid.to_bytes();
            if wire.len() != cid.encoded_len() {
                return None;
            }
            h = mix(h, wire.len() as u64);
            h = fold_bytes(h, &wire);

            let cid2 = parse_cid_exact_bytes(&wire)?;
            if cid2 != cid {
                return None;
            }

            if cid.version() == Version::V0 {
                let s0 = cid.to_string_of_base(Base::Base58Btc).ok()?;
                let s0b = s0.as_bytes();
                h = mix(h, s0b.len() as u64);
                h = fold_bytes(h, s0b);
            }

            let cid_v1 = cid.into_v1().ok()?;
            let s32 = cid_v1.to_string_of_base(Base::Base32Lower).ok()?;
            let s32b = s32.as_bytes();
            h = mix(h, s32b.len() as u64);
            h = fold_bytes(h, s32b);

            let s58 = cid_v1.to_string_of_base(Base::Base58Btc).ok()?;
            let s58b = s58.as_bytes();
            h = mix(h, s58b.len() as u64);
            h = fold_bytes(h, s58b);
        } else if kind == 4 {
            if let Ok(s) = core::str::from_utf8(rec) {
                if Cid::from_str(s).is_ok() {
                    return None;
                }
            }
            malformed_seen += 1;
            h = mix(h, 0x84);
            h = mix(h, rec_len as u64);
        } else if kind == 5 {
            if parse_cid_exact_bytes(rec).is_some() {
                return None;
            }
            malformed_seen += 1;
            h = mix(h, 0x85);
            h = mix(h, rec_len as u64);
        } else {
            return None;
        }
    }

    if pos != n || valid_seen != expected_valid || malformed_seen != expected_malformed {
        return None;
    }

    h = mix(h, valid_seen);
    h = mix(h, malformed_seen);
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
