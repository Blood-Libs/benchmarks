use bacnet_rs::app::Apdu;
use bacnet_rs::datalink::bip::{BvlcFunction, BvlcHeader};
use bacnet_rs::encoding::CharacterSet;
use bacnet_rs::network::{NetworkLayerMessage, Npdu};
use bacnet_rs::object::ObjectIdentifier;
use bacnet_rs::property::{decode_property_value, PropertyValue};
use bacnet_rs::service::{
    ConfirmedServiceChoice, CovNotificationRequest, IAmRequest, PropertyResultValue,
    ReadPropertyMultipleResponse, ReadPropertyRequest, ReadPropertyResponse,
    TimeSynchronizationRequest, UnconfirmedServiceChoice, WhoIsRequest, WritePropertyRequest,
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
fn fold_slice(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_oid(h: u64, oid: ObjectIdentifier) -> u64 {
    let otype: u32 = oid.object_type.into();
    mix(mix(h, otype as u64), oid.instance as u64)
}

#[inline(always)]
fn fold_opt_u32(h: u64, opt: Option<u32>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v as u64),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_u8(h: u64, opt: Option<u8>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v as u64),
        None => mix(h, 0),
    }
}

fn fold_property_value(h0: u64, v: &PropertyValue) -> Option<u64> {
    let h = match v {
        PropertyValue::Null => mix(h0, 0),
        PropertyValue::Boolean(b) => mix(mix(h0, 1), if *b { 1 } else { 0 }),
        PropertyValue::Unsigned(u) => mix(mix(h0, 2), *u),
        PropertyValue::Signed(i) => mix(mix(h0, 3), *i as u64),
        PropertyValue::Real(f) => mix(mix(h0, 4), f.to_bits() as u64),
        PropertyValue::Double(f) => mix(mix(h0, 5), f.to_bits()),
        PropertyValue::OctetString(bytes) => fold_slice(mix(h0, 6), bytes),
        PropertyValue::CharacterString(cs) => {
            let cp: u64 = match cs.charset() {
                CharacterSet::Dbcs(code_page) => code_page as u64,
                _ => 0,
            };
            let h = mix(mix(mix(h0, 7), cs.charset().octet() as u64), cp);
            fold_slice(h, cs.as_bytes())
        }
        PropertyValue::BitString(bits) => {
            let mut h = mix(mix(h0, 8), bits.len() as u64);
            for &bit in bits {
                h = mix(h, if bit { 1 } else { 0 });
            }
            h
        }
        PropertyValue::Enumerated(e) => mix(mix(h0, 9), *e as u64),
        PropertyValue::Date(year, month, day, weekday) => {
            let mut h = mix(h0, 10);
            h = mix(h, *year as u64);
            h = mix(h, *month as u64);
            h = mix(h, *day as u64);
            mix(h, *weekday as u64)
        }
        PropertyValue::Time(hour, minute, second, hundredths) => {
            let mut h = mix(h0, 11);
            h = mix(h, *hour as u64);
            h = mix(h, *minute as u64);
            h = mix(h, *second as u64);
            mix(h, *hundredths as u64)
        }
        PropertyValue::ObjectIdentifier(oid) => fold_oid(mix(h0, 12), *oid),
        PropertyValue::Unknown(_) => return None,
    };
    Some(h)
}

fn fold_property_values(mut h: u64, values: &[PropertyValue]) -> Option<u64> {
    for v in values {
        h = fold_property_value(h, v)?;
    }
    Some(mix(h, values.len() as u64))
}

fn fold_raw_app_values(mut h: u64, raw: &[u8]) -> Option<u64> {
    let mut pos = 0usize;
    let mut count = 0u64;
    while pos < raw.len() {
        let (v, consumed) = decode_property_value(&raw[pos..]).ok()?;
        h = fold_property_value(h, &v)?;
        pos += consumed;
        count += 1;
    }
    Some(mix(h, count))
}

fn fold_cov(h0: u64, service_data: &[u8]) -> Option<u64> {
    let cov = CovNotificationRequest::decode(service_data).ok()?;
    let mut h = mix(h0, cov.subscriber_process_identifier as u64);
    h = fold_oid(h, cov.initiating_device_identifier);
    h = fold_oid(h, cov.monitored_object_identifier);
    h = mix(h, cov.time_remaining as u64);
    for p in &cov.properties {
        let pid: u32 = p.property_identifier.into();
        h = mix(h, pid as u64);
        h = fold_opt_u32(h, p.property_array_index);
        h = fold_property_values(h, &p.property_values)?;
        h = fold_opt_u8(h, p.priority);
    }
    Some(mix(h, cov.properties.len() as u64))
}

