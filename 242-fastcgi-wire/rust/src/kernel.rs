use cegla_fcgi::protocol::constants::{
    FCGI_KEEP_CONN, FCGI_NULL_REQUEST_ID, FCGI_VERSION_1, ProtocolStatus, RecordType, Role,
};
use cegla_fcgi::protocol::name_value_pair::NameValuePair;
use cegla_fcgi::protocol::record::Record;
use std::io::Cursor;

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
fn fold_slice(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

fn fold_params(mut h: u64, content: &[u8]) -> Option<u64> {
    let total = content.len() as u64;
    let mut cur = Cursor::new(content);
    let mut pair_count: u64 = 0;

    while cur.position() < total {
        let pair = NameValuePair::decode(&mut cur).ok()??;
        h = fold_slice(h, &pair.name);
        h = fold_slice(h, &pair.value);
        pair_count += 1;
    }

    if cur.position() != total {
        return None;
    }
    Some(mix(h, pair_count))
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let total_len = data.len() as u64;
    let mut cur = Cursor::new(data);
    let mut h = FNV_OFFSET;
    let mut record_count: u64 = 0;

    while cur.position() < total_len {
        let rec = Record::decode(&mut cur).ok()??;
        if rec.version != FCGI_VERSION_1 {
            return None;
        }
        let rtype = RecordType::from_u8(rec.record_type)?;
        let is_mgmt = matches!(
            rtype,
            RecordType::GetValues | RecordType::GetValuesResult | RecordType::UnknownType
        );
        if is_mgmt && rec.request_id != FCGI_NULL_REQUEST_ID {
            return None;
        }
        if !is_mgmt && rec.request_id == FCGI_NULL_REQUEST_ID {
            return None;
        }

        h = mix(h, rtype.as_u8() as u64);
        h = mix(h, rec.request_id as u64);
        h = mix(h, rec.content.len() as u64);
        h = mix(h, rec.padding_length as u64);

        h = match rtype {
            RecordType::BeginRequest => {
                if rec.content.len() != 8 {
                    return None;
                }
                let role = Role::from_u16(u16::from_be_bytes([rec.content[0], rec.content[1]]))?;
                let keep_conn = if (rec.content[2] & FCGI_KEEP_CONN) != 0 {
                    1u64
                } else {
                    0u64
                };
                mix(mix(mix(h, 1), role.as_u16() as u64), keep_conn)
            }
            RecordType::AbortRequest => {
                if !rec.content.is_empty() {
                    return None;
                }
                mix(h, 2)
            }
            RecordType::EndRequest => {
                if rec.content.len() != 8 {
                    return None;
                }
                let app_status = u32::from_be_bytes([
                    rec.content[0],
                    rec.content[1],
                    rec.content[2],
                    rec.content[3],
                ]);
                let proto_status = ProtocolStatus::from_u8(rec.content[4])?;
                mix(
                    mix(mix(h, 3), app_status as u64),
                    proto_status.as_u8() as u64,
                )
            }
            RecordType::Params => fold_params(mix(h, 4), &rec.content)?,
            RecordType::Stdin => fold_slice(mix(h, 5), &rec.content),
            RecordType::Stdout => fold_slice(mix(h, 6), &rec.content),
            RecordType::Stderr => fold_slice(mix(h, 7), &rec.content),
            RecordType::Data => fold_slice(mix(h, 8), &rec.content),
            RecordType::GetValues => fold_params(mix(h, 9), &rec.content)?,
            RecordType::GetValuesResult => fold_params(mix(h, 10), &rec.content)?,
            RecordType::UnknownType => {
                if rec.content.len() != 8 {
                    return None;
                }
                mix(mix(h, 11), rec.content[0] as u64)
            }
        };

        record_count += 1;
    }

    if cur.position() != total_len || record_count == 0 {
        return None;
    }
    h = mix(h, record_count);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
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
