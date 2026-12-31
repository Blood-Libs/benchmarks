use beancount_parser::{metadata, Amount, Date, DirectiveContent, PostingPrice};
use rust_decimal::Decimal;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const TAG_OPT: u64 = 0x11;
const TAG_INC: u64 = 0x12;
const TAG_TXN: u64 = 0x21;
const TAG_OPEN: u64 = 0x22;
const TAG_CLOSE: u64 = 0x23;
const TAG_COMMODITY: u64 = 0x24;
const TAG_BALANCE: u64 = 0x25;
const TAG_PAD: u64 = 0x26;
const TAG_PRICE: u64 = 0x27;
const TAG_EVENT: u64 = 0x28;
const TAG_POSTING: u64 = 0x30;

const SET_TAG: u64 = 0x54;
const SET_LINK: u64 = 0x4c;
const SET_CUR: u64 = 0x43;
const META_KEY_TAG: u64 = 0x6b;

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
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_opt_str(h: u64, s: Option<&str>) -> u64 {
    match s {
        Some(v) => fold_str(mix(h, 1), v),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_date(h: u64, d: Date) -> u64 {
    let h = mix(h, d.year as u64);
    let h = mix(h, d.month as u64);
    mix(h, d.day as u64)
}

#[inline(always)]
fn fold_decimal(h: u64, d: Decimal) -> u64 {
    let n = d.normalize();
    let m: i128 = n.mantissa();
    let neg: u64 = if m < 0 { 1 } else { 0 };
    let mag: u128 = m.unsigned_abs();
    let lo: u64 = mag as u64;
    let hi: u64 = (mag >> 64) as u64;
    let h = mix(h, neg);
    let h = mix(h, n.scale() as u64);
    let h = mix(h, lo);
    mix(h, hi)
}

#[inline(always)]
fn fold_amount(h: u64, a: &Amount<Decimal>) -> u64 {
    fold_str(fold_decimal(h, a.value), a.currency.as_str())
}

#[inline(always)]
fn hash_set_item(tag_const: u64, s: &str) -> u64 {
    let p = fold_str(mix(FNV_OFFSET, tag_const), s);
    mix(p, p >> 32)
}

fn fold_meta_map(h: u64, map: &metadata::Map<Decimal>) -> Option<(u64, u64)> {
    let mut cnt: u64 = 0;
    let mut sum: u64 = 0;
    let mut xor_acc: u64 = 0;
    for (k, v) in map {
        let kh = fold_str(mix(FNV_OFFSET, META_KEY_TAG), k.as_ref());
        let vh = match v {
            metadata::Value::String(s) => fold_str(mix(FNV_OFFSET, 1), s.as_str()),
            metadata::Value::Number(d) => fold_decimal(mix(FNV_OFFSET, 2), *d),
            metadata::Value::Currency(c) => fold_str(mix(FNV_OFFSET, 3), c.as_str()),
            _ => return None,
        };
        let p = mix(mix(FNV_OFFSET, kh), vh);
        let eh = mix(p, p >> 32);
        sum = sum.wrapping_add(eh);
        xor_acc ^= eh;
        cnt += 1;
    }
    let h = mix(mix(mix(h, cnt), sum), xor_acc);
    Some((h, cnt))
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let text = match core::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };

    let file = match beancount_parser::parse::<Decimal>(text) {
        Ok(f) => f,
        Err(_) => return REJECTED,
    };

    let mut h_opts: u64 = FNV_OFFSET;
    let mut opt_count: u64 = 0;
    for o in &file.options {
        h_opts = mix(h_opts, TAG_OPT);
        h_opts = fold_str(h_opts, &o.name);
        h_opts = fold_str(h_opts, &o.value);
        opt_count += 1;
    }

    let mut h_incs: u64 = FNV_OFFSET;
    let mut inc_count: u64 = 0;
    for inc in &file.includes {
        let s = match inc.to_str() {
            Some(v) => v,
            None => return REJECTED,
        };
        h_incs = mix(h_incs, TAG_INC);
        h_incs = fold_str(h_incs, s);
        inc_count += 1;
    }

    let mut h_dirs: u64 = FNV_OFFSET;
    let mut dir_count: u64 = 0;
    let mut total_postings: u64 = 0;
    let mut total_metas: u64 = 0;

    for dir in &file.directives {
        dir_count += 1;
        match &dir.content {
            DirectiveContent::Transaction(trx) => {
                h_dirs = mix(h_dirs, TAG_TXN);
                h_dirs = fold_date(h_dirs, dir.date);
                h_dirs = mix(h_dirs, trx.flag.map(|c| c as u64).unwrap_or(0));
                h_dirs = fold_opt_str(h_dirs, trx.payee.as_deref());
                h_dirs = fold_opt_str(h_dirs, trx.narration.as_deref());

                let mut tcnt: u64 = 0;
                let mut tsum: u64 = 0;
                let mut txor: u64 = 0;
                for t in &trx.tags {
                    let ih = hash_set_item(SET_TAG, t.as_str());
                    tsum = tsum.wrapping_add(ih);
                    txor ^= ih;
                    tcnt += 1;
                }
                h_dirs = mix(mix(mix(h_dirs, tcnt), tsum), txor);

                let mut lcnt: u64 = 0;
                let mut lsum: u64 = 0;
                let mut lxor: u64 = 0;
                for l in &trx.links {
                    let ih = hash_set_item(SET_LINK, l.as_str());
                    lsum = lsum.wrapping_add(ih);
                    lxor ^= ih;
                    lcnt += 1;
                }
                h_dirs = mix(mix(mix(h_dirs, lcnt), lsum), lxor);

                let (nh, mcnt) = match fold_meta_map(h_dirs, &dir.metadata) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                h_dirs = nh;
                total_metas += mcnt;

                for p in &trx.postings {
                    total_postings += 1;
                    h_dirs = mix(h_dirs, TAG_POSTING);
                    h_dirs = mix(h_dirs, p.flag.map(|c| c as u64).unwrap_or(0));
                    h_dirs = fold_str(h_dirs, p.account.as_str());
                    match &p.amount {
                        Some(a) => {
                            h_dirs = mix(h_dirs, 1);
                            h_dirs = fold_amount(h_dirs, a);
                        }
                        None => {
                            h_dirs = mix(h_dirs, 0);
                        }
                    }
                    match &p.cost {
                        Some(c) => {
                            h_dirs = mix(h_dirs, 1);
                            match &c.amount {
                                Some(ca) => {
                                    h_dirs = mix(h_dirs, 1);
                                    h_dirs = fold_amount(h_dirs, ca);
                                }
                                None => {
                                    h_dirs = mix(h_dirs, 0);
                                }
                            }
                            match c.date {
                                Some(cd) => {
                                    h_dirs = mix(h_dirs, 1);
                                    h_dirs = fold_date(h_dirs, cd);
                                }
                                None => {
                                    h_dirs = mix(h_dirs, 0);
                                }
                            }
                        }
                        None => {
                            h_dirs = mix(h_dirs, 0);
                        }
                    }
                    match &p.price {
                        Some(PostingPrice::Unit(a)) => {
                            h_dirs = mix(h_dirs, 1);
                            h_dirs = mix(h_dirs, 1);
                            h_dirs = fold_amount(h_dirs, a);
                        }
                        Some(PostingPrice::Total(a)) => {
                            h_dirs = mix(h_dirs, 1);
                            h_dirs = mix(h_dirs, 2);
                            h_dirs = fold_amount(h_dirs, a);
                        }
                        None => {
                            h_dirs = mix(h_dirs, 0);
                        }
                    }
                    let (ph, pmcnt) = match fold_meta_map(h_dirs, &p.metadata) {
                        Some(v) => v,
                        None => return REJECTED,
                    };
                    h_dirs = ph;
                    total_metas += pmcnt;
                }
                h_dirs = mix(h_dirs, trx.postings.len() as u64);
            }
            DirectiveContent::Open(o) => {
                h_dirs = mix(h_dirs, TAG_OPEN);
                h_dirs = fold_date(h_dirs, dir.date);
                h_dirs = fold_str(h_dirs, o.account.as_str());

                let mut ccnt: u64 = 0;
                let mut csum: u64 = 0;
                let mut cxor: u64 = 0;
                for c in &o.currencies {
                    let ih = hash_set_item(SET_CUR, c.as_str());
                    csum = csum.wrapping_add(ih);
                    cxor ^= ih;
                    ccnt += 1;
                }
                h_dirs = mix(mix(mix(h_dirs, ccnt), csum), cxor);
                h_dirs = fold_opt_str(h_dirs, o.booking_method.as_ref().map(|b| b.as_ref()));

                let (nh, mcnt) = match fold_meta_map(h_dirs, &dir.metadata) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                h_dirs = nh;
                total_metas += mcnt;
            }
            DirectiveContent::Close(c) => {
                h_dirs = mix(h_dirs, TAG_CLOSE);
                h_dirs = fold_date(h_dirs, dir.date);
                h_dirs = fold_str(h_dirs, c.account.as_str());
                let (nh, mcnt) = match fold_meta_map(h_dirs, &dir.metadata) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                h_dirs = nh;
                total_metas += mcnt;
            }
            DirectiveContent::Commodity(c) => {
                h_dirs = mix(h_dirs, TAG_COMMODITY);
                h_dirs = fold_date(h_dirs, dir.date);
                h_dirs = fold_str(h_dirs, c.as_str());
                let (nh, mcnt) = match fold_meta_map(h_dirs, &dir.metadata) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                h_dirs = nh;
                total_metas += mcnt;
            }
            DirectiveContent::Balance(b) => {
                h_dirs = mix(h_dirs, TAG_BALANCE);
                h_dirs = fold_date(h_dirs, dir.date);
                h_dirs = fold_str(h_dirs, b.account.as_str());
                h_dirs = fold_amount(h_dirs, &b.amount);
                match b.tolerance {
                    Some(t) => {
                        h_dirs = fold_decimal(mix(h_dirs, 1), t);
                    }
                    None => {
                        h_dirs = mix(h_dirs, 0);
                    }
                }
                let (nh, mcnt) = match fold_meta_map(h_dirs, &dir.metadata) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                h_dirs = nh;
                total_metas += mcnt;
            }
            DirectiveContent::Pad(p) => {
                h_dirs = mix(h_dirs, TAG_PAD);
                h_dirs = fold_date(h_dirs, dir.date);
                h_dirs = fold_str(h_dirs, p.account.as_str());
                h_dirs = fold_str(h_dirs, p.source_account.as_str());
                let (nh, mcnt) = match fold_meta_map(h_dirs, &dir.metadata) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                h_dirs = nh;
                total_metas += mcnt;
            }
            DirectiveContent::Price(p) => {
                h_dirs = mix(h_dirs, TAG_PRICE);
                h_dirs = fold_date(h_dirs, dir.date);
                h_dirs = fold_str(h_dirs, p.currency.as_str());
                h_dirs = fold_amount(h_dirs, &p.amount);
                let (nh, mcnt) = match fold_meta_map(h_dirs, &dir.metadata) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                h_dirs = nh;
                total_metas += mcnt;
            }
            DirectiveContent::Event(e) => {
                h_dirs = mix(h_dirs, TAG_EVENT);
                h_dirs = fold_date(h_dirs, dir.date);
                h_dirs = fold_str(h_dirs, &e.name);
                h_dirs = fold_str(h_dirs, &e.value);
                let (nh, mcnt) = match fold_meta_map(h_dirs, &dir.metadata) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                h_dirs = nh;
                total_metas += mcnt;
            }
            _ => return REJECTED,
        }
    }

    if dir_count == 0 {
        return REJECTED;
    }

    let mut h = mix(FNV_OFFSET, h_opts);
    h = mix(h, opt_count);
    h = mix(h, h_incs);
    h = mix(h, inc_count);
    h = mix(h, h_dirs);
    h = mix(h, dir_count);
    h = mix(h, total_postings);
    h = mix(h, total_metas);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
