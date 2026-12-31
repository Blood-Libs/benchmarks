use gpx::{Fix, Gpx, GpxVersion, Time, Waypoint};
use time::OffsetDateTime;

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

#[inline]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

#[inline]
fn q1e6(v: f64) -> u64 {
    ((v * 1_000_000.0).round() as i64) as u64
}

#[inline]
fn fold_opt_q1e6(h: u64, opt: Option<f64>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), q1e6(v)),
        None => mix(h, 0),
    }
}

#[inline]
fn fold_opt_time(h: u64, opt: Option<Time>) -> u64 {
    match opt {
        Some(t) => {
            let odt: OffsetDateTime = t.into();
            mix(
                mix(mix(h, 1), odt.unix_timestamp() as u64),
                odt.nanosecond() as u64,
            )
        }
        None => mix(h, 0),
    }
}

#[inline]
fn fold_opt_u64(h: u64, opt: Option<u64>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v),
        None => mix(h, 0),
    }
}

#[inline]
fn fold_opt_u32(h: u64, opt: Option<u32>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v as u64),
        None => mix(h, 0),
    }
}

#[inline]
fn fold_opt_i32(h: u64, opt: Option<i32>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), (v as i64) as u64),
        None => mix(h, 0),
    }
}

#[inline]
fn fold_fix(h: u64, opt: Option<&Fix>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(fx) => match fx {
            Fix::None => mix(h, 1),
            Fix::TwoDimensional => mix(h, 2),
            Fix::ThreeDimensional => mix(h, 3),
            Fix::DGPS => mix(h, 4),
            Fix::PPS => mix(h, 5),
            Fix::Other(s) => fold_str(mix(h, 6), s),
        },
    }
}

#[inline]
fn fold_waypoint(mut h: u64, wp: &Waypoint) -> u64 {
    let pt = wp.point();
    // In georust/gpx, point().y() is latitude and point().x() is longitude.
    h = mix(h, q1e6(pt.y()));
    h = mix(h, q1e6(pt.x()));
    h = fold_opt_q1e6(h, wp.elevation);
    h = fold_opt_time(h, wp.time);
    h = fold_opt_str(h, wp.name.as_deref());
    h = fold_opt_str(h, wp.description.as_deref());
    h = fold_opt_str(h, wp.symbol.as_deref());
    h = fold_fix(h, wp.fix.as_ref());
    h = fold_opt_u64(h, wp.sat);
    h = fold_opt_q1e6(h, wp.hdop);
    h = fold_opt_q1e6(h, wp.vdop);
    h = fold_opt_q1e6(h, wp.pdop);
    h
}

fn fold_gpx(mut h: u64, gpx: &Gpx) -> Option<u64> {
    let ver_tag = match gpx.version {
        GpxVersion::Gpx10 => 10u64,
        GpxVersion::Gpx11 => 11u64,
        GpxVersion::Unknown => return None,
    };
    h = mix(h, ver_tag);
    h = fold_opt_str(h, gpx.creator.as_deref());

    // Metadata
    match gpx.metadata.as_ref() {
        None => {
            h = mix(h, 0);
        }
        Some(meta) => {
            h = mix(h, 1);
            h = fold_opt_str(h, meta.name.as_deref());
            h = fold_opt_str(h, meta.description.as_deref());
            match meta.author.as_ref() {
                None => {
                    h = mix(h, 0);
                }
                Some(auth) => {
                    h = mix(h, 1);
                    h = fold_opt_str(h, auth.name.as_deref());
                    h = fold_opt_str(h, auth.email.as_deref());
                    match auth.link.as_ref() {
                        None => {
                            h = mix(h, 0);
                        }
                        Some(lk) => {
                            h = fold_str(mix(h, 1), &lk.href);
                        }
                    }
                }
            }
            match meta.copyright.as_ref() {
                None => {
                    h = mix(h, 0);
                }
                Some(cr) => {
                    h = mix(h, 1);
                    h = fold_opt_str(h, cr.author.as_deref());
                    h = fold_opt_i32(h, cr.year);
                    h = fold_opt_str(h, cr.license.as_deref());
                }
            }
            h = mix(h, meta.links.len() as u64);
            for lk in &meta.links {
                h = fold_str(h, &lk.href);
                h = fold_opt_str(h, lk.text.as_deref());
                h = fold_opt_str(h, lk.type_.as_deref());
            }
            h = fold_opt_time(h, meta.time);
            h = fold_opt_str(h, meta.keywords.as_deref());
            match meta.bounds.as_ref() {
                None => {
                    h = mix(h, 0);
                }
                Some(b) => {
                    h = mix(h, 1);
                    h = mix(h, q1e6(b.min().y));
                    h = mix(h, q1e6(b.min().x));
                    h = mix(h, q1e6(b.max().y));
                    h = mix(h, q1e6(b.max().x));
                }
            }
        }
    }

    // Waypoints
    h = mix(h, gpx.waypoints.len() as u64);
    for wp in &gpx.waypoints {
        h = fold_waypoint(h, wp);
    }

    // Tracks
    h = mix(h, gpx.tracks.len() as u64);
    for trk in &gpx.tracks {
        h = fold_opt_str(h, trk.name.as_deref());
        h = fold_opt_str(h, trk.type_.as_deref());
        h = fold_opt_u32(h, trk.number);
        h = mix(h, trk.segments.len() as u64);
        for seg in &trk.segments {
            h = mix(h, seg.points.len() as u64);
            for pt in &seg.points {
                h = fold_waypoint(h, pt);
            }
        }
    }

    // Routes
    h = mix(h, gpx.routes.len() as u64);
    for rte in &gpx.routes {
        h = fold_opt_str(h, rte.name.as_deref());
        h = fold_opt_str(h, rte.type_.as_deref());
        h = fold_opt_u32(h, rte.number);
        h = mix(h, rte.points.len() as u64);
        for pt in &rte.points {
            h = fold_waypoint(h, pt);
        }
    }

    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 {
        return REJECTED;
    }
    let n_docs = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    if n_docs == 0 {
        return REJECTED;
    }

    let mut h = mix(FNV_OFFSET, n_docs as u64);
    let mut pos = 4usize;
    for _ in 0..n_docs {
        if pos + 4 > n {
            return REJECTED;
        }
        let doc_len =
            u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if doc_len == 0 || doc_len > n - pos {
            return REJECTED;
        }
        let slice = &data[pos..pos + doc_len];
        pos += doc_len;
        let gpx = match gpx::read(slice) {
            Ok(g) => g,
            Err(_) => return REJECTED,
        };
        h = match fold_gpx(h, &gpx) {
            Some(next) => next,
            None => return REJECTED,
        };
    }
    if pos != n {
        return REJECTED;
    }
    mix(h, n_docs as u64)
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
