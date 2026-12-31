use std::str::FromStr;

use multiaddr::{Multiaddr, Protocol};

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
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> u64 {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as u64
}

#[inline(always)]
fn read_u16_le(data: &[u8], at: usize) -> usize {
    u16::from_le_bytes([data[at], data[at + 1]]) as usize
}

#[inline(always)]
fn proto_code(p: &Protocol<'_>) -> u32 {
    match p {
        Protocol::Ip4(_) => 4,
        Protocol::Ip6(_) => 41,
        Protocol::Tcp(_) => 6,
        Protocol::Udp(_) => 273,
        Protocol::Dccp(_) => 33,
        Protocol::Sctp(_) => 132,
        Protocol::Memory(_) => 777,
        Protocol::Ipcidr(_) => 43,
        Protocol::Dns(_) => 53,
        Protocol::Dns4(_) => 54,
        Protocol::Dns6(_) => 55,
        Protocol::Dnsaddr(_) => 56,
        Protocol::Unix(_) => 400,
        Protocol::Ip6zone(_) => 42,
        Protocol::Sni(_) => 449,
        Protocol::HttpPath(_) => 481,
        Protocol::Ws(s) => if s.as_ref() == "/" { 477 } else { 4770 },
        Protocol::Wss(s) => if s.as_ref() == "/" { 478 } else { 4780 },
        Protocol::P2p(_) => 421,
        Protocol::Certhash(_) => 466,
        Protocol::Onion(_, _) => 444,
        Protocol::Onion3(_) => 445,
        Protocol::Garlic64(_) => 446,
        Protocol::Garlic32(_) => 447,
        Protocol::Http => 480,
        Protocol::Https => 443,
        Protocol::Tls => 448,
        Protocol::Noise => 454,
        Protocol::Quic => 460,
        Protocol::QuicV1 => 461,
        Protocol::WebTransport => 465,
        Protocol::Udt => 301,
        Protocol::Utp => 302,
        Protocol::WebRTCDirect => 280,
        Protocol::WebRTC => 281,
        Protocol::P2pCircuit => 290,
        Protocol::P2pWebRtcDirect => 276,
        Protocol::P2pWebRtcStar => 275,
        Protocol::P2pWebSocketStar => 479,
        Protocol::P2pStardust => 277,
        _ => 0,
    }
}

