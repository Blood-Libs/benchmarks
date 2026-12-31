use std::io::Cursor;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const DICT_SEED: u64 = 0x517c_c1b7_2722_0a95;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const PLIST_EPOCH_UNIX_SECS: u64 = 978_307_200;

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
fn hash_utf8_str(b: &[u8]) -> u64 {
    mix(fold_bytes(mix(FNV_OFFSET, 7), b), b.len() as u64)
}

fn hash_value(val: &plist::Value) -> u64 {
    match val {
        plist::Value::Boolean(b) => mix(mix(FNV_OFFSET, 1), if *b { 1 } else { 0 }),
        plist::Value::Integer(n) => {
            if let Some(u) = n.as_unsigned() {
                mix(mix(FNV_OFFSET, 3), u)
            } else {
                let s = n.as_signed().unwrap_or(0);
                mix(mix(FNV_OFFSET, 2), s as u64)
            }
        }
        plist::Value::Real(f) => {
            let bits = if f.is_nan() {
                0x7ff8_0000_0000_0000
            } else {
                f.to_bits()
            };
            mix(mix(FNV_OFFSET, 4), bits)
        }
        plist::Value::Date(d) => {
            let st: SystemTime = (*d).into();
            let plist_epoch = UNIX_EPOCH + Duration::from_secs(PLIST_EPOCH_UNIX_SECS);
            let secs: f64 = match st.duration_since(plist_epoch) {
                Ok(dur) => dur.as_secs_f64(),
                Err(err) => -err.duration().as_secs_f64(),
            };
            let bits = if secs == 0.0 { 0u64 } else { secs.to_bits() };
            mix(mix(FNV_OFFSET, 5), bits)
        }
        plist::Value::Data(bytes) => {
            mix(fold_bytes(mix(FNV_OFFSET, 6), bytes), bytes.len() as u64)
        }
        plist::Value::String(s) => hash_utf8_str(s.as_bytes()),
        plist::Value::Uid(u) => mix(mix(FNV_OFFSET, 8), u.get()),
        plist::Value::Array(items) => {
            let mut h = mix(FNV_OFFSET, 9);
            for item in items {
                h = mix(h, hash_value(item));
            }
            mix(h, items.len() as u64)
        }
        plist::Value::Dictionary(dict) => {
            let mut sum: u64 = 0;
            let mut xacc: u64 = 0;
            let mut count: u64 = 0;
            for (k, v) in dict {
                let kh = hash_utf8_str(k.as_bytes());
                let vh = hash_value(v);
                let eh = mix(mix(FNV_OFFSET ^ DICT_SEED, kh), vh);
                sum = sum.wrapping_add(eh);
                xacc ^= eh;
                count += 1;
            }
            mix(mix(mix(mix(FNV_OFFSET, 10), count), sum), xacc)
        }
        _ => REJECTED,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut bin_count: u64 = 0;
    let mut xml_count: u64 = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let blen = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + blen];
        pos += blen;

        let is_bin = blob.len() >= 8 && &blob[..8] == b"bplist00";
        let val = match plist::Value::from_reader(Cursor::new(blob)) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        h = mix(h, if is_bin { 1 } else { 0 });
        h = mix(h, blen as u64);
        h = mix(h, hash_value(&val));
        if is_bin {
            bin_count += 1;
        } else {
            xml_count += 1;
        }
    }

    let total = bin_count + xml_count;
    if total == 0 {
        return REJECTED;
    }
    h = mix(h, bin_count);
    h = mix(h, xml_count);
    h = mix(h, total);
    if h == REJECTED { h ^ 1 } else { h }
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
