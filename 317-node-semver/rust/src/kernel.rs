use std::cmp::Ordering;

use node_semver::{Range, Version};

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
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline]
fn read_u16_le(data: &[u8], pos: usize) -> usize {
    u16::from_le_bytes([data[pos], data[pos + 1]]) as usize
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

#[inline]
fn ord_code(o: Ordering) -> u64 {
    match o {
        Ordering::Less => 0,
        Ordering::Equal => 1,
        Ordering::Greater => 2,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 12 || &data[0..4] != b"NSVR" {
        return REJECTED;
    }

    let num_ranges = read_u32_le(data, 4);
    let num_vers = read_u32_le(data, 8);
    if num_ranges == 0 || num_vers == 0 {
        return REJECTED;
    }

    let mut h = mix(mix(FNV_OFFSET, num_ranges as u64), num_vers as u64);
    let mut pos = 12usize;

    // Phase 1: Parse all version strings
    let mut versions: Vec<Version> = Vec::with_capacity(num_vers);
    for _ in 0..num_vers {
        if pos + 2 > n {
            return REJECTED;
        }
        let vlen = read_u16_le(data, pos);
        pos += 2;
        if pos + vlen > n {
            return REJECTED;
        }
        let raw = match core::str::from_utf8(&data[pos..pos + vlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += vlen;

        match Version::parse(raw) {
            Ok(v) => {
                h = mix(h, 1);
                h = mix(h, v.major);
                h = mix(h, v.minor);
                h = mix(h, v.patch);
                h = mix(h, if v.is_prerelease() { 1 } else { 0 });
                let s = v.to_string();
                h = fold_str(h, &s);
                versions.push(v);
            }
            Err(_) => {
                h = mix(h, 0);
            }
        }
    }

    let vcount = versions.len();
    if vcount == 0 {
        return REJECTED;
    }

    for ci in 0..vcount {
        let next_idx = (ci + 1) % vcount;
        let jump_idx = (ci * 7 + 13) % vcount;
        h = mix(h, ord_code(versions[ci].cmp(&versions[next_idx])));
        h = mix(h, ord_code(versions[ci].cmp(&versions[jump_idx])));
    }

    // Phase 2: Parse all range strings + min_version
    let mut ranges: Vec<Range> = Vec::with_capacity(num_ranges);
    for _ in 0..num_ranges {
        if pos + 2 > n {
            return REJECTED;
        }
        let rlen = read_u16_le(data, pos);
        pos += 2;
        if pos + rlen > n {
            return REJECTED;
        }
        let raw = match core::str::from_utf8(&data[pos..pos + rlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += rlen;

        match Range::parse(raw) {
            Ok(r) => {
                h = mix(h, 1);
                let rs = r.to_string();
                h = fold_str(h, &rs);
                match r.min_version() {
                    Some(v) => {
                        h = mix(h, 1);
                        h = mix(h, v.major);
                        h = mix(h, v.minor);
                        h = mix(h, v.patch);
                        let vs = v.to_string();
                        h = fold_str(h, &vs);
                    }
                    None => {
                        h = mix(h, 0);
                    }
                }
                ranges.push(r);
            }
            Err(_) => {
                h = mix(h, 0);
            }
        }
    }

    if pos != n {
        return REJECTED;
    }
    let rcount = ranges.len();
    if rcount == 0 {
        return REJECTED;
    }

    // Phase 3: Full satisfies matrix + max_satisfying per range
    let mut total_sat: u64 = 0;
    for mr in 0..rcount {
        let mut count: u64 = 0;
        let mut mask: u64 = FNV_OFFSET;
        let mut best_idx: Option<usize> = None;
        for mv_i in 0..vcount {
            if ranges[mr].satisfies(&versions[mv_i]) {
                count += 1;
                mask = mix(mask, mv_i as u64);
                match best_idx {
                    None => best_idx = Some(mv_i),
                    Some(bi) => {
                        if versions[mv_i].cmp(&versions[bi]) == Ordering::Greater {
                            best_idx = Some(mv_i);
                        }
                    }
                }
            }
        }
        h = mix(h, count);
        h = mix(h, mask);
        match best_idx {
            Some(bi) => {
                h = mix(h, 1);
                h = mix(h, versions[bi].major);
                h = mix(h, versions[bi].minor);
                h = mix(h, versions[bi].patch);
                let bs = versions[bi].to_string();
                h = fold_str(h, &bs);
            }
            None => {
                h = mix(h, 0);
            }
        }
        total_sat += count;
    }
    h = mix(h, total_sat);

    // Phase 4: Range set algebra (allows_any, allows_all, intersect, difference)
    let mut any_hits: u64 = 0;
    let mut all_hits: u64 = 0;
    let mut inter_hits: u64 = 0;
    let mut diff_hits: u64 = 0;
    for ar in 0..rcount {
        for k in 0..8usize {
            let rj = (ar * 13 + k * 37 + 1) % rcount;
            let any_ok = ranges[ar].allows_any(&ranges[rj]);
            let all_ok = ranges[ar].allows_all(&ranges[rj]);
            if any_ok {
                any_hits += 1;
            }
            if all_ok {
                all_hits += 1;
            }
            h = mix(h, if any_ok { 1 } else { 0 });
            h = mix(h, if all_ok { 1 } else { 0 });

            match ranges[ar].intersect(&ranges[rj]) {
                Some(ir) => {
                    inter_hits += 1;
                    h = mix(h, 1);
                    let is = ir.to_string();
                    h = fold_str(h, &is);
                    let probe_idx = (ar + rj) % vcount;
                    h = mix(h, if ir.satisfies(&versions[probe_idx]) { 1 } else { 0 });
                }
                None => {
                    h = mix(h, 0);
                }
            }

            if k == 0 {
                match ranges[ar].difference(&ranges[rj]) {
                    Some(dr) => {
                        diff_hits += 1;
                        h = mix(h, 1);
                        let ds = dr.to_string();
                        h = fold_str(h, &ds);
                    }
                    None => {
                        h = mix(h, 0);
                    }
                }
            }
        }
    }
    h = mix(h, any_hits);
    h = mix(h, all_hits);
    h = mix(h, inter_hits);
    h = mix(h, diff_hits);

    // Phase 5: Sort all valid versions and verify monotonicity
    versions.sort();
    for si in 0..vcount {
        h = mix(h, versions[si].major);
        h = mix(h, versions[si].minor);
        h = mix(h, versions[si].patch);
        h = mix(h, if versions[si].is_prerelease() { 1 } else { 0 });
        if si > 0 {
            let o = versions[si - 1].cmp(&versions[si]);
            if o == Ordering::Greater {
                return REJECTED;
            }
            h = mix(h, ord_code(o));
        }
    }

    h
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s64 ^ i);
    }
    h
}
