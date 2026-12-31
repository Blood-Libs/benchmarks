#!/usr/bin/env node
// Deterministic `humantime` benchmark fixture generator (`"HTM1"`) and
// independent JS FNV-1a 64-bit oracle reproducing `humantime 2.4.0` verbatim.
// Zero Math.random(), zero wall-clock reads.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const rng = mulberry32(0x266a17e1);
const pick = (n) => rng() % n;
const choose = (arr) => arr[pick(arr.length)];

// ---------------------------------------------------------------------------
// 1. Generate 3,000 varied human-readable duration strings
//    (All valid under both `humantime 2.4.0` default-features=false and Blood)
//    Note: Uses U+00B5 `µs` (NOT U+03BC `μs`) because Rust `humantime 2.4.0`
//    only accepts U+00B5 MICRO SIGN.
// ---------------------------------------------------------------------------
const DUR_COUNT = 3000;
const durations = [];

// 20 canonical edge-case & upstream vectors first
const canonicalDurations = [
  "0",
  "0ns",
  "0s",
  "1ns",
  "150ns",
  "17nsec",
  "17nanos",
  "1µs",
  "163µs",
  "32ms",
  "4.2s",
  "2h 37min",
  "1.234s 0.345ms 0.678us 1ns",
  "1.234s0.345ms0.678us0ns",
  "20 min 17 nsec",
  "1.5days 2.5hours 1.5minutes",
  "1year 1month 1day 1h 1m 1s 1ms 1us 1ns",
  "2years 4months 12days 7h 45m 32s 891ms 456µs 123ns",
  "52w 3d 14hrs 59mins 59secs",
  "10yr 11months 29days 23hours 59minutes 59seconds 999millis 999usec 999nanos",
];
for (const s of canonicalDurations) {
  durations.push(s);
}

const NS_U = ["ns", "nsec", "nanos"];
const US_U = ["us", "usec", "\u00b5s"]; // µs = U+00B5 (0xC2 0xB5)
const MS_U = ["ms", "msec", "millis"];
const S_U = ["s", "sec", "secs", "second", "seconds"];
const M_U = ["m", "min", "mins", "minute", "minutes"];
const H_U = ["h", "hr", "hrs", "hour", "hours"];
const D_U = ["d", "day", "days"];
const W_U = ["w", "wk", "wks", "week", "weeks"];
const MO_U = ["M", "month", "months"];
const Y_U = ["y", "yr", "yrs", "year", "years"];

const FRAC_QUARTER = ["0.25", "0.5", "0.75", "1.25", "1.5", "2.5", "3.75"];
const FRAC_TENTH = ["0.1", "0.2", "0.5", "1.2", "2.5", "4.8", "12.5"];

