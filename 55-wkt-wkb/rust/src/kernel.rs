use std::str::FromStr;

use wkt::types::{Coord, Dimension};
use wkt::Wkt;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn quant_f64(v: f64) -> u64 {
    let scaled = v * 1000.0;
    let q: i64 = if scaled >= 0.0 {
        (scaled + 0.5) as i64
    } else {
        (scaled - 0.5) as i64
    };
    q as u64
}

#[inline]
fn dim_tag(d: Dimension) -> u64 {
    match d {
        Dimension::XY => 1,
        Dimension::XYZ => 2,
        Dimension::XYM => 3,
        Dimension::XYZM => 4,
    }
}

#[inline]
fn fold_coord(h0: u64, c: &Coord<f64>) -> u64 {
    let mut h = mix(mix(h0, quant_f64(c.x)), quant_f64(c.y));
    if let Some(z) = c.z {
        h = mix(h, quant_f64(z));
    }
    if let Some(m) = c.m {
        h = mix(h, quant_f64(m));
    }
    h
}

fn coord_count(g: &Wkt<f64>) -> u64 {
    match g {
        Wkt::Point(p) => if p.coord().is_some() { 1 } else { 0 },
        Wkt::LineString(ls) => ls.coords().len() as u64,
        Wkt::Polygon(poly) => poly.rings().iter().map(|r| r.coords().len() as u64).sum(),
        Wkt::MultiPoint(mp) => mp.points().iter().filter(|p| p.coord().is_some()).count() as u64,
        Wkt::MultiLineString(mls) => mls
            .line_strings()
            .iter()
            .map(|l| l.coords().len() as u64)
            .sum(),
        Wkt::MultiPolygon(mpoly) => mpoly
            .polygons()
            .iter()
            .flat_map(|p| p.rings().iter())
            .map(|r| r.coords().len() as u64)
            .sum(),
        Wkt::GeometryCollection(gc) => gc.geometries().iter().map(coord_count).sum(),
    }
}

fn fold_geom(h0: u64, g: &Wkt<f64>) -> u64 {
    let dt = dim_tag(g.dimension());
    let cc = coord_count(g);
    match g {
        Wkt::Point(p) => {
            let h = mix(mix(mix(h0, 1), dt), cc);
            match p.coord() {
                Some(c) => fold_coord(h, c),
                None => h,
            }
        }
        Wkt::LineString(ls) => {
            let mut h = mix(mix(mix(h0, 2), dt), cc);
            for c in ls.coords() {
                h = fold_coord(h, c);
            }
            h
        }
        Wkt::Polygon(poly) => {
            let mut h = mix(mix(mix(h0, 3), dt), cc);
            let rings = poly.rings();
            h = mix(h, rings.len() as u64);
            for ring in rings {
                let coords = ring.coords();
                h = mix(h, coords.len() as u64);
                for c in coords {
                    h = fold_coord(h, c);
                }
            }
            h
        }
        Wkt::MultiPoint(mp) => {
            let mut h = mix(mix(mix(h0, 4), dt), cc);
            let pts = mp.points();
            h = mix(h, pts.len() as u64);
            for pt in pts {
                match pt.coord() {
                    Some(c) => h = fold_coord(mix(h, 1), c),
                    None => h = mix(h, 0),
                }
            }
            h
        }
        Wkt::MultiLineString(mls) => {
            let mut h = mix(mix(mix(h0, 5), dt), cc);
            let lines = mls.line_strings();
            h = mix(h, lines.len() as u64);
            for line in lines {
                let coords = line.coords();
                h = mix(h, coords.len() as u64);
                for c in coords {
                    h = fold_coord(h, c);
                }
            }
            h
        }
        Wkt::MultiPolygon(mpoly) => {
            let mut h = mix(mix(mix(h0, 6), dt), cc);
            let polys = mpoly.polygons();
            h = mix(h, polys.len() as u64);
            for poly in polys {
                let rings = poly.rings();
                h = mix(h, rings.len() as u64);
                for ring in rings {
                    let coords = ring.coords();
                    h = mix(h, coords.len() as u64);
                    for c in coords {
                        h = fold_coord(h, c);
                    }
                }
            }
            h
        }
        Wkt::GeometryCollection(gc) => {
            let mut h = mix(mix(mix(h0, 7), dt), cc);
            let geoms = gc.geometries();
            h = mix(h, geoms.len() as u64);
            for sub in geoms {
                h = fold_geom(h, sub);
            }
            h
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut count: u64 = 0;

    for raw in data.split(|&b| b == b'\n') {
        let trimmed = match raw.last() {
            Some(b'\r') => &raw[..raw.len() - 1],
            _ => raw,
        };
        if trimmed.is_empty() {
            continue;
        }
        let line = match std::str::from_utf8(trimmed) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let geom = match Wkt::<f64>::from_str(line) {
            Ok(g) => g,
            Err(_) => return REJECTED,
        };
        h = fold_geom(h, &geom);
        count += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    mix(h, count)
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
