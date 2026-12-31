// Link critical-section's std implementation required by once_cell/critical-section in hickory-proto.
use critical_section as _;

use hickory_proto::op::Message;
use hickory_proto::serialize::binary::{BinEncodable, BinEncoder, NameEncoding};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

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

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut pkt_count: u64 = 0;
    let mut pos: usize = 0;
    let mut wire = Vec::with_capacity(512);

    while pos < n {
        if pos + 2 > n {
            return REJECTED;
        }
        let pkt_len = (data[pos] as usize) | ((data[pos + 1] as usize) << 8);
        pos += 2;
        if pkt_len == 0 || pos + pkt_len > n {
            return REJECTED;
        }
        let pkt = &data[pos..pos + pkt_len];
        pos += pkt_len;

        let msg = match Message::from_vec(pkt) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };

        let qdcount = msg.queries.len() as u64;
        let ancount = msg.answers.len() as u64;
        let nscount = msg.authorities.len() as u64;
        let arcount = msg.additionals.len() as u64 + if msg.edns.is_some() { 1 } else { 0 };

        h = mix(h, msg.metadata.id as u64);
        h = mix(h, u16::from(msg.metadata.response_code) as u64);
        h = mix(h, qdcount);
        h = mix(h, ancount);
        h = mix(h, nscount);
        h = mix(h, arcount);

        for q in &msg.queries {
            h = mix(h, u16::from(q.query_type) as u64);
            h = mix(h, u16::from(q.query_class) as u64);
        }
        for r in &msg.answers {
            h = mix(h, u16::from(r.record_type()) as u64);
            h = mix(h, r.ttl as u64);
        }
        for r in &msg.authorities {
            h = mix(h, u16::from(r.record_type()) as u64);
            h = mix(h, r.ttl as u64);
        }
        for r in &msg.additionals {
            h = mix(h, u16::from(r.record_type()) as u64);
            h = mix(h, r.ttl as u64);
        }

        wire.clear();
        {
            let mut encoder = BinEncoder::new(&mut wire);
            encoder.set_name_encoding(NameEncoding::Uncompressed);
            if msg.emit(&mut encoder).is_err() {
                return REJECTED;
            }
        }
        h = mix(h, wire.len() as u64);
        h = fold_bytes(h, &wire);

        pkt_count += 1;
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