while (durations.length < DUR_COUNT) {
  const idx = durations.length;
  const profile = idx % 6;

  if (profile === 0) {
    // Full multi-unit span (years..nanos), exercises all decomposition branches
    const y = pick(12);
    const mo = pick(12);
    const d = pick(30);
    const h = pick(24);
    const m = pick(60);
    const s = pick(60);
    const ms = pick(1000);
    const us = pick(1000);
    const ns = pick(1000);
    const parts = [];
    if (y > 0) parts.push(`${y}${choose(Y_U)}`);
    if (mo > 0) parts.push(`${mo}${choose(MO_U)}`);
    if (d > 0) parts.push(`${d}${choose(D_U)}`);
    if (h > 0) parts.push(`${h}${choose(H_U)}`);
    if (m > 0) parts.push(`${m}${choose(M_U)}`);
    if (s > 0) parts.push(`${s}${choose(S_U)}`);
    if (ms > 0) parts.push(`${ms}${choose(MS_U)}`);
    if (us > 0) parts.push(`${us}${choose(US_U)}`);
    if (ns > 0 || parts.length === 0) parts.push(`${ns}${choose(NS_U)}`);
    durations.push(parts.join(" "));
  } else if (profile === 1) {
    // CLI / HTTP / DB timeout & retry configs (short sub-minute to sub-microsecond)
    const kind = pick(5);
    if (kind === 0) {
      durations.push(`${1 + pick(999)}${choose(MS_U)} ${1 + pick(999)}${choose(US_U)} ${1 + pick(999)}${choose(NS_U)}`);
    } else if (kind === 1) {
      durations.push(`${1 + pick(59)}${choose(S_U)} ${1 + pick(999)}${choose(MS_U)} ${1 + pick(999)}${choose(US_U)}`);
    } else if (kind === 2) {
      durations.push(`${1 + pick(999)}${choose(MS_U)} ${1 + pick(999)}usec ${1 + pick(999)}nanos`);
    } else if (kind === 3) {
      const m = 1 + pick(59);
      const s = 1 + pick(59);
      const ms = 1 + pick(999);
      const us = 1 + pick(999);
      durations.push(`${m}${choose(M_U)} ${s}${choose(S_U)} ${ms}${choose(MS_U)} ${us}${choose(US_U)}`);
    } else {
      durations.push(`${1 + pick(10)}minutes ${pick(5)}.${String(pick(1000)).padStart(3, "0")}${choose(S_U)} ${1 + pick(999)}${choose(US_U)}`);
    }
  } else if (profile === 2) {
    // Long English plural/singular words with spaces between number and unit
    const d = 1 + pick(10);
    const h = 1 + pick(48);
    const m = 1 + pick(59);
    const s = 1 + pick(59);
    const ms = 1 + pick(999);
    const sp = pick(2) === 0 ? " " : "";
    durations.push(
      `${d}${sp}${d === 1 ? "day" : "days"} ${h}${sp}${h === 1 ? "hour" : "hours"} ${m}${sp}${m === 1 ? "minute" : "minutes"} ${s}${sp}${s === 1 ? "second" : "seconds"} ${ms}${sp}${choose(MS_U)}`,
    );
  } else if (profile === 3) {
    // Concatenated tokens without spaces (exercises digit-transition branch)
    const d = 1 + pick(14);
    const h = pick(24);
    const m = 1 + pick(59);
    const s = 1 + pick(59);
    const ms = 1 + pick(999);
    const us = 1 + pick(999);
    const ns = 1 + pick(999);
    durations.push(`${d}days${h}hours${m}mins${s}secs${ms}ms${us}\u00b5s${ns}ns`);
  } else if (profile === 4) {
    // Exact fractional durations across seconds, millis, micros, minutes, hours, days
    const kind = pick(5);
    if (kind === 0) {
      const whole = pick(60);
      const frac = String(pick(1000000)).padStart(6, "0");
      durations.push(`${1 + pick(12)}minutes ${whole}.${frac}${choose(S_U)} ${1 + pick(999)}ns`);
    } else if (kind === 1) {
      const whole = pick(500);
      const frac = String(pick(1000)).padStart(3, "0");
      durations.push(`${1 + pick(30)}seconds ${whole}.${frac}${choose(MS_U)} ${1 + pick(999)}${choose(NS_U)}`);
    } else if (kind === 2) {
      const whole = pick(999);
      const frac = String(pick(1000)).padStart(3, "0");
      durations.push(`${1 + pick(500)}millis ${whole}.${frac}${choose(US_U)} ${1 + pick(999)}nanos`);
    } else if (kind === 3) {
      durations.push(`${choose(FRAC_QUARTER)}${choose(H_U)} ${choose(FRAC_TENTH)}${choose(M_U)} ${1 + pick(999)}${choose(MS_U)}`);
    } else {
      durations.push(`${choose(FRAC_QUARTER)}${choose(D_U)} ${choose(FRAC_QUARTER)}${choose(H_U)} ${choose(FRAC_TENTH)}${choose(S_U)}`);
    }
  } else {
    // Weeks / months / years + fine tail
    const y = 1 + pick(50);
    const mo = 1 + pick(11);
    const w = 1 + pick(51);
    const d = 1 + pick(6);
    const s = 1 + pick(3599);
    const us = 1 + pick(999);
    durations.push(`${y}${choose(Y_U)} ${mo}${choose(MO_U)} ${w}${choose(W_U)} ${d}${choose(D_U)} ${s}${choose(S_U)} ${us}${choose(US_U)}`);
  }
}

// ---------------------------------------------------------------------------
// 2. Generate 3,000 varied UTC RFC 3339 timestamps (1,500 strict + 1,500 weak)
//    Covering 1970..2099 (plus leap years 1972/2000/2024/2048/2096 & 9999 bound)
// ---------------------------------------------------------------------------
const TS_COUNT = 3000;
const timestamps = []; // { mode: 0 (strict) | 1 (weak), text: string }

