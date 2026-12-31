use std::collections::HashSet;

use fitparser::de::{DecodeOption, from_bytes_with_options};
use fitparser::Value;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

fn fold_value(h: u64, val: &Value) -> u64 {
    match val {
        Value::Invalid => mix(h, 0),
        Value::Timestamp(dt) => mix(mix(h, 2), dt.timestamp() as u64),
        Value::Enum(x) => mix(mix(h, 1), (*x as i64) as u64),
        Value::SInt8(x) => mix(mix(h, 1), (*x as i64) as u64),
        Value::UInt8(x) => mix(mix(h, 1), (*x as i64) as u64),
        Value::SInt16(x) => mix(mix(h, 1), (*x as i64) as u64),
        Value::UInt16(x) => mix(mix(h, 1), (*x as i64) as u64),
        Value::SInt32(x) => mix(mix(h, 1), (*x as i64) as u64),
        Value::UInt32(x) => mix(mix(h, 1), (*x as i64) as u64),
        Value::UInt8z(x) => mix(mix(h, 1), (*x as i64) as u64),
        Value::UInt16z(x) => mix(mix(h, 1), (*x as i64) as u64),
        Value::UInt32z(x) => mix(mix(h, 1), (*x as i64) as u64),
        Value::Byte(x) => mix(mix(h, 1), (*x as i64) as u64),
        Value::SInt64(x) => mix(mix(h, 1), *x as u64),
        Value::UInt64(x) => mix(mix(h, 1), *x),
        Value::UInt64z(x) => mix(mix(h, 1), *x),
        Value::Float32(x) => mix(mix(h, 3), (*x as f64).to_bits()),
        Value::Float64(x) => mix(mix(h, 3), x.to_bits()),
        Value::String(s) => {
            let bytes = s.as_bytes();
            fold_bytes(mix(mix(h, 4), bytes.len() as u64), bytes)
        }
        Value::Array(elems) => {
            let mut acc = mix(mix(h, 5), elems.len() as u64);
            for elem in elems {
                acc = fold_value(acc, elem);
            }
            acc
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 14 {
        return REJECTED;
    }
    let mut opts = HashSet::new();
    opts.insert(DecodeOption::ReturnNumericEnumValues);
    let records = match from_bytes_with_options(data, &opts) {
        Ok(r) => r,
        Err(_) => return REJECTED,
    };
    if records.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut record_count = 0u64;
    let mut total_fields = 0u64;

    for rec in &records {
        record_count += 1;
        h = mix(h, 0xF170);
        h = mix(h, rec.kind().as_u16() as u64);
        let fields = rec.fields();
        let rec_fields = fields.len() as u64;
        for f in fields {
            total_fields += 1;
            h = mix(h, f.number() as u64);
            h = fold_value(h, f.value());
        }
        h = mix(h, rec_fields);
    }

    h = mix(h, record_count);
    h = mix(h, total_fields);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
