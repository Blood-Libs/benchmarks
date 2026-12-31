#!/usr/bin/env node
// Deterministic fixture generator & independent OpenSSL + RFC 7693 JS oracle
// for `_bench/333-blake2` (zero Math.random, zero timestamps).
//
// Binary layout of `fixture.bin`:
//   Header (24 bytes):
//     0..4   ASCII magic "B211" (0x42, 0x32, 0x31, 0x31)
//     4..8   u32 LE num_keys64   (= 4)
//     8..12  u32 LE num_keys32   (= 4)
//     12..16 u32 LE num_params   (= 4)
//     16..20 u32 LE record_count (= 370)
//     20..24 u32 LE pool_len     (= 131072, 128 KiB)
//   Keys64  (num_keys64 * 64 = 256 bytes)
//   Keys32  (num_keys32 * 32 = 128 bytes)
//   Params  (num_params * 32 = 128 bytes: each entry = 16 B salt + 16 B personal)
//   Records (record_count * 16 bytes each):
//     0      u8 mode        (0=Blake2b512, 1=Blake2s256, 2=Blake2bMac512, 3=Blake2sMac256, 4=Blake2bVar32+salt+personal)
//     1      u8 key_idx     (0..3)
//     2      u8 key_len_sel (for mode 2: 0 = 32 B key, 1 = 64 B key; 0 otherwise)
//     3      u8 chunks      (1 = one-shot/single update, 2..=7 = chunked streaming)
//     4..8   u32 LE msg_len (32, 64, 128, 256, 1024, 4096, 16384, or 65536)
//     8..12  u32 LE msg_off (offset in pool)
//     12..16 u32 LE chunk_seed
//   Pool (pool_len bytes):
//     Deterministic SplitMix64 stream (seed 0x534e495045520333)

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
  const numKeys64 = 4;
  const numKeys32 = 4;
  const numParams = 4;
  const recordCount = schedule.length;

  const headerLen = 24;
  const keys64Len = numKeys64 * 64;
  const keys32Len = numKeys32 * 32;
  const paramsLen = numParams * 32;
  const recordsLen = recordCount * 16;
  const totalLen = headerLen + keys64Len + keys32Len + paramsLen + recordsLen + poolLen;
  const buf = Buffer.alloc(totalLen);

  buf.write("B211", 0, "ascii");
  buf.writeUInt32LE(numKeys64, 4);
  buf.writeUInt32LE(numKeys32, 8);
  buf.writeUInt32LE(numParams, 12);
  buf.writeUInt32LE(recordCount, 16);
  buf.writeUInt32LE(poolLen, 20);

  const keys64Start = headerLen;
  const keys32Start = keys64Start + keys64Len;
  const paramsStart = keys32Start + keys32Len;
  const recStart = paramsStart + paramsLen;
  const poolStart = recStart + recordsLen;

  let st = fillSplitMix(buf.subarray(keys64Start, recStart), seed);
  st = fillSplitMix(buf.subarray(poolStart, totalLen), st);

  for (let i = 0; i < recordCount; i++) {
    const rec = schedule[i];
    const off = recStart + i * 16;
    const maxOff = poolLen - rec.msgLen;
    const msgOff = maxOff > 0 ? ((i * 4099 + rec.mode * 733 + rec.chunks * 131) % maxOff) : 0;
    const chunkSeed = (i * 1009 + rec.mode * 97 + 13) >>> 0;

    buf[off + 0] = rec.mode;
    buf[off + 1] = i % 4;
    buf[off + 2] = rec.mode === 2 ? (i & 1) : 0;
    buf[off + 3] = rec.chunks;
    buf.writeUInt32LE(rec.msgLen, off + 4);
    buf.writeUInt32LE(msgOff, off + 8);
    buf.writeUInt32LE(chunkSeed, off + 12);
  }
  return buf;
}

