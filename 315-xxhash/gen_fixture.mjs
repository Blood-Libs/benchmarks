#!/usr/bin/env node
// Deterministic binary fixture generator for `_bench/315-xxhash`.
// Produces `fixture.bin`:
//   - 16-byte header: magic "XXH1", payload_len (u32 LE = 524288),
//     slice_count (u32 LE = 2000), secret_len (u32 LE = 192)
//   - 192-byte deterministic custom secret
//   - 524,288-byte (512 KiB) deterministic SplitMix64 binary payload
// Prints SHA-256 plus independent BigInt JS xxHash oracle checksums for both
// `fixture.bin` and the 2048B VM smoke fixture. Zero randomness, zero timestamps.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const HEADER_LEN = 16;
const SECRET_LEN = 192;
const PAYLOAD_LEN = 524288; // 512 KiB
const SLICE_COUNT = 2000;

const M32 = 0xffffffffn;
const M64 = 0xffffffffffffffffn;
const M128 = (1n << 128n) - 1n;

function buildFixture(payloadLen, sliceCount, seedInit) {
  const buf = Buffer.alloc(HEADER_LEN + SECRET_LEN + payloadLen);
  buf.write("XXH1", 0, 4, "ascii");
  buf.writeUInt32LE(payloadLen, 4);
  buf.writeUInt32LE(sliceCount, 8);
  buf.writeUInt32LE(SECRET_LEN, 12);

  let st = seedInit;
  function nextU64() {
    st = (st + 0x9e3779b97f4a7c15n) & M64;
    let z = st;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
    return (z ^ (z >> 31n)) & M64;
  }

  for (let off = 0; off < SECRET_LEN + payloadLen; off += 8) {
    buf.writeBigUInt64LE(nextU64(), HEADER_LEN + off);
  }
  return buf;
}

const fixtureBuf = buildFixture(PAYLOAD_LEN, SLICE_COUNT, 0x534e495045520315n);
fs.writeFileSync(OUT_PATH, fixtureBuf);
const sha256 = crypto.createHash("sha256").update(fixtureBuf).digest("hex");

// ---------------------------------------------------------------------------
// Independent BigInt JS xxHash Oracle (XXH32, XXH64, XXH3-64, XXH3-128)
// ---------------------------------------------------------------------------

const P32_1 = 0x9e3779b1n;
const P32_2 = 0x85ebca77n;
const P32_3 = 0xc2b2ae3dn;
const P32_4 = 0x27d4eb2fn;
const P32_5 = 0x165667b1n;

const P64_1 = 0x9e3779b185ebca87n;
const P64_2 = 0xc2b2ae3d27d4eb4fn;
const P64_3 = 0x165667b19e3779f9n;
const P64_4 = 0x85ebca77c2b2ae63n;
const P64_5 = 0x27d4eb2f165667c5n;

const PMX1 = 0x165667919e3779f9n;
const PMX2 = 0x9fb21c651e98df25n;

const DEFAULT_SECRET = Uint8Array.from([
  0xb8, 0xfe, 0x6c, 0x39, 0x23, 0xa4, 0x4b, 0xbe, 0x7c, 0x01, 0x81, 0x2c, 0xf7, 0x21, 0xad, 0x1c,
  0xde, 0xd4, 0x6d, 0xe9, 0x83, 0x90, 0x97, 0xdb, 0x72, 0x40, 0xa4, 0xa4, 0xb7, 0xb3, 0x67, 0x1f,
  0xcb, 0x79, 0xe6, 0x4e, 0xcc, 0xc0, 0xe5, 0x78, 0x82, 0x5a, 0xd0, 0x7d, 0xcc, 0xff, 0x72, 0x21,
  0xb8, 0x08, 0x46, 0x74, 0xf7, 0x43, 0x24, 0x8e, 0xe0, 0x35, 0x90, 0xe6, 0x81, 0x3a, 0x26, 0x4c,
  0x3c, 0x28, 0x52, 0xbb, 0x91, 0xc3, 0x00, 0xcb, 0x88, 0xd0, 0x65, 0x8b, 0x1b, 0x53, 0x2e, 0xa3,
  0x71, 0x64, 0x48, 0x97, 0xa2, 0x0d, 0xf9, 0x4e, 0x38, 0x19, 0xef, 0x46, 0xa9, 0xde, 0xac, 0xd8,
  0xa8, 0xfa, 0x76, 0x3f, 0xe3, 0x9c, 0x34, 0x3f, 0xf9, 0xdc, 0xbb, 0xc7, 0xc7, 0x0b, 0x4f, 0x1d,
  0x8a, 0x51, 0xe0, 0x4b, 0xcd, 0xb4, 0x59, 0x31, 0xc8, 0x9f, 0x7e, 0xc9, 0xd9, 0x78, 0x73, 0x64,
  0xea, 0xc5, 0xac, 0x83, 0x34, 0xd3, 0xeb, 0xc3, 0xc5, 0x81, 0xa0, 0xff, 0xfa, 0x13, 0x63, 0xeb,
  0x17, 0x0d, 0xdd, 0x51, 0xb7, 0xf0, 0xda, 0x49, 0xd3, 0x16, 0x55, 0x26, 0x29, 0xd4, 0x68, 0x9e,
  0x2b, 0x16, 0xbe, 0x58, 0x7d, 0x47, 0xa1, 0xfc, 0x8f, 0xf8, 0xb8, 0xd1, 0x7a, 0xd0, 0x31, 0xce,
  0x45, 0xcb, 0x3a, 0x8f, 0x95, 0x16, 0x04, 0x28, 0xaf, 0xd7, 0xfb, 0xca, 0xbb, 0x4b, 0x40, 0x7e,
]);

