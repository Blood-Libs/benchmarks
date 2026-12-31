use mailrs_spf::{Mechanism, Qualifier, Record};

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
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut rec_count: u64 = 0;
    let mut total_mechs: u64 = 0;

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let rec = match Record::parse(src) {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };

        let n_mechs = rec.mechanisms.len() as u64;
        h = mix(h, n_mechs);

        for mech in &rec.mechanisms {
            let qtag: u64 = match mech.qualifier() {
                Qualifier::Pass => 1,
                Qualifier::Fail => 2,
                Qualifier::SoftFail => 3,
                Qualifier::Neutral => 4,
            };
            h = mix(h, qtag);

            match mech {
                Mechanism::All { .. } => {
                    h = mix(h, 1);
                }
                Mechanism::Ip4 { addr, prefix, .. } => {
                    h = mix(h, 2);
                    h = fold_bytes(h, &addr.octets());
                    h = mix(h, *prefix as u64);
                }
                Mechanism::Ip6 { addr, prefix, .. } => {
                    h = mix(h, 3);
                    h = fold_bytes(h, &addr.octets());
                    h = mix(h, *prefix as u64);
                }
                Mechanism::A {
                    domain,
                    ip4_prefix,
                    ip6_prefix,
                    ..
                } => {
                    h = mix(h, 4);
                    h = fold_opt_str(h, domain.as_deref());
                    h = mix(h, *ip4_prefix as u64);
                    h = mix(h, *ip6_prefix as u64);
                }
                Mechanism::Mx {
                    domain,
                    ip4_prefix,
                    ip6_prefix,
                    ..
                } => {
                    h = mix(h, 5);
                    h = fold_opt_str(h, domain.as_deref());
                    h = mix(h, *ip4_prefix as u64);
                    h = mix(h, *ip6_prefix as u64);
                }
                Mechanism::Include { domain, .. } => {
                    h = mix(h, 6);
                    h = fold_str(h, domain.as_str());
                }
                Mechanism::Exists { domain, .. } => {
                    h = mix(h, 7);
                    h = fold_str(h, domain.as_str());
                }
            }
        }

        h = fold_opt_str(h, rec.redirect.as_deref());
        total_mechs += n_mechs;
        rec_count += 1;
    }

    mix(mix(h, rec_count), total_mechs)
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
