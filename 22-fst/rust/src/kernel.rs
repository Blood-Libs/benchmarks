use fst::automaton::{Levenshtein, Subsequence};
use fst::map::IndexedValue;
use fst::{IntoStreamer, Map, MapBuilder, Streamer};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_lookup(h: u64, found: bool, val: u64) -> u64 {
    if found {
        mix(h, val.wrapping_add(1))
    } else {
        mix(h, 0)
    }
}

#[inline]
fn find_byte(data: &[u8], from: usize, end: usize, target: u8) -> Option<usize> {
    let mut i = from;
    while i < end {
        if data[i] == target {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn parse_u64_ascii(b: &[u8]) -> Option<u64> {
    if b.is_empty() {
        return None;
    }
    let mut acc: u64 = 0;
    for &c in b {
        if c < b'0' || c > b'9' {
            return None;
        }
        let d = (c - b'0') as u64;
        if acc > (u64::MAX - d) / 10 {
            return None;
        }
        acc = acc * 10 + d;
    }
    Some(acc)
}

fn build_map_from_section(data: &[u8], start: usize, end: usize) -> Option<Map<Vec<u8>>> {
    let mut builder = MapBuilder::memory();
    let mut pos = start;
    while pos < end {
        let line_end = find_byte(data, pos, end, b'\n').unwrap_or(end);
        if line_end > pos {
            let tab = find_byte(data, pos, line_end, b'\t')?;
            if tab == pos || tab + 1 >= line_end {
                return None;
            }
            let key = &data[pos..tab];
            let val = parse_u64_ascii(&data[tab + 1..line_end])?;
            builder.insert(key, val).ok()?;
        }
        pos = line_end + 1;
    }
    let map = builder.into_map();
    if map.is_empty() {
        return None;
    }
    Some(map)
}

#[inline]
fn fold_entry(h0: u64, key: &[u8], val: u64) -> u64 {
    let h = mix(h0, key.len() as u64);
    let h = fold_bytes(h, key);
    mix(h, val)
}

#[inline]
fn fold_op_entry(h0: u64, key: &[u8], vals: &[IndexedValue]) -> u64 {
    let mut mask: u64 = 0;
    let mut v0: u64 = 0;
    let mut v1: u64 = 0;
    for iv in vals {
        if iv.index == 0 {
            mask |= 1;
            v0 = iv.value;
        } else if iv.index == 1 {
            mask |= 2;
            v1 = iv.value;
        }
    }
    let h = mix(h0, key.len() as u64);
    let h = fold_bytes(h, key);
    let h = mix(h, mask);
    let h = mix(h, v0);
    mix(h, v1)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let s1 = match find_byte(data, 0, n, 0) {
        Some(i) => i,
        None => return REJECTED,
    };
    let s2 = match find_byte(data, s1 + 1, n, 0) {
        Some(i) => i,
        None => return REJECTED,
    };
    let s3 = match find_byte(data, s2 + 1, n, 0) {
        Some(i) => i,
        None => return REJECTED,
    };
    if s1 == 0 || s2 <= s1 + 1 || s3 <= s2 + 1 || s3 + 1 >= n {
        return REJECTED;
    }

    let r1 = match find_byte(data, s2 + 1, s3, 0x1e) {
        Some(i) => i,
        None => return REJECTED,
    };
    let r2 = match find_byte(data, r1 + 1, s3, 0x1e) {
        Some(i) => i,
        None => return REJECTED,
    };

    // 1. Build FST #1 from Section 1
    let map1 = match build_map_from_section(data, 0, s1) {
        Some(m) => m,
        None => return REJECTED,
    };
    let mut h = mix(FNV_OFFSET, map1.len() as u64);

    // 2. Exact point lookups from Section 2
    let mut probe_count: u64 = 0;
    let mut hit_count: u64 = 0;
    let mut pos = s1 + 1;
    while pos < s2 {
        let line_end = find_byte(data, pos, s2, b'\n').unwrap_or(s2);
        if line_end > pos {
            let key = &data[pos..line_end];
            match map1.get(key) {
                Some(v) => {
                    hit_count += 1;
                    h = fold_lookup(h, true, v);
                }
                None => {
                    h = fold_lookup(h, false, 0);
                }
            }
            probe_count += 1;
        }
        pos = line_end + 1;
    }
    if probe_count == 0 {
        return REJECTED;
    }
    h = mix(h, probe_count);
    h = mix(h, hit_count);

    // 3a. Inclusive range queries [lo, hi]
    let mut range_q_count: u64 = 0;
    pos = s2 + 1;
    while pos < r1 {
        let line_end = find_byte(data, pos, r1, b'\n').unwrap_or(r1);
        if line_end > pos {
            let tab = match find_byte(data, pos, line_end, b'\t') {
                Some(i) => i,
                None => return REJECTED,
            };
            let lo = &data[pos..tab];
            let hi = &data[tab + 1..line_end];
            let mut st = map1.range().ge(lo).le(hi).into_stream();
            let mut count: u64 = 0;
            while let Some((k, v)) = st.next() {
                h = fold_entry(h, k, v);
                count += 1;
            }
            h = mix(h, count);
            range_q_count += 1;
        }
        pos = line_end + 1;
    }
    h = mix(h, range_q_count);

    // 3b. Subsequence automaton queries
    let mut subseq_q_count: u64 = 0;
    pos = r1 + 1;
    while pos < r2 {
        let line_end = find_byte(data, pos, r2, b'\n').unwrap_or(r2);
        if line_end > pos {
            let pat = match std::str::from_utf8(&data[pos..line_end]) {
                Ok(s) => s,
                Err(_) => return REJECTED,
            };
            let aut = Subsequence::new(pat);
            let mut st = map1.search(aut).into_stream();
            let mut count: u64 = 0;
            while let Some((k, v)) = st.next() {
                h = fold_entry(h, k, v);
                count += 1;
            }
            h = mix(h, count);
            subseq_q_count += 1;
        }
        pos = line_end + 1;
    }
    h = mix(h, subseq_q_count);

    // 3c. Levenshtein distance-1/2 automaton queries
    let mut lev_q_count: u64 = 0;
    pos = r2 + 1;
    while pos < s3 {
        let line_end = find_byte(data, pos, s3, b'\n').unwrap_or(s3);
        if line_end > pos {
            let tab = match find_byte(data, pos, line_end, b'\t') {
                Some(i) => i,
                None => return REJECTED,
            };
            if tab == pos || tab + 1 >= line_end {
                return REJECTED;
            }
            let term = match std::str::from_utf8(&data[pos..tab]) {
                Ok(s) => s,
                Err(_) => return REJECTED,
            };
            let dist = match parse_u64_ascii(&data[tab + 1..line_end]) {
                Some(d) => d,
                None => return REJECTED,
            };
            if dist > 2 {
                return REJECTED;
            }
            let aut = match Levenshtein::new(term, dist as u32) {
                Ok(a) => a,
                Err(_) => return REJECTED,
            };
            let mut st = map1.search(aut).into_stream();
            let mut count: u64 = 0;
            while let Some((k, v)) = st.next() {
                h = fold_entry(h, k, v);
                count += 1;
            }
            h = mix(h, count);
            lev_q_count += 1;
        }
        pos = line_end + 1;
    }
    h = mix(h, lev_q_count);

    // 4. Build FST #2 from Section 4
    let map2 = match build_map_from_section(data, s3 + 1, n) {
        Some(m) => m,
        None => return REJECTED,
    };
    h = mix(h, map2.len() as u64);

    // 5. Streaming multi-FST union & intersection (order-independent IndexedValue fold)
    let mut u_st = map1.op().add(&map2).union();
    let mut union_count: u64 = 0;
    while let Some((k, vals)) = u_st.next() {
        h = fold_op_entry(h, k, vals);
        union_count += 1;
    }
    h = mix(h, union_count);

    let mut i_st = map1.op().add(&map2).intersection();
    let mut inter_count: u64 = 0;
    while let Some((k, vals)) = i_st.next() {
        h = fold_op_entry(h, k, vals);
        inter_count += 1;
    }
    mix(h, inter_count)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ seed64 ^ i);
    }
    h
}
