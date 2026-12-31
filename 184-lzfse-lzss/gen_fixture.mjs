#!/usr/bin/env node
// Deterministic fixture generator and independent Apple LZFSE wire oracle for
// benchmark 184-lzfse-lzss (Apple LZFSE v2/v1 + LZVN + Raw).
//
// Produces `fixture.bin`:
//   [count: u32_le = 8]
//   repeated 8 times: [clen: u32_le][lzfse_stream_bytes[clen]]
//
// Covers all 5 Apple LZFSE magic blocks (`bvx2`, `bvx1`, `bvxn`, `bvx-`, `bvx$`).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Apple LZFSE Constants & Tables
// ---------------------------------------------------------------------------

const MAGIC_EOS = 0x24787662;
const MAGIC_RAW = 0x2d787662;
const MAGIC_VX1 = 0x31787662;
const MAGIC_VX2 = 0x32787662;
const MAGIC_VXN = 0x6e787662;

const LMDS_PER_BLOCK = 10000;
const LITERALS_PER_BLOCK = 40000;
const MAX_L_VALUE = 315;
const MAX_M_VALUE = 2359;
const MAX_D_VALUE = 262139;
const VN_MAX_DISTANCE = 65535;

const WEIGHTS_BITS = [
  2, 3, 2, 5, 2, 3, 2, 8, 2, 3, 2, 5, 2, 3, 2, 14,
  2, 3, 2, 5, 2, 3, 2, 8, 2, 3, 2, 5, 2, 3, 2, 14,
];
const WEIGHTS_VAL = [
  0, 2, 1, 4, 0, 3, 1, -1, 0, 2, 1, 5, 0, 3, 1, -1,
  0, 2, 1, 6, 0, 3, 1, -1, 0, 2, 1, 7, 0, 3, 1, -1,
];

const L_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 5, 8];
const L_BASE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 20, 28, 60];
const M_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 5, 8, 11];
const M_BASE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 24, 56, 312];
const D_EXTRA = Array.from({ length: 64 }, (_, i) => i >> 2);
const D_BASE = [];
{
  let b = 0;
  for (let i = 0; i < 64; i++) {
    D_BASE.push(b);
    b += 1 << D_EXTRA[i];
  }
}

const VN_OP = [
  0, 0, 0, 0, 0, 0, 9, 2, 0, 0, 0, 0, 0, 0, 8, 2,
  0, 0, 0, 0, 0, 0, 8, 2, 0, 0, 0, 0, 0, 0, 10, 2,
  0, 0, 0, 0, 0, 0, 10, 2, 0, 0, 0, 0, 0, 0, 10, 2,
  0, 0, 0, 0, 0, 0, 10, 2, 0, 0, 0, 0, 0, 0, 10, 2,
  0, 0, 0, 0, 0, 0, 3, 2, 0, 0, 0, 0, 0, 0, 3, 2,
  0, 0, 0, 0, 0, 0, 3, 2, 0, 0, 0, 0, 0, 0, 3, 2,
  0, 0, 0, 0, 0, 0, 3, 2, 0, 0, 0, 0, 0, 0, 3, 2,
  10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10,
  0, 0, 0, 0, 0, 0, 3, 2, 0, 0, 0, 0, 0, 0, 3, 2,
  0, 0, 0, 0, 0, 0, 3, 2, 0, 0, 0, 0, 0, 0, 3, 2,
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
  0, 0, 0, 0, 0, 0, 3, 2, 0, 0, 0, 0, 0, 0, 3, 2,
  10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10,
  5, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
  7, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
];

function lSymbol(v) {
  if (v < 16) return v;
  if (v < 20) return 16;
  if (v < 28) return 17;
  if (v < 60) return 18;
  return 19;
}

function mSymbol(v) {
  if (v < 16) return v;
  if (v < 24) return 16;
  if (v < 56) return 17;
  if (v < 312) return 18;
  return 19;
}

function dSymbol(v) {
  for (let i = 63; i >= 0; i--) {
    if (v >= D_BASE[i]) return i;
  }
  return 0;
}

function encodeVlcWeight(w) {
  if (w === 0) return [0, 2];
  if (w === 1) return [2, 2];
  if (w === 2) return [1, 3];
  if (w === 3) return [5, 3];
  if (w === 4) return [3, 5];
  if (w === 5) return [11, 5];
  if (w === 6) return [19, 5];
  if (w === 7) return [27, 5];
  if (w < 24) return [((w - 8) << 4) + 7, 8];
  return [((w - 24) << 4) + 15, 14];
}

function normalizeWeights(weights, base, count, inTotal, outTotal) {
  if (inTotal === 0) return;
  const shift = Math.clz32(outTotal);
  const mult = Math.floor(0x80000000 / inTotal);
  const round = 1 << (shift - 1);
  let maxW = 0;
  let maxIdx = 0;
  let rem = outTotal;
  for (let i = 0; i < count; i++) {
    const raw = weights[base + i];
    if (!raw) continue;
    let f = Number((BigInt(raw) * BigInt(mult) + BigInt(round)) >> BigInt(shift));
    if (f === 0) f = 1;
    weights[base + i] = f;
    rem -= f;
    if (f > maxW) {
      maxW = f;
      maxIdx = i;
    }
  }
  if (rem >= 0 || -rem < Math.floor(weights[base + maxIdx] / 4)) {
    weights[base + maxIdx] += rem;
  } else {
    let overflow = -rem;
    for (let sh = 3; sh >= 0 && overflow > 0; sh--) {
      for (let i = 0; i < count && overflow > 0; i++) {
        const w = weights[base + i];
        if (w > 1) {
          const dec = Math.min((w - 1) >> sh, overflow);
          weights[base + i] = w - dec;
          overflow -= dec;
        }
      }
    }
    if (overflow !== 0) throw new Error("normalize overflow");
  }
}

