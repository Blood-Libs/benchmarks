use handlebars::Handlebars;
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

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut parts = data.splitn(4, |&b| b == 0);
    let Some(s0) = parts.next() else { return REJECTED; };
    let Some(s1) = parts.next() else { return REJECTED; };
    let Some(s2) = parts.next() else { return REJECTED; };
    let Some(s3) = parts.next() else { return REJECTED; };
    if s3.is_empty() {
        return REJECTED;
    }

    let Ok(main_tpl) = std::str::from_utf8(s0) else { return REJECTED; };
    let Ok(header_tpl) = std::str::from_utf8(s1) else { return REJECTED; };
    let Ok(cells_tpl) = std::str::from_utf8(s2) else { return REJECTED; };
    let Ok(json_ctx) = std::str::from_utf8(s3) else { return REJECTED; };

    let mut reg = Handlebars::new();
    if reg.register_partial("header", header_tpl).is_err() {
        return REJECTED;
    }
    if reg.register_partial("item_cells", cells_tpl).is_err() {
        return REJECTED;
    }
    if reg.register_template_string("main", main_tpl).is_err() {
        return REJECTED;
    }

    let ctx: Value = match serde_json::from_str(json_ctx) {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    let rendered = match reg.render("main", &ctx) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let rb = rendered.as_bytes();
    if rb.is_empty() {
        return REJECTED;
    }

    fold_bytes(mix(FNV_OFFSET, rb.len() as u64), rb)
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