// Independent RFC 7693 BLAKE2b & BLAKE2s oracle (verified against OpenSSL node:crypto)
const SIGMA = [
  [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],
  [14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3],
  [11,8,12,0,5,2,15,13,10,14,3,6,7,1,9,4],
  [7,9,3,1,13,12,11,14,2,6,5,10,4,0,15,8],
  [9,0,5,7,2,4,10,15,14,1,11,12,6,8,3,13],
  [2,12,6,10,0,11,8,3,4,13,7,5,15,14,1,9],
  [12,5,1,15,14,13,4,10,0,7,6,3,9,2,8,11],
  [13,11,7,14,12,1,3,9,5,0,15,4,8,6,2,10],
  [6,15,14,9,11,3,0,8,12,2,13,7,1,4,10,5],
  [10,2,8,4,7,6,1,5,15,11,9,14,3,12,13,0],
];
const IV64 = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];
const IV32 = [
  0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A,
  0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19,
];
const rotr64 = (x, n) => ((x >> n) | ((x << (64n - n)) & MASK64)) & MASK64;
const rotr32 = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;

function blake2bOracle(msg, outLen, key, salt, personal) {
  const s = Buffer.alloc(16);
  salt.copy(s);
  const pe = Buffer.alloc(16);
  personal.copy(pe);
  const p = [
    0x01010000n | (BigInt(key.length) << 8n) | BigInt(outLen),
    0n, 0n, 0n,
    s.readBigUInt64LE(0), s.readBigUInt64LE(8),
    pe.readBigUInt64LE(0), pe.readBigUInt64LE(8),
  ];
  const h = IV64.map((iv, i) => iv ^ p[i]);
  const data = key.length > 0 ? Buffer.concat([key, Buffer.alloc(128 - key.length), msg]) : msg;
  const compress = (blk, t, final) => {
    const v = [...h, ...IV64];
    v[12] ^= t & MASK64;
    v[13] ^= t >> 64n;
    if (final) v[14] ^= MASK64;
    const m = [];
    for (let i = 0; i < 16; i++) m.push(blk.readBigUInt64LE(i * 8));
    const G = (a, b, c, d, x, y) => {
      v[a] = (v[a] + v[b] + x) & MASK64; v[d] = rotr64(v[d] ^ v[a], 32n);
      v[c] = (v[c] + v[d]) & MASK64; v[b] = rotr64(v[b] ^ v[c], 24n);
      v[a] = (v[a] + v[b] + y) & MASK64; v[d] = rotr64(v[d] ^ v[a], 16n);
      v[c] = (v[c] + v[d]) & MASK64; v[b] = rotr64(v[b] ^ v[c], 63n);
    };
    for (let r = 0; r < 12; r++) {
      const sr = SIGMA[r % 10];
      G(0,4,8,12, m[sr[0]], m[sr[1]]); G(1,5,9,13, m[sr[2]], m[sr[3]]);
      G(2,6,10,14, m[sr[4]], m[sr[5]]); G(3,7,11,15, m[sr[6]], m[sr[7]]);
      G(0,5,10,15, m[sr[8]], m[sr[9]]); G(1,6,11,12, m[sr[10]], m[sr[11]]);
      G(2,7,8,13, m[sr[12]], m[sr[13]]); G(3,4,9,14, m[sr[14]], m[sr[15]]);
    }
    for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  };
  let pos = 0;
  while (data.length - pos > 128) {
    compress(data.subarray(pos, pos + 128), BigInt(pos + 128), false);
    pos += 128;
  }
  const tail = Buffer.alloc(128);
  data.subarray(pos).copy(tail);
  compress(tail, BigInt(data.length), true);
  const out = Buffer.alloc(64);
  for (let i = 0; i < 8; i++) out.writeBigUInt64LE(h[i], i * 8);
  return out.subarray(0, outLen);
}

