use core::fmt::{self, Write as _};
use core::str;

use heck::{
    AsKebabCase, AsLowerCamelCase, AsShoutyKebabCase, AsShoutySnakeCase, AsSnakeCase, AsTitleCase,
    AsTrainCase, AsUpperCamelCase,
};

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

/// Zero-allocation stack buffer implementing `core::fmt::Write`.
struct StackBuf {
    buf: [u8; 512],
    len: usize,
}

impl StackBuf {
    #[inline(always)]
    fn new() -> Self {
        Self {
            buf: [0u8; 512],
            len: 0,
        }
    }

    #[inline(always)]
    fn clear(&mut self) {
        self.len = 0;
    }

    #[inline(always)]
    fn as_bytes(&self) -> &[u8] {
        &self.buf[..self.len]
    }
}

impl fmt::Write for StackBuf {
    #[inline(always)]
    fn write_str(&mut self, s: &str) -> fmt::Result {
        let bytes = s.as_bytes();
        let next = self.len + bytes.len();
        if next > self.buf.len() {
            return Err(fmt::Error);
        }
        self.buf[self.len..next].copy_from_slice(bytes);
        self.len = next;
        Ok(())
    }

    #[inline(always)]
    fn write_char(&mut self, c: char) -> fmt::Result {
        let n = c.len_utf8();
        let next = self.len + n;
        if next > self.buf.len() {
            return Err(fmt::Error);
        }
        c.encode_utf8(&mut self.buf[self.len..next]);
        self.len = next;
        Ok(())
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"HCK1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut total_bytes_out = 0u64;
    let mut sb = StackBuf::new();

    for _ in 0..count {
        if pos >= n {
            return None;
        }
        let rlen = data[pos] as usize;
        pos += 1;
        if pos + rlen > n {
            return None;
        }
        let slice = &data[pos..pos + rlen];
        pos += rlen;

        let s = str::from_utf8(slice).ok()?;

        sb.clear();
        write!(sb, "{}", AsSnakeCase(s)).ok()?;
        let b1 = sb.as_bytes();
        total_bytes_out += b1.len() as u64;
        h = fold_bytes(mix(h, b1.len() as u64), b1);

        sb.clear();
        write!(sb, "{}", AsShoutySnakeCase(s)).ok()?;
        let b2 = sb.as_bytes();
        total_bytes_out += b2.len() as u64;
        h = fold_bytes(mix(h, b2.len() as u64), b2);

        sb.clear();
        write!(sb, "{}", AsKebabCase(s)).ok()?;
        let b3 = sb.as_bytes();
        total_bytes_out += b3.len() as u64;
        h = fold_bytes(mix(h, b3.len() as u64), b3);

        sb.clear();
        write!(sb, "{}", AsShoutyKebabCase(s)).ok()?;
        let b4 = sb.as_bytes();
        total_bytes_out += b4.len() as u64;
        h = fold_bytes(mix(h, b4.len() as u64), b4);

        sb.clear();
        write!(sb, "{}", AsUpperCamelCase(s)).ok()?;
        let b5 = sb.as_bytes();
        total_bytes_out += b5.len() as u64;
        h = fold_bytes(mix(h, b5.len() as u64), b5);

        sb.clear();
        write!(sb, "{}", AsLowerCamelCase(s)).ok()?;
        let b6 = sb.as_bytes();
        total_bytes_out += b6.len() as u64;
        h = fold_bytes(mix(h, b6.len() as u64), b6);

        sb.clear();
        write!(sb, "{}", AsTitleCase(s)).ok()?;
        let b7 = sb.as_bytes();
        total_bytes_out += b7.len() as u64;
        h = fold_bytes(mix(h, b7.len() as u64), b7);

        sb.clear();
        write!(sb, "{}", AsTrainCase(s)).ok()?;
        let b8 = sb.as_bytes();
        total_bytes_out += b8.len() as u64;
        h = fold_bytes(mix(h, b8.len() as u64), b8);
    }

    if pos != n {
        return None;
    }

    h = mix(h, count as u64);
    h = mix(h, total_bytes_out);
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