function rotl32(x, r) {
  x &= M32;
  return ((x << r) | (x >> (32n - r))) & M32;
}
function rotl64(x, r) {
  x &= M64;
  return ((x << r) | (x >> (64n - r))) & M64;
}
function bswap32(x) {
  x &= M32;
  return ((x & 0xffn) << 24n) | ((x & 0xff00n) << 8n) | ((x >> 8n) & 0xff00n) | ((x >> 24n) & 0xffn);
}
function bswap64(x) {
  x &= M64;
  return (bswap32(x) << 32n) | bswap32(x >> 32n);
}
function u32le(b, off) {
  return BigInt(b[off]) | (BigInt(b[off + 1]) << 8n) | (BigInt(b[off + 2]) << 16n) | (BigInt(b[off + 3]) << 24n);
}
function u64le(b, off) {
  return u32le(b, off) | (u32le(b, off + 4) << 32n);
}

function xxh32(seed, data) {
  seed &= M32;
  const n = data.length;
  let pos = 0;
  let acc;
  if (n >= 16) {
    let v1 = (seed + P32_1 + P32_2) & M32;
    let v2 = (seed + P32_2) & M32;
    let v3 = seed;
    let v4 = (seed - P32_1) & M32;
    while (pos + 16 <= n) {
      v1 = (rotl32((v1 + u32le(data, pos) * P32_2) & M32, 13n) * P32_1) & M32;
      v2 = (rotl32((v2 + u32le(data, pos + 4) * P32_2) & M32, 13n) * P32_1) & M32;
      v3 = (rotl32((v3 + u32le(data, pos + 8) * P32_2) & M32, 13n) * P32_1) & M32;
      v4 = (rotl32((v4 + u32le(data, pos + 12) * P32_2) & M32, 13n) * P32_1) & M32;
      pos += 16;
    }
    acc = (rotl32(v1, 1n) + rotl32(v2, 7n) + rotl32(v3, 12n) + rotl32(v4, 18n)) & M32;
  } else {
    acc = (seed + P32_5) & M32;
  }
  acc = (acc + BigInt(n)) & M32;
  while (pos + 4 <= n) {
    acc = (rotl32((acc + u32le(data, pos) * P32_3) & M32, 17n) * P32_4) & M32;
    pos += 4;
  }
  while (pos < n) {
    acc = (rotl32((acc + BigInt(data[pos]) * P32_5) & M32, 11n) * P32_1) & M32;
    pos += 1;
  }
  acc ^= acc >> 15n;
  acc = (acc * P32_2) & M32;
  acc ^= acc >> 13n;
  acc = (acc * P32_3) & M32;
  return acc ^ (acc >> 16n);
}

function xxh64Round(acc, lane) {
  return (rotl64((acc + lane * P64_2) & M64, 31n) * P64_1) & M64;
}
function xxh64Merge(acc, val) {
  return (((acc ^ xxh64Round(0n, val)) * P64_1) + P64_4) & M64;
}

