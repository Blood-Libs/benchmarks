use core::net::SocketAddr;

use stun_types::attribute::{
    AlternateServer, ErrorCode, Fingerprint, MappedSocketAddr, Nonce, Realm, Software,
    UnknownAttributes, Username, XorMappedAddress, XorSocketAddr,
};
use stun_types::message::{Message, MessageClass, MessageHeader};
use stun_types::prelude::*;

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
fn fold_addr(h0: u64, addr: SocketAddr) -> u64 {
    match addr {
        SocketAddr::V4(v4) => {
            let mut h = mix(h0, 4);
            h = mix(h, v4.port() as u64);
            fold_bytes(h, &v4.ip().octets())
        }
        SocketAddr::V6(v6) => {
            let mut h = mix(h0, 6);
            h = mix(h, v6.port() as u64);
            fold_bytes(h, &v6.ip().octets())
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut msg_count: u64 = 0;
    let mut h: u64 = FNV_OFFSET;

    while pos < n {
        if n - pos < 2 {
            return REJECTED;
        }
        let msg_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if msg_len < MessageHeader::LENGTH || n - pos < msg_len {
            return REJECTED;
        }
        let msg = &data[pos..pos + msg_len];
        pos += msg_len;

        let hdr = match MessageHeader::from_bytes(msg) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let body_len = hdr.data_length() as usize;
        if (body_len & 3) != 0 || MessageHeader::LENGTH + body_len != msg_len {
            return REJECTED;
        }

        // Message::from_bytes parses all TLV attributes and verifies FINGERPRINT CRC-32.
        let parsed = match Message::from_bytes(msg) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };

        let cls_u8: u64 = match parsed.class() {
            MessageClass::Request => 0,
            MessageClass::Indication => 1,
            MessageClass::Success => 2,
            MessageClass::Error => 3,
        };
        let tid = parsed.transaction_id();
        let tid_be = u128::from(tid).to_be_bytes();

        h = mix(h, cls_u8);
        h = mix(h, parsed.method().value() as u64);
        h = fold_bytes(h, &tid_be[4..16]);

        let mut attr_count: u64 = 0;
        let mut saw_fp = false;

        for (_offset, raw) in parsed.iter_attributes() {
            let atype = raw.get_type().value();
            h = mix(h, atype as u64);
            let val: &[u8] = &raw.value;

            match atype {
                0x0001 => {
                    let Ok(a) = MappedSocketAddr::from_raw(&raw) else {
                        return REJECTED;
                    };
                    h = fold_addr(h, a.addr());
                }
                0x8023 => {
                    let Ok(a) = AlternateServer::try_from(&raw) else {
                        return REJECTED;
                    };
                    h = fold_addr(h, a.server());
                }
                0x0020 => {
                    let Ok(a) = XorMappedAddress::try_from(&raw) else {
                        return REJECTED;
                    };
                    h = fold_addr(h, a.addr(tid));
                }
                0x0012 | 0x0016 => {
                    let Ok(a) = XorSocketAddr::from_raw(&raw) else {
                        return REJECTED;
                    };
                    h = fold_addr(h, a.addr(tid));
                }
                0x0006 => {
                    let Ok(a) = Username::try_from(&raw) else {
                        return REJECTED;
                    };
                    let b = a.username().as_bytes();
                    h = mix(h, b.len() as u64);
                    h = fold_bytes(h, b);
                }
                0x0014 => {
                    let Ok(a) = Realm::try_from(&raw) else {
                        return REJECTED;
                    };
                    let b = a.realm().as_bytes();
                    h = mix(h, b.len() as u64);
                    h = fold_bytes(h, b);
                }
                0x0015 => {
                    let Ok(a) = Nonce::try_from(&raw) else {
                        return REJECTED;
                    };
                    let b = a.nonce().as_bytes();
                    h = mix(h, b.len() as u64);
                    h = fold_bytes(h, b);
                }
                0x8022 => {
                    let Ok(a) = Software::try_from(&raw) else {
                        return REJECTED;
                    };
                    let b = a.software().as_bytes();
                    h = mix(h, b.len() as u64);
                    h = fold_bytes(h, b);
                }
                0x0009 => {
                    let Ok(ec) = ErrorCode::try_from(&raw) else {
                        return REJECTED;
                    };
                    let rb = ec.reason().as_bytes();
                    h = mix(h, ec.code() as u64);
                    h = mix(h, rb.len() as u64);
                    h = fold_bytes(h, rb);
                }
                0x000A => {
                    if UnknownAttributes::try_from(&raw).is_err() {
                        return REJECTED;
                    }
                    let cnt = (val.len() / 2) as u64;
                    h = mix(h, cnt);
                    for chunk in val.chunks_exact(2) {
                        h = mix(h, u16::from_be_bytes([chunk[0], chunk[1]]) as u64);
                    }
                }
                0x000C => {
                    if val.len() != 4 {
                        return REJECTED;
                    }
                    let ch = u16::from_be_bytes([val[0], val[1]]);
                    if !(0x4000..=0x7FFF).contains(&ch) {
                        return REJECTED;
                    }
                    h = mix(h, ch as u64);
                }
                0x000D | 0x0024 => {
                    if val.len() != 4 {
                        return REJECTED;
                    }
                    let v = u32::from_be_bytes([val[0], val[1], val[2], val[3]]);
                    h = mix(h, v as u64);
                }
                0x0013 => {
                    h = mix(h, val.len() as u64);
                    h = fold_bytes(h, val);
                }
                0x0018 => {
                    if val.len() != 1 {
                        return REJECTED;
                    }
                    h = mix(h, u64::from((val[0] & 0x80) != 0));
                }
                0x0019 => {
                    if val.len() != 4 {
                        return REJECTED;
                    }
                    h = mix(h, val[0] as u64);
                }
                0x001A | 0x0025 => {
                    if !val.is_empty() {
                        return REJECTED;
                    }
                    h = mix(h, 1);
                }
                0x0022 | 0x8029 | 0x802A => {
                    if val.len() != 8 {
                        return REJECTED;
                    }
                    let v = u64::from_be_bytes([
                        val[0], val[1], val[2], val[3], val[4], val[5], val[6], val[7],
                    ]);
                    h = mix(h, v);
                }
                0x8028 => {
                    let Ok(fp) = Fingerprint::try_from(&raw) else {
                        return REJECTED;
                    };
                    saw_fp = true;
                    let crc32 = u32::from_be_bytes(*fp.fingerprint());
                    h = mix(h, crc32 as u64);
                }
                _ => return REJECTED,
            }
            attr_count += 1;
        }

        if !saw_fp {
            return REJECTED;
        }
        h = mix(h, attr_count);
        msg_count += 1;
    }

    if msg_count == 0 {
        return REJECTED;
    }
    mix(h, msg_count)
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
