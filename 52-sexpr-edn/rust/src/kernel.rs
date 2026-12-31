use std::str::FromStr;

use edn_rs::Edn;
use lexpr::{Cons, Number, Value};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const BLOCK_SEP_TAG: u64 = 0x5358_4544;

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
fn canonical_f64_bits(f: f64) -> u64 {
    if f == 0.0 {
        0
    } else {
        f.to_bits()
    }
}

fn find_double_zero(data: &[u8]) -> Option<usize> {
    if data.len() < 2 {
        return None;
    }
    for i in 0..(data.len() - 1) {
        if data[i] == 0 && data[i + 1] == 0 {
            return Some(i);
        }
    }
    None
}

// --- Block 1: Canonical S-Expression AST fold (tags 1..=14) ---

fn fold_sexpr_number(h0: u64, n: &Number) -> u64 {
    if let Some(uv) = n.as_u64() {
        mix(mix(h0, 4), uv)
    } else if let Some(iv) = n.as_i64() {
        mix(mix(h0, 5), iv as u64)
    } else if let Some(fv) = n.as_f64() {
        mix(mix(h0, 6), canonical_f64_bits(fv))
    } else {
        mix(h0, 0)
    }
}

fn fold_sexpr(h0: u64, v: &Value) -> u64 {
    match v {
        Value::Nil => mix(h0, 1),
        Value::Null => mix(h0, 2),
        Value::Bool(b) => mix(mix(h0, 3), if *b { 1 } else { 0 }),
        Value::Number(n) => fold_sexpr_number(h0, n),
        Value::Char(c) => mix(mix(h0, 7), (*c as u32) as u64),
        Value::String(s) => fold_str(mix(h0, 8), s),
        Value::Symbol(s) => fold_str(mix(h0, 9), s),
        Value::Keyword(s) => fold_str(mix(h0, 10), s),
        Value::Bytes(bs) => fold_bytes(mix(mix(h0, 11), bs.len() as u64), bs),
        Value::Cons(cons) => {
            let mut count: u64 = 0;
            let mut cur: &Cons = cons;
            let tail: &Value = loop {
                count += 1;
                match cur.cdr() {
                    Value::Cons(next) => cur = next,
                    other => break other,
                }
            };
            if matches!(tail, Value::Null) {
                let mut h = mix(mix(h0, 12), count);
                for cell in cons.iter() {
                    h = fold_sexpr(h, cell.car());
                }
                h
            } else {
                let mut h = mix(mix(h0, 13), count);
                for cell in cons.iter() {
                    h = fold_sexpr(h, cell.car());
                }
                fold_sexpr(h, tail)
            }
        }
        Value::Vector(items) => {
            let mut h = mix(mix(h0, 14), items.len() as u64);
            for item in items {
                h = fold_sexpr(h, item);
            }
            h
        }
    }
}

// --- Block 2: Canonical EDN AST fold (tags 21..=34) ---

fn fold_edn(h0: u64, v: &Edn) -> u64 {
    match v {
        Edn::Nil => mix(h0, 21),
        Edn::Bool(b) => mix(mix(h0, 22), if *b { 1 } else { 0 }),
        Edn::UInt(uv) => mix(mix(h0, 23), *uv),
        Edn::Int(iv) => {
            if *iv >= 0 {
                mix(mix(h0, 23), *iv as u64)
            } else {
                mix(mix(h0, 24), *iv as u64)
            }
        }
        Edn::Double(_) => {
            let fv = v.to_float().unwrap_or(0.0);
            mix(mix(h0, 25), canonical_f64_bits(fv))
        }
        Edn::Char(c) => mix(mix(h0, 26), (*c as u32) as u64),
        Edn::Str(s) => fold_str(mix(h0, 27), s),
        Edn::Symbol(s) => fold_str(mix(h0, 28), s),
        Edn::Key(k) => fold_str(mix(h0, 29), k),
        Edn::List(_) => {
            let iter = match v.iter_some() {
                Some(it) => it,
                None => return mix(h0, 30),
            };
            let mut h = mix(mix(h0, 30), iter.len() as u64);
            for item in iter {
                h = fold_edn(h, item);
            }
            h
        }
        Edn::Vector(_) => {
            let iter = match v.iter_some() {
                Some(it) => it,
                None => return mix(h0, 31),
            };
            let mut h = mix(mix(h0, 31), iter.len() as u64);
            for item in iter {
                h = fold_edn(h, item);
            }
            h
        }
        Edn::Set(_) => {
            let iter = match v.set_iter() {
                Some(it) => it,
                None => return mix(h0, 32),
            };
            let n = iter.len();
            let mut hashes: Vec<u64> = Vec::with_capacity(n);
            for item in iter {
                hashes.push(fold_edn(FNV_OFFSET, item));
            }
            hashes.sort_unstable();
            let mut h = mix(mix(h0, 32), n as u64);
            for eh in hashes {
                h = mix(h, eh);
            }
            h
        }
        Edn::Map(_) => {
            let iter = match v.map_iter() {
                Some(it) => it,
                None => return mix(h0, 33),
            };
            let n = iter.len();
            let mut pairs: Vec<(u64, u64)> = Vec::with_capacity(n);
            for (k, val) in iter {
                let kh = fold_str(FNV_OFFSET, k);
                let vh = fold_edn(FNV_OFFSET, val);
                pairs.push((kh, vh));
            }
            pairs.sort_unstable();
            let mut h = mix(mix(h0, 33), n as u64);
            for (kh, vh) in pairs {
                h = mix(mix(h, kh), vh);
            }
            h
        }
        Edn::Tagged(tag, inner) => {
            let h = fold_str(mix(h0, 34), tag);
            fold_edn(h, inner)
        }
        _ => mix(h0, 0),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }

    let sep = match find_double_zero(data) {
        Some(s) if s > 0 && s + 2 < n => s,
        _ => return REJECTED,
    };

    let mut h = FNV_OFFSET;

    // Block 1: S-Expressions R7RS (separated by single \x00)
    let mut sexpr_count: u64 = 0;
    for raw in data[..sep].split(|&b| b == 0) {
        if raw.is_empty() {
            return REJECTED;
        }
        let src = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let val = match lexpr::from_str(src) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let h_doc = fold_sexpr(FNV_OFFSET, &val);
        h = mix(h, h_doc);
        sexpr_count += 1;
    }

    h = mix(mix(h, BLOCK_SEP_TAG), sexpr_count);

    // Block 2: Clojure EDN (separated by single \x00)
    let mut edn_count: u64 = 0;
    for raw in data[(sep + 2)..].split(|&b| b == 0) {
        if raw.is_empty() {
            return REJECTED;
        }
        let src = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let val = match Edn::from_str(src) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        if matches!(val, Edn::Empty) {
            return REJECTED;
        }
        let h_doc = fold_edn(FNV_OFFSET, &val);
        h = mix(h, h_doc);
        edn_count += 1;
    }

    if sexpr_count == 0 || edn_count == 0 {
        return REJECTED;
    }
    mix(h, edn_count)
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
