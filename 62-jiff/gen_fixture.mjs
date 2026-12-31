#!/usr/bin/env node
// Deterministic fixture generator & independent reference oracle for 62-jiff benchmark
// (RFC 3339/ISO 8601 Timestamp parse + HalfExpand minute rounding + ISO 8601 format,
//  Civil Date pairs parse + Date::until(Year) + ISOWeekDate + Date + 3mo 17d end-of-month clamping,
//  ISO 8601 & Friendly Span parse + canonical ISO 8601 format,
//  RFC 2822 email/HTTP Timestamp parse).
//
// Emits 4 blocks separated by `\x00\x00` (~38-45 KB total):
//   Block 1: 300 RFC 3339 / ISO 8601 timestamps (varied offsets Z, -03:00, +05:30, ..., nanos)
//   Block 2: 250 ISO 8601 civil date pairs (`YYYY-MM-DD|YYYY-MM-DD`)
//   Block 3: 250 ISO 8601 (125) and Friendly (125) durations
//   Block 4: 150 RFC 2822 timestamps (strict consistent weekday, numeric & obsolete zones, comments)
//
// Zero Math.random(), zero wall-clock timestamps: 100% byte-for-byte deterministic.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const COUNT_TS = 300;
const COUNT_DATES = 250;
const COUNT_SPANS = 250;
const COUNT_RFC2822 = 150;

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

const TAG_BLOCK1 = 0x62010001n;
const TAG_BLOCK2 = 0x62020002n;
const TAG_BLOCK3 = 0x62030003n;
const TAG_BLOCK4 = 0x62040004n;

