use exif::{Context, Field, In, Reader, Value};
use std::io::Cursor;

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
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

#[inline]
fn field_ifd_code(f: &Field) -> Option<u64> {
    match f.tag.context() {
        Context::Tiff => match f.ifd_num {
            In::PRIMARY => Some(0),
            In::THUMBNAIL => Some(1),
            _ => None,
        },
        Context::Exif => Some(2),
        Context::Gps => Some(3),
        Context::Interop => Some(4),
        _ => None,
    }
}

fn fold_value(mut h: u64, val: &Value) -> Option<u64> {
    match val {
        Value::Byte(bs) => {
            h = mix(h, 1);
            h = mix(h, bs.len() as u64);
            Some(fold_bytes(h, bs))
        }
        Value::Ascii(strs) => {
            h = mix(h, 2);
            h = mix(h, strs.len() as u64);
            for s in strs {
                h = fold_bytes(mix(h, s.len() as u64), s);
            }
            Some(h)
        }
        Value::Short(xs) => {
            h = mix(h, 3);
            h = mix(h, xs.len() as u64);
            for &x in xs {
                h = mix(h, x as u64);
            }
            Some(h)
        }
        Value::Long(xs) => {
            h = mix(h, 4);
            h = mix(h, xs.len() as u64);
            for &x in xs {
                h = mix(h, x as u64);
            }
            Some(h)
        }
        Value::Rational(xs) => {
            h = mix(h, 5);
            h = mix(h, xs.len() as u64);
            for r in xs {
                h = mix(mix(h, r.num as u64), r.denom as u64);
            }
            Some(h)
        }
        Value::SByte(xs) => {
            h = mix(h, 6);
            h = mix(h, xs.len() as u64);
            for &x in xs {
                h = mix(h, (x as u8) as u64);
            }
            Some(h)
        }
        Value::Undefined(bs, _) => {
            h = mix(h, 7);
            h = mix(h, bs.len() as u64);
            Some(fold_bytes(h, bs))
        }
        Value::SShort(xs) => {
            h = mix(h, 8);
            h = mix(h, xs.len() as u64);
            for &x in xs {
                h = mix(h, (x as u16) as u64);
            }
            Some(h)
        }
        Value::SLong(xs) => {
            h = mix(h, 9);
            h = mix(h, xs.len() as u64);
            for &x in xs {
                h = mix(h, (x as u32) as u64);
            }
            Some(h)
        }
        Value::SRational(xs) => {
            h = mix(h, 10);
            h = mix(h, xs.len() as u64);
            for r in xs {
                h = mix(mix(h, (r.num as u32) as u64), (r.denom as u32) as u64);
            }
            Some(h)
        }
        Value::Float(xs) => {
            h = mix(h, 11);
            h = mix(h, xs.len() as u64);
            for &x in xs {
                h = mix(h, x.to_bits() as u64);
            }
            Some(h)
        }
        Value::Double(xs) => {
            h = mix(h, 12);
            h = mix(h, xs.len() as u64);
            for &x in xs {
                h = mix(h, x.to_bits());
            }
            Some(h)
        }
        Value::Unknown(_, _, _) => None,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }

    let reader = Reader::new();
    let mut h = FNV_OFFSET;
    let mut img_count: u64 = 0;
    let mut total_entries: u64 = 0;
    let mut pos: usize = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let img_len = read_u32_le(data, pos);
        pos += 4;
        if img_len == 0 || img_len > n - pos {
            return REJECTED;
        }
        let img = &data[pos..pos + img_len];
        pos += img_len;

        let mut cur = Cursor::new(img);
        let exif = match reader.read_from_container(&mut cur) {
            Ok(e) => e,
            Err(_) => return REJECTED,
        };

        h = mix(h, if exif.little_endian() { 1 } else { 0 });

        let mut sorted: Vec<(u64, u64, &Field)> = Vec::with_capacity(exif.fields().len());
        for f in exif.fields() {
            let Some(ic) = field_ifd_code(f) else {
                return REJECTED;
            };
            let tag = f.tag.number() as u64;
            let key = (ic << 16) | tag;
            sorted.push((key, ic, f));
        }
        sorted.sort_unstable_by_key(|&(k, _, _)| k);

        let m = sorted.len() as u64;
        h = mix(h, m);
        total_entries += m;

        for (_, ic, f) in sorted {
            h = mix(h, ic);
            h = mix(h, f.tag.number() as u64);
            match fold_value(h, &f.value) {
                Some(next_h) => h = next_h,
                None => return REJECTED,
            }
        }

        img_count += 1;
    }

    if img_count == 0 {
        return REJECTED;
    }
    mix(mix(h, img_count), total_entries)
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
