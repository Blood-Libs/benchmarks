#!/usr/bin/env node
// Deterministic fixture generator and independent JS FFT/DFT oracle for `329-rustfft`.
// Generates `_bench/329-rustfft/fixture.bin` (magic "FFT1") with 9 jobs covering
// power-of-2 (256, 1024, 4096), mixed-radix (360, 1000, 1536), and prime (97, 257, 509)
// FFTs — 304 frames (608 Forward+Inverse transforms), verifying that EVERY quantized
// bin `v * 128.0` is strictly > 1e-5 away from any half-integer `.5` boundary so
// Blood Native, Rust Native (AVX/FMA), Blood WASM, and Rust WASM achieve 100%
// bit-exact FNV-1a 64-bit parity.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;
const QUANT_SCALE = 128.0;
const MIN_HALF_MARGIN = 1e-5;

function mix(h, v) {
  return (((h ^ v) * FNV_PRIME) & MASK64);
}

// Half-away-from-zero rounding matching both Rust `f64::round` and Blood `std.f64.round`.
function roundHalfAway(x) {
  if (x >= 0.0) {
    return Math.floor(x + 0.5);
  }
  return -Math.floor(-x + 0.5);
}

function quantU64(x) {
  const q = BigInt(roundHalfAway(x * QUANT_SCALE));
  return BigInt.asUintN(64, q);
}

// Deterministic SplitMix64 PRNG (zero Math.random, zero clock).
function makeSplitMix64(seed0) {
  let state = seed0 & MASK64;
  return () => {
    state = (state + 0x9e3779b97f4a7c15n) & MASK64;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return (z ^ (z >> 31n)) & MASK64;
  };
}

// Independent pure-JS power-of-2 Cooley-Tukey radix-2 FFT (unnormalized).
function fftRadix2(re, im, inverse) {
  const n = re.length;
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const sign = inverse ? 1.0 : -1.0;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (sign * 2.0 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1.0;
      let wIm = 0.0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const aRe = re[i + j + half];
        const aIm = im[i + j + half];
        const vRe = aRe * wRe - aIm * wIm;
        const vIm = aRe * wIm + aIm * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nwRe = wRe * wlenRe - wIm * wlenIm;
        const nwIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nwRe;
        wIm = nwIm;
      }
    }
  }
}

// Independent pure-JS Bluestein arbitrary-length FFT oracle (caches plans by len).
const bluesteinCache = new Map();
function getBluesteinOracle(n) {
  if (bluesteinCache.has(n)) return bluesteinCache.get(n);
  let m = 1;
  while (m < 2 * n - 1) m <<= 1;
  const chirpRe = new Float64Array(n);
  const chirpIm = new Float64Array(n);
  const bRe = new Float64Array(m);
  const bIm = new Float64Array(m);
  const twice = 2 * n;
  for (let i = 0; i < n; i++) {
    const idx = (i * i) % twice;
    const ang = (-2.0 * Math.PI * idx) / twice;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    chirpRe[i] = c;
    chirpIm[i] = s;
    bRe[i] = c;
    bIm[i] = -s;
    if (i > 0) {
      bRe[m - i] = c;
      bIm[m - i] = -s;
    }
  }
  fftRadix2(bRe, bIm, false);
  const entry = { m, chirpRe, chirpIm, bRe, bIm };
  bluesteinCache.set(n, entry);
  return entry;
}

function oracleFftForward(srcRe, srcIm) {
  const n = srcRe.length;
  if ((n & (n - 1)) === 0) {
    const re = Float64Array.from(srcRe);
    const im = Float64Array.from(srcIm);
    fftRadix2(re, im, false);
    return { re, im };
  }
  const { m, chirpRe, chirpIm, bRe, bIm } = getBluesteinOracle(n);
  const aRe = new Float64Array(m);
  const aIm = new Float64Array(m);
  for (let i = 0; i < n; i++) {
    const xr = srcRe[i], xi = srcIm[i];
    const cr = chirpRe[i], ci = chirpIm[i];
    aRe[i] = xr * cr - xi * ci;
    aIm[i] = xr * ci + xi * cr;
  }
  fftRadix2(aRe, aIm, false);
  for (let i = 0; i < m; i++) {
    const ar = aRe[i], ai = aIm[i];
    const br = bRe[i], bi = bIm[i];
    aRe[i] = ar * br - ai * bi;
    aIm[i] = ar * bi + ai * br;
  }
  fftRadix2(aRe, aIm, true);
  const invM = 1.0 / m;
  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const vr = aRe[i] * invM;
    const vi = aIm[i] * invM;
    const cr = chirpRe[i], ci = chirpIm[i];
    outRe[i] = vr * cr - vi * ci;
    outIm[i] = vr * ci + vi * cr;
  }
  return { re: outRe, im: outIm };
}

function minHalfMargin(arr) {
  let minD = 0.5;
  for (let i = 0; i < arr.length; i++) {
    const scaled = arr[i] * QUANT_SCALE;
    const frac = Math.abs(scaled - Math.floor(scaled) - 0.5);
    if (frac < minD) minD = frac;
  }
  return minD;
}

// Build pool of exact 1/16 dyadic samples in [-3.9375, +3.9375] (127 distinct values).
// Because 128 * (m / 16) = 8 * m, every Inverse output `N * x[k] * 128` is an exact
// multiple of 8 (distance 0.500000000 from every `.5` boundary).
function buildPool(poolCount, seed) {
  const nextU64 = makeSplitMix64(seed);
  const poolRe = new Float64Array(poolCount);
  const poolIm = new Float64Array(poolCount);
  for (let i = 0; i < poolCount; i++) {
    const w = nextU64();
    const mRe = Number(w % 127n) - 63;
    const mIm = Number((w >> 16n) % 127n) - 63;
    poolRe[i] = mRe * 0.0625;
    poolIm[i] = mIm * 0.0625;
  }
  return { poolRe, poolIm };
}

