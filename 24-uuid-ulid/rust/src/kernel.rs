use ulid::Ulid;
use uuid::Uuid;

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
    let sep1 = match data.iter().position(|&b| b == 0) {
        Some(i) => i,
        None => return REJECTED,
    };
    let sep2 = match data[sep1 + 1..].iter().position(|&b| b == 0) {
        Some(i) => sep1 + 1 + i,
        None => return REJECTED,
    };

    let mut h = FNV_OFFSET;
    let mut buf36 = [0u8; 36];

    let mut uuid_count: u64 = 0;
    for raw in data[..sep1].split(|&b| b == b'\n') {
        if raw.is_empty() {
            continue;
        }
        let u = match Uuid::try_parse_ascii(raw) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let s = u.hyphenated().encode_lower(&mut buf36);
        h = fold_bytes(h, s.as_bytes());
        h = mix(h, u.get_version_num() as u64);
        uuid_count += 1;
    }
    h = mix(h, uuid_count);

    let mut name_count: u64 = 0;
    for raw in data[sep1 + 1..sep2].split(|&b| b == b'\n') {
        if raw.is_empty() {
            continue;
        }
        let u3 = Uuid::new_v3(&Uuid::NAMESPACE_DNS, raw);
        let u5 = Uuid::new_v5(&Uuid::NAMESPACE_URL, raw);
        h = fold_bytes(h, u3.as_bytes());
        h = fold_bytes(h, u5.as_bytes());
        name_count += 1;
    }
    h = mix(h, name_count);

    let mut buf26 = [0u8; 26];
    let mut ulid_count: u64 = 0;
    for raw in data[sep2 + 1..].split(|&b| b == b'\n') {
        if raw.is_empty() {
            continue;
        }
        let s = match std::str::from_utf8(raw) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let ul = match Ulid::from_string(s) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let next = match ul.increment() {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let enc = next.array_to_str(&mut buf26);
        h = fold_bytes(h, enc.as_bytes());
        h = mix(h, next.timestamp_ms());
        ulid_count += 1;
    }
    h = mix(h, ulid_count);

    if uuid_count == 0 || name_count == 0 || ulid_count == 0 {
        return REJECTED;
    }
    h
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
