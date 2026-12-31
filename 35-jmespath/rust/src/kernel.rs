use jmespath::{Context, DEFAULT_RUNTIME, Rcvar, Variable, compile, interpret};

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

fn fold_value(h0: u64, v: &Variable) -> u64 {
    match v {
        Variable::Null => mix(h0, 1),
        Variable::Bool(b) => mix(mix(h0, 2), if *b { 1 } else { 0 }),
        Variable::Number(n) => {
            let fv = n.as_f64().unwrap_or(0.0);
            let q = (fv * 1000.0 + if fv >= 0.0 { 0.5 } else { -0.5 }) as i64;
            mix(mix(h0, 3), q as u64)
        }
        Variable::String(s) => fold_str(mix(h0, 4), s),
        Variable::Array(items) => {
            let mut h = mix(mix(h0, 5), items.len() as u64);
            for item in items {
                h = fold_value(h, item);
            }
            h
        }
        Variable::Object(map) => {
            // BTreeMap iterates keys in ascending UTF-8 lexicographical order.
            let mut h = mix(mix(h0, 6), map.len() as u64);
            for (k, val) in map.iter() {
                h = fold_str(h, k);
                h = fold_value(h, val);
            }
            h
        }
        Variable::Expref(_) => mix(h0, 7),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let s0 = match data.iter().position(|&b| b == 0) {
        Some(i) if i > 0 => i,
        _ => return REJECTED,
    };

    let doc_str = match std::str::from_utf8(&data[..s0]) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let doc = match Variable::from_json(doc_str) {
        Ok(v) => Rcvar::new(v),
        Err(_) => return REJECTED,
    };

    let mut h = FNV_OFFSET;
    let mut expr_count: u64 = 0;
    for raw in data[s0 + 1..].split(|&b| b == 0) {
        if raw.is_empty() {
            continue;
        }
        let expr_str = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let compiled = match compile(expr_str) {
            Ok(e) => e,
            Err(_) => return REJECTED,
        };
        let mut ctx = Context::new(compiled.as_str(), &DEFAULT_RUNTIME);
        let res = match interpret(&doc, compiled.as_ast(), &mut ctx) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        h = fold_value(h, &res);
        expr_count += 1;
    }

    if expr_count == 0 {
        return REJECTED;
    }
    mix(h, expr_count)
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
