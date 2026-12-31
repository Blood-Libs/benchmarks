#!/usr/bin/env node
// Deterministic fixture generator & independent OpenSSL+POLYVAL RFC 8452 oracle
// for `_bench/334-aes-gcm-siv` (zero Math.random, zero timestamps).
//
// Binary layout of `fixture.bin`:
//   Header (16 bytes):
//     0..4   ASCII magic "GS12" (0x47, 0x53, 0x31, 0x32)
//     4..8   u32 LE num_keys     (= 4)
//     8..12  u32 LE record_count (= 208)
//     12..16 u32 LE pool_len     (= 65536, 64 KiB)
//   Keys (num_keys * 32 bytes):
//     4 distinct 256-bit keys (Aes128GcmSiv uses bytes 0..16; Aes256GcmSiv uses 0..32)
//   Records (record_count * 28 bytes each):
//     0      u8 alg          (0 = Aes128GcmSiv, 1 = Aes256GcmSiv)
//     1      u8 key_idx      (0..num_keys - 1)
//     2      u8 tamper_kind  (0 = none, 1 = tag flip, 2 = aad flip, 3 = ct flip)
//     3      u8 aad_len      (0..=64)
//     4..8   u32 LE pt_len   (64, 256, 1400, 4096, or 16384)
//     8..12  u32 LE pt_off   (offset in pool)
//     12..16 u32 LE aad_off  (offset in pool)
//     16..28 [u8; 12] nonce  (96-bit RFC 8452 nonce)
//   Pool (pool_len bytes):
//     Deterministic SplitMix64 stream (seed 0x534e495045520334)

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

function buildFixture(schedule, poolLen, seed) {
  const numKeys = 4;
  const recordCount = schedule.length;
  const headerLen = 16;
  const keysLen = numKeys * 32;
  const recordsLen = recordCount * 28;
  const totalLen = headerLen + keysLen + recordsLen + poolLen;
  const buf = Buffer.alloc(totalLen);

  // Header
  buf.write("GS12", 0, "ascii");
  buf.writeUInt32LE(numKeys, 4);
  buf.writeUInt32LE(recordCount, 8);
  buf.writeUInt32LE(poolLen, 12);

  // Keys
  let st = fillSplitMix(buf.subarray(headerLen, headerLen + keysLen), seed);

  // Pool
  const poolStart = headerLen + keysLen + recordsLen;
  st = fillSplitMix(buf.subarray(poolStart, totalLen), st);

  // Records
  const aadLens = [0, 12, 13, 16, 28, 48];
  const recStart = headerLen + keysLen;
  for (let i = 0; i < recordCount; i++) {
    const rec = schedule[i];
    const off = recStart + i * 28;
    const alg = rec.alg;
    const keyIdx = i % numKeys;
    let aadLen = aadLens[(i * 5 + alg) % aadLens.length];
    let tamperKind = 0;
    if (i % 6 === 0) {
      tamperKind = ((i / 6) % 3) + 1; // 1 = tag, 2 = aad, 3 = ct
      if (tamperKind === 2 && aadLen === 0) aadLen = 13;
    }
    const maxPtOff = poolLen - rec.ptLen;
    const ptOff = maxPtOff > 0 ? ((i * 4099 + alg * 733) % maxPtOff) : 0;
    const maxAadOff = poolLen - aadLen;
    const aadOff = maxAadOff > 0 ? ((i * 997 + 17) % maxAadOff) : 0;

    buf[off + 0] = alg;
    buf[off + 1] = keyIdx;
    buf[off + 2] = tamperKind;
    buf[off + 3] = aadLen;
    buf.writeUInt32LE(rec.ptLen, off + 4);
    buf.writeUInt32LE(ptOff, off + 8);
    buf.writeUInt32LE(aadOff, off + 12);

    // Unique 12-byte nonce per record: record index LE + SplitMix64 stream
    const nonceSlice = buf.subarray(off + 16, off + 28);
    st = fillSplitMix(nonceSlice, st ^ BigInt(i + 1));
    nonceSlice.writeUInt32LE(i >>> 0, 0);
  }
  return buf;
}