function buildETable(weights, base, count, nStates) {
  const nClz = Math.clz32(nStates);
  const tbl = new Array(count);
  let total = 0;
  for (let i = 0; i < count; i++) {
    const w = weights[base + i];
    if (w === 0) {
      tbl[i] = { tK: -nStates, tW: 0 };
    } else {
      const k = Math.clz32(w) - nClz;
      tbl[i] = { tK: 1024 * k - (w << k), tW: nStates + total - w };
      total += w;
    }
  }
  return tbl;
}

class FwdBitWriter {
  constructor() {
    this.accum = 0n;
    this.bits = 0n;
    this.bytes = [];
  }
  push(val, nBits) {
    if (nBits === 0) return;
    this.accum |= BigInt(val) << this.bits;
    this.bits += BigInt(nBits);
  }
  flush() {
    while (this.bits >= 8n) {
      this.bytes.push(Number(this.accum & 0xffn));
      this.accum >>= 8n;
      this.bits -= 8n;
    }
  }
  finalize() {
    this.flush();
    if (this.bits > 0n) {
      this.bytes.push(Number(this.accum & 0xffn));
      const off = Number(8n - this.bits);
      this.accum = 0n;
      this.bits = 0n;
      return off;
    }
    return 0;
  }
}

function fseEncodeSym(e, bw, state) {
  const nBits = (e.tK + state) >>> 10;
  const nextState = e.tW + (state >>> nBits);
  bw.push(state & ((1 << nBits) - 1), nBits);
  return nextState;
}

// ---------------------------------------------------------------------------
// Apple LZFSE Encoders (`bvx-`, `bvxn`, `bvx1`, `bvx2` + `bvx$`)
// ---------------------------------------------------------------------------

function encodeRawStream(src) {
  const out = Buffer.alloc(8 + src.length + 4);
  out.writeUInt32LE(MAGIC_RAW, 0);
  out.writeUInt32LE(src.length, 4);
  src.copy(out, 8);
  out.writeUInt32LE(MAGIC_EOS, 8 + src.length);
  return out;
}

function encodeVnStream(src) {
  const pay = [];
  const htable = new Uint32Array(16384);
  let prevDist = 0;
  let litStart = 0;
  let pos = 0;

  function emitLits(start, len) {
    while (len >= 16) {
      const c = Math.min(len, 271);
      pay.push(0xe0, c - 16);
      for (let i = 0; i < c; i++) pay.push(src[start + i]);
      start += c;
      len -= c;
    }
    if (len > 0) {
      pay.push(0xe0 | len);
      for (let i = 0; i < len; i++) pay.push(src[start + i]);
    }
  }
  function emitMatchTail(rem) {
    while (rem > 15) {
      const c = Math.min(rem, 271);
      pay.push(0xf0, c - 16);
      rem -= c;
    }
    if (rem > 0) pay.push(0xf0 | rem);
  }
  function emitLmd(lStart, lLen, mLen, dist) {
    while (lLen >= 16) {
      const c = Math.min(lLen, 271);
      pay.push(0xe0, c - 16);
      for (let i = 0; i < c; i++) pay.push(src[lStart + i]);
      lStart += c;
      lLen -= c;
    }
    if (lLen >= 4) {
      pay.push(0xe0 | lLen);
      for (let i = 0; i < lLen; i++) pay.push(src[lStart + i]);
      lStart += lLen;
      lLen = 0;
    }
    const maxShort = 10 - 2 * lLen;
    if (dist === prevDist) {
      if (lLen === 0) {
        emitMatchTail(mLen);
      } else {
        const n = Math.min(mLen, maxShort);
        pay.push((lLen << 6) | ((n - 3) << 3) | 6);
        for (let i = 0; i < lLen; i++) pay.push(src[lStart + i]);
        emitMatchTail(mLen - n);
      }
    } else if (dist < 0x600) {
      const n = Math.min(mLen, maxShort);
      pay.push((lLen << 6) | ((n - 3) << 3) | ((dist >> 8) & 7), dist & 0xff);
      for (let i = 0; i < lLen; i++) pay.push(src[lStart + i]);
      emitMatchTail(mLen - n);
    } else if (dist < 0x4000 && mLen > maxShort && mLen <= 0x22) {
      const mAdj = mLen - 3;
      pay.push(0xa0 | (lLen << 3) | ((mAdj >> 2) & 7), (mAdj & 3) | ((dist & 0x3f) << 2), (dist >> 6) & 0xff);
      for (let i = 0; i < lLen; i++) pay.push(src[lStart + i]);
    } else {
      const n = Math.min(mLen, maxShort);
      pay.push((lLen << 6) | ((n - 3) << 3) | 7, dist & 0xff, (dist >> 8) & 0xff);
      for (let i = 0; i < lLen; i++) pay.push(src[lStart + i]);
      emitMatchTail(mLen - n);
    }
    prevDist = dist;
  }

  const limit = src.length - 3;
  while (pos < limit) {
    const word = src.readUInt32LE(pos);
    const slot = (Math.imul(word, 2654435761) >>> 18) & 16383;
    const prev = htable[slot];
    htable[slot] = pos + 1;
    if (prev !== 0) {
      const mpos = prev - 1;
      const dist = pos - mpos;
      if (dist > 0 && dist <= VN_MAX_DISTANCE && src.readUInt32LE(mpos) === word) {
        let mlen = 4;
        while (pos + mlen < src.length && src[pos + mlen] === src[mpos + mlen]) mlen++;
        let back = 0;
        while (pos - back > litStart && mpos - back > 0 && src[pos - back - 1] === src[mpos - back - 1]) back++;
        const mStart = pos - back;
        const tot = mlen + back;
        emitLmd(litStart, mStart - litStart, tot, dist);
        const nextPos = mStart + tot;
        const idxEnd = Math.min(nextPos, limit);
        for (let p = pos + 1; p < idxEnd; p++) {
          const w2 = src.readUInt32LE(p);
          htable[(Math.imul(w2, 2654435761) >>> 18) & 16383] = p + 1;
        }
        pos = nextPos;
        litStart = nextPos;
        continue;
      }
    }
    pos++;
  }
  if (litStart < src.length) emitLits(litStart, src.length - litStart);
  pay.push(0x06, 0, 0, 0, 0, 0, 0, 0);

  const out = Buffer.alloc(12 + pay.length + 4);
  out.writeUInt32LE(MAGIC_VXN, 0);
  out.writeUInt32LE(src.length, 4);
  out.writeUInt32LE(pay.length, 8);
  Buffer.from(pay).copy(out, 12);
  out.writeUInt32LE(MAGIC_EOS, 12 + pay.length);
  return out;
}

