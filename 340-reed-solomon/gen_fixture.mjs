#!/usr/bin/env node
// Deterministic fixture generator & independent GF(2^8) Reed-Solomon oracle
// for `_bench/340-reed-solomon` (zero Math.random, zero timestamps).
//
// Binary layout of `fixture.bin`:
//   Header (16 bytes):
//     0..4   ASCII magic "RS08" (0x52, 0x53, 0x30, 0x38)
//     4..8   u32 LE stripe_count (= 54)
//     8..12  u32 LE pool_len     (= 262144, 256 KiB)
//     12..16 u32 LE flags        (= 0)
//   Stripes (stripe_count * 20 bytes each):
//     0      u8 profile          (0 = RS(10,4), 1 = RS(16,4), 2 = RS(6,3))
//     1      u8 data_shards      (10, 16, or 6)
//     2      u8 parity_shards    (4, 4, or 3)
//     3      u8 erasure_count    (4, 4, or 3)
//     4..8   u32 LE shard_len    (4096, 16384, 8192, 1024, or 4096)
//     8..12  u32 LE pool_off     (offset into pool for data_shards * shard_len bytes)
//     12..16 [u8; 4] erase_idx   (distinct erased shard indices; first erasure_count active)
//     16..20 u32 LE corrupt_pos  (byte index in total stripe flipped during profile 1 verify test)
//   Pool (pool_len bytes):
//     Deterministic SplitMix64 stream (seed 0x534e495045520340)

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;

function splitmix64(state) {
  state = (state + 0x9e37_79b9_7f4a_7c15n) & MASK64;
  let z = state;
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & MASK64;
  return [state, (z ^ (z >> 31n)) & MASK64];
}

function fillSplitMix(buf, seed) {
  let st = seed & MASK64;
  let pos = 0;
  while (pos < buf.length) {
    let w;
    [st, w] = splitmix64(st);
    for (let b = 0; b < 8 && pos < buf.length; b++, pos++) {
      buf[pos] = Number((w >> BigInt(b * 8)) & 0xffn);
    }
  }
  return st;
}

// ---------------------------------------------------------------------------
// Independent Backblaze / reed-solomon-erasure GF(2^8) Oracle (poly 0x11D)
// ---------------------------------------------------------------------------
const LOG = new Uint8Array(256);
const EXP = new Uint8Array(510);
{
  let b = 1;
  for (let log = 0; log < 255; log++) {
    LOG[b] = log;
    b <<= 1;
    if (b >= 256) b = (b - 256) ^ 29;
  }
  for (let i = 1; i < 256; i++) {
    EXP[LOG[i]] = i;
    EXP[LOG[i] + 255] = i;
  }
}

function gfMul(a, b) {
  return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
}

function gfDiv(a, b) {
  if (a === 0) return 0;
  return EXP[LOG[a] + 255 - LOG[b]];
}

function gfExp(a, n) {
  if (n === 0) return 1;
  if (a === 0) return 0;
  return EXP[(LOG[a] * (n % 255)) % 255];
}

function invertMatrix(mat, k) {
  const cols = k * 2;
  const work = new Uint8Array(k * cols);
  for (let r = 0; r < k; r++) {
    for (let c = 0; c < k; c++) {
      work[r * cols + c] = mat[r * k + c];
      work[r * cols + k + c] = r === c ? 1 : 0;
    }
  }
  for (let r = 0; r < k; r++) {
    if (work[r * cols + r] === 0) {
      for (let rb = r + 1; rb < k; rb++) {
        if (work[rb * cols + r] !== 0) {
          for (let c = 0; c < cols; c++) {
            const t = work[r * cols + c];
            work[r * cols + c] = work[rb * cols + c];
            work[rb * cols + c] = t;
          }
          break;
        }
      }
    }
    const piv = work[r * cols + r];
    if (piv !== 1) {
      const sc = gfDiv(1, piv);
      for (let c = r; c < cols; c++) work[r * cols + c] = gfMul(sc, work[r * cols + c]);
    }
    for (let rb = r + 1; rb < k; rb++) {
      const sc = work[rb * cols + r];
      if (sc !== 0) {
        for (let c = r; c < cols; c++) {
          work[rb * cols + c] ^= gfMul(sc, work[r * cols + c]);
        }
      }
    }
  }
  for (let d = 0; d < k; d++) {
    for (let ra = 0; ra < d; ra++) {
      const sc = work[ra * cols + d];
      if (sc !== 0) {
        for (let c = d; c < cols; c++) {
          work[ra * cols + c] ^= gfMul(sc, work[d * cols + c]);
        }
      }
    }
  }
  const out = new Uint8Array(k * k);
  for (let r = 0; r < k; r++) {
    for (let c = 0; c < k; c++) out[r * k + c] = work[r * cols + k + c];
  }
  return out;
}

