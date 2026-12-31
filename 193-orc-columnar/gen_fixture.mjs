#!/usr/bin/env node
// Deterministic Apache ORC v1 fixture generator & independent FNV-1a 64-bit wire oracle
// for Benchmark 193 (Blood orc_columnar vs Rust orc-rust 0.9.0).
//
// Zero Math.random(), zero wall-clock timestamps — 100% reproducible SHA-256.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Checksum (must match Blood & Rust kernels bit-for-bit)
// ---------------------------------------------------------------------------
const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;
const CANONICAL_F32_NAN = 0x7fc00000n;
const CANONICAL_F64_NAN = 0x7ff8000000000000n;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

const f32Buf = new ArrayBuffer(4);
const f32View = new DataView(f32Buf);
function f32Bits(v) {
  if (Number.isNaN(v)) return CANONICAL_F32_NAN;
  f32View.setFloat32(0, v, true);
  return BigInt(f32View.getUint32(0, true));
}

const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);
function f64Bits(v) {
  if (Number.isNaN(v)) return CANONICAL_F64_NAN;
  f64View.setFloat64(0, v, true);
  return f64View.getBigUint64(0, true);
}

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG
// ---------------------------------------------------------------------------
let rngState = 0x1930_0c01_a7a5_4e21n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}

// ---------------------------------------------------------------------------
// Minimal Protobuf Encoder
// ---------------------------------------------------------------------------
class Buf {
  constructor() {
    this.chunks = [];
    this.len = 0;
  }
  pushByte(b) {
    this.chunks.push(Buffer.from([b & 0xff]));
    this.len += 1;
  }
  pushBytes(u8) {
    if (u8.length === 0) return;
    const b = Buffer.isBuffer(u8) ? u8 : Buffer.from(u8);
    this.chunks.push(b);
    this.len += b.length;
  }
  pushVarint(v) {
    let x = BigInt(v);
    if (x < 0n) x &= MASK64;
    const out = [];
    while (x >= 0x80n) {
      out.push(Number((x & 0x7fn) | 0x80n));
      x >>= 7n;
    }
    out.push(Number(x));
    this.pushBytes(out);
  }
  pushTag(field, wire) {
    this.pushVarint((BigInt(field) << 3n) | BigInt(wire));
  }
  pushUIntField(field, val) {
    this.pushTag(field, 0);
    this.pushVarint(val);
  }
  pushSInt64Field(field, val) {
    const v = BigInt(val);
    const zz = ((v << 1n) ^ (v >> 63n)) & MASK64;
    this.pushTag(field, 0);
    this.pushVarint(zz);
  }
  pushBoolField(field, val) {
    this.pushTag(field, 0);
    this.pushByte(val ? 1 : 0);
  }
  pushDoubleField(field, val) {
    this.pushTag(field, 1);
    const b = Buffer.allocUnsafe(8);
    b.writeDoubleLE(val, 0);
    this.pushBytes(b);
  }
  pushBytesField(field, bytes) {
    this.pushTag(field, 2);
    this.pushVarint(bytes.length);
    this.pushBytes(bytes);
  }
  pushStringField(field, s) {
    this.pushBytesField(field, Buffer.from(s, "utf8"));
  }
  pushPackedUIntField(field, arr) {
    const inner = new Buf();
    for (const v of arr) inner.pushVarint(v);
    this.pushBytesField(field, inner.finish());
  }
  finish() {
    return Buffer.concat(this.chunks, this.len);
  }
}

// ---------------------------------------------------------------------------
// ORC Byte RLE & Boolean RLE (MSB-first)
// ---------------------------------------------------------------------------
function encodeByteRle(bytes) {
  const out = [];
  let i = 0;
  const n = bytes.length;
  while (i < n) {
    // Check run of >= 3 identical bytes
    let run = 1;
    while (i + run < n && run < 130 && bytes[i + run] === bytes[i]) {
      run++;
    }
    if (run >= 3) {
      out.push((run - 3) & 0x7f);
      out.push(bytes[i] & 0xff);
      i += run;
    } else {
      const start = i;
      let lit = 0;
      while (i < n && lit < 128) {
        if (i + 2 < n && bytes[i] === bytes[i + 1] && bytes[i] === bytes[i + 2]) {
          break;
        }
        i++;
        lit++;
      }
      out.push((256 - lit) & 0xff);
      for (let k = 0; k < lit; k++) out.push(bytes[start + k] & 0xff);
    }
  }
  return Buffer.from(out);
}

function encodeBoolRle(bools) {
  const byteLen = Math.ceil(bools.length / 8);
  const packed = new Uint8Array(byteLen);
  for (let i = 0; i < bools.length; i++) {
    if (bools[i]) {
      packed[i >> 3] |= 0x80 >> (i & 7);
    }
  }
  return encodeByteRle(packed);
}

