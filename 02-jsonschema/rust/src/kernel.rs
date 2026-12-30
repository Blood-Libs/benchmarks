use jsonschema::Draft;

const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

pub fn one_call(data: &[u8]) -> u64 {
    let Some(sep) = data.iter().position(|&b| b == 0) else {
        return REJECTED;
    };
    if sep == 0 || sep + 1 >= data.len() {
        return REJECTED;
    }
    let Ok(schema_src) = std::str::from_utf8(&data[..sep]) else {
        return REJECTED;
    };
    let Ok(docs_src) = std::str::from_utf8(&data[sep + 1..]) else {
        return REJECTED;
    };

    let Ok(schema_val) = serde_json::from_str::<serde_json::Value>(schema_src) else {
        return REJECTED;
    };
    let Ok(validator) = jsonschema::options()
        .with_draft(Draft::Draft202012)
        .should_validate_formats(true)
        .build(&schema_val)
    else {
        return REJECTED;
    };

    let mut h: u64 = FNV_OFFSET;
    let mut valid_count: u64 = 0;
    let mut doc_idx: u64 = 0;

    for line in docs_src.split('\n') {
        if line.is_empty() {
            continue;
        }
        let Ok(doc) = serde_json::from_str::<serde_json::Value>(line) else {
            return REJECTED;
        };
        let ok = validator.is_valid(&doc);
        let bit: u64 = if ok { 1 } else { 0 };
        if ok {
            valid_count += 1;
        }
        h = mix(h, doc_idx);
        h = mix(h, bit);
        doc_idx += 1;
    }
    if doc_idx == 0 {
        return REJECTED;
    }
    h = mix(h, doc_idx);
    h = mix(h, valid_count);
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
