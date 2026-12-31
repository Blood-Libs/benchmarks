use cddl::pest_bridge::cddl_from_pest_str;
use cddl::validator::{json::JSONValidator, Validator};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 3 {
        return REJECTED;
    }

    let mut parts = data.split(|&b| b == 0);
    let schema_bytes = match parts.next() {
        Some(b) if !b.is_empty() => b,
        _ => return REJECTED,
    };
    let schema_src = match std::str::from_utf8(schema_bytes) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let ast = match cddl_from_pest_str(schema_src) {
        Ok(a) => a,
        Err(_) => return REJECTED,
    };

    let mut h = FNV_OFFSET;
    let mut valid_count: u64 = 0;
    let mut total_count: u64 = 0;

    for json_bytes in parts {
        if json_bytes.is_empty() {
            return REJECTED;
        }
        let json_src = match std::str::from_utf8(json_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let ok = match serde_json::from_str::<serde_json::Value>(json_src) {
            Ok(val) => {
                let mut jv = JSONValidator::new(&ast, val);
                jv.validate().is_ok()
            }
            Err(_) => false,
        };
        if ok {
            h = mix(h, 1);
            valid_count += 1;
        } else {
            h = mix(h, 0);
        }
        total_count += 1;
    }

    if total_count == 0 {
        return REJECTED;
    }
    mix(mix(h, valid_count), total_count)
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