// ---------------------------------------------------------------------------
// ORC Integer RLE v2 Encoders (ShortRepeat, Direct, PatchedBase, Delta)
// ---------------------------------------------------------------------------
const BW_TABLE = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
  17, 18, 19, 20, 21, 22, 23, 24, 26, 28, 30, 32, 40, 48, 56, 64,
];

function closestFixedBits(n) {
  if (n <= 1) return 1;
  if (n <= 24) return n;
  if (n <= 26) return 26;
  if (n <= 28) return 28;
  if (n <= 30) return 30;
  if (n <= 32) return 32;
  if (n <= 40) return 40;
  if (n <= 48) return 48;
  if (n <= 56) return 56;
  return 64;
}

function encodeBitWidth(bw) {
  const fixed = closestFixedBits(bw);
  const idx = BW_TABLE.indexOf(fixed);
  if (idx < 0) throw new Error(`bad bit width ${bw}`);
  return idx;
}

function bitsUsedBigInt(u) {
  let x = BigInt(u);
  if (x === 0n) return 0;
  let b = 0;
  while (x > 0n) {
    b++;
    x >>= 1n;
  }
  return b;
}

function zigzag64(v) {
  const x = BigInt(v);
  return ((x << 1n) ^ (x >> 63n)) & MASK64;
}

function zigzag32(v) {
  const x = v | 0;
  return BigInt(((x << 1) ^ (x >> 31)) >>> 0);
}

function writeUnsignedVarint(out, u) {
  let x = BigInt(u);
  while (x >= 0x80n) {
    out.push(Number((x & 0x7fn) | 0x80n));
    x >>= 7n;
  }
  out.push(Number(x));
}

function writeBeBytes(out, val, byteWidth) {
  const x = BigInt(val);
  for (let i = byteWidth - 1; i >= 0; i--) {
    out.push(Number((x >> BigInt(i * 8)) & 0xffn));
  }
}

function packIntsMsb(out, vals, bitWidth) {
  let acc = 0n;
  let bits = 0;
  const mask = (1n << BigInt(bitWidth)) - 1n;
  for (const v of vals) {
    acc = (acc << BigInt(bitWidth)) | (BigInt(v) & mask);
    bits += bitWidth;
    while (bits >= 8) {
      bits -= 8;
      out.push(Number((acc >> BigInt(bits)) & 0xffn));
    }
    acc &= (1n << BigInt(bits)) - 1n;
  }
  if (bits > 0) {
    out.push(Number((acc << BigInt(8 - bits)) & 0xffn));
  }
}

function writeShortRepeat(out, val, count, signed, is32 = false) {
  if (count < 3 || count > 10) throw new Error("short repeat count");
  const u = signed ? (is32 ? zigzag32(val) : zigzag64(val)) : BigInt(val);
  const bw = Math.max(1, Math.ceil(bitsUsedBigInt(u) / 8));
  const hdr = ((bw - 1) << 3) | (count - 3);
  out.push(hdr);
  writeBeBytes(out, u, bw);
}

function writeDirect(out, vals, signed, is32 = false) {
  if (vals.length < 1 || vals.length > 512) throw new Error("direct len");
  const enc = vals.map((v) =>
    signed ? (is32 ? zigzag32(v) : zigzag64(v)) : BigInt(v),
  );
  let maxBits = 1;
  for (const u of enc) {
    const b = bitsUsedBigInt(u);
    if (b > maxBits) maxBits = b;
  }
  const bw = closestFixedBits(maxBits);
  const ebw = encodeBitWidth(bw);
  const rl = vals.length - 1;
  out.push(0x40 | (ebw << 1) | ((rl >> 8) & 1));
  out.push(rl & 0xff);
  packIntsMsb(out, enc, bw);
}

function writeFixedDelta(out, base, delta, count, signed) {
  if (count < 2 || count > 512) throw new Error("fixed delta len");
  const rl = count - 1;
  out.push(0xc0 | ((rl >> 8) & 1));
  out.push(rl & 0xff);
  writeUnsignedVarint(out, signed ? zigzag64(base) : BigInt(base));
  writeUnsignedVarint(out, zigzag64(delta));
}

function writeVaryingDelta(out, vals, signed) {
  if (vals.length < 3 || vals.length > 512) throw new Error("varying delta len");
  const base = BigInt(vals[0]);
  const firstDelta = BigInt(vals[1]) - base;
  if (firstDelta <= 0n) {
    throw new Error("fixture varying delta must be strictly positive firstDelta");
  }
  const subDeltas = [];
  let maxD = 0n;
  for (let i = 2; i < vals.length; i++) {
    const d = BigInt(vals[i]) - BigInt(vals[i - 1]);
    if (d < 0n) throw new Error("varying delta not monotonic increasing");
    subDeltas.push(d);
    if (d > maxD) maxD = d;
  }
  let bw = closestFixedBits(bitsUsedBigInt(maxD));
  if (bw === 1) bw = 2; // ORC spec: bitWidth=0 is fixed delta, bump 1->2
  const ebw = encodeBitWidth(bw);
  const rl = vals.length - 1;
  out.push(0xc0 | (ebw << 1) | ((rl >> 8) & 1));
  out.push(rl & 0xff);
  writeUnsignedVarint(out, signed ? zigzag64(base) : base);
  writeUnsignedVarint(out, zigzag64(firstDelta));
  packIntsMsb(out, subDeltas, bw);
}

