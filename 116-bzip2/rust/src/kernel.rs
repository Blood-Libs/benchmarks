use std::io::Read;

use bzip2_rs::DecoderReader;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const BLOCK_MAGIC: [u8; 6] = [0x31, 0x41, 0x59, 0x26, 0x53, 0x59];
const STREAM_END_MAGIC: [u8; 6] = [0x17, 0x72, 0x45, 0x38, 0x50, 0x90];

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
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

#[inline]
fn is_stream_header(s: &[u8], i: usize) -> bool {
    if i + 10 > s.len() {
        return false;
    }
    if s[i] != b'B' || s[i + 1] != b'Z' || s[i + 2] != b'h' {
        return false;
    }
    let lvl = s[i + 3];
    if !(b'1'..=b'9').contains(&lvl) {
        return false;
    }
    let magic = &s[i + 4..i + 10];
    magic == BLOCK_MAGIC || magic == STREAM_END_MAGIC
}

/// Decompress a single-member or concatenated multi-stream `.bz2` slice using `bzip2_rs::DecoderReader`.
/// Because `bzip2-rs` v0.1.2 stops at the first stream end marker and does not expose consumed byte offset,
/// concatenated members are located via their 10-byte `BZh[1..=9]` + 48-bit magic boundary and decoded in sequence.
fn decode_bzip2_multistream(stream: &[u8], out: &mut Vec<u8>) -> bool {
    let n = stream.len();
    if n < 14 || !is_stream_header(stream, 0) {
        return false;
    }

    let mut start: usize = 0;
    while start < n {
        let mut end = n;
        let mut i = start + 14;
        while i + 10 <= n {
            if stream[i] == b'B' && is_stream_header(stream, i) {
                end = i;
                break;
            }
            i += 1;
        }
        let mut reader = DecoderReader::new(&stream[start..end]);
        if reader.read_to_end(out).is_err() {
            return false;
        }
        start = end;
    }
    true
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let count = read_u32_le(data, 0);
    if count == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut pos: usize = 4;
    let mut out = Vec::with_capacity(65_536);

    for _ in 0..count {
        if pos + 4 > n {
            return REJECTED;
        }
        let clen = read_u32_le(data, pos);
        pos += 4;
        if pos + clen > n {
            return REJECTED;
        }
        let stream = &data[pos..pos + clen];
        pos += clen;

        out.clear();
        if !decode_bzip2_multistream(stream, &mut out) {
            return REJECTED;
        }

        h = mix(h, out.len() as u64);
        h = fold_bytes(h, &out);
    }

    if pos != n {
        return REJECTED;
    }
    mix(h, count as u64)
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
