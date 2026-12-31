use std::io::Cursor;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use bgpkit_parser::models::capabilities::BgpCapabilityType;
use bgpkit_parser::models::{
    AsPath, AsPathSegment, AttributeValue, Attributes, Bgp4MpEnum, BgpMessage, BgpOpenMessage,
    CapabilityValue, Community, ExtendedCommunity, MrtMessage, MrtRecord, NetworkPrefix,
    NextHopAddress, ParamValue, TableDumpV2Message,
};
use bgpkit_parser::parser::mrt::parse_mrt_record;
use ipnet::IpNet;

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
fn fold_ipv4(h: u64, ip: Ipv4Addr) -> u64 {
    mix(h, u32::from(ip) as u64)
}

#[inline]
fn fold_ipv6(h: u64, ip: Ipv6Addr) -> u64 {
    let bits = u128::from(ip);
    let hi = (bits >> 64) as u64;
    let lo = bits as u64;
    mix(mix(h, hi), lo)
}

#[inline]
fn fold_ip(h: u64, ip: IpAddr) -> u64 {
    match ip {
        IpAddr::V4(v4) => fold_ipv4(mix(h, 4), v4),
        IpAddr::V6(v6) => fold_ipv6(mix(h, 6), v6),
    }
}

#[inline]
fn fold_prefix(h: u64, p: IpNet) -> u64 {
    match p {
        IpNet::V4(v4) => mix(fold_ipv4(mix(h, 4), v4.addr()), v4.prefix_len() as u64),
        IpNet::V6(v6) => mix(fold_ipv6(mix(h, 6), v6.addr()), v6.prefix_len() as u64),
    }
}

#[inline]
fn fold_nlri_prefix(h: u64, np: &NetworkPrefix) -> u64 {
    let acc = fold_prefix(h, np.prefix);
    let pid_mix = match np.path_id {
        Some(id) => (1u64 << 32) | (id as u64),
        None => 0u64,
    };
    mix(acc, pid_mix)
}

#[inline]
fn fold_next_hop(h: u64, nh: Option<NextHopAddress>) -> u64 {
    match nh {
        None => mix(h, 0),
        Some(NextHopAddress::Ipv4(v4)) => fold_ipv4(mix(h, 4), v4),
        Some(NextHopAddress::Ipv6(v6)) => fold_ipv6(mix(h, 16), v6),
        Some(NextHopAddress::Ipv6LinkLocal(g, ll)) => fold_ipv6(fold_ipv6(mix(h, 32), g), ll),
        Some(NextHopAddress::VpnIpv6(rd, g)) => {
            fold_ipv6(mix(mix(h, 24), u64::from_be_bytes(rd.0)), g)
        }
        Some(NextHopAddress::VpnIpv6LinkLocal(rd1, g, rd2, ll)) => fold_ipv6(
            mix(
                fold_ipv6(mix(mix(h, 48), u64::from_be_bytes(rd1.0)), g),
                u64::from_be_bytes(rd2.0),
            ),
            ll,
        ),
    }
}

#[inline]
fn community_to_u32(c: Community) -> u32 {
    match c {
        Community::NoExport => 0xFFFF_FF01,
        Community::NoAdvertise => 0xFFFF_FF02,
        Community::NoExportSubConfed => 0xFFFF_FF03,
        Community::Custom(asn, val) => ((asn.to_u32() & 0xFFFF) << 16) | (val as u32),
    }
}

