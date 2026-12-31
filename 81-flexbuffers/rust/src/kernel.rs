use flexbuffers::{FlexBufferType, Reader, ReaderError};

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

struct Accums {
    sum_i: u64,
    sum_u: u64,
    sum_f: f64,
}

fn fold_scalar(mut h: u64, r: &Reader<&[u8]>, acc: &mut Accums) -> Result<u64, ReaderError> {
    match r.flexbuffer_type() {
        FlexBufferType::Null => {
            h = mix(h, 1);
        }
        FlexBufferType::Bool => {
            let b = r.get_bool()?;
            h = mix(h, 2);
            h = mix(h, if b { 1 } else { 0 });
        }
        FlexBufferType::Int => {
            let v = r.get_i64()?;
            let u = v as u64;
            acc.sum_i = acc.sum_i.wrapping_add(u);
            h = mix(h, 3);
            h = mix(h, u);
        }
        FlexBufferType::UInt => {
            let v = r.get_u64()?;
            acc.sum_u = acc.sum_u.wrapping_add(v);
            h = mix(h, 4);
            h = mix(h, v);
        }
        FlexBufferType::Float => {
            let v = r.get_f64()?;
            acc.sum_f += v;
            h = mix(h, 5);
            h = mix(h, v.to_bits());
        }
        FlexBufferType::String => {
            let s = r.get_str()?;
            let sb = s.as_bytes();
            h = mix(h, 6);
            h = mix(h, sb.len() as u64);
            h = fold_bytes(h, sb);
        }
        FlexBufferType::Blob => {
            let b = r.get_blob()?;
            let bs = b.0;
            h = mix(h, 7);
            h = mix(h, bs.len() as u64);
            h = fold_bytes(h, bs);
        }
        actual => {
            return Err(ReaderError::UnexpectedFlexbufferType {
                expected: FlexBufferType::Null,
                actual,
            });
        }
    }
    Ok(h)
}

fn fold_value(mut h: u64, r: &Reader<&[u8]>, acc: &mut Accums, depth: u64) -> Result<u64, ReaderError> {
    let ty = r.flexbuffer_type();
    if ty == FlexBufferType::Map {
        let m = r.get_map()?;
        h = mix(h, 9);
        h = mix(h, m.len() as u64);
        if depth == 0 {
            const SUBKEYS: [&str; 6] = ["id", "label", "active", "weight", "scores", "meta"];
            for &sk in &SUBKEYS {
                match m.index(sk) {
                    Ok(sv) => {
                        h = fold_value(h, &sv, acc, 1)?;
                    }
                    Err(ReaderError::KeyNotFound) => {
                        h = mix(h, 0);
                    }
                    Err(e) => return Err(e),
                }
            }
        } else if depth == 1 {
            const MKEYS: [&str; 3] = ["tag", "rev", "absent_meta"];
            for &mk in &MKEYS {
                match m.index(mk) {
                    Ok(mv) => {
                        h = fold_scalar(h, &mv, acc)?;
                    }
                    Err(ReaderError::KeyNotFound) => {
                        h = mix(h, 0);
                    }
                    Err(e) => return Err(e),
                }
            }
        }
        return Ok(h);
    }
    if ty.is_vector() {
        let v = r.get_vector()?;
        let vlen = v.len();
        h = mix(h, 8);
        h = mix(h, vlen as u64);
        for i in 0..vlen {
            let el = v.index(i)?;
            h = fold_scalar(h, &el, acc)?;
        }
        return Ok(h);
    }
    fold_scalar(h, r, acc)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 12 {
        return REJECTED;
    }
    if &data[0..4] != b"FXB1" {
        return REJECTED;
    }

    let mut pos: usize = 4;
    let num_queries = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
    pos += 4;
    if num_queries == 0 {
        return REJECTED;
    }

    let mut queries: Vec<&str> = Vec::with_capacity(num_queries);
    for _ in 0..num_queries {
        if pos + 2 > n {
            return REJECTED;
        }
        let qlen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pos + qlen > n {
            return REJECTED;
        }
        let qstr = match core::str::from_utf8(&data[pos..pos + qlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += qlen;
        queries.push(qstr);
    }

    if pos + 4 > n {
        return REJECTED;
    }
    let num_docs = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
    pos += 4;
    if num_docs == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    for _ in 0..num_docs {
        if pos + 4 > n {
            return REJECTED;
        }
        let dlen = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if dlen == 0 || pos + dlen > n {
            return REJECTED;
        }
        let buf = &data[pos..pos + dlen];
        pos += dlen;

        let root_map = match Reader::get_root(buf).and_then(|r| r.get_map()) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };

        h = mix(h, root_map.len() as u64);
        let mut acc = Accums {
            sum_i: 0,
            sum_u: 0,
            sum_f: 0.0,
        };

        for &qk in &queries {
            match root_map.index(qk) {
                Ok(rv) => match fold_value(h, &rv, &mut acc, 0) {
                    Ok(nh) => h = nh,
                    Err(_) => return REJECTED,
                },
                Err(ReaderError::KeyNotFound) => {
                    h = mix(h, 0);
                }
                Err(_) => return REJECTED,
            }
        }

        h = mix(h, acc.sum_i);
        h = mix(h, acc.sum_u);
        h = mix(h, acc.sum_f.to_bits());
    }

    if pos != n {
        return REJECTED;
    }

    mix(h, num_docs as u64)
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
