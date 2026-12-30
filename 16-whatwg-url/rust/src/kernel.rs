use url::Url;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    fold_bytes(h, s.as_bytes())
}

#[inline]
fn fold_opt_str(h: u64, s: Option<&str>) -> u64 {
    match s {
        Some(v) => mix(fold_str(h, v), 1),
        None => mix(h, 0),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let sep = match data.iter().position(|&b| b == 0) {
        Some(i) => i,
        None => return REJECTED,
    };

    let mut h = FNV_OFFSET;
    let mut abs_count: u64 = 0;
    for raw in data[..sep].split(|&b| b == b'\n') {
        if raw.is_empty() {
            continue;
        }
        let line = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let u = match Url::parse(line) {
            Ok(parsed) => parsed,
            Err(_) => return REJECTED,
        };
        h = fold_str(h, u.as_str());
        h = fold_str(h, u.scheme());
        h = fold_opt_str(h, u.host_str());
        let port_v = match u.port_or_known_default() {
            Some(p) => (p as u64) + 1,
            None => 0,
        };
        h = mix(h, port_v);
        h = fold_str(h, u.path());
        h = fold_opt_str(h, u.query());
        h = fold_opt_str(h, u.fragment());
        abs_count += 1;
    }
    h = mix(h, abs_count);

    let mut rel_count: u64 = 0;
    for raw in data[sep + 1..].split(|&b| b == b'\n') {
        if raw.is_empty() {
            continue;
        }
        let tab = match raw.iter().position(|&b| b == b'\t') {
            Some(i) => i,
            None => return REJECTED,
        };
        let base_s = match std::str::from_utf8(&raw[..tab]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let rel_s = match std::str::from_utf8(&raw[tab + 1..]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let base_u = match Url::parse(base_s) {
            Ok(u) => u,
            Err(_) => return REJECTED,
        };
        let mut u = match base_u.join(rel_s) {
            Ok(j) => j,
            Err(_) => return REJECTED,
        };
        h = fold_str(h, u.as_str());
        let mut pcount: u64 = 0;
        for (k, v) in u.query_pairs() {
            h = fold_str(h, &k);
            h = fold_str(h, &v);
            pcount += 1;
        }
        h = mix(h, pcount);
        u.set_fragment(None);
        u.set_path("/bench/updated");
        h = fold_str(h, u.as_str());
        rel_count += 1;
    }
    h = mix(h, rel_count);

    if abs_count == 0 || rel_count == 0 {
        return REJECTED;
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