function makeEncodeMatrix(k, m) {
  const total = k + m;
  const vm = new Uint8Array(total * k);
  for (let r = 0; r < total; r++) {
    for (let c = 0; c < k; c++) vm[r * k + c] = gfExp(r, c);
  }
  const top = new Uint8Array(k * k);
  for (let r = 0; r < k; r++) {
    for (let c = 0; c < k; c++) top[r * k + c] = vm[r * k + c];
  }
  const topInv = invertMatrix(top, k);
  const enc = new Uint8Array(total * k);
  for (let r = 0; r < total; r++) {
    for (let c = 0; c < k; c++) {
      let acc = 0;
      for (let i = 0; i < k; i++) acc ^= gfMul(vm[r * k + i], topInv[i * k + c]);
      enc[r * k + c] = acc;
    }
  }
  return enc;
}

function encodeFlatOracle(enc, k, m, buf, slen) {
  for (let p = 0; p < m; p++) {
    const outOff = (k + p) * slen;
    for (let d = 0; d < k; d++) {
      const coeff = enc[(k + p) * k + d];
      const inOff = d * slen;
      if (d === 0) {
        for (let i = 0; i < slen; i++) buf[outOff + i] = gfMul(coeff, buf[inOff + i]);
      } else {
        for (let i = 0; i < slen; i++) buf[outOff + i] ^= gfMul(coeff, buf[inOff + i]);
      }
    }
  }
}

function verifyFlatOracle(enc, k, m, buf, slen) {
  const check = Buffer.alloc(m * slen);
  for (let p = 0; p < m; p++) {
    const outOff = p * slen;
    for (let d = 0; d < k; d++) {
      const coeff = enc[(k + p) * k + d];
      const inOff = d * slen;
      if (d === 0) {
        for (let i = 0; i < slen; i++) check[outOff + i] = gfMul(coeff, buf[inOff + i]);
      } else {
        for (let i = 0; i < slen; i++) check[outOff + i] ^= gfMul(coeff, buf[inOff + i]);
      }
    }
  }
  return check.equals(buf.subarray(k * slen, (k + m) * slen));
}

