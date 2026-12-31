use core::fmt::Write as _;
use std::time::UNIX_EPOCH;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

struct StackBuf<const N: usize> {
    buf: [u8; N],
    len: usize,
}

impl<const N: usize> StackBuf<N> {
    #[inline(always)]
    fn new() -> Self {
        Self {
            buf: [0u8; N],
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

impl<const N: usize> core::fmt::Write for StackBuf<N> {
    #[inline(always)]
    fn write_str(&mut self, s: &str) -> core::fmt::Result {
        let bytes = s.as_bytes();
        let end = self.len.checked_add(bytes.len()).ok_or(core::fmt::Error)?;
        if end > N {
            return Err(core::fmt::Error);
        }
        self.buf[self.len..end].copy_from_slice(bytes);
        self.len = end;
        Ok(())
    }
}

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let total = data.len();
    if total < 12 || &data[0..4] != b"HTM1" {
        return REJECTED;
    }
    let dur_count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let ts_count = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as usize;
    if dur_count == 0 || ts_count == 0 {
        return REJECTED;
    }

    let mut pos: usize = 12;
    let mut h: u64 = FNV_OFFSET;
    let mut dur_buf = StackBuf::<128>::new();
    let mut ts_buf = StackBuf::<64>::new();

    // Phase 1: parse + format all human durations (zero heap allocations)
    for _ in 0..dur_count {
        if pos + 2 > total {
            return REJECTED;
        }
        let slen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pos + slen > total {
            return REJECTED;
        }
        let s = match core::str::from_utf8(&data[pos..pos + slen]) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        pos += slen;

        let d = match humantime::parse_duration(s) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        h = mix(h, d.as_secs());
        h = mix(h, d.subsec_nanos() as u64);

        dur_buf.clear();
        if write!(&mut dur_buf, "{}", humantime::format_duration(d)).is_err() {
            return REJECTED;
        }
        let out = dur_buf.as_bytes();
        h = mix(h, out.len() as u64);
        h = fold_bytes(h, out);
    }

    // Phase 2: parse + format all RFC 3339 timestamps (zero heap allocations)
    for ti in 0..ts_count {
        if pos + 3 > total {
            return REJECTED;
        }
        let mode = data[pos];
        let slen = u16::from_le_bytes([data[pos + 1], data[pos + 2]]) as usize;
        pos += 3;
        if pos + slen > total {
            return REJECTED;
        }
        let s = match core::str::from_utf8(&data[pos..pos + slen]) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        pos += slen;

        let st = match mode {
            0 => match humantime::parse_rfc3339(s) {
                Ok(v) => v,
                Err(_) => return REJECTED,
            },
            1 => match humantime::parse_rfc3339_weak(s) {
                Ok(v) => v,
                Err(_) => return REJECTED,
            },
            _ => return REJECTED,
        };
        let since = match st.duration_since(UNIX_EPOCH) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        h = mix(h, since.as_secs());
        h = mix(h, since.subsec_nanos() as u64);

        ts_buf.clear();
        let res = match ti % 5 {
            0 => write!(&mut ts_buf, "{}", humantime::format_rfc3339(st)),
            1 => write!(&mut ts_buf, "{}", humantime::format_rfc3339_seconds(st)),
            2 => write!(&mut ts_buf, "{}", humantime::format_rfc3339_millis(st)),
            3 => write!(&mut ts_buf, "{}", humantime::format_rfc3339_micros(st)),
            _ => write!(&mut ts_buf, "{}", humantime::format_rfc3339_nanos(st)),
        };
        if res.is_err() {
            return REJECTED;
        }
        let out = ts_buf.as_bytes();
        h = mix(h, out.len() as u64);
        h = fold_bytes(h, out);
    }

    if pos != total {
        return REJECTED;
    }
    h = mix(h, dur_count as u64);
    h = mix(h, ts_count as u64);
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
