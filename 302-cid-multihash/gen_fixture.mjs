#!/usr/bin/env node
// Deterministic fixture generator + independent JS BigInt FNV-1a oracle for
// 302-cid-multihash (1,200 CID records: 400 CIDv0, 400 CIDv1 Base32Lower,
// 200 CIDv1 multi-base, 100 binary wire CIDs, 100 malformed CIDs).
//
// Zero Math.random(), zero wall-clock timestamps — 100% bit-identical across runs.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x302c1d55);

function randBytes(len) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = rng() & 0xff;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Independent Varint, Multibase & CID reference implementations (BigInt)
// ---------------------------------------------------------------------------

function encodeVarint(val) {
  let v = BigInt(val);
  const out = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Uint8Array.from(out);
}

const ALPHA_B58_BTC = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ALPHA_B58_FLICKR = "123456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
const ALPHA_B32_LOWER = "abcdefghijklmnopqrstuvwxyz234567";
const ALPHA_B32_UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const ALPHA_B32_HEX_LOWER = "0123456789abcdefghijklmnopqrstuv";
const ALPHA_B64_STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const ALPHA_B64_URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function encodeBase58(bytes, alpha) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let n = 0n;
  for (let i = zeros; i < bytes.length; i++) {
    n = (n << 8n) | BigInt(bytes[i]);
  }
  let s = "";
  while (n > 0n) {
    const r = Number(n % 58n);
    n /= 58n;
    s = alpha[r] + s;
  }
  return "1".repeat(zeros) + s;
}

function encodeBase16(bytes, upper) {
  const hex = Buffer.from(bytes).toString("hex");
  return upper ? hex.toUpperCase() : hex;
}

function encodeBase32(bytes, alpha, padded) {
  let out = "";
  let i = 0;
  while (i + 5 <= bytes.length) {
    const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2], b3 = bytes[i + 3], b4 = bytes[i + 4];
    out +=
      alpha[b0 >> 3] +
      alpha[((b0 & 7) << 2) | (b1 >> 6)] +
      alpha[(b1 >> 1) & 31] +
      alpha[((b1 & 1) << 4) | (b2 >> 4)] +
      alpha[((b2 & 15) << 1) | (b3 >> 7)] +
      alpha[(b3 >> 2) & 31] +
      alpha[((b3 & 3) << 3) | (b4 >> 5)] +
      alpha[b4 & 31];
    i += 5;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const b0 = bytes[i];
    out += alpha[b0 >> 3] + alpha[(b0 & 7) << 2] + (padded ? "======" : "");
  } else if (rem === 2) {
    const b0 = bytes[i], b1 = bytes[i + 1];
    out +=
      alpha[b0 >> 3] +
      alpha[((b0 & 7) << 2) | (b1 >> 6)] +
      alpha[(b1 >> 1) & 31] +
      alpha[(b1 & 1) << 4] +
      (padded ? "====" : "");
  } else if (rem === 3) {
    const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2];
    out +=
      alpha[b0 >> 3] +
      alpha[((b0 & 7) << 2) | (b1 >> 6)] +
      alpha[(b1 >> 1) & 31] +
      alpha[((b1 & 1) << 4) | (b2 >> 4)] +
      alpha[(b2 & 15) << 1] +
      (padded ? "===" : "");
  } else if (rem === 4) {
    const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2], b3 = bytes[i + 3];
    out +=
      alpha[b0 >> 3] +
      alpha[((b0 & 7) << 2) | (b1 >> 6)] +
      alpha[(b1 >> 1) & 31] +
      alpha[((b1 & 1) << 4) | (b2 >> 4)] +
      alpha[((b2 & 15) << 1) | (b3 >> 7)] +
      alpha[(b3 >> 2) & 31] +
      alpha[(b3 & 3) << 3] +
      (padded ? "=" : "");
  }
  return out;
}

function encodeBase64(bytes, alpha, padded) {
  let out = "";
  let i = 0;
  while (i + 3 <= bytes.length) {
    const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2];
    out +=
      alpha[b0 >> 2] +
      alpha[((b0 & 3) << 4) | (b1 >> 4)] +
      alpha[((b1 & 15) << 2) | (b2 >> 6)] +
      alpha[b2 & 63];
    i += 3;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const b0 = bytes[i];
    out += alpha[b0 >> 2] + alpha[(b0 & 3) << 4] + (padded ? "==" : "");
  } else if (rem === 2) {
    const b0 = bytes[i], b1 = bytes[i + 1];
    out += alpha[b0 >> 2] + alpha[((b0 & 3) << 4) | (b1 >> 4)] + alpha[(b1 & 15) << 2] + (padded ? "=" : "");
  }
  return out;
}

