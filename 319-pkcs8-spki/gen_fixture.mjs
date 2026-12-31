#!/usr/bin/env node
// Deterministic benchmark fixture generator for 319-pkcs8-spki (`PK81` format).
// Generates 440 DER & PEM PKCS#8 v1/v2 PrivateKeyInfo, SPKI SubjectPublicKeyInfo,
// PBES2 EncryptedPrivateKeyInfo, and malformed records, with zero randomness or timestamps.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic SplitMix64 PRNG (zero Math.random, zero Date)
let rngState = 0x3190_504B_4353_3801n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return z ^ (z >> 31n);
}

function nextBytes(len) {
  const out = Buffer.alloc(len);
  let i = 0;
  while (i < len) {
    let w = nextU64();
    for (let k = 0; k < 8 && i < len; k++) {
      out[i++] = Number(w & 0xffn);
      w >>= 8n;
    }
  }
  return out;
}

// --- Canonical ASN.1 DER Builders ---

function derLen(n) {
  if (n < 128) return Buffer.from([n]);
  if (n <= 0xff) return Buffer.from([0x81, n]);
  if (n <= 0xffff) return Buffer.from([0x82, (n >> 8) & 0xff, n & 0xff]);
  return Buffer.from([0x83, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
}

function derTlv(tag, body) {
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
}

function derSeq(...items) {
  return derTlv(0x30, Buffer.concat(items));
}

function derUint(n) {
  if (n === 0) return derTlv(0x02, Buffer.from([0x00]));
  const bytes = [];
  let v = n;
  while (v > 0) {
    bytes.push(v & 0xff);
    v >>>= 8;
  }
  bytes.reverse();
  if (bytes[0] & 0x80) bytes.unshift(0x00);
  return derTlv(0x02, Buffer.from(bytes));
}

function derOid(rawBytes) {
  return derTlv(0x06, Buffer.from(rawBytes));
}

function derNull() {
  return Buffer.from([0x05, 0x00]);
}

function derOctetString(bytes) {
  return derTlv(0x04, bytes);
}

function derBitString(bytes, unusedBits = 0) {
  return derTlv(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]));
}

function derImplicitBitString1(bytes, unusedBits = 0) {
  return derTlv(0x81, Buffer.concat([Buffer.from([unusedBits]), bytes]));
}

// --- Canonical RFC 7468 PEM Builder (64-char lines, LF) ---

function encodePem(label, derBuf) {
  const b64 = derBuf.toString("base64");
  const lines = [`-----BEGIN ${label}-----`];
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64));
  }
  lines.push(`-----END ${label}-----`);
  return Buffer.from(lines.join("\n") + "\n", "ascii");
}

// --- Canonical OID DER Value Bytes ---

const OID_RSA = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01]; // 1.2.840.113549.1.1.1
const OID_EC = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]; // 1.2.840.10045.2.1
const OID_P256 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]; // 1.2.840.10045.3.1.7
const OID_P384 = [0x2b, 0x81, 0x04, 0x00, 0x22]; // 1.3.132.0.34
const OID_ED25519 = [0x2b, 0x65, 0x70]; // 1.3.101.112
const OID_X25519 = [0x2b, 0x65, 0x6e]; // 1.3.101.110
const OID_PBES2 = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x05, 0x0d]; // 1.2.840.113549.1.5.13
const OID_PBKDF2 = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x05, 0x0c]; // 1.2.840.113549.1.5.12
const OID_HMAC_SHA256 = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x02, 0x09]; // 1.2.840.113549.2.9
const OID_HMAC_SHA384 = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x02, 0x0a]; // 1.2.840.113549.2.10
const OID_HMAC_SHA512 = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x02, 0x0b]; // 1.2.840.113549.2.11
const OID_AES128_CBC = [0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x01, 0x02];
const OID_AES256_CBC = [0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x01, 0x2a];

// --- Realistic Key Generators ---

