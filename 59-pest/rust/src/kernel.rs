use pest_meta::{optimizer, parser, validator};
use pest_vm::Vm;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_str(mut h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    h = mix(h, b.len() as u64);
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    // Split `[grammar_src]\x00[doc_1]\x00...\x00[doc_N]` on NUL (0x00) bytes.
    let mut segments: Vec<&[u8]> = Vec::with_capacity(24);
    let mut start: usize = 0;
    for (i, &b) in data.iter().enumerate() {
        if b == 0 {
            if i == start {
                return REJECTED;
            }
            segments.push(&data[start..i]);
            start = i + 1;
        }
    }
    if start >= data.len() {
        return REJECTED;
    }
    segments.push(&data[start..]);

    if segments.len() < 2 {
        return REJECTED;
    }

    // 1. Decode, parse, validate, optimize, and compile the `.pest` grammar into a dynamic `Vm`
    let grammar_src = match core::str::from_utf8(segments[0]) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let meta_pairs = match parser::parse(parser::Rule::grammar_rules, grammar_src) {
        Ok(p) => p,
        Err(_) => return REJECTED,
    };
    if validator::validate_pairs(meta_pairs.clone()).is_err() {
        return REJECTED;
    }
    let ast = match parser::consume_rules(meta_pairs) {
        Ok(a) => a,
        Err(_) => return REJECTED,
    };
    let vm = Vm::new(optimizer::optimize(ast));

    // 2. Parse each JSON document by rule `"json"` and fold all Pairs in pre-order (depth-first)
    let num_docs = (segments.len() - 1) as u64;
    let mut h = mix(FNV_OFFSET, num_docs);
    let mut total_pairs: u64 = 0;

    for &seg in &segments[1..] {
        let doc = match core::str::from_utf8(seg) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let pairs = match vm.parse("json", doc) {
            Ok(p) => p,
            Err(_) => return REJECTED,
        };
        let mut doc_pairs: u64 = 0;
        for pair in pairs.flatten() {
            let rule_name: &str = pair.as_rule();
            let span = pair.as_span();
            h = fold_str(h, rule_name);
            h = mix(h, span.start() as u64);
            h = mix(h, span.end() as u64);
            doc_pairs += 1;
        }
        if doc_pairs == 0 {
            return REJECTED;
        }
        h = mix(h, doc_pairs);
        total_pairs += doc_pairs;
    }

    mix(h, total_pairs)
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