function multibaseEncode(baseName, bytes) {
  switch (baseName) {
    case "Base32Lower": return "b" + encodeBase32(bytes, ALPHA_B32_LOWER, false);
    case "Base32Upper": return "B" + encodeBase32(bytes, ALPHA_B32_UPPER, false);
    case "Base32PadLower": return "c" + encodeBase32(bytes, ALPHA_B32_LOWER, true);
    case "Base32HexLower": return "v" + encodeBase32(bytes, ALPHA_B32_HEX_LOWER, false);
    case "Base16Lower": return "f" + encodeBase16(bytes, false);
    case "Base16Upper": return "F" + encodeBase16(bytes, true);
    case "Base58Btc": return "z" + encodeBase58(bytes, ALPHA_B58_BTC);
    case "Base58Flickr": return "Z" + encodeBase58(bytes, ALPHA_B58_FLICKR);
    case "Base64": return "m" + encodeBase64(bytes, ALPHA_B64_STD, false);
    case "Base64Pad": return "M" + encodeBase64(bytes, ALPHA_B64_STD, true);
    case "Base64Url": return "u" + encodeBase64(bytes, ALPHA_B64_URL, false);
    case "Base64UrlPad": return "U" + encodeBase64(bytes, ALPHA_B64_URL, true);
    default: throw new Error("unknown base " + baseName);
  }
}

