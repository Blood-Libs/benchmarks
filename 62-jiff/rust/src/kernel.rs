use jiff::fmt::{friendly, rfc2822, temporal};
use jiff::{RoundMode, Span, TimestampRound, Unit};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const TAG_BLOCK1: u64 = 0x6201_0001;
const TAG_BLOCK2: u64 = 0x6202_0002;
const TAG_BLOCK3: u64 = 0x6203_0003;
const TAG_BLOCK4: u64 = 0x6204_0004;

const DT_PARSER: temporal::DateTimeParser = temporal::DateTimeParser::new();
const DT_PRINTER: temporal::DateTimePrinter = temporal::DateTimePrinter::new();
const ISO_SPAN_PARSER: temporal::SpanParser = temporal::SpanParser::new();
const SPAN_PRINTER: temporal::SpanPrinter = temporal::SpanPrinter::new();
const FRIENDLY_SPAN_PARSER: friendly::SpanParser = friendly::SpanParser::new();
const RFC2822_PARSER: rfc2822::DateTimeParser = rfc2822::DateTimeParser::new();

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn mix_i64(h: u64, v: i64) -> u64 {
    (h ^ (v as u64)).wrapping_mul(FNV_PRIME)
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
fn find_byte(data: &[u8], start: usize, end: usize, target: u8) -> usize {
    let mut i = start;
    while i < end {
        if data[i] == target {
            return i;
        }
        i += 1;
    }
    end
}

#[inline]
fn find_double_zero(data: &[u8], start: usize, end: usize) -> usize {
    if end <= start + 1 {
        return end;
    }
    let mut i = start;
    let limit = end - 1;
    while i < limit {
        if data[i] == 0 && data[i + 1] == 0 {
            return i;
        }
        i += 1;
    }
    end
}

#[inline]
fn is_iso_duration(line: &[u8]) -> bool {
    let n = line.len();
    if n == 0 {
        return false;
    }
    let b0 = line[0];
    if b0 == b'P' || b0 == b'p' {
        return true;
    }
    if (b0 == b'+' || b0 == b'-') && n >= 2 {
        let b1 = line[1];
        return b1 == b'P' || b1 == b'p';
    }
    false
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 10 {
        return REJECTED;
    }

    // Locate the 3 `\x00\x00` separators partitioning the 4 blocks.
    let sep1 = find_double_zero(data, 0, n);
    if sep1 == 0 || sep1 + 2 >= n {
        return REJECTED;
    }
    let b2_start = sep1 + 2;
    let sep2 = find_double_zero(data, b2_start, n);
    if sep2 == b2_start || sep2 + 2 >= n {
        return REJECTED;
    }
    let b3_start = sep2 + 2;
    let sep3 = find_double_zero(data, b3_start, n);
    if sep3 == b3_start || sep3 + 2 >= n {
        return REJECTED;
    }
    let b4_start = sep3 + 2;
    if b4_start >= n {
        return REJECTED;
    }
    if find_double_zero(data, b4_start, n) != n {
        return REJECTED;
    }

    // --- Stage 1: RFC 3339 / ISO 8601 Timestamps -> parse + HalfExpand minute round + ISO 8601 format ---
    let mut h = mix(FNV_OFFSET, TAG_BLOCK1);
    let round_opts = TimestampRound::new()
        .smallest(Unit::Minute)
        .mode(RoundMode::HalfExpand)
        .increment(1);
    let mut count1: u64 = 0;
    let mut pos: usize = 0;
    while pos < sep1 {
        let nl = find_byte(data, pos, sep1, b'\n');
        if nl == pos {
            return REJECTED;
        }
        let line = &data[pos..nl];
        let ts = match DT_PARSER.parse_timestamp(line) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let rounded = match ts.round(round_opts) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let iso = DT_PRINTER.timestamp_to_string(&rounded);
        h = mix_i64(h, ts.as_second());
        h = mix_i64(h, ts.subsec_nanosecond() as i64);
        h = mix_i64(h, rounded.as_second());
        h = fold_str(h, &iso);
        count1 += 1;
        if nl == sep1 {
            pos = sep1;
        } else {
            pos = nl + 1;
            if pos == sep1 {
                return REJECTED;
            }
        }
    }
    if count1 == 0 {
        return REJECTED;
    }
    h = mix(h, count1);

    // --- Stage 2: Civil Date pairs (`YYYY-MM-DD|YYYY-MM-DD`) -> until(Year) + ISOWeekDate + add(3mo 17d) ---
    h = mix(h, TAG_BLOCK2);
    let add_span = Span::new().months(3).days(17);
    let mut count2: u64 = 0;
    pos = b2_start;
    while pos < sep2 {
        let nl = find_byte(data, pos, sep2, b'\n');
        if nl == pos {
            return REJECTED;
        }
        let pipe = find_byte(data, pos, nl, b'|');
        if pipe == pos || pipe >= nl - 1 {
            return REJECTED;
        }
        let d1 = match DT_PARSER.parse_date(&data[pos..pipe]) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let d2 = match DT_PARSER.parse_date(&data[(pipe + 1)..nl]) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let diff = match d1.until((Unit::Year, d2)) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let w1 = d1.iso_week_date();
        let w2 = d2.iso_week_date();
        let a1 = match d1.checked_add(add_span) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let a2 = match d2.checked_add(add_span) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        h = mix_i64(h, diff.get_years() as i64);
        h = mix_i64(h, diff.get_months() as i64);
        h = mix_i64(h, diff.get_days() as i64);
        h = mix_i64(h, w1.year() as i64);
        h = mix_i64(h, w1.week() as i64);
        h = mix_i64(h, w1.weekday().to_monday_one_offset() as i64);
        h = mix_i64(h, w2.year() as i64);
        h = mix_i64(h, w2.week() as i64);
        h = mix_i64(h, w2.weekday().to_monday_one_offset() as i64);
        h = mix_i64(h, a1.year() as i64);
        h = mix_i64(h, a1.month() as i64);
        h = mix_i64(h, a1.day() as i64);
        h = mix_i64(h, a2.year() as i64);
        h = mix_i64(h, a2.month() as i64);
        h = mix_i64(h, a2.day() as i64);

        count2 += 1;
        if nl == sep2 {
            pos = sep2;
        } else {
            pos = nl + 1;
            if pos == sep2 {
                return REJECTED;
            }
        }
    }
    if count2 == 0 {
        return REJECTED;
    }
    h = mix(h, count2);

    // --- Stage 3: ISO 8601 & Friendly Durations -> parse Span + format canonical ISO 8601 ---
    h = mix(h, TAG_BLOCK3);
    let mut count3: u64 = 0;
    pos = b3_start;
    while pos < sep3 {
        let nl = find_byte(data, pos, sep3, b'\n');
        if nl == pos {
            return REJECTED;
        }
        let line = &data[pos..nl];
        let sp = if is_iso_duration(line) {
            match ISO_SPAN_PARSER.parse_span(line) {
                Ok(v) => v,
                Err(_) => return REJECTED,
            }
        } else {
            match FRIENDLY_SPAN_PARSER.parse_span(line) {
                Ok(v) => v,
                Err(_) => return REJECTED,
            }
        };
        let iso = SPAN_PRINTER.span_to_string(&sp);

        h = mix_i64(h, sp.get_years() as i64);
        h = mix_i64(h, sp.get_months() as i64);
        h = mix_i64(h, sp.get_weeks() as i64);
        h = mix_i64(h, sp.get_days() as i64);
        h = mix_i64(h, sp.get_hours() as i64);
        h = mix_i64(h, sp.get_minutes());
        h = mix_i64(h, sp.get_seconds());
        h = mix_i64(h, sp.get_milliseconds());
        h = mix_i64(h, sp.get_microseconds());
        h = mix_i64(h, sp.get_nanoseconds());
        h = fold_str(h, &iso);

        count3 += 1;
        if nl == sep3 {
            pos = sep3;
        } else {
            pos = nl + 1;
            if pos == sep3 {
                return REJECTED;
            }
        }
    }
    if count3 == 0 {
        return REJECTED;
    }
    h = mix(h, count3);

    // --- Stage 4: RFC 2822 Timestamps -> parse Timestamp (secs, nanos) ---
    h = mix(h, TAG_BLOCK4);
    let mut count4: u64 = 0;
    pos = b4_start;
    while pos < n {
        let nl = find_byte(data, pos, n, b'\n');
        if nl == pos {
            return REJECTED;
        }
        let line = &data[pos..nl];
        let ts = match RFC2822_PARSER.parse_timestamp(line) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        h = mix_i64(h, ts.as_second());
        h = mix_i64(h, ts.subsec_nanosecond() as i64);

        count4 += 1;
        if nl == n {
            pos = n;
        } else {
            pos = nl + 1;
            if pos == n {
                return REJECTED;
            }
        }
    }
    if count4 == 0 {
        return REJECTED;
    }
    h = mix(h, count4);

    mix(h, count1 + count2 + count3 + count4)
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
