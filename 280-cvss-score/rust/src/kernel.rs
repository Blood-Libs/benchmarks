use core::fmt::{self, Write as _};
use core::str;

use cvss::{Cvss, Severity};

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
fn severity_code(sev: Severity) -> u64 {
    match sev {
        Severity::None => 0,
        Severity::Low => 1,
        Severity::Medium => 2,
        Severity::High => 3,
        Severity::Critical => 4,
    }
}

/// Zero-allocation stack buffer implementing `core::fmt::Write`.
struct StackBuf {
    buf: [u8; 256],
    len: usize,
}

impl StackBuf {
    #[inline(always)]
    fn new() -> Self {
        Self {
            buf: [0u8; 256],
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
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"CVS1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_ok = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut ok_count = 0u64;
    let mut err_count = 0u64;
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

        let parsed = str::from_utf8(slice).ok().and_then(|s| s.parse::<Cvss>().ok());
        if let Some(vec) = parsed {
            ok_count += 1;
            let tenths = (vec.score() * 10.0).round() as u64;
            let sev_code = severity_code(vec.severity());
            h = mix(h, 1);
            h = mix(h, tenths);
            h = mix(h, sev_code);

            sb.clear();
            write!(sb, "{}", vec).ok()?;
            let fb = sb.as_bytes();
            h = fold_bytes(mix(h, fb.len() as u64), fb);
        } else {
            err_count += 1;
            h = mix(h, 0);
        }
    }

    if pos != n || ok_count != expected_ok {
        return None;
    }

    h = mix(h, ok_count);
    h = mix(h, err_count);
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
