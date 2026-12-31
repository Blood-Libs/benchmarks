use std::io::Cursor;

use shapefile::{Patch, PolygonRing, Shape, ShapeReader, ShapeType};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn mix_f64(h: u64, v: f64) -> u64 {
    mix(h, v.to_bits())
}

#[inline]
fn shape_type_code(st: ShapeType) -> u64 {
    match st {
        ShapeType::NullShape => 0,
        ShapeType::Point => 1,
        ShapeType::Polyline => 3,
        ShapeType::Polygon => 5,
        ShapeType::Multipoint => 8,
        ShapeType::PointZ => 11,
        ShapeType::PolylineZ => 13,
        ShapeType::PolygonZ => 15,
        ShapeType::MultipointZ => 18,
        ShapeType::PointM => 21,
        ShapeType::PolylineM => 23,
        ShapeType::PolygonM => 25,
        ShapeType::MultipointM => 28,
        ShapeType::Multipatch => 31,
    }
}

#[inline]
fn fold_header(h0: u64, hdr: &shapefile::header::Header) -> u64 {
    let mut h = mix(h0, shape_type_code(hdr.shape_type));
    h = mix(h, hdr.file_length as u64);
    h = mix_f64(h, hdr.bbox.min.x);
    h = mix_f64(h, hdr.bbox.min.y);
    h = mix_f64(h, hdr.bbox.max.x);
    h = mix_f64(h, hdr.bbox.max.y);
    h = mix_f64(h, hdr.bbox.min.z);
    h = mix_f64(h, hdr.bbox.max.z);
    h = mix_f64(h, hdr.bbox.min.m);
    mix_f64(h, hdr.bbox.max.m)
}

