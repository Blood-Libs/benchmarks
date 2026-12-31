#!/usr/bin/env node
// Deterministic fixture generator & independent OpenSSL oracle for
// `_bench/325-chacha20poly1305` (zero Math.random, zero timestamps).
//
// Binary layout of `fixture.bin`:
//   Header (16 bytes):
//     0..4   ASCII magic "CP11" (0x43, 0x50, 0x31, 0x31)
//     4..8   u32 LE num_keys     (= 4)
//     8..12  u32 LE record_count (= 244)
//     12..16 u32 LE pool_len     (= 131072, 128 KiB)
//   Keys (num_keys * 32 bytes):
//     4 distinct 256-bit keys
//   Records (record_count * 40 bytes each):
//     0      u8 alg          (0 = ChaCha20Poly1305, 1 = XChaCha20Poly1305)
//     1      u8 key_idx      (0..num_keys - 1)
//     2      u8 tamper_kind  (0 = none, 1 = tag flip, 2 = aad flip, 3 = ct flip)
//     3      u8 aad_len      (0..=64)
//     4..8   u32 LE pt_len   (64, 256, 1400, 4096, 16384, or 65536)
//     8..12  u32 LE pt_off   (offset in pool)
//     12..16 u32 LE aad_off  (offset in pool)
//     16..40 [u8; 24] nonce  (first 12 bytes used by ChaCha20Poly1305, all 24 by XChaCha20Poly1305)
//   Pool (pool_len bytes):
//     Deterministic SplitMix64 stream (seed 0x534e495045520325)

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
  const recordsLen = recordCount * 40;
  const totalLen = headerLen + keysLen + recordsLen + poolLen;
  const buf = Buffer.alloc(totalLen);

  // Header
  buf.write("CP11", 0, "ascii");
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
    const off = recStart + i * 40;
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

    // Unique 24-byte nonce per record: record index LE + SplitMix64 stream
    const nonceSlice = buf.subarray(off + 16, off + 40);
    st = fillSplitMix(nonceSlice, st ^ BigInt(i + 1));
    nonceSlice.writeUInt32LE(i >>> 0, 0);
  }
  return buf;
}

// Pure JS HChaCha20 for XChaCha20-Poly1305 oracle verification against OpenSSL
function rotl32(v, n) {
  return ((v << n) | (v >>> (32 - n))) >>> 0;
}
function qr(s, a, b, c, d) {
  s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32(s[b] ^ s[c], 7);
}
function hchacha20(key, nonce16) {
  const s = new Uint32Array(16);
  s[0] = 0x61707865; s[1] = 0x3320646e; s[2] = 0x79622d32; s[3] = 0x6b206574;
  for (let i = 0; i < 8; i++) s[4 + i] = key.readUInt32LE(i * 4);
  for (let i = 0; i < 4; i++) s[12 + i] = nonce16.readUInt32LE(i * 4);
  for (let r = 0; r < 10; r++) {
    qr(s, 0, 4, 8, 12); qr(s, 1, 5, 9, 13); qr(s, 2, 6, 10, 14); qr(s, 3, 7, 11, 15);
    qr(s, 0, 5, 10, 15); qr(s, 1, 6, 11, 12); qr(s, 2, 7, 8, 13); qr(s, 3, 4, 9, 14);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeUInt32LE(s[i], i * 4);
  for (let i = 0; i < 4; i++) out.writeUInt32LE(s[12 + i], 16 + i * 4);
  return out;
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

function aeadEncryptOracle(alg, key, nonce24, aad, pt) {
  let k = key;
  let n = nonce24.subarray(0, 12);
  if (alg === 1) {
    k = hchacha20(key, nonce24.subarray(0, 16));
    n = Buffer.concat([Buffer.alloc(4), nonce24.subarray(16, 24)]);
  }
  const c = crypto.createCipheriv("chacha20-poly1305", k, n, { authTagLength: 16 });
  c.setAAD(aad);
  const ct = Buffer.concat([c.update(pt), c.final()]);
  const tag = c.getAuthTag();
  return { ct, tag };
}

function aeadDecryptOracle(alg, key, nonce24, aad, ct, tag) {
  let k = key;
  let n = nonce24.subarray(0, 12);
  if (alg === 1) {
    k = hchacha20(key, nonce24.subarray(0, 16));
    n = Buffer.concat([Buffer.alloc(4), nonce24.subarray(16, 24)]);
  }
  try {
    const d = crypto.createDecipheriv("chacha20-poly1305", k, n, { authTagLength: 16 });
    d.setAAD(aad);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]);
  } catch {
    return null;
  }
}

