use std::io::Cursor;

use ipp::parser::IppParser;
use ipp::reader::IppReader;
use ipp::value::IppValue;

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
fn fold_tagged_bytes(h: u64, tag: u64, b: &[u8]) -> u64 {
    let h = mix(h, tag);
    let h = mix(h, b.len() as u64);
    fold_bytes(h, b)
}

fn fold_value(mut h: u64, val: &IppValue) -> u64 {
    match val {
        IppValue::Integer(v) => {
            h = mix(h, 0x21);
            mix(h, (*v as u32) as u64)
        }
        IppValue::Boolean(b) => {
            h = mix(h, 0x22);
            mix(h, if *b { 1 } else { 0 })
        }
        IppValue::Enum(v) => {
            h = mix(h, 0x23);
            mix(h, (*v as u32) as u64)
        }
        IppValue::OctetString(data) => fold_tagged_bytes(h, 0x30, data.as_ref()),
        IppValue::DateTime(dt) => {
            h = mix(h, 0x31);
            h = mix(h, dt.year as u64);
            h = mix(h, dt.month as u64);
            h = mix(h, dt.day as u64);
            h = mix(h, dt.hour as u64);
            h = mix(h, dt.minutes as u64);
            h = mix(h, dt.seconds as u64);
            h = mix(h, dt.deci_seconds as u64);
            h = mix(h, dt.utc_dir as u8 as u64);
            h = mix(h, dt.utc_hours as u64);
            mix(h, dt.utc_mins as u64)
        }
        IppValue::Resolution {
            cross_feed,
            feed,
            units,
        } => {
            h = mix(h, 0x32);
            h = mix(h, (*cross_feed as u32) as u64);
            h = mix(h, (*feed as u32) as u64);
            mix(h, (*units as u8) as u64)
        }
        IppValue::RangeOfInteger { min, max } => {
            h = mix(h, 0x33);
            h = mix(h, (*min as u32) as u64);
            mix(h, (*max as u32) as u64)
        }
        IppValue::Collection(map) => {
            h = mix(h, 0x34);
            for (k, v) in map {
                h = fold_tagged_bytes(h, 0x4A, k.as_bytes());
                h = fold_value(h, v);
            }
            mix(h, 0x37)
        }
        IppValue::TextWithLanguage { language, text } => {
            h = mix(h, 0x35);
            h = mix(h, language.len() as u64);
            h = fold_bytes(h, language.as_bytes());
            h = mix(h, text.len() as u64);
            fold_bytes(h, text.as_bytes())
        }
        IppValue::NameWithLanguage { language, name } => {
            h = mix(h, 0x36);
            h = mix(h, language.len() as u64);
            h = fold_bytes(h, language.as_bytes());
            h = mix(h, name.len() as u64);
            fold_bytes(h, name.as_bytes())
        }
        IppValue::TextWithoutLanguage(s) => fold_tagged_bytes(h, 0x41, s.as_bytes()),
        IppValue::NameWithoutLanguage(s) => fold_tagged_bytes(h, 0x42, s.as_bytes()),
        IppValue::Keyword(s) => fold_tagged_bytes(h, 0x44, s.as_bytes()),
        IppValue::Uri(s) => fold_tagged_bytes(h, 0x45, s.as_bytes()),
        IppValue::UriScheme(s) => fold_tagged_bytes(h, 0x46, s.as_bytes()),
        IppValue::Charset(s) => fold_tagged_bytes(h, 0x47, s.as_bytes()),
        IppValue::NaturalLanguage(s) => fold_tagged_bytes(h, 0x48, s.as_bytes()),
        IppValue::MimeMediaType(s) => fold_tagged_bytes(h, 0x49, s.as_bytes()),
        IppValue::MemberAttrName(s) => fold_tagged_bytes(h, 0x4A, s.as_bytes()),
        IppValue::NoValue => {
            h = mix(h, 0x13);
            mix(h, 0)
        }
        IppValue::Other { tag, data } => fold_tagged_bytes(h, *tag as u64, data.as_ref()),
        IppValue::NonUtf8 { tag, data } => fold_tagged_bytes(h, (*tag as u8) as u64, data.as_ref()),
        IppValue::Array(items) => {
            for item in items {
                h = fold_value(h, item);
            }
            h
        }
    }
}

fn fold_ipp_message(mut h: u64, blob: &[u8]) -> Option<u64> {
    // ipp 8.0.0 requires R: 'static + Read + Send for IppParser<R>;
    // parse_parts avoids boxing IppPayload and reads the trailing payload directly from the cursor.
    let (header, attributes, reader) =
        IppParser::new(IppReader::new(Cursor::new(blob.to_vec())))
            .parse_parts()
            .ok()?;

    let major = ((header.version.0 >> 8) & 0xFF) as u8;
    let minor = (header.version.0 & 0xFF) as u8;
    h = mix(h, major as u64);
    h = mix(h, minor as u64);
    h = mix(h, (header.operation_or_status as u16) as u64);
    h = mix(h, (header.request_id as u32) as u64);

    let groups = attributes.groups();
    for group in groups {
        h = mix(h, 0xFF01);
        h = mix(h, (group.tag() as u8) as u64);
        for attr in group.attributes() {
            let name = attr.name().as_bytes();
            h = mix(h, 0xFF02);
            h = mix(h, name.len() as u64);
            h = fold_bytes(h, name);
            h = fold_value(h, attr.value());
        }
    }

    let cursor = reader.into_inner();
    let pos = cursor.position() as usize;
    let buf = cursor.into_inner();
    let payload = if pos <= buf.len() { &buf[pos..] } else { &[] };

    h = mix(h, 0xFF03);
    h = mix(h, groups.len() as u64);
    h = mix(h, payload.len() as u64);
    Some(fold_bytes(h, payload))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut msg_count: u64 = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let mlen = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if mlen == 0 || mlen > n - pos {
            return REJECTED;
        }
        let msg = &data[pos..pos + mlen];
        pos += mlen;

        h = mix(h, mlen as u64);
        h = match fold_ipp_message(h, msg) {
            Some(v) => v,
            None => return REJECTED,
        };
        msg_count += 1;
    }

    if msg_count == 0 {
        return REJECTED;
    }
    h = mix(h, msg_count);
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
