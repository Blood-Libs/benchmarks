#!/usr/bin/env node
// Deterministic fixture generator for 56-ssh-key benchmark (OpenSSH authorized_keys).
// Emits a synthetic authorized_keys file containing comment lines ('# ...'), blank
// separators, and 60 valid OpenSSH public keys (RFC 4251 wire + Base64):
//   - 24 x ssh-ed25519 (32-byte deterministic public keys)
//   - 12 x ssh-rsa (2048-bit modulus, e = 65537, strict minimal RFC 4251 mpint)
//   -  6 x ssh-rsa (1024-bit modulus, e = 65537, strict minimal RFC 4251 mpint)
//   - 12 x ecdsa-sha2-nistp256 (genuine on-curve points k*G in uncompressed SEC1 65B)
//   -  6 x ecdsa-sha2-nistp384 (genuine on-curve points k*G in uncompressed SEC1 97B)
//
// 100% pure deterministic BigInt arithmetic (zero RNG / OpenSSL version variance).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// --- RFC 4251 wire encoding helpers ---

function wireBytes(buf) {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32BE(buf.length, 0);
  return Buffer.concat([hdr, buf]);
}

function wireStr(s) {
  return wireBytes(Buffer.from(s, "ascii"));
}

// Strict RFC 4251 §5 positive mpint (minimal big-endian; prepend 0x00 if MSB >= 0x80).
function wireMpint(magBytes) {
  let start = 0;
  while (start < magBytes.length && magBytes[start] === 0) {
    start++;
  }
  if (start === magBytes.length) {
    return wireBytes(Buffer.alloc(0));
  }
  const trimmed = magBytes.subarray(start);
  if ((trimmed[0] & 0x80) !== 0) {
    return wireBytes(Buffer.concat([Buffer.from([0x00]), trimmed]));
  }
  return wireBytes(trimmed);
}

// Deterministic byte stream via SplitMix64-like mixer (pure BigInt)
function deterministicBytes(seed, len) {
  const out = Buffer.alloc(len);
  let state = (BigInt(seed) * 0x9e3779b97f4a7c15n + 0x243f6a8885a308d3n) & ((1n << 64n) - 1n);
  for (let i = 0; i < len; i++) {
    state = (state + 0x9e3779b97f4a7c15n) & ((1n << 64n) - 1n);
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & ((1n << 64n) - 1n);
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & ((1n << 64n) - 1n);
    z = z ^ (z >> 31n);
    out[i] = Number(z & 0xffn);
  }
  return out;
}

// --- Pure BigInt Short-Weierstrass EC arithmetic (y^2 = x^3 + a*x + b mod p) ---

function mod(a, p) {
  const r = a % p;
  return r >= 0n ? r : r + p;
}

function modInv(a, p) {
  // Extended Euclidean algorithm
  let t = 0n;
  let newT = 1n;
  let r = p;
  let newR = mod(a, p);
  while (newR !== 0n) {
    const q = r / newR;
    [t, newT] = [newT, t - q * newT];
    [r, newR] = [newR, r - q * newR];
  }
  if (r !== 1n) throw new Error("modular inverse does not exist");
  return t < 0n ? t + p : t;
}

function ecAdd(P, Q, a, p) {
  if (P === null) return Q;
  if (Q === null) return P;
  const [x1, y1] = P;
  const [x2, y2] = Q;
  if (x1 === x2 && mod(y1 + y2, p) === 0n) return null;
  let lam;
  if (x1 === x2 && y1 === y2) {
    lam = mod((3n * x1 * x1 + a) * modInv(2n * y1, p), p);
  } else {
    lam = mod((y2 - y1) * modInv(x2 - x1, p), p);
  }
  const x3 = mod(lam * lam - x1 - x2, p);
  const y3 = mod(lam * (x1 - x3) - y1, p);
  return [x3, y3];
}

function ecMul(k, G, a, p) {
  let acc = null;
  let base = G;
  let n = k;
  while (n > 0n) {
    if ((n & 1n) === 1n) acc = ecAdd(acc, base, a, p);
    base = ecAdd(base, base, a, p);
    n >>= 1n;
  }
  return acc;
}

function bigIntToFixedBytes(v, byteLen) {
  const hex = v.toString(16).padStart(byteLen * 2, "0");
  return Buffer.from(hex, "hex");
}

// FIPS 186-4 NIST P-256 (secp256r1)
const P256 = {
  name: "nistp256",
  alg: "ecdsa-sha2-nistp256",
  fieldBytes: 32,
  p: 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn,
  a: 0xffffffff00000001000000000000000000000000fffffffffffffffffffffffcn,
  b: 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn,
  G: [
    0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n,
    0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n,
  ],
};

