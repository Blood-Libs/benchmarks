use starlark::environment::{Globals, Module};
use starlark::eval::Evaluator;
use starlark::syntax::{AstModule, Dialect};
use starlark::values::UnpackValue;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn mix_i64(h: u64, v: i64) -> u64 {
    (h ^ (v as u64)).wrapping_mul(FNV_PRIME)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let globals = Globals::standard();
    let mut h = FNV_OFFSET;
    let mut mod_count: u64 = 0;

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let ast = match AstModule::parse("bench.star", src.to_owned(), &Dialect::Standard) {
            Ok(a) => a,
            Err(_) => return REJECTED,
        };
        let val_opt: Option<i64> = Module::with_temp_heap(|module| {
            let mut eval = Evaluator::new(&module);
            if eval.eval_module(ast, &globals).is_err() {
                return None;
            }
            let val = module.get("RESULT")?;
            i64::unpack_value(val).ok().flatten()
        });
        let val = match val_opt {
            Some(v) => v,
            None => return REJECTED,
        };
        h = mix_i64(h, val);
        mod_count += 1;
    }

    mix(h, mod_count)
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
