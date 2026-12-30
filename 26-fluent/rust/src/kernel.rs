use fluent_bundle::{FluentArgs, FluentBundle, FluentResource, FluentValue};
use unic_langid::LanguageIdentifier;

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

pub fn one_call(data: &[u8]) -> u64 {
    let sep = match data.iter().position(|&b| b == 0) {
        Some(i) => i,
        None => return REJECTED,
    };
    let ftl_src = match std::str::from_utf8(&data[..sep]) {
        Ok(s) => s.to_owned(),
        Err(_) => return REJECTED,
    };
    let res = match FluentResource::try_new(ftl_src) {
        Ok(r) => r,
        Err(_) => return REJECTED,
    };

    let langid: LanguageIdentifier = match "en-US".parse() {
        Ok(l) => l,
        Err(_) => return REJECTED,
    };
    let mut bundle = FluentBundle::new(vec![langid]);
    bundle.set_use_isolating(false);
    if bundle.add_resource(res).is_err() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut call_count: u64 = 0;
    let mut errs = Vec::new();

    for raw in data[sep + 1..].split(|&b| b == b'\n') {
        if raw.is_empty() {
            continue;
        }
        let line = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let mut parts = line.split('|');
        let id = match parts.next() { Some(v) => v, None => return REJECTED };
        let attr = match parts.next() { Some(v) => v, None => return REJECTED };
        let name = match parts.next() { Some(v) => v, None => return REJECTED };
        let count_str = match parts.next() { Some(v) => v, None => return REJECTED };
        let tier = match parts.next() { Some(v) => v, None => return REJECTED };
        let os = match parts.next() { Some(v) => v, None => return REJECTED };
        let count_val: i64 = match count_str.parse() {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        let msg = match bundle.get_message(id) {
            Some(m) => m,
            None => return REJECTED,
        };
        let pattern = if attr.is_empty() {
            match msg.value() {
                Some(p) => p,
                None => return REJECTED,
            }
        } else {
            match msg.get_attribute(attr) {
                Some(a) => a.value(),
                None => return REJECTED,
            }
        };

        let mut args = FluentArgs::with_capacity(4);
        args.set("name", FluentValue::from(name));
        args.set("count", FluentValue::from(count_val));
        args.set("tier", FluentValue::from(tier));
        args.set("os", FluentValue::from(os));

        errs.clear();
        let text = bundle.format_pattern(pattern, Some(&args), &mut errs);
        if !errs.is_empty() {
            return REJECTED;
        }
        h = fold_str(h, &text);
        call_count += 1;
    }

    if call_count == 0 {
        return REJECTED;
    }
    mix(h, call_count)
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