#[inline(always)]
fn fold_protocol(h: u64, p: &Protocol<'_>) -> u64 {
    match p {
        Protocol::Ip4(a) => fold_bytes(mix(h, 4), &a.octets()),
        Protocol::Ip6(a) => fold_bytes(mix(h, 41), &a.octets()),
        Protocol::Tcp(port) => mix(mix(h, 6), *port as u64),
        Protocol::Udp(port) => mix(mix(h, 273), *port as u64),
        Protocol::Dccp(port) => mix(mix(h, 33), *port as u64),
        Protocol::Sctp(port) => mix(mix(h, 132), *port as u64),
        Protocol::Memory(port) => mix(mix(h, 777), *port),
        Protocol::Ipcidr(mask) => mix(mix(h, 43), *mask as u64),
        Protocol::Dns(s) => fold_len_bytes(mix(h, 53), s.as_bytes()),
        Protocol::Dns4(s) => fold_len_bytes(mix(h, 54), s.as_bytes()),
        Protocol::Dns6(s) => fold_len_bytes(mix(h, 55), s.as_bytes()),
        Protocol::Dnsaddr(s) => fold_len_bytes(mix(h, 56), s.as_bytes()),
        Protocol::Unix(s) => fold_len_bytes(mix(h, 400), s.as_bytes()),
        Protocol::Ip6zone(s) => fold_len_bytes(mix(h, 42), s.as_bytes()),
        Protocol::Sni(s) => fold_len_bytes(mix(h, 449), s.as_bytes()),
        Protocol::HttpPath(s) => fold_len_bytes(mix(h, 481), s.as_bytes()),
        Protocol::Ws(s) => {
            if s.as_ref() == "/" {
                mix(h, 477)
            } else {
                fold_len_bytes(mix(h, 4770), s.as_bytes())
            }
        }
        Protocol::Wss(s) => {
            if s.as_ref() == "/" {
                mix(h, 478)
            } else {
                fold_len_bytes(mix(h, 4780), s.as_bytes())
            }
        }
        Protocol::P2p(pid) => fold_len_bytes(mix(h, 421), &pid.to_bytes()),
        Protocol::Certhash(mh) => fold_len_bytes(mix(h, 466), &mh.to_bytes()),
        Protocol::Onion(addr, port) => mix(fold_bytes(mix(h, 444), addr.as_ref()), *port as u64),
        Protocol::Onion3(o) => mix(fold_bytes(mix(h, 445), o.hash()), o.port() as u64),
        Protocol::Garlic64(b) => fold_len_bytes(mix(h, 446), b.as_ref()),
        Protocol::Garlic32(b) => fold_len_bytes(mix(h, 447), b.as_ref()),
        Protocol::Http => mix(h, 480),
        Protocol::Https => mix(h, 443),
        Protocol::Tls => mix(h, 448),
        Protocol::Noise => mix(h, 454),
        Protocol::Quic => mix(h, 460),
        Protocol::QuicV1 => mix(h, 461),
        Protocol::WebTransport => mix(h, 465),
        Protocol::Udt => mix(h, 301),
        Protocol::Utp => mix(h, 302),
        Protocol::WebRTCDirect => mix(h, 280),
        Protocol::WebRTC => mix(h, 281),
        Protocol::P2pCircuit => mix(h, 290),
        Protocol::P2pWebRtcDirect => mix(h, 276),
        Protocol::P2pWebRtcStar => mix(h, 275),
        Protocol::P2pWebSocketStar => mix(h, 479),
        Protocol::P2pStardust => mix(h, 277),
        _ => REJECTED,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 20 || &data[0..4] != b"MA19" {
        return REJECTED;
    }
    let valid_count = read_u32_le(data, 4);
    let bad_text_count = read_u32_le(data, 8);
    let bad_bin_count = read_u32_le(data, 12);
    if valid_count == 0 {
        return REJECTED;
    }

    let mut pos: usize = 20;
    let mut h: u64 = FNV_OFFSET;

    // Section 1: Valid multiaddr records
    for _ in 0..valid_count {
        if pos + 2 > n {
            return REJECTED;
        }
        let t_len = read_u16_le(data, pos);
        pos += 2;
        if pos + t_len + 2 > n {
            return REJECTED;
        }
        let t_bytes = &data[pos..pos + t_len];
        pos += t_len;

        let s_len = read_u16_le(data, pos);
        pos += 2;
        if pos + s_len + 2 > n {
            return REJECTED;
        }
        let s_bytes = &data[pos..pos + s_len];
        pos += s_len;

        let push_port = read_u16_le(data, pos) as u16;
        pos += 2;

        // 1. Parse text -> canonical binary wire bytes
        let t_str = match std::str::from_utf8(t_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let ma = match Multiaddr::from_str(t_str) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };
        h = mix(h, 0x11);
        h = fold_len_bytes(h, ma.as_ref());

        // 2. Re-decode / strictly validate binary wire bytes
        let mut ma2 = match Multiaddr::try_from(ma.to_vec()) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };

        // 3. Iterate all protocols from wire bytes and fold exact multicodec IDs + payloads
        let mut proto_cnt: u64 = 0;
        for p in ma2.iter() {
            proto_cnt += 1;
            h = fold_protocol(h, &p);
        }
        h = mix(h, proto_cnt);

        // 4. Format back to canonical human-readable string
        let formatted = ma2.to_string();
        h = fold_len_bytes(h, formatted.as_bytes());

        // 5. Parse suffix & check ends_with
        let s_str = match std::str::from_utf8(s_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let suf = match Multiaddr::from_str(s_str) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };
        let ew = ma2.ends_with(&suf);
        h = mix(h, if ew { 1 } else { 0 });

        // 6. Encapsulate `with(Tcp(push_port))` then decapsulate `pop()` twice
        let orig_len = ma2.len();
        ma2 = ma2.with(Protocol::Tcp(push_port));
        h = mix(h, ma2.len() as u64);
        match ma2.pop() {
            Some(Protocol::Tcp(got_port)) => {
                if got_port != push_port || ma2.len() != orig_len {
                    return REJECTED;
                }
                h = mix(h, got_port as u64);
            }
            _ => return REJECTED,
        }
        match ma2.pop() {
            Some(p) => {
                let code = proto_code(&p);
                if code == 0 {
                    return REJECTED;
                }
                h = mix(h, code as u64);
                h = mix(h, ma2.len() as u64);
            }
            None => return REJECTED,
        }
    }

    // Section 2: Malformed text records (must ALL be rejected)
    for _ in 0..bad_text_count {
        if pos + 2 > n {
            return REJECTED;
        }
        let t_len = read_u16_le(data, pos);
        pos += 2;
        if pos + t_len > n {
            return REJECTED;
        }
        let t_bytes = &data[pos..pos + t_len];
        pos += t_len;

        let t_str = match std::str::from_utf8(t_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        match Multiaddr::from_str(t_str) {
            Ok(_) => return REJECTED,
            Err(_) => {
                h = mix(h, 0xE1);
                h = mix(h, t_len as u64);
            }
        }
    }

    // Section 3: Malformed binary wire records (must ALL be rejected)
    for _ in 0..bad_bin_count {
        if pos + 2 > n {
            return REJECTED;
        }
        let b_len = read_u16_le(data, pos);
        pos += 2;
        if pos + b_len > n {
            return REJECTED;
        }
        let b_bytes = &data[pos..pos + b_len];
        pos += b_len;

        match Multiaddr::try_from(b_bytes.to_vec()) {
            Ok(_) => return REJECTED,
            Err(_) => {
                h = mix(h, 0xE2);
                h = mix(h, b_len as u64);
            }
        }
    }

    if pos != n {
        return REJECTED;
    }

    h = mix(h, valid_count);
    h = mix(h, bad_text_count);
    h = mix(h, bad_bin_count);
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
