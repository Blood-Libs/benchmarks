#!/usr/bin/env node
// Deterministic fixture generator for 107-openpgp-wire benchmark (RFC 4880 / RFC 9580).
// Produces ~140 KiB of length-prefixed (u32 LE) ASCII-Armored OpenPGP PUBLIC KEY BLOCK
// and MESSAGE blocks with mathematically valid Ed25519Legacy, ECDSA P-256, RSA-2048,
// and ECDH Curve25519Legacy keys, v4 signatures rich in hashed/unhashed subpackets,
// One-Pass Signatures, Literal Data packets, and exact CRC-24 checksums.
//
// Zero Math.random(), zero wall-clock reads — 100% byte-identical across runs.

import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x10709580);

function rngBytes(len) {
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    out[i] = rng() & 0xff;
  }
  return out;
}

// OpenPGP CRC-24 (RFC 4880 §6.1 / RFC 9580 §6.1.1).
const CRC24_POLY = 0x1864cfb;
const CRC24_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i << 16;
  for (let b = 0; b < 8; b++) {
    c <<= 1;
    if (c & 0x1000000) c ^= CRC24_POLY;
  }
  CRC24_TABLE[i] = c & 0xffffff;
}

function crc24(buf) {
  let crc = 0xb704ce;
  for (let i = 0; i < buf.length; i++) {
    crc = ((crc << 8) ^ CRC24_TABLE[((crc >> 16) ^ buf[i]) & 0xff]) & 0xffffff;
  }
  return crc;
}

function encodeArmor(label, headers, bodyBuf) {
  const b64 = bodyBuf.toString('base64');
  const lines = [`-----BEGIN ${label}-----`];
  for (const [k, v] of headers) {
    lines.push(`${k}: ${v}`);
  }
  lines.push('');
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64));
  }
  const c = crc24(bodyBuf);
  const crcBuf = Buffer.from([(c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff]);
  lines.push('=' + crcBuf.toString('base64'));
  lines.push(`-----END ${label}-----`);
  return Buffer.from(lines.join('\n') + '\n', 'utf8');
}

// Canonical MPI encoding (strips leading zeros, exact MSB bit_length).
function encodeMpi(raw) {
  let start = 0;
  while (start < raw.length && raw[start] === 0) start++;
  if (start === raw.length) {
    return Buffer.from([0, 0]);
  }
  const trimmed = raw.subarray(start);
  const first = trimmed[0];
  let topBits = 0;
  for (let x = first; x > 0; x >>= 1) topBits++;
  const bits = (trimmed.length - 1) * 8 + topBits;
  const hdr = Buffer.alloc(2);
  hdr.writeUInt16BE(bits, 0);
  return Buffer.concat([hdr, trimmed]);
}

function encodePacketNew(tag, body) {
  const len = body.length;
  let hdr;
  if (len < 192) {
    hdr = Buffer.from([0xc0 | tag, len]);
  } else if (len < 8384) {
    const adj = len - 192;
    hdr = Buffer.from([0xc0 | tag, (adj >> 8) + 192, adj & 0xff]);
  } else {
    hdr = Buffer.alloc(6);
    hdr[0] = 0xc0 | tag;
    hdr[1] = 255;
    hdr.writeUInt32BE(len, 2);
  }
  return Buffer.concat([hdr, body]);
}

function encodePacketOld(tag, body) {
  const len = body.length;
  let hdr;
  if (len < 256) {
    hdr = Buffer.from([0x80 | (tag << 2), len]);
  } else if (len < 65536) {
    hdr = Buffer.alloc(3);
    hdr[0] = 0x81 | (tag << 2);
    hdr.writeUInt16BE(len, 1);
  } else {
    hdr = Buffer.alloc(5);
    hdr[0] = 0x82 | (tag << 2);
    hdr.writeUInt32BE(len, 1);
  }
  return Buffer.concat([hdr, body]);
}

