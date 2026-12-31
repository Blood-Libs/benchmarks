#!/usr/bin/env node
// Deterministic generator for 269-bytesize benchmark fixture ("BSZ1")
// + independent JS BigInt / IEEE-754 parity oracle matching `bytesize 2.9.0`.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_COUNT = 10_000;
const VALID_TARGET = 8_500;
const INVALID_TARGET = 1_500;

// Mulberry32 deterministic PRNG (no Math.random, no clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// ---------------------------------------------------------------------------
// Independent Oracle matching `bytesize 2.9.0` (src/parse.rs + src/display.rs)
// ---------------------------------------------------------------------------
const U64_MAX = (1n << 64n) - 1n;
const KB = 1_000n;
const MB = 1_000_000n;
const GB = 1_000_000_000n;
const TB = 1_000_000_000_000n;
const PB = 1_000_000_000_000_000n;
const EB = 1_000_000_000_000_000_000n;
const KIB = 1_024n;
const MIB = 1_048_576n;
const GIB = 1_073_741_824n;
const TIB = 1_099_511_627_776n;
const PIB = 1_125_899_906_842_624n;
const EIB = 1_152_921_504_606_846_976n;

const UNIT_FACTORS = new Map([
  ['b', 1n],
  ['k', KB], ['kb', KB],
  ['m', MB], ['mb', MB],
  ['g', GB], ['gb', GB],
  ['t', TB], ['tb', TB],
  ['p', PB], ['pb', PB],
  ['e', EB], ['eb', EB],
  ['ki', KIB], ['kib', KIB],
  ['mi', MIB], ['mib', MIB],
  ['gi', GIB], ['gib', GIB],
  ['ti', TIB], ['tib', TIB],
  ['pi', PIB], ['pib', PIB],
  ['ei', EIB], ['eib', EIB],
]);

function trimSpaceTab(s) {
  let start = 0;
  let end = s.length;
  while (start < end && (s.charCodeAt(start) === 0x20 || s.charCodeAt(start) === 0x09)) start++;
  while (end > start && (s.charCodeAt(end - 1) === 0x20 || s.charCodeAt(end - 1) === 0x09)) end--;
  return s.slice(start, end);
}

function oracleParse(raw) {
  const value = trimSpaceTab(raw);
  if (value.length === 0) return null;

  // Rust fast path: value.parse::<u64>() (allows optional leading '+')
  if (/^\+?[0-9]+$/.test(value)) {
    const digits = value[0] === '+' ? value.slice(1) : value;
    const v = BigInt(digits);
    if (v <= U64_MAX) return v;
    if (value[0] === '+') return null; // falls through in bytesize 2.9.0 -> ExpectedNumber
    return U64_MAX; // bare unsigned integer without '+' saturates via scaled_bytes
  }

  let numEnd = 0;
  while (numEnd < value.length) {
    const c = value.charCodeAt(numEnd);
    if ((c >= 0x30 && c <= 0x39) || c === 0x2e) numEnd++;
    else break;
  }
  const number = value.slice(0, numEnd);
  const dotIdx = number.indexOf('.');
  const whole = dotIdx === -1 ? number : number.slice(0, dotIdx);
  const fraction = dotIdx === -1 ? '' : number.slice(dotIdx + 1);

  if (whole.length === 0 && fraction.length === 0) return null;
  if (fraction.includes('.')) return null;

  let factor = 1n;
  if (numEnd < value.length) {
    let sufStart = numEnd;
    while (sufStart < value.length && (value.charCodeAt(sufStart) === 0x20 || value.charCodeAt(sufStart) === 0x09)) {
      sufStart++;
    }
    const suffix = value.slice(sufStart).toLowerCase();
    // Only ASCII letters can match valid unit keys; reject non-ASCII that lowercases to ASCII.
    if (!/^[a-z]+$/.test(suffix)) return null;
    const f = UNIT_FACTORS.get(suffix);
    if (f === undefined) return null;
    factor = f;
  }

  let w = 0n;
  if (whole.length > 0) {
    const wb = BigInt(whole);
    w = wb > U64_MAX ? U64_MAX : wb;
  }
  let carry = 0n;
  for (let i = fraction.length - 1; i >= 0; i--) {
    const d = BigInt(fraction.charCodeAt(i) - 0x30);
    carry = (d * factor + carry) / 10n;
  }
  let total = w * factor + carry;
  if (total > U64_MAX) total = U64_MAX;
  return total;
}