function makePrivateKeyInfo(variant) {
  switch (variant % 6) {
    case 0: {
      // RSA-2048 PKCS#8 v1 (~1217 bytes)
      const privBody = nextBytes(1191);
      return derSeq(derUint(0), derSeq(derOid(OID_RSA), derNull()), derOctetString(privBody));
    }
    case 1: {
      // ECDSA P-256 PKCS#8 v1 (138 bytes)
      const privBody = nextBytes(109);
      return derSeq(derUint(0), derSeq(derOid(OID_EC), derOid(OID_P256)), derOctetString(privBody));
    }
    case 2: {
      // ECDSA P-384 PKCS#8 v1 (~185 bytes)
      const privBody = nextBytes(159);
      return derSeq(derUint(0), derSeq(derOid(OID_EC), derOid(OID_P384)), derOctetString(privBody));
    }
    case 3: {
      // Ed25519 PKCS#8 v1 (48 bytes)
      const seed = derOctetString(nextBytes(32));
      return derSeq(derUint(0), derSeq(derOid(OID_ED25519)), derOctetString(seed));
    }
    case 4: {
      // Ed25519 PKCS#8 v2 OneAsymmetricKey with [1] IMPLICIT publicKey (83 bytes)
      const seed = derOctetString(nextBytes(32));
      const pub = nextBytes(32);
      return derSeq(
        derUint(1),
        derSeq(derOid(OID_ED25519)),
        derOctetString(seed),
        derImplicitBitString1(pub, 0)
      );
    }
    default: {
      // X25519 PKCS#8 v2 OneAsymmetricKey with [1] IMPLICIT publicKey (83 bytes)
      const seed = derOctetString(nextBytes(32));
      const pub = nextBytes(32);
      return derSeq(
        derUint(1),
        derSeq(derOid(OID_X25519)),
        derOctetString(seed),
        derImplicitBitString1(pub, 0)
      );
    }
  }
}

function makeSpki(variant) {
  switch (variant % 5) {
    case 0: {
      // RSA-2048 SPKI (294 bytes)
      const pub = nextBytes(270);
      return derSeq(derSeq(derOid(OID_RSA), derNull()), derBitString(pub, 0));
    }
    case 1: {
      // ECDSA P-256 SPKI (91 bytes, uncompressed 0x04 || X || Y)
      const pub = Buffer.concat([Buffer.from([0x04]), nextBytes(64)]);
      return derSeq(derSeq(derOid(OID_EC), derOid(OID_P256)), derBitString(pub, 0));
    }
    case 2: {
      // ECDSA P-384 SPKI (120 bytes)
      const pub = Buffer.concat([Buffer.from([0x04]), nextBytes(96)]);
      return derSeq(derSeq(derOid(OID_EC), derOid(OID_P384)), derBitString(pub, 0));
    }
    case 3: {
      // Ed25519 SPKI (44 bytes)
      return derSeq(derSeq(derOid(OID_ED25519)), derBitString(nextBytes(32), 0));
    }
    default: {
      // X25519 SPKI (44 bytes)
      return derSeq(derSeq(derOid(OID_X25519)), derBitString(nextBytes(32), 0));
    }
  }
}