function encodeSubpacket(typeByte, body) {
  const total = 1 + body.length;
  let lenBuf;
  if (total < 192) {
    lenBuf = Buffer.from([total]);
  } else if (total <= 16319) {
    const adj = total - 192;
    lenBuf = Buffer.from([(adj >> 8) + 192, adj & 0xff]);
  } else {
    lenBuf = Buffer.alloc(5);
    lenBuf[0] = 255;
    lenBuf.writeUInt32BE(total, 1);
  }
  return Buffer.concat([lenBuf, Buffer.from([typeByte]), body]);
}

function u32be(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}

function u16be(v) {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v & 0xffff, 0);
  return b;
}

function notationSubpacket(readable, name, value) {
  const nb = Buffer.from(name, 'utf8');
  const vb = Buffer.from(value, 'utf8');
  const body = Buffer.concat([
    Buffer.from([readable ? 0x80 : 0x00, 0, 0, 0]),
    u16be(nb.length),
    u16be(vb.length),
    nb,
    vb,
  ]);
  return encodeSubpacket(20, body);
}

// Deterministic genuine cryptographic public keys accepted by ed25519-dalek, p256, x25519-dalek, rsa:
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
// SEC1 ECPrivateKey for prime256v1 (OID 1.2.840.10045.3.1.7) with 32-byte private key scalar:
// 30 31 02 01 01 04 20 <32-byte scalar> a0 0a 06 08 2a 86 48 ce 3d 03 01 07
const P256_SEC1_PREFIX = Buffer.from('30310201010420', 'hex');
const P256_SEC1_SUFFIX = Buffer.from('a00a06082a8648ce3d030107', 'hex');

function deriveEd25519Pub(seed32) {
  const priv = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed32]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(priv).export({ format: 'der', type: 'spki' });
  return spki.subarray(spki.length - 32);
}

function deriveX25519Pub(seed32) {
  const priv = createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, seed32]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(priv).export({ format: 'der', type: 'spki' });
  return spki.subarray(spki.length - 32);
}

function deriveP256UncompressedPub(seed32) {
  // Clamp scalar into [1, n-1] by clearing top byte to <= 0x7f and setting bit 0.
  const scalar = Buffer.from(seed32);
  scalar[0] &= 0x7f;
  scalar[31] |= 0x01;
  const priv = createPrivateKey({
    key: Buffer.concat([P256_SEC1_PREFIX, scalar, P256_SEC1_SUFFIX]),
    format: 'der',
    type: 'sec1',
  });
  const spki = createPublicKey(priv).export({ format: 'der', type: 'spki' });
  const point = spki.subarray(spki.length - 65);
  if (point[0] !== 0x04) throw new Error('expected uncompressed P-256 SEC1 point');
  return point;
}

const OID_ED25519_LEGACY = Buffer.from([0x2b, 0x06, 0x01, 0x04, 0x01, 0xda, 0x47, 0x0f, 0x01]);
const OID_CURVE25519_LEGACY = Buffer.from([0x2b, 0x06, 0x01, 0x04, 0x01, 0x97, 0x55, 0x01, 0x05, 0x01]);
const OID_NIST_P256 = Buffer.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]);

function v4Fingerprint(pubBody) {
  const hdr = Buffer.from([0x99, (pubBody.length >> 8) & 0xff, pubBody.length & 0xff]);
  return createHash('sha1').update(hdr).update(pubBody).digest();
}

function makePrimaryKeyBody(kind, created) {
  if (kind === 0) {
    // EdDSALegacy (alg 22)
    const pub = deriveEd25519Pub(rngBytes(32));
    const q = encodeMpi(Buffer.concat([Buffer.from([0x40]), pub]));
    return {
      alg: 22,
      body: Buffer.concat([Buffer.from([4]), u32be(created), Buffer.from([22, OID_ED25519_LEGACY.length]), OID_ED25519_LEGACY, q]),
    };
  }
  if (kind === 1) {
    // ECDSA NIST P-256 (alg 19)
    const pt = deriveP256UncompressedPub(rngBytes(32));
    const q = encodeMpi(pt);
    return {
      alg: 19,
      body: Buffer.concat([Buffer.from([4]), u32be(created), Buffer.from([19, OID_NIST_P256.length]), OID_NIST_P256, q]),
    };
  }
  // RSA-2048 (alg 1): odd 2048-bit modulus with MSB=1, e=65537.
  const mod = rngBytes(256);
  mod[0] |= 0x80;
  mod[255] |= 0x01;
  const nMpi = encodeMpi(mod);
  const eMpi = encodeMpi(Buffer.from([0x01, 0x00, 0x01]));
  return {
    alg: 1,
    body: Buffer.concat([Buffer.from([4]), u32be(created), Buffer.from([1]), nMpi, eMpi]),
  };
}

