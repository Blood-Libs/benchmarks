use keyvalues_parser::Value;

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
fn hash_key_bytes(b: &[u8]) -> u64 {
    let h = mix(FNV_OFFSET, 0x4b);
    let h = mix(h, b.len() as u64);
    fold_bytes(h, b)
}

#[inline(always)]
fn hash_str_bytes(b: &[u8]) -> u64 {
    let h = mix(FNV_OFFSET, 1);
    let h = mix(h, b.len() as u64);
    fold_bytes(h, b)
}

#[inline(always)]
fn hash_obj(cnt: u64, sum: u64, xor_acc: u64) -> u64 {
    let h = mix(FNV_OFFSET, 2);
    let h = mix(h, cnt);
    let h = mix(h, sum);
    mix(h, xor_acc)
}

#[inline(always)]
fn hash_pair(kh: u64, vh: u64) -> u64 {
    let p = mix(mix(FNV_OFFSET, kh), vh);
    mix(p, p >> 32)
}

fn hash_value(val: &Value<'_>) -> u64 {
    match val {
        Value::Str(s) => hash_str_bytes(s.as_bytes()),
        Value::Obj(obj) => {
            let mut sum: u64 = 0;
            let mut xor_acc: u64 = 0;
            let mut cnt: u64 = 0;
            for (k, vals) in obj.iter() {
                let kh = hash_key_bytes(k.as_bytes());
                for v in vals {
                    let vh = hash_value(v);
                    let ph = hash_pair(kh, vh);
                    sum = sum.wrapping_add(ph);
                    xor_acc ^= ph;
                    cnt += 1;
                }
            }
            hash_obj(cnt, sum, xor_acc)
        }
    }
}

fn fold_doc(mut h: u64, blob: &[u8]) -> Option<u64> {
    let text = std::str::from_utf8(blob).ok()?;
    let partial = keyvalues_parser::parse(text).ok()?;

    for base in &partial.bases {
        let bb = base.as_bytes();
        h = mix(h, 0x42);
        h = mix(h, bb.len() as u64);
        h = fold_bytes(h, bb);
    }
    h = mix(h, partial.bases.len() as u64);

    let root_kh = hash_key_bytes(partial.key.as_bytes());
    let root_vh = hash_value(&partial.value);
    let root_ph = hash_pair(root_kh, root_vh);
    Some(mix(h, root_ph))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 {
        return REJECTED;
    }
    if &data[0..4] != b"VDF1" {
        return REJECTED;
    }

    let n_docs = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if n_docs == 0 {
        return REJECTED;
    }

    let mut pos: usize = 8;
    let mut h: u64 = mix(FNV_OFFSET, n_docs as u64);
    let mut total_bytes: u64 = 0;

    for _ in 0..n_docs {
        if n - pos < 4 {
            return REJECTED;
        }
        let doc_len =
            u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if doc_len == 0 || doc_len > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + doc_len];
        pos += doc_len;
        total_bytes += doc_len as u64;

        h = mix(h, doc_len as u64);
        h = match fold_doc(h, blob) {
            Some(v) => v,
            None => return REJECTED,
        };
    }

    if pos != n {
        return REJECTED;
    }

    h = mix(h, total_bytes);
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