function xxh64(seed, data) {
  seed &= M64;
  const n = data.length;
  let pos = 0;
  let acc;
  if (n >= 32) {
    let v1 = (seed + P64_1 + P64_2) & M64;
    let v2 = (seed + P64_2) & M64;
    let v3 = seed;
    let v4 = (seed - P64_1) & M64;
    while (pos + 32 <= n) {
      v1 = xxh64Round(v1, u64le(data, pos));
      v2 = xxh64Round(v2, u64le(data, pos + 8));
      v3 = xxh64Round(v3, u64le(data, pos + 16));
      v4 = xxh64Round(v4, u64le(data, pos + 24));
      pos += 32;
    }
    acc = (rotl64(v1, 1n) + rotl64(v2, 7n) + rotl64(v3, 12n) + rotl64(v4, 18n)) & M64;
    acc = xxh64Merge(acc, v1);
    acc = xxh64Merge(acc, v2);
    acc = xxh64Merge(acc, v3);
    acc = xxh64Merge(acc, v4);
  } else {
    acc = (seed + P64_5) & M64;
  }
  acc = (acc + BigInt(n)) & M64;
  while (pos + 8 <= n) {
    acc ^= xxh64Round(0n, u64le(data, pos));
    acc = (rotl64(acc, 27n) * P64_1 + P64_4) & M64;
    pos += 8;
  }
  while (pos + 4 <= n) {
    acc ^= (u32le(data, pos) * P64_1) & M64;
    acc = (rotl64(acc, 23n) * P64_2 + P64_3) & M64;
    pos += 4;
  }
  while (pos < n) {
    acc ^= (BigInt(data[pos]) * P64_5) & M64;
    acc = (rotl64(acc, 11n) * P64_1) & M64;
    pos += 1;
  }
  acc ^= acc >> 33n;
  acc = (acc * P64_2) & M64;
  acc ^= acc >> 29n;
  acc = (acc * P64_3) & M64;
  return acc ^ (acc >> 32n);
}

function avalancheXxh64(x) {
  x &= M64;
  x ^= x >> 33n;
  x = (x * P64_2) & M64;
  x ^= x >> 29n;
  x = (x * P64_3) & M64;
  return x ^ (x >> 32n);
}
function avalanche(x) {
  x &= M64;
  x ^= x >> 37n;
  x = (x * PMX1) & M64;
  return x ^ (x >> 32n);
}
function mul128Fold64(a, b) {
  const p = (a & M64) * (b & M64);
  return ((p & M64) ^ (p >> 64n)) & M64;
}
function deriveSecret(seed) {
  const out = new Uint8Array(192);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < 12; i++) {
    dv.setBigUint64(i * 16, (u64le(DEFAULT_SECRET, i * 16) + seed) & M64, true);
    dv.setBigUint64(i * 16 + 8, (u64le(DEFAULT_SECRET, i * 16 + 8) - seed) & M64, true);
  }
  return out;
}
function mix16(data, inOff, secret, secOff, seed) {
  const a = u64le(data, inOff) ^ ((u64le(secret, secOff) + seed) & M64);
  const b = u64le(data, inOff + 8) ^ ((u64le(secret, secOff + 8) - seed) & M64);
  return mul128Fold64(a, b);
}
function mix32(acc, data, off1, off2, secret, secOff, seed) {
  const a0 = u64le(data, off1), a1 = u64le(data, off1 + 8);
  const b0 = u64le(data, off2), b1 = u64le(data, off2 + 8);
  acc[0] = (acc[0] + mix16(data, off1, secret, secOff, seed)) & M64;
  acc[1] = (acc[1] + mix16(data, off2, secret, secOff + 16, seed)) & M64;
  acc[0] ^= (b0 + b1) & M64;
  acc[1] ^= (a0 + a1) & M64;
}
function accStripe(acc, data, inOff, secret, secOff) {
  for (let i = 0; i < 8; i++) {
    const dv = u64le(data, inOff + i * 8);
    const dk = dv ^ u64le(secret, secOff + i * 8);
    acc[i ^ 1] = (acc[i ^ 1] + dv) & M64;
    acc[i] = (acc[i] + (dk & M32) * (dk >> 32n)) & M64;
  }
}
function scrambleAcc(acc, secret) {
  const off = secret.length - 64;
  for (let i = 0; i < 8; i++) {
    acc[i] ^= acc[i] >> 47n;
    acc[i] ^= u64le(secret, off + i * 8);
    acc[i] = (acc[i] * P32_1) & M64;
  }
}
function hashLongAcc(data, secret) {
  const acc = [P32_3, P64_1, P64_2, P64_3, P64_4, P32_2, P64_5, P32_1];
  const nbStripesPerBlock = (secret.length - 64) >> 3;
  const blockLen = nbStripesPerBlock * 64;
  const nbBlocks = Math.floor((data.length - 1) / blockLen);
  for (let b = 0; b < nbBlocks; b++) {
    for (let s = 0; s < nbStripesPerBlock; s++) {
      accStripe(acc, data, b * blockLen + s * 64, secret, s * 8);
    }
    scrambleAcc(acc, secret);
  }
  const nbStripes = Math.floor((data.length - 1 - nbBlocks * blockLen) / 64);
  for (let s = 0; s < nbStripes; s++) {
    accStripe(acc, data, nbBlocks * blockLen + s * 64, secret, s * 8);
  }
  accStripe(acc, data, data.length - 64, secret, secret.length - 71);
  return acc;
}
function mergeAccs(acc, secret, secOff, init) {
  let res = init & M64;
  for (let i = 0; i < 4; i++) {
    const a = acc[i * 2] ^ u64le(secret, secOff + i * 16);
    const b = acc[i * 2 + 1] ^ u64le(secret, secOff + i * 16 + 8);
    res = (res + mul128Fold64(a, b)) & M64;
  }
  return avalanche(res);
}

