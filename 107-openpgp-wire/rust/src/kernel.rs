use std::io::{Cursor, Read};

use pgp::armor::{ArmorCrc24Status, BlockType, Dearmor, DearmorOptions};
use pgp::packet::{
    OpsVersionSpecific, Packet, PacketParser, PacketTrait, Subpacket, SubpacketData,
};
use pgp::types::KeyDetails;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_len_bytes(h: u64, bs: &[u8]) -> u64 {
    fold_bytes(mix(h, bs.len() as u64), bs)
}

fn armor_type_id(t: BlockType) -> u64 {
    match t {
        BlockType::PublicKey => 1,
        BlockType::PrivateKey => 2,
        BlockType::Message => 3,
        BlockType::Signature => 4,
        _ => 9,
    }
}

fn fold_key_details<K: KeyDetails>(mut h: u64, pk: &K) -> u64 {
    h = mix(h, u8::from(pk.version()) as u64);
    h = mix(h, pk.created_at().as_secs() as u64);
    h = mix(h, u8::from(pk.algorithm()) as u64);
    let fp = pk.fingerprint();
    let kid = pk.legacy_key_id();
    h = fold_len_bytes(h, fp.as_bytes());
    fold_bytes(h, kid.as_ref())
}

fn fold_subpackets(mut h: u64, sps: &[Subpacket]) -> u64 {
    h = mix(h, sps.len() as u64);
    for sp in sps {
        h = mix(h, sp.typ().as_u8(sp.is_critical) as u64);
        match &sp.data {
            SubpacketData::SignatureCreationTime(ts) => {
                h = mix(h, ts.as_secs() as u64);
            }
            SubpacketData::KeyExpirationTime(dur) => {
                h = mix(h, dur.as_secs().unwrap_or(0) as u64);
            }
            SubpacketData::IssuerKeyId(kid) => {
                h = fold_bytes(h, kid.as_ref());
            }
            SubpacketData::IssuerFingerprint(fp) => {
                h = fold_len_bytes(h, fp.as_bytes());
            }
            SubpacketData::KeyFlags(kf) => {
                let b0: u8 = (kf.certify() as u8)
                    | ((kf.sign() as u8) << 1)
                    | ((kf.encrypt_comms() as u8) << 2)
                    | ((kf.encrypt_storage() as u8) << 3)
                    | ((kf.shared() as u8) << 4)
                    | ((kf.authentication() as u8) << 5)
                    | ((kf.draft_decrypt_forwarded() as u8) << 6)
                    | ((kf.group() as u8) << 7);
                h = mix(h, b0 as u64);
            }
            SubpacketData::IsPrimary(b) => {
                h = mix(h, if *b { 1 } else { 0 });
            }
            SubpacketData::PreferredSymmetricAlgorithms(list) => {
                h = mix(h, list.len() as u64);
                for a in list {
                    h = mix(h, u8::from(*a) as u64);
                }
            }
            SubpacketData::PreferredHashAlgorithms(list) => {
                h = mix(h, list.len() as u64);
                for a in list {
                    h = mix(h, u8::from(*a) as u64);
                }
            }
            SubpacketData::PreferredCompressionAlgorithms(list) => {
                h = mix(h, list.len() as u64);
                for a in list {
                    h = mix(h, u8::from(*a) as u64);
                }
            }
            SubpacketData::Notation(n) => {
                h = mix(h, if n.readable { 1 } else { 0 });
                h = fold_len_bytes(h, n.name.as_ref());
                h = fold_len_bytes(h, n.value.as_ref());
            }
            SubpacketData::Features(f) => {
                let fb: Vec<u8> = f.into();
                h = fold_len_bytes(h, &fb);
            }
            _ => {}
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut block_count: u64 = 0;
    let mut pos: usize = 0;

    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let blen = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if blen == 0 || pos + blen > n {
            return REJECTED;
        }
        let raw_block = &data[pos..pos + blen];
        pos += blen;

        let mut dearmor = Dearmor::with_options(
            Cursor::new(raw_block),
            DearmorOptions::new().enable_crc24_check(),
        );
        let mut body = Vec::new();
        if dearmor.read_to_end(&mut body).is_err() {
            return REJECTED;
        }
        let Some(btype) = dearmor.typ else {
            return REJECTED;
        };
        let crc = match dearmor.crc24_status() {
            ArmorCrc24Status::CheckedOk { crc } => crc,
            _ => return REJECTED,
        };

        h = mix(h, armor_type_id(btype));
        h = mix(h, crc as u64);
        h = mix(h, body.len() as u64);

        let mut pkt_count: u64 = 0;
        for res in PacketParser::new(Cursor::new(body.as_slice())) {
            let pkt = match res {
                Ok(p) => p,
                Err(_) => return REJECTED,
            };
            pkt_count += 1;
            h = mix(h, u8::from(pkt.tag()) as u64);
            match &pkt {
                Packet::PublicKey(pk) => {
                    h = fold_key_details(h, pk);
                }
                Packet::PublicSubkey(pk) => {
                    h = fold_key_details(h, pk);
                }
                Packet::UserId(uid) => {
                    h = fold_len_bytes(h, uid.id());
                }
                Packet::Signature(sig) => {
                    let Some(cfg) = sig.config() else {
                        return REJECTED;
                    };
                    let Some(hp) = sig.signed_hash_value() else {
                        return REJECTED;
                    };
                    h = mix(h, u8::from(sig.version()) as u64);
                    h = mix(h, u8::from(cfg.typ) as u64);
                    h = mix(h, u8::from(cfg.pub_alg) as u64);
                    h = mix(h, u8::from(cfg.hash_alg) as u64);
                    h = fold_bytes(h, &hp);
                    h = fold_subpackets(h, &cfg.hashed_subpackets);
                    h = fold_subpackets(h, &cfg.unhashed_subpackets);
                }
                Packet::OnePassSignature(ops) => {
                    h = mix(h, ops.version() as u64);
                    h = mix(h, u8::from(ops.typ()) as u64);
                    h = mix(h, u8::from(ops.hash_algorithm()) as u64);
                    h = mix(h, u8::from(ops.public_key_algorithm()) as u64);
                    h = mix(h, if ops.is_nested() { 1 } else { 0 });
                    match ops.version_specific() {
                        OpsVersionSpecific::V3 { key_id } => {
                            h = fold_bytes(h, key_id.as_ref());
                        }
                        OpsVersionSpecific::V6 { fingerprint, .. } => {
                            h = fold_bytes(h, fingerprint);
                        }
                        OpsVersionSpecific::Unknown { .. } => {}
                    }
                }
                Packet::LiteralData(lit) => {
                    h = mix(h, if lit.is_binary() { 1 } else { 0 });
                    h = fold_len_bytes(h, lit.file_name().as_ref());
                    h = fold_len_bytes(h, lit.data());
                }
                _ => {}
            }
        }
        if pkt_count == 0 {
            return REJECTED;
        }
        h = mix(h, pkt_count);
        block_count += 1;
    }

    if block_count == 0 {
        return REJECTED;
    }
    mix(h, block_count)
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
