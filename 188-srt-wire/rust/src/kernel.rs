use std::io::Cursor;
use std::net::IpAddr;

use srt_protocol::packet::{
    Acknowledgement, ControlTypes, HandshakeControlInfo, HandshakeVsInfo, Packet,
    SrtControlPacket,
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
fn fold_opt_u32(h: u64, opt: Option<u32>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v as u64),
        None => mix(h, 0),
    }
}

fn fold_handshake(mut h: u64, hs: HandshakeControlInfo) -> u64 {
    h = mix(h, 10);
    h = mix(h, hs.info.version() as u64);
    h = mix(h, hs.init_seq_num.as_raw() as u64);
    h = mix(h, hs.max_packet_size.0);
    h = mix(h, hs.max_flow_size.0);
    h = mix(h, (i32::from(hs.shake_type) as u32) as u64);
    h = mix(h, hs.socket_id.0 as u64);
    h = mix(h, (hs.syn_cookie as u32) as u64);

    match hs.peer_addr {
        IpAddr::V4(v4) => {
            h = mix(h, 4);
            h = fold_bytes(h, &v4.octets());
        }
        IpAddr::V6(v6) => {
            h = mix(h, 6);
            h = fold_bytes(h, &v6.octets());
        }
    }

    match hs.info {
        HandshakeVsInfo::V4(sock_type) => {
            h = mix(h, 4);
            h = mix(h, sock_type as u16 as u64);
        }
        HandshakeVsInfo::V5(v5) => {
            h = mix(h, 5);
            h = mix(h, v5.key_size.as_raw() as u64);

            match v5.ext_hs {
                Some(SrtControlPacket::HandshakeRequest(ext)) => {
                    h = mix(h, 1);
                    h = mix(h, ext.version.to_u32() as u64);
                    h = mix(h, (ext.flags.bits() & 0xFF) as u64);
                    // Bytes 8..10 (Receiver TSBPD Delay) = srt-protocol `send_latency`
                    // Bytes 10..12 (Sender TSBPD Delay)  = srt-protocol `recv_latency`
                    h = mix(h, ext.send_latency.as_millis() as u64);
                    h = mix(h, ext.recv_latency.as_millis() as u64);
                }
                Some(SrtControlPacket::HandshakeResponse(ext)) => {
                    h = mix(h, 2);
                    h = mix(h, ext.version.to_u32() as u64);
                    h = mix(h, (ext.flags.bits() & 0xFF) as u64);
                    h = mix(h, ext.send_latency.as_millis() as u64);
                    h = mix(h, ext.recv_latency.as_millis() as u64);
                }
                _ => {
                    h = mix(h, 0);
                }
            }

            match v5.ext_km {
                Some(SrtControlPacket::KeyRefreshRequest(km)) => {
                    h = mix(h, 3);
                    h = mix(h, km.pt as u8 as u64);
                    h = mix(h, km.key_flags.bits() as u64);
                    h = mix(h, km.keki as u64);
                    h = mix(h, km.cipher as u8 as u64);
                    h = mix(h, km.auth as u8 as u64);
                    h = mix(h, km.salt.len() as u64);
                    h = fold_bytes(h, &km.salt);
                    h = mix(h, km.wrapped_keys.len() as u64);
                    h = fold_bytes(h, &km.wrapped_keys);
                }
                Some(SrtControlPacket::KeyRefreshResponse(km)) => {
                    h = mix(h, 4);
                    h = mix(h, km.pt as u8 as u64);
                    h = mix(h, km.key_flags.bits() as u64);
                    h = mix(h, km.keki as u64);
                    h = mix(h, km.cipher as u8 as u64);
                    h = mix(h, km.auth as u8 as u64);
                    h = mix(h, km.salt.len() as u64);
                    h = fold_bytes(h, &km.salt);
                    h = mix(h, km.wrapped_keys.len() as u64);
                    h = fold_bytes(h, &km.wrapped_keys);
                }
                _ => {
                    h = mix(h, 0);
                }
            }

            match v5.sid {
                Some(ref sid) if !sid.is_empty() => {
                    let sb = sid.as_bytes();
                    h = mix(h, 5);
                    h = mix(h, sb.len() as u64);
                    h = fold_bytes(h, sb);
                }
                _ => {
                    h = mix(h, 0);
                }
            }
        }
    }

    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut data_count: u64 = 0;
    let mut hs_count: u64 = 0;
    let mut ack_count: u64 = 0;
    let mut nak_count: u64 = 0;
    let mut ctrl_count: u64 = 0;

    while pos < n {
        if n - pos < 2 {
            return REJECTED;
        }
        let plen = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if plen < 16 || plen > n - pos {
            return REJECTED;
        }
        let pkt_bytes = &data[pos..pos + plen];
        pos += plen;

        h = mix(h, plen as u64);
        let mut cursor = Cursor::new(pkt_bytes);
        let pkt = match Packet::parse(&mut cursor, false) {
            Ok(p) => p,
            Err(_) => return REJECTED,
        };

        match pkt {
            Packet::Data(d) => {
                h = mix(h, 1);
                h = mix(h, d.seq_number.as_raw() as u64);
                h = mix(h, (d.message_loc.bits() >> 6) as u64);
                h = mix(h, if d.in_order_delivery { 1 } else { 0 });
                h = mix(h, ((d.encryption as u8) >> 3) as u64);
                h = mix(h, if d.retransmitted { 1 } else { 0 });
                h = mix(h, d.message_number.as_raw() as u64);
                h = mix(h, d.timestamp.as_micros() as u64);
                h = mix(h, d.dest_sockid.0 as u64);
                h = mix(h, d.payload.len() as u64);
                h = fold_bytes(h, &d.payload);
                data_count += 1;
            }
            Packet::Control(c) => {
                h = mix(h, 2);
                h = mix(h, c.timestamp.as_micros() as u64);
                h = mix(h, c.dest_sockid.0 as u64);
                match c.control_type {
                    ControlTypes::Handshake(hs) => {
                        h = fold_handshake(h, hs);
                        hs_count += 1;
                    }
                    ControlTypes::KeepAlive => {
                        h = mix(h, 11);
                    }
                    ControlTypes::Ack(ack) => {
                        h = mix(h, 12);
                        match ack {
                            Acknowledgement::Lite(seq) => {
                                h = mix(h, 1);
                                h = mix(h, seq.as_raw() as u64);
                            }
                            Acknowledgement::Small(seq, stats) => {
                                h = mix(h, 2);
                                h = mix(h, seq.as_raw() as u64);
                                h = mix(h, (stats.rtt.mean().as_micros() as u32) as u64);
                                h = mix(h, (stats.rtt.variance().as_micros() as u32) as u64);
                                h = mix(h, stats.buffer_available as u64);
                                h = fold_opt_u32(h, stats.packet_receive_rate);
                                h = fold_opt_u32(h, stats.estimated_link_capacity);
                                h = fold_opt_u32(h, stats.data_receive_rate);
                            }
                            Acknowledgement::Full(seq, stats, full_ack_seq) => {
                                h = mix(h, 3);
                                h = mix(h, u32::from(full_ack_seq) as u64);
                                h = mix(h, seq.as_raw() as u64);
                                h = mix(h, (stats.rtt.mean().as_micros() as u32) as u64);
                                h = mix(h, (stats.rtt.variance().as_micros() as u32) as u64);
                                h = mix(h, stats.buffer_available as u64);
                                h = fold_opt_u32(h, stats.packet_receive_rate);
                                h = fold_opt_u32(h, stats.estimated_link_capacity);
                                h = fold_opt_u32(h, stats.data_receive_rate);
                            }
                        }
                        ack_count += 1;
                    }
                    ControlTypes::Nak(nak) => {
                        h = mix(h, 13);
                        let mut ecount: u64 = 0;
                        for (start, end) in nak.into_iter_decompressed_ranges() {
                            h = mix(h, start.as_raw() as u64);
                            h = mix(h, end.as_raw() as u64);
                            ecount += 1;
                        }
                        h = mix(h, ecount);
                        nak_count += 1;
                    }
                    ControlTypes::CongestionWarning => {
                        h = mix(h, 14);
                    }
                    ControlTypes::Shutdown => {
                        h = mix(h, 15);
                    }
                    ControlTypes::Ack2(ack_no) => {
                        h = mix(h, 16);
                        h = mix(h, u32::from(ack_no) as u64);
                    }
                    ControlTypes::DropRequest { msg_to_drop, range } => {
                        h = mix(h, 17);
                        h = mix(h, msg_to_drop.as_raw() as u64);
                        h = mix(h, range.start().as_raw() as u64);
                        h = mix(h, range.end().as_raw() as u64);
                    }
                    ControlTypes::PeerError(err) => {
                        h = mix(h, 18);
                        h = mix(h, err as u64);
                    }
                    ControlTypes::Srt(srt_pkt) => {
                        h = mix(h, 19);
                        h = mix(h, srt_pkt.type_id() as u64);
                    }
                }
                ctrl_count += 1;
            }
        }
    }

    let total = data_count + ctrl_count;
    if total == 0 {
        return REJECTED;
    }
    h = mix(h, data_count);
    h = mix(h, hs_count);
    h = mix(h, ack_count);
    h = mix(h, nak_count);
    h = mix(h, ctrl_count);
    h = mix(h, total);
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
