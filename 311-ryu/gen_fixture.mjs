#!/usr/bin/env node
// Deterministic generator for 311-ryu benchmark fixture ("RYU1")
// + independent pure-JS BigInt Ryū 1.0.23 oracle computing exact 64-bit FNV-1a checksum.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');
const UPSTREAM_TABLE_PATH = join(
  __dirname,
  '..',
  '..',
  '311-ryu',
  '_upstream',
  'ryu-1.0.23',
  'src',
  'd2s_full_table.rs',
);

const N_F64 = 12000;
const N_F32 = 8000;

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG (no Math.random, no clock)
// ---------------------------------------------------------------------------
const MASK64 = (1n << 64n) - 1n;
const MASK32 = (1n << 32n) - 1n;

function makeSplitMix64(seed) {
  let state = BigInt(seed) & MASK64;
  return function nextU64() {
    state = (state + 0x9e3779b97f4a7c15n) & MASK64;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return (z ^ (z >> 31n)) & MASK64;
  };
}

const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);
function f64ToBits(x) {
  f64View.setFloat64(0, x, true);
  return f64View.getBigUint64(0, true);
}
function bitsToF64(b) {
  f64View.setBigUint64(0, b & MASK64, true);
  return f64View.getFloat64(0, true);
}

const f32Buf = new ArrayBuffer(4);
const f32View = new DataView(f32Buf);
function f32ToBits(x) {
  f32View.setFloat32(0, x, true);
  return f32View.getUint32(0, true);
}
function bitsToF32(b) {
  f32View.setUint32(0, b >>> 0, true);
  return f32View.getFloat32(0, true);
}

// ---------------------------------------------------------------------------
// Independent Literal JS BigInt Ryū 1.0.23 Oracle (from upstream spec)
// ---------------------------------------------------------------------------
const fullTableSrc = readFileSync(UPSTREAM_TABLE_PATH, 'utf8');
function parsePairs(name) {
  const re = new RegExp(name + '[^=]*=\\s*\\[([\\s\\S]*?)\\];');
  const m = fullTableSrc.match(re);
  if (!m) throw new Error('missing ' + name);
  const out = [];
  for (const pm of m[1].matchAll(/\((\d+),\s*(\d+)\)/g)) {
    out.push([BigInt(pm[1]), BigInt(pm[2])]);
  }
  return out;
}
const DOUBLE_POW5_INV_SPLIT = parsePairs('DOUBLE_POW5_INV_SPLIT');
const DOUBLE_POW5_SPLIT = parsePairs('DOUBLE_POW5_SPLIT');

const pow5bits = (e) => ((e * 1217359) >>> 19) + 1;
const log10_pow2 = (e) => (e * 78913) >>> 18;
const log10_pow5 = (e) => (e * 732923) >>> 20;

function pow5Factor64(v) {
  let count = 0;
  let cur = v;
  while (cur % 5n === 0n) {
    cur /= 5n;
    count++;
  }
  return count;
}

function mulShift64(m, mul, j) {
  const b0 = m * mul[0];
  const b2 = m * mul[1];
  return ((b0 >> 64n) + b2) >> BigInt(j - 64);
}