const F64_BUF = new ArrayBuffer(8);
const F64_DV = new DataView(F64_BUF);
function f64ToBits(x) {
  F64_DV.setFloat64(0, x, true);
  return F64_DV.getBigUint64(0, true);
}

const POW_IEC = [1, 1024, 1024 ** 2, 1024 ** 3, 1024 ** 4, 1024 ** 5, 1024 ** 6];
const POW_SI = [1, 1e3, 1e6, 1e9, 1e12, 1e15, 1e18];
const PREFIXES_IEC = 'KMGTPE';
const PREFIXES_SI = 'kMGTPE';

function idealUnitNoStd(size, unit) {
  let exp = 0;
  let ideal = size;
  while (true) {
    exp += 1;
    ideal /= unit;
    if (ideal < unit) break;
  }
  return exp;
}

function oracleFormatP1(value) {
  const bits = f64ToBits(value);
  const expBiased = Number((bits >> 52n) & 0x7ffn);
  const s = BigInt(1075 - expBiased);
  const m = (1n << 52n) | (bits & ((1n << 52n) - 1n));
  const scaled = m * 10n;
  let q = scaled >> s;
  const rem = scaled & ((1n << s) - 1n);
  const half = 1n << (s - 1n);
  if (rem > half || (rem === half && (q & 1n) !== 0n)) q += 1n;
  return `${q / 10n}.${q % 10n}`;
}

function oracleDisplay(bytes, mode) {
  const isSi = mode === 'si' || mode === 'si_short';
  const isShort = mode === 'iec_short' || mode === 'si_short';
  const unit = isSi ? 1000 : 1024;
  const sep = isShort ? '' : ' ';
  if (bytes < BigInt(unit)) {
    return `${bytes}${sep}B`;
  }
  const size = Number(bytes);
  const pows = isSi ? POW_SI : POW_IEC;
  let exp = idealUnitNoStd(size, unit);
  let value = size / pows[exp];
  if (exp < 6 && value >= unit - 0.5 / 10.0) {
    exp += 1;
    value = size / pows[exp];
  }
  const prefix = (isSi ? PREFIXES_SI : PREFIXES_IEC)[exp - 1];
  const suffix = mode === 'iec' ? 'iB' : mode === 'si' ? 'B' : '';
  return `${oracleFormatP1(value)}${sep}${prefix}${suffix}`;
}

// ---------------------------------------------------------------------------
// Fixture Construction (8,500 valid + 1,500 invalid, ~180-200 KiB total)
// ---------------------------------------------------------------------------
const rng = mulberry32(0x269b_5201);
const pick = (arr) => arr[rng() % arr.length];
const randInt = (lo, hi) => lo + (rng() % (hi - lo + 1));

const validEntries = [];
const invalidEntries = [];

// 1. Hand-crafted boundary, precision, tie-rounding, and regression seeds (valid)
const curatedValid = [
  '0 B', '0', '0.0', '512 B', '999 B', '1000 B', '1023 B', '1024 B',
  '1025 B', '1050 B', '1150 B', '1250 B', '1280 B', '1536 B', '1750 B', '1792 B',
  '4 KiB', '1.5 GiB', '256.75 MB', '12.4 TB', '3.25 PiB', '8.125 MiB',
  '1048576', '2.5K', '15.999 GiB', '1.001 KB', '2.01 KB', '4.02KB',
  '2.03 MB', '2.05 GB', '2.01 TB', '.5 KB', '.5 KiB', '1. KB', '500.',
  '1.1 EiB', '1.000000000000000001 EB', '.999999999999999999999999 EiB',
  '0.1234567890123456789012345 KiB', '0.000000000000000000001 EiB',
  '15.999999999999999999 EiB', '18446744073709551615', '18446744073709551615 B',
  '18446744073709551.615 KB', '18446744073709551.616 KB', '16 EiB', '16.5 EiB',
  '9007199254740993 B', '9007199254740993.5 B', '999949 B', '999950 B', '999999 B',
  '1048524 B', '1048525 B', '1048575 B', '1125899906842621 B', '1125899906842623 B',
  '1125899906842624 B', '999999999999999 B', '1000000000000000 B',
  ' 12 MB', '12 MB ', '\t12 MB\t', '\t 1.5 KiB  \t', '  521TiB  ', ' 500 ', ' 500.0\t',
  '12\tKB', '12 \t KB', '518 GiB', '1907 MiB', '1908 MiB', '609 PB', '815 TB',
  '+500', '+1048576', '00000000128.50000 MiB', '18.446744073709551615 EB',
];
for (const s of curatedValid) validEntries.push(s);

