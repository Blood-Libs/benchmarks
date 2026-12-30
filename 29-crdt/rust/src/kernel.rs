use core::cmp::Ordering;
use crdts::{CmRDT, CvRDT, MVReg, Orswot, PNCounter, VClock};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 || (n & 3) != 0 {
        return REJECTED;
    }

    let mut vc: [VClock<u64>; 4] = [VClock::new(), VClock::new(), VClock::new(), VClock::new()];
    let mut pn: [PNCounter<u64>; 4] = [
        PNCounter::new(),
        PNCounter::new(),
        PNCounter::new(),
        PNCounter::new(),
    ];
    let mut mv: [MVReg<u64, u64>; 4] = [MVReg::new(), MVReg::new(), MVReg::new(), MVReg::new()];
    let mut sw: [Orswot<u64, u64>; 4] = [Orswot::new(), Orswot::new(), Orswot::new(), Orswot::new()];

    let mut h = FNV_OFFSET;
    let mut pos: usize = 0;
    while pos < n {
        let op = data[pos];
        let a = (data[pos + 1] & 3) as usize;
        let b = data[pos + 2] as u64;
        let c = data[pos + 3] as u64;
        let actor = (a as u64) + 1;

        match op {
            0 => {
                let d = vc[a].inc(actor);
                vc[a].apply(d);
            }
            1 => {
                let src = (b & 3) as usize;
                if src != a {
                    let copy = vc[src].clone();
                    vc[a].merge(copy);
                }
            }
            2 => {
                let src = (b & 3) as usize;
                let ord_tag = match vc[a].partial_cmp(&vc[src]) {
                    Some(Ordering::Equal) => 1u64,
                    Some(Ordering::Less) => 2u64,
                    Some(Ordering::Greater) => 3u64,
                    None => 4u64,
                };
                h = mix(h, ord_tag);
            }
            3 => {
                let o = pn[a].inc_many(actor, b + 1);
                pn[a].apply(o);
            }
            4 => {
                let o = pn[a].dec_many(actor, b + 1);
                pn[a].apply(o);
            }
            5 => {
                let src = (b & 3) as usize;
                if src != a {
                    let copy = pn[src].clone();
                    pn[a].merge(copy);
                }
            }
            6 => {
                let val = (b << 8) | c;
                let ctx = mv[a].read_ctx().derive_add_ctx(actor);
                let o = mv[a].write(val, ctx);
                mv[a].apply(o);
            }
            7 => {
                let src = (b & 3) as usize;
                if src != a {
                    let copy = mv[src].clone();
                    mv[a].merge(copy);
                }
            }
            8 => {
                let ctx = sw[a].read_ctx().derive_add_ctx(actor);
                let o = sw[a].add(b, ctx);
                sw[a].apply(o);
            }
            9 => {
                let ctx = sw[a].read_ctx().derive_rm_ctx();
                let o = sw[a].rm(b, ctx);
                sw[a].apply(o);
            }
            10 => {
                let src = (b & 3) as usize;
                if src != a {
                    let copy = sw[src].clone();
                    sw[a].merge(copy);
                }
            }
            _ => return REJECTED,
        }
        pos += 4;
    }

    for r in 1..4 {
        let vc_r = vc[r].clone();
        vc[0].merge(vc_r);
        let pn_r = pn[r].clone();
        pn[0].merge(pn_r);
        let mv_r = mv[r].clone();
        mv[0].merge(mv_r);
        let sw_r = sw[r].clone();
        sw[0].merge(sw_r);
    }
    for r in 1..4 {
        let vc0 = vc[0].clone();
        vc[r].merge(vc0);
        let pn0 = pn[0].clone();
        pn[r].merge(pn0);
        let mv0 = mv[0].clone();
        mv[r].merge(mv0);
        let sw0 = sw[0].clone();
        sw[r].merge(sw0);
    }

    for a_id in 1u64..=4u64 {
        let v0 = vc[0].get(&a_id);
        if v0 != vc[3].get(&a_id) {
            return REJECTED;
        }
        h = mix(h, v0);
    }

    let pn0 = i64::try_from(&pn[0].read()).unwrap_or(i64::MIN);
    let pn3 = i64::try_from(&pn[3].read()).unwrap_or(i64::MAX);
    if pn0 != pn3 {
        return REJECTED;
    }
    h = mix(h, pn0 as u64);

    let mut mv0_vals = mv[0].read().val;
    let mut mv3_vals = mv[3].read().val;
    mv0_vals.sort_unstable();
    mv3_vals.sort_unstable();
    if mv0_vals != mv3_vals {
        return REJECTED;
    }
    h = mix(h, mv0_vals.len() as u64);
    for v in mv0_vals {
        h = mix(h, v);
    }

    let mut sw0_vals: Vec<u64> = sw[0].read().val.into_iter().collect();
    let mut sw3_vals: Vec<u64> = sw[3].read().val.into_iter().collect();
    sw0_vals.sort_unstable();
    sw3_vals.sort_unstable();
    if sw0_vals != sw3_vals {
        return REJECTED;
    }
    h = mix(h, sw0_vals.len() as u64);
    for v in sw0_vals {
        h = mix(h, v);
    }

    h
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