function d2dOracle(ieeeMantissa, ieeeExponent) {
  let e2, m2;
  if (ieeeExponent === 0) {
    e2 = 1 - 1023 - 52 - 2;
    m2 = ieeeMantissa;
  } else {
    e2 = ieeeExponent - 1023 - 52 - 2;
    m2 = (1n << 52n) | ieeeMantissa;
  }
  const even = (m2 & 1n) === 0n;
  const acceptBounds = even;
  const mv = 4n * m2;
  const mmShift = ieeeMantissa !== 0n || ieeeExponent <= 1 ? 1n : 0n;

  let vr, vp, vm, e10;
  let vmIsTrailingZeros = false;
  let vrIsTrailingZeros = false;

  if (e2 >= 0) {
    const q = log10_pow2(e2) - (e2 > 3 ? 1 : 0);
    e10 = q;
    const k = 125 + pow5bits(q) - 1;
    const i = -e2 + q + k;
    const mul = DOUBLE_POW5_INV_SPLIT[q];
    vr = mulShift64(mv, mul, i);
    vp = mulShift64(mv + 2n, mul, i);
    vm = mulShift64(mv - 1n - mmShift, mul, i);
    if (q <= 21) {
      if (mv % 5n === 0n) {
        vrIsTrailingZeros = pow5Factor64(mv) >= q;
      } else if (acceptBounds) {
        vmIsTrailingZeros = pow5Factor64(mv - 1n - mmShift) >= q;
      } else if (pow5Factor64(mv + 2n) >= q) {
        vp -= 1n;
      }
    }
  } else {
    const q = log10_pow5(-e2) - (-e2 > 1 ? 1 : 0);
    e10 = q + e2;
    const i = -e2 - q;
    const k = pow5bits(i) - 125;
    const j = q - k;
    const mul = DOUBLE_POW5_SPLIT[i];
    vr = mulShift64(mv, mul, j);
    vp = mulShift64(mv + 2n, mul, j);
    vm = mulShift64(mv - 1n - mmShift, mul, j);
    if (q <= 1) {
      vrIsTrailingZeros = true;
      if (acceptBounds) {
        vmIsTrailingZeros = mmShift === 1n;
      } else {
        vp -= 1n;
      }
    } else if (q < 63) {
      vrIsTrailingZeros = (mv & ((1n << BigInt(q)) - 1n)) === 0n;
    }
  }

  let removed = 0;
  let lastRemovedDigit = 0;
  let output;
  if (vmIsTrailingZeros || vrIsTrailingZeros) {
    while (vp / 10n > vm / 10n) {
      vmIsTrailingZeros = vmIsTrailingZeros && vm % 10n === 0n;
      vrIsTrailingZeros = vrIsTrailingZeros && lastRemovedDigit === 0;
      lastRemovedDigit = Number(vr % 10n);
      vr /= 10n;
      vp /= 10n;
      vm /= 10n;
      removed++;
    }
    if (vmIsTrailingZeros) {
      while (vm % 10n === 0n) {
        vrIsTrailingZeros = vrIsTrailingZeros && lastRemovedDigit === 0;
        lastRemovedDigit = Number(vr % 10n);
        vr /= 10n;
        vp /= 10n;
        vm /= 10n;
        removed++;
      }
    }
    if (vrIsTrailingZeros && lastRemovedDigit === 5 && vr % 2n === 0n) {
      lastRemovedDigit = 4;
    }
    output =
      vr +
      ((vr === vm && (!acceptBounds || !vmIsTrailingZeros)) || lastRemovedDigit >= 5
        ? 1n
        : 0n);
  } else {
    let roundUp = false;
    if (vp / 100n > vm / 100n) {
      roundUp = vr % 100n >= 50n;
      vr /= 100n;
      vp /= 100n;
      vm /= 100n;
      removed += 2;
    }
    while (vp / 10n > vm / 10n) {
      roundUp = vr % 10n >= 5n;
      vr /= 10n;
      vp /= 10n;
      vm /= 10n;
      removed++;
    }
    output = vr + (vr === vm || roundUp ? 1n : 0n);
  }
  return { mantissa: output, exponent: e10 + removed };
}

function ryuFormatF64Oracle(bits) {
  const expMask = 0x7ff0000000000000n;
  const mantMask = 0x000fffffffffffffn;
  const signMask = 0x8000000000000000n;
  if ((bits & expMask) === expMask) {
    if ((bits & mantMask) !== 0n) return 'NaN';
    return (bits & signMask) !== 0n ? '-inf' : 'inf';
  }
  const sign = (bits >> 63n) !== 0n;
  const mant = bits & mantMask;
  const exp = Number((bits >> 52n) & 0x7ffn);
  const prefix = sign ? '-' : '';
  if (exp === 0 && mant === 0n) return prefix + '0.0';

  const v = d2dOracle(mant, exp);
  const digits = v.mantissa.toString();
  const length = digits.length;
  const k = v.exponent;
  const kk = length + k;
  if (0 <= k && kk <= 16) {
    return prefix + digits + '0'.repeat(kk - length) + '.0';
  } else if (0 < kk && kk <= 16) {
    return prefix + digits.slice(0, kk) + '.' + digits.slice(kk);
  } else if (-5 < kk && kk <= 0) {
    return prefix + '0.' + '0'.repeat(-kk) + digits;
  } else if (length === 1) {
    return prefix + digits + 'e' + (kk - 1).toString();
  } else {
    return prefix + digits[0] + '.' + digits.slice(1) + 'e' + (kk - 1).toString();
  }
}

function mulShift32(m, factor, shift) {
  return (m * factor) >> BigInt(shift);
}