function writePatchedBase(out, vals, valueBitWidth = 8, patchBitWidth = 16) {
  // All vals are BigInt >= 0, base = min(vals), residuals fit in valueBitWidth + patchBitWidth.
  if (vals.length < 2 || vals.length > 512) throw new Error("patched base len");
  let base = vals[0];
  for (const v of vals) if (v < base) base = v;
  if (base < 0n) throw new Error("fixture patched base expects non-negative base");

  const baseByteWidth = Math.max(1, Math.ceil((bitsUsedBigInt(base) + 1) / 8));
  const mask = (1n << BigInt(valueBitWidth)) - 1n;
  const reduced = [];
  const patches = [];
  let lastPatchIdx = 0;
  let maxGap = 0;
  const jumpPatch = 255n << BigInt(patchBitWidth);

  for (let idx = 0; idx < vals.length; idx++) {
    const diff = vals[idx] - base;
    if (diff > mask) {
      const patchBits = diff >> BigInt(valueBitWidth);
      if (patchBits >= (1n << BigInt(patchBitWidth))) {
        throw new Error("patch overflow");
      }
      let gap = idx - lastPatchIdx;
      if (gap === 511) {
        maxGap = 255;
        patches.push(jumpPatch);
        patches.push(jumpPatch);
        gap = 1;
      } else if (gap > 255) {
        maxGap = 255;
        patches.push(jumpPatch);
        gap -= 255;
      } else if (gap > maxGap) {
        maxGap = gap;
      }
      patches.push((BigInt(gap) << BigInt(patchBitWidth)) | patchBits);
      lastPatchIdx = idx;
      reduced.push(diff & mask);
    } else {
      reduced.push(diff);
    }
  }
  if (patches.length === 0 || patches.length > 31) {
    throw new Error(`unexpected patch count ${patches.length}`);
  }
  const pgw = Math.max(1, bitsUsedBigInt(BigInt(maxGap)));
  const ebw = encodeBitWidth(valueBitWidth);
  const epw = encodeBitWidth(patchBitWidth);
  const rl = vals.length - 1;

  out.push(0x80 | (ebw << 1) | ((rl >> 8) & 1));
  out.push(rl & 0xff);
  out.push(((baseByteWidth - 1) << 5) | epw);
  out.push(((pgw - 1) << 5) | patches.length);
  writeBeBytes(out, base, baseByteWidth);
  packIntsMsb(out, reduced, closestFixedBits(valueBitWidth));
  packIntsMsb(out, patches, closestFixedBits(pgw + patchBitWidth));
}

// Adaptive ShortRepeat + Direct encoder (uses ShortRepeat for runs of 3..10, Direct otherwise)
function encodeShortRepeatAndDirect(vals, signed, is32 = false) {
  const out = [];
  let i = 0;
  const n = vals.length;
  while (i < n) {
    let run = 1;
    while (i + run < n && run < 10 && vals[i + run] === vals[i]) {
      run++;
    }
    if (run >= 3) {
      writeShortRepeat(out, vals[i], run, signed, is32);
      i += run;
    } else {
      const lit = [];
      while (i < n && lit.length < 512) {
        if (i + 2 < n && vals[i] === vals[i + 1] && vals[i] === vals[i + 2]) {
          break;
        }
        lit.push(vals[i]);
        i++;
      }
      writeDirect(out, lit, signed, is32);
    }
  }
  return Buffer.from(out);
}

// ---------------------------------------------------------------------------
// Schema & Dataset Generation (4 stripes x 4,000 rows = 16,000 rows)
// ---------------------------------------------------------------------------
const NUM_STRIPES = 4;
const ROWS_PER_STRIPE = 4000;

// Lexicographically sorted dictionary of 16 cloud regions
const REGIONS = [
  "ap-northeast-1",
  "ap-south-1",
  "ap-southeast-1",
  "ca-central-1",
  "eu-central-1",
  "eu-north-1",
  "eu-south-1",
  "eu-west-1",
  "eu-west-2",
  "me-central-1",
  "sa-east-1",
  "us-central-1",
  "us-east-1",
  "us-east-2",
  "us-west-1",
  "us-west-2",
];

// Compact direct-encoded telemetry event labels (avg ~4.1 bytes)
const LABELS = [
  "ok",
  "hit",
  "miss",
  "edge",
  "sync",
  "warn",
  "slow",
  "drop",
  "tx01",
  "tx02",
  "tx07",
  "tx19",
  "rx44",
  "q_hi",
  "q_lo",
  "ack",
  "nack",
  "ping",
  "cold",
  "warm",
  "ev9a",
  "ev3c",
  "p99",
  "eof",
];

