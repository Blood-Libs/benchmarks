use resolv_conf::{Config, Family, Lookup, Network, ScopedIp};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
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
fn flags_mask(cfg: &Config) -> u32 {
    let mut m: u32 = 0;
    if cfg.debug { m |= 1u32 << 0; }
    if cfg.rotate { m |= 1u32 << 1; }
    if cfg.no_check_names { m |= 1u32 << 2; }
    if cfg.inet6 { m |= 1u32 << 3; }
    if cfg.ip6_bytestring { m |= 1u32 << 4; }
    if cfg.ip6_dotint { m |= 1u32 << 5; }
    if cfg.edns0 { m |= 1u32 << 6; }
    if cfg.single_request { m |= 1u32 << 7; }
    if cfg.single_request_reopen { m |= 1u32 << 8; }
    if cfg.no_tld_query { m |= 1u32 << 9; }
    if cfg.use_vc { m |= 1u32 << 10; }
    if cfg.no_reload { m |= 1u32 << 11; }
    if cfg.trust_ad { m |= 1u32 << 12; }
    if cfg.no_aaaa { m |= 1u32 << 13; }
    m
}

#[inline]
fn fold_config(cfg: &Config, mut h: u64) -> u64 {
    let mut h_ns: u64 = FNV_OFFSET;
    for ns in &cfg.nameservers {
        match ns {
            ScopedIp::V4(addr) => {
                h_ns = mix(h_ns, 4);
                h_ns = fold_bytes(h_ns, &addr.octets());
            }
            ScopedIp::V6(addr, scope) => {
                h_ns = mix(h_ns, 6);
                h_ns = fold_bytes(h_ns, &addr.octets());
                match scope {
                    Some(sc) => {
                        let sb = sc.as_bytes();
                        h_ns = mix(h_ns, 1);
                        h_ns = mix(h_ns, sb.len() as u64);
                        h_ns = fold_bytes(h_ns, sb);
                    }
                    None => {
                        h_ns = mix(h_ns, 0);
                    }
                }
            }
        }
    }

    let mut h_sort: u64 = FNV_OFFSET;
    for net in &cfg.sortlist {
        match net {
            Network::V4(addr, mask) => {
                h_sort = mix(h_sort, 4);
                h_sort = fold_bytes(h_sort, &addr.octets());
                h_sort = fold_bytes(h_sort, &mask.octets());
            }
            Network::V6(addr, mask) => {
                h_sort = mix(h_sort, 6);
                h_sort = fold_bytes(h_sort, &addr.octets());
                h_sort = fold_bytes(h_sort, &mask.octets());
            }
        }
    }

    let mut h_lookup: u64 = FNV_OFFSET;
    for lk in &cfg.lookup {
        match lk {
            Lookup::File => {
                h_lookup = mix(h_lookup, 1);
            }
            Lookup::Bind => {
                h_lookup = mix(h_lookup, 2);
            }
            Lookup::Extra(name) => {
                let nb = name.as_bytes();
                h_lookup = mix(h_lookup, 3);
                h_lookup = mix(h_lookup, nb.len() as u64);
                h_lookup = fold_bytes(h_lookup, nb);
            }
        }
    }

    let mut h_family: u64 = FNV_OFFSET;
    for fam in &cfg.family {
        match fam {
            Family::Inet4 => {
                h_family = mix(h_family, 4);
            }
            Family::Inet6 => {
                h_family = mix(h_family, 6);
            }
        }
    }

    // 1. Nameservers
    h = mix(h, cfg.nameservers.len() as u64);
    h = mix(h, h_ns);

    // 2. Domain
    match cfg.get_domain() {
        Some(d) => {
            let db = d.as_bytes();
            h = mix(h, 1);
            h = mix(h, db.len() as u64);
            h = fold_bytes(h, db);
        }
        None => {
            h = mix(h, 0);
        }
    }

    // 3. Search
    match cfg.get_search() {
        Some(xs) => {
            h = mix(h, 1);
            for s in xs {
                let sb = s.as_bytes();
                h = mix(h, sb.len() as u64);
                h = fold_bytes(h, sb);
            }
            h = mix(h, xs.len() as u64);
        }
        None => {
            h = mix(h, 0);
        }
    }

    // 4. Effective get_last_search_or_domain()
    let mut eff_count: u64 = 0;
    for d in cfg.get_last_search_or_domain() {
        let db = d.as_bytes();
        eff_count += 1;
        h = mix(h, db.len() as u64);
        h = fold_bytes(h, db);
    }
    h = mix(h, eff_count);

    // 5. Sortlist
    h = mix(h, cfg.sortlist.len() as u64);
    h = mix(h, h_sort);

    // 6. OpenBSD lookup & family
    h = mix(h, cfg.lookup.len() as u64);
    h = mix(h, h_lookup);
    h = mix(h, cfg.family.len() as u64);
    h = mix(h, h_family);

    // 7. Scalar options & flags
    h = mix(h, cfg.ndots as u64);
    h = mix(h, cfg.timeout as u64);
    h = mix(h, cfg.attempts as u64);
    h = mix(h, flags_mask(cfg) as u64);
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }

    let mut h: u64 = FNV_OFFSET;
    let mut pos: usize = 0;
    let mut file_count: u64 = 0;

    while pos + 4 <= n {
        let flen = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if pos + flen > n {
            return REJECTED;
        }
        let cfg = match Config::parse(&data[pos..pos + flen]) {
            Ok(c) => c,
            Err(_) => return REJECTED,
        };
        h = fold_config(&cfg, h);
        pos += flen;
        file_count += 1;
    }

    if pos != n || file_count == 0 {
        return REJECTED;
    }

    h = mix(h, file_count);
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
