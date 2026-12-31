use std::collections::BTreeMap;

use serde::Deserialize;
use zvariant::{
    Endian, ObjectPath, Signature, Type, Value,
    serialized::{Context, Data, Format},
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &x in b {
        h = (h ^ (x as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[derive(Deserialize, Type)]
struct TimestampPair {
    monotonic_us: u64,
    realtime_us: u64,
}

#[derive(Deserialize, Type)]
struct ServiceRecord<'a> {
    name: &'a str,
    pid: u32,
    timestamps: TimestampPair,
    #[serde(borrow)]
    props: BTreeMap<&'a str, Value<'a>>,
}

#[derive(Deserialize, Type)]
struct UnitEntry<'a> {
    unit: &'a str,
    desc: &'a str,
    job_id: u32,
    flags: u16,
}

#[derive(Deserialize, Type)]
struct PortalEnvelope<'a> {
    #[serde(borrow)]
    path: ObjectPath<'a>,
    label: &'a str,
    sig: Signature,
    tag: u8,
    active: bool,
    temp_i16: i16,
    port_u16: u16,
    delta_i32: i32,
    offset_i64: i64,
    counter_u64: u64,
    ratio_f64: f64,
}

fn fold_variant(mut h: u64, v: &Value<'_>) -> Option<u64> {
    match v {
        Value::Str(s) => {
            h = mix(h, 115);
            Some(fold_str(h, s.as_str()))
        }
        Value::ObjectPath(o) => {
            h = mix(h, 111);
            Some(fold_str(h, o.as_str()))
        }
        Value::Signature(sig) => {
            h = mix(h, 103);
            let s = sig.to_string();
            Some(fold_str(h, &s))
        }
        Value::U32(x) => {
            h = mix(h, 117);
            Some(mix(h, *x as u64))
        }
        Value::I32(x) => {
            h = mix(h, 105);
            Some(mix(h, (*x as u32) as u64))
        }
        Value::U64(x) => {
            h = mix(h, 116);
            Some(mix(h, *x))
        }
        Value::Bool(b) => {
            h = mix(h, 98);
            Some(mix(h, if *b { 1 } else { 0 }))
        }
        Value::F64(x) => {
            h = mix(h, 100);
            Some(mix(h, x.to_bits()))
        }
        Value::Array(arr) => match arr.element_signature() {
            Signature::Str => {
                h = mix(h, 0x6173);
                let items = arr.inner();
                for item in items {
                    let Value::Str(s) = item else {
                        return None;
                    };
                    h = fold_str(h, s.as_str());
                }
                Some(mix(h, items.len() as u64))
            }
            Signature::U8 => {
                h = mix(h, 0x6179);
                let items = arr.inner();
                h = mix(h, items.len() as u64);
                for item in items {
                    let Value::U8(b) = item else {
                        return None;
                    };
                    h = (h ^ (*b as u64)).wrapping_mul(FNV_PRIME);
                }
                Some(h)
            }
            _ => None,
        },
        _ => None,
    }
}

fn fold_asv(mut h: u64, map: &BTreeMap<&str, Value<'_>>) -> Option<u64> {
    for (k, v) in map.iter() {
        h = fold_str(h, k);
        h = fold_variant(h, v)?;
    }
    Some(mix(h, map.len() as u64))
}

#[allow(deprecated)]
fn decode_and_fold(
    mut h: u64,
    fmt: u8,
    end_b: u8,
    kind: u8,
    payload: &[u8],
) -> Option<u64> {
    let format = match fmt {
        0 => Format::DBus,
        1 => Format::GVariant,
        _ => return None,
    };
    let endian = match end_b {
        0 => Endian::Little,
        1 => Endian::Big,
        _ => return None,
    };
    let ctx = Context::new(format, endian, 0);
    let data = Data::new(payload, ctx);

    match kind {
        0 => {
            let (map, consumed): (BTreeMap<&str, Value<'_>>, usize) = data.deserialize().ok()?;
            if consumed != payload.len() {
                return None;
            }
            fold_asv(h, &map)
        }
        1 => {
            let (rec, consumed): (ServiceRecord<'_>, usize) = data.deserialize().ok()?;
            if consumed != payload.len() {
                return None;
            }
            h = fold_str(h, rec.name);
            h = mix(h, rec.pid as u64);
            h = mix(h, rec.timestamps.monotonic_us);
            h = mix(h, rec.timestamps.realtime_us);
            fold_asv(h, &rec.props)
        }
        2 => {
            let (entries, consumed): (Vec<UnitEntry<'_>>, usize) = data.deserialize().ok()?;
            if consumed != payload.len() {
                return None;
            }
            for e in &entries {
                h = fold_str(h, e.unit);
                h = fold_str(h, e.desc);
                h = mix(h, e.job_id as u64);
                h = mix(h, e.flags as u64);
            }
            Some(mix(h, entries.len() as u64))
        }
        3 => {
            let (env, consumed): (PortalEnvelope<'_>, usize) = data.deserialize().ok()?;
            if consumed != payload.len() {
                return None;
            }
            h = fold_str(h, env.path.as_str());
            h = fold_str(h, env.label);
            let sig_str = env.sig.to_string();
            h = fold_str(h, &sig_str);
            h = mix(h, env.tag as u64);
            h = mix(h, if env.active { 1 } else { 0 });
            h = mix(h, (env.temp_i16 as u16) as u64);
            h = mix(h, env.port_u16 as u64);
            h = mix(h, (env.delta_i32 as u32) as u64);
            h = mix(h, env.offset_i64 as u64);
            h = mix(h, env.counter_u64);
            Some(mix(h, env.ratio_f64.to_bits()))
        }
        _ => None,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut h: u64 = FNV_OFFSET;
    let mut pos: usize = 0;
    let mut count: u64 = 0;

    while pos < data.len() {
        if data.len() - pos < 7 {
            return REJECTED;
        }
        let fmt = data[pos];
        let end_b = data[pos + 1];
        let kind = data[pos + 2];
        let plen = u32::from_be_bytes([
            data[pos + 3],
            data[pos + 4],
            data[pos + 5],
            data[pos + 6],
        ]) as usize;
        pos += 7;
        if plen > data.len() - pos {
            return REJECTED;
        }
        let payload = &data[pos..pos + plen];
        pos += plen;

        h = mix(h, fmt as u64);
        h = mix(h, end_b as u64);
        h = mix(h, kind as u64);
        h = mix(h, plen as u64);

        match decode_and_fold(h, fmt, end_b, kind, payload) {
            Some(next) => h = next,
            None => return REJECTED,
        }
        count += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    h = mix(h, count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s: u64 = seed as u64;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ (i as u64));
    }
    h
}