const ALL_UNITS = [
  'B', 'b',
  'K', 'k', 'KB', 'kB', 'Kb', 'kb',
  'Ki', 'ki', 'KiB', 'kib', 'KIB',
  'M', 'm', 'MB', 'mb', 'Mb',
  'Mi', 'mi', 'MiB', 'mib', 'MIB',
  'G', 'g', 'GB', 'gb', 'Gb',
  'Gi', 'gi', 'GiB', 'gib', 'GIB',
  'T', 't', 'TB', 'tb',
  'Ti', 'ti', 'TiB', 'tib',
  'P', 'p', 'PB', 'pb',
  'Pi', 'pi', 'PiB', 'pib',
  'E', 'e', 'EB', 'eb',
  'Ei', 'ei', 'EiB', 'eib',
];

const LPADS = ['', '', '', ' ', '  ', '\t', ' \t ', '    '];
const RPADS = ['', '', '', ' ', '  ', '\t', ' \t', '   '];
const SEPS = [' ', ' ', ' ', '', '\t', '  ', ' \t '];

while (validEntries.length < VALID_TARGET) {
  const kind = rng() % 10;
  let s;
  if (kind <= 2) {
    // Realistic fractional telemetry / disk quota with 1..6 decimal digits
    const unit = pick(ALL_UNITS);
    const ul = unit.toLowerCase();
    const maxWhole = ul.startsWith('e') ? 15 : ul.startsWith('p') ? 999 : ul.startsWith('t') ? 4096 : 65535;
    const whole = randInt(0, maxWhole);
    const fracLen = randInt(1, 6);
    let frac = '';
    for (let j = 0; j < fracLen; j++) frac += String(rng() % 10);
    s = `${pick(LPADS)}${whole}.${frac}${pick(SEPS)}${unit}${pick(RPADS)}`;
  } else if (kind <= 4) {
    // High-precision fractional cloud/storage quotas (6..12 fractional digits)
    const unit = pick(['KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB']);
    const maxWhole = unit.startsWith('E') ? 14 : unit.startsWith('P') ? 512 : 16384;
    const whole = randInt(0, maxWhole);
    const fracLen = randInt(6, 12);
    let frac = '';
    for (let j = 0; j < fracLen; j++) frac += String(rng() % 10);
    s = `${pick(LPADS)}${whole}.${frac}${pick(SEPS)}${unit}${pick(RPADS)}`;
  } else if (kind <= 6) {
    // Raw byte counts (from small to > 2^53) with optional 'B' suffix and padding
    const hi = BigInt(rng() % 0x0010_0000);
    const lo = BigInt(rng());
    const val = (hi << 32n) | lo;
    const suf = pick(['', ' B', 'B', '  B', '\tB']);
    s = `${pick(LPADS)}${val.toString()}${suf}${pick(RPADS)}`;
  } else if (kind === 7) {
    // Boundary-adjacent values (around 1000^k and 1024^k +/- 128)
    const base = pick([1000n, 1024n, 1000n ** 2n, 1024n ** 2n, 1000n ** 3n, 1024n ** 3n, 1000n ** 4n, 1024n ** 4n, 1000n ** 5n, 1024n ** 5n]);
    const delta = BigInt(randInt(0, 256)) - 128n;
    const val = base + delta;
    s = `${pick(LPADS)}${val.toString()} B${pick(RPADS)}`;
  } else if (kind === 8) {
    // Leading-dot / trailing-dot / padded zero forms
    const unit = pick(['KB', 'MB', 'GB', 'TB', 'KiB', 'MiB', 'GiB', 'TiB']);
    if ((rng() & 1) === 0) {
      let frac = '';
      const fl = randInt(2, 8);
      for (let j = 0; j < fl; j++) frac += String(rng() % 10);
      s = `${pick(LPADS)}.${frac} ${unit}${pick(RPADS)}`;
    } else {
      const whole = randInt(1, 99999);
      s = `${pick(LPADS)}000${whole}. ${unit}${pick(RPADS)}`;
    }
  } else {
    // Pure integer with unit (memory/container limits: 64MiB, 512MB, 4096KiB, etc.)
    const unit = pick(ALL_UNITS);
    const ul = unit.toLowerCase();
    const maxWhole = ul.startsWith('e') ? 17 : 262144;
    const whole = randInt(0, maxWhole);
    s = `${pick(LPADS)}${whole}${pick(SEPS)}${unit}${pick(RPADS)}`;
  }
  if (Buffer.byteLength(s, 'utf8') <= 255 && oracleParse(s) !== null) {
    validEntries.push(s);
  }
}

