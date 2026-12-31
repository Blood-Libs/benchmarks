use std::fmt::Write;

use geoconvert::{LatLon, Mgrs, UtmUps};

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
fn round_i64_bits(v: f64) -> u64 {
    (v.round() as i64) as u64
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"MGRS" {
        return REJECTED;
    }

    let n_pts = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if n_pts == 0 {
        return REJECTED;
    }
    let Some(body_bytes) = n_pts.checked_mul(16) else {
        return REJECTED;
    };
    if 8usize.checked_add(body_bytes) != Some(n) {
        return REJECTED;
    }

    let mut h = mix(FNV_OFFSET, n_pts as u64);
    let mut mgrs_buf = String::with_capacity(24);
    let mut pos = 8usize;

    for _ in 0..n_pts {
        let lat = f64::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
            data[pos + 4],
            data[pos + 5],
            data[pos + 6],
            data[pos + 7],
        ]);
        let lon = f64::from_le_bytes([
            data[pos + 8],
            data[pos + 9],
            data[pos + 10],
            data[pos + 11],
            data[pos + 12],
            data[pos + 13],
            data[pos + 14],
            data[pos + 15],
        ]);
        pos += 16;

        let ll = match LatLon::create(lat, lon) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        // 1. Forward WGS84 -> UTM
        let utm = UtmUps::from_latlon(&ll);
        if utm.zone() <= 0 {
            return REJECTED;
        }
        let north_bit = if utm.is_north() { 1u64 } else { 0u64 };
        h = mix(h, utm.zone() as u64);
        h = mix(h, north_bit);
        h = mix(h, round_i64_bits(utm.easting()));
        h = mix(h, round_i64_bits(utm.northing()));

        // 2. Forward UTM -> MGRS (1 m precision = 5 digits/axis) + compact ASCII formatting
        let mgrs = Mgrs::from_utmups(&utm, 5);
        mgrs_buf.clear();
        if write!(&mut mgrs_buf, "{mgrs}").is_err() {
            return REJECTED;
        }
        let mbytes = mgrs_buf.as_bytes();
        h = fold_bytes(mix(h, mbytes.len() as u64), mbytes);

        // 3. Parse MGRS ASCII back -> cell-center LatLon
        let parsed = match Mgrs::parse_str(&mgrs_buf) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };
        let rt = parsed.to_latlon();
        h = mix(h, round_i64_bits(rt.latitude() * 100_000.0));
        h = mix(h, round_i64_bits(rt.longitude() * 100_000.0));

        // 4. Inverse UTM -> LatLon
        let inv = utm.to_latlon();
        h = mix(h, round_i64_bits(inv.latitude() * 100_000.0));
        h = mix(h, round_i64_bits(inv.longitude() * 100_000.0));
    }

    mix(h, n_pts as u64)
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