function isLeap(y) {
  return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
}
const MDAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function dim(y, m) {
  return m === 2 && isLeap(y) ? 29 : MDAYS[m];
}
const pad2 = (v) => String(v).padStart(2, "0");
const pad3 = (v) => String(v).padStart(3, "0");
const pad4 = (v) => String(v).padStart(4, "0");
const pad6 = (v) => String(v).padStart(6, "0");
const pad9 = (v) => String(v).padStart(9, "0");

// 16 canonical timestamps (8 strict, 8 weak)
const canonicalTimestamps = [
  { mode: 0, text: "1970-01-01T00:00:00Z" },
  { mode: 1, text: "1970-01-01 00:00:00" },
  { mode: 0, text: "1970-01-01T00:00:00.123Z" },
  { mode: 1, text: "1970-01-01 00:00:00.000123" },
  { mode: 0, text: "2000-02-29T12:34:56.789456123Z" },
  { mode: 1, text: "2000-02-29 12:34:56.789456123" },
  { mode: 0, text: "2016-12-31T23:59:60Z" }, // leap second -> 23:59:59
  { mode: 1, text: "2016-12-31 23:59:60.500" },
  { mode: 0, text: "2018-02-13T23:08:32+00:00" },
  { mode: 1, text: "2018-02-13 23:08:32+00:00" },
  { mode: 0, text: "2024-02-29T23:59:59.987654321Z" },
  { mode: 1, text: "2024-02-29T23:59:59.987654" },
  { mode: 0, text: "2099-12-31T23:59:59.123456+00:00" },
  { mode: 1, text: "2099-12-31 23:59:59.123Z" },
  { mode: 0, text: "9999-12-31T23:59:59Z" },
  { mode: 1, text: "9999-12-31 23:59:59.999999999Z" },
];
for (const entry of canonicalTimestamps) {
  timestamps.push(entry);
}

const LEAP_YEARS = [1972, 1976, 1980, 1984, 1988, 1992, 1996, 2000, 2004, 2008, 2012, 2016, 2020, 2024, 2028, 2032, 2036, 2040, 2048, 2064, 2080, 2096];

while (timestamps.length < TS_COUNT) {
  const idx = timestamps.length;
  const mode = idx & 1; // exact 1,500 strict (even) and 1,500 weak (odd)

  let year, month, day;
  if (idx % 20 === 0) {
    // Explicit Feb 29 leap day stress
    year = choose(LEAP_YEARS);
    month = 2;
    day = 29;
  } else {
    year = 1970 + pick(130); // 1970..2099
    month = 1 + pick(12);
    day = 1 + pick(dim(year, month));
  }
  const hour = pick(24);
  const minute = pick(60);
  const second = pick(60);
  const ms = pick(1000);
  const us = pick(1_000_000);
  const ns = pick(1_000_000_000);

  const datePart = `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
  const timePart = `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;

  if (mode === 0) {
    // Strict RFC 3339 UTC: always 'T' + ('Z' or '+00:00'), 0/3/6/9 fractional digits
    const v = (idx >>> 1) % 7;
    let text;
    if (v === 0) text = `${datePart}T${timePart}Z`;
    else if (v === 1) text = `${datePart}T${timePart}.${pad3(ms)}Z`;
    else if (v === 2) text = `${datePart}T${timePart}.${pad6(us)}Z`;
    else if (v === 3) text = `${datePart}T${timePart}.${pad9(ns)}Z`;
    else if (v === 4) text = `${datePart}T${timePart}+00:00`;
    else if (v === 5) text = `${datePart}T${timePart}.${pad3(ms)}+00:00`;
    else text = `${datePart}T${timePart}.${pad6(us)}+00:00`;
    timestamps.push({ mode: 0, text });
  } else {
    // Weak RFC 3339 UTC: space or 'T', with or without 'Z' / '+00:00', 0/3/6/9 frac digits
    const v = (idx >>> 1) % 8;
    let text;
    if (v === 0) text = `${datePart} ${timePart}`;
    else if (v === 1) text = `${datePart} ${timePart}.${pad3(ms)}`;
    else if (v === 2) text = `${datePart} ${timePart}.${pad6(us)}`;
    else if (v === 3) text = `${datePart} ${timePart}.${pad9(ns)}`;
    else if (v === 4) text = `${datePart} ${timePart}Z`;
    else if (v === 5) text = `${datePart} ${timePart}.${pad3(ms)}Z`;
    else if (v === 6) text = `${datePart} ${timePart}+00:00`;
    else text = `${datePart}T${timePart}.${pad6(us)}`;
    timestamps.push({ mode: 1, text });
  }
}

