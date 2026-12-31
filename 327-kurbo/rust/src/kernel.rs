use kurbo::{
    Affine, BezPath, CubicBez, Line, ParamCurve, ParamCurveArclen, ParamCurveArea,
    ParamCurveExtrema, ParamCurveNearest, PathEl, PathSeg, Point, QuadBez, Shape, SvgParseError,
    flatten,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn q1000(val: f64) -> u64 {
    ((val * 1000.0).round() as i64) as u64
}

#[inline]
fn q100(val: f64) -> u64 {
    ((val * 100.0).round() as i64) as u64
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> Option<usize> {
    let s = data.get(pos..pos.checked_add(4)?)?;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]) as usize)
}

#[inline]
fn read_f64_le(data: &[u8], pos: usize) -> Option<f64> {
    let s = data.get(pos..pos.checked_add(8)?)?;
    Some(f64::from_le_bytes([
        s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7],
    ]))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 20 || &data[0..4] != b"KRB1" {
        return REJECTED;
    }
    let Some(n_svg_ok) = read_u32_le(data, 4) else {
        return REJECTED;
    };
    let Some(n_svg_bad) = read_u32_le(data, 8) else {
        return REJECTED;
    };
    let Some(n_cubics) = read_u32_le(data, 12) else {
        return REJECTED;
    };
    let Some(n_quads) = read_u32_le(data, 16) else {
        return REJECTED;
    };
    if n_svg_ok == 0 || n_svg_bad == 0 || n_cubics == 0 || n_quads == 0 {
        return REJECTED;
    }

    let mut pos: usize = 20;
    let mut h: u64 = FNV_OFFSET;

    // Phase 1: SVG path parsing, affine transform, bbox, area, perimeter, winding, flatten, reverse
    for _ in 0..n_svg_ok {
        let Some(svg_len) = read_u32_le(data, pos) else {
            return REJECTED;
        };
        pos += 4;
        let Some(svg_slice) = data.get(pos..pos.saturating_add(svg_len)) else {
            return REJECTED;
        };
        pos += svg_len;
        let Ok(svg_str) = core::str::from_utf8(svg_slice) else {
            return REJECTED;
        };

        let Some(a0) = read_f64_le(data, pos) else { return REJECTED };
        let Some(a1) = read_f64_le(data, pos + 8) else { return REJECTED };
        let Some(a2) = read_f64_le(data, pos + 16) else { return REJECTED };
        let Some(a3) = read_f64_le(data, pos + 24) else { return REJECTED };
        let Some(a4) = read_f64_le(data, pos + 32) else { return REJECTED };
        let Some(a5) = read_f64_le(data, pos + 40) else { return REJECTED };
        pos += 48;

        let Some(n_queries) = read_u32_le(data, pos) else {
            return REJECTED;
        };
        pos += 4;
        if pos.saturating_add(n_queries.saturating_mul(16)) > n {
            return REJECTED;
        }

        let Ok(mut path) = BezPath::from_svg(svg_str) else {
            return REJECTED;
        };
        h = mix(mix(h, 1), path.elements().len() as u64);

        let aff = Affine::new([a0, a1, a2, a3, a4, a5]);
        path.apply_affine(aff);

        let bb = path.bounding_box();
        h = mix(h, q1000(bb.x0));
        h = mix(h, q1000(bb.y0));
        h = mix(h, q1000(bb.x1));
        h = mix(h, q1000(bb.y1));

        h = mix(h, q1000(path.area()));
        h = mix(h, q1000(path.perimeter(1e-4)));

        for _ in 0..n_queries {
            let Some(qx) = read_f64_le(data, pos) else { return REJECTED };
            let Some(qy) = read_f64_le(data, pos + 8) else { return REJECTED };
            pos += 16;
            let qp = Point::new(qx, qy);
            let w = path.winding(qp);
            let inside: u64 = if path.contains(qp) { 1 } else { 0 };
            h = mix(mix(h, (w as i64) as u64), inside);
        }

        let mut moveto_cnt: u64 = 0;
        let mut close_cnt: u64 = 0;
        let mut flat_len: f64 = 0.0;
        let mut has_prev = false;
        let mut prev = Point::ZERO;
        let mut sub_start = Point::ZERO;
        let mut has_fb = false;
        let mut fx0: f64 = 0.0;
        let mut fy0: f64 = 0.0;
        let mut fx1: f64 = 0.0;
        let mut fy1: f64 = 0.0;
        flatten(path.iter(), 0.25, |el| match el {
            PathEl::MoveTo(p) => {
                moveto_cnt += 1;
                sub_start = p;
                prev = p;
                has_prev = true;
                if !has_fb {
                    fx0 = p.x;
                    fy0 = p.y;
                    fx1 = p.x;
                    fy1 = p.y;
                    has_fb = true;
                } else {
                    fx0 = fx0.min(p.x);
                    fy0 = fy0.min(p.y);
                    fx1 = fx1.max(p.x);
                    fy1 = fy1.max(p.y);
                }
            }
            PathEl::LineTo(p) => {
                if has_prev {
                    flat_len += p.distance(prev);
                }
                prev = p;
                has_prev = true;
                if !has_fb {
                    fx0 = p.x;
                    fy0 = p.y;
                    fx1 = p.x;
                    fy1 = p.y;
                    has_fb = true;
                } else {
                    fx0 = fx0.min(p.x);
                    fy0 = fy0.min(p.y);
                    fx1 = fx1.max(p.x);
                    fy1 = fy1.max(p.y);
                }
            }
            PathEl::ClosePath => {
                close_cnt += 1;
                if has_prev {
                    flat_len += sub_start.distance(prev);
                    prev = sub_start;
                }
            }
            _ => {}
        });
        h = mix(mix(h, moveto_cnt), close_cnt);
        h = mix(h, q100(flat_len));
        h = mix(h, q100(fx0));
        h = mix(h, q100(fy0));
        h = mix(h, q100(fx1));
        h = mix(h, q100(fy1));

        let rev = path.reverse_subpaths();
        h = mix(mix(h, rev.elements().len() as u64), q1000(rev.area()));
    }

    // Phase 2: Malformed SVG path rejection
    for _ in 0..n_svg_bad {
        let Some(svg_len) = read_u32_le(data, pos) else {
            return REJECTED;
        };
        pos += 4;
        let Some(svg_slice) = data.get(pos..pos.saturating_add(svg_len)) else {
            return REJECTED;
        };
        pos += svg_len;
        let Ok(svg_str) = core::str::from_utf8(svg_slice) else {
            return REJECTED;
        };

        let err = match BezPath::from_svg(svg_str) {
            Ok(_) => return REJECTED,
            Err(e) => e,
        };
        let err_tag: u64 = match err {
            SvgParseError::Wrong => 1,
            SvgParseError::UnexpectedEof => 2,
            SvgParseError::UnknownCommand(ch) => 3 + ((ch as u64) << 4),
            SvgParseError::UninitializedPath => 4,
            _ => return REJECTED,
        };
        h = mix(mix(h, 2), err_tag);
    }

    // Phase 3: Batch CubicBez calculus
    for _ in 0..n_cubics {
        if pos.saturating_add(112) > n {
            return REJECTED;
        }
        let Some(p0x) = read_f64_le(data, pos) else { return REJECTED };
        let Some(p0y) = read_f64_le(data, pos + 8) else { return REJECTED };
        let Some(p1x) = read_f64_le(data, pos + 16) else { return REJECTED };
        let Some(p1y) = read_f64_le(data, pos + 24) else { return REJECTED };
        let Some(p2x) = read_f64_le(data, pos + 32) else { return REJECTED };
        let Some(p2y) = read_f64_le(data, pos + 40) else { return REJECTED };
        let Some(p3x) = read_f64_le(data, pos + 48) else { return REJECTED };
        let Some(p3y) = read_f64_le(data, pos + 56) else { return REJECTED };
        let Some(qx) = read_f64_le(data, pos + 64) else { return REJECTED };
        let Some(qy) = read_f64_le(data, pos + 72) else { return REJECTED };
        let Some(lx0) = read_f64_le(data, pos + 80) else { return REJECTED };
        let Some(ly0) = read_f64_le(data, pos + 88) else { return REJECTED };
        let Some(lx1) = read_f64_le(data, pos + 96) else { return REJECTED };
        let Some(ly1) = read_f64_le(data, pos + 104) else { return REJECTED };
        pos += 112;

        let c = CubicBez::new((p0x, p0y), (p1x, p1y), (p2x, p2y), (p3x, p3y));
        h = mix(mix(h, 3), q1000(c.arclen(1e-6)));
        h = mix(h, q1000(c.signed_area()));

        let bb = ParamCurveExtrema::bounding_box(&c);
        h = mix(h, q1000(bb.x0));
        h = mix(h, q1000(bb.y0));
        h = mix(h, q1000(bb.x1));
        h = mix(h, q1000(bb.y1));

        let ext = c.extrema();
        h = mix(h, ext.len() as u64);
        for &t in &ext {
            h = mix(h, q1000(t));
        }

        let inf = c.inflections();
        h = mix(h, inf.len() as u64);
        for &t in &inf {
            h = mix(h, q1000(t));
        }

        let near = c.nearest(Point::new(qx, qy), 1e-9);
        h = mix(mix(h, q1000(near.t)), q1000(near.distance_sq));

        let probe = Line::new((lx0, ly0), (lx1, ly1));
        let mut hits = PathSeg::Cubic(c).intersect_line(probe);
        hits.sort_by(|a, b| a.segment_t.total_cmp(&b.segment_t));
        h = mix(h, hits.len() as u64);
        for hit in &hits {
            h = mix(mix(h, q1000(hit.line_t)), q1000(hit.segment_t));
        }

        let (left, right) = c.subdivide();
        h = mix(mix(h, q1000(left.arclen(1e-6))), q1000(right.arclen(1e-6)));
        h = mix(mix(h, q1000(left.p3.x)), q1000(left.p3.y));
    }

    // Phase 4: Batch QuadBez calculus
    for _ in 0..n_quads {
        if pos.saturating_add(96) > n {
            return REJECTED;
        }
        let Some(p0x) = read_f64_le(data, pos) else { return REJECTED };
        let Some(p0y) = read_f64_le(data, pos + 8) else { return REJECTED };
        let Some(p1x) = read_f64_le(data, pos + 16) else { return REJECTED };
        let Some(p1y) = read_f64_le(data, pos + 24) else { return REJECTED };
        let Some(p2x) = read_f64_le(data, pos + 32) else { return REJECTED };
        let Some(p2y) = read_f64_le(data, pos + 40) else { return REJECTED };
        let Some(qx) = read_f64_le(data, pos + 48) else { return REJECTED };
        let Some(qy) = read_f64_le(data, pos + 56) else { return REJECTED };
        let Some(lx0) = read_f64_le(data, pos + 64) else { return REJECTED };
        let Some(ly0) = read_f64_le(data, pos + 72) else { return REJECTED };
        let Some(lx1) = read_f64_le(data, pos + 80) else { return REJECTED };
        let Some(ly1) = read_f64_le(data, pos + 88) else { return REJECTED };
        pos += 96;

        let q = QuadBez::new((p0x, p0y), (p1x, p1y), (p2x, p2y));
        h = mix(mix(h, 4), q1000(q.arclen(1e-6)));
        h = mix(h, q1000(q.signed_area()));

        let bb = ParamCurveExtrema::bounding_box(&q);
        h = mix(h, q1000(bb.x0));
        h = mix(h, q1000(bb.y0));
        h = mix(h, q1000(bb.x1));
        h = mix(h, q1000(bb.y1));

        let ext = q.extrema();
        h = mix(h, ext.len() as u64);
        for &t in &ext {
            h = mix(h, q1000(t));
        }

        let near = q.nearest(Point::new(qx, qy), 1e-6);
        h = mix(mix(h, q1000(near.t)), q1000(near.distance_sq));

        let probe = Line::new((lx0, ly0), (lx1, ly1));
        let mut hits = PathSeg::Quad(q).intersect_line(probe);
        hits.sort_by(|a, b| a.segment_t.total_cmp(&b.segment_t));
        h = mix(h, hits.len() as u64);
        for hit in &hits {
            h = mix(mix(h, q1000(hit.line_t)), q1000(hit.segment_t));
        }

        let (left, right) = q.subdivide();
        h = mix(mix(h, q1000(left.arclen(1e-6))), q1000(right.arclen(1e-6)));

        let raised = q.raise();
        let rp = raised.eval(0.37);
        h = mix(mix(h, q1000(rp.x)), q1000(rp.y));
    }

    if pos != n {
        return REJECTED;
    }
    mix(
        mix(
            mix(mix(h, n_svg_ok as u64), n_svg_bad as u64),
            n_cubics as u64,
        ),
        n_quads as u64,
    )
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