function oracleOneCall(data) {
  const numKeys = data.readUInt32LE(4);
  const recordCount = data.readUInt32LE(8);
  const poolLen = data.readUInt32LE(12);
  const keysStart = 16;
  const recStart = keysStart + numKeys * 32;
  const poolStart = recStart + recordCount * 40;
  const pool = data.subarray(poolStart, poolStart + poolLen);

  let h = FNV_OFFSET;
  for (let r = 0; r < recordCount; r++) {
    const off = recStart + r * 40;
    const alg = data[off + 0];
    const keyIdx = data[off + 1];
    const tamperKind = data[off + 2];
    const aadLen = data[off + 3];
    const ptLen = data.readUInt32LE(off + 4);
    const ptOff = data.readUInt32LE(off + 8);
    const aadOff = data.readUInt32LE(off + 12);
    const nonce24 = data.subarray(off + 16, off + 40);
    const key = data.subarray(keysStart + keyIdx * 32, keysStart + (keyIdx + 1) * 32);
    const pt = pool.subarray(ptOff, ptOff + ptLen);
    const aad = pool.subarray(aadOff, aadOff + aadLen);

    const { ct, tag } = aeadEncryptOracle(alg, key, nonce24, aad, pt);
    h = foldWords(h, ct);
    h = mix(h, tag.readBigUInt64LE(0));
    h = mix(h, tag.readBigUInt64LE(8));

    if (tamperKind === 1) {
      const badTag = Buffer.from(tag);
      badTag[r & 15] ^= 1;
      if (aeadDecryptOracle(alg, key, nonce24, aad, ct, badTag) !== null) return REJECTED;
      h = mix(h, 0x11n);
    } else if (tamperKind === 2) {
      const badAad = Buffer.from(aad);
      badAad[0] ^= 1;
      if (aeadDecryptOracle(alg, key, nonce24, badAad, ct, tag) !== null) return REJECTED;
      h = mix(h, 0x22n);
    } else if (tamperKind === 3) {
      const badCt = Buffer.from(ct);
      badCt[ptLen >> 1] ^= 1;
      if (aeadDecryptOracle(alg, key, nonce24, aad, badCt, tag) !== null) return REJECTED;
      h = mix(h, 0x33n);
    }

    const dec = aeadDecryptOracle(alg, key, nonce24, aad, ct, tag);
    if (dec === null || !dec.equals(pt)) return REJECTED;
    h = foldWords(h, dec);
    h = mix(h, BigInt((alg << 24) | (tamperKind << 16) | aadLen));
    h = mix(h, BigInt(ptLen));
  }
  h = mix(h, BigInt(recordCount));
  h = mix(h, BigInt(poolLen));
  return h === REJECTED ? (h ^ 1n) : h;
}

// Realistic packet schedule across TLS / WireGuard / storage sizes for BOTH
// ChaCha20Poly1305 (alg=0) and XChaCha20Poly1305 (alg=1):
//   64 B (x32 each), 256 B (x24 each), 1400 B MTU (x24 each),
//   4096 B page (x16 each), 16384 B TLS record (x16 each), 65536 B chunk (x10 each)
// Total: 244 records, ~2.00 MiB encrypted + ~2.00 MiB decrypted = ~4.00 MiB AEAD work.
const mainSchedule = [];
const buckets = [
  [64, 32],
  [256, 24],
  [1400, 24],
  [4096, 16],
  [16384, 16],
  [65536, 10],
];
for (const [ptLen, count] of buckets) {
  for (let i = 0; i < count; i++) {
    mainSchedule.push({ alg: 0, ptLen });
    mainSchedule.push({ alg: 1, ptLen });
  }
}

const fixture = buildFixture(mainSchedule, 131072, 0x534e_4950_4552_0325n);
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
const smokeFixture = buildFixture(smokeSchedule, 2048, 0x534e_4950_4552_0325n);
const smokeCs = oracleOneCall(smokeFixture);

console.log(`wrote ${OUT_PATH}`);
console.log(`bytes=${fixture.length} records=${mainSchedule.length} sha256=${sha256}`);
console.log(`oracle one_call(fixture.bin)  = ${mainCs.toString()} (0x${mainCs.toString(16).padStart(16, "0")})`);
console.log(`oracle one_call(smoke_13rec)  = ${smokeCs.toString()} (0x${smokeCs.toString(16).padStart(16, "0")})`);
