use snmp_parser::{
    parse_snmp_generic_message, NetworkAddress, ObjectSyntax, Oid, ScopedPduData,
    SecurityParameters, SnmpGenericMessage, SnmpPdu, SnmpVariable, VarBindValue,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline]
fn fold_oid(mut h: u64, oid: &Oid<'_>) -> Option<u64> {
    let iter = oid.iter()?;
    let mut count: u64 = 0;
    for arc in iter {
        h = (h ^ arc).wrapping_mul(FNV_PRIME);
        count += 1;
    }
    Some(mix(h, count))
}

#[inline]
fn fold_varbind_value(h: u64, val: &VarBindValue<'_>) -> Option<u64> {
    match val {
        VarBindValue::Unspecified => Some(mix(h, 3)),
        VarBindValue::NoSuchObject => Some(mix(h, 13)),
        VarBindValue::NoSuchInstance => Some(mix(h, 14)),
        VarBindValue::EndOfMibView => Some(mix(h, 15)),
        VarBindValue::Value(obj) => match obj {
            ObjectSyntax::Number(n) => Some(mix(mix(h, 1), (*n as i64) as u64)),
            ObjectSyntax::String(b) => Some(fold_len_bytes(mix(h, 2), b)),
            ObjectSyntax::Empty => Some(mix(h, 3)),
            ObjectSyntax::Object(o) => fold_oid(mix(h, 4), o),
            ObjectSyntax::IpAddress(NetworkAddress::IPv4(ip)) => {
                Some(fold_bytes(mix(h, 5), &ip.octets()))
            }
            ObjectSyntax::Counter32(c) => Some(mix(mix(h, 6), *c as u64)),
            ObjectSyntax::Gauge32(g) => Some(mix(mix(h, 7), *g as u64)),
            ObjectSyntax::TimeTicks(t) => Some(mix(mix(h, 8), *t as u64)),
            ObjectSyntax::Opaque(b) => Some(fold_len_bytes(mix(h, 9), b)),
            ObjectSyntax::NsapAddress(b) => Some(fold_len_bytes(mix(h, 10), b)),
            ObjectSyntax::Counter64(c) => Some(mix(mix(h, 11), *c)),
            ObjectSyntax::UInteger32(u) => Some(mix(mix(h, 12), *u as u64)),
            ObjectSyntax::BitString(bs) => Some(fold_len_bytes(
                mix(mix(h, 16), bs.unused_bits as u64),
                bs.data.as_ref(),
            )),
            ObjectSyntax::UnknownSimple(_) | ObjectSyntax::UnknownApplication(_) => None,
        },
    }
}

fn fold_varbinds(mut h: u64, vbs: &[SnmpVariable<'_>]) -> Option<u64> {
    h = mix(h, vbs.len() as u64);
    for vb in vbs {
        h = fold_oid(h, &vb.oid)?;
        h = fold_varbind_value(h, &vb.val)?;
    }
    Some(h)
}

fn fold_pdu(h: u64, pdu: &SnmpPdu<'_>) -> Option<u64> {
    match pdu {
        SnmpPdu::Generic(g) => {
            let mut h = mix(h, g.pdu_type.0 as u64);
            h = mix(h, g.req_id as u64);
            h = mix(h, g.err.0 as u64);
            h = mix(h, g.err_index as u64);
            fold_varbinds(h, &g.var)
        }
        SnmpPdu::Bulk(b) => {
            let mut h = mix(h, 5);
            h = mix(h, b.req_id as u64);
            h = mix(h, b.non_repeaters as u64);
            h = mix(h, b.max_repetitions as u64);
            fold_varbinds(h, &b.var)
        }
        SnmpPdu::TrapV1(t) => {
            let mut h = mix(h, 4);
            h = fold_oid(h, &t.enterprise)?;
            let NetworkAddress::IPv4(ip) = t.agent_addr;
            h = fold_bytes(h, &ip.octets());
            h = mix(h, t.generic_trap.0 as u64);
            h = mix(h, t.specific_trap as u64);
            h = mix(h, t.timestamp as u64);
            fold_varbinds(h, &t.var)
        }
    }
}

fn fold_packet(h: u64, pkt: &SnmpGenericMessage<'_>) -> Option<u64> {
    match pkt {
        SnmpGenericMessage::V1(m) => {
            let h = mix(h, 0);
            let h = fold_len_bytes(h, m.community.as_bytes());
            fold_pdu(h, &m.pdu)
        }
        SnmpGenericMessage::V2(m) => {
            let h = mix(h, 1);
            let h = fold_len_bytes(h, m.community.as_bytes());
            fold_pdu(h, &m.pdu)
        }
        SnmpGenericMessage::V3(m) => {
            let mut h = mix(h, 3);
            h = mix(h, m.header_data.msg_id as u64);
            h = mix(h, m.header_data.msg_max_size as u64);
            h = mix(h, m.header_data.msg_flags as u64);
            h = mix(h, m.header_data.msg_security_model.0 as u64);
            match &m.security_params {
                SecurityParameters::USM(u) => {
                    h = mix(h, 3);
                    h = fold_len_bytes(h, u.msg_authoritative_engine_id);
                    h = mix(h, u.msg_authoritative_engine_boots as u64);
                    h = mix(h, u.msg_authoritative_engine_time as u64);
                    h = fold_len_bytes(h, u.msg_user_name.as_bytes());
                    h = fold_len_bytes(h, u.msg_authentication_parameters);
                    h = fold_len_bytes(h, u.msg_privacy_parameters);
                }
                SecurityParameters::Raw(raw) => {
                    h = mix(h, 0);
                    h = fold_len_bytes(h, raw);
                }
            }
            match &m.data {
                ScopedPduData::Plaintext(sp) => {
                    h = mix(h, 1);
                    h = fold_len_bytes(h, sp.ctx_engine_id);
                    h = fold_len_bytes(h, sp.ctx_engine_name);
                    fold_pdu(h, &sp.data)
                }
                ScopedPduData::Encrypted(enc) => {
                    h = mix(h, 2);
                    Some(fold_len_bytes(h, enc))
                }
            }
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut count: u64 = 0;
    let mut h: u64 = FNV_OFFSET;

    while pos < n {
        if n - pos < 2 {
            return REJECTED;
        }
        let pkt_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pkt_len == 0 || n - pos < pkt_len {
            return REJECTED;
        }
        let msg = &data[pos..pos + pkt_len];
        pos += pkt_len;

        let (rem, pkt) = match parse_snmp_generic_message(msg) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        if !rem.is_empty() {
            return REJECTED;
        }
        h = match fold_packet(h, &pkt) {
            Some(next) => next,
            None => return REJECTED,
        };
        count += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    mix(h, count)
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
