use std::io::Cursor;

use mobi::Mobi;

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
fn fold_str(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<String>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s.as_bytes()),
        None => mix(h, 0),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 78 {
        return REJECTED;
    }
    let m = match Mobi::from_read(Cursor::new(data)) {
        Ok(book) => book,
        Err(_) => return REJECTED,
    };

    // 1. PalmDB header name (NUL-trimmed) + effective title + timestamps
    let raw_name = &m.metadata.header.name;
    let pdb_name = match raw_name.iter().position(|&b| b == 0) {
        Some(p) => &raw_name[..p],
        None => raw_name.as_slice(),
    };
    let title = m.title();

    let mut h: u64 = FNV_OFFSET;
    h = fold_str(h, pdb_name);
    h = fold_str(h, title.as_bytes());
    h = mix(h, m.created_time() as u64);
    h = mix(h, m.mod_time() as u64);

    // 2. PalmDOC + MOBI header fields
    h = mix(h, u16::from(m.compression()) as u64);
    h = mix(h, u16::from(m.encryption()) as u64);
    h = mix(h, m.metadata.palmdoc.text_length as u64);
    h = mix(h, m.metadata.palmdoc.record_count as u64);
    h = mix(h, m.metadata.palmdoc.record_size as u64);
    h = mix(h, u32::from(m.text_encoding()) as u64);
    h = mix(h, u32::from(m.mobi_type()) as u64);
    h = mix(h, u8::from(m.language()) as u64);
    h = mix(h, m.metadata.mobi.gen_version as u64);

    // 3. Named EXTH metadata fields
    h = fold_opt_str(h, m.author());
    h = fold_opt_str(h, m.publisher());
    h = fold_opt_str(h, m.description());
    h = fold_opt_str(h, m.isbn());
    h = fold_opt_str(h, m.publish_date());
    h = fold_opt_str(h, m.contributor());

    // 4. All EXTH records in wire order
    if m.metadata.mobi.has_exth_header() {
        h = mix(h, m.metadata.exth.record_count as u64);
        for (rec_type, values) in m.metadata.exth.raw_records() {
            let code: u32 = (*rec_type).into();
            for val in values {
                h = mix(h, code as u64);
                h = fold_str(h, val);
            }
        }
    } else {
        h = mix(h, 0);
    }

    // 5. Decompress every text record + strict UTF-8 validation
    let content = match m.content_as_string() {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let content_bytes = content.as_bytes();
    h = fold_bytes(h, content_bytes);
    h = mix(h, content_bytes.len() as u64);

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
