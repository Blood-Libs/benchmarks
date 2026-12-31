use std::io::Cursor;

use warc::{RecordType, WarcHeader, WarcReader};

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

#[inline]
fn fold_slice_with_len(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline]
fn record_type_tag(rt: &RecordType) -> u64 {
    match rt {
        RecordType::WarcInfo => 1,
        RecordType::Response => 2,
        RecordType::Resource => 3,
        RecordType::Request => 4,
        RecordType::Metadata => 5,
        RecordType::Revisit => 6,
        RecordType::Conversion => 7,
        RecordType::Continuation => 8,
        RecordType::Unknown(_) => 0,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let reader = WarcReader::new(Cursor::new(data));
    let mut h: u64 = FNV_OFFSET;
    let mut count: u64 = 0;

    for item in reader.iter_records() {
        let rec = match item {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };

        let type_tag = record_type_tag(rec.warc_type());
        let clen = rec.content_length();
        let (raw_hdr, body) = rec.into_raw_parts();
        if body.len() as u64 != clen {
            return REJECTED;
        }

        h = fold_slice_with_len(h, raw_hdr.version.as_bytes());
        h = mix(h, type_tag);

        let Some(rec_id) = raw_hdr.headers.get(&WarcHeader::RecordID) else {
            return REJECTED;
        };
        h = fold_slice_with_len(h, rec_id);

        let Some(date) = raw_hdr.headers.get(&WarcHeader::Date) else {
            return REJECTED;
        };
        h = fold_slice_with_len(h, date);

        if let Some(uri) = raw_hdr.headers.get(&WarcHeader::TargetURI) {
            h = mix(h, 1);
            h = fold_slice_with_len(h, uri);
        } else {
            h = mix(h, 0);
        }

        if let Some(ct) = raw_hdr.headers.get(&WarcHeader::ContentType) {
            h = mix(h, 1);
            h = fold_slice_with_len(h, ct);
        } else {
            h = mix(h, 0);
        }

        h = mix(h, clen);
        h = mix(h, raw_hdr.headers.len() as u64);
        h = fold_slice_with_len(h, &body);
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
