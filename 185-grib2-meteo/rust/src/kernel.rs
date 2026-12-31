use std::io::Cursor;

use grib::Grib2SubmessageDecoder;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const CANONICAL_NAN_BITS: u32 = 0x7FC0_0000;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let grib2 = match grib::from_reader(Cursor::new(data)) {
        Ok(g) => g,
        Err(_) => return REJECTED,
    };
    if grib2.is_empty() {
        return REJECTED;
    }

    let mut h: u64 = FNV_OFFSET;
    let mut sub_count: u64 = 0;
    let mut total_points: u64 = 0;

    for ((msg_idx, submsg_idx), submessage) in grib2.iter() {
        let ind = submessage.indicator();
        let ident = submessage.identification();
        let rt = ident.ref_time_unchecked();
        let gdef = submessage.grid_def();
        let pdef = submessage.prod_def();
        let rdef = submessage.repr_def();
        let s6 = match submessage.section6() {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let cat = match pdef.parameter_category() {
            Some(v) => v,
            None => return REJECTED,
        };
        let pnum = match pdef.parameter_number() {
            Some(v) => v,
            None => return REJECTED,
        };
        let ftime = match pdef.forecast_time() {
            Some(ft) => ft.value,
            None => return REJECTED,
        };
        let (surf1, _surf2) = match pdef.fixed_surfaces() {
            Some(s) => s,
            None => return REJECTED,
        };

        let expected_pts = gdef.num_points() as u64;

        h = mix(h, msg_idx as u64);
        h = mix(h, submsg_idx as u64);
        h = mix(h, ind.discipline as u64);
        h = mix(h, ind.total_length);
        h = mix(h, ident.centre_id() as u64);
        h = mix(h, ident.subcentre_id() as u64);
        h = mix(h, ident.master_table_version() as u64);
        h = mix(h, ident.local_table_version() as u64);
        h = mix(h, rt.year as u64);
        h = mix(h, rt.month as u64);
        h = mix(h, rt.day as u64);
        h = mix(h, rt.hour as u64);
        h = mix(h, expected_pts);
        h = mix(h, gdef.grid_tmpl_num() as u64);
        h = mix(h, pdef.prod_tmpl_num() as u64);
        h = mix(h, cat as u64);
        h = mix(h, pnum as u64);
        h = mix(h, ftime as u64);
        h = mix(h, surf1.surface_type as u64);
        h = mix(h, rdef.num_points() as u64);
        h = mix(h, rdef.repr_tmpl_num() as u64);
        h = mix(h, s6.payload.bitmap_indicator.0 as u64);

        let decoder = match Grib2SubmessageDecoder::from(submessage) {
            Ok(d) => d,
            Err(_) => return REJECTED,
        };
        let decoded = match decoder.dispatch() {
            Ok(it) => it,
            Err(_) => return REJECTED,
        };

        let mut pts: u64 = 0;
        for v in decoded {
            let bits: u32 = if v.is_nan() {
                CANONICAL_NAN_BITS
            } else {
                v.to_bits()
            };
            h = mix(h, bits as u64);
            pts += 1;
        }
        if pts != expected_pts {
            return REJECTED;
        }
        total_points += pts;
        sub_count += 1;
    }

    if sub_count == 0 {
        return REJECTED;
    }
    h = mix(h, sub_count);
    h = mix(h, total_points);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}