function f2dOracle(ieeeMantissa, ieeeExponent) {
  let e2, m2;
  if (ieeeExponent === 0) {
    e2 = 1 - 127 - 23 - 2;
    m2 = BigInt(ieeeMantissa);
  } else {
    e2 = ieeeExponent - 127 - 23 - 2;
    m2 = (1n << 23n) | BigInt(ieeeMantissa);
  }
  const even = (m2 & 1n) === 0n;
  const acceptBounds = even;
  const mv = 4n * m2;
  const mp = 4n * m2 + 2n;
  const mmShift = ieeeMantissa !== 0 || ieeeExponent <= 1 ? 1n : 0n;
  const mm = 4n * m2 - 1n - mmShift;

  let vr, vp, vm, e10;
  let vmIsTrailingZeros = false;
  let vrIsTrailingZeros = false;
  let lastRemovedDigit = 0;

  if (e2 >= 0) {
    const q = log10_pow2(e2);
    e10 = q;
    const k = 61 + pow5bits(q) - 1;
    const i = -e2 + q + k;
    const fac = DOUBLE_POW5_INV_SPLIT[q][1] + 1n;
    vr = mulShift32(mv, fac, i);
    vp = mulShift32(mp, fac, i);
    vm = mulShift32(mm, fac, i);
    if (q !== 0 && (vp - 1n) / 10n <= vm / 10n) {
      const l = 61 + pow5bits(q - 1) - 1;
      const fac2 = DOUBLE_POW5_INV_SPLIT[q - 1][1] + 1n;
      lastRemovedDigit = Number(mulShift32(mv, fac2, -e2 + q - 1 + l) % 10n);
    }
    if (q <= 9) {
      if (mv % 5n === 0n) {
        vrIsTrailingZeros = pow5Factor64(mv) >= q;
      } else if (acceptBounds) {
        vmIsTrailingZeros = pow5Factor64(mm) >= q;
      } else if (pow5Factor64(mp) >= q) {
        vp -= 1n;
      }
    }
  } else {
    const q = log10_pow5(-e2);
    e10 = q + e2;
    const i = -e2 - q;
    const k = pow5bits(i) - 61;
    let j = q - k;
    const fac = DOUBLE_POW5_SPLIT[i][1];
    vr = mulShift32(mv, fac, j);
    vp = mulShift32(mp, fac, j);
    vm = mulShift32(mm, fac, j);
    if (q !== 0 && (vp - 1n) / 10n <= vm / 10n) {
      j = q - 1 - (pow5bits(i + 1) - 61);
      const fac2 = DOUBLE_POW5_SPLIT[i + 1][1];
      lastRemovedDigit = Number(mulShift32(mv, fac2, j) % 10n);
    }
    if (q <= 1) {
      vrIsTrailingZeros = true;
      if (acceptBounds) {
        vmIsTrailingZeros = mmShift === 1n;
      } else {
        vp -= 1n;
      }
    } else if (q < 31) {
      vrIsTrailingZeros = (mv & ((1n << BigInt(q - 1)) - 1n)) === 0n;
    }
  }

  let removed = 0;
  let output;
  if (vmIsTrailingZeros || vrIsTrailingZeros) {
    while (vp / 10n > vm / 10n) {
      vmIsTrailingZeros = vmIsTrailingZeros && vm % 10n === 0n;
      vrIsTrailingZeros = vrIsTrailingZeros && lastRemovedDigit === 0;
      lastRemovedDigit = Number(vr % 10n);
      vr /= 10n;
      vp /= 10n;
      vm /= 10n;
      removed++;
    }
    if (vmIsTrailingZeros) {
      while (vm % 10n === 0n) {
        vrIsTrailingZeros = vrIsTrailingZeros && lastRemovedDigit === 0;
        lastRemovedDigit = Number(vr % 10n);
        vr /= 10n;
        vm /= 10n;
        removed++;
      }
    }
    if (vrIsTrailingZeros && lastRemovedDigit === 5 && vr % 2n === 0n) {
      lastRemovedDigit = 4;
    }
    output =
      vr +
      ((vr === vm && (!acceptBounds || !vmIsTrailingZeros)) || lastRemovedDigit >= 5
        ? 1n
        : 0n);
  } else {
    while (vp / 10n > vm / 10n) {
      lastRemovedDigit = Number(vr % 10n);
      vr /= 10n;
      vp /= 10n;
      vm /= 10n;
      removed++;
    }
    output = vr + (vr === vm || lastRemovedDigit >= 5 ? 1n : 0n);
  }
  return { mantissa: output, exponent: e10 + removed };
}

