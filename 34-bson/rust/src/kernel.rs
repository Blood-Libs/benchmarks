use bson::{Document, RawDocument};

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

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 5 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    let mut pos: usize = 0;

    while pos < n {
        if n - pos < 5 {
            return REJECTED;
        }
        let doc_len_i32 = i32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]);
        if doc_len_i32 < 5 {
            return REJECTED;
        }
        let doc_len = doc_len_i32 as usize;
        if doc_len > n - pos {
            return REJECTED;
        }
        let slice = &data[pos..pos + doc_len];

        // 1) Zero-copy RawDocument + 3 direct key queries
        let raw = match RawDocument::from_bytes(slice) {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };
        let seq = match raw.get_i32("seq") {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let name = match raw.get_str("name") {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let oid = match raw.get_object_id("_id") {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        h = mix(h, (seq as i64) as u64);
        let nb = name.as_bytes();
        h = fold_bytes(mix(h, nb.len() as u64), nb);
        let oid_b = oid.bytes();
        h = fold_bytes(h, &oid_b);

        // 2) Full Document decode + canonical BSON 1.1 re-encode
        let mut cursor = slice;
        let doc = match Document::from_reader(&mut cursor) {
            Ok(d) => d,
            Err(_) => return REJECTED,
        };
        if !cursor.is_empty() {
            return REJECTED;
        }
        let reencoded = match doc.to_vec() {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        if reencoded.as_slice() != slice {
            return REJECTED;
        }
        h = fold_bytes(mix(h, reencoded.len() as u64), &reencoded);

        pos += doc_len;
        doc_count += 1;
    }

    if doc_count == 0 {
        return REJECTED;
    }
    mix(h, doc_count)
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
