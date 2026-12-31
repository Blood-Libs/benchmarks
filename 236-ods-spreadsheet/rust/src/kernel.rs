use std::fmt::{self, Write as FmtWrite};

use spreadsheet_ods::{read_ods_buf, Value};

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
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s.as_bytes()),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn canonical_f64_bits(v: f64) -> u64 {
    let bits = v.to_bits();
    if bits == 0x8000_0000_0000_0000 { 0 } else { bits }
}

/// Zero-allocation stack buffer for formatting `chrono::NaiveDateTime` without
/// depending directly on `chrono` or heap-allocating a `String`.
struct StackBuf {
    buf: [u8; 40],
    len: usize,
}

impl StackBuf {
    #[inline(always)]
    fn new() -> Self {
        Self {
            buf: [0u8; 40],
            len: 0,
        }
    }

    #[inline(always)]
    fn as_bytes(&self) -> &[u8] {
        &self.buf[..self.len]
    }
}

impl FmtWrite for StackBuf {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        let bytes = s.as_bytes();
        let avail = self.buf.len().saturating_sub(self.len);
        let n = bytes.len().min(avail);
        self.buf[self.len..self.len + n].copy_from_slice(&bytes[..n]);
        self.len += n;
        Ok(())
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let wb = match read_ods_buf(data) {
        Ok(w) => w,
        Err(_) => return REJECTED,
    };
    let total_sheets = wb.num_sheets() as u64;
    if total_sheets == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut total_cells: u64 = 0;

    for si in 0..wb.num_sheets() {
        let sheet = wb.sheet(si);
        h = mix(h, 0x1001);
        h = fold_str(h, sheet.name().as_bytes());

        for ((row, col), cell) in sheet.iter() {
            let val = cell.value();
            let formula = cell.formula().map(|s| s.as_str());
            if matches!(val, Value::Empty) && formula.is_none() {
                continue;
            }
            total_cells += 1;
            h = mix(h, row as u64);
            h = mix(h, col as u64);
            match val {
                Value::Empty => {
                    h = mix(h, 0);
                }
                Value::Number(v) => {
                    h = mix(mix(h, 1), canonical_f64_bits(*v));
                }
                Value::Percentage(v) => {
                    h = mix(mix(h, 2), canonical_f64_bits(*v));
                }
                Value::Currency(v, code) => {
                    h = fold_str(mix(mix(h, 3), canonical_f64_bits(*v)), code.as_bytes());
                }
                Value::DateTime(dt) => {
                    // `chrono::NaiveDateTime`'s Display formats "YYYY-MM-DD HH:MM:SS[.fff]".
                    // Date-only ODF cells (`YYYY-MM-DD`) have midnight time " 00:00:00".
                    let mut sb = StackBuf::new();
                    let _ = write!(sb, "{}", dt);
                    let raw = sb.as_bytes();
                    let iso = if raw.len() == 19 && &raw[10..] == b" 00:00:00" {
                        &raw[..10]
                    } else {
                        raw
                    };
                    h = fold_str(mix(h, 4), iso);
                }
                Value::TimeDuration(dur) => {
                    let mut sb = StackBuf::new();
                    let _ = write!(sb, "{}", dur);
                    h = fold_str(mix(h, 5), sb.as_bytes());
                }
                Value::Boolean(b) => {
                    h = mix(mix(h, 6), if *b { 1 } else { 0 });
                }
                Value::Text(s) => {
                    h = fold_str(mix(h, 7), s.as_bytes());
                }
                Value::TextXml(_) => {
                    let cow = val.as_cow_str_or("");
                    h = fold_str(mix(h, 7), cow.as_bytes());
                }
            }
            h = fold_opt_str(h, formula);
            h = mix(h, 0xffff_0001);
        }
        h = mix(h, 0xffff_0002);
    }

    h = mix(h, total_sheets);
    h = mix(h, total_cells);
    if h == REJECTED { h ^ 1 } else { h }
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
