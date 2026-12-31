use std::net::{Ipv4Addr, Ipv6Addr};
use ipnet::{Ipv4Net, Ipv6Net};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_v4(h: u64, ip: Ipv4Addr) -> u64 {
    mix(h, u32::from(ip) as u64)
}

#[inline(always)]
fn fold_v6(h: u64, ip: Ipv6Addr) -> u64 {
    let bits: u128 = u128::from(ip);
    mix(mix(h, (bits >> 64) as u64), bits as u64)
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]])
}

#[inline]
fn upper_bound_v4(agg: &[Ipv4Net], target: Ipv4Addr) -> usize {
    let mut lo: usize = 0;
    let mut hi: usize = agg.len();
    while lo < hi {
        let mid = lo + ((hi - lo) >> 1);
        if agg[mid].addr() <= target {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    lo
}

#[inline]
fn upper_bound_v6(agg: &[Ipv6Net], target: Ipv6Addr) -> usize {
    let mut lo: usize = 0;
    let mut hi: usize = agg.len();
    while lo < hi {
        let mid = lo + ((hi - lo) >> 1);
        if agg[mid].addr() <= target {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    lo
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 24 || &data[0..4] != b"IPN1" {
        return REJECTED;
    }
    let n_v4_cidrs = read_u32_le(data, 4) as usize;
    let n_v6_cidrs = read_u32_le(data, 8) as usize;
    let n_v4_addrs = read_u32_le(data, 12) as usize;
    let n_v6_addrs = read_u32_le(data, 16) as usize;
    let subnet_delta = data[20];
    let host_take = data[21] as usize;
    let subnet_stride = data[22] as usize;
    let host_stride = data[23] as usize;
    if n_v4_cidrs == 0 || n_v6_cidrs == 0 || subnet_stride == 0 || host_stride == 0 {
        return REJECTED;
    }

    let mut pos: usize = 24;
    let mut h: u64 = FNV_OFFSET;

    // Phase 1a: Parse IPv4 CIDRs and fold properties
    let mut v4_nets: Vec<Ipv4Net> = Vec::with_capacity(n_v4_cidrs);
    for _ in 0..n_v4_cidrs {
        if pos >= n {
            return REJECTED;
        }
        let rlen = data[pos] as usize;
        pos += 1;
        if pos + rlen > n {
            return REJECTED;
        }
        let s = match core::str::from_utf8(&data[pos..pos + rlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let net: Ipv4Net = match s.parse() {
            Ok(net) => net,
            Err(_) => return REJECTED,
        };
        pos += rlen;
        v4_nets.push(net);
        h = fold_v4(h, net.addr());
        h = mix(h, net.prefix_len() as u64);
        h = fold_v4(h, net.network());
        h = fold_v4(h, net.broadcast());
        h = fold_v4(h, net.netmask());
        h = fold_v4(h, net.hostmask());
        match net.supernet() {
            Some(sup) => {
                h = mix(h, 1);
                h = fold_v4(h, sup.addr());
                h = mix(h, sup.prefix_len() as u64);
            }
            None => {
                h = mix(h, 0);
            }
        }
    }

    // Phase 1b: Parse IPv6 CIDRs and fold properties
    let mut v6_nets: Vec<Ipv6Net> = Vec::with_capacity(n_v6_cidrs);
    for _ in 0..n_v6_cidrs {
        if pos >= n {
            return REJECTED;
        }
        let rlen = data[pos] as usize;
        pos += 1;
        if pos + rlen > n {
            return REJECTED;
        }
        let s = match core::str::from_utf8(&data[pos..pos + rlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let net: Ipv6Net = match s.parse() {
            Ok(net) => net,
            Err(_) => return REJECTED,
        };
        pos += rlen;
        v6_nets.push(net);
        h = fold_v6(h, net.addr());
        h = mix(h, net.prefix_len() as u64);
        h = fold_v6(h, net.network());
        h = fold_v6(h, net.broadcast());
        h = fold_v6(h, net.netmask());
        h = fold_v6(h, net.hostmask());
        match net.supernet() {
            Some(sup) => {
                h = mix(h, 1);
                h = fold_v6(h, sup.addr());
                h = mix(h, sup.prefix_len() as u64);
            }
            None => {
                h = mix(h, 0);
            }
        }
    }

    // Phase 2a: Aggregate IPv4 (`ipnet 2.12.3` takes `&Vec<Ipv4Net>`)
    let agg_v4: Vec<Ipv4Net> = Ipv4Net::aggregate(&v4_nets);
    let agg4_len = agg_v4.len();
    if agg4_len == 0 {
        return REJECTED;
    }
    h = mix(h, agg4_len as u64);
    for anet in &agg_v4 {
        h = fold_v4(h, anet.addr());
        h = mix(h, anet.prefix_len() as u64);
    }

    // Phase 2b: Aggregate IPv6 (`ipnet 2.12.3` takes `&Vec<Ipv6Net>`)
    let agg_v6: Vec<Ipv6Net> = Ipv6Net::aggregate(&v6_nets);
    let agg6_len = agg_v6.len();
    if agg6_len == 0 {
        return REJECTED;
    }
    h = mix(h, agg6_len as u64);
    for anet in &agg_v6 {
        h = fold_v6(h, anet.addr());
        h = mix(h, anet.prefix_len() as u64);
    }

    // Phase 3a: IPv4 contains_ip & contains_net
    let mut v4_hits: u64 = 0;
    for q4 in 0..n_v4_addrs {
        if pos >= n {
            return REJECTED;
        }
        let rlen = data[pos] as usize;
        pos += 1;
        if pos + rlen > n {
            return REJECTED;
        }
        let s = match core::str::from_utf8(&data[pos..pos + rlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let ip: Ipv4Addr = match s.parse() {
            Ok(ip) => ip,
            Err(_) => return REJECTED,
        };
        pos += rlen;
        let lo = upper_bound_v4(&agg_v4, ip);
        if lo > 0 && agg_v4[lo - 1].contains(&ip) {
            v4_hits += 1;
            h = mix(h, (((lo - 1) as u64) << 8) | (agg_v4[lo - 1].prefix_len() as u64));
        } else {
            h = mix(h, 0);
        }
        let mut mask: u64 = 0;
        for k in 0..8usize {
            let j = (q4 * 17 + k * 73) % agg4_len;
            if agg_v4[j].contains(&ip) {
                mask |= 1u64 << k;
            }
        }
        h = mix(h, mask);
    }
    h = mix(h, v4_hits);

    let mut v4_net_hits: u64 = 0;
    for orig in &v4_nets {
        let lo = upper_bound_v4(&agg_v4, orig.network());
        if lo > 0 && agg_v4[lo - 1].contains(orig) {
            v4_net_hits += 1;
        }
    }
    h = mix(h, v4_net_hits);

    // Phase 3b: IPv6 contains_ip & contains_net
    let mut v6_hits: u64 = 0;
    for q6 in 0..n_v6_addrs {
        if pos >= n {
            return REJECTED;
        }
        let rlen = data[pos] as usize;
        pos += 1;
        if pos + rlen > n {
            return REJECTED;
        }
        let s = match core::str::from_utf8(&data[pos..pos + rlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let ip: Ipv6Addr = match s.parse() {
            Ok(ip) => ip,
            Err(_) => return REJECTED,
        };
        pos += rlen;
        let lo = upper_bound_v6(&agg_v6, ip);
        if lo > 0 && agg_v6[lo - 1].contains(&ip) {
            v6_hits += 1;
            h = mix(h, (((lo - 1) as u64) << 8) | (agg_v6[lo - 1].prefix_len() as u64));
        } else {
            h = mix(h, 0);
        }
        let mut mask: u64 = 0;
        for k in 0..8usize {
            let j = (q6 * 17 + k * 73) % agg6_len;
            if agg_v6[j].contains(&ip) {
                mask |= 1u64 << k;
            }
        }
        h = mix(h, mask);
    }
    h = mix(h, v6_hits);

    let mut v6_net_hits: u64 = 0;
    for orig in &v6_nets {
        let lo = upper_bound_v6(&agg_v6, orig.network());
        if lo > 0 && agg_v6[lo - 1].contains(orig) {
            v6_net_hits += 1;
        }
    }
    h = mix(h, v6_net_hits);

    if pos != n {
        return REJECTED;
    }

    // Phase 3c: subnets(prefix + subnet_delta) sample
    let mut s4 = 0usize;
    while s4 < agg4_len {
        let net = agg_v4[s4];
        if net.prefix_len() <= 32 - subnet_delta {
            let subs = match net.subnets(net.prefix_len() + subnet_delta) {
                Ok(subs) => subs,
                Err(_) => return REJECTED,
            };
            for sub in subs {
                h = fold_v4(h, sub.addr());
                h = mix(h, sub.prefix_len() as u64);
            }
        }
        s4 += subnet_stride;
    }
    let mut s6 = 0usize;
    while s6 < agg6_len {
        let net = agg_v6[s6];
        if net.prefix_len() <= 128 - subnet_delta {
            let subs = match net.subnets(net.prefix_len() + subnet_delta) {
                Ok(subs) => subs,
                Err(_) => return REJECTED,
            };
            for sub in subs {
                h = fold_v6(h, sub.addr());
                h = mix(h, sub.prefix_len() as u64);
            }
        }
        s6 += subnet_stride;
    }

    // Phase 3d: hosts().take(host_take) sample
    let mut h4 = 0usize;
    while h4 < agg4_len {
        let mut cnt: u64 = 0;
        for ip in agg_v4[h4].hosts().take(host_take) {
            h = fold_v4(h, ip);
            cnt += 1;
        }
        h = mix(h, cnt);
        h4 += host_stride;
    }
    let mut h6 = 0usize;
    while h6 < agg6_len {
        let mut cnt: u64 = 0;
        for ip in agg_v6[h6].hosts().take(host_take) {
            h = fold_v6(h, ip);
            cnt += 1;
        }
        h = mix(h, cnt);
        h6 += host_stride;
    }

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
