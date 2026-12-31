use std::io::{Cursor, Read};

use sevenz_rust2::{ArchiveReader, Error, Password};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn mix_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    h = mix(h, bytes.len() as u64);
    for &b in bytes {
        h = mix(h, b as u64);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 32 {
        return REJECTED;
    }
    let mut reader = match ArchiveReader::new(Cursor::new(data), Password::empty()) {
        Ok(r) => r,
        Err(_) => return REJECTED,
    };
    // Pin single-threaded decoding (`Lzma2Reader`) for deterministic 1-core parity and WASM32 safety.
    reader.set_thread_count(1);

    let mut h: u64 = FNV_OFFSET;
    let mut entry_count: u64 = 0;
    let mut buf: Vec<u8> = Vec::with_capacity(32_768);

    let res = reader.for_each_entries(|entry, data_reader| {
        buf.clear();
        if entry.has_stream() {
            data_reader.read_to_end(&mut buf)?;
        }
        if buf.len() as u64 != entry.size() {
            return Err(Error::Other("entry size mismatch".into()));
        }
        h = mix_bytes(h, entry.name().as_bytes());
        h = mix(h, u64::from(entry.is_directory()));
        h = mix(h, entry.size());
        h = mix(h, entry.crc);
        h = mix_bytes(h, &buf);
        entry_count += 1;
        Ok(true)
    });

    if res.is_err() || entry_count == 0 {
        return REJECTED;
    }
    h = mix(h, entry_count);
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
