use std::fmt::Write;

use scim_v2::filter::{AttrExp, AttrPath, CompValue, CompareOp, Filter, ValFilter};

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
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline]
fn fold_attr_path(h0: u64, p: &AttrPath) -> u64 {
    let mut h = match p.uri.as_deref() {
        Some(u) => fold_str(mix(h0, 1), u),
        None => mix(h0, 0),
    };
    h = fold_str(h, &p.name);
    match p.sub_attr.as_deref() {
        Some(sub) => fold_str(mix(h, 1), sub),
        None => mix(h, 0),
    }
}

#[inline]
fn fold_op(h: u64, op: &CompareOp) -> u64 {
    let tag: u64 = match op {
        CompareOp::Eq => 1,
        CompareOp::Ne => 2,
        CompareOp::Co => 3,
        CompareOp::Sw => 4,
        CompareOp::Ew => 5,
        CompareOp::Gt => 6,
        CompareOp::Ge => 7,
        CompareOp::Lt => 8,
        CompareOp::Le => 9,
    };
    mix(h, tag)
}

#[inline]
fn fold_value(h: u64, v: &CompValue, num_buf: &mut String) -> u64 {
    match v {
        CompValue::Null => mix(h, 0),
        CompValue::False => mix(h, 1),
        CompValue::True => mix(h, 2),
        CompValue::Number(n) => {
            num_buf.clear();
            let _ = write!(num_buf, "{n}");
            fold_str(mix(h, 3), num_buf)
        }
        CompValue::Str(s) => fold_str(mix(h, 4), s),
    }
}

#[inline]
fn fold_attr_exp(h0: u64, exp: &AttrExp, num_buf: &mut String) -> u64 {
    match exp {
        AttrExp::Present(path) => fold_attr_path(mix(h0, 10), path),
        AttrExp::Comparison(path, op, val) => {
            let h = fold_attr_path(mix(h0, 11), path);
            let h = fold_op(h, op);
            fold_value(h, val, num_buf)
        }
    }
}

fn fold_val_filter(h0: u64, vf: &ValFilter, num_buf: &mut String) -> u64 {
    match vf {
        ValFilter::Attr(exp) => fold_attr_exp(h0, exp, num_buf),
        ValFilter::Not(inner) => fold_val_filter(mix(h0, 13), inner, num_buf),
        ValFilter::And(items) => {
            let mut h = mix(mix(h0, 14), items.len() as u64);
            for item in items.iter() {
                h = fold_val_filter(h, item, num_buf);
            }
            h
        }
        ValFilter::Or(items) => {
            let mut h = mix(mix(h0, 15), items.len() as u64);
            for item in items.iter() {
                h = fold_val_filter(h, item, num_buf);
            }
            h
        }
    }
}

fn fold_filter(h0: u64, f: &Filter, num_buf: &mut String) -> u64 {
    match f {
        Filter::Attr(exp) => fold_attr_exp(h0, exp, num_buf),
        Filter::ValuePath(vp) => {
            let h = fold_attr_path(mix(h0, 12), &vp.attr);
            fold_val_filter(h, &vp.filter, num_buf)
        }
        Filter::Not(inner) => fold_filter(mix(h0, 13), inner, num_buf),
        Filter::And(items) => {
            let mut h = mix(mix(h0, 14), items.len() as u64);
            for item in items.iter() {
                h = fold_filter(h, item, num_buf);
            }
            h
        }
        Filter::Or(items) => {
            let mut h = mix(mix(h0, 15), items.len() as u64);
            for item in items.iter() {
                h = fold_filter(h, item, num_buf);
            }
            h
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut expr_count: u64 = 0;
    let mut num_buf = String::with_capacity(32);

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let flt: Filter = match src.parse() {
            Ok(f) => f,
            Err(_) => return REJECTED,
        };
        h = fold_filter(h, &flt, &mut num_buf);
        expr_count += 1;
    }

    mix(h, expr_count)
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
