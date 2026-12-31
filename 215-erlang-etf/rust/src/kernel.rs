use std::io::Cursor;

use eetf::{InternalFun, Term};
use num_bigint::Sign;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const MAP_MIX_MUL: u64 = 0x9e37_79b9_7f4a_7c15;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

fn fold_term(h0: u64, term: &Term) -> u64 {
    match term {
        Term::FixInteger(x) => mix(mix(h0, 1), (x.value as u32) as u64),
        Term::BigInteger(bi) => {
            let (sign, bytes) = bi.value.to_bytes_le();
            let s: u64 = if sign == Sign::Minus { 1 } else { 0 };
            let h = mix(mix(mix(h0, 2), s), bytes.len() as u64);
            fold_bytes(h, &bytes)
        }
        Term::Float(f) => mix(mix(h0, 3), f.value.to_bits()),
        Term::Atom(a) => {
            let b = a.name.as_bytes();
            let h = mix(mix(h0, 4), b.len() as u64);
            fold_bytes(h, b)
        }
        Term::Binary(bin) => {
            let h = mix(mix(h0, 5), bin.bytes.len() as u64);
            fold_bytes(h, &bin.bytes)
        }
        Term::BitBinary(bb) => {
            let h = mix(mix(mix(h0, 6), bb.bytes.len() as u64), bb.tail_bits_size as u64);
            fold_bytes(h, &bb.bytes)
        }
        Term::ByteList(bl) => {
            let h = mix(mix(h0, 7), bl.bytes.len() as u64);
            fold_bytes(h, &bl.bytes)
        }
        Term::List(list) => {
            if list.elements.is_empty() {
                mix(h0, 8)
            } else {
                let mut h = mix(mix(h0, 9), list.elements.len() as u64);
                for elem in &list.elements {
                    h = fold_term(h, elem);
                }
                mix(h, 8)
            }
        }
        Term::ImproperList(imp) => {
            let mut h = mix(mix(h0, 9), imp.elements.len() as u64);
            for elem in &imp.elements {
                h = fold_term(h, elem);
            }
            fold_term(h, &imp.last)
        }
        Term::Tuple(t) => {
            let mut h = mix(mix(h0, 10), t.elements.len() as u64);
            for elem in &t.elements {
                h = fold_term(h, elem);
            }
            h
        }
        Term::Map(m) => {
            let mut acc_sum: u64 = 0;
            let mut acc_xor: u64 = 0;
            for (k, v) in &m.map {
                let eh = fold_term(fold_term(FNV_OFFSET, k), v);
                acc_sum = acc_sum.wrapping_add(eh);
                acc_xor ^= eh.wrapping_mul(MAP_MIX_MUL);
            }
            mix(mix(mix(mix(h0, 11), m.map.len() as u64), acc_sum), acc_xor)
        }
        Term::Pid(p) => {
            let nb = p.node.name.as_bytes();
            let mut h = mix(mix(h0, 12), nb.len() as u64);
            h = fold_bytes(h, nb);
            mix(mix(mix(h, p.id as u64), p.serial as u64), p.creation as u64)
        }
        Term::Port(p) => {
            let nb = p.node.name.as_bytes();
            let mut h = mix(mix(h0, 13), nb.len() as u64);
            h = fold_bytes(h, nb);
            mix(mix(h, p.id), p.creation as u64)
        }
        Term::Reference(r) => {
            let nb = r.node.name.as_bytes();
            let mut h = mix(mix(h0, 14), nb.len() as u64);
            h = fold_bytes(h, nb);
            h = mix(mix(h, r.creation as u64), r.id.len() as u64);
            for &w in &r.id {
                h = mix(h, w as u64);
            }
            h
        }
        Term::ExternalFun(e) => {
            let mb = e.module.name.as_bytes();
            let fb = e.function.name.as_bytes();
            let mut h = mix(mix(h0, 15), mb.len() as u64);
            h = fold_bytes(h, mb);
            h = mix(h, fb.len() as u64);
            h = fold_bytes(h, fb);
            mix(h, e.arity as u64)
        }
        Term::InternalFun(fun) => match fun.as_ref() {
            InternalFun::Old {
                module,
                free_vars,
                index,
                uniq,
                ..
            } => {
                let mb = module.name.as_bytes();
                let mut h = mix(mix(h0, 16), mb.len() as u64);
                h = fold_bytes(h, mb);
                h = mix(mix(h, (*index as u32) as u64), (*uniq as u32) as u64);
                h = mix(h, free_vars.len() as u64);
                for fv in free_vars {
                    h = fold_term(h, fv);
                }
                h
            }
            InternalFun::New {
                module,
                arity,
                free_vars,
                index,
                uniq,
                ..
            } => {
                let mb = module.name.as_bytes();
                let mut h = mix(mix(h0, 17), mb.len() as u64);
                h = fold_bytes(h, mb);
                h = mix(mix(h, *arity as u64), *index as u64);
                h = fold_bytes(h, uniq);
                h = mix(h, free_vars.len() as u64);
                for fv in free_vars {
                    h = fold_term(h, fv);
                }
                h
            }
        },
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 4 {
        return REJECTED;
    }
    let mut h: u64 = FNV_OFFSET;
    let mut pos: usize = 0;
    let mut count: u64 = 0;

    while pos < data.len() {
        if data.len() - pos < 4 {
            return REJECTED;
        }
        let plen = u32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if plen == 0 || plen > data.len() - pos {
            return REJECTED;
        }
        let payload = &data[pos..pos + plen];
        pos += plen;

        h = mix(h, plen as u64);
        let mut cursor = Cursor::new(payload);
        let term = match Term::decode(&mut cursor) {
            Ok(t) => t,
            Err(_) => return REJECTED,
        };
        if cursor.position() as usize != payload.len() {
            return REJECTED;
        }
        h = fold_term(h, &term);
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