function xxh3_64_core(data, seed, secret) {
  const n = data.length;
  const n64 = BigInt(n);
  if (n === 0) return avalancheXxh64(seed ^ u64le(secret, 56) ^ u64le(secret, 64));
  if (n <= 3) {
    const c = BigInt(data[n - 1]) | (n64 << 8n) | (BigInt(data[0]) << 16n) | (BigInt(data[n >> 1]) << 24n);
    return avalancheXxh64((((u32le(secret, 0) ^ u32le(secret, 4)) + seed) & M64) ^ c);
  }
  if (n <= 8) {
    const ms = seed ^ (bswap32(seed) << 32n);
    const c = u32le(data, n - 4) | (u32le(data, 0) << 32n);
    let v = (((u64le(secret, 8) ^ u64le(secret, 16)) - ms) & M64) ^ c;
    v ^= rotl64(v, 49n) ^ rotl64(v, 24n);
    v = (v * PMX2) & M64;
    v ^= ((v >> 35n) + n64) & M64;
    v = (v * PMX2) & M64;
    return v ^ (v >> 28n);
  }
  if (n <= 16) {
    const lo = (((u64le(secret, 24) ^ u64le(secret, 32)) + seed) & M64) ^ u64le(data, 0);
    const hi = (((u64le(secret, 40) ^ u64le(secret, 48)) - seed) & M64) ^ u64le(data, n - 8);
    return avalanche((n64 + bswap64(lo) + hi + mul128Fold64(lo, hi)) & M64);
  }
  if (n <= 128) {
    let acc = (n64 * P64_1) & M64;
    if (n > 32) {
      if (n > 64) {
        if (n > 96) {
          acc = (acc + mix16(data, 48, secret, 96, seed)) & M64;
          acc = (acc + mix16(data, n - 64, secret, 112, seed)) & M64;
        }
        acc = (acc + mix16(data, 32, secret, 64, seed)) & M64;
        acc = (acc + mix16(data, n - 48, secret, 80, seed)) & M64;
      }
      acc = (acc + mix16(data, 16, secret, 32, seed)) & M64;
      acc = (acc + mix16(data, n - 32, secret, 48, seed)) & M64;
    }
    acc = (acc + mix16(data, 0, secret, 0, seed)) & M64;
    acc = (acc + mix16(data, n - 16, secret, 16, seed)) & M64;
    return avalanche(acc);
  }
  if (n <= 240) {
    let acc = (n64 * P64_1) & M64;
    for (let i = 0; i < 8; i++) acc = (acc + mix16(data, i * 16, secret, i * 16, seed)) & M64;
    acc = avalanche(acc);
    for (let i = 8; i < (n >> 4); i++) acc = (acc + mix16(data, i * 16, secret, (i - 8) * 16 + 3, seed)) & M64;
    acc = (acc + mix16(data, n - 16, secret, 119, seed)) & M64;
    return avalanche(acc);
  }
  const acc = hashLongAcc(data, secret);
  return mergeAccs(acc, secret, 11, (n64 * P64_1) & M64);
}

