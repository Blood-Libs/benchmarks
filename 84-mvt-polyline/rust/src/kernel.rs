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

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"POLY" {
        return REJECTED;
    }

    let n_routes = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if n_routes == 0 {
        return REJECTED;
    }

    let mut h = mix(FNV_OFFSET, n_routes as u64);
    let mut total_pts: u64 = 0;
    let mut pos: usize = 8;

    for _ in 0..n_routes {
        if pos + 5 > n {
            return REJECTED;
        }
        let prec = data[pos];
        if prec != 5 && prec != 6 {
            return REJECTED;
        }
        let slen = u32::from_le_bytes([
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
            data[pos + 4],
        ]) as usize;
        pos += 5;
        if slen == 0 || pos + slen > n {
            return REJECTED;
        }
        let poly = match core::str::from_utf8(&data[pos..pos + slen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += slen;

        let line = match polyline::decode_polyline(poly, prec as u32) {
            Ok(l) => l,
            Err(_) => return REJECTED,
        };
        let n_pts = line.0.len() as u64;
        let reencoded = match polyline::encode_coordinates(line, prec as u32) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        h = mix(h, prec as u64);
        h = mix(h, n_pts);
        h = fold_str(h, &reencoded);
        total_pts += n_pts;
    }

    if pos != n {
        return REJECTED;
    }

    mix(h, total_pts)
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
