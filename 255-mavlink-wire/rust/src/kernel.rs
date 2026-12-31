use mavlink::dialects::common::MavMessage;
use mavlink::error::MessageReadError;
use mavlink::{MavlinkReader, Message};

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

pub fn one_call(data: &[u8]) -> u64 {
    let mut reader = MavlinkReader::new(data);
    let mut h: u64 = FNV_OFFSET;
    let mut frame_count: u64 = 0;

    loop {
        match reader.read_any_message::<MavMessage>() {
            Ok((header, msg)) => {
                h = mix(h, header.sequence as u64);
                h = mix(h, header.system_id as u64);
                h = mix(h, header.component_id as u64);
                h = mix(h, msg.message_id() as u64);

                match msg {
                    MavMessage::HEARTBEAT(m) => {
                        h = mix(h, m.custom_mode as u64);
                        h = mix(h, m.mavtype.to_raw() as u64);
                        h = mix(h, m.autopilot.to_raw() as u64);
                        h = mix(h, m.base_mode.bits() as u64);
                        h = mix(h, m.system_status.to_raw() as u64);
                        h = mix(h, m.mavlink_version as u64);
                    }
                    MavMessage::SYS_STATUS(m) => {
                        h = mix(h, m.onboard_control_sensors_present.bits() as u64);
                        h = mix(h, m.onboard_control_sensors_enabled.bits() as u64);
                        h = mix(h, m.onboard_control_sensors_health.bits() as u64);
                        h = mix(h, m.load as u64);
                        h = mix(h, m.voltage_battery as u64);
                        h = mix(h, (m.current_battery as u16) as u64);
                        h = mix(h, m.drop_rate_comm as u64);
                        h = mix(h, m.errors_comm as u64);
                        h = mix(h, m.errors_count1 as u64);
                        h = mix(h, m.errors_count2 as u64);
                        h = mix(h, m.errors_count3 as u64);
                        h = mix(h, m.errors_count4 as u64);
                        h = mix(h, (m.battery_remaining as u8) as u64);
                        h = mix(h, m.onboard_control_sensors_present_extended.bits() as u64);
                        h = mix(h, m.onboard_control_sensors_enabled_extended.bits() as u64);
                        h = mix(h, m.onboard_control_sensors_health_extended.bits() as u64);
                    }
                    MavMessage::SYSTEM_TIME(m) => {
                        h = mix(h, m.time_unix_usec);
                        h = mix(h, m.time_boot_ms as u64);
                    }
                    MavMessage::PING(m) => {
                        h = mix(h, m.time_usec);
                        h = mix(h, m.seq as u64);
                        h = mix(h, m.target_system as u64);
                        h = mix(h, m.target_component as u64);
                    }
                    MavMessage::PARAM_REQUEST_READ(m) => {
                        h = mix(h, (m.param_index as u16) as u64);
                        h = mix(h, m.target_system as u64);
                        h = mix(h, m.target_component as u64);
                        h = fold_bytes(h, m.param_id.as_slice());
                    }
                    MavMessage::PARAM_VALUE(m) => {
                        h = mix(h, m.param_value.to_bits() as u64);
                        h = mix(h, m.param_count as u64);
                        h = mix(h, m.param_index as u64);
                        h = fold_bytes(h, m.param_id.as_slice());
                        h = mix(h, m.param_type.to_raw() as u64);
                    }
                    MavMessage::GPS_RAW_INT(m) => {
                        h = mix(h, m.time_usec);
                        h = mix(h, (m.lat as u32) as u64);
                        h = mix(h, (m.lon as u32) as u64);
                        h = mix(h, (m.alt as u32) as u64);
                        h = mix(h, m.eph as u64);
                        h = mix(h, m.epv as u64);
                        h = mix(h, m.vel as u64);
                        h = mix(h, m.cog as u64);
                        h = mix(h, m.fix_type.to_raw() as u64);
                        h = mix(h, m.satellites_visible as u64);
                        h = mix(h, (m.alt_ellipsoid as u32) as u64);
                        h = mix(h, m.h_acc as u64);
                        h = mix(h, m.v_acc as u64);
                        h = mix(h, m.vel_acc as u64);
                        h = mix(h, m.hdg_acc as u64);
                        h = mix(h, m.yaw as u64);
                    }
                    MavMessage::RAW_IMU(m) => {
                        h = mix(h, m.time_usec);
                        h = mix(h, (m.xacc as u16) as u64);
                        h = mix(h, (m.yacc as u16) as u64);
                        h = mix(h, (m.zacc as u16) as u64);
                        h = mix(h, (m.xgyro as u16) as u64);
                        h = mix(h, (m.ygyro as u16) as u64);
                        h = mix(h, (m.zgyro as u16) as u64);
                        h = mix(h, (m.xmag as u16) as u64);
                        h = mix(h, (m.ymag as u16) as u64);
                        h = mix(h, (m.zmag as u16) as u64);
                        h = mix(h, m.id as u64);
                        h = mix(h, (m.temperature as u16) as u64);
                    }
                    MavMessage::ATTITUDE(m) => {
                        h = mix(h, m.time_boot_ms as u64);
                        h = mix(h, m.roll.to_bits() as u64);
                        h = mix(h, m.pitch.to_bits() as u64);
                        h = mix(h, m.yaw.to_bits() as u64);
                        h = mix(h, m.rollspeed.to_bits() as u64);
                        h = mix(h, m.pitchspeed.to_bits() as u64);
                        h = mix(h, m.yawspeed.to_bits() as u64);
                    }
                    MavMessage::LOCAL_POSITION_NED(m) => {
                        h = mix(h, m.time_boot_ms as u64);
                        h = mix(h, m.x.to_bits() as u64);
                        h = mix(h, m.y.to_bits() as u64);
                        h = mix(h, m.z.to_bits() as u64);
                        h = mix(h, m.vx.to_bits() as u64);
                        h = mix(h, m.vy.to_bits() as u64);
                        h = mix(h, m.vz.to_bits() as u64);
                    }
                    MavMessage::GLOBAL_POSITION_INT(m) => {
                        h = mix(h, m.time_boot_ms as u64);
                        h = mix(h, (m.lat as u32) as u64);
                        h = mix(h, (m.lon as u32) as u64);
                        h = mix(h, (m.alt as u32) as u64);
                        h = mix(h, (m.relative_alt as u32) as u64);
                        h = mix(h, (m.vx as u16) as u64);
                        h = mix(h, (m.vy as u16) as u64);
                        h = mix(h, (m.vz as u16) as u64);
                        h = mix(h, m.hdg as u64);
                    }
                    MavMessage::SERVO_OUTPUT_RAW(m) => {
                        h = mix(h, m.time_usec as u64);
                        h = mix(h, m.servo1_raw as u64);
                        h = mix(h, m.servo2_raw as u64);
                        h = mix(h, m.servo3_raw as u64);
                        h = mix(h, m.servo4_raw as u64);
                        h = mix(h, m.servo5_raw as u64);
                        h = mix(h, m.servo6_raw as u64);
                        h = mix(h, m.servo7_raw as u64);
                        h = mix(h, m.servo8_raw as u64);
                        h = mix(h, m.port as u64);
                        h = mix(h, m.servo9_raw as u64);
                        h = mix(h, m.servo10_raw as u64);
                        h = mix(h, m.servo11_raw as u64);
                        h = mix(h, m.servo12_raw as u64);
                        h = mix(h, m.servo13_raw as u64);
                        h = mix(h, m.servo14_raw as u64);
                        h = mix(h, m.servo15_raw as u64);
                        h = mix(h, m.servo16_raw as u64);
                    }
                    MavMessage::MISSION_ITEM_INT(m) => {
                        h = mix(h, m.param1.to_bits() as u64);
                        h = mix(h, m.param2.to_bits() as u64);
                        h = mix(h, m.param3.to_bits() as u64);
                        h = mix(h, m.param4.to_bits() as u64);
                        h = mix(h, (m.x as u32) as u64);
                        h = mix(h, (m.y as u32) as u64);
                        h = mix(h, m.z.to_bits() as u64);
                        h = mix(h, m.seq as u64);
                        h = mix(h, m.command.to_raw() as u64);
                        h = mix(h, m.target_system as u64);
                        h = mix(h, m.target_component as u64);
                        h = mix(h, m.frame.to_raw() as u64);
                        h = mix(h, m.current as u64);
                        h = mix(h, m.autocontinue as u64);
                        h = mix(h, m.mission_type.to_raw() as u64);
                    }
                    MavMessage::VFR_HUD(m) => {
                        h = mix(h, m.airspeed.to_bits() as u64);
                        h = mix(h, m.groundspeed.to_bits() as u64);
                        h = mix(h, m.alt.to_bits() as u64);
                        h = mix(h, m.climb.to_bits() as u64);
                        h = mix(h, (m.heading as u16) as u64);
                        h = mix(h, m.throttle as u64);
                    }
                    MavMessage::COMMAND_LONG(m) => {
                        h = mix(h, m.param1.to_bits() as u64);
                        h = mix(h, m.param2.to_bits() as u64);
                        h = mix(h, m.param3.to_bits() as u64);
                        h = mix(h, m.param4.to_bits() as u64);
                        h = mix(h, m.param5.to_bits() as u64);
                        h = mix(h, m.param6.to_bits() as u64);
                        h = mix(h, m.param7.to_bits() as u64);
                        h = mix(h, m.command.to_raw() as u64);
                        h = mix(h, m.target_system as u64);
                        h = mix(h, m.target_component as u64);
                        h = mix(h, m.confirmation as u64);
                    }
                    MavMessage::COMMAND_ACK(m) => {
                        h = mix(h, m.command.to_raw() as u64);
                        h = mix(h, m.result.to_raw() as u64);
                        h = mix(h, m.progress as u64);
                        h = mix(h, (m.result_param2 as u32) as u64);
                        h = mix(h, m.target_system as u64);
                        h = mix(h, m.target_component as u64);
                    }
                    MavMessage::HIGHRES_IMU(m) => {
                        h = mix(h, m.time_usec);
                        h = mix(h, m.xacc.to_bits() as u64);
                        h = mix(h, m.yacc.to_bits() as u64);
                        h = mix(h, m.zacc.to_bits() as u64);
                        h = mix(h, m.xgyro.to_bits() as u64);
                        h = mix(h, m.ygyro.to_bits() as u64);
                        h = mix(h, m.zgyro.to_bits() as u64);
                        h = mix(h, m.xmag.to_bits() as u64);
                        h = mix(h, m.ymag.to_bits() as u64);
                        h = mix(h, m.zmag.to_bits() as u64);
                        h = mix(h, m.abs_pressure.to_bits() as u64);
                        h = mix(h, m.diff_pressure.to_bits() as u64);
                        h = mix(h, m.pressure_alt.to_bits() as u64);
                        h = mix(h, m.temperature.to_bits() as u64);
                        h = mix(h, m.fields_updated.bits() as u64);
                        h = mix(h, m.id as u64);
                    }
                    MavMessage::BATTERY_STATUS(m) => {
                        h = mix(h, (m.current_consumed as u32) as u64);
                        h = mix(h, (m.energy_consumed as u32) as u64);
                        h = mix(h, (m.temperature as u16) as u64);
                        for &v in &m.voltages {
                            h = mix(h, v as u64);
                        }
                        h = mix(h, (m.current_battery as u16) as u64);
                        h = mix(h, m.id as u64);
                        h = mix(h, m.battery_function.to_raw() as u64);
                        h = mix(h, m.mavtype.to_raw() as u64);
                        h = mix(h, (m.battery_remaining as u8) as u64);
                        h = mix(h, (m.time_remaining as u32) as u64);
                        h = mix(h, m.charge_state.to_raw() as u64);
                        for &v in &m.voltages_ext {
                            h = mix(h, v as u64);
                        }
                        h = mix(h, m.mode.to_raw() as u64);
                        h = mix(h, m.fault_bitmask.bits() as u64);
                    }
                    MavMessage::STATUSTEXT(m) => {
                        h = mix(h, m.severity.to_raw() as u64);
                        h = fold_bytes(h, m.text.as_slice());
                        h = mix(h, m.id as u64);
                        h = mix(h, m.chunk_seq as u64);
                    }
                    _ => return REJECTED,
                }

                frame_count += 1;
            }
            Err(MessageReadError::Io) => break,
            Err(MessageReadError::Parse(_)) => return REJECTED,
        }
    }

    if frame_count == 0 {
        return REJECTED;
    }
    h = mix(h, frame_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
