use coap_lite::{MessageType, Packet};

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
fn msg_type_u8(t: MessageType) -> u8 {
    match t {
        MessageType::Confirmable => 0,
        MessageType::NonConfirmable => 1,
        MessageType::Acknowledgement => 2,
        MessageType::Reset => 3,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }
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
        let pkt_bytes = &data[pos..pos + pkt_len];
        pos += pkt_len;

        let pkt = match Packet::from_bytes(pkt_bytes) {
            Ok(p) => p,
            Err(_) => return REJECTED,
        };
        let ver = pkt.header.get_version();
        if ver != 1 {
            return REJECTED;
        }

        h = mix(h, ver as u64);
        h = mix(h, msg_type_u8(pkt.header.get_type()) as u64);
        h = mix(h, u8::from(pkt.header.code) as u64);
        h = mix(h, pkt.header.message_id as u64);

        let tok = pkt.get_token();
        h = mix(h, tok.len() as u64);
        h = fold_bytes(h, tok);

        let mut opt_count: u64 = 0;
        for (opt_num, list) in pkt.options() {
            let num: u64 = (*opt_num) as u64;
            for val in list {
                opt_count += 1;
                h = mix(h, num);
                h = mix(h, val.len() as u64);
                h = fold_bytes(h, val.as_slice());
            }
        }
        h = mix(h, opt_count);

        h = mix(h, pkt.payload.len() as u64);
        h = fold_bytes(h, pkt.payload.as_slice());

        if (count & 3) == 0 {
            let wire = match pkt.to_bytes() {
                Ok(w) => w,
                Err(_) => return REJECTED,
            };
            h = mix(h, wire.len() as u64);
            h = fold_bytes(h, wire.as_slice());
        }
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
