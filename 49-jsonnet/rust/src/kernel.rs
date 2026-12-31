use jrsonnet_evaluator::manifest::JsonFormat;
use jrsonnet_evaluator::trace::PathResolver;
use jrsonnet_evaluator::State;
use jrsonnet_stdlib::ContextInitializer;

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
    if data.is_empty() {
        return REJECTED;
    }

    let mut builder = State::builder();
    builder.context_initializer(ContextInitializer::new(PathResolver::Absolute));
    let state = builder.build();
    let _guard = state.enter();

    let mut h = FNV_OFFSET;
    let mut prog_count: u64 = 0;

    for raw in data.split(|&b| b == 0) {
        if raw.is_empty() {
            continue;
        }
        let src = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let val = match state.evaluate_snippet("<input>", src) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let json_out = match val.manifest(JsonFormat::minify()) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        if json_out.is_empty() {
            return REJECTED;
        }
        h = fold_str(h, &json_out);
        prog_count += 1;
    }

    if prog_count == 0 {
        return REJECTED;
    }
    mix(h, prog_count)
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