function ryuFormatF32Oracle(bits) {
  const b = bits >>> 0;
  if ((b & 0x7f800000) === 0x7f800000) {
    if ((b & 0x007fffff) !== 0) return 'NaN';
    return (b & 0x80000000) !== 0 ? '-inf' : 'inf';
  }
  const sign = (b >>> 31) !== 0;
  const mant = b & 0x007fffff;
  const exp = (b >>> 23) & 0xff;
  const prefix = sign ? '-' : '';
  if (exp === 0 && mant === 0) return prefix + '0.0';

  const v = f2dOracle(mant, exp);
  const digits = v.mantissa.toString();
  const length = digits.length;
  const k = v.exponent;
  const kk = length + k;
  if (0 <= k && kk <= 13) {
    return prefix + digits + '0'.repeat(kk - length) + '.0';
  } else if (0 < kk && kk <= 13) {
    return prefix + digits.slice(0, kk) + '.' + digits.slice(kk);
  } else if (-6 < kk && kk <= 0) {
    return prefix + '0.' + '0'.repeat(-kk) + digits;
  } else if (length === 1) {
    return prefix + digits + 'e' + (kk - 1).toString();
  } else {
    return prefix + digits[0] + '.' + digits.slice(1) + 'e' + (kk - 1).toString();
  }
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Checksum (matches HARNESS.md)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldAscii(h0, s) {
  let h = mix(h0, s.length);
  for (let i = 0; i < s.length; i++) {
    h = ((h ^ BigInt(s.charCodeAt(i))) * FNV_PRIME) & MASK64;
  }
  return h;
}

// ---------------------------------------------------------------------------
// Build Deterministic Corpus (12,000 f64 + 8,000 f32)
// ---------------------------------------------------------------------------
const rng = makeSplitMix64(0x311_2795_cafe_baben);
const nextU32 = () => Number(rng() & MASK32);

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Number(rng() % BigInt(i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
}

const f64List = [
  // Curated specials & boundaries
  0x0000000000000000n, // +0.0
  0x8000000000000000n, // -0.0
  0x7ff0000000000000n, // +inf
  0xfff0000000000000n, // -inf
  0x7ff8000000000000n, // +qNaN
  0xfff8000000000000n, // -qNaN
  0x7ff0000000000001n, // sNaN
  0x0000000000000001n, // 5e-324 (min positive subnormal)
  0x8000000000000001n, // -5e-324
  0x000fffffffffffffn, // max subnormal
  0x0010000000000000n, // min normal (2.2250738585072014e-308)
  0x8010000000000000n, // -min normal (24 bytes!)
  0x7fefffffffffffffn, // max finite (1.7976931348623157e308)
  0xffefffffffffffffn, // -max finite
  0x4830f0cf064dd592n, // looks_like_pow5 (q=22)
  0x4840f0cf064dd592n,
  0x4850f0cf064dd592n,
  f64ToBits(1.0),
  f64ToBits(-1.0),
  f64ToBits(0.3),
  f64ToBits(0.1),
  f64ToBits(Math.PI),
  f64ToBits(Math.E),
  f64ToBits(0.00001),
  f64ToBits(1e-6),
  f64ToBits(1234000000000000.0),
  f64ToBits(1.234e16),
  f64ToBits(9007199254740991.0),
  f64ToBits(9007199254740992.0),
  f64ToBits(2.9802322387695312e-8),
  f64ToBits(4.294967295),
  f64ToBits(4.294967296),
];

// Powers of 2 and 10
for (let p = -300; p <= 300; p += 10) f64List.push(f64ToBits(Number(`1e${p}`)));
for (let p = -1074; p <= 1023; p += 17) f64List.push(f64ToBits(Math.pow(2, p)));

// Fill up to N_F64 across realistic regimes
while (f64List.length < N_F64) {
  const bucket = nextU32() % 100;
  if (bucket < 25) {
    // Prices / telemetry / metrics (2-6 decimal places, signed)
    const sign = (nextU32() & 1) ? -1 : 1;
    const cents = Number(rng() % 100000000n);
    const scale = [10, 100, 1000, 10000, 100000][nextU32() % 5];
    f64List.push(f64ToBits(sign * (cents / scale)));
  } else if (bucket < 40) {
    // Exact integers up to 2^52
    const sign = (nextU32() & 1) ? -1 : 1;
    const shift = nextU32() % 52;
    const iv = Number((rng() & ((1n << BigInt(shift)) - 1n)) + 1n);
    f64List.push(f64ToBits(sign * iv));
  } else if (bucket < 55) {
    // Small decimals spanning pretty threshold (-5 < kk <= 0)
    const sign = (nextU32() & 1) ? -1 : 1;
    const exp = -9 + (nextU32() % 10);
    const coeff = 1 + (nextU32() % 999999);
    f64List.push(f64ToBits(sign * Number(`${coeff}e${exp}`)));
  } else if (bucket < 80) {
    // Full scientific dynamic range (biased exp 1..2046)
    const sign = (rng() & 1n) << 63n;
    const exp = BigInt(1 + (nextU32() % 2046)) << 52n;
    const mant = rng() & 0x000fffffffffffffn;
    f64List.push(sign | exp | mant);
  } else if (bucket < 90) {
    // Subnormals & denormal boundary
    const sign = (rng() & 1n) << 63n;
    const exp = (nextU32() % 3 === 0) ? (1n << 52n) : 0n;
    const mant = (rng() & 0x000fffffffffffffn) | 1n;
    f64List.push(sign | exp | mant);
  } else {
    // Arbitrary 64-bit patterns (including rare NaN/Inf)
    f64List.push(rng());
  }
}
shuffle(f64List);

const f32List = [
  0x00000000, // +0.0
  0x80000000, // -0.0
  0x7f800000, // +inf
  0xff800000, // -inf
  0x7fc00000, // +qNaN
  0xffc00000, // -qNaN
  0x7f800001, // sNaN
  0x00000001, // 1e-45
  0x80000001, // -1e-45
  0x007fffff, // max subnormal
  0x00800000, // min normal (1.1754944e-38)
  0x80800000, // -min normal
  0x7f7fffff, // max finite (3.4028235e38)
  0xff7fffff, // -max finite
  0x5d1502f9, // looks_like_pow5 (q=10)
  0x5d9502f9,
  0x5e1502f9,
  f32ToBits(1.0),
  f32ToBits(-1.0),
  f32ToBits(0.3),
  f32ToBits(Math.PI),
  f32ToBits(Math.E),
  f32ToBits(0.000001),
  f32ToBits(1e-7),
  f32ToBits(1234000000000.0),
  f32ToBits(1.234e13),
  f32ToBits(33554450.0),
  f32ToBits(305404.12),
  f32ToBits(8099.0312),
  f32ToBits(0.00024414062),
];

for (let p = -37; p <= 37; p += 3) f32List.push(f32ToBits(Number(`1e${p}`)));
for (let p = -149; p <= 127; p += 5) f32List.push(f32ToBits(Math.pow(2, p)));

while (f32List.length < N_F32) {
  const bucket = nextU32() % 100;
  if (bucket < 25) {
    // Sensor / graphics / ML weights & prices
    const sign = (nextU32() & 1) ? -1 : 1;
    const raw = nextU32() % 1000000;
    const scale = [10, 100, 1000, 10000][nextU32() % 4];
    f32List.push(f32ToBits(sign * (raw / scale)));
  } else if (bucket < 40) {
    // Exact integers up to 2^23
    const sign = (nextU32() & 1) ? -1 : 1;
    const shift = nextU32() % 23;
    const iv = (nextU32() & ((1 << shift) - 1)) + 1;
    f32List.push(f32ToBits(sign * iv));
  } else if (bucket < 55) {
    // Small decimals spanning pretty threshold (-6 < kk <= 0)
    const sign = (nextU32() & 1) ? -1 : 1;
    const exp = -10 + (nextU32() % 11);
    const coeff = 1 + (nextU32() % 99999);
    f32List.push(f32ToBits(sign * Number(`${coeff}e${exp}`)));
  } else if (bucket < 80) {
    // Full scientific dynamic range (biased exp 1..254)
    const sign = (nextU32() & 1) << 31;
    const exp = (1 + (nextU32() % 254)) << 23;
    const mant = nextU32() & 0x007fffff;
    f32List.push((sign | exp | mant) >>> 0);
  } else if (bucket < 90) {
    // Subnormals & denormal boundary
    const sign = (nextU32() & 1) << 31;
    const exp = (nextU32() % 3 === 0) ? (1 << 23) : 0;
    const mant = (nextU32() & 0x007fffff) | 1;
    f32List.push((sign | exp | mant) >>> 0);
  } else {
    // Arbitrary 32-bit patterns
    f32List.push(nextU32() >>> 0);
  }
}
shuffle(f32List);

// ---------------------------------------------------------------------------
// Serialize Binary Fixture ("RYU1") & Compute Independent Oracle Checksum
// ---------------------------------------------------------------------------
const totalSize = 16 + N_F64 * 8 + N_F32 * 4;
const out = Buffer.alloc(totalSize);
out.write('RYU1', 0, 4, 'ascii');
out.writeUInt32LE(N_F64, 4);
out.writeUInt32LE(N_F32, 8);
out.writeUInt32LE(1, 12);

let h = FNV_OFFSET;
let totalF64Bytes = 0;
let totalF32Bytes = 0;
let maxF64Len = 0;
let maxF32Len = 0;

let pos = 16;
for (let i = 0; i < N_F64; i++) {
  const bits = f64List[i];
  out.writeBigUInt64LE(bits, pos);
  pos += 8;
  const s = ryuFormatF64Oracle(bits);
  if (s.length > 24) throw new Error(`f64 len > 24: ${s}`);
  if (s.length > maxF64Len) maxF64Len = s.length;
  totalF64Bytes += s.length;
  // Cross-check finite round-trip with JS Number()!
  if ((bits & 0x7ff0000000000000n) !== 0x7ff0000000000000n) {
    const rt = f64ToBits(Number(s));
    if (rt !== bits) {
      throw new Error(`f64 oracle roundtrip mismatch: bits=0x${bits.toString(16)} s=${s} rt=0x${rt.toString(16)}`);
    }
  }
  h = foldAscii(h, s);
}

for (let j = 0; j < N_F32; j++) {
  const bits = f32List[j] >>> 0;
  out.writeUInt32LE(bits, pos);
  pos += 4;
  const s = ryuFormatF32Oracle(bits);
  if (s.length > 16) throw new Error(`f32 len > 16: ${s}`);
  if (s.length > maxF32Len) maxF32Len = s.length;
  totalF32Bytes += s.length;
  if ((bits & 0x7f800000) !== 0x7f800000) {
    const rt = f32ToBits(Math.fround(Number(s)));
    if (rt !== bits) {
      throw new Error(`f32 oracle roundtrip mismatch: bits=0x${bits.toString(16)} s=${s} rt=0x${rt.toString(16)}`);
    }
  }
  h = foldAscii(h, s);
}

if (pos !== totalSize) throw new Error(`pos mismatch ${pos} !== ${totalSize}`);
h = mix(h, N_F64);
h = mix(h, N_F32);
if (h === REJECTED) h ^= 1n;

writeFileSync(OUT_PATH, out);
const sha256 = createHash('sha256').update(out).digest('hex');

// Also compute the smoke-test oracle checksum for kernel.blood's embedded mini-corpus
const smokeF64 = [
  0x0000000000000000n,
  0x8000000000000000n,
  0x0000000000000001n,
  0x8010000000000000n,
  0x7fefffffffffffffn,
  0x400921fb54442d18n,
  0x4830f0cf064dd592n,
  0x7ff0000000000000n,
  0xfff0000000000000n,
  0x7ff8000000000000n,
];
const smokeF32 = [
  0x00000000,
  0x80000000,
  0x00000001,
  0x80800000,
  0x7f7fffff,
  0x40490fdb,
  0x5d1502f9,
  0x7f800000,
  0xff800000,
  0x7fc00000,
];
let sh = FNV_OFFSET;
for (const b of smokeF64) sh = foldAscii(sh, ryuFormatF64Oracle(b));
for (const b of smokeF32) sh = foldAscii(sh, ryuFormatF32Oracle(b));
sh = mix(sh, smokeF64.length);
sh = mix(sh, smokeF32.length);
if (sh === REJECTED) sh ^= 1n;

console.log(`fixture.bin: ${out.length} bytes (${N_F64} f64 + ${N_F32} f32)`);
console.log(`sha256:      ${sha256}`);
console.log(`f64 bytes:   ${totalF64Bytes} (max len ${maxF64Len}), f32 bytes: ${totalF32Bytes} (max len ${maxF32Len})`);
console.log(`oracle cs:   0x${h.toString(16).padStart(16, '0')} (${h.toString(10)})`);
console.log(`smoke cs:    0x${sh.toString(16).padStart(16, '0')} (${sh.toString(10)})`);
