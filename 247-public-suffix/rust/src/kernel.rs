use publicsuffix::{List, Psl, Type};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn read_u32_le(data: &[u8], pos: &mut usize) -> Option<usize> {
    if *pos + 4 > data.len() {
        return None;
    }
    let arr: [u8; 4] = [data[*pos], data[*pos + 1], data[*pos + 2], data[*pos + 3]];
    *pos += 4;
    Some(u32::from_le_bytes(arr) as usize)
}

#[inline(always)]
fn read_u16_le(data: &[u8], pos: &mut usize) -> Option<usize> {
    if *pos + 2 > data.len() {
        return None;
    }
    let arr: [u8; 2] = [data[*pos], data[*pos + 1]];
    *pos += 2;
    Some(u16::from_le_bytes(arr) as usize)
}

/// Mozilla PSL host validation guard (matching `publicsuffix 2.3.0` `tests/list.rs` and
/// Blood `public_suffix.is_valid_host`): rejects empty input, leading `.`, `..`, control/whitespace
/// bytes (`<= 0x20` or `0x7F`), and invalid UTF-8.
#[inline(always)]
fn is_valid_host(name: &[u8]) -> bool {
    let n = name.len();
    if n == 0 {
        return false;
    }
    let first = name[0];
    if first == b'.' || first <= 0x20 || first == 0x7F {
        return false;
    }
    let mut prev_dot = false;
    let mut has_non_ascii = first >= 0x80;
    let mut i = 1;
    while i < n {
        let b = name[i];
        if b == b'.' {
            if prev_dot {
                return false;
            }
            prev_dot = true;
        } else {
            if b <= 0x20 || b == 0x7F {
                return false;
            }
            if b >= 0x80 {
                has_non_ascii = true;
            }
            prev_dot = false;
        }
        i += 1;
    }
    if has_non_ascii {
        core::str::from_utf8(name).is_ok()
    } else {
        true
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 12 || &data[0..4] != b"PSL1" {
        return REJECTED;
    }
    let mut pos: usize = 4;
    let psl_len = match read_u32_le(data, &mut pos) {
        Some(n) if n > 0 && pos + n + 4 <= data.len() => n,
        _ => return REJECTED,
    };
    let psl_bytes = &data[pos..pos + psl_len];
    pos += psl_len;

    let query_count = match read_u32_le(data, &mut pos) {
        Some(n) if n > 0 => n,
        _ => return REJECTED,
    };

    let list = match List::from_bytes(psl_bytes) {
        Ok(l) => l,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut valid_count: u64 = 0;
    let mut known_count: u64 = 0;
    let mut icann_count: u64 = 0;
    let mut private_count: u64 = 0;
    let mut domain_count: u64 = 0;

    for _ in 0..query_count {
        let hlen = match read_u16_le(data, &mut pos) {
            Some(n) if pos + n <= data.len() => n,
            _ => return REJECTED,
        };
        let host = &data[pos..pos + hlen];
        pos += hlen;

        if !is_valid_host(host) {
            h = mix(h, 0);
            h = mix(h, 0);
            continue;
        }

        match list.suffix(host) {
            Some(s) => {
                valid_count += 1;
                let known_bit: u64 = if s.is_known() {
                    known_count += 1;
                    1
                } else {
                    0
                };
                let sec_code: u64 = match s.typ() {
                    None => 0,
                    Some(Type::Icann) => {
                        icann_count += 1;
                        1
                    }
                    Some(Type::Private) => {
                        private_count += 1;
                        2
                    }
                };
                let fqdn_bit: u64 = if s.is_fqdn() { 1 } else { 0 };
                let flags: u64 = (known_bit << 4) | (sec_code << 1) | fqdn_bit;
                let sb = s.as_bytes();
                h = mix(h, 1);
                h = mix(h, flags);
                h = mix(h, sb.len() as u64);
                h = fold_bytes(h, sb);
            }
            None => {
                h = mix(h, 0);
            }
        }

        match list.domain(host) {
            Some(d) => {
                domain_count += 1;
                let db = d.as_bytes();
                h = mix(h, 1);
                h = mix(h, db.len() as u64);
                h = fold_bytes(h, db);
            }
            None => {
                h = mix(h, 0);
            }
        }
    }

    if pos != data.len() {
        return REJECTED;
    }

    h = mix(h, query_count as u64);
    h = mix(h, valid_count);
    h = mix(h, known_count);
    h = mix(h, icann_count);
    h = mix(h, private_count);
    h = mix(h, domain_count);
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
