use jiff::tz::TimeZone;
use syslog_loose::{ProcId, Protocol, Variant, parse_message_with_year_exact_tz};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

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
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut count_5424 = 0u64;
    let mut count_3164 = 0u64;
    let mut total_sd_elems = 0u64;
    let mut total_sd_params = 0u64;
    let mut total_msg_bytes = 0u64;

    let mut start = 0usize;
    for i in 0..=n {
        if i == n || data[i] == b'\n' {
            if i == start {
                return REJECTED;
            }
            let line = match core::str::from_utf8(&data[start..i]) {
                Ok(s) => s,
                Err(_) => return REJECTED,
            };

            let msg = match parse_message_with_year_exact_tz(
                line,
                |_| 2026,
                Some(TimeZone::UTC),
                Variant::Either,
            ) {
                Ok(m) => m,
                Err(_) => return REJECTED,
            };

            let fac = match msg.facility {
                Some(f) => f as u8 as u64,
                None => return REJECTED,
            };
            let sev = match msg.severity {
                Some(s) => s as u8 as u64,
                None => return REJECTED,
            };

            match msg.protocol {
                Protocol::RFC5424(ver) => {
                    count_5424 += 1;
                    h = mix(h, 5424);
                    h = mix(h, ver as u64);
                }
                Protocol::RFC3164 => {
                    count_3164 += 1;
                    h = mix(h, 3164);
                    h = mix(h, 0);
                }
            }

            h = mix(h, fac);
            h = mix(h, sev);
            h = fold_opt_str(h, msg.hostname);
            h = fold_opt_str(h, msg.appname);
            match &msg.procid {
                None => {
                    h = mix(h, 0);
                }
                Some(ProcId::PID(pid)) => {
                    let s = pid.to_string();
                    h = fold_str(mix(h, 1), &s);
                }
                Some(ProcId::Name(name)) => {
                    h = fold_str(mix(h, 1), name);
                }
            }
            h = fold_opt_str(h, msg.msgid);

            let sd_len = msg.structured_data.len() as u64;
            total_sd_elems += sd_len;
            h = mix(h, sd_len);
            for el in &msg.structured_data {
                h = fold_str(h, el.id);
                let plen = el.params.len() as u64;
                total_sd_params += plen;
                h = mix(h, plen);
                for (k, v) in el.params() {
                    h = fold_str(h, k);
                    h = fold_str(h, &v);
                }
            }

            total_msg_bytes += msg.msg.len() as u64;
            h = fold_str(h, msg.msg);

            start = i + 1;
        }
    }

    if count_5424 + count_3164 == 0 {
        return REJECTED;
    }
    h = mix(h, count_5424);
    h = mix(h, count_3164);
    h = mix(h, total_sd_elems);
    h = mix(h, total_sd_params);
    h = mix(h, total_msg_bytes);
    h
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
