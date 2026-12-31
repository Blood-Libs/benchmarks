use etherparse::{LinkExtSlice, LinkSlice, NetSlice, SlicedPacket, TransportSlice};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_mac(h: u64, m: [u8; 6]) -> u64 {
    let v = ((m[0] as u64) << 40)
        | ((m[1] as u64) << 32)
        | ((m[2] as u64) << 24)
        | ((m[3] as u64) << 16)
        | ((m[4] as u64) << 8)
        | (m[5] as u64);
    mix(h, v)
}

#[inline(always)]
fn fold_ipv4(h: u64, a: [u8; 4]) -> u64 {
    let v = ((a[0] as u64) << 24)
        | ((a[1] as u64) << 16)
        | ((a[2] as u64) << 8)
        | (a[3] as u64);
    mix(h, v)
}

#[inline(always)]
fn fold_ipv6(h: u64, a: [u8; 16]) -> u64 {
    let hi = u64::from_be_bytes([a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]]);
    let lo = u64::from_be_bytes([a[8], a[9], a[10], a[11], a[12], a[13], a[14], a[15]]);
    mix(mix(h, hi), lo)
}

#[inline(always)]
fn fold_payload(h: u64, payload: &[u8]) -> u64 {
    let len = payload.len();
    let mut acc = mix(h, len as u64);
    if len > 0 {
        let first = payload[0] as u64;
        let mid = payload[len >> 1] as u64;
        let last = payload[len - 1] as u64;
        acc = mix(acc, (first << 16) | (mid << 8) | last);
    }
    acc
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut frame_count: u64 = 0;
    let mut pos: usize = 0;

    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let frame_len = u32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if frame_len == 0 || frame_len > n - pos {
            return REJECTED;
        }
        let frame = &data[pos..pos + frame_len];
        pos += frame_len;

        let pkt = match SlicedPacket::from_ethernet(frame) {
            Ok(p) => p,
            Err(_) => return REJECTED,
        };

        // Link layer (Ethernet II)
        let Some(LinkSlice::Ethernet2(eth)) = &pkt.link else {
            return REJECTED;
        };
        h = fold_mac(h, eth.destination());
        h = fold_mac(h, eth.source());
        h = mix(h, eth.ether_type().0 as u64);

        // VLAN tags
        h = mix(h, pkt.link_exts.len() as u64);
        for ext in &pkt.link_exts {
            if let LinkExtSlice::Vlan(v) = ext {
                h = mix(h, v.vlan_identifier().value() as u64);
                h = mix(h, v.ether_type().0 as u64);
            }
        }

        // Network layer
        match &pkt.net {
            Some(NetSlice::Ipv4(v4)) => {
                let hdr = v4.header();
                h = mix(h, 4u64);
                h = fold_ipv4(h, hdr.source());
                h = fold_ipv4(h, hdr.destination());
                h = mix(
                    h,
                    ((hdr.ttl() as u64) << 16)
                        | ((v4.payload_ip_number().0 as u64) << 8)
                        | (hdr.ihl() as u64),
                );
            }
            Some(NetSlice::Ipv6(v6)) => {
                let hdr = v6.header();
                h = mix(h, 6u64);
                h = fold_ipv6(h, hdr.source());
                h = fold_ipv6(h, hdr.destination());
                h = mix(
                    h,
                    ((hdr.hop_limit() as u64) << 16)
                        | ((v6.payload().ip_number.0 as u64) << 8)
                        | (hdr.next_header().0 as u64),
                );
            }
            Some(NetSlice::Arp(arp)) => {
                let sha = arp.sender_hw_addr();
                let spa = arp.sender_protocol_addr();
                let tpa = arp.target_protocol_addr();
                if sha.len() != 6 || spa.len() != 4 || tpa.len() != 4 {
                    return REJECTED;
                }
                h = mix(h, 2u64);
                h = mix(h, arp.operation().0 as u64);
                h = fold_mac(h, [sha[0], sha[1], sha[2], sha[3], sha[4], sha[5]]);
                h = fold_ipv4(h, [spa[0], spa[1], spa[2], spa[3]]);
                h = fold_ipv4(h, [tpa[0], tpa[1], tpa[2], tpa[3]]);
            }
            None => {
                h = mix(h, 0u64);
            }
        }

        // Transport layer + payload summary
        match &pkt.transport {
            Some(TransportSlice::Tcp(tcp)) => {
                let flags = ((tcp.ns() as u64) << 8)
                    | ((tcp.cwr() as u64) << 7)
                    | ((tcp.ece() as u64) << 6)
                    | ((tcp.urg() as u64) << 5)
                    | ((tcp.ack() as u64) << 4)
                    | ((tcp.psh() as u64) << 3)
                    | ((tcp.rst() as u64) << 2)
                    | ((tcp.syn() as u64) << 1)
                    | (tcp.fin() as u64);
                h = mix(h, 6u64);
                h = mix(
                    h,
                    ((tcp.source_port() as u64) << 16) | (tcp.destination_port() as u64),
                );
                h = mix(
                    h,
                    ((tcp.sequence_number() as u64) << 32) | (tcp.acknowledgment_number() as u64),
                );
                h = mix(
                    h,
                    (flags << 16)
                        | ((tcp.data_offset() as u64) << 8)
                        | (tcp.options().len() as u64),
                );
                h = fold_payload(h, tcp.payload());
            }
            Some(TransportSlice::Udp(udp)) => {
                h = mix(h, 17u64);
                h = mix(
                    h,
                    ((udp.source_port() as u64) << 16) | (udp.destination_port() as u64),
                );
                h = mix(
                    h,
                    ((udp.length() as u64) << 16) | (udp.checksum() as u64),
                );
                h = fold_payload(h, udp.payload());
            }
            Some(TransportSlice::Icmpv4(ic)) => {
                h = mix(h, 1u64);
                h = mix(
                    h,
                    ((ic.type_u8() as u64) << 24)
                        | ((ic.code_u8() as u64) << 16)
                        | (ic.checksum() as u64),
                );
                h = fold_payload(h, ic.payload());
            }
            Some(TransportSlice::Icmpv6(ic)) => {
                h = mix(h, 58u64);
                h = mix(
                    h,
                    ((ic.type_u8() as u64) << 24)
                        | ((ic.code_u8() as u64) << 16)
                        | (ic.checksum() as u64),
                );
                h = fold_payload(h, ic.payload());
            }
            Some(TransportSlice::Igmp(_)) | None => {
                h = mix(h, 0u64);
            }
        }

        frame_count += 1;
    }

    mix(h, frame_count)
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
