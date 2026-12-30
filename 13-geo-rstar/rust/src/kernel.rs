use geo::{Area, Contains, ConvexHull, Coord, Distance, Haversine, LineString, Point, Polygon, Simplify};
use rstar::primitives::GeomWithData;
use rstar::{AABB, RTree};

const P: u64 = 0x100000001b3;
const FNV0: u64 = 0xcbf29ce484222325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const MAGIC: u32 = 0x4745_4F31;
const KNN_K: usize = 8;
const CONTAINS_PTS: usize = 500;
const HAVERSINE_PAIRS: usize = 600;
const SIMPLIFY_EPS: f64 = 0.08;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(P)
}

#[inline(always)]
fn read_u32_le(data: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
}

#[inline(always)]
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

#[inline(always)]
fn quant_centi_u64(val: f64) -> u64 {
    (val * 100.0).round() as i64 as u64
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 32 {
        return REJECTED;
    }
    if read_u32_le(data, 0) != MAGIC {
        return REJECTED;
    }
    let n_pts = read_u32_le(data, 4) as usize;
    let n_rects = read_u32_le(data, 8) as usize;
    let n_knn = read_u32_le(data, 12) as usize;
    let n_polys = read_u32_le(data, 16) as usize;
    let poly_verts = read_u32_le(data, 20) as usize;
    let n_lines = read_u32_le(data, 24) as usize;
    let line_verts = read_u32_le(data, 28) as usize;

    let expected = 32usize
        .saturating_add(n_pts.saturating_mul(16))
        .saturating_add(n_rects.saturating_mul(32))
        .saturating_add(n_knn.saturating_mul(16))
        .saturating_add(n_polys.saturating_mul(poly_verts).saturating_mul(16))
        .saturating_add(n_lines.saturating_mul(line_verts).saturating_mul(16));
    if data.len() != expected || n_pts == 0 {
        return REJECTED;
    }

    let mut off = 32usize;

    // Decode points and bulk-load RTree
    let mut pts: Vec<Point<f64>> = Vec::with_capacity(n_pts);
    let mut items: Vec<GeomWithData<[f64; 2], u32>> = Vec::with_capacity(n_pts);
    for i in 0..n_pts {
        let x = read_f64_le(data, off);
        let y = read_f64_le(data, off + 8);
        off += 16;
        pts.push(Point::new(x, y));
        items.push(GeomWithData::new([x, y], i as u32));
    }

    let tree: RTree<GeomWithData<[f64; 2], u32>> = RTree::bulk_load(items);

    let mut h = FNV0;
    h = mix(h, tree.size() as u64);

    // (a1) Envelope queries (count + commutative sum of IDs)
    for _ in 0..n_rects {
        let min_x = read_f64_le(data, off);
        let min_y = read_f64_le(data, off + 8);
        let max_x = read_f64_le(data, off + 16);
        let max_y = read_f64_le(data, off + 24);
        off += 32;
        let env = AABB::from_corners([min_x, min_y], [max_x, max_y]);
        let mut count: u64 = 0;
        let mut id_sum: u64 = 0;
        for item in tree.locate_in_envelope(env) {
            count += 1;
            id_sum = id_sum.wrapping_add(item.data as u64);
        }
        h = mix(h, count);
        h = mix(h, id_sum);
    }

    // (a2) kNN queries (k = 8, commutative sum of neighbor IDs)
    for _ in 0..n_knn {
        let qx = read_f64_le(data, off);
        let qy = read_f64_le(data, off + 8);
        off += 16;
        let mut count: u64 = 0;
        let mut id_sum: u64 = 0;
        for item in tree.nearest_neighbor_iter([qx, qy]).take(KNN_K) {
            count += 1;
            id_sum = id_sum.wrapping_add(item.data as u64);
        }
        h = mix(h, count);
        h = mix(h, id_sum);
    }

    // (b1) Polygons: contains(500 pts), convex_hull vertex count, signed_area
    let n_check = n_pts.min(CONTAINS_PTS);
    for _ in 0..n_polys {
        let mut coords: Vec<Coord<f64>> = Vec::with_capacity(poly_verts);
        for _ in 0..poly_verts {
            let x = read_f64_le(data, off);
            let y = read_f64_le(data, off + 8);
            off += 16;
            coords.push(Coord { x, y });
        }
        let poly = Polygon::new(LineString::new(coords), Vec::new());

        let mut word: u64 = 0;
        let mut bit: u32 = 0;
        for pt in &pts[..n_check] {
            if poly.contains(pt) {
                word |= 1u64 << bit;
            }
            bit += 1;
            if bit == 64 {
                h = mix(h, word);
                word = 0;
                bit = 0;
            }
        }
        if bit > 0 {
            h = mix(h, word);
        }

        let hull = poly.convex_hull();
        h = mix(h, hull.exterior().0.len() as u64);

        let area = poly.signed_area();
        h = mix(h, quant_centi_u64(area));
    }

    // (b2) LineStrings: Douglas-Peucker simplify vertex count
    for _ in 0..n_lines {
        let mut coords: Vec<Coord<f64>> = Vec::with_capacity(line_verts);
        for _ in 0..line_verts {
            let x = read_f64_le(data, off);
            let y = read_f64_le(data, off + 8);
            off += 16;
            coords.push(Coord { x, y });
        }
        let ls = LineString::new(coords);
        let simp = ls.simplify(SIMPLIFY_EPS);
        h = mix(h, simp.0.len() as u64);
    }

    // (b3) Haversine distances across point pairs
    let n_hav = if n_pts >= 2 * HAVERSINE_PAIRS {
        HAVERSINE_PAIRS
    } else {
        n_pts / 2
    };
    for i in 0..n_hav {
        let d = Haversine.distance(pts[i], pts[i + n_hav]);
        h = mix(h, quant_centi_u64(d));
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
        h = h.wrapping_mul(P) ^ (payload ^ seed64 ^ i);
    }
    h
}