function concatBytes(...parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function makeCidV0(digest32) {
  const wire = concatBytes(Uint8Array.from([0x12, 0x20]), digest32);
  const str = encodeBase58(wire, ALPHA_B58_BTC);
  if (str.length !== 46 || !str.startsWith("Qm")) {
    throw new Error(`unexpected CIDv0 string: ${str}`);
  }
  return { version: 0, codec: 0x70n, mhCode: 0x12n, digest: digest32, wire, str };
}

function makeCidV1(codec, mhCode, digest) {
  const wire = concatBytes(
    Uint8Array.from([0x01]),
    encodeVarint(codec),
    encodeVarint(mhCode),
    encodeVarint(digest.length),
    digest
  );
  return { version: 1, codec: BigInt(codec), mhCode: BigInt(mhCode), digest, wire };
}

// ---------------------------------------------------------------------------
// Generate 1,200 Deterministic Records
// ---------------------------------------------------------------------------

const CODECS = [0x55n, 0x70n, 0x71n, 0x72n, 0x78n, 0x90n, 0x0129n, 0x0200n];
const MH_PROFILES = [
  { code: 0x12n, size: 32 },   // SHA2-256
  { code: 0x12n, size: 32 },   // SHA2-256 (higher weight)
  { code: 0x13n, size: 64 },   // SHA2-512
  { code: 0x1en, size: 32 },   // BLAKE3
  { code: 0x16n, size: 32 },   // SHA3-256
  { code: 0x00n, size: 16 },   // Identity 16B
  { code: 0xb220n, size: 32 }, // BLAKE2b-256
  { code: 0x11n, size: 20 },   // SHA-1
];
const MULTI_BASES = [
  "Base58Btc",
  "Base58Flickr",
  "Base16Lower",
  "Base16Upper",
  "Base64",
  "Base64Pad",
  "Base64Url",
  "Base64UrlPad",
  "Base32Upper",
  "Base32PadLower",
  "Base32HexLower",
];

// Each entry: { kind, payload: Uint8Array, meta (for valid records) }
const records = [];

// 1. 400 CIDv0 strings (kind = 0)
for (let i = 0; i < 400; i++) {
  const dig = randBytes(32);
  const c0 = makeCidV0(dig);
  let text = c0.str;
  if (i % 20 === 0) text = "/ipfs/" + c0.str;
  else if (i % 20 === 10) text = "https://ipfs.io/ipfs/" + c0.str;
  records.push({
    kind: 0,
    payload: Buffer.from(text, "utf8"),
    meta: c0,
  });
}

// 2. 400 CIDv1 Base32Lower strings (kind = 1)
for (let i = 0; i < 400; i++) {
  const codec = CODECS[i % CODECS.length];
  const prof = MH_PROFILES[i % MH_PROFILES.length];
  const dig = randBytes(prof.size);
  const c1 = makeCidV1(codec, prof.code, dig);
  const text = multibaseEncode("Base32Lower", c1.wire);
  records.push({
    kind: 1,
    payload: Buffer.from(text, "utf8"),
    meta: c1,
  });
}

// 3. 200 CIDv1 across multi-base encodings (kind = 2)
for (let i = 0; i < 200; i++) {
  const codec = CODECS[(i * 3) % CODECS.length];
  const prof = MH_PROFILES[(i * 5) % MH_PROFILES.length];
  const baseName = MULTI_BASES[i % MULTI_BASES.length];
  const dig = randBytes(prof.size);
  const c1 = makeCidV1(codec, prof.code, dig);
  const text = multibaseEncode(baseName, c1.wire);
  if (text.includes("/ipfs/")) {
    throw new Error("unexpected /ipfs/ substring in base64 CID");
  }
  records.push({
    kind: 2,
    payload: Buffer.from(text, "utf8"),
    meta: c1,
  });
}

// 4. 100 binary wire CIDs (kind = 3: 40 CIDv0 + 60 CIDv1)
for (let i = 0; i < 100; i++) {
  if (i < 40) {
    const c0 = makeCidV0(randBytes(32));
    records.push({ kind: 3, payload: c0.wire, meta: c0 });
  } else {
    const codec = i === 99 ? 0x1_0000_0000n : CODECS[i % CODECS.length];
    const prof = i === 98 ? { code: 0x00n, size: 0 } : MH_PROFILES[i % MH_PROFILES.length];
    const c1 = makeCidV1(codec, prof.code, randBytes(prof.size));
    records.push({ kind: 3, payload: c1.wire, meta: c1 });
  }
}

// 5. 60 malformed CID strings (kind = 4) — all strictly rejected by BOTH Rust cid 0.11.4 and Blood
const malformedStrTemplates = [
  "",
  "b",
  "/ipfs/",
  "!invalidprefixabcdef",
  "?unknownbase12345678",
  "QmdfTbBqBPQ7VNxZEYEj14VmRuZBkqFbiwReogJgS1zIII", // invalid Base58 'I'
  "QmdfTbBqBPQ7VNxZEYEj14VmRuZBkqFbiwReogJgS1z000", // invalid Base58 '0'
  "QmdfTbBqBPQ7VNxZEYEj14VmRuZBkqFbiwReogJgS1zOOO", // invalid Base58 'O'
  "QmdfTbBqBPQ7VNxZEYEj14VmRuZBkqFbiwReogJgS1zlll", // invalid Base58 'l'
  "b0189invalidbase32chars", // invalid Base32 chars ('0', '1', '8', '9')
  "f01551220abc", // odd hex length (11 chars)
  "f01551220zzgg", // invalid hex chars ('z', 'g')
  "m====",
  "mAA==",
  "M====",
  multibaseEncode("Base32Lower", concatBytes(Uint8Array.from([0x00, 0x70, 0x12, 0x20]), new Uint8Array(32))), // explicit v0
  multibaseEncode("Base32Lower", concatBytes(Uint8Array.from([0x02, 0x55, 0x12, 0x20]), new Uint8Array(32))), // version 2
  multibaseEncode("Base32Lower", Uint8Array.from([0x81, 0x00, 0x55, 0x12, 0x00])), // non-minimal version varint
  multibaseEncode("Base32Lower", Uint8Array.from([0x01, 0x55, 0x12, 0x20, 1, 2, 3, 4])), // truncated digest
  multibaseEncode("Base32Lower", concatBytes(Uint8Array.from([0x01, 0x55, 0x12, 0x41]), new Uint8Array(65))), // digest size 65 > 64
];
for (let i = 0; i < 60; i++) {
  const s = malformedStrTemplates[i % malformedStrTemplates.length];
  records.push({ kind: 4, payload: Buffer.from(s, "utf8"), meta: null });
}

// 6. 40 malformed binary wire CIDs (kind = 5) — all strictly rejected by BOTH Rust cid 0.11.4 and Blood
const malformedBinTemplates = [
  Uint8Array.from([]),
  Uint8Array.from([0x12, 0x20, 1, 2, 3, 4, 5]), // truncated CIDv0
  concatBytes(Uint8Array.from([0x00, 0x70, 0x12, 0x20]), new Uint8Array(32)), // explicit CIDv0
  concatBytes(Uint8Array.from([0x02, 0x55, 0x12, 0x20]), new Uint8Array(32)), // bad version 2
  Uint8Array.from([0x81, 0x00, 0x55, 0x12, 0x00]), // non-minimal version
  Uint8Array.from([0x01, 0xd5, 0x00, 0x12, 0x00]), // non-minimal codec
  Uint8Array.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02, 0x55]), // overflow varint
  Uint8Array.from([0x01, 0x55, 0x12, 0x20, 9, 8, 7]), // truncated digest
  concatBytes(Uint8Array.from([0x01, 0x55, 0x12, 0x41]), new Uint8Array(65)), // digest 65 > 64
  Uint8Array.from([255, 255, 255, 255, 0, 6, 85, 0]), // upstream fuzz regression
];
for (let i = 0; i < 40; i++) {
  const b = malformedBinTemplates[i % malformedBinTemplates.length];
  records.push({ kind: 5, payload: b, meta: null });
}

