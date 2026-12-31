use bytes::BytesMut;
use mqttbytes::v4::{self, Packet, SubscribeReasonCode};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const MAX_PACKET_SIZE: usize = 1_048_576;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline]
fn fold_u8_slice(h: u64, bs: &[u8]) -> u64 {
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline]
fn b2u(b: bool) -> u64 {
    if b { 1 } else { 0 }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut stream = BytesMut::from(data);
    let mut h = FNV_OFFSET;
    let mut pkt_count: u64 = 0;

    while !stream.is_empty() {
        let pkt = match v4::read(&mut stream, MAX_PACKET_SIZE) {
            Ok(p) => p,
            Err(_) => return REJECTED,
        };
        pkt_count += 1;

        match pkt {
            Packet::Connect(c) => {
                h = mix(h, 1);
                h = mix(h, b2u(c.clean_session));
                h = mix(h, c.keep_alive as u64);
                h = fold_str(h, &c.client_id);
                match c.last_will {
                    Some(w) => {
                        h = mix(h, 1);
                        h = mix(h, w.qos as u8 as u64);
                        h = mix(h, b2u(w.retain));
                        h = fold_str(h, &w.topic);
                        h = fold_u8_slice(h, &w.message);
                    }
                    None => {
                        h = mix(h, 0);
                    }
                }
                match c.login {
                    Some(l) => {
                        if l.username.is_empty() || l.password.is_empty() {
                            return REJECTED;
                        }
                        h = mix(h, 1);
                        h = fold_str(h, &l.username);
                        h = fold_u8_slice(h, l.password.as_bytes());
                    }
                    None => {
                        h = mix(h, 0);
                    }
                }
            }
            Packet::ConnAck(ca) => {
                h = mix(h, 2);
                h = mix(h, b2u(ca.session_present));
                h = mix(h, ca.code as u8 as u64);
            }
            Packet::Publish(p) => {
                h = mix(h, 3);
                h = mix(h, b2u(p.dup));
                h = mix(h, p.qos as u8 as u64);
                h = mix(h, b2u(p.retain));
                h = mix(h, p.pkid as u64);
                h = fold_str(h, &p.topic);
                h = fold_u8_slice(h, &p.payload);
            }
            Packet::PubAck(pa) => {
                h = mix(mix(h, 4), pa.pkid as u64);
            }
            Packet::PubRec(pr) => {
                h = mix(mix(h, 5), pr.pkid as u64);
            }
            Packet::PubRel(pl) => {
                h = mix(mix(h, 6), pl.pkid as u64);
            }
            Packet::PubComp(pc) => {
                h = mix(mix(h, 7), pc.pkid as u64);
            }
            Packet::Subscribe(sub) => {
                h = mix(mix(h, 8), sub.pkid as u64);
                h = mix(h, sub.filters.len() as u64);
                for f in &sub.filters {
                    h = fold_str(h, &f.path);
                    h = mix(h, f.qos as u8 as u64);
                }
            }
            Packet::SubAck(sa) => {
                h = mix(mix(h, 9), sa.pkid as u64);
                h = mix(h, sa.return_codes.len() as u64);
                for rc in &sa.return_codes {
                    let code = match rc {
                        SubscribeReasonCode::Success(q) => *q as u8,
                        SubscribeReasonCode::Failure => 0x80u8,
                    };
                    h = mix(h, code as u64);
                }
            }
            Packet::Unsubscribe(unsub) => {
                h = mix(mix(h, 10), unsub.pkid as u64);
                h = mix(h, unsub.topics.len() as u64);
                for t in &unsub.topics {
                    h = fold_str(h, t);
                }
            }
            Packet::UnsubAck(ua) => {
                h = mix(mix(h, 11), ua.pkid as u64);
            }
            Packet::PingReq => {
                h = mix(h, 12);
            }
            Packet::PingResp => {
                h = mix(h, 13);
            }
            Packet::Disconnect => {
                h = mix(h, 14);
            }
        }
    }

    mix(h, pkt_count)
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