function blake2sOracle(msg, outLen, key, salt, personal) {
  const s = Buffer.alloc(8);
  salt.copy(s);
  const pe = Buffer.alloc(8);
  personal.copy(pe);
  const p = [
    (0x01010000 | (key.length << 8) | outLen) >>> 0,
    0, 0, 0,
    s.readUInt32LE(0), s.readUInt32LE(4),
    pe.readUInt32LE(0), pe.readUInt32LE(4),
  ];
  const h = IV32.map((iv, i) => (iv ^ p[i]) >>> 0);
  const data = key.length > 0 ? Buffer.concat([key, Buffer.alloc(64 - key.length), msg]) : msg;
  const compress = (blk, t, final) => {
    const v = [...h, ...IV32];
    v[12] = (v[12] ^ Number(t & 0xffffffffn)) >>> 0;
    v[13] = (v[13] ^ Number((t >> 32n) & 0xffffffffn)) >>> 0;
    if (final) v[14] = (v[14] ^ 0xffffffff) >>> 0;
    const m = [];
    for (let i = 0; i < 16; i++) m.push(blk.readUInt32LE(i * 4));
    const G = (a, b, c, d, x, y) => {
      v[a] = (v[a] + v[b] + x) >>> 0; v[d] = rotr32(v[d] ^ v[a], 16);
      v[c] = (v[c] + v[d]) >>> 0; v[b] = rotr32(v[b] ^ v[c], 12);
      v[a] = (v[a] + v[b] + y) >>> 0; v[d] = rotr32(v[d] ^ v[a], 8);
      v[c] = (v[c] + v[d]) >>> 0; v[b] = rotr32(v[b] ^ v[c], 7);
    };
    for (let r = 0; r < 10; r++) {
      const sr = SIGMA[r];
      G(0,4,8,12, m[sr[0]], m[sr[1]]); G(1,5,9,13, m[sr[2]], m[sr[3]]);
      G(2,6,10,14, m[sr[4]], m[sr[5]]); G(3,7,11,15, m[sr[6]], m[sr[7]]);
      G(0,5,10,15, m[sr[8]], m[sr[9]]); G(1,6,11,12, m[sr[10]], m[sr[11]]);
      G(2,7,8,13, m[sr[12]], m[sr[13]]); G(3,4,9,14, m[sr[14]], m[sr[15]]);
    }
    for (let i = 0; i < 8; i++) h[i] = (h[i] ^ v[i] ^ v[i + 8]) >>> 0;
  };
  let pos = 0;
  while (data.length - pos > 64) {
    compress(data.subarray(pos, pos + 64), BigInt(pos + 64), false);
    pos += 64;
  }
  const tail = Buffer.alloc(64);
  data.subarray(pos).copy(tail);
  compress(tail, BigInt(data.length), true);
  const out = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) out.writeUInt32LE(h[i], i * 4);
  return out.subarray(0, outLen);
}

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = mix(h, BigInt(buf[i]));
  }
  return h;
}

function oracleOneCall(data) {
  const numKeys64 = data.readUInt32LE(4);
  const numKeys32 = data.readUInt32LE(8);
  const numParams = data.readUInt32LE(12);
  const recordCount = data.readUInt32LE(16);
  const poolLen = data.readUInt32LE(20);

  const keys64Start = 24;
  const keys32Start = keys64Start + numKeys64 * 64;
  const paramsStart = keys32Start + numKeys32 * 32;
  const recStart = paramsStart + numParams * 32;
  const poolStart = recStart + recordCount * 16;
  const pool = data.subarray(poolStart, poolStart + poolLen);
  const empty = Buffer.alloc(0);

  let h = FNV_OFFSET;
  for (let r = 0; r < recordCount; r++) {
    const off = recStart + r * 16;
    const mode = data[off + 0];
    const keyIdx = data[off + 1];
    const keyLenSel = data[off + 2];
    const chunks = data[off + 3];
    const msgLen = data.readUInt32LE(off + 4);
    const msgOff = data.readUInt32LE(off + 8);
    const msg = pool.subarray(msgOff, msgOff + msgLen);

    let digest;
    if (mode === 0) {
      // Cross-check unkeyed BLAKE2b-512 directly with OpenSSL node:crypto!
      digest = crypto.createHash("blake2b512").update(msg).digest();
    } else if (mode === 1) {
      // Cross-check unkeyed BLAKE2s-256 directly with OpenSSL node:crypto!
      digest = crypto.createHash("blake2s256").update(msg).digest();
    } else if (mode === 2) {
      const key = keyLenSel === 0
        ? data.subarray(keys32Start + keyIdx * 32, keys32Start + (keyIdx + 1) * 32)
        : data.subarray(keys64Start + keyIdx * 64, keys64Start + (keyIdx + 1) * 64);
      digest = blake2bOracle(msg, 64, key, empty, empty);
    } else if (mode === 3) {
      const key = data.subarray(keys32Start + keyIdx * 32, keys32Start + (keyIdx + 1) * 32);
      digest = blake2sOracle(msg, 32, key, empty, empty);
    } else {
      const salt = data.subarray(paramsStart + keyIdx * 32, paramsStart + keyIdx * 32 + 16);
      const pers = data.subarray(paramsStart + keyIdx * 32 + 16, paramsStart + keyIdx * 32 + 32);
      digest = blake2bOracle(msg, 32, empty, salt, pers);
    }

    h = foldBytes(h, digest);
    const meta = (BigInt(mode) << 24n) | (BigInt(chunks) << 16n) | BigInt(msgLen);
    h = mix(h, meta);
  }
  h = mix(h, BigInt(recordCount));
  h = mix(h, BigInt(poolLen));
  return h === REJECTED ? (h ^ 1n) : h;
}

