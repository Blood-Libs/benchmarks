use datalogic_rs::bumpalo::Bump;
use datalogic_rs::{DataValue, Engine, Logic, ParsedData};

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

fn fold_val(mut h: u64, v: &DataValue<'_>) -> Option<u64> {
    match v {
        DataValue::Null => Some(mix(h, 1)),
        DataValue::Bool(b) => Some(mix(mix(h, 2), if *b { 1 } else { 0 })),
        DataValue::Number(n) => {
            let f = n.as_f64();
            if !f.is_finite() {
                return None;
            }
            if f == 0.0 {
                Some(mix(mix(h, 3), 0))
            } else if f.trunc() == f && (-9007199254740992.0..=9007199254740992.0).contains(&f) {
                Some(mix(mix(h, 3), (f as i64) as u64))
            } else {
                Some(mix(mix(h, 4), f.to_bits()))
            }
        }
        DataValue::String(s) => {
            let sb = s.as_bytes();
            Some(fold_bytes(mix(mix(h, 5), sb.len() as u64), sb))
        }
        DataValue::Array(items) => {
            h = mix(mix(h, 6), items.len() as u64);
            for el in *items {
                h = fold_val(h, el)?;
            }
            Some(h)
        }
        DataValue::Object(pairs) => {
            h = mix(mix(h, 7), pairs.len() as u64);
            let mut sorted: Vec<(&str, &DataValue<'_>)> =
                pairs.iter().map(|(k, v)| (*k, v)).collect();
            sorted.sort_unstable_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
            for (k, val) in sorted {
                let kb = k.as_bytes();
                h = fold_bytes(mix(h, kb.len() as u64), kb);
                h = fold_val(h, val)?;
            }
            Some(h)
        }
        _ => None,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 12 {
        return REJECTED;
    }
    if &data[0..4] != b"JLOG" {
        return REJECTED;
    }

    let mut pos: usize = 4;
    let num_rules =
        u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
    pos += 4;
    if num_rules == 0 {
        return REJECTED;
    }

    let engine = Engine::new();
    let mut rules: Vec<Logic> = Vec::with_capacity(num_rules);
    for _ in 0..num_rules {
        if pos + 4 > n {
            return REJECTED;
        }
        let rlen =
            u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if rlen == 0 || pos + rlen > n {
            return REJECTED;
        }
        let rstr = match core::str::from_utf8(&data[pos..pos + rlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += rlen;
        let compiled = match engine.compile(rstr) {
            Ok(c) => c,
            Err(_) => return REJECTED,
        };
        rules.push(compiled);
    }

    if pos + 4 > n {
        return REJECTED;
    }
    let num_data =
        u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
    pos += 4;
    if num_data == 0 {
        return REJECTED;
    }

    let mut datasets: Vec<ParsedData> = Vec::with_capacity(num_data);
    for _ in 0..num_data {
        if pos + 4 > n {
            return REJECTED;
        }
        let dlen =
            u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if dlen == 0 || pos + dlen > n {
            return REJECTED;
        }
        let dstr = match core::str::from_utf8(&data[pos..pos + dlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += dlen;
        let parsed = match ParsedData::from_json(dstr) {
            Ok(p) => p,
            Err(_) => return REJECTED,
        };
        datasets.push(parsed);
    }

    if pos != n {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut eval_count: u64 = 0;
    let mut arena = Bump::new();

    for rule in &rules {
        for d in &datasets {
            {
                let res = match engine.evaluate(rule, d, &arena) {
                    Ok(v) => v,
                    Err(_) => return REJECTED,
                };
                match fold_val(h, res) {
                    Some(nh) => h = nh,
                    None => return REJECTED,
                }
            }
            arena.reset();
            eval_count += 1;
        }
    }

    mix(h, eval_count)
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