// ---------------------------------------------------------------------------
// 3. Serialize binary bundle `"HTM1"`
//    [4B "HTM1"][u32 LE dur_count][u32 LE ts_count]
//    dur_count × ([u16 LE len][UTF-8 bytes])
//    ts_count  × ([u8 mode][u16 LE len][UTF-8 bytes])
// ---------------------------------------------------------------------------
const encDur = durations.map((s) => Buffer.from(s, "utf8"));
const encTs = timestamps.map((t) => ({ mode: t.mode, buf: Buffer.from(t.text, "utf8") }));

let totalSize = 12;
let durPayloadBytes = 0;
let tsPayloadBytes = 0;
for (const b of encDur) {
  totalSize += 2 + b.length;
  durPayloadBytes += b.length;
}
for (const t of encTs) {
  totalSize += 3 + t.buf.length;
  tsPayloadBytes += t.buf.length;
}

const fixture = Buffer.allocUnsafe(totalSize);
fixture.write("HTM1", 0, 4, "ascii");
fixture.writeUInt32LE(encDur.length, 4);
fixture.writeUInt32LE(encTs.length, 8);

let off = 12;
for (const b of encDur) {
  fixture.writeUInt16LE(b.length, off);
  off += 2;
  b.copy(fixture, off);
  off += b.length;
}
for (const t of encTs) {
  fixture[off] = t.mode;
  fixture.writeUInt16LE(t.buf.length, off + 1);
  off += 3;
  t.buf.copy(fixture, off);
  off += t.buf.length;
}
if (off !== totalSize) throw new Error("serialization length mismatch");
writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// 4. Independent JS Oracle reproducing `humantime 2.4.0` verbatim
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;
const U64_MAX = 0xffffffffffffffffn;
const MAX_TS_SECS = 253402300799n;

const mix = (h, v) => ((h ^ BigInt.asUintN(64, BigInt(v))) * FNV_PRIME) & MASK64;
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function checkedMul(a, b) {
  const r = a * b;
  if (r > U64_MAX) throw new Error("u64 mul overflow");
  return r;
}
function checkedAdd(a, b) {
  const r = a + b;
  if (r > U64_MAX) throw new Error("u64 add overflow");
  return r;
}
function exactDiv(a, d) {
  if (d === 0n || a % d !== 0n) throw new Error(`inexact div ${a} / ${d}`);
  return a / d;
}

const UNIT_MAP = new Map([
  ["nanos", "ns"], ["nsec", "ns"], ["ns", "ns"],
  ["usec", "us"], ["us", "us"], ["\u00b5s", "us"],
  ["millis", "ms"], ["msec", "ms"], ["ms", "ms"],
  ["seconds", "s"], ["second", "s"], ["secs", "s"], ["sec", "s"], ["s", "s"],
  ["minutes", "m"], ["minute", "m"], ["mins", "m"], ["min", "m"], ["m", "m"],
  ["hours", "h"], ["hour", "h"], ["hrs", "h"], ["hr", "h"], ["h", "h"],
  ["days", "d"], ["day", "d"], ["d", "d"],
  ["weeks", "w"], ["week", "w"], ["wks", "w"], ["wk", "w"], ["w", "w"],
  ["months", "M"], ["month", "M"], ["M", "M"],
  ["years", "y"], ["year", "y"], ["yrs", "y"], ["yr", "y"], ["y", "y"],
]);

