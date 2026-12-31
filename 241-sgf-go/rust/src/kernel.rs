use std::collections::HashSet;

use sgf_parse::go::{self, Move, Point, Prop};
use sgf_parse::{Color, Double, SgfNode};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const PT_SEED: u64 = 0x9e37_79b9_7f4a_7c15;
const LB_SEED: u64 = 0x517c_c1b7_2722_0a95;
const PAIR_SEED: u64 = 0x94d0_49bb_1331_11eb;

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

#[inline(always)]
fn fold_str(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_f64(h: u64, v: f64) -> u64 {
    let bits = if v == 0.0 { 0u64 } else { v.to_bits() };
    mix(h, bits)
}

#[inline(always)]
fn fold_point_set(h: u64, pts: &HashSet<Point>) -> u64 {
    let mut xor_acc: u64 = 0;
    let mut add_acc: u64 = 0;
    for pt in pts {
        let ph = mix(mix(PT_SEED, pt.x as u64), pt.y as u64);
        xor_acc ^= ph;
        add_acc = add_acc.wrapping_add(ph);
    }
    mix(mix(mix(h, pts.len() as u64), xor_acc), add_acc)
}

#[inline(always)]
fn fold_pair_set(h: u64, pairs: &HashSet<(Point, Point)>) -> u64 {
    let mut xor_acc: u64 = 0;
    let mut add_acc: u64 = 0;
    for (p1, p2) in pairs {
        let eh = mix(
            mix(mix(mix(PAIR_SEED, p1.x as u64), p1.y as u64), p2.x as u64),
            p2.y as u64,
        );
        xor_acc ^= eh;
        add_acc = add_acc.wrapping_add(eh);
    }
    mix(mix(mix(h, pairs.len() as u64), xor_acc), add_acc)
}

#[inline(always)]
fn fold_double(h: u64, d: Double) -> u64 {
    mix(
        h,
        match d {
            Double::One => 1,
            Double::Two => 2,
        },
    )
}

#[inline(always)]
fn fold_move(h: u64, mv: Move) -> u64 {
    match mv {
        Move::Pass => mix(h, 0),
        Move::Move(pt) => mix(mix(mix(h, 1), pt.x as u64), pt.y as u64),
    }
}

fn fold_prop(h0: u64, prop: &Prop, move_count: &mut u64) -> Option<u64> {
    let h = match prop {
        Prop::B(mv) => {
            *move_count += 1;
            fold_move(mix(h0, 1), *mv)
        }
        Prop::W(mv) => {
            *move_count += 1;
            fold_move(mix(h0, 2), *mv)
        }
        Prop::KO => mix(h0, 3),
        Prop::MN(v) => mix(mix(h0, 4), *v as u64),
        Prop::AB(ps) => fold_point_set(mix(h0, 5), ps),
        Prop::AW(ps) => fold_point_set(mix(h0, 6), ps),
        Prop::AE(ps) => fold_point_set(mix(h0, 7), ps),
        Prop::PL(c) => mix(
            mix(h0, 8),
            match c {
                Color::Black => 1,
                Color::White => 2,
            },
        ),
        Prop::C(t) => fold_str(mix(h0, 9), t.text.as_bytes()),
        Prop::N(t) => fold_str(mix(h0, 10), t.text.as_bytes()),
        Prop::DM(d) => fold_double(mix(h0, 11), *d),
        Prop::GB(d) => fold_double(mix(h0, 12), *d),
        Prop::GW(d) => fold_double(mix(h0, 13), *d),
        Prop::HO(d) => fold_double(mix(h0, 14), *d),
        Prop::UC(d) => fold_double(mix(h0, 15), *d),
        Prop::V(v) => fold_f64(mix(h0, 16), *v),
        Prop::BM(d) => fold_double(mix(h0, 17), *d),
        Prop::DO => mix(h0, 18),
        Prop::IT => mix(h0, 19),
        Prop::TE(d) => fold_double(mix(h0, 20), *d),
        Prop::AR(ps) => fold_pair_set(mix(h0, 21), ps),
        Prop::LN(ps) => fold_pair_set(mix(h0, 22), ps),
        Prop::CR(ps) => fold_point_set(mix(h0, 23), ps),
        Prop::SQ(ps) => fold_point_set(mix(h0, 24), ps),
        Prop::TR(ps) => fold_point_set(mix(h0, 25), ps),
        Prop::MA(ps) => fold_point_set(mix(h0, 26), ps),
        Prop::SL(ps) => fold_point_set(mix(h0, 27), ps),
        Prop::DD(ps) => fold_point_set(mix(h0, 28), ps),
        Prop::LB(lbs) => {
            let mut xor_acc: u64 = 0;
            let mut add_acc: u64 = 0;
            for (pt, lbl) in lbs {
                let lh = fold_str(
                    mix(mix(LB_SEED, pt.x as u64), pt.y as u64),
                    lbl.text.as_bytes(),
                );
                xor_acc ^= lh;
                add_acc = add_acc.wrapping_add(lh);
            }
            mix(mix(mix(mix(h0, 29), lbs.len() as u64), xor_acc), add_acc)
        }
        Prop::AP((name, ver)) => fold_str(
            fold_str(mix(h0, 30), name.text.as_bytes()),
            ver.text.as_bytes(),
        ),
        Prop::CA(t) => fold_str(mix(h0, 31), t.text.as_bytes()),
        Prop::FF(v) => mix(mix(h0, 32), *v as u64),
        Prop::GM(v) => mix(mix(h0, 33), *v as u64),
        Prop::ST(v) => mix(mix(h0, 34), *v as u64),
        Prop::SZ((w, h_sz)) => mix(mix(mix(h0, 35), *w as u64), *h_sz as u64),
        Prop::AN(t) => fold_str(mix(h0, 36), t.text.as_bytes()),
        Prop::BR(t) => fold_str(mix(h0, 37), t.text.as_bytes()),
        Prop::BT(t) => fold_str(mix(h0, 38), t.text.as_bytes()),
        Prop::CP(t) => fold_str(mix(h0, 39), t.text.as_bytes()),
        Prop::DT(t) => fold_str(mix(h0, 40), t.text.as_bytes()),
        Prop::EV(t) => fold_str(mix(h0, 41), t.text.as_bytes()),
        Prop::GC(t) => fold_str(mix(h0, 42), t.text.as_bytes()),
        Prop::GN(t) => fold_str(mix(h0, 43), t.text.as_bytes()),
        Prop::ON(t) => fold_str(mix(h0, 44), t.text.as_bytes()),
        Prop::OT(t) => fold_str(mix(h0, 45), t.text.as_bytes()),
        Prop::PB(t) => fold_str(mix(h0, 46), t.text.as_bytes()),
        Prop::PC(t) => fold_str(mix(h0, 47), t.text.as_bytes()),
        Prop::PW(t) => fold_str(mix(h0, 48), t.text.as_bytes()),
        Prop::RE(t) => fold_str(mix(h0, 49), t.text.as_bytes()),
        Prop::RO(t) => fold_str(mix(h0, 50), t.text.as_bytes()),
        Prop::RU(t) => fold_str(mix(h0, 51), t.text.as_bytes()),
        Prop::SO(t) => fold_str(mix(h0, 52), t.text.as_bytes()),
        Prop::TM(v) => fold_f64(mix(h0, 53), *v),
        Prop::US(t) => fold_str(mix(h0, 54), t.text.as_bytes()),
        Prop::WR(t) => fold_str(mix(h0, 55), t.text.as_bytes()),
        Prop::WT(t) => fold_str(mix(h0, 56), t.text.as_bytes()),
        Prop::BL(v) => fold_f64(mix(h0, 57), *v),
        Prop::WL(v) => fold_f64(mix(h0, 58), *v),
        Prop::OB(v) => mix(mix(h0, 59), *v as u64),
        Prop::OW(v) => mix(mix(h0, 60), *v as u64),
        Prop::FG(opt) => match opt {
            None => mix(mix(h0, 61), 0),
            Some((fl, name)) => fold_str(
                mix(mix(mix(h0, 61), 1), *fl as u64),
                name.text.as_bytes(),
            ),
        },
        Prop::PM(v) => mix(mix(h0, 62), *v as u64),
        Prop::VW(ps) => fold_point_set(mix(h0, 63), ps),
        Prop::HA(v) => mix(mix(h0, 64), *v as u64),
        Prop::KM(v) => fold_f64(mix(h0, 65), *v),
        Prop::TB(ps) => fold_point_set(mix(h0, 66), ps),
        Prop::TW(ps) => fold_point_set(mix(h0, 67), ps),
        Prop::Unknown(ident, vals) => {
            let mut hu = mix(fold_str(mix(h0, 68), ident.as_bytes()), vals.len() as u64);
            for v in vals {
                hu = fold_str(hu, v.as_bytes());
            }
            hu
        }
        Prop::Invalid(_, _) => return None,
    };
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let text = match std::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let roots = match go::parse(text) {
        Ok(r) => r,
        Err(_) => return REJECTED,
    };
    if roots.is_empty() {
        return REJECTED;
    }

    let mut h: u64 = FNV_OFFSET;
    let mut tree_count: u64 = 0;
    let mut node_count: u64 = 0;
    let mut move_count: u64 = 0;
    let mut stack: Vec<(&SgfNode<Prop>, u64, usize)> = Vec::with_capacity(512);

    for root in &roots {
        tree_count += 1;
        h = mix(h, 0x2001);

        // Pre-order visit root node
        node_count += 1;
        h = mix(h, 0x2002);
        h = mix(h, 0);
        for prop in &root.properties {
            h = match fold_prop(h, prop, &mut move_count) {
                Some(next) => next,
                None => return REJECTED,
            };
        }
        stack.clear();
        stack.push((root, 0, 0));

        // Iterative DFS (immune to stack overflow on deep 250+ move lines in WASM32)
        while !stack.is_empty() {
            let last_idx = stack.len() - 1;
            let (node, depth, child_idx) = stack[last_idx];
            if child_idx < node.children.len() {
                stack[last_idx].2 = child_idx + 1;
                let child = &node.children[child_idx];
                let child_depth = depth + 1;
                node_count += 1;
                h = mix(h, 0x2002);
                h = mix(h, child_depth);
                for prop in &child.properties {
                    h = match fold_prop(h, prop, &mut move_count) {
                        Some(next) => next,
                        None => return REJECTED,
                    };
                }
                stack.push((child, child_depth, 0));
            } else {
                stack.pop();
                h = mix(h, 0x2003);
                h = mix(h, node.children.len() as u64);
            }
        }
        h = mix(h, 0x2004);
    }

    if tree_count == 0 || node_count == 0 {
        return REJECTED;
    }
    h = mix(mix(mix(h, tree_count), node_count), move_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}
