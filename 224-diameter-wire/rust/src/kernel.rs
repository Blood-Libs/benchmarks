use diameter::avp::{Avp, AvpType, AvpValue};
use diameter::dictionary::{AvpDefinition, Dictionary, DEFAULT_DICT_XML};
use diameter::DiameterMessage;
use std::io::Cursor;
use std::sync::{Arc, OnceLock};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const VENDOR_3GPP: u32 = 10415;

static BENCH_DICT: OnceLock<Arc<Dictionary>> = OnceLock::new();

fn get_dict() -> Arc<Dictionary> {
    Arc::clone(BENCH_DICT.get_or_init(|| {
        let mut dict = Dictionary::new(&[*DEFAULT_DICT_XML]);
        dict.add_avp(AvpDefinition {
            code: 9901,
            vendor_id: Some(VENDOR_3GPP),
            name: "QoS-Rating-Factor".to_string(),
            avp_type: AvpType::Float32,
            m_flag: false,
        });
        dict.add_avp(AvpDefinition {
            code: 9902,
            vendor_id: Some(VENDOR_3GPP),
            name: "Charging-Rate-Precision".to_string(),
            avp_type: AvpType::Float64,
            m_flag: false,
        });
        Arc::new(dict)
    }))
}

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
fn avp_flags_byte(avp: &Avp) -> u8 {
    let f = avp.get_flags();
    let mut b: u8 = 0;
    if f.vendor {
        b |= 0x80;
    }
    if f.mandatory {
        b |= 0x40;
    }
    if f.private {
        b |= 0x20;
    }
    b
}

fn fold_avp_list(mut h: u64, avps: &[Avp]) -> Option<u64> {
    for avp in avps {
        h = mix(h, avp.get_code() as u64);
        h = mix(h, avp_flags_byte(avp) as u64);
        h = mix(h, avp.get_length() as u64);
        h = match avp.get_vendor_id() {
            Some(vid) => mix(mix(h, 1), vid as u64),
            None => mix(h, 0),
        };

        h = match avp.get_value() {
            AvpValue::OctetString(v) => fold_slice(mix(h, 1), v.value()),
            AvpValue::Integer32(v) => mix(mix(h, 2), (v.value() as u32) as u64),
            AvpValue::Integer64(v) => mix(mix(h, 3), v.value() as u64),
            AvpValue::Unsigned32(v) => mix(mix(h, 4), v.value() as u64),
            AvpValue::Unsigned64(v) => mix(mix(h, 5), v.value()),
            AvpValue::Float32(v) => mix(mix(h, 6), v.value().to_bits() as u64),
            AvpValue::Float64(v) => mix(mix(h, 7), v.value().to_bits()),
            AvpValue::Enumerated(v) => mix(mix(h, 8), (v.value() as u32) as u64),
            AvpValue::Time(v) => mix(mix(h, 9), v.value().timestamp() as u64),
            AvpValue::UTF8String(v) => fold_slice(mix(h, 10), v.value().as_bytes()),
            AvpValue::Identity(v) => fold_slice(mix(h, 11), v.value().as_bytes()),
            AvpValue::DiameterURI(v) => fold_slice(mix(h, 12), v.value()),
            AvpValue::Address(addr) => {
                // `diameter 0.7.1` does not expose `Address::value(&self)` (added post-0.7.1 on git HEAD);
                // `Address::encode_to` writes canonical `[family_hi, family_lo, addr_octets...]` (6B IPv4, 18B IPv6)
                // directly into a stack buffer with zero heap allocations.
                let mut buf = [0u8; 18];
                let mut cur = Cursor::new(&mut buf[..]);
                addr.encode_to(&mut cur).ok()?;
                let n = cur.position() as usize;
                fold_slice(mix(h, 13), &buf[..n])
            }
            AvpValue::Grouped(g) => fold_avp_list(mix(h, 14), g.avps())?,
            AvpValue::AddressIPv4(_) | AvpValue::AddressIPv6(_) => return None,
        };
    }
    Some(mix(h, avps.len() as u64))
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let dict = get_dict();
    let total_len = data.len() as u64;
    let mut cursor = Cursor::new(data);
    let mut h = FNV_OFFSET;
    let mut msg_count: u64 = 0;

    while cursor.position() < total_len {
        let msg = DiameterMessage::decode_from(&mut cursor, Arc::clone(&dict)).ok()?;
        h = mix(h, msg.get_length() as u64);
        h = mix(h, msg.get_flags() as u64);
        h = mix(h, (msg.get_command_code() as u32) as u64);
        h = mix(h, (msg.get_application_id() as u32) as u64);
        h = mix(h, msg.get_hop_by_hop_id() as u64);
        h = mix(h, msg.get_end_to_end_id() as u64);
        h = fold_avp_list(h, msg.get_avps())?;
        msg_count += 1;
    }

    if msg_count == 0 {
        return None;
    }
    h = mix(h, msg_count);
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