function makeEcdhSubkeyBody(created) {
  const pub = deriveX25519Pub(rngBytes(32));
  const q = encodeMpi(Buffer.concat([Buffer.from([0x40]), pub]));
  const kdf = Buffer.from([0x03, 0x01, 0x08, 0x07]); // SHA-256, AES-128
  return Buffer.concat([
    Buffer.from([4]),
    u32be(created),
    Buffer.from([18, OID_CURVE25519_LEGACY.length]),
    OID_CURVE25519_LEGACY,
    q,
    kdf,
  ]);
}

function makeSigV4Body(sigType, pubAlg, hashAlg, hashedSubs, unhashedSubs) {
  const hashed = Buffer.concat(hashedSubs);
  const unhashed = Buffer.concat(unhashedSubs);
  const hp = rngBytes(2);
  let sigData;
  if (pubAlg === 1) {
    const s = rngBytes(256);
    s[0] |= 0x80;
    sigData = encodeMpi(s);
  } else {
    const r = rngBytes(32);
    const s = rngBytes(32);
    r[0] |= 0x80;
    s[0] |= 0x80;
    sigData = Buffer.concat([encodeMpi(r), encodeMpi(s)]);
  }
  return Buffer.concat([
    Buffer.from([4, sigType, pubAlg, hashAlg]),
    u16be(hashed.length),
    hashed,
    u16be(unhashed.length),
    unhashed,
    hp,
    sigData,
  ]);
}

// Build 45 Public Key Blocks + 45 Signed Message Blocks.
const blocks = [];
const keyInfos = [];
const baseTime = 1704067200; // 2024-01-01T00:00:00Z