function mix64(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function mixI64(h, v) {
  return mix64(h, BigInt.asUintN(64, BigInt(v)));
}

function foldBytes64(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr64(h0, str) {
  const b = Buffer.from(str, "utf8");
  return foldBytes64(mix64(h0, BigInt(b.length)), b);
}

// Deterministic 32-bit PRNG (Mulberry32).
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// --- Independent Proleptic Gregorian Calendar Oracle ---

function isLeapYear(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y, m) {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  if (m === 4 || m === 6 || m === 9 || m === 11) return 30;
  return 31;
}

function dayOfYear(y, m, d) {
  const cumNoLeap = [0, 0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const cumLeap = [0, 0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
  return (isLeapYear(y) ? cumLeap[m] : cumNoLeap[m]) + d;
}

// Howard Hinnant civil-from-days / days-from-civil (independent of Neri-Schneider in Blood)
function dateToEpochDays(y, m, d) {
  const yr = m <= 2 ? y - 1 : y;
  const era = Math.floor(yr / 400);
  const yoe = yr - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function epochDaysToDate(z) {
  const z2 = z + 719468;
  const era = Math.floor(z2 / 146097);
  const doe = z2 - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365
  );
  let y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  if (m <= 2) y += 1;
  return { year: y, month: m, day: d };
}

// 1 = Monday .. 7 = Sunday
function weekdayIso(y, m, d) {
  const days = dateToEpochDays(y, m, d);
  // 1970-01-01 is Thursday (mon0 = 3)
  const mon0 = (((days + 3) % 7) + 7) % 7;
  return mon0 + 1;
}

function isLongIsoYear(y) {
  const wd = weekdayIso(y, 12, 31);
  return wd === 4 || (isLeapYear(y) && wd === 5);
}

function isoWeekDate(y, m, d) {
  const doy = dayOfYear(y, m, d);
  const wd = weekdayIso(y, m, d);
  const thursday = doy + 4 - wd;
  const week = Math.trunc((thursday + 6) / 7);
  if (week >= 1 && week <= 52) {
    return { year: y, week, weekday: wd };
  }
  if (week === 0) {
    const py = y - 1;
    return { year: py, week: isLongIsoYear(py) ? 53 : 52, weekday: wd };
  }
  if (isLongIsoYear(y)) {
    return { year: y, week, weekday: wd };
  }
  return { year: y + 1, week: 1, weekday: wd };
}

function dateAddMonthsDays(d, addMonths, addDays) {
  const totalMonths = (d.month - 1) + addMonths;
  const carryYears = Math.floor(totalMonths / 12);
  const newMonth = (((totalMonths % 12) + 12) % 12) + 1;
  const newYear = d.year + carryYears;
  const clampedDay = Math.min(d.day, daysInMonth(newYear, newMonth));
  const ep = dateToEpochDays(newYear, newMonth, clampedDay) + addDays;
  return epochDaysToDate(ep);
}

function monthStepOne(y, m, delta) {
  const nm = m + delta;
  if (nm < 1) return [y - 1, nm + 12];
  if (nm > 12) return [y + 1, nm - 12];
  return [y, nm];
}

// Mirrors Temporal / Jiff Date::until((Unit::Year, d2))
function dateUntilYear(d1, d2) {
  if (d1.year === d2.year && d1.month === d2.month && d1.day === d2.day) {
    return { years: 0, months: 0, days: 0 };
  }
  const year1 = d1.year;
  const month1 = d1.month;
  const day1 = d1.day;
  let year2 = d2.year;
  let month2 = d2.month;
  const day2 = d2.day;

  let years = year2 - year1;
  let months = month2 - month1;
  let days = day2 - day1;

  if (years !== 0 || months !== 0) {
    const sign = years !== 0 ? (years > 0 ? 1 : -1) : (months > 0 ? 1 : -1);
    let dim2 = daysInMonth(year2, month2);
    let dayCorrect = 0;
    const daySign = days > 0 ? 1 : days < 0 ? -1 : 0;
    if (daySign === -sign) {
      [year2, month2] = monthStepOne(year2, month2, -sign);
      years = year2 - year1;
      months = month2 - month1;
      const origDim2 = dim2;
      dim2 = daysInMonth(year2, month2);
      dayCorrect = sign < 0 ? -origDim2 : dim2;
    }
    const day0Trunc = Math.min(day1, dim2);
    days = day2 - day0Trunc + dayCorrect;
    if (years !== 0) {
      months = month2 - month1;
      const mSign = months > 0 ? 1 : months < 0 ? -1 : 0;
      if (mSign === -sign) {
        year2 -= sign;
        years = year2 - year1;
        months = (month2 - month1) + sign * 12;
      }
    }
  }
  return { years, months, days };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function pad4(n) {
  return String(n).padStart(4, "0");
}

function formatDateIso(d) {
  return `${pad4(d.year)}-${pad2(d.month)}-${pad2(d.day)}`;
}

function formatFraction(nanos) {
  if (nanos === 0) return "";
  return "." + String(nanos).padStart(9, "0").replace(/0+$/, "");
}

function formatTimestampUtcIso(secsBig, nanos) {
  let floorSecs = secsBig;
  let civilNanos = nanos;
  if (civilNanos < 0) {
    floorSecs -= 1n;
    civilNanos += 1_000_000_000;
  }
  let epochDays = floorSecs / 86400n;
  let sod = floorSecs % 86400n;
  if (sod < 0n) {
    sod += 86400n;
    epochDays -= 1n;
  }
  const d = epochDaysToDate(Number(epochDays));
  const sodNum = Number(sod);
  const hh = Math.floor(sodNum / 3600);
  const mm = Math.floor((sodNum % 3600) / 60);
  const ss = sodNum % 60;
  return `${formatDateIso(d)}T${pad2(hh)}:${pad2(mm)}:${pad2(ss)}${formatFraction(civilNanos)}Z`;
}

// Round positive Timestamp (secs >= 0, nanos >= 0) to nearest minute with HalfExpand (ties -> up)
function roundTimestampMinuteHalfExpand(secsBig, nanos) {
  if (secsBig < 0n || nanos < 0) {
    throw new Error("Block 1 timestamps must be strictly post-epoch (>= 1970-01-01T00:00:00Z)");
  }
  const totalNs = secsBig * 1_000_000_000n + BigInt(nanos);
  const step = 60_000_000_000n;
  const q = totalNs / step;
  const r = totalNs % step;
  const roundedQ = r * 2n >= step ? q + 1n : q;
  return roundedQ * 60n;
}

function formatSpanIso(sp) {
  const fields = [
    sp.years, sp.months, sp.weeks, sp.days,
    sp.hours, sp.minutes, sp.seconds,
    sp.milliseconds, sp.microseconds, sp.nanoseconds,
  ];
  if (fields.every((x) => x === 0)) {
    return "PT0S";
  }
  const neg = fields.some((x) => x < 0);
  const a = {
    years: Math.abs(sp.years),
    months: Math.abs(sp.months),
    weeks: Math.abs(sp.weeks),
    days: Math.abs(sp.days),
    hours: Math.abs(sp.hours),
    minutes: Math.abs(sp.minutes),
    seconds: Math.abs(sp.seconds),
    milliseconds: Math.abs(sp.milliseconds),
    microseconds: Math.abs(sp.microseconds),
    nanoseconds: Math.abs(sp.nanoseconds),
  };
  let out = neg ? "-P" : "P";
  if (a.years) out += `${a.years}Y`;
  if (a.months) out += `${a.months}M`;
  if (a.weeks) out += `${a.weeks}W`;
  if (a.days) out += `${a.days}D`;
  const hasSub = a.seconds !== 0 || a.milliseconds !== 0 || a.microseconds !== 0 || a.nanoseconds !== 0;
  if (a.hours !== 0 || a.minutes !== 0 || hasSub) {
    out += "T";
    if (a.hours) out += `${a.hours}H`;
    if (a.minutes) out += `${a.minutes}M`;
    if (hasSub) {
      const totalNs =
        BigInt(a.seconds) * 1_000_000_000n +
        BigInt(a.milliseconds) * 1_000_000n +
        BigInt(a.microseconds) * 1_000n +
        BigInt(a.nanoseconds);
      const wholeS = totalNs / 1_000_000_000n;
      const remNs = Number(totalNs % 1_000_000_000n);
      out += `${wholeS}${formatFraction(remNs)}S`;
    }
  }
  return out;
}

// --- Block 1: 300 RFC 3339 / ISO 8601 Timestamps ---

const OFFSETS = [
  { label: "Z", secs: 0, tz: "[Etc/UTC]" },
  { label: "-03:00", secs: -3 * 3600, tz: "[America/Sao_Paulo]" },
  { label: "+05:30", secs: 5 * 3600 + 30 * 60, tz: "[Asia/Kolkata]" },
  { label: "+00:00", secs: 0, tz: "[Europe/London]" },
  { label: "+09:00", secs: 9 * 3600, tz: "[Asia/Tokyo]" },
  { label: "-05:00", secs: -5 * 3600, tz: "[America/New_York]" },
  { label: "+01:00", secs: 1 * 3600, tz: "[Europe/Paris]" },
  { label: "-08:00", secs: -8 * 3600, tz: "[America/Los_Angeles]" },
  { label: "+02:00", secs: 2 * 3600, tz: "[Europe/Berlin]" },
  { label: "+12:45", secs: 12 * 3600 + 45 * 60, tz: "[Pacific/Chatham]" },
  { label: "-04:00", secs: -4 * 3600, tz: "[America/Manaus]" },
  { label: "+03:30", secs: 3 * 3600 + 30 * 60, tz: "[Asia/Tehran]" },
  { label: "-07:00", secs: -7 * 3600, tz: "[America/Denver]" },
  { label: "+14:00", secs: 14 * 3600, tz: "[Pacific/Kiritimati]" },
  { label: "-11:00", secs: -11 * 3600, tz: "[Pacific/Pago_Pago]" },
  { label: "+05:45", secs: 5 * 3600 + 45 * 60, tz: "[Asia/Kathmandu]" },
  { label: "-03:30", secs: -(3 * 3600 + 30 * 60), tz: "[America/St_Johns]" },
  { label: "+08:00", secs: 8 * 3600, tz: "[Asia/Singapore]" },
];

function buildBlock1(rng) {
  const entries = [];

  // Handcrafted edge cases first (ties, sub-nanosecond boundaries, leap-year & year-end rollovers)
  const curated = [
    { y: 2026, m: 12, d: 30, hh: 19, mm: 57, ss: 30, ns: 0, fracDigits: 0, off: OFFSETS[0], ann: "" },
    { y: 2026, m: 12, d: 30, hh: 19, mm: 57, ss: 29, ns: 999_999_999, fracDigits: 9, off: OFFSETS[0], ann: "" },
    { y: 2026, m: 12, d: 30, hh: 19, mm: 57, ss: 30, ns: 1, fracDigits: 9, off: OFFSETS[0], ann: "" },
    { y: 2024, m: 2, d: 28, hh: 23, mm: 59, ss: 45, ns: 500_000_000, fracDigits: 3, off: OFFSETS[0], ann: "" },
    { y: 2024, m: 2, d: 29, hh: 23, mm: 59, ss: 30, ns: 0, fracDigits: 9, off: OFFSETS[0], ann: "[Etc/UTC][u-ca=iso8601]" },
    { y: 2025, m: 12, d: 31, hh: 23, mm: 59, ss: 30, ns: 0, fracDigits: 6, off: OFFSETS[0], ann: "" },
    { y: 2026, m: 6, d: 30, hh: 20, mm: 59, ss: 35, ns: 123_456_789, fracDigits: 9, off: OFFSETS[1], ann: "[America/Sao_Paulo][u-ca=iso8601]" },
    { y: 2023, m: 1, d: 1, hh: 2, mm: 29, ss: 30, ns: 0, fracDigits: 3, off: OFFSETS[2], ann: "[Asia/Kolkata]" },
    { y: 2000, m: 2, d: 29, hh: 12, mm: 0, ss: 0, ns: 0, fracDigits: 0, off: OFFSETS[3], ann: "" },
    { y: 1999, m: 12, d: 31, hh: 23, mm: 59, ss: 59, ns: 999_999_999, fracDigits: 9, off: OFFSETS[0], ann: "" },
    { y: 2038, m: 1, d: 19, hh: 3, mm: 14, ss: 7, ns: 500_000_000, fracDigits: 1, off: OFFSETS[0], ann: "" },
    { y: 2026, m: 12, d: 30, hh: 16, mm: 57, ss: 28, ns: 123_456_789, fracDigits: 9, off: OFFSETS[1], ann: "[America/Sao_Paulo]" },
  ];

  function makeTsEntry(rec) {
    let fracStr = "";
    if (rec.fracDigits > 0) {
      const full9 = String(rec.ns).padStart(9, "0");
      fracStr = "." + full9.slice(0, rec.fracDigits);
    }
    const text = `${pad4(rec.y)}-${pad2(rec.m)}-${pad2(rec.d)}T${pad2(rec.hh)}:${pad2(rec.mm)}:${pad2(rec.ss)}${fracStr}${rec.off.label}${rec.ann || ""}`;
    const localSecs =
      BigInt(dateToEpochDays(rec.y, rec.m, rec.d)) * 86400n +
      BigInt(rec.hh * 3600 + rec.mm * 60 + rec.ss);
    const utcSecs = localSecs - BigInt(rec.off.secs);
    const roundedSecs = roundTimestampMinuteHalfExpand(utcSecs, rec.ns);
    const roundedIso = formatTimestampUtcIso(roundedSecs, 0);
    return { text, utcSecs, nanos: rec.ns, roundedSecs, roundedIso };
  }

  for (const c of curated) {
    entries.push(makeTsEntry(c));
  }

  while (entries.length < COUNT_TS) {
    const idx = entries.length;
    const y = 1971 + (rng() % 69); // 1971..2039 (always strictly post-epoch for all offsets)
    const m = 1 + (rng() % 12);
    const maxD = daysInMonth(y, m);
    const d = (idx % 7 === 0) ? maxD : (1 + (rng() % maxD));
    const hh = rng() % 24;
    const mm = (idx % 11 === 0) ? 59 : (rng() % 60);
    let ss;
    let ns;
    let fracDigits;
    const pattern = idx % 8;
    if (pattern === 0) {
      // Exact half-minute tie
      ss = 30;
      ns = 0;
      fracDigits = (idx % 16 === 0) ? 9 : 0;
    } else if (pattern === 1) {
      // Full 9-digit nanosecond precision
      ss = rng() % 60;
      ns = 1 + (rng() % 999_999_999);
      fracDigits = 9;
    } else if (pattern === 2) {
      // Microsecond precision (6 digits)
      ss = rng() % 60;
      ns = (rng() % 1_000_000) * 1_000;
      fracDigits = 6;
    } else if (pattern === 3) {
      // Millisecond precision (3 digits)
      ss = rng() % 60;
      ns = (rng() % 1_000) * 1_000_000;
      fracDigits = 3;
    } else if (pattern === 4) {
      // Just below / above tie boundary
      ss = (idx & 1) === 0 ? 29 : 30;
      ns = (idx & 1) === 0 ? 999_999_999 : 1;
      fracDigits = 9;
    } else if (pattern === 5) {
      // Single fractional digit
      ss = rng() % 60;
      ns = (1 + (rng() % 9)) * 100_000_000;
      fracDigits = 1;
    } else if (pattern === 6) {
      // Exact minute boundary
      ss = 0;
      ns = 0;
      fracDigits = 0;
    } else {
      // 9-digit nanos with varied seconds
      ss = rng() % 60;
      ns = ((rng() % 999_999_999) + 1);
      fracDigits = 9;
    }
    const off = OFFSETS[(idx + (rng() % OFFSETS.length)) % OFFSETS.length];
    let ann = "";
    const annKind = idx % 4;
    if (annKind === 1) {
      ann = off.tz;
    } else if (annKind === 2) {
      ann = `${off.tz}[u-ca=iso8601]`;
    }
    entries.push(makeTsEntry({ y, m, d, hh, mm, ss, ns, fracDigits, off, ann }));
  }

  return entries;
}

// --- Block 2: 250 ISO 8601 Civil Date Pairs (YYYY-MM-DD|YYYY-MM-DD) ---

function buildBlock2(rng) {
  const curated = [
    // End-of-month clamping + leap year transitions + ISO week 53 boundaries
    [{ year: 2023, month: 11, day: 30 }, { year: 2024, month: 2, day: 29 }],
    [{ year: 2024, month: 11, day: 30 }, { year: 2025, month: 2, day: 28 }],
    [{ year: 2024, month: 1, day: 31 }, { year: 2024, month: 4, day: 30 }],
    [{ year: 2024, month: 3, day: 31 }, { year: 2023, month: 11, day: 29 }],
    [{ year: 2026, month: 12, day: 31 }, { year: 2027, month: 1, day: 3 }],
    [{ year: 2019, month: 12, day: 30 }, { year: 2020, month: 12, day: 31 }],
    [{ year: 2020, month: 12, day: 31 }, { year: 2021, month: 1, day: 1 }],
    [{ year: 2000, month: 2, day: 29 }, { year: 2000, month: 2, day: 29 }], // equal dates
    [{ year: 2025, month: 5, day: 31 }, { year: 1998, month: 12, day: 31 }], // negative span
    [{ year: 1999, month: 1, day: 1 }, { year: 2004, month: 12, day: 31 }],
    [{ year: 1900, month: 2, day: 28 }, { year: 2100, month: 2, day: 28 }],
    [{ year: 2024, month: 8, day: 31 }, { year: 2024, month: 2, day: 29 }], // reverse clamping
  ];

  const entries = [];
  const addPair = (d1, d2) => {
    const text = `${formatDateIso(d1)}|${formatDateIso(d2)}`;
    const diff = dateUntilYear(d1, d2);
    const w1 = isoWeekDate(d1.year, d1.month, d1.day);
    const w2 = isoWeekDate(d2.year, d2.month, d2.day);
    const a1 = dateAddMonthsDays(d1, 3, 17);
    const a2 = dateAddMonthsDays(d2, 3, 17);
    entries.push({ text, d1, d2, diff, w1, w2, a1, a2 });
  };

  for (const [d1, d2] of curated) {
    addPair(d1, d2);
  }

  function randomDate(idx) {
    const y = 1900 + (rng() % 300); // 1900..2199
    let m;
    let d;
    const mode = idx % 5;
    if (mode === 0) {
      // Force month-end day (29/30/31) in months whose +3mo triggers clamping (Jan, Mar, Aug, Nov)
      const clampMonths = [1, 3, 8, 11];
      m = clampMonths[rng() % clampMonths.length];
      const maxD = daysInMonth(y, m);
      d = maxD - (rng() % 2); // 30 or 31 (or 29/30 for Nov)
    } else if (mode === 1) {
      // ISO week year boundary (late Dec / early Jan)
      if ((rng() & 1) === 0) {
        m = 12;
        d = 28 + (rng() % 4); // 28..31
      } else {
        m = 1;
        d = 1 + (rng() % 4); // 1..4
      }
    } else if (mode === 2) {
      // February (leap & non-leap)
      m = 2;
      d = daysInMonth(y, 2);
    } else {
      m = 1 + (rng() % 12);
      d = 1 + (rng() % daysInMonth(y, m));
    }
    return { year: y, month: m, day: d };
  }

  while (entries.length < COUNT_DATES) {
    const idx = entries.length;
    const d1 = randomDate(idx);
    let d2;
    if (idx % 25 === 0) {
      d2 = { ...d1 }; // exact equality case
    } else if (idx % 4 === 0) {
      // Short range (within 1-24 months, both directions)
      const deltaMonths = (rng() % 25) - 12;
      const deltaDays = (rng() % 61) - 30;
      d2 = dateAddMonthsDays(d1, deltaMonths, deltaDays);
    } else {
      d2 = randomDate(idx + 3);
    }
    addPair(d1, d2);
  }

  return entries;
}

// --- Block 3: 250 Durations (125 ISO 8601 + 125 Friendly) ---

function makeZeroSpan() {
  return {
    years: 0, months: 0, weeks: 0, days: 0,
    hours: 0, minutes: 0, seconds: 0,
    milliseconds: 0, microseconds: 0, nanoseconds: 0,
  };
}

function negateSpan(sp) {
  return {
    years: -sp.years,
    months: -sp.months,
    weeks: -sp.weeks,
    days: -sp.days,
    hours: -sp.hours,
    minutes: -sp.minutes,
    seconds: -sp.seconds,
    milliseconds: -sp.milliseconds,
    microseconds: -sp.microseconds,
    nanoseconds: -sp.nanoseconds,
  };
}

function applyFracToSpan(sp, unit, fracNanos) {
  if (fracNanos === 0) return sp;
  const out = { ...sp };
  if (unit === "hour") {
    const total = BigInt(fracNanos) * 3600n;
    out.minutes = Number(total / 60_000_000_000n);
    const r1 = total % 60_000_000_000n;
    out.seconds = Number(r1 / 1_000_000_000n);
    const r2 = r1 % 1_000_000_000n;
    out.milliseconds = Number(r2 / 1_000_000n);
    const r3 = r2 % 1_000_000n;
    out.microseconds = Number(r3 / 1_000n);
    out.nanoseconds = Number(r3 % 1_000n);
  } else if (unit === "minute") {
    const total = BigInt(fracNanos) * 60n;
    out.seconds = Number(total / 1_000_000_000n);
    const r1 = total % 1_000_000_000n;
    out.milliseconds = Number(r1 / 1_000_000n);
    const r2 = r1 % 1_000_000n;
    out.microseconds = Number(r2 / 1_000n);
    out.nanoseconds = Number(r2 % 1_000n);
  } else if (unit === "second") {
    out.milliseconds = Math.floor(fracNanos / 1_000_000);
    const r1 = fracNanos % 1_000_000;
    out.microseconds = Math.floor(r1 / 1_000);
    out.nanoseconds = r1 % 1_000;
  } else if (unit === "millisecond") {
    const totalNs = Math.floor(fracNanos / 1_000);
    out.microseconds = Math.floor(totalNs / 1_000);
    out.nanoseconds = totalNs % 1_000;
  } else if (unit === "microsecond") {
    out.nanoseconds = Math.floor(fracNanos / 1_000_000);
  }
  return out;
}

function buildBlock3(rng) {
  const entries = [];
  const pushEntry = (text, sp) => {
    const iso = formatSpanIso(sp);
    entries.push({ text, span: sp, iso });
  };

  // Curated examples directly matching the benchmark specification & key edge cases
  pushEntry("P1Y2M3DT4H5M6.125S", {
    ...makeZeroSpan(), years: 1, months: 2, days: 3, hours: 4, minutes: 5, seconds: 6, milliseconds: 125,
  });
  pushEntry("2h 30m 15s 500ms", {
    ...makeZeroSpan(), hours: 2, minutes: 30, seconds: 15, milliseconds: 500,
  });
  pushEntry("1y 4mo 2w 3d", {
    ...makeZeroSpan(), years: 1, months: 4, weeks: 2, days: 3,
  });
  pushEntry("2 hours, 30 minutes, 15 seconds ago", negateSpan({
    ...makeZeroSpan(), hours: 2, minutes: 30, seconds: 15,
  }));
  pushEntry("PT0S", makeZeroSpan());
  pushEntry("0s", makeZeroSpan());
  pushEntry("-PT1.5H", negateSpan(applyFracToSpan({ ...makeZeroSpan(), hours: 1 }, "hour", 500_000_000)));
  pushEntry("PT2.25M", applyFracToSpan({ ...makeZeroSpan(), minutes: 2 }, "minute", 250_000_000));
  pushEntry("1d 02:30:45.125", {
    ...makeZeroSpan(), days: 1, hours: 2, minutes: 30, seconds: 45, milliseconds: 125,
  });
  pushEntry("12s 345ms 678\u00b5s 901ns", {
    ...makeZeroSpan(), seconds: 12, milliseconds: 345, microseconds: 678, nanoseconds: 901,
  });
  pushEntry("1500ms", { ...makeZeroSpan(), milliseconds: 1500 });
  pushEntry("1 year, 3 months, 2 weeks, 5 days, 4 hours, 20 minutes, 10 seconds, 125 milliseconds, 500 microseconds, 750 nanoseconds", {
    years: 1, months: 3, weeks: 2, days: 5, hours: 4, minutes: 20, seconds: 10,
    milliseconds: 125, microseconds: 500, nanoseconds: 750,
  });

  // Interleave ISO 8601 and Friendly until 250 entries total (125 ISO + 125 Friendly)
  let isoCount = 4; // P1Y2M3DT4H5M6.125S, PT0S, -PT1.5H, PT2.25M
  let friendlyCount = entries.length - isoCount; // 8

  while (entries.length < COUNT_SPANS) {
    const makeIso = isoCount < 125 && (friendlyCount >= 125 || (entries.length & 1) === 0);
    if (makeIso) {
      isoCount++;
      const style = isoCount % 6;
      const neg = (isoCount % 5) === 0;
      const plusSign = !neg && (isoCount % 11 === 0);
      const prefix = neg ? "-" : (plusSign ? "+" : "");
      let sp = makeZeroSpan();
      let s = prefix + "P";

      if (style === 0) {
        // Full calendar + full time with nanosecond fraction
        sp.years = 1 + (rng() % 25);
        sp.months = 1 + (rng() % 11);
        sp.weeks = 1 + (rng() % 4);
        sp.days = 1 + (rng() % 27);
        sp.hours = 1 + (rng() % 23);
        sp.minutes = 1 + (rng() % 59);
        sp.seconds = 1 + (rng() % 59);
        const frac = 1 + (rng() % 999_999_999);
        sp = applyFracToSpan(sp, "second", frac);
        s += `${sp.years}Y${sp.months}M${sp.weeks}W${sp.days}DT${sp.hours}H${sp.minutes}M${sp.seconds}${formatFraction(frac)}S`;
      } else if (style === 1) {
        // Calendar + time with millisecond fraction
        sp.years = 1 + (rng() % 10);
        sp.months = rng() % 12;
        sp.days = 1 + (rng() % 30);
        sp.hours = rng() % 48;
        sp.minutes = 1 + (rng() % 59);
        sp.seconds = rng() % 60;
        const ms = 1 + (rng() % 999);
        sp = applyFracToSpan(sp, "second", ms * 1_000_000);
        if (sp.years) s += `${sp.years}Y`;
        if (sp.months) s += `${sp.months}M`;
        if (sp.days) s += `${sp.days}D`;
        s += "T";
        if (sp.hours) s += `${sp.hours}H`;
        if (sp.minutes) s += `${sp.minutes}M`;
        s += `${sp.seconds}.${String(ms).padStart(3, "0")}S`;
      } else if (style === 2) {
        // Fractional hours (clean quarter/half/eighth hours)
        sp.days = 1 + (rng() % 90);
        sp.hours = 1 + (rng() % 20);
        const fracs = [
          ["5", 500_000_000],
          ["25", 250_000_000],
          ["75", 750_000_000],
          ["125", 125_000_000],
        ];
        const [fStr, fNs] = fracs[rng() % fracs.length];
        sp = applyFracToSpan(sp, "hour", fNs);
        s += `${sp.days}DT${sp.hours}.${fStr}H`;
      } else if (style === 3) {
        // Fractional minutes
        sp.hours = 1 + (rng() % 12);
        sp.minutes = 1 + (rng() % 59);
        const fracs = [
          ["5", 500_000_000],
          ["25", 250_000_000],
          ["75", 750_000_000],
          ["1", 100_000_000],
        ];
        const [fStr, fNs] = fracs[rng() % fracs.length];
        sp = applyFracToSpan(sp, "minute", fNs);
        s += `T${sp.hours}H${sp.minutes}.${fStr}M`;
      } else if (style === 4) {
        // Calendar-only ISO duration
        sp.years = 1 + (rng() % 15);
        sp.months = 1 + (rng() % 11);
        sp.weeks = 1 + (rng() % 3);
        sp.days = 1 + (rng() % 6);
        s += `${sp.years}Y${sp.months}M${sp.weeks}W${sp.days}D`;
      } else {
        // Time-only ISO with microsecond/nanosecond precision
        sp.hours = rng() % 100;
        sp.minutes = rng() % 60;
        sp.seconds = rng() % 60;
        const frac = 1 + (rng() % 999_999) * 1_000 + (rng() % 1_000);
        sp = applyFracToSpan(sp, "second", frac);
        s += "T";
        if (sp.hours) s += `${sp.hours}H`;
        if (sp.minutes) s += `${sp.minutes}M`;
        s += `${sp.seconds}${formatFraction(frac)}S`;
      }

      if (neg) sp = negateSpan(sp);
      pushEntry(s, sp);
    } else {
      friendlyCount++;
      const style = friendlyCount % 10;
      const useAgo = (friendlyCount % 4) === 0;
      const useNegPrefix = !useAgo && (friendlyCount % 7 === 0);
      let sp = makeZeroSpan();
      let s = "";

      const plural = (n, sg, pl) => `${n} ${n === 1 ? sg : pl}`;

      if (style === 0 || style === 1 || style === 2 || style === 3) {
        // Full verbose English duration with commas (rich label coverage)
        sp.years = 1 + (rng() % 12);
        sp.months = 1 + (rng() % 11);
        sp.weeks = 1 + (rng() % 3);
        sp.days = 1 + (rng() % 20);
        sp.hours = 1 + (rng() % 23);
        sp.minutes = 1 + (rng() % 59);
        sp.seconds = 1 + (rng() % 59);
        sp.milliseconds = 1 + (rng() % 999);
        sp.microseconds = 1 + (rng() % 999);
        sp.nanoseconds = 1 + (rng() % 999);
        const parts = [
          plural(sp.years, "year", "years"),
          plural(sp.months, "month", "months"),
          plural(sp.weeks, "week", "weeks"),
          plural(sp.days, "day", "days"),
          plural(sp.hours, "hour", "hours"),
          plural(sp.minutes, "minute", "minutes"),
          plural(sp.seconds, "second", "seconds"),
          plural(sp.milliseconds, "millisecond", "milliseconds"),
          plural(sp.microseconds, "microsecond", "microseconds"),
          plural(sp.nanoseconds, "nanosecond", "nanoseconds"),
        ];
        s = (useNegPrefix ? "-" : "") + parts.join(", ") + (useAgo ? " ago" : "");
      } else if (style === 4) {
        // Compact style with subsecond ASCII `us` and `ns`
        sp.hours = 1 + (rng() % 48);
        sp.minutes = 1 + (rng() % 59);
        sp.seconds = 1 + (rng() % 59);
        sp.milliseconds = 1 + (rng() % 999);
        sp.microseconds = 1 + (rng() % 999);
        sp.nanoseconds = 1 + (rng() % 999);
        s = `${useNegPrefix ? "-" : ""}${sp.hours}h ${sp.minutes}m ${sp.seconds}s ${sp.milliseconds}ms ${sp.microseconds}us ${sp.nanoseconds}ns${useAgo ? " ago" : ""}`;
      } else if (style === 5 || style === 6) {
        // Short abbreviated labels (`yrs`, `mos`, `wks`, `days`, `hrs`, `mins`, `secs`, `msecs`, `µsecs`, `nsecs`)
        sp.years = 1 + (rng() % 8);
        sp.months = 1 + (rng() % 11);
        sp.weeks = 1 + (rng() % 4);
        sp.days = 1 + (rng() % 6);
        sp.hours = 1 + (rng() % 23);
        sp.minutes = 1 + (rng() % 59);
        sp.seconds = 1 + (rng() % 59);
        sp.milliseconds = 1 + (rng() % 999);
        sp.microseconds = 1 + (rng() % 999);
        sp.nanoseconds = 1 + (rng() % 999);
        const parts = [
          `${sp.years}${sp.years === 1 ? "yr" : "yrs"}`,
          `${sp.months}${sp.months === 1 ? "mo" : "mos"}`,
          `${sp.weeks}${sp.weeks === 1 ? "wk" : "wks"}`,
          `${sp.days}${sp.days === 1 ? "day" : "days"}`,
          `${sp.hours}${sp.hours === 1 ? "hr" : "hrs"}`,
          `${sp.minutes}${sp.minutes === 1 ? "min" : "mins"}`,
          `${sp.seconds}${sp.seconds === 1 ? "sec" : "secs"}`,
          `${sp.milliseconds}${sp.milliseconds === 1 ? "msec" : "msecs"}`,
          `${sp.microseconds}\u00b5${sp.microseconds === 1 ? "sec" : "secs"}`,
          `${sp.nanoseconds}${sp.nanoseconds === 1 ? "nsec" : "nsecs"}`,
        ];
        s = (useNegPrefix ? "-" : "") + parts.join(" ") + (useAgo ? " ago" : "");
      } else if (style === 7) {
        // Calendar + HMS clock notation (`1 year, 2 months, 5 days, 04:15:30.123456`)
        sp.years = 1 + (rng() % 5);
        sp.months = 1 + (rng() % 11);
        sp.days = 1 + (rng() % 28);
        sp.hours = rng() % 24;
        sp.minutes = rng() % 60;
        sp.seconds = rng() % 60;
        const frac = (1 + (rng() % 999_999)) * 1_000;
        sp = applyFracToSpan(sp, "second", frac);
        const hms = `${pad2(sp.hours)}:${pad2(sp.minutes)}:${pad2(sp.seconds)}${formatFraction(frac)}`;
        s = `${useNegPrefix ? "-" : ""}${plural(sp.years, "year", "years")}, ${plural(sp.months, "month", "months")}, ${plural(sp.days, "day", "days")}, ${hms}${useAgo ? " ago" : ""}`;
      } else if (style === 8) {
        // Pure HMS clock notation (`HH:MM:SS.fffffffff`) + fractional friendly time unit
        const sub = friendlyCount % 4;
        if (sub === 0) {
          sp.hours = rng() % 120;
          sp.minutes = rng() % 60;
          sp.seconds = rng() % 60;
          const frac = 1 + (rng() % 999_999_999);
          sp = applyFracToSpan(sp, "second", frac);
          s = `${useNegPrefix ? "-" : ""}${pad2(sp.hours)}:${pad2(sp.minutes)}:${pad2(sp.seconds)}${formatFraction(frac)}${useAgo ? " ago" : ""}`;
        } else if (sub === 1) {
          sp.days = 1 + (rng() % 15);
          sp.hours = 1 + (rng() % 23);
          sp = applyFracToSpan(sp, "hour", 500_000_000);
          s = `${useNegPrefix ? "-" : ""}${plural(sp.days, "day", "days")}, ${sp.hours}.5 hours${useAgo ? " ago" : ""}`;
        } else if (sub === 2) {
          sp.hours = 1 + (rng() % 10);
          sp.minutes = 1 + (rng() % 59);
          sp = applyFracToSpan(sp, "minute", 250_000_000);
          s = `${useNegPrefix ? "-" : ""}${plural(sp.hours, "hour", "hours")} ${sp.minutes}.25 minutes${useAgo ? " ago" : ""}`;
        } else {
          sp.seconds = 1 + (rng() % 59);
          sp.milliseconds = 1 + (rng() % 999);
          sp = applyFracToSpan(sp, "millisecond", 500_000_000);
          s = `${useNegPrefix ? "-" : ""}${sp.seconds}s ${sp.milliseconds}.5ms${useAgo ? " ago" : ""}`;
        }
      } else {
        // Calendar-only compact friendly + humantime mix (`1y 4mo 2w 3d`)
        sp.years = 1 + (rng() % 20);
        sp.months = 1 + (rng() % 11);
        sp.weeks = 1 + (rng() % 4);
        sp.days = 1 + (rng() % 6);
        s = `${useNegPrefix ? "-" : ""}${sp.years}y ${sp.months}mo ${sp.weeks}w ${sp.days}d${useAgo ? " ago" : ""}`;
      }

      if (useAgo || useNegPrefix) sp = negateSpan(sp);
      pushEntry(s, sp);
    }
  }

  return entries;
}

// --- Block 4: 150 RFC 2822 Timestamps ---

const WD_NAMES = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MON_NAMES = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const RFC2822_ZONES = [
  { label: "+0000", secs: 0, comment: "(Coordinated Universal Time (UTC) via mx-edge-01)" },
  { label: "-0300", secs: -3 * 3600, comment: "(America/Sao_Paulo standard time (BRT))" },
  { label: "+0530", secs: 5 * 3600 + 30 * 60, comment: "(Asia/Kolkata India Standard Time (IST))" },
  { label: "-0500", secs: -5 * 3600, comment: "(America/New_York Eastern Standard Time (EST))" },
  { label: "+0900", secs: 9 * 3600, comment: "(Asia/Tokyo Japan Standard Time (JST))" },
  { label: "+0100", secs: 1 * 3600, comment: "(Europe/Paris Central European Time (CET))" },
  { label: "-0800", secs: -8 * 3600, comment: "(America/Los_Angeles Pacific Standard Time (PST))" },
  { label: "+0200", secs: 2 * 3600, comment: "(Europe/Berlin Central European Summer Time (CEST))" },
  { label: "+1245", secs: 12 * 3600 + 45 * 60, comment: "(Pacific/Chatham Standard Time (CHAST))" },
  { label: "-0400", secs: -4 * 3600, comment: "(America/New_York Eastern Daylight Time (EDT))" },
  { label: "-0000", secs: 0, comment: "(RFC 2822 unknown local offset (UTC))" },
  { label: "GMT", secs: 0, comment: "(Greenwich Mean Time legacy relay)" },
  { label: "UT", secs: 0, comment: "(Universal Time legacy header)" },
  { label: "EST", secs: -5 * 3600, comment: "(North American Eastern Standard)" },
  { label: "EDT", secs: -4 * 3600, comment: "(North American Eastern Daylight)" },
  { label: "CST", secs: -6 * 3600, comment: "(North American Central Standard)" },
  { label: "CDT", secs: -5 * 3600, comment: "(North American Central Daylight)" },
  { label: "MST", secs: -7 * 3600, comment: "(North American Mountain Standard)" },
  { label: "MDT", secs: -6 * 3600, comment: "(North American Mountain Daylight)" },
  { label: "PST", secs: -8 * 3600, comment: "(North American Pacific Standard)" },
  { label: "PDT", secs: -7 * 3600, comment: "(North American Pacific Daylight)" },
];

function buildBlock4(rng) {
  const entries = [];

  function pushRfc2822({ y, m, d, hh, mm, ss, omitWeekday, omitSeconds, twoDigitYear, zone, withComment }) {
    const wd = WD_NAMES[weekdayIso(y, m, d)];
    const mon = MON_NAMES[m];
    const dayStr = (d < 10 && !omitWeekday && withComment) ? String(d) : pad2(d);
    let yearStr = pad4(y);
    if (twoDigitYear && y >= 1950 && y <= 2049) {
      yearStr = pad2(y % 100);
    }
    const wdPrefix = omitWeekday ? "" : `${wd}, `;
    const timeStr = omitSeconds ? `${pad2(hh)}:${pad2(mm)}` : `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
    const cmt = (withComment && zone.comment) ? ` ${zone.comment}` : "";
    const text = `${wdPrefix}${dayStr} ${mon} ${yearStr} ${timeStr} ${zone.label}${cmt}`;
    const effSec = omitSeconds ? 0 : ss;
    const localSecs =
      BigInt(dateToEpochDays(y, m, d)) * 86400n +
      BigInt(hh * 3600 + mm * 60 + effSec);
    const utcSecs = localSecs - BigInt(zone.secs);
    entries.push({ text, utcSecs, nanos: 0 });
  }

  // Curated RFC 2822 entries (including prompt example + leap day + obsolete zones + nested comments)
  pushRfc2822({ y: 2026, m: 12, d: 30, hh: 19, mm: 57, ss: 28, omitWeekday: false, omitSeconds: false, twoDigitYear: false, zone: RFC2822_ZONES[0], withComment: false });
  pushRfc2822({ y: 2024, m: 2, d: 29, hh: 5, mm: 34, ss: 0, omitWeekday: false, omitSeconds: true, twoDigitYear: false, zone: RFC2822_ZONES[3], withComment: false });
  pushRfc2822({ y: 2026, m: 12, d: 30, hh: 16, mm: 57, ss: 28, omitWeekday: false, omitSeconds: false, twoDigitYear: false, zone: RFC2822_ZONES[1], withComment: true });
  pushRfc2822({ y: 1995, m: 10, d: 14, hh: 22, mm: 11, ss: 59, omitWeekday: false, omitSeconds: false, twoDigitYear: true, zone: RFC2822_ZONES[11], withComment: true });
  pushRfc2822({ y: 2023, m: 7, d: 4, hh: 8, mm: 5, ss: 9, omitWeekday: true, omitSeconds: false, twoDigitYear: false, zone: RFC2822_ZONES[13], withComment: false });
  pushRfc2822({ y: 1969, m: 7, d: 20, hh: 20, mm: 17, ss: 40, omitWeekday: false, omitSeconds: false, twoDigitYear: false, zone: RFC2822_ZONES[11], withComment: true });

  while (entries.length < COUNT_RFC2822) {
    const idx = entries.length;
    const y = 1970 + (rng() % 68); // 1970..2037
    const m = 1 + (rng() % 12);
    const d = 1 + (rng() % daysInMonth(y, m));
    const hh = rng() % 24;
    const mm = rng() % 60;
    const ss = rng() % 60;
    const zone = RFC2822_ZONES[idx % RFC2822_ZONES.length];
    const omitWeekday = (idx % 9) === 0;
    const omitSeconds = (idx % 10) === 0;
    const twoDigitYear = (idx % 12) === 0 && y >= 1950 && y <= 2049;
    const withComment = (idx % 4) !== 3;
    pushRfc2822({ y, m, d, hh, mm, ss, omitWeekday, omitSeconds, twoDigitYear, zone, withComment });
  }

  return entries;
}

function main() {
  const rng = makeRng(0x62_00_11ff);

  const b1 = buildBlock1(rng);
  const b2 = buildBlock2(rng);
  const b3 = buildBlock3(rng);
  const b4 = buildBlock4(rng);

  const buf1 = Buffer.from(b1.map((e) => e.text).join("\n"), "utf8");
  const buf2 = Buffer.from(b2.map((e) => e.text).join("\n"), "utf8");
  const buf3 = Buffer.from(b3.map((e) => e.text).join("\n"), "utf8");
  const buf4 = Buffer.from(b4.map((e) => e.text).join("\n"), "utf8");

  // Sanity: none of the blocks may contain NUL bytes
  for (const [idx, buf] of [buf1, buf2, buf3, buf4].entries()) {
    if (buf.includes(0)) {
      throw new Error(`block ${idx + 1} contains unexpected NUL byte`);
    }
  }

  const sep = Buffer.from([0x00, 0x00]);
  const out = Buffer.concat([buf1, sep, buf2, sep, buf3, sep, buf4]);

  // Independent FNV-1a 64-bit oracle matching blood/kernel.blood & rust/src/kernel.rs
  let h = mix64(FNV_OFFSET, TAG_BLOCK1);
  for (const e of b1) {
    h = mixI64(h, e.utcSecs);
    h = mixI64(h, e.nanos);
    h = mixI64(h, e.roundedSecs);
    h = foldStr64(h, e.roundedIso);
  }
  h = mix64(h, BigInt(b1.length));

  h = mix64(h, TAG_BLOCK2);
  for (const e of b2) {
    h = mixI64(h, e.diff.years);
    h = mixI64(h, e.diff.months);
    h = mixI64(h, e.diff.days);
    h = mixI64(h, e.w1.year);
    h = mixI64(h, e.w1.week);
    h = mixI64(h, e.w1.weekday);
    h = mixI64(h, e.w2.year);
    h = mixI64(h, e.w2.week);
    h = mixI64(h, e.w2.weekday);
    h = mixI64(h, e.a1.year);
    h = mixI64(h, e.a1.month);
    h = mixI64(h, e.a1.day);
    h = mixI64(h, e.a2.year);
    h = mixI64(h, e.a2.month);
    h = mixI64(h, e.a2.day);
  }
  h = mix64(h, BigInt(b2.length));

  h = mix64(h, TAG_BLOCK3);
  for (const e of b3) {
    const sp = e.span;
    h = mixI64(h, sp.years);
    h = mixI64(h, sp.months);
    h = mixI64(h, sp.weeks);
    h = mixI64(h, sp.days);
    h = mixI64(h, sp.hours);
    h = mixI64(h, sp.minutes);
    h = mixI64(h, sp.seconds);
    h = mixI64(h, sp.milliseconds);
    h = mixI64(h, sp.microseconds);
    h = mixI64(h, sp.nanoseconds);
    h = foldStr64(h, e.iso);
  }
  h = mix64(h, BigInt(b3.length));

  h = mix64(h, TAG_BLOCK4);
  for (const e of b4) {
    h = mixI64(h, e.utcSecs);
    h = mixI64(h, e.nanos);
  }
  h = mix64(h, BigInt(b4.length));

  h = mix64(h, BigInt(b1.length + b2.length + b3.length + b4.length));

  const outPath = path.join(__dirname, "fixture.bin");
  fs.writeFileSync(outPath, out);

  const sha256 = createHash("sha256").update(out).digest("hex");
  const hexChecksum = "0x" + h.toString(16).padStart(16, "0");
  console.log(
    `wrote ${outPath} (${out.length} bytes, sha256=${sha256})\n` +
    `  blocks: ts=${b1.length} (${buf1.length}B), dates=${b2.length} (${buf2.length}B), ` +
    `spans=${b3.length} (${buf3.length}B), rfc2822=${b4.length} (${buf4.length}B)\n` +
    `  oracle_checksum=${hexChecksum} (${h.toString(10)})`
  );
}

main();
