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

fn decode_ar_block(
    blk: &[u8],
    expect_variant: ar::Variant,
    variant_tag: u64,
    mut h: u64,
    scratch: &mut [u8; 4096],
) -> Option<(u64, u64)> {
    let mut archive = ar::Archive::new(Cursor::new(blk));
    let mut count: u64 = 0;

    while let Some(res) = archive.next_entry() {
        let mut entry = res.ok()?;
        let (mtime, uid, gid, mode, size) = {
            let hdr = entry.header();
            let id = hdr.identifier();
            h = mix(h, id.len() as u64);
            h = fold_bytes(h, id);
            (
                hdr.mtime(),
                hdr.uid(),
                hdr.gid(),
                hdr.mode(),
                hdr.size(),
            )
        };
        count += 1;
        h = mix(h, mtime);
        h = mix(h, uid as u64);
        h = mix(h, gid as u64);
        h = mix(h, mode as u64);
        h = mix(h, size);

        let mut total_read: u64 = 0;
        loop {
            let n = entry.read(scratch).ok()?;
            if n == 0 {
                break;
            }
            h = fold_bytes(h, &scratch[..n]);
            total_read += n as u64;
        }
        if total_read != size {
            return None;
        }
    }

    if count == 0 || archive.variant() != expect_variant {
        return None;
    }
    h = mix(h, variant_tag);
    h = mix(h, count);
    Some((h, count))
}

fn decode_cpio_block(
    blk: &[u8],
    expect_crc: bool,
    mut h: u64,
    scratch: &mut [u8; 4096],
) -> Option<(u64, u64)> {
    let mut cur = Cursor::new(blk);
    let mut count: u64 = 0;
    let mut saw_trailer = false;

    loop {
        let mut reader = cpio::NewcReader::new(cur).ok()?;
        if reader.entry().is_trailer() {
            saw_trailer = true;
            cur = reader.finish().ok()?;
            break;
        }

        let (expected_crc, file_size) = {
            let e = reader.entry();
            let cs_opt = e.checksum();
            let (cs_val, expected_crc) = match (expect_crc, cs_opt) {
                (true, Some(c)) => (c, Some(c)),
                (false, None) => (0u32, None),
                _ => return None,
            };
            let name_bytes = e.name().as_bytes();
            count += 1;
            h = mix(h, name_bytes.len() as u64);
            h = fold_bytes(h, name_bytes);
            h = mix(h, e.ino() as u64);
            h = mix(h, e.mode() as u64);
            h = mix(h, e.uid() as u64);
            h = mix(h, e.gid() as u64);
            h = mix(h, e.nlink() as u64);
            h = mix(h, e.mtime() as u64);
            h = mix(h, e.file_size() as u64);
            h = mix(h, e.dev_major() as u64);
            h = mix(h, e.dev_minor() as u64);
            h = mix(h, e.rdev_major() as u64);
            h = mix(h, e.rdev_minor() as u64);
            h = mix(h, cs_val as u64);
            (expected_crc, e.file_size() as u64)
        };

        let mut total_read: u64 = 0;
        let mut crc_sum: u32 = 0;
        loop {
            let n = reader.read(scratch).ok()?;
            if n == 0 {
                break;
            }
            let chunk = &scratch[..n];
            h = fold_bytes(h, chunk);
            if expected_crc.is_some() {
                for &b in chunk {
                    crc_sum = crc_sum.wrapping_add(b as u32);
                }
            }
            total_read += n as u64;
        }
        if total_read != file_size {
            return None;
        }
        if let Some(exp) = expected_crc {
            if crc_sum != exp {
                return None;
            }
        }
        cur = reader.finish().ok()?;
    }

    if count == 0 || !saw_trailer || (cur.position() as usize) != blk.len() {
        return None;
    }
    h = mix(h, if expect_crc { 2 } else { 1 });
    h = mix(h, count);
    Some((h, count))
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
    let mut total_entries: u64 = 0;
    let mut scratch = [0u8; 4096];

    let blk0 = match next_block(data, &mut pos) {
        Some(b) => b,
        None => return REJECTED,
    };
    let (h0, c0) = match decode_ar_block(blk0, ar::Variant::GNU, 1, h, &mut scratch) {
        Some(r) => r,
        None => return REJECTED,
    };
    h = h0;
    total_entries += c0;

    let blk1 = match next_block(data, &mut pos) {
        Some(b) => b,
        None => return REJECTED,
    };
    let (h1, c1) = match decode_ar_block(blk1, ar::Variant::BSD, 2, h, &mut scratch) {
        Some(r) => r,
        None => return REJECTED,
    };
    h = h1;
    total_entries += c1;

    let blk2 = match next_block(data, &mut pos) {
        Some(b) => b,
        None => return REJECTED,
    };
    let (h2, c2) = match decode_cpio_block(blk2, false, h, &mut scratch) {
        Some(r) => r,
        None => return REJECTED,
    };
    h = h2;
    total_entries += c2;

    let blk3 = match next_block(data, &mut pos) {
        Some(b) => b,
        None => return REJECTED,
    };
    let (h3, c3) = match decode_cpio_block(blk3, true, h, &mut scratch) {
        Some(r) => r,
        None => return REJECTED,
    };
    h = h3;
    total_entries += c3;

    if pos != data.len() {
        return REJECTED;
    }
    mix(h, total_entries)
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