for (let i = 0; i < 45; i++) {
  const kind = i % 3; // 0=EdDSALegacy, 1=ECDSA P-256, 2=RSA-2048
  const created = baseTime + i * 3600;
  const { alg, body: pkBody } = makePrimaryKeyBody(kind, created);
  const fp = v4Fingerprint(pkBody);
  const kid = fp.subarray(12, 20);
  keyInfos.push({ alg, fp, kid });

  const useOld = (i % 2) === 0;
  const wrap = useOld ? encodePacketOld : encodePacketNew;

  const fpSub = encodeSubpacket(33, Buffer.concat([Buffer.from([4]), fp]));
  const kidSub = encodeSubpacket(16, kid);
  const prefSym = encodeSubpacket(11, Buffer.from([9, 8, 7])); // AES256, AES192, AES128
  const prefHash = encodeSubpacket(21, Buffer.from([10, 9, 8])); // SHA512, SHA384, SHA256
  const prefComp = encodeSubpacket(22, Buffer.from([2, 1, 0])); // ZLIB, ZIP, Uncompressed
  const featSub = encodeSubpacket(30, Buffer.from([0x01])); // SEIPD v1

  const directSig = makeSigV4Body(
    0x1f, // DirectKey
    alg,
    8, // SHA-256
    [
      encodeSubpacket(2, u32be(created)),
      encodeSubpacket(9, u32be(63072000)), // 2 years
      encodeSubpacket(27, Buffer.from([0x03])), // certify + sign
      featSub,
      prefSym,
      prefHash,
      prefComp,
      fpSub,
      notationSubpacket(true, 'issuer@bench.blood', `cert-${String(i).padStart(2, '0')}`),
    ],
    [kidSub],
  );

  const uid1 = Buffer.from(`Operator ${String(i).padStart(2, '0')} <op${i}@blood-bench.invalid>`, 'utf8');
  const uid1Sig = makeSigV4Body(
    0x13, // CertPositive
    alg,
    8,
    [
      encodeSubpacket(2, u32be(created + 1)),
      encodeSubpacket(25, Buffer.from([1])), // PrimaryUserId
      encodeSubpacket(27, Buffer.from([0x03])),
      prefSym,
      prefHash,
      prefComp,
      featSub,
      fpSub,
      notationSubpacket(true, 'role@bench.blood', 'primary'),
    ],
    [kidSub],
  );

  const uid2 = Buffer.from(`Backup ${String(i).padStart(2, '0')} <alt${i}@blood-bench.invalid>`, 'utf8');
  const uid2Sig = makeSigV4Body(
    0x13,
    alg,
    8,
    [
      encodeSubpacket(2, u32be(created + 2)),
      encodeSubpacket(25, Buffer.from([0])),
      encodeSubpacket(27, Buffer.from([0x03])),
      fpSub,
    ],
    [kidSub],
  );

  const subBody = makeEcdhSubkeyBody(created + 10);
  const subSig = makeSigV4Body(
    0x18, // SubkeyBinding
    alg,
    8,
    [
      encodeSubpacket(2, u32be(created + 10)),
      encodeSubpacket(9, u32be(31536000)),
      encodeSubpacket(27, Buffer.from([0x0c])), // encrypt comms + storage
      fpSub,
    ],
    [kidSub],
  );

  const certWire = Buffer.concat([
    wrap(6, pkBody),
    wrap(2, directSig),
    wrap(13, uid1),
    wrap(2, uid1Sig),
    wrap(13, uid2),
    wrap(2, uid2Sig),
    wrap(14, subBody),
    wrap(2, subSig),
  ]);

  const armored = encodeArmor(
    'PGP PUBLIC KEY BLOCK',
    [
      ['Version', 'OpenPGP-Wire-Bench 1.0'],
      ['Comment', `cert-${String(i).padStart(2, '0')}`],
    ],
    certWire,
  );
  blocks.push(armored);
}

for (let i = 0; i < 45; i++) {
  const { alg, fp, kid } = keyInfos[i];
  const ts = baseTime + 100000 + i * 600;

  // One-Pass Signature v3 (Tag 4)
  const opsBody = Buffer.concat([
    Buffer.from([3, 0x00, 8, alg]), // v3, Binary, SHA-256, pub_alg
    kid,
    Buffer.from([1]), // last = 1 (not nested)
  ]);

  // Literal Data (Tag 11, Binary)
  const fname = Buffer.from(`artifact-${String(i).padStart(2, '0')}.bin`, 'utf8');
  const payloadLen = 512 + ((i * 73) % 512);
  const payload = rngBytes(payloadLen);
  const litBody = Buffer.concat([
    Buffer.from([0x62, fname.length]), // 'b'
    fname,
    u32be(ts),
    payload,
  ]);

  // Signature v4 (Tag 2)
  const fpSub = encodeSubpacket(33, Buffer.concat([Buffer.from([4]), fp]));
  const kidSub = encodeSubpacket(16, kid);
  const sigBody = makeSigV4Body(
    0x00, // Binary
    alg,
    8,
    [
      encodeSubpacket(2, u32be(ts)),
      fpSub,
      notationSubpacket(true, 'artifact@bench.blood', `msg-${String(i).padStart(2, '0')}`),
    ],
    [kidSub],
  );

  const msgWire = Buffer.concat([
    encodePacketNew(4, opsBody),
    encodePacketNew(11, litBody),
    encodePacketNew(2, sigBody),
  ]);

  const armored = encodeArmor(
    'PGP MESSAGE',
    [['Version', 'OpenPGP-Wire-Bench 1.0']],
    msgWire,
  );
  blocks.push(armored);
}

// Frame all armored blocks as [len: u32 LE][bytes: len].
const parts = [];
for (const blk of blocks) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(blk.length, 0);
  parts.push(lenBuf, blk);
}
const fixture = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash('sha256').update(fixture).digest('hex');
console.log(`wrote ${OUT_PATH}: ${fixture.length} bytes (${blocks.length} blocks), sha256=${sha256}`);