#[inline]
fn ext_community_to_u64(ec: ExtendedCommunity) -> u64 {
    match ec {
        ExtendedCommunity::TransitiveTwoOctetAs(e) => {
            ((e.subtype as u64) << 48)
                | (((e.global_admin.to_u32() & 0xFFFF) as u64) << 32)
                | (u32::from_be_bytes(e.local_admin) as u64)
        }
        ExtendedCommunity::NonTransitiveTwoOctetAs(e) => {
            (0x40u64 << 56)
                | ((e.subtype as u64) << 48)
                | (((e.global_admin.to_u32() & 0xFFFF) as u64) << 32)
                | (u32::from_be_bytes(e.local_admin) as u64)
        }
        ExtendedCommunity::TransitiveIpv4Addr(e) => {
            (0x01u64 << 56)
                | ((e.subtype as u64) << 48)
                | ((u32::from(e.global_admin) as u64) << 16)
                | (u16::from_be_bytes(e.local_admin) as u64)
        }
        ExtendedCommunity::NonTransitiveIpv4Addr(e) => {
            (0x41u64 << 56)
                | ((e.subtype as u64) << 48)
                | ((u32::from(e.global_admin) as u64) << 16)
                | (u16::from_be_bytes(e.local_admin) as u64)
        }
        ExtendedCommunity::TransitiveFourOctetAs(e) => {
            (0x02u64 << 56)
                | ((e.subtype as u64) << 48)
                | ((e.global_admin.to_u32() as u64) << 16)
                | (u16::from_be_bytes(e.local_admin) as u64)
        }
        ExtendedCommunity::NonTransitiveFourOctetAs(e) => {
            (0x42u64 << 56)
                | ((e.subtype as u64) << 48)
                | ((e.global_admin.to_u32() as u64) << 16)
                | (u16::from_be_bytes(e.local_admin) as u64)
        }
        ExtendedCommunity::TransitiveOpaque(e) => {
            let mut b = [0u8; 8];
            b[0] = 0x03;
            b[1] = e.subtype;
            b[2..8].copy_from_slice(&e.value);
            u64::from_be_bytes(b)
        }
        ExtendedCommunity::NonTransitiveOpaque(e) => {
            let mut b = [0u8; 8];
            b[0] = 0x43;
            b[1] = e.subtype;
            b[2..8].copy_from_slice(&e.value);
            u64::from_be_bytes(b)
        }
        ExtendedCommunity::Raw(raw) => u64::from_be_bytes(raw),
        _ => 0u64,
    }
}

fn fold_as_path(mut h: u64, path: &AsPath) -> u64 {
    h = mix(h, path.segments.len() as u64);
    for seg in &path.segments {
        let (st, asns) = match seg {
            AsPathSegment::AsSet(v) => (1u64, v.as_slice()),
            AsPathSegment::AsSequence(v) => (2u64, v.as_slice()),
            AsPathSegment::ConfedSequence(v) => (3u64, v.as_slice()),
            AsPathSegment::ConfedSet(v) => (4u64, v.as_slice()),
        };
        h = mix(mix(h, st), asns.len() as u64);
        for asn in asns {
            h = mix(h, asn.to_u32() as u64);
        }
    }
    h
}

fn fold_attributes(mut h: u64, attrs: &Attributes) -> u64 {
    let iter = attrs.iter();
    h = mix(h, iter.len() as u64);
    for attr in iter {
        match attr {
            AttributeValue::Origin(o) => h = mix(mix(h, 1), (*o as u8) as u64),
            AttributeValue::AsPath(p) => h = fold_as_path(mix(h, 2), p),
            AttributeValue::NextHop(IpAddr::V4(v4)) => h = fold_ipv4(mix(h, 3), *v4),
            AttributeValue::NextHop(IpAddr::V6(v6)) => h = fold_ipv6(mix(h, 3), *v6),
            AttributeValue::MultiExitDiscriminator(med) => h = mix(mix(h, 4), *med as u64),
            AttributeValue::LocalPreference(lp) => h = mix(mix(h, 5), *lp as u64),
            AttributeValue::AtomicAggregate => h = mix(h, 6),
            AttributeValue::Aggregator { asn, id } => {
                h = fold_ipv4(mix(mix(h, 7), asn.to_u32() as u64), *id);
            }
            AttributeValue::Communities(cs) => {
                h = mix(mix(h, 8), cs.len() as u64);
                for &c in cs {
                    h = mix(h, community_to_u32(c) as u64);
                }
            }
            AttributeValue::OriginatorId(ip) => h = fold_ipv4(mix(h, 9), *ip),
            AttributeValue::Clusters(ids) => {
                h = mix(mix(h, 10), ids.len() as u64);
                for &id in ids {
                    h = mix(h, id as u64);
                }
            }
            AttributeValue::MpReachNlri(mp) => {
                h = mix(mix(mix(h, 14), (mp.afi as u16) as u64), (mp.safi as u8) as u64);
                h = fold_next_hop(h, mp.next_hop);
                h = mix(h, mp.prefixes.len() as u64);
                for p in &mp.prefixes {
                    h = fold_nlri_prefix(h, p);
                }
            }
            AttributeValue::MpUnreachNlri(mp) => {
                h = mix(mix(mix(h, 15), (mp.afi as u16) as u64), (mp.safi as u8) as u64);
                h = mix(h, mp.prefixes.len() as u64);
                for p in &mp.prefixes {
                    h = fold_nlri_prefix(h, p);
                }
            }
            AttributeValue::ExtendedCommunities(ecs) => {
                h = mix(mix(h, 16), ecs.len() as u64);
                for &ec in ecs {
                    h = mix(h, ext_community_to_u64(ec));
                }
            }
            AttributeValue::As4Path(p) => h = fold_as_path(mix(h, 17), p),
            AttributeValue::As4Aggregator { asn, id } => {
                h = fold_ipv4(mix(mix(h, 18), asn.to_u32() as u64), *id);
            }
            AttributeValue::LargeCommunities(lcs) => {
                h = mix(mix(h, 32), lcs.len() as u64);
                for lc in lcs {
                    h = mix(
                        mix(mix(h, lc.global_admin as u64), lc.local_data[0] as u64),
                        lc.local_data[1] as u64,
                    );
                }
            }
            AttributeValue::Unknown(raw)
            | AttributeValue::Raw(raw)
            | AttributeValue::Deprecated(raw) => {
                h = fold_bytes(mix(mix(h, 255), raw.code as u64), &raw.bytes);
            }
            _ => h = mix(h, attr.attr_code() as u64),
        }
    }
    h
}

