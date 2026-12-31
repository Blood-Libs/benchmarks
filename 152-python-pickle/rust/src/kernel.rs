use serde_pickle::{DeOptions, HashableValue, Value, value_from_slice};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &x in b {
        h = (h ^ (x as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

fn fold_hashable(h0: u64, hv: &HashableValue) -> u64 {
    match hv {
        HashableValue::None => mix(h0, 0),
        HashableValue::Bool(b) => mix(mix(h0, 1), if *b { 1 } else { 0 }),
        HashableValue::I64(n) => mix(mix(h0, 2), *n as u64),
        HashableValue::Int(bi) => {
            let le = bi.to_signed_bytes_le();
            let h = mix(mix(h0, 3), le.len() as u64);
            fold_bytes(h, &le)
        }
        HashableValue::F64(f) => mix(mix(h0, 4), f.to_bits()),
        HashableValue::Bytes(bs) => {
            let h = mix(mix(h0, 5), bs.len() as u64);
            fold_bytes(h, bs)
        }
        HashableValue::String(s) => {
            let b = s.as_bytes();
            let h = mix(mix(h0, 6), b.len() as u64);
            fold_bytes(h, b)
        }
        HashableValue::Tuple(xs) => {
            let mut h = mix(mix(h0, 8), xs.len() as u64);
            for x in xs {
                h = fold_hashable(h, x);
            }
            h
        }
        HashableValue::FrozenSet(xs) => {
            let mut h = mix(mix(h0, 10), xs.len() as u64);
            for x in xs {
                h = fold_hashable(h, x);
            }
            h
        }
    }
}

fn fold_value(h0: u64, v: &Value) -> u64 {
    match v {
        Value::None => mix(h0, 0),
        Value::Bool(b) => mix(mix(h0, 1), if *b { 1 } else { 0 }),
        Value::I64(n) => mix(mix(h0, 2), *n as u64),
        Value::Int(bi) => {
            let le = bi.to_signed_bytes_le();
            let h = mix(mix(h0, 3), le.len() as u64);
            fold_bytes(h, &le)
        }
        Value::F64(f) => mix(mix(h0, 4), f.to_bits()),
        Value::Bytes(bs) => {
            let h = mix(mix(h0, 5), bs.len() as u64);
            fold_bytes(h, bs)
        }
        Value::String(s) => {
            let b = s.as_bytes();
            let h = mix(mix(h0, 6), b.len() as u64);
            fold_bytes(h, b)
        }
        Value::List(xs) => {
            let mut h = mix(mix(h0, 7), xs.len() as u64);
            for x in xs {
                h = fold_value(h, x);
            }
            h
        }
        Value::Tuple(xs) => {
            let mut h = mix(mix(h0, 8), xs.len() as u64);
            for x in xs {
                h = fold_value(h, x);
            }
            h
        }
        Value::Set(xs) => {
            let mut h = mix(mix(h0, 9), xs.len() as u64);
            for x in xs {
                h = fold_hashable(h, x);
            }
            h
        }
        Value::FrozenSet(xs) => {
            let mut h = mix(mix(h0, 10), xs.len() as u64);
            for x in xs {
                h = fold_hashable(h, x);
            }
            h
        }
        Value::Dict(map) => {
            let mut h = mix(mix(h0, 11), map.len() as u64);
            for (k, val) in map.iter() {
                h = fold_hashable(h, k);
                h = fold_value(h, val);
            }
            h
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut h: u64 = FNV_OFFSET;
    let mut pos: usize = 0;
    let mut count: u64 = 0;

    while pos < data.len() {
        if data.len() - pos < 4 {
            return REJECTED;
        }
        let plen = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if plen == 0 || plen > data.len() - pos {
            return REJECTED;
        }
        let payload = &data[pos..pos + plen];
        pos += plen;

        h = mix(h, plen as u64);
        let val = match value_from_slice(payload, DeOptions::default()) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        h = fold_value(h, &val);
        count += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    h = mix(h, count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s: u64 = seed as u64;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ (i as u64));
    }
    h
}
