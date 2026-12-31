use ublox::{
    FixedLinearBuffer, Parser, UbxPacket,
    proto27::{PacketRef, Proto27},
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_str(h: u64, s: &[u8]) -> u64 {
    fold_bytes(mix(h, s.len() as u64), s)
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut scratch = [0u8; 2048];
    let mut parser = Parser::<_, Proto27>::new(FixedLinearBuffer::new(&mut scratch));
    let mut h: u64 = FNV_OFFSET;
    let mut count: u64 = 0;

    {
        let mut it = parser.consume_ubx(data);
        while let Some(res) = it.next() {
            let pkt = match res {
                Ok(UbxPacket::Proto27(p)) => p,
                Err(_) => return REJECTED,
            };
            count += 1;
            let (cls, id) = pkt.class_and_msg_id();
            let tag = ((cls as u64) << 8) | (id as u64);
            h = mix(h, tag);
            h = mix(h, pkt.payload_len() as u64);

            match pkt {
                PacketRef::NavPvt(p) => {
                    h = mix(h, p.itow() as u64);
                    h = mix(h, p.year() as u64);
                    h = mix(h, p.month() as u64);
                    h = mix(h, p.day() as u64);
                    h = mix(h, p.hour() as u64);
                    h = mix(h, p.min() as u64);
                    h = mix(h, p.sec() as u64);
                    h = mix(h, p.valid_raw() as u64);
                    h = mix(h, p.time_accuracy() as u64);
                    h = mix(h, (p.nanosec() as u32) as u64);
                    h = mix(h, p.fix_type_raw() as u64);
                    h = mix(h, p.flags_raw() as u64);
                    h = mix(h, p.flags2_raw() as u64);
                    h = mix(h, p.num_satellites() as u64);
                    h = mix(h, (p.longitude_raw() as u32) as u64);
                    h = mix(h, (p.latitude_raw() as u32) as u64);
                    h = mix(h, (p.height_above_ellipsoid_raw() as u32) as u64);
                    h = mix(h, (p.height_msl_raw() as u32) as u64);
                    h = mix(h, p.horizontal_accuracy_raw() as u64);
                    h = mix(h, p.vertical_accuracy_raw() as u64);
                    h = mix(h, (p.vel_north_raw() as u32) as u64);
                    h = mix(h, (p.vel_east_raw() as u32) as u64);
                    h = mix(h, (p.vel_down_raw() as u32) as u64);
                    h = mix(h, (p.ground_speed_2d_raw() as u32) as u64);
                    h = mix(h, (p.heading_motion_raw() as u32) as u64);
                    h = mix(h, p.speed_accuracy_raw() as u64);
                    h = mix(h, p.heading_accuracy_raw() as u64);
                    h = mix(h, p.pdop_raw() as u64);
                    h = mix(h, p.flags3_raw() as u64);
                    h = mix(h, (p.heading_vehicle_raw() as u32) as u64);
                    h = mix(h, (p.magnetic_declination_raw() as u16) as u64);
                    h = mix(h, p.magnetic_declination_accuracy_raw() as u64);
                }
                PacketRef::NavPosLlh(p) => {
                    h = mix(h, p.itow() as u64);
                    h = mix(h, (p.lon_degrees_raw() as u32) as u64);
                    h = mix(h, (p.lat_degrees_raw() as u32) as u64);
                    h = mix(h, (p.height_meters_raw() as u32) as u64);
                    h = mix(h, (p.height_msl_raw() as u32) as u64);
                    h = mix(h, p.h_ack_raw() as u64);
                    h = mix(h, p.v_acc_raw() as u64);
                }
                PacketRef::NavStatus(p) => {
                    h = mix(h, p.itow() as u64);
                    h = mix(h, p.fix_type_raw() as u64);
                    h = mix(h, p.flags_raw() as u64);
                    h = mix(h, p.fix_stat_raw() as u64);
                    h = mix(h, p.flags2_raw() as u64);
                    h = mix(h, p.time_to_first_fix() as u64);
                    h = mix(h, p.uptime_ms() as u64);
                }
                PacketRef::NavDop(p) => {
                    h = mix(h, p.itow() as u64);
                    h = mix(h, p.geometric_dop_raw() as u64);
                    h = mix(h, p.position_dop_raw() as u64);
                    h = mix(h, p.time_dop_raw() as u64);
                    h = mix(h, p.vertical_dop_raw() as u64);
                    h = mix(h, p.horizontal_dop_raw() as u64);
                    h = mix(h, p.northing_dop_raw() as u64);
                    h = mix(h, p.easting_dop_raw() as u64);
                }
                PacketRef::NavVelNed(p) => {
                    h = mix(h, p.itow() as u64);
                    h = mix(h, (p.vel_north_raw() as u32) as u64);
                    h = mix(h, (p.vel_east_raw() as u32) as u64);
                    h = mix(h, (p.vel_down_raw() as u32) as u64);
                    h = mix(h, p.speed_3d_raw() as u64);
                    h = mix(h, p.ground_speed_raw() as u64);
                    h = mix(h, (p.heading_degrees_raw() as u32) as u64);
                    h = mix(h, p.speed_accuracy_estimate_raw() as u64);
                    h = mix(h, p.course_heading_accuracy_estimate_raw() as u64);
                }
                PacketRef::NavTimeUTC(p) => {
                    h = mix(h, p.itow() as u64);
                    h = mix(h, p.time_accuracy_estimate_ns() as u64);
                    h = mix(h, (p.nanos() as u32) as u64);
                    h = mix(h, p.year() as u64);
                    h = mix(h, p.month() as u64);
                    h = mix(h, p.day() as u64);
                    h = mix(h, p.hour() as u64);
                    h = mix(h, p.min() as u64);
                    h = mix(h, p.sec() as u64);
                    h = mix(h, p.valid_raw() as u64);
                }
                PacketRef::NavSat(s) => {
                    h = mix(h, s.itow() as u64);
                    h = mix(h, s.version() as u64);
                    h = mix(h, s.num_svs() as u64);
                    let mut n_sv: u64 = 0;
                    for sv in s.svs() {
                        n_sv += 1;
                        h = mix(h, sv.gnss_id() as u64);
                        h = mix(h, sv.sv_id() as u64);
                        h = mix(h, sv.cno() as u64);
                        h = mix(h, (sv.elev() as u8) as u64);
                        h = mix(h, (sv.azim() as u16) as u64);
                        h = mix(h, (sv.pr_res() as u16) as u64);
                        h = mix(h, sv.flags_raw() as u64);
                    }
                    h = mix(h, n_sv);
                }
                PacketRef::RxmRawx(r) => {
                    h = mix(h, r.rcv_tow().to_bits());
                    h = mix(h, r.week() as u64);
                    h = mix(h, (r.leap_s() as u8) as u64);
                    h = mix(h, r.num_meas() as u64);
                    h = mix(h, r.rec_stat_raw() as u64);
                    h = mix(h, r.version() as u64);
                    let mut n_meas: u64 = 0;
                    for m in r.measurements() {
                        n_meas += 1;
                        h = mix(h, m.pr_mes().to_bits());
                        h = mix(h, m.cp_mes().to_bits());
                        h = mix(h, m.do_mes().to_bits() as u64);
                        h = mix(h, m.gnss_id() as u64);
                        h = mix(h, m.sv_id() as u64);
                        h = mix(h, m.freq_id() as u64);
                        h = mix(h, m.lock_time() as u64);
                        h = mix(h, m.cno() as u64);
                        h = mix(h, m.pr_stdev_raw() as u64);
                        h = mix(h, m.cp_stdev_raw() as u64);
                        h = mix(h, m.do_stdev_raw() as u64);
                        h = mix(h, m.trk_stat_raw() as u64);
                    }
                    h = mix(h, n_meas);
                }
                PacketRef::MonVer(mv) => {
                    h = fold_str(h, mv.software_version().as_bytes());
                    h = fold_str(h, mv.hardware_version().as_bytes());
                    let mut n_ext: u64 = 0;
                    for ext in mv.extension() {
                        n_ext += 1;
                        h = fold_str(h, ext.as_bytes());
                    }
                    h = mix(h, n_ext);
                }
                PacketRef::AckAck(a) => {
                    h = mix(h, a.class() as u64);
                    h = mix(h, a.msg_id() as u64);
                }
                PacketRef::AckNak(n) => {
                    h = mix(h, n.class() as u64);
                    h = mix(h, n.msg_id() as u64);
                }
                PacketRef::TimTp(tp) => {
                    h = mix(h, tp.tow_ms() as u64);
                    h = mix(h, tp.tow_sub_ms() as u64);
                    h = mix(h, (tp.q_err() as u32) as u64);
                    h = mix(h, tp.week() as u64);
                    h = mix(h, tp.flags_raw() as u64);
                    h = mix(h, tp.ref_info_raw() as u64);
                }
                _ => return REJECTED,
            }
        }
    }

    if count == 0 || !parser.is_buffer_empty() {
        return REJECTED;
    }
    h = mix(h, count);
    if h == REJECTED { h ^ 1 } else { h }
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
