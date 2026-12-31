use spade::{
    ConstrainedDelaunayTriangulation, DelaunayTriangulation, FloatTriangulation, Point2,
    PositionInTriangulation, Triangulation,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

#[inline]
fn read_f64_le(data: &[u8], pos: usize) -> f64 {
    f64::from_le_bytes([
        data[pos],
        data[pos + 1],
        data[pos + 2],
        data[pos + 3],
        data[pos + 4],
        data[pos + 5],
        data[pos + 6],
        data[pos + 7],
    ])
}

#[inline]
fn read_point(data: &[u8], pos: usize) -> Point2<f64> {
    Point2::new(read_f64_le(data, pos), read_f64_le(data, pos + 8))
}

#[inline]
fn point_hash(p: Point2<f64>) -> u64 {
    mix(mix(FNV_OFFSET, p.x.to_bits()), p.y.to_bits())
}

#[inline]
fn edge_hash(p0: Point2<f64>, p1: Point2<f64>) -> u64 {
    let a = point_hash(p0);
    let b = point_hash(p1);
    if a <= b {
        mix(mix(FNV_OFFSET, a), b)
    } else {
        mix(mix(FNV_OFFSET, b), a)
    }
}

#[inline]
fn height_fn(p: Point2<f64>) -> f64 {
    2.5 * p.x - 1.75 * p.y + (p.x * p.x - p.y * p.y) / 2048.0 + 500.0
}

#[inline]
fn quant100(v: f64) -> u64 {
    ((v * 100.0).round() as i64) as u64
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 24 || &data[0..4] != b"SPDE" {
        return REJECTED;
    }

    let n_bulk = read_u32_le(data, 4);
    let n_inc = read_u32_le(data, 8);
    let n_queries = read_u32_le(data, 12);
    let n_cdt_pts = read_u32_le(data, 16);
    let n_cdt_cons = read_u32_le(data, 20);

    if n_bulk == 0 {
        return REJECTED;
    }
    let Some(pts_bytes) = n_bulk
        .checked_add(n_inc)
        .and_then(|v| v.checked_add(n_queries))
        .and_then(|v| v.checked_add(n_cdt_pts))
        .and_then(|v| v.checked_mul(16))
    else {
        return REJECTED;
    };
    let Some(cons_bytes) = n_cdt_cons.checked_mul(8) else {
        return REJECTED;
    };
    let Some(expected) = 24usize
        .checked_add(pts_bytes)
        .and_then(|v| v.checked_add(cons_bytes))
    else {
        return REJECTED;
    };
    if expected != n {
        return REJECTED;
    }

    let mut h = mix(FNV_OFFSET, n_bulk as u64);
    h = mix(h, n_inc as u64);
    h = mix(h, n_queries as u64);
    h = mix(h, n_cdt_pts as u64);
    h = mix(h, n_cdt_cons as u64);

    let mut pos = 24usize;

    // Phase 1: DelaunayTriangulation bulk_load + incremental insert
    let mut bulk_pts: Vec<Point2<f64>> = Vec::with_capacity(n_bulk);
    for _ in 0..n_bulk {
        bulk_pts.push(read_point(data, pos));
        pos += 16;
    }
    let Ok(mut dt) = DelaunayTriangulation::<Point2<f64>>::bulk_load(bulk_pts) else {
        return REJECTED;
    };
    for _ in 0..n_inc {
        let p = read_point(data, pos);
        pos += 16;
        if dt.insert(p).is_err() {
            return REJECTED;
        }
    }

    h = mix(h, dt.num_vertices() as u64);
    h = mix(h, dt.num_inner_faces() as u64);
    h = mix(h, dt.num_undirected_edges() as u64);
    h = mix(h, dt.convex_hull_size() as u64);

    // Order-independent convex hull vertex fold
    let mut hull_xor: u64 = 0;
    let mut hull_sum: u64 = 0;
    for e in dt.convex_hull() {
        let ph = point_hash(e.from().position());
        hull_xor ^= ph;
        hull_sum = hull_sum.wrapping_add(ph);
    }
    h = mix(h, hull_xor);
    h = mix(h, hull_sum);

    // Order-independent DT undirected edge fold
    let mut edge_xor: u64 = 0;
    let mut edge_sum: u64 = 0;
    for u in dt.undirected_edges() {
        let [p0, p1] = u.positions();
        let eh = edge_hash(p0, p1);
        edge_xor ^= eh;
        edge_sum = edge_sum.wrapping_add(eh);
    }
    h = mix(h, edge_xor);
    h = mix(h, edge_sum);

    // Phase 2: nearest_neighbor + locate + barycentric interpolation queries
    let bary = dt.barycentric();
    for _ in 0..n_queries {
        let q = read_point(data, pos);
        pos += 16;

        let Some(nn_v) = dt.nearest_neighbor(q) else {
            return REJECTED;
        };
        h = mix(h, point_hash(nn_v.position()));

        match dt.locate(q) {
            PositionInTriangulation::OnVertex(v) => {
                h = mix(h, 1);
                h = mix(h, point_hash(dt.vertex(v).position()));
            }
            PositionInTriangulation::OnEdge(e) => {
                h = mix(h, 2);
                let [p0, p1] = dt.directed_edge(e).positions();
                h = mix(h, edge_hash(p0, p1));
            }
            PositionInTriangulation::OnFace(f) => {
                h = mix(h, 3);
                let [p0, p1, p2] = dt.face(f).positions();
                let h0 = point_hash(p0);
                let h1 = point_hash(p1);
                let h2 = point_hash(p2);
                h = mix(h, h0 ^ h1 ^ h2);
                h = mix(h, h0.wrapping_add(h1).wrapping_add(h2));
            }
            PositionInTriangulation::OutsideOfConvexHull(_) => {
                h = mix(h, 4);
            }
            PositionInTriangulation::NoTriangulation => {
                h = mix(h, 0);
            }
        }

        match bary.interpolate(|vh| height_fn(vh.position()), q) {
            Some(v) => {
                h = mix(h, 1);
                h = mix(h, quant100(v));
            }
            None => {
                h = mix(h, 0);
            }
        }
    }

    // Phase 3: ConstrainedDelaunayTriangulation
    let mut cdt = ConstrainedDelaunayTriangulation::<Point2<f64>>::with_capacity(
        n_cdt_pts,
        n_cdt_pts * 3,
        n_cdt_pts * 2,
    );
    let mut cdt_handles = Vec::with_capacity(n_cdt_pts);
    for _ in 0..n_cdt_pts {
        let p = read_point(data, pos);
        pos += 16;
        let Ok(vh) = cdt.insert(p) else {
            return REJECTED;
        };
        cdt_handles.push(vh);
    }
    for _ in 0..n_cdt_cons {
        let a = read_u32_le(data, pos);
        let b = read_u32_le(data, pos + 4);
        pos += 8;
        if a >= n_cdt_pts || b >= n_cdt_pts {
            return REJECTED;
        }
        cdt.add_constraint(cdt_handles[a], cdt_handles[b]);
    }

    h = mix(h, cdt.num_vertices() as u64);
    h = mix(h, cdt.num_constraints() as u64);
    h = mix(h, cdt.num_inner_faces() as u64);
    h = mix(h, cdt.num_undirected_edges() as u64);

    let mut con_xor: u64 = 0;
    let mut con_sum: u64 = 0;
    let mut all_xor: u64 = 0;
    let mut all_sum: u64 = 0;
    for u in cdt.undirected_edges() {
        let [p0, p1] = u.positions();
        let eh = edge_hash(p0, p1);
        all_xor ^= eh;
        all_sum = all_sum.wrapping_add(eh);
        if u.is_constraint_edge() {
            con_xor ^= eh;
            con_sum = con_sum.wrapping_add(eh);
        }
    }
    h = mix(h, con_xor);
    h = mix(h, con_sum);
    h = mix(h, all_xor);
    h = mix(h, all_sum);

    mix(h, (n_bulk + n_inc + n_queries + n_cdt_pts + n_cdt_cons) as u64)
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
