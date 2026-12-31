#!/usr/bin/env node
// Deterministic NMEA 0183 fixture generator for benchmark `105-nmea-ais`.
// Generates exactly 2,000 mixed GNSS sentences (GGA, RMC, GSA, GSV, GLL, VTG, ZDA)
// across GP, GN, GL, GA, GB talkers (~130 KiB) separated by `\n`, plus computes the
// independent reference FNV-1a checksum to cross-verify Blood and Rust parity.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(DIR, 'fixture.bin');

// Deterministic SplitMix32 PRNG (no Math.random, no clock)
let state = 0x1050_cafe;
function nextU32() {
  state = (state + 0x9e3779b9) >>> 0;
  let z = state;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}
function randInt(lo, hi) {
  return lo + (nextU32() % (hi - lo + 1));
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}

function pad(n, width) {
  return String(n).padStart(width, '0');
}

function xorChecksum(body) {
  let cs = 0;
  for (let i = 0; i < body.length; i++) {
    cs ^= body.charCodeAt(i);
  }
  return cs.toString(16).toUpperCase().padStart(2, '0');
}

function frame(body) {
  const s = `$${body}*${xorChecksum(body)}`;
  if (s.length > 100) {
    throw new Error(`Sentence too long (${s.length}): ${s}`);
  }
  return s;
}

// Reference FNV-1a (identical to kernel.blood and kernel.rs)
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const SENTINEL_NONE = 0x9e3779b97f4a7c15n;
const MASK64 = (1n << 64n) - 1n;

const u64 = (v) => BigInt.asUintN(64, BigInt(v));
const mix = (h, v) => ((h ^ u64(v)) * FNV_PRIME) & MASK64;
const mixOptU64 = (h, v) => (v === null ? mix(h, SENTINEL_NONE) : mix(mix(h, 1n), v));
const mixOptI64 = (h, v) => (v === null ? mix(h, SENTINEL_NONE) : mix(mix(h, 1n), u64(v)));
const quantDeg6 = (v) => u64(Math.round(v * 1_000_000.0));
const quantF32_3 = (v) => {
  const f32 = Math.fround(v);
  return u64(Math.round(f32 * 1_000.0));
};
const mixOptDeg6 = (h, v) => (v === null ? mix(h, SENTINEL_NONE) : mix(mix(h, 1n), quantDeg6(v)));
const mixOptF32_3 = (h, v) => (v === null ? mix(h, SENTINEL_NONE) : mix(mix(h, 1n), quantF32_3(v)));
const mixOptTime = (h, t) => {
  if (t === null) return mix(h, SENTINEL_NONE);
  let acc = mix(h, 1n);
  acc = mix(acc, t.h);
  acc = mix(acc, t.m);
  acc = mix(acc, t.s);
  acc = mix(acc, t.ms);
  return acc;
};
const mixOptDate = (h, d) => {
  if (d === null) return mix(h, SENTINEL_NONE);
  let acc = mix(h, 1n);
  acc = mix(acc, d.year);
  acc = mix(acc, d.month);
  acc = mix(acc, d.day);
  return acc;
};

const CLEAN_CENTIS = [0, 20, 25, 50, 75, 80];
function genTime() {
  const h = randInt(0, 23);
  const m = randInt(0, 59);
  const s = randInt(0, 59);
  const cs = pick(CLEAN_CENTIS);
  const str = `${pad(h, 2)}${pad(m, 2)}${pad(s, 2)}.${pad(cs, 2)}`;
  return { str, h, m, s, ms: cs * 10 };
}

// Generate ddmm.mmmm / dddmm.mmmm coordinates.
// With 4 fractional minute digits, (min * 10000) / 600000 * 1e6 = (min_10000 * 5) / 3,
// whose fractional part is strictly in {0, 1/3, 2/3} — never within 0.16 of a .5 tie.
function genCoord() {
  const latDeg = randInt(0, 88);
  const latMinWhole = randInt(0, 59);
  const latMinFrac = randInt(0, 9999);
  const south = randInt(0, 1) === 1;
  const latStr = `${pad(latDeg, 2)}${pad(latMinWhole, 2)}.${pad(latMinFrac, 4)}`;
  const latMin = Number(`${latMinWhole}.${pad(latMinFrac, 4)}`);
  const lat = (south ? -1 : 1) * (latDeg + latMin / 60.0);

  const lonDeg = randInt(0, 178);
  const lonMinWhole = randInt(0, 59);
  const lonMinFrac = randInt(0, 9999);
  const west = randInt(0, 1) === 1;
  const lonStr = `${pad(lonDeg, 3)}${pad(lonMinWhole, 2)}.${pad(lonMinFrac, 4)}`;
  const lonMin = Number(`${lonMinWhole}.${pad(lonMinFrac, 4)}`);
  const lon = (west ? -1 : 1) * (lonDeg + lonMin / 60.0);

  return {
    str: `${latStr},${south ? 'S' : 'N'},${lonStr},${west ? 'W' : 'E'}`,
    lat,
    lon,
  };
}

