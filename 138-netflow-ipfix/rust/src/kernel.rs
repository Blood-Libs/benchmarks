use netflow_parser::variable_versions::field_value::{DurationValue, FieldValue};
use netflow_parser::variable_versions::ipfix::FlowSetBody as IpfixFlowSetBody;
use netflow_parser::variable_versions::ipfix::lookup::{IANAIPFixField, IPFixField};
use netflow_parser::variable_versions::v9::FlowSetBody as V9FlowSetBody;
use netflow_parser::{NetflowPacket, NetflowParser};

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
fn ipfix_field_id(f: &IPFixField) -> Option<u16> {
    match f {
        IPFixField::IANA(iana) => match iana {
            IANAIPFixField::OctetDeltaCount => Some(1),
            IANAIPFixField::PacketDeltaCount => Some(2),
            IANAIPFixField::ProtocolIdentifier => Some(4),
            IANAIPFixField::IpClassOfService => Some(5),
            IANAIPFixField::TcpControlBits => Some(6),
            IANAIPFixField::SourceTransportPort => Some(7),
            IANAIPFixField::SourceIpv4address => Some(8),
            IANAIPFixField::IngressInterface => Some(10),
            IANAIPFixField::DestinationTransportPort => Some(11),
            IANAIPFixField::DestinationIpv4address => Some(12),
            IANAIPFixField::EgressInterface => Some(14),
            IANAIPFixField::IpNextHopIpv4address => Some(15),
            IANAIPFixField::BgpSourceAsNumber => Some(16),
            IANAIPFixField::BgpDestinationAsNumber => Some(17),
            IANAIPFixField::SourceIpv6address => Some(27),
            IANAIPFixField::DestinationIpv6address => Some(28),
            IANAIPFixField::SourceMacaddress => Some(56),
            IANAIPFixField::PostDestinationMacaddress => Some(57),
            IANAIPFixField::IpNextHopIpv6address => Some(62),
            IANAIPFixField::FlowStartMilliseconds => Some(152),
            IANAIPFixField::FlowEndMilliseconds => Some(153),
            IANAIPFixField::Unknown(id) => Some(*id),
            _ => None,
        },
        IPFixField::Enterprise { field_number, .. } => Some(*field_number),
        _ => None,
    }
}