function buildColStatsInt(vals, present) {
  let nn = 0;
  let hasNull = false;
  let mn = null;
  let mx = null;
  let sum = 0n;
  for (let i = 0; i < vals.length; i++) {
    if (present && !present[i]) {
      hasNull = true;
      continue;
    }
    const v = BigInt(vals[i]);
    nn++;
    if (mn === null || v < mn) mn = v;
    if (mx === null || v > mx) mx = v;
    sum += v;
  }
  return { kind: "int", nn, hasNull, mn, mx, sum };
}

function buildColStatsDouble(vals, present) {
  let nn = 0;
  let hasNull = false;
  let mn = null;
  let mx = null;
  let sum = 0;
  for (let i = 0; i < vals.length; i++) {
    if (present && !present[i]) {
      hasNull = true;
      continue;
    }
    const v = vals[i];
    nn++;
    if (mn === null || v < mn) mn = v;
    if (mx === null || v > mx) mx = v;
    sum += v;
  }
  return { kind: "double", nn, hasNull, mn, mx, sum };
}

function buildColStatsString(strs, present) {
  let nn = 0;
  let hasNull = false;
  let mn = null;
  let mx = null;
  let sum = 0n;
  for (let i = 0; i < strs.length; i++) {
    if (present && !present[i]) {
      hasNull = true;
      continue;
    }
    const s = strs[i];
    nn++;
    if (mn === null || s < mn) mn = s;
    if (mx === null || s > mx) mx = s;
    sum += BigInt(Buffer.byteLength(s, "utf8"));
  }
  return { kind: "string", nn, hasNull, mn, mx, sum };
}

function buildColStatsBool(vals, present) {
  let nn = 0;
  let hasNull = false;
  let trueCount = 0;
  for (let i = 0; i < vals.length; i++) {
    if (present && !present[i]) {
      hasNull = true;
      continue;
    }
    nn++;
    if (vals[i]) trueCount++;
  }
  return { kind: "bool", nn, hasNull, trueCount };
}

function encodeColStats(st) {
  const b = new Buf();
  b.pushUIntField(1, st.nn);
  if (st.nn > 0) {
    if (st.kind === "int") {
      const ib = new Buf();
      ib.pushSInt64Field(1, st.mn);
      ib.pushSInt64Field(2, st.mx);
      ib.pushSInt64Field(3, st.sum);
      b.pushBytesField(2, ib.finish());
    } else if (st.kind === "double") {
      const db = new Buf();
      db.pushDoubleField(1, st.mn);
      db.pushDoubleField(2, st.mx);
      db.pushDoubleField(3, st.sum);
      b.pushBytesField(3, db.finish());
    } else if (st.kind === "string") {
      const sb = new Buf();
      sb.pushStringField(1, st.mn);
      sb.pushStringField(2, st.mx);
      sb.pushSInt64Field(3, st.sum);
      b.pushBytesField(4, sb.finish());
    } else if (st.kind === "bool") {
      const bb = new Buf();
      bb.pushPackedUIntField(1, [st.trueCount]);
      b.pushBytesField(5, bb.finish());
    }
  }
  b.pushBoolField(10, st.hasNull);
  return b.finish();
}

function mergeStats(list) {
  const first = list[0];
  if (first.kind === "root") {
    return { kind: "root", nn: list.reduce((a, x) => a + x.nn, 0), hasNull: false };
  }
  let nn = 0;
  let hasNull = false;
  if (first.kind === "int") {
    let mn = null, mx = null, sum = 0n;
    for (const s of list) {
      nn += s.nn;
      if (s.hasNull) hasNull = true;
      if (s.nn > 0) {
        if (mn === null || s.mn < mn) mn = s.mn;
        if (mx === null || s.mx > mx) mx = s.mx;
        sum += s.sum;
      }
    }
    return { kind: "int", nn, hasNull, mn, mx, sum };
  }
  if (first.kind === "double") {
    let mn = null, mx = null, sum = 0;
    for (const s of list) {
      nn += s.nn;
      if (s.hasNull) hasNull = true;
      if (s.nn > 0) {
        if (mn === null || s.mn < mn) mn = s.mn;
        if (mx === null || s.mx > mx) mx = s.mx;
        sum += s.sum;
      }
    }
    return { kind: "double", nn, hasNull, mn, mx, sum };
  }
  if (first.kind === "string") {
    let mn = null, mx = null, sum = 0n;
    for (const s of list) {
      nn += s.nn;
      if (s.hasNull) hasNull = true;
      if (s.nn > 0) {
        if (mn === null || s.mn < mn) mn = s.mn;
        if (mx === null || s.mx > mx) mx = s.mx;
        sum += s.sum;
      }
    }
    return { kind: "string", nn, hasNull, mn, mx, sum };
  }
  if (first.kind === "bool") {
    let trueCount = 0;
    for (const s of list) {
      nn += s.nn;
      if (s.hasNull) hasNull = true;
      trueCount += s.trueCount;
    }
    return { kind: "bool", nn, hasNull, trueCount };
  }
  throw new Error("unknown stats kind");
}

