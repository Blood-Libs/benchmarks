use ron::{Number, Value};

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

fn fold_number(h0: u64, num: Number) -> u64 {
    match num {
        Number::I8(v) => mix(mix(h0, 4), (v as i64) as u64),
        Number::I16(v) => mix(mix(h0, 4), (v as i64) as u64),
        Number::I32(v) => mix(mix(h0, 4), (v as i64) as u64),
        Number::I64(v) => mix(mix(h0, 4), v as u64),
        Number::U8(v) => mix(mix(h0, 4), v as u64),
        Number::U16(v) => mix(mix(h0, 4), v as u64),
        Number::U32(v) => mix(mix(h0, 4), v as u64),
        Number::U64(v) => mix(mix(h0, 4), v),
        Number::F32(v) => {
            let fv = v.get() as f64;
            let q = (fv * 1000.0 + if fv >= 0.0 { 0.5 } else { -0.5 }) as i64;
            mix(mix(h0, 5), q as u64)
        }
        Number::F64(v) => {
            let fv = v.get();
            let q = (fv * 1000.0 + if fv >= 0.0 { 0.5 } else { -0.5 }) as i64;
            mix(mix(h0, 5), q as u64)
        }
        _ => mix(h0, 0),
    }
}

fn fold_value(h0: u64, v: &Value) -> u64 {
    match v {
        Value::Unit => mix(h0, 1),
        Value::Bool(b) => mix(mix(h0, 2), if *b { 1 } else { 0 }),
        Value::Char(c) => mix(mix(h0, 3), (*c as u32) as u64),
        Value::Number(n) => fold_number(h0, *n),
        Value::String(s) => fold_str(mix(h0, 6), s),
        Value::Bytes(bs) => fold_bytes(mix(mix(h0, 7), bs.len() as u64), bs),
        Value::Option(opt) => match opt {
            None => mix(mix(h0, 8), 0),
            Some(inner) => fold_value(mix(mix(h0, 8), 1), inner),
        },
        Value::Seq(items) => {
            let mut h = mix(mix(h0, 9), items.len() as u64);
            for item in items {
                h = fold_value(h, item);
            }
            h
        }
        Value::Map(entries) => {
            let mut h = mix(mix(h0, 10), entries.len() as u64);
            for (k, val) in entries.iter() {
                h = fold_value(h, k);
                h = fold_value(h, val);
            }
            h
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    for raw in data.split(|&b| b == 0) {
        if raw.is_empty() {
            continue;
        }
        let src = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let val: Value = match ron::from_str(src) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let h1 = fold_value(FNV_OFFSET, &val);
        let compact = match ron::to_string(&val) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let val2: Value = match ron::from_str(&compact) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let h2 = fold_value(FNV_OFFSET, &val2);
        if h2 != h1 {
            return REJECTED;
        }
        h = mix(h, h1);
        doc_count += 1;
    }

    if doc_count == 0 {
        return REJECTED;
    }
    mix(h, doc_count)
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
