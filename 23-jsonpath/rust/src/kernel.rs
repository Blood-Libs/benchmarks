use json_patch::{merge, patch, Patch};
use serde_json::Value;
use serde_json_path::JsonPath;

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

fn fold_json_val(h: u64, v: &Value) -> u64 {
    match v {
        Value::Null => mix(h, 1),
        Value::Bool(b) => mix(mix(h, 2), if *b { 1 } else { 0 }),
        Value::Number(n) => {
            let cents = if let Some(i) = n.as_i64() {
                i.wrapping_mul(100) as u64
            } else if let Some(u) = n.as_u64() {
                u.wrapping_mul(100)
            } else if let Some(f) = n.as_f64() {
                (f * 100.0).round() as i64 as u64
            } else {
                0
            };
            mix(mix(h, 3), cents)
        }
        Value::String(s) => fold_str(mix(h, 4), s),
        Value::Array(a) => mix(mix(h, 5), a.len() as u64),
        Value::Object(m) => mix(mix(h, 6), m.len() as u64),
    }
}

fn fold_ptr(h: u64, doc: &Value, ptr: &str) -> u64 {
    match doc.pointer(ptr) {
        Some(v) => fold_json_val(mix(h, 1), v),
        None => mix(h, 0),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let s1 = match data.iter().position(|&b| b == 0) {
        Some(i) => i,
        None => return REJECTED,
    };
    let s2 = match data[s1 + 1..].iter().position(|&b| b == 0) {
        Some(i) => s1 + 1 + i,
        None => return REJECTED,
    };
    let s3 = match data[s2 + 1..].iter().position(|&b| b == 0) {
        Some(i) => s2 + 1 + i,
        None => return REJECTED,
    };

    let doc_str = match std::str::from_utf8(&data[..s1]) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let patch_str = match std::str::from_utf8(&data[s2 + 1..s3]) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let merge_str = match std::str::from_utf8(&data[s3 + 1..]) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };

    let mut doc: Value = match serde_json::from_str(doc_str) {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };

    let mut h = FNV_OFFSET;
    let mut q_count: u64 = 0;
    for raw in data[s1 + 1..s2].split(|&b| b == b'\n') {
        if raw.is_empty() {
            continue;
        }
        let q_str = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let jp = match JsonPath::parse(q_str) {
            Ok(p) => p,
            Err(_) => return REJECTED,
        };
        let located = jp.query_located(&doc);
        h = mix(h, located.len() as u64);
        for item in located.iter() {
            let np = item.location().to_string();
            h = fold_str(h, &np);
            h = fold_json_val(h, item.node());
        }
        q_count += 1;
    }
    if q_count == 0 {
        return REJECTED;
    }
    h = mix(h, q_count);

    // RFC 6902 JSON Patch
    let p: Patch = match serde_json::from_str(patch_str) {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    if patch(&mut doc, &p).is_err() {
        return REJECTED;
    }
    h = fold_ptr(h, &doc, "/meta/revision");
    h = fold_ptr(h, &doc, "/meta/currency");
    h = fold_ptr(h, &doc, "/meta/featured_sku");
    h = fold_ptr(h, &doc, "/store/books/0/price");
    h = fold_ptr(h, &doc, "/store/gadgets/60/name");

    // RFC 7396 JSON Merge Patch
    let mp: Value = match serde_json::from_str(merge_str) {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    merge(&mut doc, &mp);
    h = fold_ptr(h, &doc, "/meta/region");
    h = fold_ptr(h, &doc, "/meta/status");
    h = fold_ptr(h, &doc, "/meta/tag");
    h = fold_ptr(h, &doc, "/meta/verified");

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