fn fold_npdu_and_payload(h0: u64, npdu_raw: &[u8]) -> Option<u64> {
    let (npdu, hdr_len) = Npdu::decode(npdu_raw).ok()?;
    let mut h = mix(mix(h0, npdu.version as u64), npdu.control.to_byte() as u64);
    h = match &npdu.destination {
        Some(d) => fold_slice(mix(mix(h, 1), d.network as u64), &d.address),
        None => mix(h, 0),
    };
    h = match &npdu.source {
        Some(s) => fold_slice(mix(mix(h, 1), s.network as u64), &s.address),
        None => mix(h, 0),
    };
    h = fold_opt_u8(h, npdu.hop_count);

    let payload = &npdu_raw[hdr_len..];
    if npdu.control.network_message {
        let nm = NetworkLayerMessage::decode(payload).ok()?;
        h = mix(h, 0x100);
        h = mix(h, (nm.message_type as u8) as u64);
        return Some(fold_slice(h, nm.data().unwrap_or(&[])));
    }

    h = mix(h, 0x200);
    let apdu = Apdu::decode(payload).ok()?;
    match apdu {
        Apdu::ConfirmedRequest {
            segmented,
            more_follows,
            segmented_response_accepted,
            max_segments,
            max_response_size,
            invoke_id,
            sequence_number,
            proposed_window_size,
            service_choice,
            service_data,
        } => {
            h = mix(h, 0);
            h = mix(h, if segmented { 1 } else { 0 });
            h = mix(h, if more_follows { 1 } else { 0 });
            h = mix(h, if segmented_response_accepted { 1 } else { 0 });
            h = mix(h, (max_segments as u8) as u64);
            h = mix(h, (max_response_size as u8) as u64);
            h = mix(h, invoke_id as u64);
            h = fold_opt_u8(h, sequence_number);
            h = fold_opt_u8(h, proposed_window_size);
            h = mix(h, (service_choice as u8) as u64);
            match service_choice {
                ConfirmedServiceChoice::ReadProperty => {
                    let rp = ReadPropertyRequest::decode(&service_data).ok()?;
                    let pid: u32 = rp.property_identifier.into();
                    h = fold_oid(h, rp.object_identifier);
                    h = mix(h, pid as u64);
                    h = fold_opt_u32(h, rp.property_array_index);
                }
                ConfirmedServiceChoice::WriteProperty => {
                    let wp = WritePropertyRequest::decode(&service_data).ok()?;
                    h = fold_oid(h, wp.object_identifier);
                    h = mix(h, wp.property_identifier as u64);
                    h = fold_opt_u32(h, wp.property_array_index);
                    h = fold_raw_app_values(h, &wp.property_value)?;
                    h = fold_opt_u8(h, wp.priority);
                }
                ConfirmedServiceChoice::ConfirmedCOVNotification => {
                    h = fold_cov(h, &service_data)?;
                }
                _ => {
                    h = fold_slice(h, &service_data);
                }
            }
            Some(h)
        }
        Apdu::UnconfirmedRequest {
            service_choice,
            service_data,
        } => {
            h = mix(mix(h, 1), (service_choice as u8) as u64);
            match service_choice {
                UnconfirmedServiceChoice::WhoIs => {
                    let wi = WhoIsRequest::decode(&service_data).ok()?;
                    h = fold_opt_u32(h, wi.device_instance_range_low_limit);
                    h = fold_opt_u32(h, wi.device_instance_range_high_limit);
                }
                UnconfirmedServiceChoice::IAm => {
                    let iam = IAmRequest::decode(&service_data).ok()?;
                    h = fold_oid(h, iam.device_identifier);
                    h = mix(h, iam.max_apdu_length_accepted as u64);
                    h = mix(h, (iam.segmentation_supported as u32) as u64);
                    h = mix(h, iam.vendor_identifier as u64);
                }
                UnconfirmedServiceChoice::UnconfirmedCOVNotification => {
                    h = fold_cov(h, &service_data)?;
                }
                UnconfirmedServiceChoice::TimeSynchronization
                | UnconfirmedServiceChoice::UtcTimeSynchronization => {
                    let ts = TimeSynchronizationRequest::decode(&service_data).ok()?;
                    let d = ts.date_time.date;
                    let t = ts.date_time.time;
                    h = mix(mix(mix(mix(h, d.year as u64), d.month as u64), d.day as u64), d.weekday as u64);
                    h = mix(mix(mix(mix(h, t.hour as u64), t.minute as u64), t.second as u64), t.hundredths as u64);
                }
                _ => {
                    h = fold_slice(h, &service_data);
                }
            }
            Some(h)
        }
        Apdu::SimpleAck {
            invoke_id,
            service_choice,
        } => Some(mix(mix(mix(h, 2), invoke_id as u64), service_choice as u64)),
        Apdu::ComplexAck {
            segmented,
            more_follows,
            invoke_id,
            sequence_number,
            proposed_window_size,
            service_choice,
            service_data,
        } => {
            h = mix(h, 3);
            h = mix(h, if segmented { 1 } else { 0 });
            h = mix(h, if more_follows { 1 } else { 0 });
            h = mix(h, invoke_id as u64);
            h = fold_opt_u8(h, sequence_number);
            h = fold_opt_u8(h, proposed_window_size);
            h = mix(h, (service_choice as u8) as u64);
            match service_choice {
                ConfirmedServiceChoice::ReadProperty => {
                    let ack = ReadPropertyResponse::decode(&service_data).ok()?;
                    let pid: u32 = ack.property_identifier.into();
                    h = fold_oid(h, ack.object_identifier);
                    h = mix(h, pid as u64);
                    h = fold_opt_u32(h, ack.property_array_index);
                    h = fold_property_values(h, &ack.property_values)?;
                }
                ConfirmedServiceChoice::ReadPropertyMultiple => {
                    let ack = ReadPropertyMultipleResponse::decode(&service_data).ok()?;
                    for ar in &ack.read_access_results {
                        h = fold_oid(h, ar.object_identifier);
                        for pr in &ar.results {
                            let pid: u32 = pr.property_identifier.into();
                            h = mix(h, pid as u64);
                            h = fold_opt_u32(h, pr.array_index);
                            h = match &pr.value {
                                PropertyResultValue::Value(vals) => {
                                    fold_property_values(mix(h, 1), vals)?
                                }
                                PropertyResultValue::Error(ec, ecode) => {
                                    mix(mix(mix(h, 2), *ec as u64), *ecode as u64)
                                }
                            };
                        }
                        h = mix(h, ar.results.len() as u64);
                    }
                    h = mix(h, ack.read_access_results.len() as u64);
                }
                _ => {
                    h = fold_slice(h, &service_data);
                }
            }
            Some(h)
        }
        Apdu::SegmentAck {
            negative,
            server,
            invoke_id,
            sequence_number,
            window_size,
        } => {
            h = mix(h, 4);
            h = mix(h, if negative { 1 } else { 0 });
            h = mix(h, if server { 1 } else { 0 });
            h = mix(h, invoke_id as u64);
            h = mix(h, sequence_number as u64);
            Some(mix(h, window_size as u64))
        }
        Apdu::Error {
            invoke_id,
            service_choice,
            error_class,
            error_code,
        } => Some(mix(
            mix(
                mix(mix(mix(h, 5), invoke_id as u64), (service_choice as u8) as u64),
                error_class as u64,
            ),
            error_code as u64,
        )),
        Apdu::Reject {
            invoke_id,
            reject_reason,
        } => Some(mix(
            mix(mix(h, 6), invoke_id as u64),
            u8::from(reject_reason) as u64,
        )),
        Apdu::Abort {
            server,
            invoke_id,
            abort_reason,
        } => Some(mix(
            mix(
                mix(mix(h, 7), if server { 1 } else { 0 }),
                invoke_id as u64,
            ),
            u8::from(abort_reason) as u64,
        )),
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let mut pos = 0usize;
    let mut h = FNV_OFFSET;
    let mut frame_count = 0u64;

    while pos < data.len() {
        let hdr = BvlcHeader::decode(&data[pos..]).ok()?;
        let flen = hdr.length as usize;
        if flen < 4 || pos + flen > data.len() {
            return None;
        }
        let frame = &data[pos..pos + flen];
        pos += flen;

        h = mix(h, hdr.bvlc_type as u64);
        h = mix(h, (hdr.function as u8) as u64);
        h = mix(h, hdr.length as u64);

        h = match hdr.function {
            BvlcFunction::Result | BvlcFunction::RegisterForeignDevice => {
                if flen != 6 {
                    return None;
                }
                let word = u16::from_be_bytes([frame[4], frame[5]]);
                mix(h, word as u64)
            }
            BvlcFunction::ForwardedNpdu => {
                if flen < 12 {
                    return None;
                }
                fold_npdu_and_payload(fold_slice(h, &frame[4..10]), &frame[10..flen])?
            }
            BvlcFunction::OriginalUnicastNpdu
            | BvlcFunction::OriginalBroadcastNpdu
            | BvlcFunction::DistributeBroadcastToNetwork => {
                if flen < 6 {
                    return None;
                }
                fold_npdu_and_payload(h, &frame[4..flen])?
            }
            _ => return None,
        };
        frame_count += 1;
    }

    if frame_count == 0 {
        return None;
    }
    h = mix(h, frame_count);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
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