// FIPS 186-4 NIST P-384 (secp384r1)
const P384 = {
  name: "nistp384",
  alg: "ecdsa-sha2-nistp384",
  fieldBytes: 48,
  p: 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000ffffffffn,
  a: 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000fffffffcn,
  b: 0xb3312fa7e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aefn,
  G: [
    0xaa87ca22be8b05378eb1c71ef320ad746e1d3b628ba79b9859f741e082542a385502f25dbf55296c3a545e3872760ab7n,
    0x3617de4a96262c6f5d9e98bf9292dc29f8f41dbd289a147ce9da3113b5f0b8c00a60b1ce1d7e819d7a431d7c90ea0e5fn,
  ],
};

function makeEd25519Key(idx, comment) {
  const pub = deterministicBytes(1000 + idx * 17, 32);
  const wire = Buffer.concat([wireStr("ssh-ed25519"), wireBytes(pub)]);
  const b64 = wire.toString("base64");
  return comment ? `ssh-ed25519 ${b64} ${comment}` : `ssh-ed25519 ${b64}`;
}

function makeRsaKey(idx, modulusBytes, comment) {
  const eBuf = Buffer.from([0x01, 0x00, 0x01]); // 65537
  const nBuf = deterministicBytes(2000 + idx * 31 + modulusBytes, modulusBytes);
  // Set top two bits (full bit-width) and bottom bit (odd modulus)
  nBuf[0] = (nBuf[0] | 0xc0) & 0xfe;
  nBuf[nBuf.length - 1] |= 0x01;
  const wire = Buffer.concat([wireStr("ssh-rsa"), wireMpint(eBuf), wireMpint(nBuf)]);
  const b64 = wire.toString("base64");
  return comment ? `ssh-rsa ${b64} ${comment}` : `ssh-rsa ${b64}`;
}

function makeEcdsaKey(curve, idx, comment) {
  // Deterministic non-zero scalar k
  const k = BigInt(0x13579bdf + idx * 0x45d9f3b) + (BigInt(idx + 3) << 40n);
  const pt = ecMul(k, curve.G, curve.a, curve.p);
  if (!pt) throw new Error("point at infinity");
  const [x, y] = pt;
  // Self-verify point lies on curve: y^2 == x^3 + a*x + b (mod p)
  const lhs = mod(y * y, curve.p);
  const rhs = mod(x * x * x + curve.a * x + curve.b, curve.p);
  if (lhs !== rhs) {
    throw new Error(`ECDSA self-check failed for ${curve.name} idx=${idx}`);
  }
  const sec1 = Buffer.concat([
    Buffer.from([0x04]),
    bigIntToFixedBytes(x, curve.fieldBytes),
    bigIntToFixedBytes(y, curve.fieldBytes),
  ]);
  const wire = Buffer.concat([wireStr(curve.alg), wireStr(curve.name), wireBytes(sec1)]);
  const b64 = wire.toString("base64");
  return comment ? `${curve.alg} ${b64} ${comment}` : `${curve.alg} ${b64}`;
}

const roles = ["deploy", "ops", "ci-runner", "backup", "bastion", "release"];
const clusters = [
  "prod-sa-east-1.nerdofertas.internal",
  "prod-us-east-1.nerdofertas.internal",
  "edge-eu-west-1.nerdofertas.internal",
  "build-fleet.example.org",
];

function commentFor(i) {
  if (i % 8 === 7) return ""; // exercise comment-less OpenSSH keys
  const role = roles[i % roles.length];
  const host = clusters[i % clusters.length];
  return `${role}-${String(i + 1).padStart(2, "0")}@${host}`;
}

const lines = [
  "# Synthetic OpenSSH authorized_keys benchmark fixture (56-ssh-key)",
  "# 60 public keys: 24 Ed25519, 12 RSA-2048, 6 RSA-1024, 12 ECDSA P-256, 6 ECDSA P-384",
  "",
];

let keyIdx = 0;

lines.push("# --- Section 1: Ed25519 Fleet Keys (24) ---");
for (let i = 0; i < 24; i++) {
  lines.push(makeEd25519Key(i, commentFor(keyIdx++)));
}
lines.push("");

lines.push("# --- Section 2: RSA-2048 Service Keys (12) ---");
for (let i = 0; i < 12; i++) {
  lines.push(makeRsaKey(i, 256, commentFor(keyIdx++)));
}
lines.push("");

lines.push("# --- Section 3: RSA-1024 Legacy Keys (6) ---");
for (let i = 0; i < 6; i++) {
  lines.push(makeRsaKey(100 + i, 128, commentFor(keyIdx++)));
}
lines.push("");

lines.push("# --- Section 4: ECDSA NIST P-256 Keys (12) ---");
for (let i = 0; i < 12; i++) {
  lines.push(makeEcdsaKey(P256, i, commentFor(keyIdx++)));
}
lines.push("");

lines.push("# --- Section 5: ECDSA NIST P-384 Keys (6) ---");
for (let i = 0; i < 6; i++) {
  lines.push(makeEcdsaKey(P384, i, commentFor(keyIdx++)));
}

const bytes = Buffer.from(lines.join("\n") + "\n", "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, bytes);
console.log(
  `wrote ${outPath}: ${bytes.length} bytes (${keyIdx} OpenSSH public keys + comment lines)`
);