// Independent RFC 8452 oracle using OpenSSL AES-ECB + pure JS POLYVAL
function bitrev64(x) {
  x = ((x & 0x5555555555555555n) << 1n) | ((x >> 1n) & 0x5555555555555555n);
  x = ((x & 0x3333333333333333n) << 2n) | ((x >> 2n) & 0x3333333333333333n);
  x = ((x & 0x0f0f0f0f0f0f0f0fn) << 4n) | ((x >> 4n) & 0x0f0f0f0f0f0f0f0fn);
  x = ((x & 0x00ff00ff00ff00ffn) << 8n) | ((x >> 8n) & 0x00ff00ff00ff00ffn);
  x = ((x & 0x0000ffff0000ffffn) << 16n) | ((x >> 16n) & 0x0000ffff0000ffffn);
  return ((x << 32n) | (x >> 32n)) & MASK64;
}

function bmul64Lo(x, y) {
  const m0 = 0x1111111111111111n;
  const m1 = 0x2222222222222222n;
  const m2 = 0x4444444444444444n;
  const m3 = 0x8888888888888888n;
  const x0 = x & m0, x1 = x & m1, x2 = x & m2, x3 = x & m3;
  const y0 = y & m0, y1 = y & m1, y2 = y & m2, y3 = y & m3;
  const z0 = (((x0 * y0) & MASK64) ^ ((x1 * y3) & MASK64) ^ ((x2 * y2) & MASK64) ^ ((x3 * y1) & MASK64)) & m0;
  const z1 = (((x0 * y1) & MASK64) ^ ((x1 * y0) & MASK64) ^ ((x2 * y3) & MASK64) ^ ((x3 * y2) & MASK64)) & m1;
  const z2 = (((x0 * y2) & MASK64) ^ ((x1 * y1) & MASK64) ^ ((x2 * y0) & MASK64) ^ ((x3 * y3) & MASK64)) & m2;
  const z3 = (((x0 * y3) & MASK64) ^ ((x1 * y2) & MASK64) ^ ((x2 * y1) & MASK64) ^ ((x3 * y0) & MASK64)) & m3;
  return z0 | z1 | z2 | z3;
}

function bmul64(x, y) {
  return [bmul64Lo(x, y), bitrev64(bmul64Lo(bitrev64(x), bitrev64(y))) >> 1n];
}

function polyvalDot(a0, a1, b0, b1) {
  const [l0, l1] = bmul64(a0, b0);
  const [h0, h1] = bmul64(a1, b1);
  const [m0, m1] = bmul64(a0 ^ a1, b0 ^ b1);
  const c0 = l0;
  const c1 = l1 ^ l0 ^ h0 ^ m0;
  const c2 = h0 ^ l1 ^ h1 ^ m1;
  const c3 = h1;
  const c1p = (c1 ^ ((c0 << 57n) & MASK64) ^ ((c0 << 62n) & MASK64) ^ ((c0 << 63n) & MASK64)) & MASK64;
  const c2p = (c2 ^ c0 ^ (c0 >> 1n) ^ (c0 >> 2n) ^ (c0 >> 7n)) & MASK64;
  const r0 = (c2p ^ ((c1p << 57n) & MASK64) ^ ((c1p << 62n) & MASK64) ^ ((c1p << 63n) & MASK64)) & MASK64;
  const r1 = (c3 ^ c1p ^ (c1p >> 1n) ^ (c1p >> 2n) ^ (c1p >> 7n)) & MASK64;
  return [r0, r1];
}

function aesEcbBlocks(key, input) {
  const alg = key.length === 16 ? "aes-128-ecb" : "aes-256-ecb";
  const c = crypto.createCipheriv(alg, key, null);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(input), c.final()]);
}

