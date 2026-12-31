use std::io::Cursor;

use las::{Reader, point::ScanDirection};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &x in b {
        h = (h ^ (x as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_slice(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn pack_flags(p: &las::Point) -> u64 {
    let syn: u64 = if p.is_synthetic { 1 } else { 0 };
    let kp: u64 = if p.is_key_point { 2 } else { 0 };
    let wh: u64 = if p.is_withheld { 4 } else { 0 };
    let ov: u64 = if p.is_overlap { 8 } else { 0 };
    let ch: u64 = ((p.scanner_channel as u64) & 3) << 4;
    let dir: u64 = if p.scan_direction == ScanDirection::LeftToRight {
        64
    } else {
        0
    };
    let edge: u64 = if p.is_edge_of_flight_line { 128 } else { 0 };
    syn | kp | wh | ov | ch | dir | edge
}

fn fold_las_file(mut h: u64, file_bytes: &[u8]) -> Option<(u64, u64)> {
    // `las 0.11.3` requires `R: Read + Seek + Send + Sync + 'static` for `Reader::new`
    // and exposes points via `reader.read_all()?.points()`.
    let mut reader = Reader::new(Cursor::new(file_bytes.to_vec())).ok()?;

    let num_pts: u64;
    {
        let hdr = reader.header();
        let fmt_u8 = hdr.point_format().to_u8().ok()?;
        num_pts = hdr.number_of_points();

        h = mix(h, file_bytes.len() as u64);
        h = mix(h, hdr.version().major as u64);
        h = mix(h, hdr.version().minor as u64);
        h = mix(h, hdr.file_source_id() as u64);
        h = mix(h, fmt_u8 as u64);
        h = mix(h, num_pts);

        let vlrs = hdr.vlrs();
        for v in vlrs {
            h = mix(h, v.record_id as u64);
            h = fold_slice(h, v.user_id.as_bytes());
            h = fold_slice(h, &v.data);
        }
        h = mix(h, vlrs.len() as u64);

        let evlrs = hdr.evlrs();
        for ev in evlrs {
            h = mix(h, ev.record_id as u64);
            h = fold_slice(h, ev.user_id.as_bytes());
            h = fold_slice(h, &ev.data);
        }
        h = mix(h, evlrs.len() as u64);
    }

    let pd = reader.read_all().ok()?;
    let mut pts_in_file: u64 = 0;
    for pt_res in pd.points() {
        let p = pt_res.ok()?;
        h = mix(h, p.x.to_bits());
        h = mix(h, p.y.to_bits());
        h = mix(h, p.z.to_bits());
        h = mix(h, p.intensity as u64);
        h = mix(h, p.return_number as u64);
        h = mix(h, p.number_of_returns as u64);
        h = mix(h, u8::from(p.classification) as u64);
        h = mix(h, pack_flags(&p));
        h = mix(h, p.user_data as u64);
        h = mix(h, p.point_source_id as u64);

        match p.gps_time {
            Some(t) => {
                h = mix(h, 1);
                h = mix(h, t.to_bits());
            }
            None => {
                h = mix(h, 0);
            }
        }
        match p.color {
            Some(c) => {
                h = mix(h, 1);
                h = mix(h, c.red as u64);
                h = mix(h, c.green as u64);
                h = mix(h, c.blue as u64);
            }
            None => {
                h = mix(h, 0);
            }
        }
        match p.nir {
            Some(nv) => {
                h = mix(h, 1);
                h = mix(h, nv as u64);
            }
            None => {
                h = mix(h, 0);
            }
        }

        pts_in_file += 1;
    }

    if pts_in_file != num_pts {
        return None;
    }
    h = mix(h, pts_in_file);
    Some((h, pts_in_file))
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut h: u64 = FNV_OFFSET;
    let mut pos: usize = 0;
    let mut file_count: u64 = 0;
    let mut total_points: u64 = 0;

    while pos < data.len() {
        if data.len() - pos < 4 {
            return REJECTED;
        }
        let flen = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if flen == 0 || flen > data.len() - pos {
            return REJECTED;
        }
        let fslice = &data[pos..pos + flen];
        pos += flen;

        match fold_las_file(h, fslice) {
            Some((h_next, pts)) => {
                h = h_next;
                total_points += pts;
            }
            None => return REJECTED,
        }
        file_count += 1;
    }

    if file_count == 0 {
        return REJECTED;
    }
    h = mix(h, total_points);
    h = mix(h, file_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s: u64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
