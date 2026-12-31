use std::str::FromStr;

use cpe_nistir::{Attribute, Relation, Wfn, compare_wfns};
use packageurl::PackageUrl;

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
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

#[inline]
fn read_u16_le(data: &[u8], pos: usize) -> usize {
    u16::from_le_bytes([data[pos], data[pos + 1]]) as usize
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

/// Combine 11 per-attribute NIST IR 7696 relations per Table 7-2:
/// `0 = Equal`, `1 = Superset`, `2 = Subset`, `3 = Disjoint`.
/// Returns `None` if any attribute is `Relation::Undefined` (wildcard in target).
#[inline]
fn combine_relations(rels: &[(Attribute, Relation); 11]) -> Option<u64> {
    let mut has_sub = false;
    let mut has_sup = false;
    for &(_, r) in rels {
        match r {
            Relation::Equal => {}
            Relation::Superset => has_sup = true,
            Relation::Subset => has_sub = true,
            Relation::Disjoint => return Some(3),
            Relation::Undefined => return None,
        }
    }
    if has_sub && has_sup {
        Some(3)
    } else if has_sup {
        Some(1)
    } else if has_sub {
        Some(2)
    } else {
        Some(0)
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 16 || &data[0..4] != b"PCPE" {
        return REJECTED;
    }

    let num_purls = read_u32_le(data, 4);
    let num_cpes = read_u32_le(data, 8);
    let num_pairs = read_u32_le(data, 12);
    if num_purls == 0 || num_cpes == 0 || num_pairs == 0 {
        return REJECTED;
    }

    let mut h = mix(
        mix(mix(FNV_OFFSET, num_purls as u64), num_cpes as u64),
        num_pairs as u64,
    );
    let mut pos = 16usize;

    // Phase 1: Parse + canonicalize all Package URLs (ECMA-427 / PURL 1.0)
    for _ in 0..num_purls {
        if pos + 2 > n {
            return REJECTED;
        }
        let slen = read_u16_le(data, pos);
        pos += 2;
        if pos + slen > n {
            return REJECTED;
        }
        let raw = match core::str::from_utf8(&data[pos..pos + slen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += slen;

        let p = match PackageUrl::from_str(raw) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        h = fold_str(h, p.ty());
        h = fold_opt_str(h, p.namespace());
        h = fold_str(h, p.name());
        h = fold_opt_str(h, p.version());
        let qmap = p.qualifiers();
        h = mix(h, qmap.len() as u64);
        if !qmap.is_empty() {
            let mut quals: Vec<(&str, &str)> = Vec::with_capacity(qmap.len());
            for (k, v) in qmap {
                quals.push((&**k, &**v));
            }
            quals.sort_unstable_by(|a, b| a.0.cmp(b.0));
            for &(k, v) in &quals {
                h = fold_str(h, k);
                h = fold_str(h, v);
            }
        }
        h = fold_opt_str(h, p.subpath());
        let canon = p.to_string();
        h = fold_str(h, &canon);
    }

    // Phase 2: Parse CPE 2.3 Formatted Strings -> emit FS, URI 2.2, and WFN bindings (NIST IR 7695)
    let mut cpes: Vec<Wfn> = Vec::with_capacity(num_cpes);
    for _ in 0..num_cpes {
        if pos + 2 > n {
            return REJECTED;
        }
        let clen = read_u16_le(data, pos);
        pos += 2;
        if pos + clen > n {
            return REJECTED;
        }
        let raw = match core::str::from_utf8(&data[pos..pos + clen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += clen;

        let c = match Wfn::from_fs(raw) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        let fs_out = c.to_fs();
        let uri_out = c.to_uri();
        let wfn_out = c.to_string();
        h = fold_str(h, &fs_out);
        h = fold_str(h, &uri_out);
        h = fold_str(h, &wfn_out);

        cpes.push(c);
    }

    // Phase 3: NIST IR 7696 set-theoretic CPE 2.3 Name Matching over (src_idx, tgt_idx) pairs
    if pos + num_pairs * 4 != n {
        return REJECTED;
    }
    let mut rel_counts: [u64; 4] = [0, 0, 0, 0];
    for _ in 0..num_pairs {
        let src_idx = read_u16_le(data, pos);
        let tgt_idx = read_u16_le(data, pos + 2);
        pos += 4;
        if src_idx >= num_cpes || tgt_idx >= num_cpes {
            return REJECTED;
        }
        let rels = compare_wfns(&cpes[src_idx], &cpes[tgt_idx]);
        let code = match combine_relations(&rels) {
            Some(c) => c,
            None => return REJECTED,
        };
        rel_counts[code as usize] += 1;
        h = mix(h, code);
    }

    h = mix(h, rel_counts[0]);
    h = mix(h, rel_counts[1]);
    h = mix(h, rel_counts[2]);
    h = mix(h, rel_counts[3]);
    h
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
