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
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

fn fold_value(h0: u64, v: &Value) -> u64 {
    match v {
        Value::Null => mix(h0, 1),
        Value::Bool(b) => mix(mix(h0, 2), if *b { 1 } else { 0 }),
        Value::Number(n) => {
            if let Some(iv) = n.as_i64() {
                mix(mix(h0, 3), iv as u64)
            } else if let Some(uv) = n.as_u64() {
                mix(mix(h0, 3), uv)
            } else if let Some(fv) = n.as_f64() {
                let q = (fv * 1024.0 + if fv >= 0.0 { 0.5 } else { -0.5 }) as i64;
                mix(mix(h0, 4), q as u64)
            } else {
                mix(h0, 0)
            }
        }
        Value::String(s) => fold_str(mix(h0, 5), s),
        Value::Array(items) => {
            let mut h = mix(mix(h0, 6), items.len() as u64);
            for item in items {
                h = fold_value(h, item);
            }
            h
        }
        Value::Object(map) => {
            let mut h = mix(mix(h0, 7), map.len() as u64);
            for (k, val) in map.iter() {
                h = fold_str(h, k);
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
        let Ok(src) = std::str::from_utf8(raw) else {
            return REJECTED;
        };
        let Ok(val) = json5::from_str::<Value>(src) else {
            return REJECTED;
        };
        let dh = fold_value(FNV_OFFSET, &val);
        h = mix(h, dh);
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