fn fold_shape(h0: u64, shape: &Shape) -> u64 {
    match shape {
        Shape::NullShape => mix(h0, 0),
        Shape::Point(p) => mix_f64(mix_f64(mix(h0, 1), p.x), p.y),
        Shape::PointM(p) => mix_f64(mix_f64(mix_f64(mix(h0, 21), p.x), p.y), p.m),
        Shape::PointZ(p) => mix_f64(mix_f64(mix_f64(mix_f64(mix(h0, 11), p.x), p.y), p.z), p.m),
        Shape::Polyline(pl) => {
            let b = pl.bbox();
            let mut h = mix(h0, 3);
            h = mix_f64(h, b.min.x);
            h = mix_f64(h, b.min.y);
            h = mix_f64(h, b.max.x);
            h = mix_f64(h, b.max.y);
            let parts = pl.parts();
            h = mix(mix(h, parts.len() as u64), pl.total_point_count() as u64);
            for part in parts {
                h = mix(h, part.len() as u64);
                for pt in part {
                    h = mix_f64(mix_f64(h, pt.x), pt.y);
                }
            }
            h
        }
        Shape::Polygon(pg) => {
            let b = pg.bbox();
            let mut h = mix(h0, 5);
            h = mix_f64(h, b.min.x);
            h = mix_f64(h, b.min.y);
            h = mix_f64(h, b.max.x);
            h = mix_f64(h, b.max.y);
            let rings = pg.rings();
            h = mix(mix(h, rings.len() as u64), pg.total_point_count() as u64);
            for ring in rings {
                let (tag, pts) = match ring {
                    PolygonRing::Outer(pts) => (1u64, pts.as_slice()),
                    PolygonRing::Inner(pts) => (2u64, pts.as_slice()),
                };
                h = mix(mix(h, tag), pts.len() as u64);
                for pt in pts {
                    h = mix_f64(mix_f64(h, pt.x), pt.y);
                }
            }
            h
        }
        Shape::Multipoint(mp) => {
            let b = mp.bbox();
            let mut h = mix(h0, 8);
            h = mix_f64(h, b.min.x);
            h = mix_f64(h, b.min.y);
            h = mix_f64(h, b.max.x);
            h = mix_f64(h, b.max.y);
            let pts = mp.points();
            h = mix(h, pts.len() as u64);
            for pt in pts {
                h = mix_f64(mix_f64(h, pt.x), pt.y);
            }
            h
        }
        Shape::MultipointM(mp) => {
            let b = mp.bbox();
            let mut h = mix(h0, 28);
            h = mix_f64(h, b.min.x);
            h = mix_f64(h, b.min.y);
            h = mix_f64(h, b.max.x);
            h = mix_f64(h, b.max.y);
            h = mix_f64(h, b.min.m);
            h = mix_f64(h, b.max.m);
            let pts = mp.points();
            h = mix(h, pts.len() as u64);
            for pt in pts {
                h = mix_f64(mix_f64(mix_f64(h, pt.x), pt.y), pt.m);
            }
            h
        }
        Shape::MultipointZ(mp) => {
            let b = mp.bbox();
            let mut h = mix(h0, 18);
            h = mix_f64(h, b.min.x);
            h = mix_f64(h, b.min.y);
            h = mix_f64(h, b.max.x);
            h = mix_f64(h, b.max.y);
            h = mix_f64(h, b.min.z);
            h = mix_f64(h, b.max.z);
            h = mix_f64(h, b.min.m);
            h = mix_f64(h, b.max.m);
            let pts = mp.points();
            h = mix(h, pts.len() as u64);
            for pt in pts {
                h = mix_f64(mix_f64(mix_f64(mix_f64(h, pt.x), pt.y), pt.z), pt.m);
            }
            h
        }
        Shape::PolylineM(pl) => {
            let b = pl.bbox();
            let mut h = mix(h0, 23);
            h = mix_f64(h, b.min.x);
            h = mix_f64(h, b.min.y);
            h = mix_f64(h, b.max.x);
            h = mix_f64(h, b.max.y);
            h = mix_f64(h, b.min.m);
            h = mix_f64(h, b.max.m);
            let parts = pl.parts();
            h = mix(mix(h, parts.len() as u64), pl.total_point_count() as u64);
            for part in parts {
                h = mix(h, part.len() as u64);
                for pt in part {
                    h = mix_f64(mix_f64(mix_f64(h, pt.x), pt.y), pt.m);
                }
            }
            h
        }
        Shape::PolylineZ(pl) => {
            let b = pl.bbox();
            let mut h = mix(h0, 13);
            h = mix_f64(h, b.min.x);
            h = mix_f64(h, b.min.y);
            h = mix_f64(h, b.max.x);
            h = mix_f64(h, b.max.y);
            h = mix_f64(h, b.min.z);
            h = mix_f64(h, b.max.z);
            h = mix_f64(h, b.min.m);
            h = mix_f64(h, b.max.m);
            let parts = pl.parts();
            h = mix(mix(h, parts.len() as u64), pl.total_point_count() as u64);
            for part in parts {
                h = mix(h, part.len() as u64);
                for pt in part {
                    h = mix_f64(mix_f64(mix_f64(mix_f64(h, pt.x), pt.y), pt.z), pt.m);
                }
            }
            h
        }
        Shape::PolygonM(pg) => {
            let b = pg.bbox();
            let mut h = mix(h0, 25);
            h = mix_f64(h, b.min.x);
            h = mix_f64(h, b.min.y);
            h = mix_f64(h, b.max.x);
            h = mix_f64(h, b.max.y);
            h = mix_f64(h, b.min.m);
            h = mix_f64(h, b.max.m);
            let rings = pg.rings();
            h = mix(mix(h, rings.len() as u64), pg.total_point_count() as u64);
            for ring in rings {
                let (tag, pts) = match ring {
                    PolygonRing::Outer(pts) => (1u64, pts.as_slice()),
                    PolygonRing::Inner(pts) => (2u64, pts.as_slice()),
                };
                h = mix(mix(h, tag), pts.len() as u64);
                for pt in pts {
                    h = mix_f64(mix_f64(mix_f64(h, pt.x), pt.y), pt.m);
                }
            }
            h
        }
        Shape::PolygonZ(pg) => {
            let b = pg.bbox();
            let mut h = mix(h0, 15);
            h = mix_f64(h, b.min.x);
            h = mix_f64(h, b.min.y);
            h = mix_f64(h, b.max.x);
            h = mix_f64(h, b.max.y);
            h = mix_f64(h, b.min.z);
            h = mix_f64(h, b.max.z);
            h = mix_f64(h, b.min.m);
            h = mix_f64(h, b.max.m);
            let rings = pg.rings();
            h = mix(mix(h, rings.len() as u64), pg.total_point_count() as u64);
            for ring in rings {
                let (tag, pts) = match ring {
                    PolygonRing::Outer(pts) => (1u64, pts.as_slice()),
                    PolygonRing::Inner(pts) => (2u64, pts.as_slice()),
                };
                h = mix(mix(h, tag), pts.len() as u64);
                for pt in pts {
                    h = mix_f64(mix_f64(mix_f64(mix_f64(h, pt.x), pt.y), pt.z), pt.m);
                }
            }
            h
        }
        Shape::Multipatch(mp) => {
            let b = mp.bbox();
            let mut h = mix(h0, 31);
            h = mix_f64(h, b.min.x);
            h = mix_f64(h, b.min.y);
            h = mix_f64(h, b.max.x);
            h = mix_f64(h, b.max.y);
            h = mix_f64(h, b.min.z);
            h = mix_f64(h, b.max.z);
            h = mix_f64(h, b.min.m);
            h = mix_f64(h, b.max.m);
            let patches = mp.patches();
            h = mix(mix(h, patches.len() as u64), mp.total_point_count() as u64);
            for patch in patches {
                let (code, pts) = match patch {
                    Patch::TriangleStrip(pts) => (0u64, pts.as_slice()),
                    Patch::TriangleFan(pts) => (1u64, pts.as_slice()),
                    Patch::OuterRing(pts) => (2u64, pts.as_slice()),
                    Patch::InnerRing(pts) => (3u64, pts.as_slice()),
                    Patch::FirstRing(pts) => (4u64, pts.as_slice()),
                    Patch::Ring(pts) => (5u64, pts.as_slice()),
                };
                h = mix(mix(h, code), pts.len() as u64);
                for pt in pts {
                    h = mix_f64(mix_f64(mix_f64(mix_f64(h, pt.x), pt.y), pt.z), pt.m);
                }
            }
            h
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let mut h = FNV_OFFSET;
    let mut pos: usize = 0;
    let mut file_count: u64 = 0;
    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let seg_len = u32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if seg_len == 0 || pos + seg_len > n {
            return REJECTED;
        }
        let slice = &data[pos..pos + seg_len];
        pos += seg_len;

        let mut reader = match ShapeReader::new(Cursor::new(slice)) {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };
        h = fold_header(h, reader.header());
        let mut shape_count: u64 = 0;
        for item in reader.iter_shapes() {
            let shape = match item {
                Ok(s) => s,
                Err(_) => return REJECTED,
            };
            h = fold_shape(h, &shape);
            shape_count += 1;
        }
        h = mix(h, shape_count);
        file_count += 1;
    }
    if file_count == 0 {
        return REJECTED;
    }
    mix(h, file_count)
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
