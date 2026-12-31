use bincode::{Decode, Encode};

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

#[derive(PartialEq, Encode, Decode)]
enum EventKind {
    OrderPlaced { amount_cents: i64, items: u32 },
    MetricSample { value: f64, unit: String },
    AuditAlert { code: u16, fatal: bool, msg: String },
    Heartbeat,
}

#[derive(PartialEq, Encode, Decode)]
struct EventRecord {
    id: u64,
    delta: i64,
    seq: u32,
    temp_milli: i32,
    flags: u16,
    score: f64,
    ratio: f32,
    active: bool,
    badge: char,
    mac: [u8; 6],
    label: String,
    tags: Vec<String>,
    samples: Vec<i32>,
    opt_note: Option<String>,
    kind: EventKind,
    payload: Vec<u8>,
}

#[inline]
fn event_record_bit_eq(a: &EventRecord, b: &EventRecord) -> bool {
    a == b
        && a.score.to_bits() == b.score.to_bits()
        && a.ratio.to_bits() == b.ratio.to_bits()
}

#[inline]
fn read_u16_le(data: &[u8], pos: usize) -> u16 {
    u16::from_le_bytes([data[pos], data[pos + 1]])
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> u32 {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
}

#[inline]
fn read_u64_le(data: &[u8], pos: usize) -> u64 {
    u64::from_le_bytes([
        data[pos],
        data[pos + 1],
        data[pos + 2],
        data[pos + 3],
        data[pos + 4],
        data[pos + 5],
        data[pos + 6],
        data[pos + 7],
    ])
}

fn read_str_le(data: &[u8], pos: usize) -> Option<(String, usize)> {
    let n = data.len();
    if n - pos < 2 {
        return None;
    }
    let slen = read_u16_le(data, pos) as usize;
    let p = pos + 2;
    if slen > n - p {
        return None;
    }
    let s = std::str::from_utf8(&data[p..p + slen]).ok()?;
    Some((s.to_owned(), p + slen))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }

    let rec_count = read_u32_le(data, 0) as usize;
    if rec_count == 0 {
        return REJECTED;
    }
    let mut pos: usize = 4;
    let mut h = FNV_OFFSET;
    let mut legacy_buf = [0u8; 2048];
    let std_cfg = bincode::config::standard();
    let leg_cfg = bincode::config::legacy();

    for _ in 0..rec_count {
        if n - pos < 49 {
            return REJECTED;
        }
        let id = read_u64_le(data, pos);
        let delta = read_u64_le(data, pos + 8) as i64;
        let seq = read_u32_le(data, pos + 16);
        let temp_milli = read_u32_le(data, pos + 20) as i32;
        let flags = read_u16_le(data, pos + 24);
        let score = f64::from_bits(read_u64_le(data, pos + 26));
        let ratio = f32::from_bits(read_u32_le(data, pos + 34));
        let active = match data[pos + 38] {
            0 => false,
            1 => true,
            _ => return REJECTED,
        };
        let badge = match char::from_u32(read_u32_le(data, pos + 39)) {
            Some(c) => c,
            None => return REJECTED,
        };
        let mac = [
            data[pos + 43],
            data[pos + 44],
            data[pos + 45],
            data[pos + 46],
            data[pos + 47],
            data[pos + 48],
        ];
        pos += 49;

        let (label, p1) = match read_str_le(data, pos) {
            Some(v) => v,
            None => return REJECTED,
        };
        pos = p1;

        if n - pos < 2 {
            return REJECTED;
        }
        let tags_len = read_u16_le(data, pos) as usize;
        pos += 2;
        let mut tags = Vec::with_capacity(tags_len);
        for _ in 0..tags_len {
            let (tag, pt) = match read_str_le(data, pos) {
                Some(v) => v,
                None => return REJECTED,
            };
            tags.push(tag);
            pos = pt;
        }

        if n - pos < 2 {
            return REJECTED;
        }
        let samples_len = read_u16_le(data, pos) as usize;
        pos += 2;
        if samples_len.saturating_mul(4) > n - pos {
            return REJECTED;
        }
        let mut samples = Vec::with_capacity(samples_len);
        for _ in 0..samples_len {
            samples.push(read_u32_le(data, pos) as i32);
            pos += 4;
        }

        if n - pos < 1 {
            return REJECTED;
        }
        let has_note = data[pos];
        pos += 1;
        let opt_note = match has_note {
            0 => None,
            1 => {
                let (note, pn) = match read_str_le(data, pos) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                pos = pn;
                Some(note)
            }
            _ => return REJECTED,
        };

        if n - pos < 1 {
            return REJECTED;
        }
        let kind_tag = data[pos];
        pos += 1;
        let kind = match kind_tag {
            0 => {
                if n - pos < 12 {
                    return REJECTED;
                }
                let amount_cents = read_u64_le(data, pos) as i64;
                let items = read_u32_le(data, pos + 8);
                pos += 12;
                EventKind::OrderPlaced { amount_cents, items }
            }
            1 => {
                if n - pos < 8 {
                    return REJECTED;
                }
                let value = f64::from_bits(read_u64_le(data, pos));
                pos += 8;
                let (unit, pu) = match read_str_le(data, pos) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                pos = pu;
                EventKind::MetricSample { value, unit }
            }
            2 => {
                if n - pos < 3 {
                    return REJECTED;
                }
                let code = read_u16_le(data, pos);
                let fatal = match data[pos + 2] {
                    0 => false,
                    1 => true,
                    _ => return REJECTED,
                };
                pos += 3;
                let (msg, pm) = match read_str_le(data, pos) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                pos = pm;
                EventKind::AuditAlert { code, fatal, msg }
            }
            3 => EventKind::Heartbeat,
            _ => return REJECTED,
        };

        if n - pos < 2 {
            return REJECTED;
        }
        let plen = read_u16_le(data, pos) as usize;
        pos += 2;
        if plen > n - pos {
            return REJECTED;
        }
        let payload = data[pos..pos + plen].to_vec();
        pos += plen;

        let rec = EventRecord {
            id,
            delta,
            seq,
            temp_milli,
            flags,
            score,
            ratio,
            active,
            badge,
            mac,
            label,
            tags,
            samples,
            opt_note,
            kind,
            payload,
        };

        // Phase 1: Bincode v2 standard() — encode_to_vec + decode_from_slice
        let std_bytes = match bincode::encode_to_vec(&rec, std_cfg) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        h = fold_bytes(mix(h, std_bytes.len() as u64), &std_bytes);
        let (dec_std, read_std): (EventRecord, usize) =
            match bincode::decode_from_slice(&std_bytes, std_cfg) {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
        if read_std != std_bytes.len() || !event_record_bit_eq(&dec_std, &rec) {
            return REJECTED;
        }
        h = mix(h, dec_std.id);
        h = mix(h, dec_std.delta as u64);
        h = mix(h, dec_std.seq as u64);
        h = mix(h, dec_std.score.to_bits());

        // Phase 2: Bincode v1 legacy() — zero-alloc encode_into_slice + decode_from_slice
        let leg_len = match bincode::encode_into_slice(&rec, &mut legacy_buf, leg_cfg) {
            Ok(n) => n,
            Err(_) => return REJECTED,
        };
        let lb = &legacy_buf[..leg_len];
        h = fold_bytes(mix(h, leg_len as u64), lb);
        let (dec_leg, read_leg): (EventRecord, usize) =
            match bincode::decode_from_slice(lb, leg_cfg) {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
        if read_leg != leg_len || !event_record_bit_eq(&dec_leg, &rec) {
            return REJECTED;
        }
        h = mix(h, (dec_leg.temp_milli as u32) as u64);
        h = mix(h, dec_leg.flags as u64);
        h = mix(h, dec_leg.ratio.to_bits() as u64);
        h = mix(h, dec_leg.badge as u64);
    }

    if pos != n {
        return REJECTED;
    }
    mix(h, rec_count as u64)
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
