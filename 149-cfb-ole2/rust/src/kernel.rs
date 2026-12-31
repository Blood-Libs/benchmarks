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

fn decode_cfb_block(
    blk: &[u8],
    expect_ver: cfb::Version,
    h0: u64,
    scratch: &mut [u8; 4096],
) -> Option<(u64, u64, u64)> {
    let mut comp = cfb::CompoundFile::open(Cursor::new(blk)).ok()?;
    let ver = comp.version();
    if ver != expect_ver {
        return None;
    }
    let ver_num: u64 = ver.number() as u64;
    let mut h = mix(h0, ver_num);

    // Collect walked entries first because `walk(&self)` holds an immutable borrow
    // while `open_stream(&mut self, path)` requires a mutable borrow.
    let mut walked: Vec<(bool, String, u64)> = Vec::new();
    for entry in comp.walk() {
        let p = entry.path().to_str()?.to_owned();
        walked.push((entry.is_stream(), p, entry.len()));
    }

    let mut entry_count: u64 = 0;
    let mut stream_count: u64 = 0;

    for (is_stream, path, stream_len) in walked {
        let pb = path.as_bytes();
        h = mix(h, ver_num);
        h = mix(h, if is_stream { 1 } else { 0 });
        h = mix(h, pb.len() as u64);
        h = fold_bytes(h, pb);
        h = mix(h, stream_len);
        entry_count += 1;

        if is_stream {
            stream_count += 1;
            let mut stream = comp.open_stream(&path).ok()?;
            let mut read_total: u64 = 0;
            loop {
                let n = stream.read(scratch).ok()?;
                if n == 0 {
                    break;
                }
                h = fold_bytes(h, &scratch[..n]);
                read_total += n as u64;
            }
            if read_total != stream_len {
                return None;
            }
        }
    }

    if entry_count == 0 || stream_count == 0 {
        return None;
    }
    h = mix(h, entry_count);
    h = mix(h, stream_count);
    Some((h, entry_count, stream_count))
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
    if len == 0 || len > data.len() - *pos {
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
    let mut total_streams: u64 = 0;
    let mut scratch = [0u8; 4096];

    // Block 0: MS-CFB v3 (512B sectors)
    let Some(blk0) = next_block(data, &mut pos) else {
        return REJECTED;
    };
    let Some((h0, e0, s0)) = decode_cfb_block(blk0, cfb::Version::V3, h, &mut scratch) else {
        return REJECTED;
    };
    h = h0;
    total_entries += e0;
    total_streams += s0;

    // Block 1: MS-CFB v4 (4096B sectors)
    let Some(blk1) = next_block(data, &mut pos) else {
        return REJECTED;
    };
    let Some((h1, e1, s1)) = decode_cfb_block(blk1, cfb::Version::V4, h, &mut scratch) else {
        return REJECTED;
    };
    h = h1;
    total_entries += e1;
    total_streams += s1;

    if pos != data.len() {
        return REJECTED;
    }
    h = mix(h, total_entries);
    h = mix(h, total_streams);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h
            .wrapping_mul(FNV_PRIME)
            ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}
