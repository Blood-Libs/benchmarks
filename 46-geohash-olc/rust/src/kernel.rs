use geo::Point;
use geohash::Coord;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const MAGIC: u32 = 0x4748_4F31;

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
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline]
fn read_u32_le(data: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
}

#[inline]
fn read_f64_le(data: &[u8], off: usize) -> f64 {
    f64::from_le_bytes([
        data[off],
        data[off + 1],
        data[off + 2],
        data[off + 3],
        data[off + 4],
        data[off + 5],
        data[off + 6],
        data[off + 7],
    ])
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 12 {
        return REJECTED;
    }
    if read_u32_le(data, 0) != MAGIC {
        return REJECTED;
    }

    let n_geohash = read_u32_le(data, 4) as u64;
    let n_olc = read_u32_le(data, 8) as u64;
    let expected = 12u64 + n_geohash * 17u64 + n_olc * 33u64;
    if (n as u64) != expected || n_geohash + n_olc == 0 {
        return REJECTED;
    }

    let mut pos: usize = 12;
    let mut h = FNV_OFFSET;

    // Section A: Geohash encode -> decode (bbox/error check) -> 8 neighbors
    for _ in 0..(n_geohash as usize) {
        let lon = read_f64_le(data, pos);
        let lat = read_f64_le(data, pos + 8);
        let prec = data[pos + 16] as usize;
        pos += 17;

        let gh = match geohash::encode(Coord { x: lon, y: lat }, prec) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let (center, lon_err, lat_err) = match geohash::decode(&gh) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        if lat_err <= 0.0 || lon_err <= 0.0 {
            return REJECTED;
        }
        if (center.x - lon).abs() > lon_err * 1.0001 || (center.y - lat).abs() > lat_err * 1.0001 {
            return REJECTED;
        }

        let nbs = match geohash::neighbors(&gh) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        h = fold_str(h, &gh);
        h = fold_str(h, &nbs.n);
        h = fold_str(h, &nbs.ne);
        h = fold_str(h, &nbs.e);
        h = fold_str(h, &nbs.se);
        h = fold_str(h, &nbs.s);
        h = fold_str(h, &nbs.sw);
        h = fold_str(h, &nbs.w);
        h = fold_str(h, &nbs.nw);
    }

    // Section B: Open Location Code encode -> decode -> shorten -> recover_nearest
    for _ in 0..(n_olc as usize) {
        let lon = read_f64_le(data, pos);
        let lat = read_f64_le(data, pos + 8);
        let ref_lon = read_f64_le(data, pos + 16);
        let ref_lat = read_f64_le(data, pos + 24);
        let code_len = data[pos + 32] as usize;
        pos += 33;

        let full = open_location_code::encode(Point::new(lon, lat), code_len);
        let area = match open_location_code::decode(&full) {
            Ok(a) => a,
            Err(_) => return REJECTED,
        };
        if area.code_length != code_len {
            return REJECTED;
        }
        if lat < area.south - 1.0e-9
            || lat > area.north + 1.0e-9
            || lon < area.west - 1.0e-9
            || lon > area.east + 1.0e-9
        {
            return REJECTED;
        }

        let ref_pt = Point::new(ref_lon, ref_lat);
        let short_code = match open_location_code::shorten(&full, ref_pt) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let recovered = match open_location_code::recover_nearest(&short_code, ref_pt) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        if recovered != full {
            return REJECTED;
        }

        h = fold_str(h, &full);
        h = fold_str(h, &short_code);
        h = fold_str(h, &recovered);
    }

    if pos != n {
        return REJECTED;
    }
    mix(mix(h, n_geohash), n_olc)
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
