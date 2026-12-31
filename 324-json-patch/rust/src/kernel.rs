use json_patch::{diff, merge, patch, Patch};
use serde_json::Value;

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
fn read_u32_le(data: &[u8], pos: usize) -> Option<usize> {
    let slice = data.get(pos..pos.checked_add(4)?)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]) as usize)
}

/// Structural canonical FNV-1a hash of a JSON value tree.
/// Bit-for-bit identical between Rust `serde_json::Value` (default BTreeMap) and Blood `json_patch.JsonValue`.
fn hash_value(h0: u64, v: &Value) -> u64 {
    match v {
        Value::Null => mix(h0, 1),
        Value::Bool(b) => mix(h0, if *b { 3 } else { 2 }),
        Value::Number(n) => {
            if let Some(u) = n.as_u64() {
                mix(mix(h0, 4), u)
            } else if let Some(iv) = n.as_i64() {
                mix(mix(h0, 5), iv as u64)
            } else {
                let f = n.as_f64().unwrap_or(0.0);
                let bits = if f == 0.0 { 0u64 } else { f.to_bits() };
                mix(mix(h0, 6), bits)
            }
        }
        Value::String(s) => {
            let bs = s.as_bytes();
            fold_bytes(mix(mix(h0, 7), bs.len() as u64), bs)
        }
        Value::Array(xs) => {
            let mut h = mix(mix(h0, 8), xs.len() as u64);
            for item in xs {
                h = hash_value(h, item);
            }
            h
        }
        Value::Object(obj) => {
            let mut h = mix(mix(h0, 9), obj.len() as u64);
            for (k, val) in obj {
                let kb = k.as_bytes();
                h = fold_bytes(mix(h, kb.len() as u64), kb);
                h = hash_value(h, val);
            }
            h
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 16 || &data[0..4] != b"JP6B" {
        return REJECTED;
    }
    let Some(n_patch) = read_u32_le(data, 4) else { return REJECTED; };
    let Some(n_merge) = read_u32_le(data, 8) else { return REJECTED; };
    let Some(n_diff) = read_u32_le(data, 12) else { return REJECTED; };
    if n_patch == 0 || n_merge == 0 || n_diff == 0 {
        return REJECTED;
    }

    let mut pos: usize = 16;
    let mut h: u64 = FNV_OFFSET;

    // Phase 1: RFC 6902 Patch apply (valid patches + invalid atomic-rollback patches)
    for _ in 0..n_patch {
        let Some(&expect_ok) = data.get(pos) else { return REJECTED; };
        pos += 1;
        if expect_ok != 0 && expect_ok != 1 {
            return REJECTED;
        }
        let Some(doc_len) = read_u32_le(data, pos) else { return REJECTED; };
        pos += 4;
        let Some(doc_slice) = data.get(pos..pos.saturating_add(doc_len)) else { return REJECTED; };
        pos += doc_len;

        let Some(patch_len) = read_u32_le(data, pos) else { return REJECTED; };
        pos += 4;
        let Some(patch_slice) = data.get(pos..pos.saturating_add(patch_len)) else { return REJECTED; };
        pos += patch_len;

        let mut doc: Value = match serde_json::from_slice(doc_slice) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let p: Patch = match serde_json::from_slice(patch_slice) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        if expect_ok == 1 {
            if patch(&mut doc, &p).is_err() {
                return REJECTED;
            }
            h = hash_value(mix(h, 1), &doc);
        } else {
            let orig_hash = hash_value(FNV_OFFSET, &doc);
            let err = match patch(&mut doc, &p) {
                Ok(()) => return REJECTED,
                Err(e) => e,
            };
            let after_hash = hash_value(FNV_OFFSET, &doc);
            if after_hash != orig_hash {
                return REJECTED;
            }
            h = mix(mix(mix(h, 0), err.operation as u64), after_hash);
        }
    }

    // Phase 2: RFC 7396 JSON Merge Patch
    for _ in 0..n_merge {
        let Some(doc_len) = read_u32_le(data, pos) else { return REJECTED; };
        pos += 4;
        let Some(doc_slice) = data.get(pos..pos.saturating_add(doc_len)) else { return REJECTED; };
        pos += doc_len;

        let Some(mp_len) = read_u32_le(data, pos) else { return REJECTED; };
        pos += 4;
        let Some(mp_slice) = data.get(pos..pos.saturating_add(mp_len)) else { return REJECTED; };
        pos += mp_len;

        let mut doc: Value = match serde_json::from_slice(doc_slice) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let mp: Value = match serde_json::from_slice(mp_slice) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        merge(&mut doc, &mp);
        h = hash_value(mix(h, 2), &doc);
    }

    // Phase 3: Structural Diff + Round-Trip Apply + Exact Equality Verify
    for _ in 0..n_diff {
        let Some(left_len) = read_u32_le(data, pos) else { return REJECTED; };
        pos += 4;
        let Some(left_slice) = data.get(pos..pos.saturating_add(left_len)) else { return REJECTED; };
        pos += left_len;

        let Some(right_len) = read_u32_le(data, pos) else { return REJECTED; };
        pos += 4;
        let Some(right_slice) = data.get(pos..pos.saturating_add(right_len)) else { return REJECTED; };
        pos += right_len;

        let mut left: Value = match serde_json::from_slice(left_slice) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let right: Value = match serde_json::from_slice(right_slice) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        let dp = diff(&left, &right);
        if patch(&mut left, &dp).is_err() || left != right {
            return REJECTED;
        }
        h = hash_value(mix(mix(h, 3), 1), &left);
    }

    if pos != n {
        return REJECTED;
    }
    mix(mix(mix(h, n_patch as u64), n_merge as u64), n_diff as u64)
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