// 2. Curated & generated invalid entries (1,500)
const curatedInvalid = [
  '', ' ', '\t', '   \t   ', '.', '..', '...', 'a124GB', '1.3.4 KB', '12 XB',
  '1.3 42.0 B', '1.3 ... B', '1 000 B', '12 MB\n', '\n12 MB', '12 MB\r\n',
  '12 MB\u00a0', '500\n', '500.0\u00a0', '12\nKB', '12\rKB', '12\u000bKB',
  '12\u000cKB', '12\u00a0KB', '-512 MB', '-0', '-1 B', '+5 KB', '+1.5 GiB',
  '+99999999999999999999', 'NaN', 'inf', 'infinity', '100 bytes', '100_000 B',
  '1e6 B', '0x100 B', '42 ZB', '42 YB', '8 MiBB', '64 GiB extra', 'B', 'KiB',
  '. B', '1..5 MB', '12.34.56 GiB', 'foo bar baz', '1000 bits', '256 Q',
];
for (const s of curatedInvalid) invalidEntries.push(s);

const BAD_UNITS = ['XB', 'ZB', 'YB', 'QB', 'bytes', 'byte', 'bib', 'bi', 'kbb', 'MiBB', 'GiBB', 'MB/s', 'KiB/s', 'bits', 'foo', 'unknown', 'KB extra'];
while (invalidEntries.length < INVALID_TARGET) {
  const kind = rng() % 8;
  let s;
  if (kind === 0) {
    // Unknown unit suffix
    s = `${pick(LPADS)}${randInt(1, 99999)}.${randInt(10, 9999)} ${pick(BAD_UNITS)}${pick(RPADS)}`;
  } else if (kind === 1) {
    // Multiple decimal points
    s = `${pick(LPADS)}${randInt(0, 999)}.${randInt(0, 999)}.${randInt(0, 999)} ${pick(['KB', 'MB', 'GiB', 'TB'])}`;
  } else if (kind === 2) {
    // Negative or signed with unit / overflow '+'
    if ((rng() & 1) === 0) {
      s = `${pick(LPADS)}-${randInt(1, 999999)}.${randInt(0, 99)} ${pick(['B', 'KB', 'MiB', 'GiB'])}`;
    } else {
      s = `+${randInt(19, 99)}44674407370955161599`;
    }
  } else if (kind === 3) {
    // Forbidden whitespace (\n, \r, \v, \f, NBSP)
    const badWs = pick(['\n', '\r', '\r\n', '\u000b', '\u000c', '\u00a0']);
    s = `${randInt(1, 65535)}.${randInt(0, 999)}${badWs}${pick(['KB', 'MB', 'GiB', 'TiB'])}`;
  } else if (kind === 4) {
    // Digit grouping with spaces or underscores or commas
    const sep = pick([' ', '_', ',']);
    s = `${randInt(1, 999)}${sep}${String(randInt(0, 999)).padStart(3, '0')}${sep}${String(randInt(0, 999)).padStart(3, '0')} B`;
  } else if (kind === 5) {
    // Trailing junk tokens after valid size
    s = `${randInt(1, 4096)}.${randInt(0, 99)} ${pick(['MiB', 'GiB', 'MB', 'GB'])} ${pick(['total', 'used', 'max', 'limit', 'free'])}`;
  } else if (kind === 6) {
    // Scientific / hex / alpha prefix
    const pfx = pick(['0x', 'size=', 'mem:', 'disk_', 'NaN_', 'inf_']);
    s = `${pfx}${randInt(100, 999999)}${pick(['', ' KB', ' MiB'])}`;
  } else {
    // Empty, whitespace-only, or dot-only
    s = pick(['', '   ', '\t\t  ', '.', '..', '...', ' . ', ' .. KB']);
  }
  if (Buffer.byteLength(s, 'utf8') <= 255 && oracleParse(s) === null) {
    invalidEntries.push(s);
  }
}

