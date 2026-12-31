#!/usr/bin/env node
// Deterministic COSE (RFC 9052 / RFC 9053) benchmark fixture generator for 75-cose.
// Generates binary-framed COSE_Sign1 (Tag 18), COSE_Mac0 (Tag 17), and COSE_Key (OKP/EC2/Symmetric)
// CBOR records: [len: u32 LE][kind: u8 (1=Sign1, 2=Mac0, 3=Key)][cbor_bytes: len].
// Pure deterministic Mulberry32 PRNG — zero Math.random(), zero wall-clock reads.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x75c05e01);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
function randBytes(n) {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = Math.floor(rng() * 256);
  return b;
}

// --- Minimal RFC 8949 Canonical CBOR Encoder ---
function encHead(major, n) {
  const hi = (major & 7) << 5;
  if (n < 24) return Uint8Array.of(hi | n);
  if (n < 0x100) return Uint8Array.of(hi | 24, n);
  if (n < 0x10000) return Uint8Array.of(hi | 25, (n >> 8) & 0xff, n & 0xff);
  return Uint8Array.of(hi | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const cborUint = (n) => encHead(0, n);
const cborInt = (n) => (n >= 0 ? encHead(0, n) : encHead(1, -1 - n));
const cborBytes = (bs) => concatBytes([encHead(2, bs.length), bs]);
const cborText = (s) => {
  const bs = Buffer.from(s, 'utf8');
  return concatBytes([encHead(3, bs.length), bs]);
};
const cborArray = (items) => concatBytes([encHead(4, items.length), ...items]);
const cborMap = (entries) => {
  const parts = [encHead(5, entries.length)];
  for (const [k, v] of entries) {
    parts.push(k, v);
  }
  return concatBytes(parts);
};
const cborTag = (tag, inner) => concatBytes([encHead(6, tag), inner]);
const cborNull = () => Uint8Array.of(0xf6);
const cborBool = (b) => Uint8Array.of(b ? 0xf5 : 0xf4);

function cmpBytesLex(a, b) {
  const m = Math.min(a.length, b.length);
  for (let i = 0; i < m; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

// Sort CBOR map entries in RFC 8949 §4.2.1 Core Deterministic bytewise order.
function cborDetMap(entries) {
  const sorted = [...entries].sort((a, b) => cmpBytesLex(a[0], b[0]));
  return cborMap(sorted);
}

const COAP_CONTENT_FORMATS = [0, 42, 50, 60];
const MIME_CONTENT_TYPES = ['application/json', 'application/cbor', 'text/plain', 'application/octet-stream'];

function makeHeaderEntries(alg, includeContentType, includeKid, kidPrefix, idx, extraCount) {
  const entries = [];
  if (alg !== null) {
    entries.push([cborUint(1), cborInt(alg)]);
  }
  if (includeContentType) {
    if (idx % 2 === 0) {
      entries.push([cborUint(3), cborUint(pick(COAP_CONTENT_FORMATS))]);
    } else {
      entries.push([cborUint(3), cborText(pick(MIME_CONTENT_TYPES))]);
    }
  }
  if (includeKid) {
    const kidStr = `${kidPrefix}-${String(idx).padStart(4, '0')}`;
    entries.push([cborUint(4), cborBytes(Buffer.from(kidStr, 'utf8'))]);
  }
  if (extraCount >= 1) {
    // Non-overlapping private/custom header labels (RFC 9052 §3.1)
    entries.push([cborInt(-65537 - (idx % 5)), cborUint(1000 + idx)]);
  }
  if (extraCount >= 2) {
    entries.push([cborText('x-trace'), cborText(`tr-${idx}`)]);
  }
  return entries;
}

// 1. COSE_Sign1 (CBOR Tag 18)
function makeSign1(idx) {
  const algs = [-7, -8, -35, -37]; // ES256, EdDSA, ES384, PS256
  const alg = algs[idx % algs.length];
  const kidInProtected = idx % 3 === 0;
  const protEntries = makeHeaderEntries(alg, idx % 2 === 0, kidInProtected, 'sig-pk', idx, 0);
  const protRaw = cborDetMap(protEntries);

  const unprotEntries = makeHeaderEntries(
    null,
    false,
    !kidInProtected,
    'sig-uk',
    idx,
    idx % 3,
  );
  // Keep unprotected map entries in RFC 8949 §4.2.1 bytewise order so both Blood and Rust emit identical CBOR
  const unprotMap = cborDetMap(unprotEntries);

  const detached = idx % 7 === 0;
  const payload = detached ? cborNull() : cborBytes(randBytes(randInt(48, 280)));
  const sigLen = alg === -35 ? 96 : 64;
  const signature = cborBytes(randBytes(sigLen));

  return cborTag(18, cborArray([cborBytes(protRaw), unprotMap, payload, signature]));
}

// 2. COSE_Mac0 (CBOR Tag 17)
function makeMac0(idx) {
  const algs = [
    { id: 4, tagLen: 8 },  // HMAC 256/64
    { id: 5, tagLen: 32 }, // HMAC 256/256
    { id: 6, tagLen: 48 }, // HMAC 384/384
    { id: 7, tagLen: 64 }, // HMAC 512/512
  ];
  const spec = algs[idx % algs.length];
  const kidInProtected = idx % 4 === 0;
  const protEntries = makeHeaderEntries(spec.id, idx % 3 !== 0, kidInProtected, 'mac-pk', idx, 0);
  const protRaw = cborDetMap(protEntries);

  const unprotEntries = makeHeaderEntries(
    null,
    false,
    !kidInProtected,
    'mac-uk',
    idx,
    idx % 3,
  );
  const unprotMap = cborDetMap(unprotEntries);

  // Embedded payload (always present for MAC_structure TBM)
  const payload = cborBytes(randBytes(randInt(40, 260)));
  const tag = cborBytes(randBytes(spec.tagLen));

  return cborTag(17, cborArray([cborBytes(protRaw), unprotMap, payload, tag]));
}

// 3. COSE_Key (untagged CBOR map: OKP / EC2 / Symmetric)
// Intentionally places negative key-type params in non-canonical order so canonicalize(Lexicographic) sorts them!
function makeKey(idx) {
  const mode = idx % 3;
  const kid = Buffer.from(`key-${String(idx).padStart(4, '0')}`, 'utf8');
  const entries = [];

  if (mode === 0) {
    // OKP: Ed25519 (crv=6) or X25519 (crv=4)
    const isEd = idx % 2 === 0;
    const hasPriv = idx % 4 === 0;
    // Deliberately non-canonical order for negative params (-4, -2, -1)
    if (hasPriv) entries.push([cborInt(-4), cborBytes(randBytes(32))]);
    entries.push([cborInt(-2), cborBytes(randBytes(32))]);
    entries.push([cborInt(-1), cborInt(isEd ? 6 : 4)]);
    entries.push([cborUint(1), cborUint(1)]); // kty = OKP
    entries.push([cborUint(2), cborBytes(kid)]);
    entries.push([cborUint(3), cborInt(isEd ? -8 : -25)]); // EdDSA or ECDH-ES+HKDF-256
    entries.push([cborUint(4), cborArray(isEd ? [cborUint(1), cborUint(2)] : [cborUint(7), cborUint(8)])]);
  } else if (mode === 1) {
    // EC2: P-256 (crv=1, 32B) or P-384 (crv=2, 48B)
    const isP256 = idx % 2 === 0;
    const coordLen = isP256 ? 32 : 48;
    const compressed = idx % 5 === 0;
    const hasPriv = !compressed && idx % 3 === 0;
    if (hasPriv) entries.push([cborInt(-4), cborBytes(randBytes(coordLen))]);
    entries.push([cborInt(-3), compressed ? cborBool(idx % 2 === 0) : cborBytes(randBytes(coordLen))]);
    entries.push([cborInt(-2), cborBytes(randBytes(coordLen))]);
    entries.push([cborInt(-1), cborInt(isP256 ? 1 : 2)]);
    entries.push([cborUint(1), cborUint(2)]); // kty = EC2
    entries.push([cborUint(2), cborBytes(kid)]);
    entries.push([cborUint(3), cborInt(isP256 ? -7 : -35)]); // ES256 or ES384
    entries.push([cborUint(4), cborArray([cborUint(1), cborUint(2)])]); // Sign, Verify (ascending)
  } else {
    // Symmetric: kty=4, k=(-1)
    const keyLen = idx % 2 === 0 ? 32 : 16;
    entries.push([cborInt(-1), cborBytes(randBytes(keyLen))]);
    entries.push([cborUint(1), cborUint(4)]); // kty = Symmetric
    entries.push([cborUint(2), cborBytes(kid)]);
    entries.push([cborUint(3), cborInt(keyLen === 32 ? 5 : 4)]); // HMAC_256_256 or HMAC_256_64
    entries.push([cborUint(4), cborArray([cborUint(9), cborUint(10)])]); // MacCreate, MacVerify (ascending)
    if (idx % 2 === 0) {
      entries.push([cborUint(5), cborBytes(randBytes(12))]); // base_iv
    }
  }

  return cborMap(entries);
}

const frames = [];
let counts = { 1: 0, 2: 0, 3: 0 };

const TOTAL_RECORDS = 480; // 160 Sign1 + 160 Mac0 + 160 Key -> ~115 KB
for (let i = 0; i < TOTAL_RECORDS; i++) {
  const kind = (i % 3) + 1;
  const idx = Math.floor(i / 3);
  let body;
  if (kind === 1) body = makeSign1(idx);
  else if (kind === 2) body = makeMac0(idx);
  else body = makeKey(idx);

  const hdr = new Uint8Array(5);
  hdr[0] = body.length & 0xff;
  hdr[1] = (body.length >>> 8) & 0xff;
  hdr[2] = (body.length >>> 16) & 0xff;
  hdr[3] = (body.length >>> 24) & 0xff;
  hdr[4] = kind;
  frames.push(hdr, body);
  counts[kind]++;
}

const out = concatBytes(frames);
writeFileSync(OUT_PATH, out);
const hash = createHash('sha256').update(out).digest('hex');
console.log(
  `wrote ${OUT_PATH} (${out.length} bytes, records=${TOTAL_RECORDS} [sign1=${counts[1]}, mac0=${counts[2]}, key=${counts[3]}], sha256=${hash})`,
);
