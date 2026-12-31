use serde::{Deserialize, Serialize};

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

#[derive(PartialEq, Eq, Serialize, Deserialize)]
struct TelemetryRecord {
    id: u64,
    delta: i64,
    seq: u32,
    temp_milli: i32,
    flags: u16,
    active: bool,
    label: String,
    tags: Vec<String>,
    samples: Vec<i32>,
    opt_note: Option<String>,
    payload: Vec<u8>,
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

    for _ in 0..rec_count {
        if n - pos < 27 {
            return REJECTED;
        }
        let id = read_u64_le(data, pos);
        let delta = read_u64_le(data, pos + 8) as i64;
        let seq = read_u32_le(data, pos + 16);
        let temp_milli = read_u32_le(data, pos + 20) as i32;
        let flags = read_u16_le(data, pos + 24);
        let active = match data[pos + 26] {
            0 => false,
            1 => true,
            _ => return REJECTED,
        };
        pos += 27;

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

        let rec = TelemetryRecord {
            id,
            delta,
            seq,
            temp_milli,
            flags,
            active,
            label,
            tags,
            samples,
            opt_note,
            payload,
        };

        let mut cobs = match postcard_cobs::to_vec_cobs(&rec) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        // Fold exact COBS frame bytes BEFORE in-place decode mutates the buffer!
        h = fold_bytes(mix(h, cobs.len() as u64), &cobs);

        let decoded: TelemetryRecord = match postcard_cobs::from_bytes_cobs(&mut cobs) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        if decoded != rec {
            return REJECTED;
        }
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