function xxh3_128_core(data, seed, secret) {
  const n = data.length;
  const n64 = BigInt(n);
  if (n === 0) {
    const lo = avalancheXxh64(seed ^ u64le(secret, 64) ^ u64le(secret, 72));
    const hi = avalancheXxh64(seed ^ u64le(secret, 80) ^ u64le(secret, 88));
    return (hi << 64n) | lo;
  }
  if (n <= 3) {
    const c = BigInt(data[n - 1]) | (n64 << 8n) | (BigInt(data[0]) << 16n) | (BigInt(data[n >> 1]) << 24n);
    const lo = avalancheXxh64((((u32le(secret, 0) ^ u32le(secret, 4)) + seed) & M64) ^ c);
    const hi = avalancheXxh64((((u32le(secret, 8) ^ u32le(secret, 12)) - seed) & M64) ^ rotl32(bswap32(c), 13n));
    return (hi << 64n) | lo;
  }
  if (n <= 8) {
    const ms = seed ^ (bswap32(seed) << 32n);
    const c = u32le(data, 0) | (u32le(data, n - 4) << 32n);
    const lhs = (((u64le(secret, 16) ^ u64le(secret, 24)) + ms) & M64) ^ c;
    const rhs = (P64_1 + (n64 << 2n)) & M64;
    const p = lhs * rhs;
    let lo = p & M64, hi = (p >> 64n) & M64;
    hi = (hi + ((lo << 1n) & M64)) & M64;
    lo ^= hi >> 3n;
    lo ^= lo >> 35n;
    lo = (lo * PMX2) & M64;
    lo ^= lo >> 28n;
    return (avalanche(hi) << 64n) | lo;
  }
  if (n <= 16) {
    const in0 = u64le(data, 0), in1 = u64le(data, n - 8);
    const val1 = (((u64le(secret, 32) ^ u64le(secret, 40)) - seed) & M64) ^ in0 ^ in1;
    const val2 = (((u64le(secret, 48) ^ u64le(secret, 56)) + seed) & M64) ^ in1;
    const p = val1 * P64_1;
    let lo = ((p & M64) + (((n64 - 1n) << 54n) & M64)) & M64;
    let hi = ((p >> 64n) + ((val2 >> 32n) << 32n) + (val2 & M32) * P32_2) & M64;
    lo ^= bswap64(hi);
    const q = (((hi << 64n) | lo) * P64_2) & M128;
    return (avalanche(q >> 64n) << 64n) | avalanche(q & M64);
  }
  if (n <= 128) {
    const acc = [(n64 * P64_1) & M64, 0n];
    if (n > 32) {
      if (n > 64) {
        if (n > 96) mix32(acc, data, 48, n - 64, secret, 96, seed);
        mix32(acc, data, 32, n - 48, secret, 64, seed);
      }
      mix32(acc, data, 16, n - 32, secret, 32, seed);
    }
    mix32(acc, data, 0, n - 16, secret, 0, seed);
    const lo = avalanche((acc[0] + acc[1]) & M64);
    const hi = (0n - avalanche((acc[0] * P64_1 + acc[1] * P64_4 + ((n64 - seed) & M64) * P64_2) & M64)) & M64;
    return (hi << 64n) | lo;
  }
  if (n <= 240) {
    const acc = [(n64 * P64_1) & M64, 0n];
    for (let i = 0; i < 4; i++) mix32(acc, data, i * 32, i * 32 + 16, secret, i * 32, seed);
    acc[0] = avalanche(acc[0]);
    acc[1] = avalanche(acc[1]);
    for (let i = 4; i < (n >> 5); i++) mix32(acc, data, i * 32, i * 32 + 16, secret, (i - 4) * 32 + 3, seed);
    mix32(acc, data, n - 16, n - 32, secret, 103, (0n - seed) & M64);
    const lo = avalanche((acc[0] + acc[1]) & M64);
    const hi = (0n - avalanche((acc[0] * P64_1 + acc[1] * P64_4 + ((n64 - seed) & M64) * P64_2) & M64)) & M64;
    return (hi << 64n) | lo;
  }
  const acc = hashLongAcc(data, secret);
  const lo = mergeAccs(acc, secret, 11, (n64 * P64_1) & M64);
  const hi = mergeAccs(acc, secret, secret.length - 75, (~(n64 * P64_2)) & M64);
  return (hi << 64n) | lo;
}

const xxh3_64 = (d) => xxh3_64_core(d, 0n, DEFAULT_SECRET);
const xxh3_64_seed = (seed, d) => xxh3_64_core(d, seed & M64, (d.length <= 240 || seed === 0n) ? DEFAULT_SECRET : deriveSecret(seed));
const xxh3_64_secret = (sec, d) => xxh3_64_core(d, 0n, sec);
const xxh3_64_seed_secret = (seed, sec, d) => xxh3_64_core(d, seed & M64, d.length > 240 ? sec : DEFAULT_SECRET);

