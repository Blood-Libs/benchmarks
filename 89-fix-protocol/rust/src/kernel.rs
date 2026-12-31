use ironfix_tagvalue::{Decoder, FieldIndex};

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

#[inline]
fn fold_slice(h: u64, bs: &[u8]) -> u64 {
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline]
fn is_key_tag(tag: u32) -> bool {
    matches!(tag, 8 | 35 | 49 | 56 | 34 | 55 | 54 | 38 | 44)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut decoder = Decoder::new(data);
    let mut index = FieldIndex::with_capacity(64);
    let mut h = FNV_OFFSET;
    let mut msg_count: u64 = 0;
    let mut total_fields: u64 = 0;

    while !decoder.is_empty() {
        let msg = match decoder.decode_into(&mut index) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };
        let bs = match msg.begin_string() {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        h = fold_slice(h, bs.as_bytes());
        h = fold_slice(h, msg.msg_type().as_str().as_bytes());

        let mut field_count: u64 = 0;
        for field in msg.fields() {
            field_count += 1;
            h = mix(h, field.tag as u64);
            if is_key_tag(field.tag) {
                h = fold_slice(h, field.value);
            }
        }
        if field_count != msg.field_count() as u64 {
            return REJECTED;
        }

        h = mix(h, field_count);
        total_fields += field_count;
        msg_count += 1;
    }

    if msg_count == 0 {
        return REJECTED;
    }

    mix(mix(h, msg_count), total_fields)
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
