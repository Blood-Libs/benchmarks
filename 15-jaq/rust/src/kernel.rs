use jaq_core::load::{Arena, File, Loader};
use jaq_core::{data, Compiler, Ctx, Filter, Vars};
use jaq_json::write::{self, Pp};
use jaq_json::{read, Val};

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

/// Keep only `jaq_std::defs()` entries that depend solely on `jaq_core::funs()` + `jaq_std::base_funs()`,
/// avoiding `extra_funs` (`jiff`, `regex-bites`, `aho-corasick`, `libm`, `log`, `base64`, `urlencoding`)
/// so freestanding `wasm32-unknown-unknown` builds cleanly with minimal features and 0 host imports.
fn is_base_std_def(name: &str) -> bool {
    matches!(
        name,
        "null"
            | "halt"
            | "isboolean"
            | "isnumber"
            | "isstring"
            | "isarray"
            | "isobject"
            | "nan"
            | "infinite"
            | "isnan"
            | "isinfinite"
            | "isfinite"
            | "isnormal"
            | "abs"
            | "type"
            | "values"
            | "nulls"
            | "booleans"
            | "numbers"
            | "finites"
            | "normals"
            | "strings"
            | "arrays"
            | "objects"
            | "iterables"
            | "scalars"
            | "add"
            | "min_by"
            | "max_by"
            | "min"
            | "max"
            | "unique_by"
            | "unique"
            | "pick"
            | "keys"
            | "flatten"
            | "@sh"
            | "@text"
    )
}

pub fn one_call(data: &[u8]) -> u64 {
    let sep = match data.iter().position(|&b| b == 0) {
        Some(i) => i,
        None => return REJECTED,
    };
    if sep == 0 || sep + 1 >= data.len() {
        return REJECTED;
    }

    let doc: Val = match read::parse_single(&data[..sep]) {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };

    let defs: Vec<_> = jaq_core::defs()
        .chain(jaq_std::defs().filter(|d| is_base_std_def(d.name)))
        .chain(jaq_json::defs())
        .collect();

    let pp = Pp::default();
    let mut buf: Vec<u8> = Vec::with_capacity(256);
    let mut h = FNV_OFFSET;
    let mut filter_count: u64 = 0;

    for raw in data[sep + 1..].split(|&b| b == b'\n') {
        if raw.is_empty() {
            continue;
        }
        let filter_src = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        let arena = Arena::default();
        let loader = Loader::new(defs.iter().cloned());
        let modules = match loader.load(
            &arena,
            File {
                code: filter_src,
                path: (),
            },
        ) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };

        let funs = jaq_core::funs()
            .chain(jaq_std::base_funs())
            .chain(jaq_json::funs());
        let filter: Filter<data::JustLut<Val>> = match Compiler::default()
            .with_funs(funs)
            .compile(modules)
        {
            Ok(f) => f,
            Err(_) => return REJECTED,
        };

        let ctx = Ctx::<data::JustLut<Val>>::new(&filter.lut, Vars::new([]));
        let mut out_len: u64 = 0;
        for item in filter.id.run((ctx, doc.clone())) {
            let val = match item {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
            buf.clear();
            if write::write(&mut buf, &pp, 0, &val).is_err() {
                return REJECTED;
            }
            h = fold_bytes(h, &buf);
            h = mix(h, buf.len() as u64);
            out_len += 1;
        }
        h = mix(h, out_len);
        filter_count += 1;
    }

    if filter_count == 0 {
        return REJECTED;
    }
    mix(h, filter_count)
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