function oracleParseDuration(s) {
  if (s === "0") return { secs: 0n, nanos: 0n };
  const chars = [...s];
  let idx = 0;
  let outSecs = 0n;
  let outNanos = 0n;

  const isWs = (c) => /\s/.test(c);
  const isDigit = (c) => c >= "0" && c <= "9";
  const isUnitChar = (c) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "\u00b5";

  function addCurrent(sec, nsec) {
    let ns = checkedAdd(outNanos, nsec);
    if (ns >= 1000000000n) {
      sec = checkedAdd(sec, ns / 1000000000n);
      ns = ns % 1000000000n;
    }
    outSecs = checkedAdd(outSecs, sec);
    outNanos = ns;
  }

  function applyUnit(n, frac, unitStr) {
    const u = UNIT_MAP.get(unitStr);
    if (!u) throw new Error(`unknown unit: ${JSON.stringify(unitStr)} in ${JSON.stringify(s)}`);
    let sec = 0n, nsec = 0n;
    if (u === "ns") nsec = n;
    else if (u === "us") nsec = checkedMul(n, 1000n);
    else if (u === "ms") nsec = checkedMul(n, 1000000n);
    else if (u === "s") sec = n;
    else if (u === "m") sec = checkedMul(n, 60n);
    else if (u === "h") sec = checkedMul(n, 3600n);
    else if (u === "d") sec = checkedMul(n, 86400n);
    else if (u === "w") sec = checkedMul(n, 604800n);
    else if (u === "M") sec = checkedMul(n, 2630016n);
    else if (u === "y") sec = checkedMul(n, 31557600n);
    addCurrent(sec, nsec);

    if (frac) {
      const { num, den } = frac;
      let fs = 0n, fns = 0n;
      if (u === "ns") throw new Error("ns fraction");
      else if (u === "us") fns = exactDiv(checkedMul(num, 1000n), den);
      else if (u === "ms") fns = exactDiv(checkedMul(num, 1000000n), den);
      else if (u === "s") fns = exactDiv(checkedMul(num, 1000000000n), den);
      else if (u === "m") fns = exactDiv(checkedMul(num, 60000000000n), den);
      else if (u === "h") fs = exactDiv(checkedMul(num, 3600n), den);
      else if (u === "d") fs = exactDiv(checkedMul(num, 86400n), den);
      else if (u === "w") fs = exactDiv(checkedMul(num, 604800n), den);
      else if (u === "M") fs = exactDiv(checkedMul(num, 2630016n), den);
      else if (u === "y") fs = exactDiv(checkedMul(num, 31557600n), den);
      addCurrent(fs, fns);
    }
  }

  function nextFirstDigit() {
    while (idx < chars.length) {
      const c = chars[idx++];
      if (isDigit(c)) return BigInt(c.charCodeAt(0) - 48);
      if (isWs(c)) continue;
      throw new Error(`expected digit at ${idx} in ${s}`);
    }
    return null;
  }

  let n = nextFirstDigit();
  if (n === null) throw new Error("empty duration");

  while (true) {
    let frac = null;
    let unitChars = [];
    while (idx < chars.length) {
      const c = chars[idx++];
      if (isDigit(c)) {
        n = checkedAdd(checkedMul(n, 10n), BigInt(c.charCodeAt(0) - 48));
      } else if (isWs(c)) {
        // skip
      } else if (isUnitChar(c)) {
        unitChars.push(c);
        break;
      } else if (c === ".") {
        let num = 0n, den = 1n, zeros = true;
        while (idx < chars.length) {
          const fc = chars[idx++];
          if (fc === "0") {
            den = checkedMul(den, 10n);
            if (!zeros) num = checkedMul(num, 10n);
          } else if (fc >= "1" && fc <= "9") {
            zeros = false;
            den = checkedMul(den, 10n);
            num = checkedAdd(checkedMul(num, 10n), BigInt(fc.charCodeAt(0) - 48));
          } else if (isWs(fc)) {
            // skip
          } else if (isUnitChar(fc)) {
            unitChars.push(fc);
            break;
          } else {
            throw new Error(`invalid frac char ${fc} in ${s}`);
          }
        }
        if (den === 1n) throw new Error(`empty frac in ${s}`);
        frac = { num, den };
        break;
      } else {
        throw new Error(`invalid char ${c} in ${s}`);
      }
    }

    let nextDigit = null;
    while (idx < chars.length) {
      const c = chars[idx++];
      if (isDigit(c)) {
        applyUnit(n, frac, unitChars.join(""));
        nextDigit = BigInt(c.charCodeAt(0) - 48);
        break;
      } else if (isWs(c)) {
        break;
      } else if (isUnitChar(c)) {
        unitChars.push(c);
      } else {
        throw new Error(`invalid unit char ${c} in ${s}`);
      }
    }

    if (nextDigit !== null) {
      n = nextDigit;
      continue;
    }

    applyUnit(n, frac, unitChars.join(""));
    n = nextFirstDigit();
    if (n === null) return { secs: outSecs, nanos: outNanos };
  }
}

