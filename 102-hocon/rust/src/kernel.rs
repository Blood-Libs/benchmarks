use hocon::{Hocon, HoconLoader};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> u64 {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as u64
}

#[inline]
fn canonical_f64_bits(f: f64) -> u64 {
    if f == 0.0 {
        0u64
    } else {
        f.to_bits()
    }
}

fn fold_value(h: u64, v: &Hocon) -> Option<u64> {
    match v {
        Hocon::Null => Some(mix(h, 0)),
        Hocon::Boolean(b) => Some(mix(mix(h, 1), if *b { 1 } else { 0 })),
        Hocon::Integer(n) => Some(mix(mix(h, 2), *n as u64)),
        Hocon::Real(f) => Some(mix(mix(h, 3), canonical_f64_bits(*f))),
        Hocon::String(s) => {
            let bs = s.as_bytes();
            Some(fold_bytes(mix(mix(h, 4), bs.len() as u64), bs))
        }
        Hocon::Array(items) => {
            let mut acc = mix(mix(h, 5), items.len() as u64);
            for item in items {
                acc = fold_value(acc, item)?;
            }
            Some(acc)
        }
        Hocon::Hash(map) => {
            let mut acc = mix(mix(h, 6), map.len() as u64);
            if map.is_empty() {
                return Some(acc);
            }
            let mut pairs: Vec<(&String, &Hocon)> = map.iter().collect();
            pairs.sort_unstable_by(|(ka, _), (kb, _)| ka.as_bytes().cmp(kb.as_bytes()));
            for (k, val) in pairs {
                let kb = k.as_bytes();
                acc = fold_bytes(mix(acc, kb.len() as u64), kb);
                acc = fold_value(acc, val)?;
            }
            Some(acc)
        }
        Hocon::BadValue(_) => None,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 {
        return REJECTED;
    }
    if &data[0..4] != b"HOC1" {
        return REJECTED;
    }

    let n_docs = read_u32_le(data, 4) as usize;
    if n_docs == 0 {
        return REJECTED;
    }

    let mut pos: usize = 8;
    let mut h = mix(FNV_OFFSET, n_docs as u64);
    let mut total_bytes: u64 = 0;

    for _ in 0..n_docs {
        if pos + 4 > n {
            return REJECTED;
        }
        let doc_len = read_u32_le(data, pos) as usize;
        pos += 4;
        if doc_len == 0 || pos + doc_len > n {
            return REJECTED;
        }
        let src = match std::str::from_utf8(&data[pos..pos + doc_len]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += doc_len;
        total_bytes += doc_len as u64;

        let loader = match HoconLoader::new().no_system().strict().load_str(src) {
            Ok(l) => l,
            Err(_) => return REJECTED,
        };
        let doc = match loader.hocon() {
            Ok(d) => d,
            Err(_) => return REJECTED,
        };

        h = mix(h, doc_len as u64);
        h = match fold_value(h, &doc) {
            Some(v) => v,
            None => return REJECTED,
        };

        if let Hocon::Hash(root_map) = &doc {
            if let Some(Hocon::Hash(lim)) = root_map.get("limits") {
                if let Some(tv) = lim.get("timeout") {
                    let Some(ms) = tv.as_milliseconds() else {
                        return REJECTED;
                    };
                    h = mix(h, canonical_f64_bits(ms));
                }
                if let Some(bv) = lim.get("max_body") {
                    let Some(sz) = bv.as_bytes() else {
                        return REJECTED;
                    };
                    h = mix(h, sz);
                }
            }
        }
    }

    if pos != n {
        return REJECTED;
    }

    mix(h, total_bytes)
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