function deriveSubkeys(key, nonce) {
  const count = key.length === 16 ? 4 : 6;
  const blocks = Buffer.alloc(count * 16);
  for (let i = 0; i < count; i++) {
    blocks.writeUInt32LE(i, i * 16);
    nonce.copy(blocks, i * 16 + 4);
  }
  const enc = aesEcbBlocks(key, blocks);
  const out = Buffer.alloc(count * 8);
  for (let i = 0; i < count; i++) {
    enc.copy(out, i * 8, i * 16, i * 16 + 8);
  }
  return { authKey: out.subarray(0, 16), encKey: out.subarray(16) };
}

function computeTag(authKey, encKey, nonce, aad, pt) {
  const h0 = authKey.readBigUInt64LE(0);
  const h1 = authKey.readBigUInt64LE(8);
  let s0 = 0n, s1 = 0n;
  for (const buf of [aad, pt]) {
    for (let i = 0; i < buf.length; i += 16) {
      const blk = Buffer.alloc(16);
      buf.copy(blk, 0, i, Math.min(i + 16, buf.length));
      [s0, s1] = polyvalDot(s0 ^ blk.readBigUInt64LE(0), s1 ^ blk.readBigUInt64LE(8), h0, h1);
    }
  }
  [s0, s1] = polyvalDot(s0 ^ (BigInt(aad.length) * 8n), s1 ^ (BigInt(pt.length) * 8n), h0, h1);
  const siv = Buffer.alloc(16);
  siv.writeBigUInt64LE(s0, 0);
  siv.writeBigUInt64LE(s1, 8);
  for (let i = 0; i < 12; i++) siv[i] ^= nonce[i];
  siv[15] &= 0x7f;
  return aesEcbBlocks(encKey, siv);
}

function ctr32Xor(encKey, tag, input) {
  const n = input.length;
  if (n === 0) return Buffer.alloc(0);
  const blocks = Math.ceil(n / 16);
  const ctrBuf = Buffer.alloc(blocks * 16);
  let c32 = tag.readUInt32LE(0);
  const tail12 = Buffer.from(tag.subarray(4, 16));
  tail12[11] |= 0x80;
  for (let b = 0; b < blocks; b++) {
    ctrBuf.writeUInt32LE(c32 >>> 0, b * 16);
    tail12.copy(ctrBuf, b * 16 + 4);
    c32 = (c32 + 1) >>> 0;
  }
  const ks = aesEcbBlocks(encKey, ctrBuf);
  const out = Buffer.alloc(n);
  for (let i = 0; i < n; i++) out[i] = input[i] ^ ks[i];
  return out;
}

function aeadEncryptOracle(alg, key32, nonce, aad, pt) {
  const key = alg === 0 ? key32.subarray(0, 16) : key32;
  const { authKey, encKey } = deriveSubkeys(key, nonce);
  const tag = computeTag(authKey, encKey, nonce, aad, pt);
  const ct = ctr32Xor(encKey, tag, pt);
  return { ct, tag };
}

