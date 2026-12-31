use ion_rs::v1_0;
use ion_rs::{Element, IonType, TimestampPrecision, Value};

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
fn ion_type_tag(ty: IonType) -> u64 {
    match ty {
        IonType::Null => 0,
        IonType::Bool => 1,
        IonType::Int => 2,
        IonType::Float => 3,
        IonType::Decimal => 4,
        IonType::Timestamp => 5,
        IonType::Symbol => 6,
        IonType::String => 7,
        IonType::Clob => 8,
        IonType::Blob => 9,
        IonType::List => 10,
        IonType::SExp => 11,
        IonType::Struct => 12,
    }
}

#[inline]
fn ts_precision_tag(p: TimestampPrecision) -> u64 {
    match p {
        TimestampPrecision::Year => 0,
        TimestampPrecision::Month => 1,
        TimestampPrecision::Day => 2,
        TimestampPrecision::HourAndMinute => 3,
        TimestampPrecision::Second => 4,
    }
}

#[inline]
fn fold_float(h0: u64, f: f64) -> u64 {
    if f.is_nan() {
        return mix(h0, 1);
    }
    if f.is_infinite() {
        return mix(h0, if f.is_sign_negative() { 3 } else { 2 });
    }
    if f == 0.0 && f.is_sign_negative() {
        return mix(h0, 4);
    }
    let q = (f * 10000.0 + if f >= 0.0 { 0.5 } else { -0.5 }) as i64;
    mix(mix(h0, 5), q as u64)
}

fn fold_element(h0: u64, elem: &Element) -> Option<u64> {
    let anns = elem.annotations();
    let mut h = mix(h0, anns.len() as u64);
    for sym in anns.iter() {
        let text = sym.text()?;
        h = fold_str(h, text);
    }

    match elem.value() {
        Value::Null(ty) => Some(mix(mix(h, 0), ion_type_tag(*ty))),
        Value::Bool(b) => Some(mix(mix(h, 1), if *b { 1 } else { 0 })),
        Value::Int(n) => {
            let iv = n.as_i64()?;
            Some(mix(mix(h, 2), iv as u64))
        }
        Value::Float(f) => Some(fold_float(mix(h, 3), *f)),
        Value::Decimal(d) => {
            let coeff = d.coefficient();
            let neg: u64 = if coeff.is_negative() { 1 } else { 0 };
            let mag: u64 = coeff.magnitude().as_u64()?;
            h = mix(h, 4);
            h = mix(h, neg);
            h = mix(h, mag);
            Some(mix(h, d.exponent() as u64))
        }
        Value::Timestamp(ts) => {
            h = mix(h, 5);
            h = mix(h, ts_precision_tag(ts.precision()));
            h = mix(h, ts.year() as u64);
            h = mix(h, ts.month() as u64);
            h = mix(h, ts.day() as u64);
            h = mix(h, ts.hour() as u64);
            h = mix(h, ts.minute() as u64);
            h = mix(h, ts.second() as u64);
            match ts.offset() {
                None => {
                    h = mix(mix(h, 0), 0);
                }
                Some(mins) => {
                    h = mix(mix(h, 1), (mins as i64) as u64);
                }
            }
            let fd: u64 = match ts.fractional_seconds_scale() {
                None => 0,
                Some(s) if (0..=9).contains(&s) => s as u64,
                Some(_) => return None,
            };
            let ns: u64 = ts.nanoseconds() as u64;
            Some(mix(mix(h, fd), ns))
        }
        Value::Symbol(s) => {
            let text = s.text()?;
            Some(fold_str(mix(h, 6), text))
        }
        Value::String(s) => Some(fold_str(mix(h, 7), s.text())),
        Value::Clob(c) => {
            let cb = c.as_ref();
            Some(fold_bytes(mix(mix(h, 8), cb.len() as u64), cb))
        }
        Value::Blob(b) => {
            let bb = b.as_ref();
            Some(fold_bytes(mix(mix(h, 9), bb.len() as u64), bb))
        }
        Value::List(items) => {
            h = mix(mix(h, 10), items.len() as u64);
            for item in items.elements() {
                h = fold_element(h, item)?;
            }
            Some(h)
        }
        Value::SExp(items) => {
            h = mix(mix(h, 11), items.len() as u64);
            for item in items.elements() {
                h = fold_element(h, item)?;
            }
            Some(h)
        }
        Value::Struct(fields) => {
            h = mix(mix(h, 12), fields.len() as u64);
            for (k, v) in fields.fields() {
                let ktext = k.text()?;
                h = fold_str(h, ktext);
                h = fold_element(h, v)?;
            }
            Some(h)
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 4 {
        return REJECTED;
    }
    if data[0] == 0xE0 && data[3] == 0xEA {
        return REJECTED;
    }

    // 1) Decode Ion 1.0 Text stream
    let parsed = match Element::read_all(data) {
        Ok(seq) => seq,
        Err(_) => return REJECTED,
    };
    if parsed.is_empty() {
        return REJECTED;
    }

    // 2) Encode stream to Ion 1.0 Binary and decode back to Elements
    let binary: Vec<u8> = match parsed.encode_as(v1_0::Binary) {
        Ok(b) => b,
        Err(_) => return REJECTED,
    };
    if binary.len() < 4
        || binary[0] != 0xE0
        || binary[1] != 0x01
        || binary[2] != 0x00
        || binary[3] != 0xEA
    {
        return REJECTED;
    }
    let decoded = match Element::read_all(binary.as_slice()) {
        Ok(seq) => seq,
        Err(_) => return REJECTED,
    };
    if decoded.len() != parsed.len() {
        return REJECTED;
    }

    // 3) Deterministic FNV-1a 64-bit structural fold of all decoded elements
    let count = decoded.len() as u64;
    let mut h = mix(FNV_OFFSET, count);
    for elem in decoded.elements() {
        h = match fold_element(h, elem) {
            Some(nh) => nh,
            None => return REJECTED,
        };
    }
    mix(h, count)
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