function makeEncryptedPrivateKeyInfo(variant) {
  const mode = variant % 4;
  const saltLen = (variant & 1) === 0 ? 16 : 8;
  const salt = nextBytes(saltLen);
  const iters = [2048, 10000, 65536, 100000][mode];
  const iv = nextBytes(16);
  const ctLen = [64, 160, 208, 1232][variant % 4];
  const ct = nextBytes(ctLen);

  let kdfParams;
  let cipherOid;
  if (mode === 0) {
    // PBKDF2-HMAC-SHA256 + AES-256-CBC
    kdfParams = derSeq(
      derOctetString(salt),
      derUint(iters),
      derSeq(derOid(OID_HMAC_SHA256), derNull())
    );
    cipherOid = OID_AES256_CBC;
  } else if (mode === 1) {
    // PBKDF2-HMAC-SHA512 + AES-256-CBC
    kdfParams = derSeq(
      derOctetString(salt),
      derUint(iters),
      derSeq(derOid(OID_HMAC_SHA512), derNull())
    );
    cipherOid = OID_AES256_CBC;
  } else if (mode === 2) {
    // PBKDF2-HMAC-SHA256 + AES-128-CBC
    kdfParams = derSeq(
      derOctetString(salt),
      derUint(iters),
      derSeq(derOid(OID_HMAC_SHA256), derNull())
    );
    cipherOid = OID_AES128_CBC;
  } else {
    // PBKDF2-HMAC-SHA1 (default PRF omitted per RFC 8018) + AES-128-CBC
    kdfParams = derSeq(derOctetString(salt), derUint(iters));
    cipherOid = OID_AES128_CBC;
  }

  const kdfAlg = derSeq(derOid(OID_PBKDF2), kdfParams);
  const encAlg = derSeq(derOid(cipherOid), derOctetString(iv));
  const pbes2Alg = derSeq(derOid(OID_PBES2), derSeq(kdfAlg, encAlg));
  return derSeq(pbes2Alg, derOctetString(ct));
}