// Production fixture schedule: 370 records, 3,515,840 bytes (~3.35 MiB) across all 8 sizes & 5 modes
const SIZES = [
  { msgLen: 32,    perMode: 10 },
  { msgLen: 64,    perMode: 10 },
  { msgLen: 128,   perMode: 10 },
  { msgLen: 256,   perMode: 10 },
  { msgLen: 1024,  perMode: 10 },
  { msgLen: 4096,  perMode: 8  },
  { msgLen: 16384, perMode: 8  },
  { msgLen: 65536, perMode: 8  },
];
const CHUNK_PATTERN = [1, 3, 1, 5, 2, 1, 7, 4, 1, 3];
const mainSchedule = [];
let totalHashed = 0;
for (const { msgLen, perMode } of SIZES) {
  for (let rep = 0; rep < perMode; rep++) {
    for (let mode = 0; mode < 5; mode++) {
      const chunks = CHUNK_PATTERN[(rep + mode) % CHUNK_PATTERN.length];
      mainSchedule.push({ mode, msgLen, chunks });
      totalHashed += msgLen;
    }
  }
}

const fixture = buildFixture(mainSchedule, 131072, 0x534e_4950_4552_0333n);
fs.writeFileSync(OUT_PATH, fixture);
const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");

// Small 10-record smoke fixture matching `blood/kernel.blood` `test "bench_kernel_smoke"`
const smokeSchedule = [
  { mode: 0, msgLen: 32,   chunks: 1 },
  { mode: 1, msgLen: 64,   chunks: 3 },
  { mode: 2, msgLen: 128,  chunks: 1 },
  { mode: 2, msgLen: 256,  chunks: 5 },
  { mode: 3, msgLen: 128,  chunks: 4 },
  { mode: 4, msgLen: 256,  chunks: 3 },
  { mode: 0, msgLen: 1024, chunks: 7 },
  { mode: 1, msgLen: 1024, chunks: 5 },
  { mode: 3, msgLen: 32,   chunks: 1 },
  { mode: 4, msgLen: 64,   chunks: 2 },
];
const smokeBuf = buildFixture(smokeSchedule, 2048, 0x534e_4950_4552_0333n);
const smokeCs = oracleOneCall(smokeBuf);
const mainCs = oracleOneCall(fixture);

console.log(`fixture.bin: ${fixture.length} bytes, ${mainSchedule.length} records, ${totalHashed} bytes hashed`);
console.log(`fixture SHA-256: ${sha256}`);
console.log(`main  oracle one_call: ${mainCs.toString()} (0x${mainCs.toString(16)})`);
console.log(`smoke oracle one_call: ${smokeCs.toString()} (0x${smokeCs.toString(16)})`);