function aeadDecryptOracle(alg, key32, nonce, aad, ct, tag) {
  const key = alg === 0 ? key32.subarray(0, 16) : key32;
  const { authKey, encKey } = deriveSubkeys(key, nonce);
  const pt = ctr32Xor(encKey, tag, ct);
  const expected = computeTag(authKey, encKey, nonce, aad, pt);
  if (!expected.equals(tag)) return null;
  return pt;
}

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
  const numKeys = data.readUInt32LE(4);
  const recordCount = data.readUInt32LE(8);
  const poolLen = data.readUInt32LE(12);
  const keysStart = 16;
  const recStart = keysStart + numKeys * 32;
  const poolStart = recStart + recordCount * 28;
  const pool = data.subarray(poolStart, poolStart + poolLen);

  let h = FNV_OFFSET;
  for (let r = 0; r < recordCount; r++) {
    const off = recStart + r * 28;
    const alg = data[off + 0];
    const keyIdx = data[off + 1];
    const tamperKind = data[off + 2];
    const aadLen = data[off + 3];
    const ptLen = data.readUInt32LE(off + 4);
    const ptOff = data.readUInt32LE(off + 8);
    const aadOff = data.readUInt32LE(off + 12);
    const nonce = data.subarray(off + 16, off + 28);
    const key32 = data.subarray(keysStart + keyIdx * 32, keysStart + (keyIdx + 1) * 32);
    const pt = pool.subarray(ptOff, ptOff + ptLen);
    const aad = pool.subarray(aadOff, aadOff + aadLen);

    const { ct, tag } = aeadEncryptOracle(alg, key32, nonce, aad, pt);
    h = foldWords(h, ct);
    h = mix(h, tag.readBigUInt64LE(0));
    h = mix(h, tag.readBigUInt64LE(8));

    if (tamperKind === 1) {
      const badTag = Buffer.from(tag);
      badTag[r & 15] ^= 1;
      if (aeadDecryptOracle(alg, key32, nonce, aad, ct, badTag) !== null) return REJECTED;
      h = mix(h, 0x11n);
    } else if (tamperKind === 2) {
      const badAad = Buffer.from(aad);
      badAad[0] ^= 1;
      if (aeadDecryptOracle(alg, key32, nonce, badAad, ct, tag) !== null) return REJECTED;
      h = mix(h, 0x22n);
    } else if (tamperKind === 3) {
      const badCt = Buffer.from(ct);
      badCt[ptLen >> 1] ^= 1;
      if (aeadDecryptOracle(alg, key32, nonce, aad, badCt, tag) !== null) return REJECTED;
      h = mix(h, 0x33n);
    }

    const dec = aeadDecryptOracle(alg, key32, nonce, aad, ct, tag);
    if (dec === null || !dec.equals(pt)) return REJECTED;
    h = foldWords(h, dec);
    h = mix(h, BigInt((alg << 24) | (tamperKind << 16) | aadLen));
    h = mix(h, BigInt(ptLen));
  }
  h = mix(h, BigInt(recordCount));
  h = mix(h, BigInt(poolLen));
  return h === REJECTED ? (h ^ 1n) : h;
}

// Realistic AEAD packet schedule across 64 B, 256 B, 1400 B MTU, 4 KiB page,
// and 16 KiB TLS/storage record for BOTH Aes128GcmSiv (alg=0) & Aes256GcmSiv (alg=1):
// Total: 208 records, 596,672 B encrypted + 596,672 B decrypted (~1.14 MiB total).
const mainSchedule = [];
const buckets = [
  [64, 32],
  [256, 24],
  [1400, 20],
  [4096, 16],
  [16384, 12],
];
for (const [ptLen, count] of buckets) {
  for (let i = 0; i < count; i++) {
    mainSchedule.push({ alg: 0, ptLen });
    mainSchedule.push({ alg: 1, ptLen });
  }
}

const fixture = buildFixture(mainSchedule, 65536, 0x534e_4950_4552_0334n);
fs.writeFileSync(OUT_PATH, fixture);

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const mainCs = oracleOneCall(fixture);

// Compact 13-record smoke sample (64B, 256B, 1400B x both algos, hitting tamper kinds 1, 2, 3)
const smokeSchedule = [
  { alg: 0, ptLen: 64 },
  { alg: 1, ptLen: 64 },
  { alg: 0, ptLen: 256 },
  { alg: 1, ptLen: 256 },
  { alg: 0, ptLen: 1400 },
  { alg: 1, ptLen: 1400 },
  { alg: 0, ptLen: 64 },
  { alg: 1, ptLen: 64 },
  { alg: 0, ptLen: 256 },
  { alg: 1, ptLen: 256 },
  { alg: 0, ptLen: 64 },
  { alg: 1, ptLen: 64 },
  { alg: 1, ptLen: 256 },
];
const smokeFixture = buildFixture(smokeSchedule, 2048, 0x534e_4950_4552_0334n);
const smokeCs = oracleOneCall(smokeFixture);

console.log(`wrote ${OUT_PATH}`);
console.log(`bytes=${fixture.length} records=${mainSchedule.length} sha256=${sha256}`);
console.log(`oracle one_call(fixture.bin)  = ${mainCs.toString()} (0x${mainCs.toString(16).padStart(16, "0")})`);
console.log(`oracle one_call(smoke_13rec)  = ${smokeCs.toString()} (0x${smokeCs.toString(16).padStart(16, "0")})`);