fn fold_open_msg(mut h: u64, o: &BgpOpenMessage) -> u64 {
    h = mix(
        mix(mix(mix(h, 1), o.version as u64), o.asn.to_u32() as u64),
        o.hold_time as u64,
    );
    h = fold_ipv4(h, o.bgp_identifier);
    h = mix(h, o.opt_params.len() as u64);
    for param in &o.opt_params {
        match &param.param_value {
            ParamValue::Capacities(caps) => {
                h = mix(mix(h, 2), caps.len() as u64);
                for cap in caps {
                    match &cap.value {
                        CapabilityValue::MultiprotocolExtensions(mp) => {
                            h = mix(
                                mix(mix(h, 1), (mp.afi as u16) as u64),
                                (mp.safi as u8) as u64,
                            );
                        }
                        CapabilityValue::RouteRefresh(_) => h = mix(h, 2),
                        CapabilityValue::ExtendedNextHop(enh) => {
                            h = mix(mix(h, 5), enh.entries.len() as u64);
                            for e in &enh.entries {
                                h = mix(
                                    mix(
                                        mix(h, (e.nlri_afi as u16) as u64),
                                        (e.nlri_safi as u8) as u64,
                                    ),
                                    (e.nexthop_afi as u16) as u64,
                                );
                            }
                        }
                        CapabilityValue::BgpExtendedMessage(_) => h = mix(h, 6),
                        CapabilityValue::GracefulRestart(gr) => {
                            h = mix(
                                mix(
                                    mix(mix(h, 64), gr.restart_state as u64),
                                    gr.restart_time as u64,
                                ),
                                gr.address_families.len() as u64,
                            );
                            for af in &gr.address_families {
                                h = mix(
                                    mix(
                                        mix(h, (af.afi as u16) as u64),
                                        (af.safi as u8) as u64,
                                    ),
                                    af.forwarding_state as u64,
                                );
                            }
                        }
                        CapabilityValue::FourOctetAs(foa) => h = mix(mix(h, 65), foa.asn as u64),
                        CapabilityValue::AddPath(ap) => {
                            h = mix(mix(h, 69), ap.address_families.len() as u64);
                            for e in &ap.address_families {
                                h = mix(
                                    mix(
                                        mix(h, (e.afi as u16) as u64),
                                        (e.safi as u8) as u64,
                                    ),
                                    (e.send_receive as u8) as u64,
                                );
                            }
                        }
                        CapabilityValue::Raw(bytes)
                            if cap.ty == BgpCapabilityType::ENHANCED_ROUTE_REFRESH_CAPABILITY
                                && bytes.is_empty() =>
                        {
                            h = mix(h, 70);
                        }
                        CapabilityValue::Raw(bytes) => {
                            let code: u8 = cap.ty.into();
                            h = fold_bytes(mix(mix(h, 255), code as u64), bytes);
                        }
                        CapabilityValue::BgpRole(br) => {
                            let code: u8 = cap.ty.into();
                            h = fold_bytes(mix(mix(h, 255), code as u64), &[br.role as u8]);
                        }
                    }
                }
            }
            ParamValue::Raw(bytes) => {
                h = fold_bytes(mix(mix(h, 254), param.param_type as u64), bytes);
            }
        }
    }
    h
}