function buildMalformedRecords() {
  const validEdPriv = makePrivateKeyInfo(3);
  const validEdPub = makeSpki(3);
  const validEnc = makeEncryptedPrivateKeyInfo(0);
  const bad = [];

  // sub = 0: Malformed PrivateKeyInfo DER (8 cases)
  bad.push({ sub: 0, payload: Buffer.from([0x30, 0x20, 0x02, 0x01, 0x00]) }); // truncated
  bad.push({ sub: 0, payload: Buffer.from([0x30, 0x80, 0x02, 0x01, 0x00, 0x00, 0x00]) }); // indefinite
  bad.push({ sub: 0, payload: Buffer.from([0x30, 0x81, 0x0c, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x00]) }); // non-minimal len
  bad.push({ sub: 0, payload: Buffer.from([0x30, 0x0c, 0x02, 0x01, 0x02, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x00]) }); // version = 2
  bad.push({ sub: 0, payload: Buffer.from([0x30, 0x0d, 0x02, 0x02, 0x00, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x00]) }); // non-minimal int
  bad.push({ sub: 0, payload: Buffer.from([0x30, 0x0c, 0x02, 0x01, 0x01, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x00]) }); // v2 missing publicKey
  bad.push({ sub: 0, payload: Buffer.from([0x30, 0x10, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x00, 0x81, 0x02, 0x00, 0xaa]) }); // v1 unexpected publicKey
  bad.push({ sub: 0, payload: Buffer.concat([validEdPriv, Buffer.from([0x00])]) }); // trailing byte

  // sub = 1: Malformed PrivateKeyInfo PEM (7 cases)
  bad.push({ sub: 1, payload: Buffer.from("not a pem document at all\n", "ascii") });
  bad.push({ sub: 1, payload: Buffer.from("-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2Vw\n", "ascii") });
  bad.push({ sub: 1, payload: Buffer.from("-----BEGIN PRIVATE KEY-----\nMC4CAQAw\n-----END PUBLIC KEY-----\n", "ascii") });
  bad.push({ sub: 1, payload: encodePem("PUBLIC KEY", validEdPub) }); // wrong label
  bad.push({ sub: 1, payload: Buffer.from("-----BEGIN PRIVATE KEY-----\nMC*CAQAw\n-----END PRIVATE KEY-----\n", "ascii") });
  bad.push({ sub: 1, payload: Buffer.from("-----BEGIN PRIVATE KEY-----\nMC4\n-----END PRIVATE KEY-----\n", "ascii") });
  bad.push({ sub: 1, payload: encodePem("PRIVATE KEY", Buffer.from([0x30, 0x0c, 0x02, 0x01, 0x02, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x00])) });

  // sub = 2: Malformed SubjectPublicKeyInfo DER (7 cases)
  bad.push({ sub: 2, payload: Buffer.from([0x04, 0x04, 0x01, 0x02, 0x03, 0x04]) }); // wrong outer tag
  bad.push({ sub: 2, payload: Buffer.from([0x30, 0x0b, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x05, 0x00, 0xaa]) }); // truncated BIT STRING
  bad.push({ sub: 2, payload: Buffer.from([0x30, 0x0b, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x02, 0x08, 0x00]) }); // unused_bits = 8
  bad.push({ sub: 2, payload: Buffer.from([0x30, 0x0a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x01, 0x01]) }); // empty BIT STRING with unused_bits = 1
  bad.push({ sub: 2, payload: Buffer.from([0x30, 0x08, 0x30, 0x02, 0x06, 0x00, 0x03, 0x02, 0x00, 0xff]) }); // empty OID value (0 bytes)
  bad.push({ sub: 2, payload: Buffer.from([0x30, 0x07, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70]) }); // missing BIT STRING
  bad.push({ sub: 2, payload: Buffer.concat([validEdPub, Buffer.from([0xff])]) }); // trailing byte

  // sub = 3: Malformed SubjectPublicKeyInfo PEM (6 cases)
  bad.push({ sub: 3, payload: encodePem("PRIVATE KEY", validEdPriv) }); // wrong label
  bad.push({ sub: 3, payload: Buffer.from("-----BEGIN PUBLIC KEY-----\nMCowBQYD\n-----END PRIVATE KEY-----\n", "ascii") });
  bad.push({ sub: 3, payload: Buffer.from("-----BEGIN PUBLIC KEY-----\nMC!wBQYD\n-----END PUBLIC KEY-----\n", "ascii") });
  bad.push({ sub: 3, payload: Buffer.from("-----BEGIN PUBLIC KEY-----\n-----END PUBLIC KEY-----\n", "ascii") });
  bad.push({ sub: 3, payload: Buffer.from("-----BEGIN PUBLIC KEY-----\nMC=wBQYD\n-----END PUBLIC KEY-----\n", "ascii") });
  bad.push({ sub: 3, payload: encodePem("PUBLIC KEY", validEdPub.subarray(0, 20)) }); // truncated SPKI

  // sub = 4: Malformed EncryptedPrivateKeyInfo DER (6 cases)
  bad.push({ sub: 4, payload: Buffer.from([0x04, 0x04, 0x01, 0x02, 0x03, 0x04]) }); // wrong outer tag
  bad.push({ sub: 4, payload: derSeq(derSeq(derOid(OID_ED25519)), derOctetString(Buffer.alloc(32))) }); // unsupported alg OID
  bad.push({ sub: 4, payload: derSeq(derSeq(derOid(OID_PBES2), derSeq(derSeq(derOid(OID_PBKDF2), derSeq(derOctetString(Buffer.alloc(8)), derUint(2048))), derSeq(derOid(OID_AES256_CBC), derOctetString(Buffer.alloc(16)))))) }); // missing encryptedData
  bad.push({ sub: 4, payload: derSeq(derSeq(derOid(OID_PBES2), derSeq(derSeq(derOid(OID_PBKDF2), derSeq(derOctetString(Buffer.alloc(8)), derUint(2048))), derSeq(derOid(OID_AES256_CBC), derOctetString(Buffer.alloc(15))))), derOctetString(Buffer.alloc(32))) }); // 15-byte IV
  bad.push({ sub: 4, payload: derSeq(derSeq(derOid(OID_PBES2), derSeq(derSeq(derOid(OID_ED25519), derNull()), derSeq(derOid(OID_AES256_CBC), derOctetString(Buffer.alloc(16))))), derOctetString(Buffer.alloc(32))) }); // unsupported KDF OID
  bad.push({ sub: 4, payload: Buffer.concat([validEnc, Buffer.from([0x00])]) }); // trailing byte

  // sub = 5: Malformed EncryptedPrivateKeyInfo PEM (6 cases)
  bad.push({ sub: 5, payload: encodePem("PRIVATE KEY", validEdPriv) });
  bad.push({ sub: 5, payload: Buffer.from("-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIGbMFcG\n", "ascii") });
  bad.push({ sub: 5, payload: Buffer.from("-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIG?MFcG\n-----END ENCRYPTED PRIVATE KEY-----\n", "ascii") });
  bad.push({ sub: 5, payload: Buffer.from("-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIGbMFcG\n-----END PRIVATE KEY-----\n", "ascii") });
  bad.push({ sub: 5, payload: Buffer.from("-----BEGIN ENCRYPTED PRIVATE KEY-----\nMI=bMFcG\n-----END ENCRYPTED PRIVATE KEY-----\n", "ascii") });
  bad.push({ sub: 5, payload: encodePem("ENCRYPTED PRIVATE KEY", derSeq(derSeq(derOid(OID_PBES2), derSeq(derSeq(derOid(OID_PBKDF2), derSeq(derOctetString(Buffer.alloc(8)), derUint(2048))), derSeq(derOid(OID_AES256_CBC), derOctetString(Buffer.alloc(8))))), derOctetString(Buffer.alloc(32)))) });

  return bad;
}