#[inline]
fn fold_field_value(h: u64, val: &FieldValue) -> Option<u64> {
    match val {
        FieldValue::DataNumber(dn) => Some(mix(h, dn.as_u64()?)),
        FieldValue::Ip4Addr(ip) => Some(mix(h, u32::from(*ip) as u64)),
        FieldValue::Ip6Addr(ip) => Some(fold_bytes(h, &ip.octets())),
        FieldValue::MacAddr(mac) => Some(fold_bytes(h, mac)),
        FieldValue::ProtocolType(p) => Some(mix(h, u8::from(*p) as u64)),
        FieldValue::TcpControlBits(bits, _) => Some(mix(h, u16::from(*bits) as u64)),
        FieldValue::Duration(DurationValue::Millis { value, .. }) => Some(mix(h, *value)),
        FieldValue::Duration(DurationValue::Seconds { value, .. }) => Some(mix(h, *value)),
        FieldValue::Vec(b) => Some(fold_bytes(h, b)),
        _ => None,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 2 {
        return REJECTED;
    }

    let mut parser = NetflowParser::default();
    let mut h = FNV_OFFSET;
    let mut pos = 0usize;
    let mut pkt_count = 0u64;
    let mut total_flows = 0u64;

    while pos < n {
        if n - pos < 2 {
            return REJECTED;
        }
        let pkt_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pkt_len < 2 || n - pos < pkt_len {
            return REJECTED;
        }
        let pkt = &data[pos..pos + pkt_len];
        pos += pkt_len;

        let res = parser.parse_bytes(pkt);
        if res.error.is_some() || res.packets.len() != 1 {
            return REJECTED;
        }

        match &res.packets[0] {
            NetflowPacket::V5(v5) => {
                let hdr = &v5.header;
                h = mix(h, 5);
                h = mix(h, hdr.count as u64);
                h = mix(h, hdr.sys_up_time as u64);
                h = mix(h, hdr.unix_secs as u64);
                h = mix(h, hdr.unix_nsecs as u64);
                h = mix(h, hdr.flow_sequence as u64);
                h = mix(h, hdr.engine_type as u64);
                h = mix(h, hdr.engine_id as u64);
                h = mix(h, hdr.sampling_interval as u64);

                for f in &v5.flowsets {
                    h = mix(h, u32::from(f.src_addr) as u64);
                    h = mix(h, u32::from(f.dst_addr) as u64);
                    h = mix(h, u32::from(f.next_hop) as u64);
                    h = mix(h, f.input as u64);
                    h = mix(h, f.output as u64);
                    h = mix(h, f.d_pkts as u64);
                    h = mix(h, f.d_octets as u64);
                    h = mix(h, f.first as u64);
                    h = mix(h, f.last as u64);
                    h = mix(h, f.src_port as u64);
                    h = mix(h, f.dst_port as u64);
                    h = mix(h, f.tcp_flags as u64);
                    h = mix(h, f.protocol_number as u64);
                    h = mix(h, f.tos as u64);
                    h = mix(h, f.src_as as u64);
                    h = mix(h, f.dst_as as u64);
                    h = mix(h, f.src_mask as u64);
                    h = mix(h, f.dst_mask as u64);
                    total_flows += 1;
                }
            }
            NetflowPacket::V9(v9) => {
                let hdr = &v9.header;
                h = mix(h, 9);
                h = mix(h, hdr.count as u64);
                h = mix(h, hdr.sys_up_time as u64);
                h = mix(h, hdr.unix_secs as u64);
                h = mix(h, hdr.sequence_number as u64);
                h = mix(h, hdr.source_id as u64);

                for fs in &v9.flowsets {
                    match &fs.body {
                        V9FlowSetBody::Template(_) => {
                            h = mix(h, 0);
                        }
                        V9FlowSetBody::Data(data) => {
                            h = mix(h, fs.header.flowset_id as u64);
                            for rec in &data.fields {
                                for (field, val) in rec {
                                    h = mix(h, u16::from(*field) as u64);
                                    let Some(nh) = fold_field_value(h, val) else {
                                        return REJECTED;
                                    };
                                    h = nh;
                                }
                                total_flows += 1;
                            }
                        }
                        _ => return REJECTED,
                    }
                }
            }
            NetflowPacket::IPFix(ipfix) => {
                let hdr = &ipfix.header;
                h = mix(h, 10);
                h = mix(h, hdr.length as u64);
                h = mix(h, hdr.export_time as u64);
                h = mix(h, hdr.sequence_number as u64);
                h = mix(h, hdr.observation_domain_id as u64);

                for fs in &ipfix.flowsets {
                    match &fs.body {
                        IpfixFlowSetBody::Template(_) | IpfixFlowSetBody::Templates(_) => {
                            h = mix(h, 2);
                        }
                        IpfixFlowSetBody::Data(data) => {
                            h = mix(h, fs.header.header_id as u64);
                            for rec in &data.fields {
                                for (field, val) in rec {
                                    let Some(fid) = ipfix_field_id(field) else {
                                        return REJECTED;
                                    };
                                    h = mix(h, fid as u64);
                                    let Some(nh) = fold_field_value(h, val) else {
                                        return REJECTED;
                                    };
                                    h = nh;
                                }
                                total_flows += 1;
                            }
                        }
                        _ => return REJECTED,
                    }
                }
            }
            _ => return REJECTED,
        }

        pkt_count += 1;
    }

    if pkt_count == 0 {
        return REJECTED;
    }
    h = mix(h, pkt_count);
    h = mix(h, total_flows);
    h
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
