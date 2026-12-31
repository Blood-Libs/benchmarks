use std::io::{Cursor, Read};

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
fn canonical_attrs(f: &cab::FileEntry) -> u16 {
    let mut a: u16 = 0;
    if f.is_read_only() {
        a |= 0x01;
    }
    if f.is_hidden() {
        a |= 0x02;
    }
    if f.is_system() {
        a |= 0x04;
    }
    if f.is_archive() {
        a |= 0x20;
    }
    if f.is_exec() {
        a |= 0x40;
    }
    if f.is_name_utf() {
        a |= 0x80;
    }
    a
}

fn decode_cab_block(
    blk: &[u8],
    mut h: u64,
    scratch: &mut [u8; 4096],
) -> Option<(u64, u64)> {
    let mut cabinet = cab::Cabinet::new(Cursor::new(blk)).ok()?;
    h = mix(h, cabinet.cabinet_set_id() as u64);
    h = mix(h, cabinet.cabinet_set_index() as u64);

    let mut folders_meta: Vec<(u64, u64, usize)> = Vec::new();
    let mut files_meta: Vec<(String, u32, u16)> = Vec::new();

    for folder in cabinet.folder_entries() {
        let ctype_tag = match folder.compression_type() {
            cab::CompressionType::None => 0u64,
            cab::CompressionType::MsZip => 1u64,
            _ => return None,
        };
        let num_blocks = folder.num_data_blocks() as u64;
        let mut fcount: usize = 0;
        for f in folder.file_entries() {
            files_meta.push((
                f.name().to_string(),
                f.uncompressed_size(),
                canonical_attrs(f),
            ));
            fcount += 1;
        }
        folders_meta.push((ctype_tag, num_blocks, fcount));
    }

    h = mix(h, folders_meta.len() as u64);

    let mut file_cursor: usize = 0;
    let mut cab_files: u64 = 0;
    for (ctype_tag, num_blocks, fcount) in folders_meta {
        h = mix(h, ctype_tag);
        h = mix(h, num_blocks);
        for _ in 0..fcount {
            let (name, size, attrs) = &files_meta[file_cursor];
            file_cursor += 1;
            let size = *size;
            let attrs = *attrs;
            let nb = name.as_bytes();
            h = mix(h, nb.len() as u64);
            h = fold_bytes(h, nb);
            h = mix(h, size as u64);
            h = mix(h, attrs as u64);

            let mut reader = cabinet.read_file(name.as_str()).ok()?;
            let mut total_read: u64 = 0;
            loop {
                let n = reader.read(scratch).ok()?;
                if n == 0 {
                    break;
                }
                h = fold_bytes(h, &scratch[..n]);
                total_read += n as u64;
            }
            if total_read != size as u64 {
                return None;
            }
            cab_files += 1;
        }
    }

    if cab_files == 0 {
        return None;
    }
    h = mix(h, cab_files);
    Some((h, cab_files))
}

fn next_block<'a>(data: &'a [u8], pos: &mut usize) -> Option<&'a [u8]> {
    if data.len() - *pos < 4 {
        return None;
    }
    let len = u32::from_be_bytes([
        data[*pos],
        data[*pos + 1],
        data[*pos + 2],
        data[*pos + 3],
    ]) as usize;
    *pos += 4;
    if len == 0 || data.len() - *pos < len {
        return None;
    }
    let blk = &data[*pos..*pos + len];
    *pos += len;
    Some(blk)
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut total_files: u64 = 0;
    let mut scratch = [0u8; 4096];

    let blk0 = match next_block(data, &mut pos) {
        Some(b) => b,
        None => return REJECTED,
    };
    let (h0, c0) = match decode_cab_block(blk0, h, &mut scratch) {
        Some(r) => r,
        None => return REJECTED,
    };
    h = h0;
    total_files += c0;

    let blk1 = match next_block(data, &mut pos) {
        Some(b) => b,
        None => return REJECTED,
    };
    let (h1, c1) = match decode_cab_block(blk1, h, &mut scratch) {
        Some(r) => r,
        None => return REJECTED,
    };
    h = h1;
    total_files += c1;

    if pos != data.len() {
        return REJECTED;
    }
    mix(h, total_files)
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