function generateFixture() {
  const fileChunks = [Buffer.from("ORC", "ascii")];
  let fileOffset = 3;

  const stripeInfos = [];
  const stripeStatsAll = [];
  let oracleHash = FNV_OFFSET;
  let totalRows = 0;
  let globalId = 1_000_000n;

  for (let s = 0; s < NUM_STRIPES; s++) {
    const N = ROWS_PER_STRIPE;

    // 1. id: LONG (non-null, alternating fixed Delta & varying Delta chunks)
    const idVals = new Array(N);
    for (let i = 0; i < N; i++) {
      const chunkIdx = i >> 9; // 512-row chunks
      if ((chunkIdx & 1) === 0) {
        // Fixed delta (+1 on even stripes, +7 on odd stripes)
        globalId += s % 2 === 0 ? 1n : 7n;
      } else {
        // Varying positive delta in [1..12]
        const step = BigInt(1 + (nextU32() % 12));
        globalId += step;
      }
      idVals[i] = globalId;
    }

    // 2. ts_ms: LONG (nullable ~10%, encoded with PatchedBase in 512-elem chunks)
    const tsPresent = new Array(N);
    const tsVals = new Array(N);
    const tsNonNull = [];
    const stripeBaseTs = 1_735_600_000_000n + BigInt(s) * 86_400_000n;
    for (let i = 0; i < N; i++) {
      const p = nextU32() % 100 >= 10;
      tsPresent[i] = p;
      if (p) {
        const idxInCol = tsNonNull.length;
        const posInChunk = idxInCol & 511;
        // Place ~10 outliers per 512-element chunk, including a gap > 255 in chunk 0
        let isSpike = false;
        if (idxInCol < 512) {
          isSpike = posInChunk === 17 || posInChunk === 310 || posInChunk === 490;
        } else {
          isSpike = posInChunk % 47 === 13;
        }
        const jitter = BigInt(nextU32() & 0xff);
        const v = isSpike
          ? stripeBaseTs + (BigInt(1 + (nextU32() % 60000)) << 8n) + jitter
          : stripeBaseTs + jitter;
        tsVals[i] = v;
        tsNonNull.push(v);
      } else {
        tsVals[i] = 0n;
      }
    }

    // 3. region: STRING DICTIONARY_V2 (nullable ~8%, bursty runs of 3..9 + varied)
    const regPresent = new Array(N);
    const regIdx = new Array(N);
    const regStr = new Array(N);
    const regNonNullIdx = [];
    let curBurstReg = nextU32() % REGIONS.length;
    let burstLeft = 0;
    for (let i = 0; i < N; i++) {
      const p = nextU32() % 100 >= 8;
      regPresent[i] = p;
      if (p) {
        let ix;
        if (burstLeft > 0) {
          ix = curBurstReg;
          burstLeft--;
        } else if (nextU32() % 100 < 45) {
          curBurstReg = nextU32() % REGIONS.length;
          burstLeft = 3 + (nextU32() % 6); // runs of 4..9 -> exercises ShortRepeat!
          ix = curBurstReg;
        } else {
          ix = nextU32() % REGIONS.length;
        }
        regIdx[i] = ix;
        regStr[i] = REGIONS[ix];
        regNonNullIdx.push(ix);
      } else {
        regIdx[i] = 0;
        regStr[i] = "";
      }
    }

    // 4. metric: DOUBLE (nullable ~15%)
    const metPresent = new Array(N);
    const metVals = new Array(N);
    const metNonNull = [];
    for (let i = 0; i < N; i++) {
      const p = nextU32() % 100 >= 15;
      metPresent[i] = p;
      if (p) {
        // Clean finite IEEE-754 doubles (including negative and zero)
        const raw = ((nextU32() % 200001) - 50000) * 0.125;
        metVals[i] = raw;
        metNonNull.push(raw);
      } else {
        metVals[i] = 0.0;
      }
    }

    // 5. score: FLOAT (nullable ~15%)
    const scoPresent = new Array(N);
    const scoVals = new Array(N);
    const scoNonNull = [];
    for (let i = 0; i < N; i++) {
      const p = nextU32() % 100 >= 15;
      scoPresent[i] = p;
      if (p) {
        const raw = Math.fround(((nextU32() % 4096) - 512) / 32.0);
        scoVals[i] = raw;
        scoNonNull.push(raw);
      } else {
        scoVals[i] = 0.0;
      }
    }

    // 6. flags: INT (nullable ~15%, signed i32 with ShortRepeat runs + Direct)
    const flgPresent = new Array(N);
    const flgVals = new Array(N);
    const flgNonNull = [];
    let flgBurstVal = 0;
    let flgBurstLeft = 0;
    for (let i = 0; i < N; i++) {
      const p = nextU32() % 100 >= 15;
      flgPresent[i] = p;
      if (p) {
        let v;
        if (flgBurstLeft > 0) {
          v = flgBurstVal;
          flgBurstLeft--;
        } else if (nextU32() % 100 < 35) {
          flgBurstVal = (nextU32() % 128) - 64;
          flgBurstLeft = 3 + (nextU32() % 5);
          v = flgBurstVal;
        } else {
          v = (nextU32() % 16001) - 6000;
        }
        flgVals[i] = v | 0;
        flgNonNull.push(v | 0);
      } else {
        flgVals[i] = 0;
      }
    }

    // 7. active: BOOLEAN (nullable ~8%, mixed runs + alternating bits)
    const actPresent = new Array(N);
    const actVals = new Array(N);
    const actNonNull = [];
    for (let i = 0; i < N; i++) {
      const p = nextU32() % 100 >= 8;
      actPresent[i] = p;
      if (p) {
        const block = (i >> 6) & 3;
        let b;
        if (block === 0) b = true;
        else if (block === 1) b = false;
        else b = (nextU32() & 1) === 1;
        actVals[i] = b;
        actNonNull.push(b);
      } else {
        actVals[i] = false;
      }
    }

    // 8. label: STRING DIRECT_V2 (nullable ~18%, compact UTF-8 tags)
    const lblPresent = new Array(N);
    const lblVals = new Array(N);
    const lblNonNullBufs = [];
    const lblNonNullLens = [];
    for (let i = 0; i < N; i++) {
      const p = nextU32() % 100 >= 18;
      lblPresent[i] = p;
      if (p) {
        const sVal = LABELS[nextU32() % LABELS.length];
        lblVals[i] = sVal;
        const sb = Buffer.from(sVal, "utf8");
        lblNonNullBufs.push(sb);
        lblNonNullLens.push(sb.length);
      } else {
        lblVals[i] = "";
      }
    }

    // Fold every row into the independent FNV-1a 64-bit wire oracle
    for (let r = 0; r < N; r++) {
      // 1. id (always present)
      oracleHash = mix(oracleHash, 1n);
      oracleHash = mix(oracleHash, idVals[r]);

      // 2. ts_ms
      if (tsPresent[r]) {
        oracleHash = mix(oracleHash, 1n);
        oracleHash = mix(oracleHash, tsVals[r]);
      } else {
        oracleHash = mix(oracleHash, 0n);
      }

      // 3. region
      if (regPresent[r]) {
        const rb = Buffer.from(regStr[r], "utf8");
        oracleHash = mix(oracleHash, 1n);
        oracleHash = mix(oracleHash, BigInt(rb.length));
        for (let k = 0; k < rb.length; k++) {
          oracleHash = mix(oracleHash, BigInt(rb[k]));
        }
      } else {
        oracleHash = mix(oracleHash, 0n);
      }

      // 4. metric
      if (metPresent[r]) {
        oracleHash = mix(oracleHash, 1n);
        oracleHash = mix(oracleHash, f64Bits(metVals[r]));
      } else {
        oracleHash = mix(oracleHash, 0n);
      }

      // 5. score
      if (scoPresent[r]) {
        oracleHash = mix(oracleHash, 1n);
        oracleHash = mix(oracleHash, f32Bits(scoVals[r]));
      } else {
        oracleHash = mix(oracleHash, 0n);
      }

      // 6. flags (zero-extended 32-bit pattern)
      if (flgPresent[r]) {
        oracleHash = mix(oracleHash, 1n);
        oracleHash = mix(oracleHash, BigInt(flgVals[r] >>> 0));
      } else {
        oracleHash = mix(oracleHash, 0n);
      }

      // 7. active
      if (actPresent[r]) {
        oracleHash = mix(oracleHash, 1n);
        oracleHash = mix(oracleHash, actVals[r] ? 1n : 0n);
      } else {
        oracleHash = mix(oracleHash, 0n);
      }

      // 8. label
      if (lblPresent[r]) {
        const lb = Buffer.from(lblVals[r], "utf8");
        oracleHash = mix(oracleHash, 1n);
        oracleHash = mix(oracleHash, BigInt(lb.length));
        for (let k = 0; k < lb.length; k++) {
          oracleHash = mix(oracleHash, BigInt(lb[k]));
        }
      } else {
        oracleHash = mix(oracleHash, 0n);
      }
    }
    totalRows += N;

    // Encode all streams for this stripe
    const streams = []; // { kind, column, bytes }

    // Col 1: id (DELTA fixed + varying)
    {
      const idOut = [];
      for (let off = 0; off < N; off += 512) {
        const slice = idVals.slice(off, Math.min(off + 512, N));
        const chunkIdx = off >> 9;
        if ((chunkIdx & 1) === 0) {
          const step = slice.length >= 2 ? slice[1] - slice[0] : 1n;
          writeFixedDelta(idOut, slice[0], step, slice.length, true);
        } else {
          writeVaryingDelta(idOut, slice, true);
        }
      }
      streams.push({ kind: 1, column: 1, bytes: Buffer.from(idOut) });
    }

    // Col 2: ts_ms (PRESENT + PATCHED_BASE)
    {
      streams.push({ kind: 0, column: 2, bytes: encodeBoolRle(tsPresent) });
      const tsOut = [];
      for (let off = 0; off < tsNonNull.length; off += 512) {
        const slice = tsNonNull.slice(off, Math.min(off + 512, tsNonNull.length));
        if (slice.length >= 32) {
          writePatchedBase(tsOut, slice, 8, 16);
        } else {
          writeDirect(tsOut, slice, true, false);
        }
      }
      streams.push({ kind: 1, column: 2, bytes: Buffer.from(tsOut) });
    }

    // Col 3: region (PRESENT + DICTIONARY_V2: DATA indices, LENGTH dict lens, DICTIONARY_DATA)
    {
      streams.push({ kind: 0, column: 3, bytes: encodeBoolRle(regPresent) });
      const dictBufs = REGIONS.map((r) => Buffer.from(r, "utf8"));
      const dictLens = dictBufs.map((b) => b.length);
      const dictData = Buffer.concat(dictBufs);
      const dictLenStream = encodeShortRepeatAndDirect(dictLens, false, false);
      const idxStream = encodeShortRepeatAndDirect(regNonNullIdx, false, false);
      streams.push({ kind: 1, column: 3, bytes: idxStream });
      streams.push({ kind: 2, column: 3, bytes: dictLenStream });
      streams.push({ kind: 3, column: 3, bytes: dictData });
    }

    // Col 4: metric (PRESENT + raw LE f64)
    {
      streams.push({ kind: 0, column: 4, bytes: encodeBoolRle(metPresent) });
      const mb = Buffer.allocUnsafe(metNonNull.length * 8);
      for (let i = 0; i < metNonNull.length; i++) mb.writeDoubleLE(metNonNull[i], i * 8);
      streams.push({ kind: 1, column: 4, bytes: mb });
    }

    // Col 5: score (PRESENT + raw LE f32)
    {
      streams.push({ kind: 0, column: 5, bytes: encodeBoolRle(scoPresent) });
      const sb = Buffer.allocUnsafe(scoNonNull.length * 4);
      for (let i = 0; i < scoNonNull.length; i++) sb.writeFloatLE(scoNonNull[i], i * 4);
      streams.push({ kind: 1, column: 5, bytes: sb });
    }

    // Col 6: flags (PRESENT + signed 32-bit RLE v2 ShortRepeat + Direct)
    {
      streams.push({ kind: 0, column: 6, bytes: encodeBoolRle(flgPresent) });
      streams.push({
        kind: 1,
        column: 6,
        bytes: encodeShortRepeatAndDirect(flgNonNull, true, true),
      });
    }

    // Col 7: active (PRESENT + Boolean RLE)
    {
      streams.push({ kind: 0, column: 7, bytes: encodeBoolRle(actPresent) });
      streams.push({ kind: 1, column: 7, bytes: encodeBoolRle(actNonNull) });
    }

    // Col 8: label (PRESENT + DIRECT_V2 DATA + LENGTH)
    {
      streams.push({ kind: 0, column: 8, bytes: encodeBoolRle(lblPresent) });
      streams.push({ kind: 1, column: 8, bytes: Buffer.concat(lblNonNullBufs) });
      streams.push({
        kind: 2,
        column: 8,
        bytes: encodeShortRepeatAndDirect(lblNonNullLens, false, false),
      });
    }

    const stripeOffset = fileOffset;
    let dataLength = 0;
    for (const st of streams) {
      fileChunks.push(st.bytes);
      dataLength += st.bytes.length;
    }

    // Build StripeFooter
    const sf = new Buf();
    for (const st of streams) {
      const sb = new Buf();
      sb.pushUIntField(1, st.kind);
      sb.pushUIntField(2, st.column);
      sb.pushUIntField(3, st.bytes.length);
      sf.pushBytesField(1, sb.finish());
    }
    const colEncodings = [
      { kind: 0 }, // 0: root struct DIRECT
      { kind: 2 }, // 1: id DIRECT_V2
      { kind: 2 }, // 2: ts_ms DIRECT_V2
      { kind: 3, dictSize: REGIONS.length }, // 3: region DICTIONARY_V2
      { kind: 0 }, // 4: metric DIRECT
      { kind: 0 }, // 5: score DIRECT
      { kind: 2 }, // 6: flags DIRECT_V2
      { kind: 0 }, // 7: active DIRECT
      { kind: 2 }, // 8: label DIRECT_V2
    ];
    for (const ce of colEncodings) {
      const cb = new Buf();
      cb.pushUIntField(1, ce.kind);
      if (ce.dictSize !== undefined) cb.pushUIntField(2, ce.dictSize);
      sf.pushBytesField(2, cb.finish());
    }
    const sfBytes = sf.finish();
    fileChunks.push(sfBytes);

    fileOffset += dataLength + sfBytes.length;
    stripeInfos.push({
      offset: stripeOffset,
      indexLength: 0,
      dataLength,
      footerLength: sfBytes.length,
      numberOfRows: N,
    });

    // Per-stripe statistics
    const stStats = [
      { kind: "root", nn: N, hasNull: false },
      buildColStatsInt(idVals, null),
      buildColStatsInt(tsVals, tsPresent),
      buildColStatsString(regStr, regPresent),
      buildColStatsDouble(metVals, metPresent),
      buildColStatsDouble(scoVals, scoPresent),
      buildColStatsInt(flgVals, flgPresent),
      buildColStatsBool(actVals, actPresent),
      buildColStatsString(lblVals, lblPresent),
    ];
    stripeStatsAll.push(stStats);
  }

  const contentLength = fileOffset;

  // Build Metadata (StripeStatistics)
  const meta = new Buf();
  for (const stStats of stripeStatsAll) {
    const ss = new Buf();
    for (const cs of stStats) {
      ss.pushBytesField(1, encodeColStats(cs));
    }
    meta.pushBytesField(1, ss.finish());
  }
  const metaBytes = meta.finish();
  fileChunks.push(metaBytes);

  // Build Footer
  const footer = new Buf();
  footer.pushUIntField(1, 3); // headerLength
  footer.pushUIntField(2, contentLength); // contentLength
  for (const si of stripeInfos) {
    const sib = new Buf();
    sib.pushUIntField(1, si.offset);
    sib.pushUIntField(2, si.indexLength);
    sib.pushUIntField(3, si.dataLength);
    sib.pushUIntField(4, si.footerLength);
    sib.pushUIntField(5, si.numberOfRows);
    footer.pushBytesField(3, sib.finish());
  }

  // Schema types (0..8)
  const rootType = new Buf();
  rootType.pushUIntField(1, 12); // STRUCT
  rootType.pushPackedUIntField(2, [1, 2, 3, 4, 5, 6, 7, 8]);
  for (const name of ["id", "ts_ms", "region", "metric", "score", "flags", "active", "label"]) {
    rootType.pushStringField(3, name);
  }
  footer.pushBytesField(4, rootType.finish());

  for (const kind of [4, 4, 7, 6, 5, 3, 0, 7]) {
    const tb = new Buf();
    tb.pushUIntField(1, kind);
    footer.pushBytesField(4, tb.finish());
  }

  // UserMetadataItem
  const umi = new Buf();
  umi.pushStringField(1, "generator");
  umi.pushBytesField(2, Buffer.from("orc-columnar-bench-v1", "utf8"));
  footer.pushBytesField(5, umi.finish());

  footer.pushUIntField(6, totalRows); // numberOfRows

  // Merged file-level ColumnStatistics
  for (let c = 0; c < 9; c++) {
    const merged = mergeStats(stripeStatsAll.map((ss) => ss[c]));
    footer.pushBytesField(7, encodeColStats(merged));
  }
  footer.pushUIntField(8, 10000); // rowIndexStride
  footer.pushUIntField(9, 1); // writer
  footer.pushUIntField(11, 2); // PROLEPTIC_GREGORIAN
  const footerBytes = footer.finish();
  fileChunks.push(footerBytes);

  // Build PostScript
  const ps = new Buf();
  ps.pushUIntField(1, footerBytes.length); // footerLength
  ps.pushUIntField(2, 0); // CompressionKind::NONE
  ps.pushUIntField(3, 262144); // compressionBlockSize
  ps.pushPackedUIntField(4, [0, 12]); // ORC v0.12 (v1)
  ps.pushUIntField(5, metaBytes.length); // metadataLength
  ps.pushUIntField(6, 6); // writerVersion
  ps.pushStringField(8000, "ORC"); // magic (last field)
  const psBytes = ps.finish();
  if (psBytes.length > 255) throw new Error(`postscript too large: ${psBytes.length}`);
  fileChunks.push(psBytes);
  fileChunks.push(Buffer.from([psBytes.length]));

  const outBytes = Buffer.concat(fileChunks);

  // Finalize oracle checksum
  oracleHash = mix(oracleHash, BigInt(totalRows));
  if (oracleHash === REJECTED) oracleHash ^= 1n;

  fs.writeFileSync(OUT_PATH, outBytes);
  const sha256 = crypto.createHash("sha256").update(outBytes).digest("hex");

  console.log(`fixture:  ${OUT_PATH}`);
  console.log(`size:     ${outBytes.length} bytes (${(outBytes.length / 1024).toFixed(2)} KiB)`);
  console.log(`stripes:  ${NUM_STRIPES} (${ROWS_PER_STRIPE} rows/stripe, ${totalRows} total rows)`);
  console.log(`sha256:   ${sha256}`);
  console.log(`checksum: 0x${oracleHash.toString(16).padStart(16, "0")} (${oracleHash.toString(10)})`);
  for (let i = 0; i < stripeInfos.length; i++) {
    const si = stripeInfos[i];
    console.log(
      `  stripe[${i}]: offset=${si.offset} data=${si.dataLength} footer=${si.footerLength} rows=${si.numberOfRows}`,
    );
  }
}

generateFixture();
