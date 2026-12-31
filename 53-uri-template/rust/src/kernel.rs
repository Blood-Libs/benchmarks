use core::fmt::Write as _;
use iri_string::spec::UriSpec;
use iri_string::template::UriTemplateStr;
use iri_string::template::simple_context::{SimpleContext, Value};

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

#[inline]
fn find_byte(data: &[u8], start: usize, end: usize, target: u8) -> usize {
    let mut i = start;
    while i < end {
        if data[i] == target {
            return i;
        }
        i += 1;
    }
    end
}

fn parse_vars_json(json_str: &str) -> Option<SimpleContext> {
    let root: serde_json::Value = serde_json::from_str(json_str).ok()?;
    let obj = root.as_object()?;
    let mut ctx = SimpleContext::new();
    for (k, v) in obj {
        match v {
            serde_json::Value::Null => {
                ctx.insert(k.as_str(), Value::Undefined);
            }
            serde_json::Value::String(s) => {
                ctx.insert(k.as_str(), Value::String(s.clone()));
            }
            serde_json::Value::Number(num) => {
                ctx.insert(k.as_str(), Value::String(num.to_string()));
            }
            serde_json::Value::Bool(b) => {
                ctx.insert(
                    k.as_str(),
                    Value::String(if *b { "true" } else { "false" }.to_owned()),
                );
            }
            serde_json::Value::Array(items) => {
                let mut list = Vec::with_capacity(items.len());
                for item in items {
                    match item {
                        serde_json::Value::Null => {}
                        serde_json::Value::String(s) => list.push(s.clone()),
                        serde_json::Value::Number(num) => list.push(num.to_string()),
                        serde_json::Value::Bool(b) => {
                            list.push(if *b { "true" } else { "false" }.to_owned())
                        }
                        _ => return None,
                    }
                }
                ctx.insert(k.as_str(), Value::List(list));
            }
            serde_json::Value::Object(map) => {
                let mut pairs = Vec::with_capacity(map.len());
                for (mk, mv) in map {
                    match mv {
                        serde_json::Value::Null => {}
                        serde_json::Value::String(s) => pairs.push((mk.clone(), s.clone())),
                        serde_json::Value::Number(num) => pairs.push((mk.clone(), num.to_string())),
                        serde_json::Value::Bool(b) => {
                            pairs.push((mk.clone(), if *b { "true" } else { "false" }.to_owned()))
                        }
                        _ => return None,
                    }
                }
                ctx.insert(k.as_str(), Value::Assoc(pairs));
            }
        }
    }
    Some(ctx)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let json_end = find_byte(data, 0, n, 0);
    if json_end == 0 || json_end >= n {
        return REJECTED;
    }
    let vars_json = match core::str::from_utf8(&data[0..json_end]) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let ctx = match parse_vars_json(vars_json) {
        Some(c) => c,
        None => return REJECTED,
    };

    let mut out = String::with_capacity(256);
    let mut h = FNV_OFFSET;
    let mut tmpl_count: u64 = 0;
    let mut pos = json_end + 1;

    while pos <= n {
        let end = find_byte(data, pos, n, 0);
        if end > pos {
            let tmpl_str = match core::str::from_utf8(&data[pos..end]) {
                Ok(s) => s,
                Err(_) => return REJECTED,
            };
            let tmpl = match UriTemplateStr::new(tmpl_str) {
                Ok(t) => t,
                Err(_) => return REJECTED,
            };
            let expanded = match tmpl.expand::<UriSpec, _>(&ctx) {
                Ok(e) => e,
                Err(_) => return REJECTED,
            };
            out.clear();
            if write!(&mut out, "{expanded}").is_err() {
                return REJECTED;
            }
            h = fold_str(h, &out);
            tmpl_count += 1;
        }
        if end == n {
            break;
        }
        pos = end + 1;
    }

    if tmpl_count == 0 {
        return REJECTED;
    }
    mix(h, tmpl_count)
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
