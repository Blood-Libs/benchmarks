use chrono::{Datelike, NaiveDate, NaiveTime, Timelike};
use nmea::{
    ParseResult, parse_bytes,
    sentences::{
        FaaMode, FixType, GnssType,
        gnss_type::GnssSystemId,
        gsa::{GsaMode1, GsaMode2},
        rmc::RmcStatusOfFix,
    },
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const SENTINEL_NONE: u64 = 0x9e37_79b9_7f4a_7c15;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn quant_deg6(v: f64) -> u64 {
    ((v * 1_000_000.0).round() as i64) as u64
}

#[inline]
fn quant_f32_3(v: f32) -> u64 {
    (((v as f64) * 1_000.0).round() as i64) as u64
}

#[inline]
fn mix_opt_u64(h: u64, opt: Option<u64>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v),
        None => mix(h, SENTINEL_NONE),
    }
}

#[inline]
fn mix_opt_i64(h: u64, opt: Option<i64>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v as u64),
        None => mix(h, SENTINEL_NONE),
    }
}

#[inline]
fn mix_opt_deg6(h: u64, opt: Option<f64>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), quant_deg6(v)),
        None => mix(h, SENTINEL_NONE),
    }
}

#[inline]
fn mix_opt_f32_3(h: u64, opt: Option<f32>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), quant_f32_3(v)),
        None => mix(h, SENTINEL_NONE),
    }
}

#[inline]
fn mix_opt_time(h: u64, opt: Option<NaiveTime>) -> u64 {
    match opt {
        Some(t) => {
            let mut acc = mix(h, 1);
            acc = mix(acc, t.hour() as u64);
            acc = mix(acc, t.minute() as u64);
            acc = mix(acc, t.second() as u64);
            mix(acc, (t.nanosecond() / 1_000_000) as u64)
        }
        None => mix(h, SENTINEL_NONE),
    }
}

#[inline]
fn mix_opt_date(h: u64, opt: Option<NaiveDate>) -> u64 {
    match opt {
        Some(d) => {
            let mut acc = mix(h, 1);
            acc = mix(acc, d.year() as u64);
            acc = mix(acc, d.month() as u64);
            mix(acc, d.day() as u64)
        }
        None => mix(h, SENTINEL_NONE),
    }
}

#[inline]
fn fix_type_code(q: FixType) -> u64 {
    match q {
        FixType::Invalid => 0,
        FixType::Gps => 1,
        FixType::DGps => 2,
        FixType::Pps => 3,
        FixType::Rtk => 4,
        FixType::FloatRtk => 5,
        FixType::Estimated => 6,
        FixType::Manual => 7,
        FixType::Simulation => 8,
    }
}

#[inline]
fn rmc_status_code(s: RmcStatusOfFix) -> u64 {
    match s {
        RmcStatusOfFix::Invalid => 0,
        RmcStatusOfFix::Autonomous => 1,
        RmcStatusOfFix::Differential => 2,
    }
}

#[inline]
fn faa_mode_code(m: FaaMode) -> u64 {
    match m {
        FaaMode::Autonomous => 1,
        FaaMode::Caution => 2,
        FaaMode::Differential => 3,
        FaaMode::Estimated => 4,
        FaaMode::FloatRtk => 5,
        FaaMode::Manual => 6,
        FaaMode::DataNotValid => 7,
        FaaMode::Precise => 8,
        FaaMode::FixedRtk => 9,
        FaaMode::Simulator => 10,
        FaaMode::Unsafe => 11,
    }
}

#[inline]
fn gsa_mode1_code(m: GsaMode1) -> u64 {
    match m {
        GsaMode1::Manual => 1,
        GsaMode1::Automatic => 2,
    }
}

#[inline]
fn gsa_mode2_code(m: GsaMode2) -> u64 {
    match m {
        GsaMode2::NoFix => 1,
        GsaMode2::Fix2D => 2,
        GsaMode2::Fix3D => 3,
    }
}

#[inline]
fn gsa_sys_code(s: GnssSystemId) -> u64 {
    match s {
        GnssSystemId::Gps => 1,
        GnssSystemId::Glonass => 2,
        GnssSystemId::Galileo => 3,
        GnssSystemId::Beidou => 4,
    }
}