fn fold_bgp_message(h0: u64, msg: &BgpMessage) -> u64 {
    match msg {
        BgpMessage::Open(o) => fold_open_msg(h0, o),
        BgpMessage::Update(u) => {
            let mut h = mix(h0, 2);
            h = mix(h, u.withdrawn_prefixes.len() as u64);
            for p in &u.withdrawn_prefixes {
                h = fold_nlri_prefix(h, p);
            }
            h = fold_attributes(h, &u.attributes);
            h = mix(h, u.announced_prefixes.len() as u64);
            for p in &u.announced_prefixes {
                h = fold_nlri_prefix(h, p);
            }
            h
        }
        BgpMessage::Notification(n) => {
            let (code, subcode) = n.error.get_codes();
            let h = mix(mix(mix(h0, 3), code as u64), subcode as u64);
            fold_bytes(mix(h, n.data.len() as u64), &n.data)
        }
        BgpMessage::KeepAlive => mix(h0, 4),
        BgpMessage::RouteRefresh(rr) => {
            let h = mix(
                mix(mix(mix(h0, 5), rr.afi as u64), rr.subtype as u64),
                rr.safi as u64,
            );
            fold_bytes(h, &rr.data)
        }
    }
}

fn fold_mrt_record(mut h: u64, rec: &MrtRecord) -> Option<u64> {
    h = mix(h, rec.common_header.timestamp as u64);
    h = mix(h, rec.common_header.microsecond_timestamp.unwrap_or(0) as u64);
    h = mix(h, (rec.common_header.entry_type as u16) as u64);
    h = mix(h, rec.common_header.entry_subtype as u64);

    match &rec.message {
        MrtMessage::TableDumpV2Message(TableDumpV2Message::PeerIndexTable(pit)) => {
            h = fold_ipv4(mix(h, 0x101), pit.collector_bgp_id);
            let vn = pit.view_name.as_bytes();
            h = fold_bytes(mix(h, vn.len() as u64), vn);
            let count = pit.id_peer_map.len();
            h = mix(h, count as u64);
            // Iterate in deterministic wire peer-index order (0..count), never HashMap order.
            for id in 0..(count as u16) {
                let peer = pit.id_peer_map.get(&id)?;
                h = mix(h, peer.peer_type.bits() as u64);
                h = fold_ipv4(h, peer.peer_bgp_id);
                h = fold_ip(h, peer.peer_ip);
                h = mix(h, peer.peer_asn.to_u32() as u64);
            }
            Some(h)
        }
        MrtMessage::TableDumpV2Message(TableDumpV2Message::RibAfi(rib)) => {
            h = mix(mix(h, 0x102), rib.sequence_number as u64);
            h = fold_prefix(h, rib.prefix.prefix);
            h = mix(h, rib.rib_entries.len() as u64);
            for ent in &rib.rib_entries {
                h = mix(h, ent.peer_index as u64);
                h = mix(h, ent.originated_time as u64);
                let pid_mix = match ent.path_id {
                    Some(id) => (1u64 << 32) | (id as u64),
                    None => 0u64,
                };
                h = mix(h, pid_mix);
                h = fold_attributes(h, &ent.attributes);
            }
            Some(h)
        }
        MrtMessage::Bgp4Mp(Bgp4MpEnum::Message(mp)) => {
            h = mix(h, 0x201);
            h = mix(h, mp.peer_asn.to_u32() as u64);
            h = mix(h, mp.local_asn.to_u32() as u64);
            h = mix(h, mp.interface_index as u64);
            h = fold_ip(h, mp.peer_ip);
            h = fold_ip(h, mp.local_ip);
            Some(fold_bgp_message(h, &mp.bgp_message))
        }
        MrtMessage::Bgp4Mp(Bgp4MpEnum::StateChange(sc)) => {
            h = mix(h, 0x200);
            h = mix(
                mix(mix(h, sc.peer_asn.to_u32() as u64), sc.local_asn.to_u32() as u64),
                sc.interface_index as u64,
            );
            h = fold_ip(fold_ip(h, sc.peer_ip), sc.local_addr);
            Some(mix(
                mix(h, (sc.old_state as u16) as u64),
                (sc.new_state as u16) as u64,
            ))
        }
        _ => None,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let mut cursor = Cursor::new(data);
    let mut h: u64 = FNV_OFFSET;
    let mut count: u64 = 0;

    while (cursor.position() as usize) < data.len() {
        let rec = match parse_mrt_record(&mut cursor) {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };
        h = match fold_mrt_record(h, &rec) {
            Some(next) => next,
            None => return REJECTED,
        };
        count += 1;
    }

    if count == 0 || (cursor.position() as usize) != data.len() {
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