function oracleFormatDuration(secs, nanos) {
  if (secs === 0n && nanos === 0n) return "0s";
  const years = secs / 31557600n;
  const ydays = secs % 31557600n;
  const months = ydays / 2630016n;
  const mdays = ydays % 2630016n;
  const days = mdays / 86400n;
  const daySecs = mdays % 86400n;
  const hours = daySecs / 3600n;
  const minutes = (daySecs % 3600n) / 60n;
  const seconds = daySecs % 60n;
  const millis = nanos / 1000000n;
  const micros = (nanos / 1000n) % 1000n;
  const nanosec = nanos % 1000n;

  const out = [];
  if (years > 0n) out.push(`${years}year${years > 1n ? "s" : ""}`);
  if (months > 0n) out.push(`${months}month${months > 1n ? "s" : ""}`);
  if (days > 0n) out.push(`${days}day${days > 1n ? "s" : ""}`);
  if (hours > 0n) out.push(`${hours}h`);
  if (minutes > 0n) out.push(`${minutes}m`);
  if (seconds > 0n) out.push(`${seconds}s`);
  if (millis > 0n) out.push(`${millis}ms`);
  if (micros > 0n) out.push(`${micros}us`);
  if (nanosec > 0n) out.push(`${nanosec}ns`);
  return out.join(" ");
}

