use bendy::decoding::{Decoder, FromBencode};
use bendy::encoding::Encoder;
use bendy::value::Value;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const MAX_BENCODE_DEPTH: usize = 64;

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
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 5 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut pos = 0usize;
    let mut count: u64 = 0;
    let mut total_encoded: u64 = 0;

    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let blob_len = read_u32_le(data, pos);
        pos += 4;
        if blob_len == 0 || pos + blob_len > n {
            return REJECTED;
        }
        let blob = &data[pos..pos + blob_len];
        pos += blob_len;

        let mut decoder = Decoder::new(blob).with_max_depth(MAX_BENCODE_DEPTH);
        let obj = match decoder.next_object() {
            Ok(Some(o)) => o,
            _ => return REJECTED,
        };
        let val: Value<'_> = match Value::decode_bencode_object(obj) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        // Reject any trailing data after the root bencode value
        match decoder.next_object() {
            Ok(None) => {}
            _ => return REJECTED,
        }

        let mut encoder = Encoder::new().with_max_depth(MAX_BENCODE_DEPTH);
        if encoder.emit(&val).is_err() {
            return REJECTED;
        }
        let encoded = match encoder.get_output() {
            Ok(out) => out,
            Err(_) => return REJECTED,
        };
        if encoded.len() != blob_len {
            return REJECTED;
        }

        h = mix(h, encoded.len() as u64);
        h = fold_bytes(h, &encoded);
        count += 1;
        total_encoded += encoded.len() as u64;
    }

    if count == 0 {
        return REJECTED;
    }
    h = mix(h, count);
    mix(h, total_encoded)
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
