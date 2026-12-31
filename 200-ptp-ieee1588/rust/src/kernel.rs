use statime_wire_ptp::{
    ClockIdentity, Header, Message, MessageBody, PortIdentity, Timestamp, TlvType, is_compatible,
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
fn fold_clock_id(h: u64, cid: ClockIdentity) -> u64 {
    mix(h, u64::from_be_bytes(cid.0))
}

#[inline(always)]
fn fold_port_id(h: u64, pid: PortIdentity) -> u64 {
    mix(fold_clock_id(h, pid.clock_identity), pid.port_number as u64)
}

#[inline(always)]
fn fold_ts(h: u64, ts: Timestamp) -> u64 {
    mix(mix(h, ts.seconds()), ts.nanos() as u64)
}

#[inline(always)]
fn header_flags_u16(hdr: &Header) -> u16 {
    let oct0: u8 = u8::from(hdr.alternate_master_flag)
        | (u8::from(hdr.two_step_flag) << 1)
        | (u8::from(hdr.unicast_flag) << 2)
        | (u8::from(hdr.ptp_profile_specific_1) << 5)
        | (u8::from(hdr.ptp_profile_specific_2) << 6);
    let oct1: u8 = u8::from(hdr.leap61)
        | (u8::from(hdr.leap59) << 1)
        | (u8::from(hdr.current_utc_offset_valid) << 2)
        | (u8::from(hdr.ptp_timescale) << 3)
        | (u8::from(hdr.time_tracable) << 4)
        | (u8::from(hdr.frequency_tracable) << 5)
        | (u8::from(hdr.synchronization_uncertain) << 6);
    ((oct0 as u16) << 8) | (oct1 as u16)
}

#[inline(always)]
fn tlv_type_code(t: TlvType) -> u16 {
    match t {
        TlvType::Management => 0x0001,
        TlvType::ManagementErrorStatus => 0x0002,
        TlvType::OrganizationExtension => 0x0003,
        TlvType::RequestUnicastTransmission => 0x0004,
        TlvType::GrantUnicastTransmission => 0x0005,
        TlvType::CancelUnicastTransmission => 0x0006,
        TlvType::AcknowledgeCancelUnicastTransmission => 0x0007,
        TlvType::PathTrace => 0x0008,
        TlvType::AlternateTimeOffsetIndicator => 0x0009,
        TlvType::OrganizationExtensionPropagate => 0x4000,
        TlvType::EnhancedAccuracyMetrics => 0x4001,
        TlvType::OrganizationExtensionDoNotPropagate => 0x8000,
        TlvType::L1Sync => 0x8001,
        TlvType::PortCommunicationAvailability => 0x8002,
        TlvType::ProtocolAddress => 0x8003,
        TlvType::SlaveRxSyncTimingData => 0x8004,
        TlvType::SlaveRxSyncComputedData => 0x8005,
        TlvType::SlaveTxEventTimestamps => 0x8006,
        TlvType::CumulativeRateRatio => 0x8007,
        TlvType::Pad => 0x8008,
        TlvType::Authentication => 0x8009,
        TlvType::CsptpRequest => 0xff00,
        TlvType::CsptpResponse => 0xff01,
        TlvType::CsptpStatus => 0xff02,
        TlvType::Reserved(v) | TlvType::Legacy(v) | TlvType::Experimental(v) => v,
    }
}

#[inline(always)]
fn body_type_code(body: &MessageBody) -> u8 {
    match body {
        MessageBody::Sync(_) => 0x0,
        MessageBody::DelayReq(_) => 0x1,
        MessageBody::PDelayReq(_) => 0x2,
        MessageBody::PDelayResp(_) => 0x3,
        MessageBody::FollowUp(_) => 0x8,
        MessageBody::DelayResp(_) => 0x9,
        MessageBody::PDelayRespFollowUp(_) => 0xa,
        MessageBody::Announce(_) => 0xb,
        MessageBody::Signaling(_) => 0xc,
        MessageBody::Management(_) => 0xd,
    }
}

fn fold_packet(h0: u64, raw: &[u8]) -> Option<(u64, u64)> {
    if !is_compatible(raw) {
        return None;
    }
    let msg = Message::deserialize(raw).ok()?;
    let hdr = &msg.header;

    let mut h = mix(h0, body_type_code(&msg.body) as u64);
    h = mix(h, u16::from(hdr.sdo_id) as u64);
    h = mix(h, ((hdr.version.minor() << 4) | hdr.version.major()) as u64);
    h = mix(h, hdr.domain_number as u64);
    h = mix(h, header_flags_u16(hdr) as u64);
    h = mix(h, hdr.correction_field.0 as u64);
    h = fold_port_id(h, hdr.source_port_identity);
    h = mix(h, hdr.sequence_id as u64);
    h = mix(h, (hdr.log_message_interval as u8) as u64);

    match &msg.body {
        MessageBody::Sync(m) => {
            h = fold_ts(h, m.origin_timestamp);
        }
        MessageBody::DelayReq(m) => {
            h = fold_ts(h, m.origin_timestamp);
        }
        MessageBody::PDelayReq(m) => {
            h = fold_ts(h, m.origin_timestamp);
        }
        MessageBody::PDelayResp(m) => {
            h = fold_ts(h, m.request_receive_timestamp);
            h = fold_port_id(h, m.requesting_port_identity);
        }
        MessageBody::FollowUp(m) => {
            h = fold_ts(h, m.precise_origin_timestamp);
        }
        MessageBody::DelayResp(m) => {
            h = fold_ts(h, m.receive_timestamp);
            h = fold_port_id(h, m.requesting_port_identity);
        }
        MessageBody::PDelayRespFollowUp(m) => {
            h = fold_ts(h, m.response_origin_timestamp);
            h = fold_port_id(h, m.requesting_port_identity);
        }
        MessageBody::Announce(m) => {
            h = fold_ts(h, m.origin_timestamp);
            h = mix(h, (m.current_utc_offset as u16) as u64);
            h = mix(h, m.grandmaster_priority_1 as u64);
            h = mix(h, m.grandmaster_clock_quality.clock_class as u64);
            h = mix(h, m.grandmaster_clock_quality.clock_accuracy.to_primitive() as u64);
            h = mix(h, m.grandmaster_clock_quality.offset_scaled_log_variance as u64);
            h = mix(h, m.grandmaster_priority_2 as u64);
            h = fold_clock_id(h, m.grandmaster_identity);
            h = mix(h, m.steps_removed as u64);
            h = mix(h, m.time_source.to_primitive() as u64);
        }
        MessageBody::Signaling(m) => {
            h = fold_port_id(h, m.target_port_identity);
        }
        MessageBody::Management(m) => {
            h = fold_port_id(h, m.target_port_identity);
        }
    }

    let mut tlv_count: u64 = 0;
    for tlv in msg.suffix.tlvs() {
        h = mix(h, tlv_type_code(tlv.tlv_type) as u64);
        h = mix(h, tlv.value.len() as u64);
        h = fold_bytes(h, tlv.value);
        tlv_count += 1;
    }
    h = mix(h, tlv_count);
    Some((h, tlv_count))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut pkt_count: u64 = 0;
    let mut total_tlvs: u64 = 0;

    while pos < n {
        if n - pos < 2 {
            return REJECTED;
        }
        let plen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if plen == 0 || plen > n - pos {
            return REJECTED;
        }
        let raw = &data[pos..pos + plen];
        pos += plen;

        match fold_packet(h, raw) {
            Some((h_next, tlvs)) => {
                h = h_next;
                total_tlvs += tlvs;
                pkt_count += 1;
            }
            None => return REJECTED,
        }
    }

    if pkt_count == 0 {
        return REJECTED;
    }
    h = mix(h, pkt_count);
    h = mix(h, total_tlvs);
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