function genDec1(lo10, hi10) {
  const n = randInt(lo10, hi10);
  const neg = n < 0;
  const a = Math.abs(n);
  const str = `${neg ? '-' : ''}${Math.floor(a / 10)}.${a % 10}`;
  return { str, val: n / 10 };
}

function genDec2(lo100, hi100) {
  const n = randInt(lo100, hi100);
  const neg = n < 0;
  const a = Math.abs(n);
  const str = `${neg ? '-' : ''}${Math.floor(a / 100)}.${pad(a % 100, 2)}`;
  return { str, val: n / 100 };
}

const TALKERS_ALL = ['GP', 'GN', 'GL', 'GA'];
const TALKERS_GSV = [
  { id: 'GP', code: 3 }, // Gps
  { id: 'GL', code: 4 }, // Glonass
  { id: 'GA', code: 2 }, // Galileo
  { id: 'GB', code: 1 }, // Beidou
];

const FAA_MODES = [
  { ch: 'A', code: 1 },
  { ch: 'D', code: 3 },
  { ch: 'E', code: 4 },
  { ch: 'F', code: 5 },
  { ch: 'R', code: 9 },
];

const lines = [];
let h = FNV_OFFSET;

// Sentence mix summing to exactly 2,000 sentences:
// Every cycle of 20: 4 GGA, 4 RMC, 3 GSA, 3 GSV, 2 GLL, 2 VTG, 2 ZDA -> 100 cycles = 2,000 sentences!
const PATTERN = [
  'GGA', 'RMC', 'GSA', 'GSV', 'GLL',
  'GGA', 'RMC', 'VTG', 'ZDA', 'GSV',
  'GGA', 'RMC', 'GSA', 'GLL', 'VTG',
  'GGA', 'RMC', 'GSA', 'GSV', 'ZDA',
];

const TOTAL_SENTENCES = 2000;
const counts = { GGA: 0, RMC: 0, GSA: 0, GSV: 0, GLL: 0, VTG: 0, ZDA: 0 };