const xxh3_128 = (d) => xxh3_128_core(d, 0n, DEFAULT_SECRET);
const xxh3_128_seed = (seed, d) => xxh3_128_core(d, seed & M64, (d.length <= 240 || seed === 0n) ? DEFAULT_SECRET : deriveSecret(seed));
const xxh3_128_secret = (sec, d) => xxh3_128_core(d, 0n, sec);
const xxh3_128_seed_secret = (seed, sec, d) => xxh3_128_core(d, seed & M64, d.length > 240 ? sec : DEFAULT_SECRET);

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const SEED32 = 0x9e3779b1n;
const SEED64 = 0x9e3779b185ebca8dn;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & M64;
}
function mix128(h, v) {
  h = mix(h, v & M64);
  return mix(h, (v >> 64n) & M64);
}

function oracleOneCall(fullBuf) {
  const payloadLen = fullBuf.readUInt32LE(4);
  const sliceCount = fullBuf.readUInt32LE(8);
  const secretLen = fullBuf.readUInt32LE(12);
  const secret = fullBuf.subarray(HEADER_LEN, HEADER_LEN + secretLen);
  const payload = fullBuf.subarray(HEADER_LEN + secretLen, HEADER_LEN + secretLen + payloadLen);

  let h = FNV_OFFSET;

  // Pass A: Full payload (one-shot + chunked streaming; streaming == oneshot)
  const a32 = xxh32(SEED32, payload);
  h = mix(h, a32);
  h = mix(h, a32);

  const a64 = xxh64(SEED64, payload);
  h = mix(h, a64);
  h = mix(h, a64);

  const a3_64 = xxh3_64(payload);
  h = mix(h, a3_64);
  h = mix(h, a3_64);

  const a3_64_s = xxh3_64_seed(SEED64, payload);
  h = mix(h, a3_64_s);
  h = mix(h, a3_64_s);

  const a3_64_c = xxh3_64_seed_secret(SEED64, secret, payload);
  h = mix(h, a3_64_c);
  h = mix(h, a3_64_c);

  const a3_128 = xxh3_128(payload);
  h = mix128(h, a3_128);
  h = mix128(h, a3_128);

  const a3_128_s = xxh3_128_seed(SEED64, payload);
  h = mix128(h, a3_128_s);
  h = mix128(h, a3_128_s);

  const a3_128_c = xxh3_128_seed_secret(SEED64, secret, payload);
  h = mix128(h, a3_128_c);
  h = mix128(h, a3_128_c);

  // Pass B: `sliceCount` varied-length slices in 0..=512 bytes
  const span = payloadLen - 512;
  for (let k = 0; k < sliceCount; k++) {
    const slLen = (k * 37 + (k >> 3)) % 513;
    const off = (k * 251) % span;
    const sl = payload.subarray(off, off + slLen);
    const k64 = BigInt(k);
    const s32 = (SEED32 + k64) & M32;
    const s64 = (SEED64 + k64 * 0x9e3779b97f4a7c15n) & M64;

    h = mix(h, xxh32(s32, sl));
    h = mix(h, xxh64(s64, sl));
    h = mix(h, xxh3_64(sl));
    h = mix(h, xxh3_64_seed(s64, sl));
    h = mix(h, xxh3_64_secret(secret, sl));
    h = mix128(h, xxh3_128(sl));
    h = mix128(h, xxh3_128_seed(s64, sl));
    h = mix128(h, xxh3_128_secret(secret, sl));
  }

  h = mix(h, BigInt(payloadLen));
  h = mix(h, BigInt(sliceCount));
  return h === REJECTED ? (h ^ 1n) : h;
}

// Compute oracle checksum for full fixture.bin AND for the 2048B VM smoke fixture
const fullOracle = oracleOneCall(fixtureBuf);
const smokeBuf = buildFixture(2048, 32, 0x534e495045520315n);
const smokeOracle = oracleOneCall(smokeBuf);

console.log(`wrote ${OUT_PATH} (${fixtureBuf.length} bytes)`);
console.log(`sha256: ${sha256}`);
console.log(`js_oracle_fixture: ${fullOracle.toString()} (0x${fullOracle.toString(16).padStart(16, "0")})`);
console.log(`js_oracle_smoke_2048x32: ${smokeOracle.toString()} (0x${smokeOracle.toString(16).padStart(16, "0")})`);