#[inline]
fn gsv_gnss_code(g: GnssType) -> u64 {
    match g {
        GnssType::Beidou => 1,
        GnssType::Galileo => 2,
        GnssType::Gps => 3,
        GnssType::Glonass => 4,
        GnssType::NavIC => 5,
        GnssType::Qzss => 6,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut count: u64 = 0;

    for raw_line in data.split(|&b| b == b'\n') {
        let line = match raw_line.strip_suffix(b"\r") {
            Some(s) => s,
            None => raw_line,
        };
        if line.is_empty() {
            continue;
        }

        let msg = match parse_bytes(line) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        count += 1;

        match msg {
            ParseResult::GGA(g) => {
                h = mix(h, 1);
                h = mix_opt_time(h, g.fix_time);
                h = mix_opt_deg6(h, g.latitude);
                h = mix_opt_deg6(h, g.longitude);
                h = mix(h, g.fix_type.map(fix_type_code).unwrap_or(0));
                h = mix_opt_u64(h, g.fix_satellites.map(|v| v as u64));
                h = mix_opt_f32_3(h, g.hdop);
                h = mix_opt_f32_3(h, g.altitude);
                h = mix_opt_f32_3(h, g.geoid_separation);
            }
            ParseResult::RMC(r) => {
                h = mix(h, 2);
                h = mix_opt_time(h, r.fix_time);
                h = mix(h, rmc_status_code(r.status_of_fix));
                h = mix_opt_deg6(h, r.lat);
                h = mix_opt_deg6(h, r.lon);
                h = mix_opt_f32_3(h, r.speed_over_ground);
                h = mix_opt_f32_3(h, r.true_course);
                h = mix_opt_date(h, r.fix_date);
                h = mix_opt_f32_3(h, r.magnetic_variation);
                h = mix_opt_u64(h, r.faa_mode.map(faa_mode_code));
            }
            ParseResult::GSA(g) => {
                h = mix(h, 3);
                h = mix(h, gsa_mode1_code(g.mode1));
                h = mix(h, gsa_mode2_code(g.mode2));
                h = mix(h, g.fix_sats_prn.len() as u64);
                for &p in &g.fix_sats_prn {
                    h = mix(h, p as u64);
                }
                h = mix_opt_f32_3(h, g.pdop);
                h = mix_opt_f32_3(h, g.hdop);
                h = mix_opt_f32_3(h, g.vdop);
                h = mix_opt_u64(h, g.system_id.map(gsa_sys_code));
            }
            ParseResult::GSV(v) => {
                h = mix(h, 4);
                h = mix(h, gsv_gnss_code(v.gnss_type));
                h = mix(h, v.number_of_sentences as u64);
                h = mix(h, v.sentence_num as u64);
                h = mix(h, v.sats_in_view as u64);
                for k in 0..4 {
                    match v.sats_info.get(k).and_then(|o| o.as_ref()) {
                        Some(s) => {
                            h = mix(h, 1);
                            h = mix(h, s.prn() as u64);
                            h = mix_opt_f32_3(h, s.elevation());
                            h = mix_opt_f32_3(h, s.azimuth());
                            h = mix_opt_f32_3(h, s.snr());
                        }
                        None => {
                            h = mix(h, SENTINEL_NONE);
                        }
                    }
                }
            }
            ParseResult::GLL(g) => {
                h = mix(h, 5);
                h = mix_opt_deg6(h, g.latitude);
                h = mix_opt_deg6(h, g.longitude);
                h = mix_opt_time(h, g.fix_time);
                h = mix(h, if g.valid { 1 } else { 0 });
                h = mix_opt_u64(h, g.faa_mode.map(faa_mode_code));
            }
            ParseResult::VTG(v) => {
                h = mix(h, 6);
                h = mix_opt_f32_3(h, v.true_course);
                h = mix_opt_f32_3(h, v.speed_over_ground);
            }
            ParseResult::ZDA(z) => {
                h = mix(h, 7);
                h = mix_opt_time(h, z.utc_time);
                h = mix_opt_u64(h, z.day.map(|v| v as u64));
                h = mix_opt_u64(h, z.month.map(|v| v as u64));
                h = mix_opt_u64(h, z.year.map(|v| v as u64));
                h = mix_opt_i64(h, z.local_zone_hours.map(|v| v as i64));
                h = mix_opt_i64(h, z.local_zone_minutes.map(|v| v as i64));
            }
            _ => return REJECTED,
        }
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