// --- Build 440 Records ---

const records = [];
// 70 x kind 0 (DER PrivateKeyInfo)
for (let i = 0; i < 70; i++) {
  records.push({ kind: 0, sub: i % 6, payload: makePrivateKeyInfo(i) });
}
// 70 x kind 1 (PEM PrivateKeyInfo)
for (let i = 0; i < 70; i++) {
  records.push({ kind: 1, sub: i % 6, payload: encodePem("PRIVATE KEY", makePrivateKeyInfo(i)) });
}
// 70 x kind 2 (DER SubjectPublicKeyInfo)
for (let i = 0; i < 70; i++) {
  records.push({ kind: 2, sub: i % 5, payload: makeSpki(i) });
}
// 70 x kind 3 (PEM SubjectPublicKeyInfo)
for (let i = 0; i < 70; i++) {
  records.push({ kind: 3, sub: i % 5, payload: encodePem("PUBLIC KEY", makeSpki(i)) });
}
// 60 x kind 4 (DER EncryptedPrivateKeyInfo)
for (let i = 0; i < 60; i++) {
  records.push({ kind: 4, sub: i % 4, payload: makeEncryptedPrivateKeyInfo(i) });
}
// 60 x kind 5 (PEM EncryptedPrivateKeyInfo)
for (let i = 0; i < 60; i++) {
  records.push({ kind: 5, sub: i % 4, payload: encodePem("ENCRYPTED PRIVATE KEY", makeEncryptedPrivateKeyInfo(i)) });
}
// 40 x kind 6 (Malformed DER/PEM)
for (const m of buildMalformedRecords()) {
  records.push({ kind: 6, sub: m.sub, payload: m.payload });
}

// Serialize PK81 binary fixture
const header = Buffer.alloc(16);
header.write("PK81", 0, "ascii");
header.writeUInt32LE(records.length, 4);

const chunks = [header];
for (const rec of records) {
  const rh = Buffer.alloc(8);
  rh.writeUInt8(rec.kind, 0);
  rh.writeUInt8(rec.sub, 1);
  rh.writeUInt16LE(0, 2);
  rh.writeUInt32LE(rec.payload.length, 4);
  chunks.push(rh, rec.payload);
}

const outBuf = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, outBuf);
console.log(`Generated ${OUT_PATH}: ${outBuf.length} bytes, ${records.length} records (400 valid + 40 malformed)`);
