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

    // Split fixture into strictly 3 NUL-delimited sections.
    let mut parts = data.split(|&b| b == 0);
    let Some(s0) = parts.next() else { return REJECTED; };
    let Some(s1) = parts.next() else { return REJECTED; };
    let Some(s2) = parts.next() else { return REJECTED; };
    if parts.next().is_some() || s2.is_empty() {
        return REJECTED;
    }

    let Ok(main_tpl_str) = std::str::from_utf8(s0) else { return REJECTED; };
    let Ok(json_str) = std::str::from_utf8(s2) else { return REJECTED; };

    let json_val: Value = match serde_json::from_str(json_str) {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    let ctx: mustache::Data = match mustache::to_data(&json_val) {
        Ok(d) => d,
        Err(_) => return REJECTED,
    };

    let main_tpl = match mustache::compile_str(main_tpl_str) {
        Ok(t) => t,
        Err(_) => return REJECTED,
    };

    let mut out: Vec<u8> = Vec::with_capacity(65536);
    if main_tpl.render_data(&mut out, &ctx).is_err() || out.is_empty() {
        return REJECTED;
    }

    let mut h = fold_bytes(mix(FNV_OFFSET, out.len() as u64), &out);

    // Compile and render every 0x1F-delimited notification template, folding every byte.
    let mut notif_count: u64 = 0;
    for chunk in s1.split(|&b| b == 0x1f) {
        let Ok(tpl_str) = std::str::from_utf8(chunk) else { return REJECTED; };
        let ntpl = match mustache::compile_str(tpl_str) {
            Ok(t) => t,
            Err(_) => return REJECTED,
        };
        out.clear();
        if ntpl.render_data(&mut out, &ctx).is_err() || out.is_empty() {
            return REJECTED;
        }
        h = fold_bytes(mix(h, out.len() as u64), &out);
        notif_count += 1;
    }

    if notif_count == 0 {
        return REJECTED;
    }
    mix(h, notif_count)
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