function oracleParseRfc3339(s, strict) {
  if (strict) {
    if (s.length < 20 || s[10] !== "T" || (!s.endsWith("Z") && !s.endsWith("+00:00"))) {
      throw new Error(`strict rfc3339 invalid: ${s}`);
    }
  }
  if (s.length < 19 || s[4] !== "-" || s[7] !== "-" || (s[10] !== "T" && s[10] !== " ") || s[13] !== ":" || s[16] !== ":") {
    throw new Error(`rfc3339 format invalid: ${s}`);
  }
  const two = (i) => {
    const a = s.charCodeAt(i) - 48;
    const b = s.charCodeAt(i + 1) - 48;
    if (a < 0 || a > 9 || b < 0 || b > 9) throw new Error(`bad digit in ${s}`);
    return a * 10 + b;
  };
  const year = two(0) * 100 + two(2);
  const month = two(5);
  const day = two(8);
  const hour = two(11);
  const minute = two(14);
  let second = two(17);
  if (year < 1970 || hour > 23 || minute > 59 || second > 60) throw new Error(`oor ${s}`);
  if (second === 60) second = 59;
  if (month < 1 || month > 12 || day < 1 || day > dim(year, month)) throw new Error(`bad date ${s}`);

  const YDAYS = [0, 0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  let ydays = YDAYS[month] + (day - 1) + (isLeap(year) && month > 2 ? 1 : 0);
  const leapYears = Math.floor((year - 1 - 1968) / 4) - Math.floor((year - 1 - 1900) / 100) + Math.floor((year - 1 - 1600) / 400);
  const days = BigInt((year - 1970) * 365 + leapYears + ydays);
  const time = BigInt(second + minute * 60 + hour * 3600);

  let nanos = 0n;
  let mult = 100000000n;
  if (s.length > 19 && s[19] === ".") {
    for (let i = 20; i < s.length; i++) {
      const ch = s[i];
      if (ch === "Z") {
        if (i === s.length - 1) break;
        throw new Error(`bad Z in ${s}`);
      }
      if (ch === "+") {
        if (i === s.length - 6 && s.slice(i) === "+00:00") break;
        throw new Error(`bad offset in ${s}`);
      }
      const d = ch.charCodeAt(0) - 48;
      if (d < 0 || d > 9) throw new Error(`bad frac digit in ${s}`);
      nanos += mult * BigInt(d);
      mult /= 10n;
    }
  } else if (s.length !== 19 && s.slice(19) !== "Z" && s.slice(19) !== "+00:00") {
    throw new Error(`bad suffix in ${s}`);
  }

  const totalSecs = time + days * 86400n;
  if (totalSecs > MAX_TS_SECS) throw new Error(`ts > MAX: ${s}`);
  return { secs: totalSecs, nanos };
}

function oracleFormatRfc3339(secs, nanos, prec) {
  // Reproduces `humantime 2.4.0/src/date.rs` musl LEAPOCH decomposition verbatim
  const LEAPOCH = 11017n;
  const DAYS_PER_400Y = 365n * 400n + 97n;
  const DAYS_PER_100Y = 365n * 100n + 24n;
  const DAYS_PER_4Y = 365n * 4n + 1n;

  const days = secs / 86400n - LEAPOCH;
  const secsOfDay = Number(secs % 86400n);
  let qcCycles = days / DAYS_PER_400Y;
  let remdays = days % DAYS_PER_400Y;
  if (remdays < 0n) {
    remdays += DAYS_PER_400Y;
    qcCycles -= 1n;
  }
  let cCycles = remdays / DAYS_PER_100Y;
  if (cCycles === 4n) cCycles -= 1n;
  remdays -= cCycles * DAYS_PER_100Y;
  let qCycles = remdays / DAYS_PER_4Y;
  if (qCycles === 25n) qCycles -= 1n;
  remdays -= qCycles * DAYS_PER_4Y;
  let remyears = remdays / 365n;
  if (remyears === 4n) remyears -= 1n;
  remdays -= remyears * 365n;

  let year = Number(2000n + remyears + 4n * qCycles + 100n * cCycles + 400n * qcCycles);
  const months = [31, 30, 31, 30, 31, 31, 30, 31, 30, 31, 31, 29];
  let r = Number(remdays);
  let mon = 0;
  for (const ml of months) {
    mon += 1;
    if (r < ml) break;
    r -= ml;
  }
  const mday = r + 1;
  if (mon + 2 > 12) {
    year += 1;
    mon -= 10;
  } else {
    mon += 2;
  }

  const hh = Math.floor(secsOfDay / 3600);
  const mm = Math.floor((secsOfDay % 3600) / 60);
  const ss = secsOfDay % 60;
  const base = `${pad4(year)}-${pad2(mon)}-${pad2(mday)}T${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
  const ns = Number(nanos);
  if (prec === 1 || (prec === 0 && ns === 0)) return `${base}Z`;
  if (prec === 2) return `${base}.${pad3(Math.floor(ns / 1000000))}Z`;
  if (prec === 3) return `${base}.${pad6(Math.floor(ns / 1000))}Z`;
  return `${base}.${pad9(ns)}Z`;
}

// Parse fixture.bin back from scratch and compute exact FNV-1a 64-bit checksum
if (fixture.subarray(0, 4).toString("ascii") !== "HTM1") throw new Error("bad magic");
const dCount = fixture.readUInt32LE(4);
const tCount = fixture.readUInt32LE(8);
let pos = 12;
let h = FNV_OFFSET;

let formattedDurBytes = 0;
for (let i = 0; i < dCount; i++) {
  const slen = fixture.readUInt16LE(pos);
  pos += 2;
  const s = fixture.subarray(pos, pos + slen).toString("utf8");
  pos += slen;

  const d = oracleParseDuration(s);
  h = mix(h, d.secs);
  h = mix(h, d.nanos);
  const fmt = oracleFormatDuration(d.secs, d.nanos);
  const fb = Buffer.from(fmt, "utf8");
  formattedDurBytes += fb.length;
  h = mix(h, fb.length);
  h = foldBytes(h, fb);
}

let formattedTsBytes = 0;
for (let i = 0; i < tCount; i++) {
  const mode = fixture[pos];
  const slen = fixture.readUInt16LE(pos + 1);
  pos += 3;
  const s = fixture.subarray(pos, pos + slen).toString("utf8");
  pos += slen;

  const ts = oracleParseRfc3339(s, mode === 0);
  h = mix(h, ts.secs);
  h = mix(h, ts.nanos);
  const fmt = oracleFormatRfc3339(ts.secs, ts.nanos, i % 5);
  const fb = Buffer.from(fmt, "utf8");
  formattedTsBytes += fb.length;
  h = mix(h, fb.length);
  h = foldBytes(h, fb);
}

if (pos !== fixture.length) throw new Error("trailing bytes");
h = mix(h, dCount);
h = mix(h, tCount);
if (h === REJECTED) h ^= 1n;

const sha256 = createHash("sha256").update(fixture).digest("hex");
console.log(
  JSON.stringify(
    {
      fixture_bytes: fixture.length,
      fixture_kib: Number((fixture.length / 1024).toFixed(2)),
      dur_count: dCount,
      ts_count: tCount,
      dur_payload_bytes: durPayloadBytes,
      ts_payload_bytes: tsPayloadBytes,
      formatted_dur_bytes: formattedDurBytes,
      formatted_ts_bytes: formattedTsBytes,
      sha256,
      oracle_checksum_hex: "0x" + h.toString(16).padStart(16, "0"),
      oracle_checksum_dec: h.toString(10),
    },
    null,
    2,
  ),
);