function reconstructFlatOracle(enc, k, m, buf, slen, present) {
  const total = k + m;
  const valid = [];
  const missData = [];
  const missParity = [];
  for (let i = 0; i < total; i++) {
    if (present[i]) {
      if (valid.length < k) valid.push(i);
    } else if (i < k) {
      missData.push(i);
    } else {
      missParity.push(i);
    }
  }
  if (missData.length > 0) {
    const sub = new Uint8Array(k * k);
    for (let r = 0; r < k; r++) {
      for (let c = 0; c < k; c++) sub[r * k + c] = enc[valid[r] * k + c];
    }
    const dec = invertMatrix(sub, k);
    for (const dm of missData) {
      const outOff = dm * slen;
      for (let j = 0; j < k; j++) {
        const coeff = dec[dm * k + j];
        const inOff = valid[j] * slen;
        if (j === 0) {
          for (let i = 0; i < slen; i++) buf[outOff + i] = gfMul(coeff, buf[inOff + i]);
        } else {
          for (let i = 0; i < slen; i++) buf[outOff + i] ^= gfMul(coeff, buf[inOff + i]);
        }
      }
    }
  }
  for (const pm of missParity) {
    const outOff = pm * slen;
    for (let d = 0; d < k; d++) {
      const coeff = enc[pm * k + d];
      const inOff = d * slen;
      if (d === 0) {
        for (let i = 0; i < slen; i++) buf[outOff + i] = gfMul(coeff, buf[inOff + i]);
      } else {
        for (let i = 0; i < slen; i++) buf[outOff + i] ^= gfMul(coeff, buf[inOff + i]);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// FNV-1a Fold & Oracle Execution
// ---------------------------------------------------------------------------
function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldWords(h, buf) {
  const n = buf.length;
  const full = n & ~7;
  for (let i = 0; i < full; i += 8) {
    h = mix(h, buf.readBigUInt64LE(i));
  }
  for (let i = full; i < n; i++) {
    h = mix(h, BigInt(buf[i]));
  }
  return h;
}

function oracleOneCall(data) {
  if (data.length < 16 || data.subarray(0, 4).toString("ascii") !== "RS08") return REJECTED;
  const stripeCount = data.readUInt32LE(4);
  const poolLen = data.readUInt32LE(8);
  const tableStart = 16;
  const poolStart = tableStart + stripeCount * 20;
  if (poolStart + poolLen !== data.length) return REJECTED;
  const pool = data.subarray(poolStart, poolStart + poolLen);

  const enc10_4 = makeEncodeMatrix(10, 4);
  const enc16_4 = makeEncodeMatrix(16, 4);
  const enc6_3 = makeEncodeMatrix(6, 3);

  let h = FNV_OFFSET;
  for (let s = 0; s < stripeCount; s++) {
    const off = tableStart + s * 20;
    const profile = data[off + 0];
    const k = data[off + 1];
    const m = data[off + 2];
    const ecount = data[off + 3];
    const slen = data.readUInt32LE(off + 4);
    const poolOff = data.readUInt32LE(off + 8);
    const eidx = [data[off + 12], data[off + 13], data[off + 14], data[off + 15]];
    const corruptPos = data.readUInt32LE(off + 16);
    const total = k + m;
    const enc = profile === 0 ? enc10_4 : profile === 1 ? enc16_4 : enc6_3;

    const stripe = Buffer.alloc(total * slen);
    pool.copy(stripe, 0, poolOff, poolOff + k * slen);
    encodeFlatOracle(enc, k, m, stripe, slen);
    const master = Buffer.from(stripe);

    // Fold every generated parity byte
    h = foldWords(h, stripe.subarray(k * slen, total * slen));

    if (profile === 0) {
      // RS(10,4): verify -> erase 4 shards (2 data + 2 parity) -> reconstruct -> verify
      if (!verifyFlatOracle(enc, k, m, stripe, slen)) return REJECTED;
      h = mix(h, 1n);
      const present = new Array(total).fill(true);
      for (let e = 0; e < ecount; e++) {
        const idx = eidx[e];
        present[idx] = false;
        stripe.fill(0xa5, idx * slen, (idx + 1) * slen);
      }
      reconstructFlatOracle(enc, k, m, stripe, slen, present);
      if (!verifyFlatOracle(enc, k, m, stripe, slen)) return REJECTED;
      if (!stripe.equals(master)) return REJECTED;
      for (let e = 0; e < ecount; e++) {
        const idx = eidx[e];
        h = foldWords(h, stripe.subarray(idx * slen, (idx + 1) * slen));
      }
    } else if (profile === 1) {
      // RS(16,4): corrupt 1 byte -> verify false -> restore -> erase 4 data -> reconstruct -> verify
      stripe[corruptPos] ^= 1;
      if (verifyFlatOracle(enc, k, m, stripe, slen)) return REJECTED;
      h = mix(h, 0xf0n);
      stripe[corruptPos] ^= 1;
      const present = new Array(total).fill(true);
      for (let e = 0; e < ecount; e++) {
        const idx = eidx[e];
        present[idx] = false;
        stripe.fill(0x5a, idx * slen, (idx + 1) * slen);
      }
      reconstructFlatOracle(enc, k, m, stripe, slen, present);
      if (!verifyFlatOracle(enc, k, m, stripe, slen)) return REJECTED;
      if (!stripe.equals(master)) return REJECTED;
      for (let e = 0; e < ecount; e++) {
        const idx = eidx[e];
        h = foldWords(h, stripe.subarray(idx * slen, (idx + 1) * slen));
      }
    } else if (profile === 2) {
      // RS(6,3): overwrite parity -> incremental encode_single -> verify -> erase 3 -> reconstruct
      stripe.fill(0xcc, k * slen, total * slen);
      encodeFlatOracle(enc, k, m, stripe, slen); // exact same math as encode_single 0..k
      if (!verifyFlatOracle(enc, k, m, stripe, slen)) return REJECTED;
      if (!stripe.equals(master)) return REJECTED;
      h = mix(h, 0x51n);
      const present = new Array(total).fill(true);
      for (let e = 0; e < ecount; e++) {
        const idx = eidx[e];
        present[idx] = false;
        stripe.fill(0x3c, idx * slen, (idx + 1) * slen);
      }
      reconstructFlatOracle(enc, k, m, stripe, slen, present);
      if (!verifyFlatOracle(enc, k, m, stripe, slen)) return REJECTED;
      if (!stripe.equals(master)) return REJECTED;
      for (let e = 0; e < ecount; e++) {
        const idx = eidx[e];
        h = foldWords(h, stripe.subarray(idx * slen, (idx + 1) * slen));
      }
    } else {
      return REJECTED;
    }

    h = mix(h, BigInt((profile << 24) | (k << 16) | (m << 8) | ecount));
    h = mix(h, BigInt(slen));
  }
  h = mix(h, BigInt(stripeCount));
  h = mix(h, BigInt(poolLen));
  return h === REJECTED ? (h ^ 1n) : h;
}

// ---------------------------------------------------------------------------
// Build Fixture
// ---------------------------------------------------------------------------
function buildFixture(schedule, poolLen, seed) {
  const stripeCount = schedule.length;
  const headerLen = 16;
  const tableLen = stripeCount * 20;
  const totalLen = headerLen + tableLen + poolLen;
  const buf = Buffer.alloc(totalLen);

  buf.write("RS08", 0, "ascii");
  buf.writeUInt32LE(stripeCount, 4);
  buf.writeUInt32LE(poolLen, 8);
  buf.writeUInt32LE(0, 12);

  fillSplitMix(buf.subarray(headerLen + tableLen, totalLen), seed);

  for (let i = 0; i < stripeCount; i++) {
    const sc = schedule[i];
    const off = headerLen + i * 20;
    const dataBytes = sc.k * sc.slen;
    const maxPoolOff = poolLen - dataBytes;
    const poolOff = maxPoolOff > 0 ? ((i * 7919 + sc.profile * 1031) % maxPoolOff) : 0;
    const corruptPos = ((i * 4099 + 137) % ((sc.k + sc.m) * sc.slen));

    buf[off + 0] = sc.profile;
    buf[off + 1] = sc.k;
    buf[off + 2] = sc.m;
    buf[off + 3] = sc.eidx.length;
    buf.writeUInt32LE(sc.slen, off + 4);
    buf.writeUInt32LE(poolOff, off + 8);
    for (let e = 0; e < 4; e++) {
      buf[off + 12 + e] = e < sc.eidx.length ? sc.eidx[e] : 0;
    }
    buf.writeUInt32LE(corruptPos, off + 16);
  }
  return buf;
}

const mainSchedule = [];

// Profile 0: RS(10, 4) @ 4 KiB (16 stripes) & 16 KiB (6 stripes) — erase 2 data + 2 parity
const rs10_4_patterns = [
  [0, 3, 10, 13],
  [1, 7, 11, 12],
  [2, 9, 10, 12],
  [4, 8, 11, 13],
];
for (let i = 0; i < 16; i++) {
  mainSchedule.push({ profile: 0, k: 10, m: 4, slen: 4096, eidx: rs10_4_patterns[i % 4] });
}
for (let i = 0; i < 6; i++) {
  mainSchedule.push({ profile: 0, k: 10, m: 4, slen: 16384, eidx: rs10_4_patterns[i % 4] });
}

// Profile 1: RS(16, 4) @ 8 KiB (8 stripes) — corrupt 1B + verify false + erase 4 data shards
const rs16_4_patterns = [
  [0, 5, 10, 15],
  [1, 4, 9, 14],
  [2, 7, 11, 13],
  [3, 6, 8, 12],
];
for (let i = 0; i < 8; i++) {
  mainSchedule.push({ profile: 1, k: 16, m: 4, slen: 8192, eidx: rs16_4_patterns[i % 4] });
}

// Profile 2: RS(6, 3) @ 1 KiB (16 stripes) & 4 KiB (8 stripes) — encode_single + erase 3 shards
const rs6_3_patterns = [
  [0, 3, 8],
  [1, 4, 7],
  [2, 5, 6],
  [0, 2, 4],
];
for (let i = 0; i < 16; i++) {
  mainSchedule.push({ profile: 2, k: 6, m: 3, slen: 1024, eidx: rs6_3_patterns[i % 4] });
}
for (let i = 0; i < 8; i++) {
  mainSchedule.push({ profile: 2, k: 6, m: 3, slen: 4096, eidx: rs6_3_patterns[i % 4] });
}

const fixture = buildFixture(mainSchedule, 262144, 0x534e_4950_4552_0340n);
fs.writeFileSync(OUT_PATH, fixture);

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const mainCs = oracleOneCall(fixture);

// Compact 3-stripe smoke fixture (hits all 3 profiles, small shards for fast VM test)
const smokeSchedule = [
  { profile: 0, k: 10, m: 4, slen: 64, eidx: [0, 3, 10, 13] },
  { profile: 1, k: 16, m: 4, slen: 48, eidx: [0, 5, 10, 15] },
  { profile: 2, k: 6, m: 3, slen: 64, eidx: [0, 3, 8] },
];
const smokeFixture = buildFixture(smokeSchedule, 1024, 0x534e_4950_4552_0340n);
const smokeCs = oracleOneCall(smokeFixture);

console.log(`wrote ${OUT_PATH}`);
console.log(`bytes=${fixture.length} stripes=${mainSchedule.length} sha256=${sha256}`);
console.log(`oracle one_call(fixture.bin)  = ${mainCs.toString()} (0x${mainCs.toString(16).padStart(16, "0")})`);
console.log(`oracle one_call(smoke_3str)   = ${smokeCs.toString()} (0x${smokeCs.toString(16).padStart(16, "0")})`);