// ---------------------------------------------------------------------------
// Serialize "CID1" Binary Bundle
// ---------------------------------------------------------------------------

const validCount = records.filter((r) => r.kind <= 3).length;
const malformedCount = records.filter((r) => r.kind >= 4).length;

let totalSize = 16;
for (const r of records) {
  totalSize += 3 + r.payload.length;
}
const outBuf = Buffer.alloc(totalSize);
outBuf.write("CID1", 0, "ascii");
outBuf.writeUInt32LE(records.length, 4);
outBuf.writeUInt32LE(validCount, 8);
outBuf.writeUInt32LE(malformedCount, 12);

let off = 16;
for (const r of records) {
  outBuf.writeUInt8(r.kind, off);
  outBuf.writeUInt16LE(r.payload.length, off + 1);
  Buffer.from(r.payload).copy(outBuf, off + 3);
  off += 3 + r.payload.length;
}
if (off !== totalSize) throw new Error("size mismatch");

writeFileSync(OUT_PATH, outBuf);
const sha256 = createHash("sha256").update(outBuf).digest("hex");

// ---------------------------------------------------------------------------
// Independent JS BigInt FNV-1a Oracle Checksum (Must Match Blood & Rust)
// ---------------------------------------------------------------------------

const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

let h = FNV_OFFSET;
for (const r of records) {
  if (r.kind <= 3) {
    const m = r.meta;
    h = mix(h, r.kind);
    h = mix(h, m.version);
    h = mix(h, m.codec);
    h = mix(h, m.mhCode);
    h = mix(h, m.digest.length);
    h = foldBytes(h, m.digest);
    h = mix(h, m.wire.length);
    h = foldBytes(h, m.wire);

    if (m.version === 0) {
      const s0 = Buffer.from(m.str, "utf8");
      h = mix(h, s0.length);
      h = foldBytes(h, s0);
    }

    const v1Wire = m.version === 0
      ? concatBytes(Uint8Array.from([0x01]), encodeVarint(m.codec), m.wire)
      : m.wire;

    const s32 = Buffer.from(multibaseEncode("Base32Lower", v1Wire), "utf8");
    h = mix(h, s32.length);
    h = foldBytes(h, s32);

    const s58 = Buffer.from(multibaseEncode("Base58Btc", v1Wire), "utf8");
    h = mix(h, s58.length);
    h = foldBytes(h, s58);
  } else if (r.kind === 4) {
    h = mix(h, 0x84);
    h = mix(h, r.payload.length);
  } else if (r.kind === 5) {
    h = mix(h, 0x85);
    h = mix(h, r.payload.length);
  }
}
h = mix(h, validCount);
h = mix(h, malformedCount);
if (h === REJECTED) h ^= 1n;

console.log(`fixture.bin: ${outBuf.length} bytes (${records.length} records: ${validCount} valid, ${malformedCount} malformed)`);
console.log(`SHA-256: ${sha256}`);
console.log(`ORACLE CHECKSUM: 0x${h.toString(16).padStart(16, "0")} (${h.toString(10)})`);