function buildFixture(jobsSpec, poolCount, seed) {
  const { poolRe, poolIm } = buildPool(poolCount, seed);
  const jobs = [];
  const frameOffsets = [];
  let h = FNV_OFFSET;
  let globalMinMargin = 0.5;
  let totalFfts = 0;

  for (let j = 0; j < jobsSpec.length; j++) {
    const { len, frames } = jobsSpec[j];
    const maxOff = poolCount - len;
    const frameBase = frameOffsets.length;
    jobs.push({ len, frames, frameBase });

    for (let f = 0; f < frames; f++) {
      // Deterministic starting offset, nudged forward only if any bin lands near *.5
      let cand = (j * 521 + f * 137) % (maxOff + 1);
      let chosenOff = -1;
      let fwdOut = null;
      let chosenMargin = 0.0;

      for (let attempt = 0; attempt <= maxOff; attempt++) {
        const off = (cand + attempt) % (maxOff + 1);
        const subRe = poolRe.subarray(off, off + len);
        const subIm = poolIm.subarray(off, off + len);
        const out = oracleFftForward(subRe, subIm);
        const mRe = minHalfMargin(out.re);
        const mIm = minHalfMargin(out.im);
        const m = Math.min(mRe, mIm);
        if (m > MIN_HALF_MARGIN) {
          chosenOff = off;
          fwdOut = out;
          chosenMargin = m;
          break;
        }
      }
      if (chosenOff < 0) {
        throw new Error(`Failed to find safe offset for len=${len} frame=${f}`);
      }
      if (chosenMargin < globalMinMargin) globalMinMargin = chosenMargin;
      frameOffsets.push(chosenOff);

      // Fold forward output bins
      for (let k = 0; k < len; k++) {
        h = mix(h, quantU64(fwdOut.re[k]));
        h = mix(h, quantU64(fwdOut.im[k]));
      }
      // Inverse output is mathematically `len * pool[chosenOff + k]`
      const nf = len;
      for (let k = 0; k < len; k++) {
        h = mix(h, quantU64(poolRe[chosenOff + k] * nf));
        h = mix(h, quantU64(poolIm[chosenOff + k] * nf));
      }
      totalFfts += 2;
    }
    h = mix(h, BigInt(len));
    h = mix(h, BigInt(frames));
  }

  h = mix(h, BigInt(jobs.length));
  h = mix(h, BigInt(poolCount));
  if (h === REJECTED) h ^= 1n;

  // Serialize binary fixture ("FFT1")
  const totalBytes = 16 + jobs.length * 12 + frameOffsets.length * 4 + poolCount * 16;
  const buf = Buffer.alloc(totalBytes);
  buf.write('FFT1', 0, 4, 'ascii');
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(jobs.length, 8);
  buf.writeUInt32LE(poolCount, 12);

  let pos = 16;
  for (const job of jobs) {
    buf.writeUInt32LE(job.len, pos);
    buf.writeUInt32LE(job.frames, pos + 4);
    buf.writeUInt32LE(job.frameBase, pos + 8);
    pos += 12;
  }
  for (const off of frameOffsets) {
    buf.writeUInt32LE(off, pos);
    pos += 4;
  }
  for (let i = 0; i < poolCount; i++) {
    buf.writeDoubleLE(poolRe[i], pos);
    buf.writeDoubleLE(poolIm[i], pos + 8);
    pos += 16;
  }

  return { buf, checksum: h, globalMinMargin, totalFfts, frameOffsets };
}

// Main benchmark workload: 9 sizes (P2 + Mixed-Radix + Prime), 304 frames = 608 FFTs
const MAIN_JOBS = [
  { len: 256, frames: 64 },
  { len: 1024, frames: 32 },
  { len: 4096, frames: 16 },
  { len: 360, frames: 48 },
  { len: 1000, frames: 24 },
  { len: 1536, frames: 20 },
  { len: 97, frames: 48 },
  { len: 257, frames: 32 },
  { len: 509, frames: 20 },
];

const mainRes = buildFixture(MAIN_JOBS, 8192, 0x534e495045520329n);
writeFileSync(OUT_PATH, mainRes.buf);
const sha256 = createHash('sha256').update(mainRes.buf).digest('hex');

// Compact 9-job smoke fixture for Blood BIR VM verification in `blood/kernel.blood`
const SMOKE_JOBS = [
  { len: 16, frames: 1 },
  { len: 64, frames: 1 },
  { len: 256, frames: 1 },
  { len: 36, frames: 1 },
  { len: 100, frames: 1 },
  { len: 192, frames: 1 },
  { len: 17, frames: 1 },
  { len: 67, frames: 1 },
  { len: 97, frames: 1 },
];
const smokeRes = buildFixture(SMOKE_JOBS, 512, 0x534e495045520329n);

console.log(`fixture.bin: ${mainRes.buf.length} bytes`);
console.log(`SHA-256:     ${sha256}`);
console.log(`Total FFTs:  ${mainRes.totalFfts} (304 Forward + 304 Inverse)`);
console.log(`Min margin:  ${mainRes.globalMinMargin.toExponential(4)} (threshold ${MIN_HALF_MARGIN})`);
console.log(`Main CS:     0x${mainRes.checksum.toString(16).padStart(16, '0')} (${mainRes.checksum})`);
console.log(`Smoke off:   [${smokeRes.frameOffsets.join(', ')}]`);
console.log(`Smoke CS:    0x${smokeRes.checksum.toString(16).padStart(16, '0')} (${smokeRes.checksum})`);
console.log(`Smoke min:   ${smokeRes.globalMinMargin.toExponential(4)}`);
