use codeowners::Owner;
use std::io::Cursor;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn read_u32_le(data: &[u8], pos: &mut usize) -> Option<usize> {
    if *pos + 4 > data.len() {
        return None;
    }
    let arr: [u8; 4] = [data[*pos], data[*pos + 1], data[*pos + 2], data[*pos + 3]];
    *pos += 4;
    Some(u32::from_le_bytes(arr) as usize)
}

#[inline(always)]
fn read_u16_le(data: &[u8], pos: &mut usize) -> Option<usize> {
    if *pos + 2 > data.len() {
        return None;
    }
    let arr: [u8; 2] = [data[*pos], data[*pos + 1]];
    *pos += 2;
    Some(u16::from_le_bytes(arr) as usize)
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut pos: usize = 0;
    let cfg_len = match read_u32_le(data, &mut pos) {
        Some(n) if n > 0 && pos + n <= data.len() => n,
        _ => return REJECTED,
    };
    let cfg_bytes = &data[pos..pos + cfg_len];
    pos += cfg_len;

    let path_count = match read_u32_le(data, &mut pos) {
        Some(n) if n > 0 => n,
        _ => return REJECTED,
    };

    let owners = codeowners::from_reader(Cursor::new(cfg_bytes));

    let mut h: u64 = FNV_OFFSET;
    let mut matched_count: u64 = 0;
    let mut total_owners: u64 = 0;

    for _ in 0..path_count {
        let plen = match read_u16_le(data, &mut pos) {
            Some(n) if pos + n <= data.len() => n,
            _ => return REJECTED,
        };
        let path_str = match core::str::from_utf8(&data[pos..pos + plen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += plen;

        match owners.of(path_str) {
            Some(list) => {
                matched_count += 1;
                h = mix(h, 1);
                h = mix(h, list.len() as u64);
                for owner in list {
                    total_owners += 1;
                    let (kind_code, text): (u64, &[u8]) = match owner {
                        Owner::Username(u) => (1, u.as_bytes()),
                        Owner::Team(t) => (2, t.as_bytes()),
                        Owner::Email(e) => (3, e.as_bytes()),
                    };
                    h = mix(h, kind_code);
                    h = mix(h, text.len() as u64);
                    h = fold_bytes(h, text);
                }
            }
            None => {
                h = mix(h, 0);
                h = mix(h, 0);
            }
        }
    }

    if pos != data.len() {
        return REJECTED;
    }

    h = mix(h, path_count as u64);
    h = mix(h, matched_count);
    h = mix(h, total_owners);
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
