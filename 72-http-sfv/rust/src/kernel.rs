use sfv::{Dictionary, FieldType, Item, List, Parser};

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

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut count: u64 = 0;
    let mut pos: usize = 0;

    while pos < n {
        if pos + 3 > n {
            return REJECTED;
        }
        let kind = data[pos];
        let len = (data[pos + 1] as usize) | ((data[pos + 2] as usize) << 8);
        pos += 3;
        if pos + len > n {
            return REJECTED;
        }
        let raw = &data[pos..pos + len];
        pos += len;

        h = mix(h, kind as u64);
        match kind {
            0 => {
                let dict: Dictionary = match Parser::new(raw).parse() {
                    Ok(d) => d,
                    Err(_) => return REJECTED,
                };
                match dict.serialize() {
                    Some(s) => {
                        let sb = s.as_bytes();
                        h = mix(h, 1);
                        h = mix(h, sb.len() as u64);
                        h = fold_bytes(h, sb);
                    }
                    None => {
                        h = mix(h, 0);
                    }
                }
            }
            1 => {
                let list: List = match Parser::new(raw).parse() {
                    Ok(l) => l,
                    Err(_) => return REJECTED,
                };
                match list.serialize() {
                    Some(s) => {
                        let sb = s.as_bytes();
                        h = mix(h, 1);
                        h = mix(h, sb.len() as u64);
                        h = fold_bytes(h, sb);
                    }
                    None => {
                        h = mix(h, 0);
                    }
                }
            }
            2 => {
                let item: Item = match Parser::new(raw).parse() {
                    Ok(it) => it,
                    Err(_) => return REJECTED,
                };
                let s = item.serialize();
                let sb = s.as_bytes();
                h = mix(h, 1);
                h = mix(h, sb.len() as u64);
                h = fold_bytes(h, sb);
            }
            _ => return REJECTED,
        }

        count += 1;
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