// Combine and deterministically Fisher-Yates shuffle all 10,000 entries
const allEntries = [...validEntries, ...invalidEntries];
if (allEntries.length !== TOTAL_COUNT) {
  throw new Error(`Expected ${TOTAL_COUNT} entries, got ${allEntries.length}`);
}
for (let i = allEntries.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  const tmp = allEntries[i];
  allEntries[i] = allEntries[j];
  allEntries[j] = tmp;
}

// Encode binary bundle "BSZ1"
const chunks = [];
const header = Buffer.alloc(16);
header.write('BSZ1', 0, 4, 'ascii');
header.writeUInt32LE(TOTAL_COUNT, 4);
header.writeUInt32LE(VALID_TARGET, 8);
header.writeUInt32LE(0, 12);
chunks.push(header);

for (const entry of allEntries) {
  const raw = Buffer.from(entry, 'utf8');
  if (raw.length > 255) throw new Error(`Entry too long (${raw.length}): ${entry}`);
  const lenBuf = Buffer.alloc(1);
  lenBuf[0] = raw.length;
  chunks.push(lenBuf, raw);
}

const bundle = Buffer.concat(chunks);
writeFileSync(OUT_PATH, bundle);

// Compute independent FNV-1a 64-bit checksum matching kernel.blood & kernel.rs
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = (1n << 64n) - 1n;

const mix = (h, v) => ((h ^ v) * FNV_PRIME) & MASK64;
const foldBytes = (h, buf) => {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
};

let h = FNV_OFFSET;
let okCount = 0n;
let errCount = 0n;
const MODES = ['iec', 'si', 'iec_short', 'si_short'];

for (const entry of allEntries) {
  const parsed = oracleParse(entry);
  if (parsed !== null) {
    okCount += 1n;
    h = mix(h, 1n);
    h = mix(h, parsed);
    for (const mode of MODES) {
      const formatted = Buffer.from(oracleDisplay(parsed, mode), 'utf8');
      h = mix(h, BigInt(formatted.length));
      h = foldBytes(h, formatted);
    }
  } else {
    errCount += 1n;
    h = mix(h, 0n);
  }
}

if (okCount !== BigInt(VALID_TARGET) || errCount !== BigInt(INVALID_TARGET)) {
  throw new Error(`Counts mismatch: ok=${okCount}, err=${errCount}`);
}
h = mix(h, okCount);
h = mix(h, errCount);
if (h === REJECTED) h ^= 1n;

const sha256 = createHash('sha256').update(bundle).digest('hex');
console.log(
  JSON.stringify(
    {
      fixture: OUT_PATH,
      bytes: bundle.length,
      kib: Number((bundle.length / 1024).toFixed(2)),
      sha256,
      entries: TOTAL_COUNT,
      valid: Number(okCount),
      invalid: Number(errCount),
      checksum_hex: '0x' + h.toString(16).padStart(16, '0'),
      checksum_dec: h.toString(10),
    },
    null,
    2,
  ),
);