function encodeFseStream(src, isV2) {
  const chunks = [];
  const htable = new Uint32Array(16384);
  let blockRawStart = 0;
  let lits = [];
  let lmds = [];
  let prevDist = 0;

  function emitBlock(blockRawEnd) {
    const nRaw = blockRawEnd - blockRawStart;
    const nLits = lits.length;
    const paddedLits = Math.ceil(nLits / 4) * 4;
    const padByte = nLits > 0 ? lits[0] : 0;
    while (lits.length < paddedLits) lits.push(padByte);

    const weights = new Uint16Array(360);
    for (const item of lmds) {
      weights[lSymbol(item.l)]++;
      weights[20 + mSymbol(item.m)]++;
      weights[40 + dSymbol(item.d)]++;
    }
    for (let i = 0; i < nLits; i++) weights[104 + lits[i]]++;
    normalizeWeights(weights, 0, 20, lmds.length, 64);
    normalizeWeights(weights, 20, 20, lmds.length, 64);
    normalizeWeights(weights, 40, 64, lmds.length, 256);
    normalizeWeights(weights, 104, 256, nLits, 1024);

    const eL = buildETable(weights, 0, 20, 64);
    const eM = buildETable(weights, 20, 20, 64);
    const eD = buildETable(weights, 40, 64, 256);
    const eU = buildETable(weights, 104, 256, 1024);

    // Weights payload
    let wBuf;
    if (isV2) {
      const wb = [];
      let accum = 0, abits = 0;
      for (let i = 0; i < 360; i++) {
        const [c, b] = encodeVlcWeight(weights[i]);
        accum |= c << abits;
        abits += b;
        while (abits >= 8) { wb.push(accum & 0xff); accum >>>= 8; abits -= 8; }
      }
      if (abits > 0) wb.push(accum & 0xff);
      wBuf = Buffer.from(wb);
    } else {
      wBuf = Buffer.alloc(722);
      for (let i = 0; i < 360; i++) wBuf.writeUInt16LE(weights[i], i * 2);
    }

    // Literals 4-way FSE
    const lbw = new FwdBitWriter();
    let s0 = 1024, s1 = 1024, s2 = 1024, s3 = 1024;
    for (let i = paddedLits; i > 0; i -= 4) {
      s3 = fseEncodeSym(eU[lits[i - 1]], lbw, s3);
      s2 = fseEncodeSym(eU[lits[i - 2]], lbw, s2);
      s1 = fseEncodeSym(eU[lits[i - 3]], lbw, s1);
      s0 = fseEncodeSym(eU[lits[i - 4]], lbw, s0);
      lbw.flush();
    }
    const litOff = lbw.finalize();
    const litBuf = Buffer.from(lbw.bytes);

    // LMD FSE with 8 zero prefix bytes
    const mbw = new FwdBitWriter();
    let stL = 64, stM = 64, stD = 256;
    for (let i = lmds.length - 1; i >= 0; i--) {
      const { l, m, d } = lmds[i];
      const ds = dSymbol(d);
      mbw.push(d - D_BASE[ds], D_EXTRA[ds]);
      stD = fseEncodeSym(eD[ds], mbw, stD);
      const ms = mSymbol(m);
      mbw.push(m - M_BASE[ms], M_EXTRA[ms]);
      stM = fseEncodeSym(eM[ms], mbw, stM);
      const ls = lSymbol(l);
      mbw.push(l - L_BASE[ls], L_EXTRA[ls]);
      stL = fseEncodeSym(eL[ls], mbw, stL);
      mbw.flush();
    }
    const lmdOff = mbw.finalize();
    const lmdBuf = Buffer.concat([Buffer.alloc(8), Buffer.from(mbw.bytes)]);

    let hdr;
    if (isV2) {
      hdr = Buffer.alloc(32);
      hdr.writeUInt32LE(MAGIC_VX2, 0);
      hdr.writeUInt32LE(nRaw, 4);
      const p0 = BigInt(paddedLits)
        | (BigInt(litBuf.length) << 20n)
        | (BigInt(lmds.length) << 40n)
        | (BigInt(7 - litOff) << 60n);
      const p1 = BigInt(s0 - 1024)
        | (BigInt(s1 - 1024) << 10n)
        | (BigInt(s2 - 1024) << 20n)
        | (BigInt(s3 - 1024) << 30n)
        | (BigInt(lmdBuf.length) << 40n)
        | (BigInt(7 - lmdOff) << 60n);
      const p2 = BigInt(32 + wBuf.length)
        | (BigInt(stL - 64) << 32n)
        | (BigInt(stM - 64) << 42n)
        | (BigInt(stD - 256) << 52n);
      hdr.writeBigUInt64LE(p0, 8);
      hdr.writeBigUInt64LE(p1, 16);
      hdr.writeBigUInt64LE(p2, 24);
    } else {
      hdr = Buffer.alloc(50);
      hdr.writeUInt32LE(MAGIC_VX1, 0);
      hdr.writeUInt32LE(nRaw, 4);
      hdr.writeUInt32LE(litBuf.length + lmdBuf.length, 8);
      hdr.writeUInt32LE(paddedLits, 12);
      hdr.writeUInt32LE(lmds.length, 16);
      hdr.writeUInt32LE(litBuf.length, 20);
      hdr.writeUInt32LE(lmdBuf.length, 24);
      hdr.writeUInt32LE((0 - litOff) >>> 0, 28);
      hdr.writeUInt16LE(s0 - 1024, 32);
      hdr.writeUInt16LE(s1 - 1024, 34);
      hdr.writeUInt16LE(s2 - 1024, 36);
      hdr.writeUInt16LE(s3 - 1024, 38);
      hdr.writeUInt32LE((0 - lmdOff) >>> 0, 40);
      hdr.writeUInt16LE(stL - 64, 44);
      hdr.writeUInt16LE(stM - 64, 46);
      hdr.writeUInt16LE(stD - 256, 48);
    }
    chunks.push(hdr, wBuf, litBuf, lmdBuf);
    blockRawStart = blockRawEnd;
    lits = [];
    lmds = [];
    prevDist = 0;
  }

  function pushLmd(lStart, lLen, mLen, dist) {
    let lp = lStart, lr = lLen, mr = mLen;
    while (lr > MAX_L_VALUE) {
      const cap = LITERALS_PER_BLOCK - lits.length;
      if (lmds.length === LMDS_PER_BLOCK || cap === 0) { emitBlock(lp); continue; }
      const c = Math.min(cap, MAX_L_VALUE);
      for (let i = 0; i < c; i++) lits.push(src[lp + i]);
      lmds.push({ l: c, m: 0, d: 1 });
      prevDist = 1;
      lp += c; lr -= c;
    }
    while (lr > 0 && (lmds.length === LMDS_PER_BLOCK || lits.length + lr > LITERALS_PER_BLOCK)) {
      const cap = LITERALS_PER_BLOCK - lits.length;
      if (lmds.length < LMDS_PER_BLOCK && cap > 0) {
        const c = Math.min(cap, lr);
        for (let i = 0; i < c; i++) lits.push(src[lp + i]);
        lmds.push({ l: c, m: 0, d: 1 });
        prevDist = 1;
        lp += c; lr -= c;
      }
      emitBlock(lp);
    }
    if (lmds.length === LMDS_PER_BLOCK) emitBlock(lp);
    for (let i = 0; i < lr; i++) lits.push(src[lp + i]);
    let curRaw = lp + lr;
    if (mr === 0) {
      if (lr > 0) {
        const ed = prevDist === 1 ? 0 : 1;
        prevDist = 1;
        lmds.push({ l: lr, m: 0, d: ed });
      }
      return;
    }
    let firstL = lr;
    while (mr > 0) {
      if (lmds.length === LMDS_PER_BLOCK) emitBlock(curRaw);
      const mc = Math.min(mr, MAX_M_VALUE);
      const ed = prevDist === dist ? 0 : dist;
      prevDist = dist;
      lmds.push({ l: firstL, m: mc, d: ed });
      firstL = 0;
      mr -= mc;
      curRaw += mc;
    }
  }

  let litStart = 0;
  let pos = 0;
  const limit = src.length - 3;
  while (pos < limit) {
    const word = src.readUInt32LE(pos);
    const slot = (Math.imul(word, 2654435761) >>> 18) & 16383;
    const prev = htable[slot];
    htable[slot] = pos + 1;
    if (prev !== 0) {
      const mpos = prev - 1;
      const dist = pos - mpos;
      if (dist > 0 && dist <= MAX_D_VALUE && src.readUInt32LE(mpos) === word) {
        let mlen = 4;
        while (pos + mlen < src.length && src[pos + mlen] === src[mpos + mlen]) mlen++;
        let back = 0;
        while (pos - back > litStart && mpos - back > 0 && src[pos - back - 1] === src[mpos - back - 1]) back++;
        const mStart = pos - back;
        const tot = mlen + back;
        pushLmd(litStart, mStart - litStart, tot, dist);
        const nextPos = mStart + tot;
        const idxEnd = Math.min(nextPos, limit);
        for (let p = pos + 1; p < idxEnd; p++) {
          const w2 = src.readUInt32LE(p);
          htable[(Math.imul(w2, 2654435761) >>> 18) & 16383] = p + 1;
        }
        pos = nextPos;
        litStart = nextPos;
        continue;
      }
    }
    pos++;
  }
  if (litStart < src.length) pushLmd(litStart, src.length - litStart, 0, 1);
  if (lmds.length > 0 || blockRawStart < src.length) emitBlock(src.length);
  const eos = Buffer.alloc(4);
  eos.writeUInt32LE(MAGIC_EOS, 0);
  chunks.push(eos);
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Independent Apple LZFSE Decoder Oracle (strict spec check)
// ---------------------------------------------------------------------------

function buildVTable(weights, wBase, wCount, extra, base, nStates) {
  const nClz = Math.clz32(nStates);
  const tbl = new Array(nStates);
  let total = 0;
  for (let i = 0; i < wCount; i++) {
    const w = weights[wBase + i];
    if (!w) continue;
    const k = Math.clz32(w) - nClz;
    const x = ((nStates << 1) >>> k) - w;
    for (let j = 0; j < x; j++) {
      tbl[total + j] = { k, vBits: extra[i], delta: ((w + j) << k) - nStates, vBase: base[i] };
    }
    for (let j = x; j < w; j++) {
      tbl[total + j] = { k: k - 1, vBits: extra[i], delta: (j - x) << (k - 1), vBase: base[i] };
    }
    total += w;
  }
  for (let i = total; i < nStates; i++) tbl[i] = { k: 0, vBits: 0, delta: i, vBase: 0 };
  return tbl;
}

function buildUTable(weights) {
  const nStates = 1024;
  const nClz = Math.clz32(nStates);
  const tbl = new Array(nStates);
  let total = 0;
  for (let i = 0; i < 256; i++) {
    const w = weights[104 + i];
    if (!w) continue;
    const k = Math.clz32(w) - nClz;
    const x = ((nStates << 1) >>> k) - w;
    for (let j = 0; j < x; j++) tbl[total + j] = { k, sym: i, delta: ((w + j) << k) - nStates };
    for (let j = x; j < w; j++) tbl[total + j] = { k: k - 1, sym: i, delta: (j - x) << (k - 1) };
    total += w;
  }
  for (let i = total; i < nStates; i++) tbl[i] = { k: 0, sym: 0, delta: i };
  return tbl;
}

function makeRevReader(win, off) {
  let idx = win.length - 8;
  let accum = win.readBigUInt64LE(idx);
  let accumBits = 64 - off;
  if (off !== 0 && (accum >> BigInt(accumBits)) !== 0n) throw new Error("BadBitStream pad");
  return {
    pull(n) {
      accumBits -= n;
      if (n === 0) return 0;
      return Number((accum >> BigInt(accumBits & 63)) & ((1n << BigInt(n)) - 1n));
    },
    flush() {
      const nb = (64 - accumBits) >> 3;
      idx -= nb;
      accum = idx >= 0 ? win.readBigUInt64LE(idx) : 0n;
      accumBits += nb * 8;
    },
    finalize() {
      this.flush();
      if (accumBits + idx * 8 < 64) throw new Error("Underflow");
    },
  };
}

function decodeLzfseOracle(buf) {
  const out = [];
  let pos = 0;
  while (true) {
    const magic = buf.readUInt32LE(pos);
    if (magic === MAGIC_EOS) {
      pos += 4;
      if (pos !== buf.length) throw new Error("Trailing bytes");
      break;
    }
    if (magic === MAGIC_RAW) {
      const nRaw = buf.readUInt32LE(pos + 4);
      pos += 8;
      for (let i = 0; i < nRaw; i++) out.push(buf[pos + i]);
      pos += nRaw;
    } else if (magic === MAGIC_VXN) {
      const nRaw = buf.readUInt32LE(pos + 4);
      const nPay = buf.readUInt32LE(pos + 8);
      let p = pos + 12;
      const pend = p + nPay;
      const outStart = out.length;
      let prevD = 0;
      while (p < pend) {
        const b0 = buf[p], op = VN_OP[b0];
        if (op === 0) {
          const L = b0 >> 6, M = ((b0 >> 3) & 7) + 3, D = ((b0 & 7) << 8) | buf[p + 1];
          p += 2;
          for (let i = 0; i < L; i++) out.push(buf[p++]);
          prevD = D;
          for (let i = 0; i < M; i++) out.push(out[out.length - D]);
        } else if (op === 1) {
          const b1 = buf[p + 1], b2 = buf[p + 2];
          const L = (b0 >> 3) & 3, M = (((b0 & 7) << 2) | (b1 & 3)) + 3, D = (b1 >> 2) | (b2 << 6);
          p += 3;
          for (let i = 0; i < L; i++) out.push(buf[p++]);
          prevD = D;
          for (let i = 0; i < M; i++) out.push(out[out.length - D]);
        } else if (op === 2) {
          const L = b0 >> 6, M = ((b0 >> 3) & 7) + 3, D = buf[p + 1] | (buf[p + 2] << 8);
          p += 3;
          for (let i = 0; i < L; i++) out.push(buf[p++]);
          prevD = D;
          for (let i = 0; i < M; i++) out.push(out[out.length - D]);
        } else if (op === 3) {
          const L = b0 >> 6, M = ((b0 >> 3) & 7) + 3;
          p += 1;
          for (let i = 0; i < L; i++) out.push(buf[p++]);
          for (let i = 0; i < M; i++) out.push(out[out.length - prevD]);
        } else if (op === 4) {
          const L = b0 & 15; p += 1;
          for (let i = 0; i < L; i++) out.push(buf[p++]);
        } else if (op === 5) {
          const L = buf[p + 1] + 16; p += 2;
          for (let i = 0; i < L; i++) out.push(buf[p++]);
        } else if (op === 6) {
          const M = b0 & 15; p += 1;
          for (let i = 0; i < M; i++) out.push(out[out.length - prevD]);
        } else if (op === 7) {
          const M = buf[p + 1] + 16; p += 2;
          for (let i = 0; i < M; i++) out.push(out[out.length - prevD]);
        } else if (op === 8) { p += 1; }
        else if (op === 9) {
          if (buf.readBigUInt64LE(p) !== 6n) throw new Error("Bad VN EOS");
          p += 8;
          break;
        } else throw new Error("Udef VN op " + b0);
      }
      if (p !== pend || out.length - outStart !== nRaw) throw new Error("VN length mismatch");
      pos = pend;
    } else if (magic === MAGIC_VX1 || magic === MAGIC_VX2) {
      const isV2 = magic === MAGIC_VX2;
      let nRaw, nLit, nMatch, nLitPay, nLmdPay, litOff, lmdOff, ls, ms, ds, litSt, wStart, wLen;
      if (!isV2) {
        nRaw = buf.readUInt32LE(pos + 4);
        nLit = buf.readUInt32LE(pos + 12);
        nMatch = buf.readUInt32LE(pos + 16);
        nLitPay = buf.readUInt32LE(pos + 20);
        nLmdPay = buf.readUInt32LE(pos + 24);
        litOff = (0 - buf.readUInt32LE(pos + 28)) >>> 0;
        litSt = [buf.readUInt16LE(pos + 32), buf.readUInt16LE(pos + 34), buf.readUInt16LE(pos + 36), buf.readUInt16LE(pos + 38)];
        lmdOff = (0 - buf.readUInt32LE(pos + 40)) >>> 0;
        ls = buf.readUInt16LE(pos + 44); ms = buf.readUInt16LE(pos + 46); ds = buf.readUInt16LE(pos + 48);
        wStart = pos + 50; wLen = 722;
      } else {
        nRaw = buf.readUInt32LE(pos + 4);
        const p0 = buf.readBigUInt64LE(pos + 8);
        const p1 = buf.readBigUInt64LE(pos + 16);
        const p2 = buf.readBigUInt64LE(pos + 24);
        nLit = Number(p0 & 0xfffffn);
        nLitPay = Number((p0 >> 20n) & 0xfffffn);
        nMatch = Number((p0 >> 40n) & 0xfffffn);
        litOff = 7 - Number((p0 >> 60n) & 7n);
        litSt = [Number(p1 & 0x3ffn), Number((p1 >> 10n) & 0x3ffn), Number((p1 >> 20n) & 0x3ffn), Number((p1 >> 30n) & 0x3ffn)];
        nLmdPay = Number((p1 >> 40n) & 0xfffffn);
        lmdOff = 7 - Number((p1 >> 60n) & 7n);
        const hdrSz = Number(p2 & 0xffffffffn);
        ls = Number((p2 >> 32n) & 0x3ffn); ms = Number((p2 >> 42n) & 0x3ffn); ds = Number((p2 >> 52n) & 0x3ffn);
        wStart = pos + 32; wLen = hdrSz - 32;
      }
      const weights = new Uint16Array(360);
      if (!isV2) {
        for (let i = 0; i < 360; i++) weights[i] = buf.readUInt16LE(wStart + i * 2);
      } else {
        let accum = 0, abits = 0, i = 0;
        for (let wi = 0; wi < 360; wi++) {
          while (i < wLen && abits <= 24) { accum |= buf[wStart + i] << abits; abits += 8; i++; }
          const idx = accum & 31, nb = WEIGHTS_BITS[idx];
          weights[wi] = nb === 8 ? 8 + ((accum >>> 4) & 15) : nb === 14 ? 24 + ((accum >>> 4) & 1023) : WEIGHTS_VAL[idx];
          accum >>>= nb; abits -= nb;
        }
        if (abits < 0 || abits >= 8 || i !== wLen) throw new Error("Bad weights v2");
      }
      const vtL = buildVTable(weights, 0, 20, L_EXTRA, L_BASE, 64);
      const vtM = buildVTable(weights, 20, 20, M_EXTRA, M_BASE, 64);
      const vtD = buildVTable(weights, 40, 64, D_EXTRA, D_BASE, 256);
      const ut = buildUTable(weights);
      const litStart = wStart + wLen;
      const lmdStart = litStart + nLitPay;
      const blockEnd = lmdStart + nLmdPay;
      const litBuf = new Uint8Array(nLit);
      {
        const br = makeRevReader(buf.subarray(litStart - 8, lmdStart), litOff);
        let [s0, s1, s2, s3] = litSt;
        for (let i = 0; i < nLit; i += 4) {
          let e = ut[s0]; s0 = br.pull(e.k) + e.delta; litBuf[i] = e.sym;
          e = ut[s1]; s1 = br.pull(e.k) + e.delta; litBuf[i + 1] = e.sym;
          e = ut[s2]; s2 = br.pull(e.k) + e.delta; litBuf[i + 2] = e.sym;
          e = ut[s3]; s3 = br.pull(e.k) + e.delta; litBuf[i + 3] = e.sym;
          br.flush();
        }
        br.finalize();
        if (s0 || s1 || s2 || s3) throw new Error("Bad lit end state");
      }
      {
        const br = makeRevReader(buf.subarray(lmdStart, blockEnd), lmdOff);
        let li = 0, prevD = 0;
        const outStart = out.length;
        for (let m = 0; m < nMatch; m++) {
          let e = vtL[ls]; ls = br.pull(e.k) + e.delta; const L = e.vBase + br.pull(e.vBits);
          e = vtM[ms]; ms = br.pull(e.k) + e.delta; const M = e.vBase + br.pull(e.vBits);
          e = vtD[ds]; ds = br.pull(e.k) + e.delta; const D = e.vBase + br.pull(e.vBits);
          br.flush();
          if (D !== 0) prevD = D;
          for (let j = 0; j < L; j++) out.push(litBuf[li++]);
          for (let j = 0; j < M; j++) out.push(out[out.length - prevD]);
        }
        br.finalize();
        if (ls || ms || ds || out.length - outStart !== nRaw) throw new Error("Bad lmd end");
      }
      pos = blockEnd;
    } else throw new Error("Bad magic 0x" + magic.toString(16));
  }
  return Buffer.from(out);
}

// ---------------------------------------------------------------------------
// Deterministic Synthetic Realistic Payload Generators
// ---------------------------------------------------------------------------

function makePrng(seed) {
  let s = BigInt(seed) & 0xffffffffffffffffn;
  return () => {
    s = (s * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn;
    return Number((s >> 32n) & 0xffffffffn);
  };
}

function genJsonTelemetry(targetBytes) {
  const rng = makePrng(0x18400001);
  const services = ["edge-gateway", "auth-signer", "billing-worker", "media-ingest", "search-index", "cache-shard"];
  const regions = ["us-east-1", "eu-west-1", "sa-east-1", "ap-northeast-1"];
  const methods = ["GET", "POST", "PUT", "DELETE"];
  const routes = ["/v2/events/batch", "/v2/tokens/refresh", "/v1/assets/manifest", "/v2/search/query", "/v1/health/deep"];
  const chunks = [];
  let total = 0;
  let seq = 100000;
  while (total < targetBytes) {
    const svc = services[rng() % services.length];
    const reg = regions[rng() % regions.length];
    const meth = methods[rng() % methods.length];
    const rt = routes[rng() % routes.length];
    const lat = 120 + (rng() % 8900);
    const bytes = 256 + (rng() % 65000);
    const status = (rng() % 23 === 0) ? 503 : (rng() % 11 === 0 ? 304 : 200);
    const trace = ((rng() ^ (seq * 2654435761)) >>> 0).toString(16).padStart(8, "0");
    const span = ((rng() ^ (seq * 1597334677)) >>> 0).toString(16).padStart(8, "0");
    const tok = ((rng() >>> 0).toString(36) + (rng() >>> 0).toString(36)).slice(0, 12);
    const line = `{"seq":${seq++},"ts":1735629${String(seq % 1000).padStart(3, "0")},"svc":"${svc}","region":"${reg}","method":"${meth}","route":"${rt}","status":${status},"latency_us":${lat},"bytes":${bytes},"trace":"${trace}${span}","tok":"${tok}","ok":${status < 400}}\n`;
    chunks.push(line);
    total += line.length;
  }
  return Buffer.from(chunks.join(""), "utf8").subarray(0, targetBytes);
}

function genSourceCode(targetBytes) {
  const rng = makePrng(0x18400002);
  const ops = ["transform", "validate", "normalize", "reconcile", "dispatch", "encode", "decode", "compact"];
  const types = ["FrameHeader", "BlockCursor", "WeightTable", "SpanWindow", "TokenSlice", "PacketView"];
  const chunks = [];
  let total = 0;
  let id = 0;
  while (total < targetBytes) {
    const op = ops[rng() % ops.length];
    const ty = types[rng() % types.length];
    const k = 4 + (rng() % 251);
    const m = (rng() >>> 0).toString(16).padStart(8, "0");
    const h2 = (rng() >>> 0).toString(16).padStart(8, "0");
    const fn = `// Kernel #${id} seed=0x${m}_${h2}\nfn ${op}_${ty.toLowerCase()}_${id}(ctx: &mut ${ty}, input: &[u8], limit: usize) -> Result<usize, CodecErr> {\n    let mut acc: u64 = 0x${m}${h2};\n    let mut pos: usize = ${rng() % 37};\n    while pos + ${k} <= input.len() && pos < limit {\n        let tag = input[pos] ^ ((acc & 0xff) as u8);\n        acc = acc.wrapping_mul(0x0100000001b3) ^ (tag as u64);\n        pos += ${(id % 7) + 1};\n    }\n    ctx.checksum ^= acc ^ 0x${h2};\n    Ok(pos)\n}\n\n`;
    chunks.push(fn);
    total += fn.length;
    id++;
  }
  return Buffer.from(chunks.join(""), "utf8").subarray(0, targetBytes);
}

function genServerLogs(targetBytes) {
  const rng = makePrng(0x18400003);
  const levels = ["INFO ", "INFO ", "INFO ", "WARN ", "DEBUG", "ERROR"];
  const comps = ["lzfse.block", "http.ingress", "quic.stream", "wal.compact", "scheduler.tick"];
  const chunks = [];
  let total = 0;
  let n = 0;
  while (total < targetBytes) {
    const lv = levels[rng() % levels.length];
    const cp = comps[rng() % comps.length];
    const cid = 1000 + (rng() % 9000);
    const ms = (rng() % 999).toString().padStart(3, "0");
    const sz = 1024 + (rng() % 32768);
    const line = `2026-12-31T07:${String((n >> 6) % 60).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}.${ms}Z ${lv} [${cp}] conn=${cid} processed_bytes=${sz} ratio=0.${35 + (rng() % 55)} node=edge-${(rng() % 12) + 1}\n`;
    chunks.push(line);
    total += line.length;
    n++;
  }
  return Buffer.from(chunks.join(""), "utf8").subarray(0, targetBytes);
}

function genBinaryTelemetry(targetBytes) {
  const rng = makePrng(0x18400004);
  const buf = Buffer.alloc(targetBytes);
  let pos = 0;
  let seq = 0;
  while (pos + 32 <= targetBytes) {
    // 32-byte structured sensor/packet frame with repeating headers + delta counters + noisy payload
    buf.writeUInt32LE(0x46524d31, pos); // "FRM1"
    buf.writeUInt16LE(seq & 0xffff, pos + 4);
    buf.writeUInt16LE((rng() % 12) + 1, pos + 6); // channel
    buf.writeUInt32LE(1735629000 + (seq >> 2), pos + 8);
    buf.writeUInt32LE((rng() % 64) * 256 + (seq & 0xff), pos + 12);
    const flag = rng() % 5;
    for (let j = 16; j < 24; j++) buf[pos + j] = (flag * 17 + j) & 0xff;
    for (let j = 24; j < 32; j++) buf[pos + j] = rng() & 0xff;
    pos += 32;
    seq++;
  }
  while (pos < targetBytes) buf[pos++] = rng() & 0xff;
  return buf;
}

function genConfigManifest(targetBytes) {
  const rng = makePrng(0x18400005);
  const sections = ["storage", "network", "compression", "security", "telemetry", "worker"];
  const chunks = [];
  let total = 0;
  let idx = 0;
  while (total < targetBytes) {
    const sec = sections[idx % sections.length];
    const port = 8000 + (rng() % 2000);
    const threads = 1 << (1 + (rng() % 4));
    const entry = `[${sec}.profile_${idx}]\nenabled = true\nlisten = "10.0.${(idx >> 4) & 255}.${idx & 255}:${port}"\nworkers = ${threads}\nmax_block_bytes = 65536\nchecksum = "fnv1a64"\nretry_backoff_ms = ${50 + (rng() % 500)}\ntag = "rel-2026-12-${String((rng() % 30) + 1).padStart(2, "0")}"\n\n`;
    chunks.push(entry);
    total += entry.length;
    idx++;
  }
  return Buffer.from(chunks.join(""), "utf8").subarray(0, targetBytes);
}

function genLzvnRecords(targetBytes) {
  const rng = makePrng(0x18400006);
  const keys = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
  const chunks = [];
  let total = 0;
  let id = 0;
  while (total < targetBytes) {
    const k = keys[rng() % keys.length];
    const v = ((rng() % 100000) + 10000).toString(36);
    const s = `REC|${String(id++).padStart(5, "0")}|${k}|v=${v}|flags=${(rng() % 16).toString(16)}|payload=${k}_${k}_${rng() % 97}\n`;
    chunks.push(s);
    total += s.length;
  }
  return Buffer.from(chunks.join(""), "utf8").subarray(0, targetBytes);
}

function genLzvnRleMix(targetBytes) {
  const rng = makePrng(0x18400007);
  const buf = Buffer.alloc(targetBytes);
  let pos = 0;
  while (pos < targetBytes) {
    const mode = rng() % 5;
    const span = Math.min(targetBytes - pos, 24 + (rng() % 192));
    if (mode === 0) {
      // dist=1 RLE
      const b = 0x41 + (rng() % 26);
      buf.fill(b, pos, pos + span);
    } else if (mode === 1) {
      // dist=2 RLE
      const b0 = 0x30 + (rng() % 10), b1 = 0x61 + (rng() % 26);
      for (let i = 0; i < span; i++) buf[pos + i] = (i & 1) === 0 ? b0 : b1;
    } else if (mode === 2) {
      // dist=3 RLE
      const pat = [0x58, 0x59, 0x5a];
      for (let i = 0; i < span; i++) buf[pos + i] = pat[i % 3];
    } else if (mode === 3) {
      // dist=4 repeating 32-bit pattern
      const pat = [rng() & 0xff, rng() & 0xff, rng() & 0xff, rng() & 0xff];
      for (let i = 0; i < span; i++) buf[pos + i] = pat[i & 3];
    } else {
      // high-entropy literal burst
      for (let i = 0; i < span; i++) buf[pos + i] = rng() & 0xff;
    }
    pos += span;
  }
  return buf;
}

function genIncompressible(targetBytes) {
  const rng = makePrng(0x18400008);
  const buf = Buffer.alloc(targetBytes);
  for (let i = 0; i < targetBytes; i++) buf[i] = rng() & 0xff;
  return buf;
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Parity Checksum
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix64(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes64(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// ---------------------------------------------------------------------------
// Build, Independently Verify, and Emit `fixture.bin`
// ---------------------------------------------------------------------------

const specs = [
  { name: "0-json-telemetry", mode: "bvx2", raw: genJsonTelemetry(136 * 1024) },
  { name: "1-source-code",    mode: "bvx2", raw: genSourceCode(116 * 1024) },
  { name: "2-server-logs",    mode: "bvx2", raw: genServerLogs(112 * 1024) },
  { name: "3-binary-frames",  mode: "bvx1", raw: genBinaryTelemetry(72 * 1024) },
  { name: "4-config-manifest",mode: "bvx1", raw: genConfigManifest(56 * 1024) },
  { name: "5-lzvn-records",   mode: "bvxn", raw: genLzvnRecords(36 * 1024) },
  { name: "6-lzvn-rle-mix",   mode: "bvxn", raw: genLzvnRleMix(24 * 1024) },
  { name: "7-raw-entropy",    mode: "bvx-", raw: genIncompressible(44 * 1024) },
];

const encodedStreams = [];
let totalRaw = 0;
let totalComp = 0;
let h = FNV_OFFSET;

for (const s of specs) {
  let comp;
  if (s.mode === "bvx2") comp = encodeFseStream(s.raw, true);
  else if (s.mode === "bvx1") comp = encodeFseStream(s.raw, false);
  else if (s.mode === "bvxn") comp = encodeVnStream(s.raw);
  else comp = encodeRawStream(s.raw);

  // Independently decode & verify bit-exact round-trip
  const dec = decodeLzfseOracle(comp);
  if (!dec.equals(s.raw)) {
    throw new Error(`Oracle round-trip mismatch on ${s.name}`);
  }
  const magicStr = comp.subarray(0, 4).toString("ascii");
  if (magicStr !== s.mode) {
    throw new Error(`Unexpected magic ${magicStr} != ${s.mode} on ${s.name}`);
  }

  h = mix64(h, BigInt(dec.length));
  h = foldBytes64(h, dec);

  encodedStreams.push(comp);
  totalRaw += s.raw.length;
  totalComp += comp.length;
  console.log(
    `  ${s.name.padEnd(20)} magic=${magicStr} raw=${String(s.raw.length).padStart(7)}B comp=${String(comp.length).padStart(6)}B ratio=${((comp.length / s.raw.length) * 100).toFixed(1)}%`
  );
}

h = mix64(h, BigInt(encodedStreams.length));
if (h === REJECTED) h ^= 1n;

// Frame: count: u32_le + 8 * (clen: u32_le + bytes)
const parts = [];
const hdrCount = Buffer.alloc(4);
hdrCount.writeUInt32LE(encodedStreams.length, 0);
parts.push(hdrCount);
for (const c of encodedStreams) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(c.length, 0);
  parts.push(lenBuf, c);
}
const fixture = Buffer.concat(parts);
fs.writeFileSync(OUT_PATH, fixture);

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
console.log("");
console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB) compressed`);
console.log(`uncompressed: ${totalRaw} bytes (${(totalRaw / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256: ${sha256}`);
console.log(`FNV-1a 64-bit checksum (one_call): 0x${h.toString(16).padStart(16, "0")} (${h.toString(10)})`);