for (let idx = 0; idx < TOTAL_SENTENCES; idx++) {
  const kind = PATTERN[idx % PATTERN.length];
  counts[kind]++;

  if (kind === 'GGA') {
    const talker = pick(TALKERS_ALL);
    const t = genTime();
    const isNoFix = idx % 40 === 0;
    if (isNoFix) {
      lines.push(frame(`${talker}GGA,${t.str},,,,,0,00,,,M,,M,,`));
      h = mix(h, 1);
      h = mixOptTime(h, t);
      h = mixOptDeg6(h, null);
      h = mixOptDeg6(h, null);
      h = mix(h, 0); // Invalid
      h = mixOptU64(h, 0);
      h = mixOptF32_3(h, null);
      h = mixOptF32_3(h, null);
      h = mixOptF32_3(h, null);
    } else {
      const c = genCoord();
      const fq = randInt(1, 5);
      const sats = randInt(4, 18);
      const hdop = genDec2(55, 420);
      const alt = genDec1(-300, 12500);
      const geoid = genDec1(-600, 800);
      lines.push(
        frame(`${talker}GGA,${t.str},${c.str},${fq},${pad(sats, 2)},${hdop.str},${alt.str},M,${geoid.str},M,,`),
      );
      h = mix(h, 1);
      h = mixOptTime(h, t);
      h = mixOptDeg6(h, c.lat);
      h = mixOptDeg6(h, c.lon);
      h = mix(h, fq);
      h = mixOptU64(h, sats);
      h = mixOptF32_3(h, hdop.val);
      h = mixOptF32_3(h, alt.val);
      h = mixOptF32_3(h, geoid.val);
    }
  } else if (kind === 'RMC') {
    const talker = pick(TALKERS_ALL);
    const t = genTime();
    const isWarn = idx % 45 === 1;
    if (isWarn) {
      lines.push(frame(`${talker}RMC,${t.str},V,,,,,,,,,,N`));
      h = mix(h, 2);
      h = mixOptTime(h, t);
      h = mix(h, 0); // Invalid
      h = mixOptDeg6(h, null);
      h = mixOptDeg6(h, null);
      h = mixOptF32_3(h, null);
      h = mixOptF32_3(h, null);
      h = mixOptDate(h, null);
      h = mixOptF32_3(h, null);
      h = mixOptU64(h, 7); // DataNotValid
    } else {
      const st = randInt(0, 4) === 0 ? { ch: 'D', code: 2 } : { ch: 'A', code: 1 };
      const c = genCoord();
      const sog = genDec1(0, 450);
      const cog = genDec1(0, 3599);
      const day = randInt(1, 28);
      const month = randInt(1, 12);
      const year = randInt(2015, 2026);
      const yy = year - 2000;
      const mag = genDec1(0, 240);
      const magWest = randInt(0, 1) === 1;
      const magSigned = magWest ? -mag.val : mag.val;
      const faa = pick(FAA_MODES);
      lines.push(
        frame(
          `${talker}RMC,${t.str},${st.ch},${c.str},${sog.str},${cog.str},${pad(day, 2)}${pad(month, 2)}${pad(yy, 2)},${mag.str},${magWest ? 'W' : 'E'},${faa.ch}`,
        ),
      );
      h = mix(h, 2);
      h = mixOptTime(h, t);
      h = mix(h, st.code);
      h = mixOptDeg6(h, c.lat);
      h = mixOptDeg6(h, c.lon);
      h = mixOptF32_3(h, sog.val);
      h = mixOptF32_3(h, cog.val);
      h = mixOptDate(h, { year, month, day });
      h = mixOptF32_3(h, magSigned);
      h = mixOptU64(h, faa.code);
    }
  } else if (kind === 'GSA') {
    const gsaTalkers = [
      { id: 'GP', sys: 1 },
      { id: 'GL', sys: 2 },
      { id: 'GA', sys: 3 },
      { id: 'GN', sys: randInt(1, 4) },
    ];
    const tk = pick(gsaTalkers);
    const m1 = randInt(0, 5) === 0 ? { ch: 'M', code: 1 } : { ch: 'A', code: 2 };
    const m2 = randInt(0, 6) === 0 ? { ch: '2', code: 2 } : { ch: '3', code: 3 };
    const nPrns = randInt(4, 12);
    const prns = [];
    const slots = [];
    const basePrn = tk.sys === 2 ? 65 : tk.sys === 4 ? 201 : 1;
    for (let k = 0; k < 12; k++) {
      if (k < nPrns) {
        const p = basePrn + k * 2 + (idx % 3);
        prns.push(p);
        slots.push(pad(p, 2));
      } else {
        slots.push('');
      }
    }
    const pdop = genDec2(110, 480);
    const hdop = genDec2(70, 290);
    const vdop = genDec2(80, 340);
    lines.push(frame(`${tk.id}GSA,${m1.ch},${m2.ch},${slots.join(',')},${pdop.str},${hdop.str},${vdop.str},${tk.sys}`));
    h = mix(h, 3);
    h = mix(h, m1.code);
    h = mix(h, m2.code);
    h = mix(h, prns.length);
    for (const p of prns) {
      h = mix(h, p);
    }
    h = mixOptF32_3(h, pdop.val);
    h = mixOptF32_3(h, hdop.val);
    h = mixOptF32_3(h, vdop.val);
    h = mixOptU64(h, tk.sys);
  } else if (kind === 'GSV') {
    const tk = pick(TALKERS_GSV);
    const totalMsgs = randInt(2, 4);
    const msgNum = randInt(1, totalMsgs);
    const satsInView = totalMsgs * 4 - randInt(0, 2);
    const nInMsg = msgNum === totalMsgs ? randInt(1, 4) : 4;
    const satFields = [];
    const satObjs = [];
    for (let k = 0; k < 4; k++) {
      if (k < nInMsg) {
        const prn = (tk.code - 1) * 32 + msgNum * 4 + k + 1;
        const elev = randInt(5, 88);
        const azim = randInt(0, 359);
        const hasSnr = randInt(0, 4) !== 0;
        const snr = hasSnr ? randInt(18, 52) : null;
        satFields.push(`${pad(prn, 2)},${pad(elev, 2)},${pad(azim, 3)},${snr === null ? '' : pad(snr, 2)}`);
        satObjs.push({ prn, elev, azim, snr });
      } else {
        satObjs.push(null);
      }
    }
    lines.push(frame(`${tk.id}GSV,${totalMsgs},${msgNum},${pad(satsInView, 2)},${satFields.join(',')}`));
    h = mix(h, 4);
    h = mix(h, tk.code);
    h = mix(h, totalMsgs);
    h = mix(h, msgNum);
    h = mix(h, satsInView);
    for (let k = 0; k < 4; k++) {
      const s = satObjs[k];
      if (s === null) {
        h = mix(h, SENTINEL_NONE);
      } else {
        h = mix(h, 1);
        h = mix(h, s.prn);
        h = mixOptF32_3(h, s.elev);
        h = mixOptF32_3(h, s.azim);
        h = mixOptF32_3(h, s.snr);
      }
    }
  } else if (kind === 'GLL') {
    const talker = pick(TALKERS_ALL);
    const t = genTime();
    const isInvalid = idx % 35 === 4;
    if (isInvalid) {
      lines.push(frame(`${talker}GLL,,,,,${t.str},V,N`));
      h = mix(h, 5);
      h = mixOptDeg6(h, null);
      h = mixOptDeg6(h, null);
      h = mixOptTime(h, t);
      h = mix(h, 0);
      h = mixOptU64(h, 7); // DataNotValid
    } else {
      const c = genCoord();
      const faa = pick(FAA_MODES);
      lines.push(frame(`${talker}GLL,${c.str},${t.str},A,${faa.ch}`));
      h = mix(h, 5);
      h = mixOptDeg6(h, c.lat);
      h = mixOptDeg6(h, c.lon);
      h = mixOptTime(h, t);
      h = mix(h, 1);
      h = mixOptU64(h, faa.code);
    }
  } else if (kind === 'VTG') {
    const talker = pick(TALKERS_ALL);
    const tTrack = genDec1(0, 3599);
    const mTrack = genDec1(0, 3599);
    const kn = genDec1(0, 480);
    const kphVal = Math.round(kn.val * 18.52) / 10;
    const kphStr = kphVal.toFixed(1);
    lines.push(frame(`${talker}VTG,${tTrack.str},T,${mTrack.str},M,${kn.str},N,${kphStr},K`));
    h = mix(h, 6);
    h = mixOptF32_3(h, tTrack.val);
    h = mixOptF32_3(h, kn.val);
  } else if (kind === 'ZDA') {
    const talker = pick(TALKERS_ALL);
    const t = genTime();
    const day = randInt(1, 28);
    const month = randInt(1, 12);
    const year = randInt(2005, 2026);
    const zh = randInt(-12, 12);
    const zmAbs = pick([0, 30]);
    const zhStr = zh < 0 ? `-${pad(Math.abs(zh), 2)}` : pad(zh, 2);
    const zmSigned = zh < 0 ? -zmAbs : zmAbs;
    lines.push(frame(`${talker}ZDA,${t.str},${pad(day, 2)},${pad(month, 2)},${year},${zhStr},${pad(zmAbs, 2)}`));
    h = mix(h, 7);
    h = mixOptTime(h, t);
    h = mixOptU64(h, day);
    h = mixOptU64(h, month);
    h = mixOptU64(h, year);
    h = mixOptI64(h, zh);
    h = mixOptI64(h, zmSigned);
  }
}

h = mix(h, TOTAL_SENTENCES);

const payload = Buffer.from(lines.join('\n') + '\n', 'ascii');
writeFileSync(OUT_PATH, payload);
const sha = createHash('sha256').update(payload).digest('hex');
console.log(
  JSON.stringify(
    {
      path: OUT_PATH,
      bytes: payload.length,
      sentences: lines.length,
      counts,
      sha256: sha,
      expected_fnv1a_dec: h.toString(10),
      expected_fnv1a_hex: '0x' + h.toString(16).padStart(16, '0'),
    },
    null,
    2,
  ),
);
