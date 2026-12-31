use std::io::{Cursor, Read};

use iso9660::{DirectoryEntry, ISODirectory, ISO9660, ISO9660Reader};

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
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

struct WalkStats {
    subdir_count: u64,
    file_count: u64,
    total_file_bytes: u64,
}

fn walk_dir<T: ISO9660Reader>(
    dir: &ISODirectory<T>,
    depth: u64,
    mut h: u64,
    stats: &mut WalkStats,
    read_buf: &mut [u8; 2048],
) -> Option<u64> {
    if depth > 32 {
        return None;
    }
    for entry_res in dir.contents() {
        let entry = entry_res.ok()?;
        let lba = entry.header().extent_loc as u64;
        let size = entry.header().extent_length as u64;

        match entry {
            DirectoryEntry::Directory(sub) => {
                h = mix(h, 1);
                h = mix(h, depth);
                h = fold_len_bytes(h, sub.identifier.as_bytes());
                h = mix(h, size);
                h = mix(h, lba);
                if sub.identifier != "." && sub.identifier != ".." {
                    stats.subdir_count += 1;
                    h = walk_dir(&sub, depth + 1, h, stats, read_buf)?;
                }
            }
            DirectoryEntry::File(file) => {
                let fsize = file.size() as u64;
                h = mix(h, 2);
                h = mix(h, depth);
                h = fold_len_bytes(h, file.identifier.as_bytes());
                h = mix(h, fsize);
                h = mix(h, lba);
                h = mix(h, file.version as u64);

                let mut rdr = file.read();
                let mut read_total: u64 = 0;
                loop {
                    let n = rdr.read(read_buf).ok()?;
                    if n == 0 {
                        break;
                    }
                    h = fold_bytes(h, &read_buf[..n]);
                    read_total += n as u64;
                }
                if read_total != fsize {
                    return None;
                }
                stats.file_count += 1;
                stats.total_file_bytes += fsize;
            }
        }
    }
    Some(h)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let fs = ISO9660::new(Cursor::new(data)).ok()?;
    let mut h = FNV_OFFSET;
    h = mix(h, fs.block_size() as u64);
    h = fold_len_bytes(h, fs.volume_set_identifier().as_bytes());
    h = fold_len_bytes(h, fs.publisher_identifier().as_bytes());
    h = fold_len_bytes(h, fs.data_preparer_identifier().as_bytes());
    h = fold_len_bytes(h, fs.application_identifier().as_bytes());
    h = fold_len_bytes(h, fs.bibliographic_file_identifier().as_bytes());

    let mut stats = WalkStats {
        subdir_count: 0,
        file_count: 0,
        total_file_bytes: 0,
    };
    let mut read_buf = [0u8; 2048];
    h = walk_dir(&fs.root, 0, h, &mut stats, &mut read_buf)?;
    if stats.file_count == 0 {
        return None;
    }
    h = mix(h, stats.subdir_count);
    h = mix(h, stats.file_count);
    h = mix(h, stats.total_file_bytes);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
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
