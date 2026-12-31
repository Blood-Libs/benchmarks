use netrc_rs::Netrc;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => {
            let bs = s.as_bytes();
            let h1 = mix(h, 1);
            let h2 = mix(h1, bs.len() as u64);
            fold_bytes(h2, bs)
        }
        None => mix(h, 0),
    }
}

#[inline]
fn fold_netrc(netrc: &Netrc, h0: u64) -> u64 {
    let mut h_m: u64 = FNV_OFFSET;
    for m in &netrc.machines {
        h_m = fold_opt_str(h_m, m.name.as_deref());
        h_m = fold_opt_str(h_m, m.login.as_deref());
        h_m = fold_opt_str(h_m, m.password.as_deref());
        h_m = fold_opt_str(h_m, m.account.as_deref());
    }

    let mut h_mac: u64 = FNV_OFFSET;
    for (name, cmds) in &netrc.macdefs {
        let nb = name.as_bytes();
        h_mac = mix(h_mac, nb.len() as u64);
        h_mac = fold_bytes(h_mac, nb);
        for cmd in cmds {
            let cb = cmd.as_bytes();
            h_mac = mix(h_mac, cb.len() as u64);
            h_mac = fold_bytes(h_mac, cb);
        }
        h_mac = mix(h_mac, cmds.len() as u64);
    }

    let mut h = mix(h0, netrc.machines.len() as u64);
    h = mix(h, h_m);
    h = mix(h, netrc.macdefs.len() as u64);
    mix(h, h_mac)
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
        let flen =
            u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if pos + flen > n {
            return REJECTED;
        }
        let s = match core::str::from_utf8(&data[pos..pos + flen]) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let netrc = match Netrc::parse(s, false) {
            Ok(parsed) => parsed,
            Err(_) => return REJECTED,
        };
        h = fold_netrc(&netrc, h);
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
