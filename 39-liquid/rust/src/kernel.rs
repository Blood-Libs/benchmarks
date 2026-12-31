use liquid::{Object, ParserBuilder};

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

    let mut parts = data.split(|&b| b == 0);
    let Some(s0) = parts.next() else { return REJECTED; };
    let Some(s1) = parts.next() else { return REJECTED; };
    if s0.is_empty() || s1.is_empty() || parts.next().is_some() {
        return REJECTED;
    }

    let Ok(tpl_src) = std::str::from_utf8(s0) else { return REJECTED; };
    let Ok(json_src) = std::str::from_utf8(s1) else { return REJECTED; };

    let Ok(parser) = ParserBuilder::with_stdlib().build() else { return REJECTED; };
    let Ok(template) = parser.parse(tpl_src) else { return REJECTED; };
    let Ok(globals) = serde_json::from_str::<Object>(json_src) else { return REJECTED; };
    let Ok(rendered) = template.render(&globals) else { return REJECTED; };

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
