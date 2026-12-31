#!/usr/bin/env node
// Deterministic fixture generator + independent pure-JS DER & FNV-1a oracle
// for `_bench/296-asn1-der/fixture.bin`.
// Zero randomness from wall-clock / Math.random(); 100% bit-reproducible.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG
// ---------------------------------------------------------------------------
function makeRng(seed) {
  let a = seed >>> 0;
  return function nextU32() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit BigInt Helpers (identical to Blood & Rust kernels)
// ---------------------------------------------------------------------------
const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, bytes) {
  let h = h0;
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldLenBytes(h, bytes) {
  return foldBytes(mix(h, BigInt(bytes.length)), bytes);
}

// ---------------------------------------------------------------------------
// Independent Pure-JS Canonical DER Encoder Primitives
// ---------------------------------------------------------------------------
function encodeLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  if (len <= 0xff) return Buffer.from([0x81, len]);
  if (len <= 0xffff) return Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
  if (len <= 0xffffff) {
    return Buffer.from([0x83, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
  }
  return Buffer.from([
    0x84,
    (len >>> 24) & 0xff,
    (len >>> 16) & 0xff,
    (len >>> 8) & 0xff,
    len & 0xff,
  ]);
}

function encodeTag(clsBits, constructed, num) {
  const lead = clsBits | (constructed ? 0x20 : 0x00);
  if (num < 31) return Buffer.from([lead | num]);
  const bytes = [];
  let v = num >>> 0;
  while (v > 0) {
    bytes.push(v & 0x7f);
    v >>>= 7;
  }
  bytes.reverse();
  const out = [lead | 0x1f];
  for (let i = 0; i < bytes.length; i++) {
    out.push(i + 1 < bytes.length ? bytes[i] | 0x80 : bytes[i]);
  }
  return Buffer.from(out);
}

function derTlv(tagBuf, body) {
  return Buffer.concat([tagBuf, encodeLength(body.length), body]);
}

function derSeq(parts) {
  return derTlv(Buffer.from([0x30]), Buffer.concat(parts));
}

function derSetOf(parts) {
  const sorted = [...parts].sort((a, b) => Buffer.compare(a, b));
  return derTlv(Buffer.from([0x31]), Buffer.concat(sorted));
}

function derCtxExplicit(num, innerTlv) {
  return derTlv(encodeTag(0x80, true, num), innerTlv);
}

function derCtxImplicit(num, constructed, body) {
  return derTlv(encodeTag(0x80, constructed, num), body);
}

function derBool(v) {
  return Buffer.from([0x01, 0x01, v ? 0xff : 0x00]);
}

function derNull() {
  return Buffer.from([0x05, 0x00]);
}

function derUintFromBytes(mag) {
  // Strip leading 0x00 except keep single [0x00] for zero
  let s = 0;
  while (s + 1 < mag.length && mag[s] === 0) s++;
  const trimmed = mag.subarray(s);
  const body = trimmed[0] >= 0x80 ? Buffer.concat([Buffer.from([0x00]), trimmed]) : trimmed;
  return { tlv: derTlv(Buffer.from([0x02]), body), mag: trimmed };
}

function derIntBigInt(valBig) {
  let v = BigInt(valBig);
  if (v === 0n) return derTlv(Buffer.from([0x02]), Buffer.from([0x00]));
  const bytes = [];
  if (v > 0n) {
    while (v > 0n) {
      bytes.push(Number(v & 0xffn));
      v >>= 8n;
    }
    bytes.reverse();
    if (bytes[0] >= 0x80) bytes.unshift(0x00);
  } else {
    // Two's complement minimal representation
    let nbytes = 1;
    while (true) {
      const minVal = -(1n << BigInt(nbytes * 8 - 1));
      if (v >= minVal) break;
      nbytes++;
    }
    const mod = 1n << BigInt(nbytes * 8);
    let u = mod + v;
    for (let i = 0; i < nbytes; i++) {
      bytes.push(Number(u & 0xffn));
      u >>= 8n;
    }
    bytes.reverse();
  }
  return derTlv(Buffer.from([0x02]), Buffer.from(bytes));
}

function derBitString(unusedBits, rawBytes) {
  const body = Buffer.concat([Buffer.from([unusedBits]), rawBytes]);
  return derTlv(Buffer.from([0x03]), body);
}

function derOctetString(rawBytes) {
  return derTlv(Buffer.from([0x04]), rawBytes);
}

function encodeBase128(val) {
  let v = BigInt(val);
  if (v < 128n) return [Number(v)];
  const parts = [];
  while (v > 0n) {
    parts.push(Number(v & 0x7fn));
    v >>= 7n;
  }
  parts.reverse();
  for (let i = 0; i < parts.length - 1; i++) parts[i] |= 0x80;
  return parts;
}

function derOid(dotted) {
  const arcs = dotted.split(".").map((s) => BigInt(s));
  const out = [...encodeBase128(arcs[0] * 40n + arcs[1])];
  for (let i = 2; i < arcs.length; i++) {
    out.push(...encodeBase128(arcs[i]));
  }
  const val = Buffer.from(out);
  return { tlv: derTlv(Buffer.from([0x06]), val), bytes: val };
}

function derUtf8(str) {
  const bytes = Buffer.from(str, "utf8");
  return { tlv: derTlv(Buffer.from([0x0c]), bytes), bytes };
}

function derPrintable(str) {
  const bytes = Buffer.from(str, "ascii");
  return { tlv: derTlv(Buffer.from([0x13]), bytes), bytes };
}

function derIa5(str) {
  const bytes = Buffer.from(str, "ascii");
  return { tlv: derTlv(Buffer.from([0x16]), bytes), bytes };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function pad4(n) {
  return String(n).padStart(4, "0");
}

function derUtcTime(y, m, d, H, M, S) {
  const yy = y % 100;
  const s = `${pad2(yy)}${pad2(m)}${pad2(d)}${pad2(H)}${pad2(M)}${pad2(S)}Z`;
  const unix = BigInt(Math.floor(Date.UTC(y, m - 1, d, H, M, S) / 1000));
  return { tlv: derTlv(Buffer.from([0x17]), Buffer.from(s, "ascii")), unix };
}

function derGenTime(y, m, d, H, M, S) {
  const s = `${pad4(y)}${pad2(m)}${pad2(d)}${pad2(H)}${pad2(M)}${pad2(S)}Z`;
  const unix = BigInt(Math.floor(Date.UTC(y, m - 1, d, H, M, S) / 1000));
  return { tlv: derTlv(Buffer.from([0x18]), Buffer.from(s, "ascii")), unix };
}

// ---------------------------------------------------------------------------
// Constants & OIDs
// ---------------------------------------------------------------------------
const OIDS = {
  sha256WithRSA: derOid("1.2.840.113549.1.1.11"),
  ecdsaWithSHA256: derOid("1.2.840.10045.4.3.2"),
  ecdsaWithSHA384: derOid("1.2.840.10045.4.3.3"),
  rsaEncryption: derOid("1.2.840.113549.1.1.1"),
  ecPublicKey: derOid("1.2.840.10045.2.1"),
  prime256v1: derOid("1.2.840.10045.3.1.7"),
  secp384r1: derOid("1.3.132.0.34"),
  ed25519: derOid("1.3.101.112"),
  x25519: derOid("1.3.101.110"),
  cn: derOid("2.5.4.3"),
  country: derOid("2.5.4.6"),
  org: derOid("2.5.4.10"),
  ou: derOid("2.5.4.11"),
  basicConstraints: derOid("2.5.29.19"),
  keyUsage: derOid("2.5.29.15"),
  san: derOid("2.5.29.17"),
  friendlyName: derOid("1.2.840.113549.1.9.20"),
  localKeyId: derOid("1.2.840.113549.1.9.21"),
};

function randomBytes(rng, len) {
  const b = Buffer.alloc(len);
  for (let i = 0; i < len; i++) b[i] = rng() & 0xff;
  return b;
}

const PRINTABLE_ORGS = [
  "Blood Libs Root CA",
  "NerdCrypto Trust Services",
  "Example PKI Authority",
  "Global Zero-Alloc Certs Inc.",
  "Open Standards Root - G2",
];

const UTF8_CNS = [
  "api.example.com",
  "cert-node-São-Paulo",
  "gateway-München-01",
  "edge.tokyo-東京.test",
  "svc-zero-alloc.local",
];

const COUNTRIES = ["US", "BR", "DE", "JP", "GB"];

// ---------------------------------------------------------------------------
// Record Builders + Oracle Checksum Folding
// ---------------------------------------------------------------------------

function buildKind0(rng, idx) {
  const sub = idx % 4;
  const version = 2; // X.509 v3
  const serLen = 16 + (rng() % 5); // 16..=20 bytes
  const serRaw = randomBytes(rng, serLen);
  if (idx % 2 === 0) serRaw[0] |= 0x80; // force leading 0x00 DER sign byte on half
  else serRaw[0] = (serRaw[0] & 0x7f) | 0x01;
  const serial = derUintFromBytes(serRaw);

  const sigAlg = idx % 2 === 0 ? OIDS.sha256WithRSA : OIDS.ecdsaWithSHA256;

  // Issuer: SEQUENCE { SET { ATV(C), ATV(O) } } (2-element multi-valued RDN sorted canonically!)
  const issC = derPrintable(COUNTRIES[idx % COUNTRIES.length]);
  const issO = derPrintable(`${PRINTABLE_ORGS[idx % PRINTABLE_ORGS.length]} ${idx}`);
  const issAtv1 = {
    tlv: derSeq([OIDS.country.tlv, issC.tlv]),
    oid: OIDS.country.bytes,
    val: issC.bytes,
  };
  const issAtv2 = {
    tlv: derSeq([OIDS.org.tlv, issO.tlv]),
    oid: OIDS.org.bytes,
    val: issO.bytes,
  };
  const issItems = [issAtv1, issAtv2].sort((a, b) => Buffer.compare(a.tlv, b.tlv));
  const issSet = derTlv(Buffer.from([0x31]), Buffer.concat(issItems.map((x) => x.tlv)));
  const issuerSeq = derSeq([issSet]);

  // Validity: notBefore UTCTime (1995..=2045), notAfter GeneralizedTime (2050..=2095)
  const y0 = 1995 + (idx % 50);
  const m0 = 1 + (idx % 12);
  const d0 = 1 + (idx % 28);
  const notBefore = derUtcTime(y0, m0, d0, idx % 24, (idx * 7) % 60, (idx * 13) % 60);
  const y1 = 2050 + (idx % 45);
  const notAfter = derGenTime(y1, m0, d0, (idx + 3) % 24, (idx * 11) % 60, (idx * 17) % 60);
  const validitySeq = derSeq([notBefore.tlv, notAfter.tlv]);

  // Subject: SEQUENCE { SET { ATV(OU), ATV(CN) } } (sorted canonically!)
  const subjOu = derPrintable(`Platform-Unit-${idx}`);
  const subjCn = derUtf8(`${UTF8_CNS[idx % UTF8_CNS.length]}-${idx}`);
  const subAtv1 = {
    tlv: derSeq([OIDS.ou.tlv, subjOu.tlv]),
    oid: OIDS.ou.bytes,
    val: subjOu.bytes,
  };
  const subAtv2 = {
    tlv: derSeq([OIDS.cn.tlv, subjCn.tlv]),
    oid: OIDS.cn.bytes,
    val: subjCn.bytes,
  };
  const subItems = [subAtv1, subAtv2].sort((a, b) => Buffer.compare(a.tlv, b.tlv));
  const subSet = derTlv(Buffer.from([0x31]), Buffer.concat(subItems.map((x) => x.tlv)));
  const subjectSeq = derSeq([subSet]);

  // SPKI
  const pkAlg = idx % 2 === 0 ? OIDS.ecPublicKey : OIDS.rsaEncryption;
  const curveOid = idx % 2 === 0 ? OIDS.prime256v1 : OIDS.secp384r1;
  const pkLen = idx % 2 === 0 ? 65 : 97;
  const pkRaw = randomBytes(rng, pkLen);
  pkRaw[0] = 0x04;
  const spkiSeq = derSeq([derSeq([pkAlg.tlv, curveOid.tlv]), derBitString(0, pkRaw)]);

  // Extensions [3] EXPLICIT SEQUENCE
  const e1Crit = (idx & 1) === 0;
  const isCa = (idx % 3) === 0;
  const pathLen = idx % 5;
  const bcInner = derSeq([derBool(isCa), derIntBigInt(BigInt(pathLen))]);
  const ext1 = derSeq([OIDS.basicConstraints.tlv, derBool(e1Crit), derOctetString(bcInner)]);

  const kuUnused = 1 + (idx % 7); // 1..=7
  const kuByte = ((rng() & 0xff) & (~((1 << kuUnused) - 1) & 0xff)) || (0x80);
  const kuRaw = Buffer.from([kuByte]);
  const ext2 = derSeq([OIDS.keyUsage.tlv, derBitString(kuUnused, kuRaw)]);

  const dnsStr = `host-${idx}.cluster-${idx % 16}.example.org`;
  const dnsBytes = Buffer.from(dnsStr, "ascii");
  const ext3 = derSeq([OIDS.san.tlv, derCtxImplicit(2, false, dnsBytes)]);

  const extsWrapped = derCtxExplicit(3, derSeq([ext1, ext2, ext3]));

  const tbs = derSeq([
    derCtxExplicit(0, derIntBigInt(BigInt(version))),
    serial.tlv,
    derSeq([sigAlg.tlv, derNull()]),
    issuerSeq,
    validitySeq,
    subjectSeq,
    spkiSeq,
    extsWrapped,
  ]);

  const sigLen = 64 + (idx % 3) * 32; // 64, 96, or 128 bytes
  const sigRaw = randomBytes(rng, sigLen);
  const certDer = derSeq([tbs, derSeq([sigAlg.tlv]), derBitString(0, sigRaw)]);

  // Oracle FNV-1a fold (exact mirror of kernel.blood & kernel.rs)
  let fold = (h) => {
    h = mix(h, 0n);
    h = mix(h, BigInt(sub));
    h = mix(h, BigInt(version));
    h = foldLenBytes(h, serial.mag);
    h = foldLenBytes(h, sigAlg.bytes);
    for (const item of issItems) {
      h = foldLenBytes(h, item.oid);
      h = foldLenBytes(h, item.val);
    }
    h = mix(h, notBefore.unix);
    h = mix(h, notAfter.unix);
    for (const item of subItems) {
      h = foldLenBytes(h, item.oid);
      h = foldLenBytes(h, item.val);
    }
    h = foldLenBytes(h, pkAlg.bytes);
    h = foldLenBytes(h, curveOid.bytes);
    h = mix(h, 0n);
    h = foldLenBytes(h, pkRaw);
    // Ext 1
    h = foldLenBytes(h, OIDS.basicConstraints.bytes);
    h = mix(h, e1Crit ? 1n : 0n);
    h = mix(h, isCa ? 1n : 0n);
    h = mix(h, BigInt(pathLen));
    // Ext 2
    h = foldLenBytes(h, OIDS.keyUsage.bytes);
    h = mix(h, BigInt(kuUnused));
    h = mix(h, BigInt(8 - kuUnused));
    h = foldLenBytes(h, kuRaw);
    // Ext 3
    h = foldLenBytes(h, OIDS.san.bytes);
    h = foldLenBytes(h, dnsBytes);
    // Outer sig
    h = foldLenBytes(h, sigAlg.bytes);
    h = mix(h, 0n);
    h = foldLenBytes(h, sigRaw);
    // Round-trip re-encoded length
    h = mix(h, BigInt(certDer.length));
    return h;
  };

  return { kind: 0, sub, payload: certDer, fold };
}

function buildKind1(rng, idx) {
  const hasParamOid = (idx & 1) === 1;
  const sub = hasParamOid ? 1 : 0;
  const version = 1; // PKCS#8 v2 (RFC 5958)
  const algOid = hasParamOid ? OIDS.ecPublicKey : (idx % 4 === 0 ? OIDS.ed25519 : OIDS.x25519);
  const paramOid = idx % 4 === 1 ? OIDS.prime256v1 : OIDS.secp384r1;
  const algSeq = hasParamOid
    ? derSeq([algOid.tlv, paramOid.tlv])
    : derSeq([algOid.tlv, derNull()]);

  // Private key OCTET STRING: 32..=270 bytes (crosses 0x81 and 0x82 DER lengths!)
  const keyLen = 32 + ((idx * 37) % 240);
  const keyRaw = randomBytes(rng, keyLen);

  // Attributes [0] IMPLICIT SET OF (2 canonical elements sorted by Buffer.compare)
  const v1 = derUtf8(`key-slot-${idx}-αβγ`);
  const v2 = derUtf8(`vault-${idx % 32}-prod`);
  const a1 = { tlv: derSeq([OIDS.friendlyName.tlv, v1.tlv]), oid: OIDS.friendlyName.bytes, val: v1.bytes };
  const a2 = { tlv: derSeq([OIDS.localKeyId.tlv, v2.tlv]), oid: OIDS.localKeyId.bytes, val: v2.bytes };
  const attrs = [a1, a2].sort((x, y) => Buffer.compare(x.tlv, y.tlv));
  const attrsBody = Buffer.concat(attrs.map((x) => x.tlv));
  const attrsCtx = derCtxImplicit(0, true, attrsBody);

  // Public key [1] IMPLICIT BIT STRING (RFC 8410)
  const pubLen = hasParamOid ? 65 : 32;
  const pubRaw = randomBytes(rng, pubLen);
  const pubCtx = derCtxImplicit(1, false, Buffer.concat([Buffer.from([0x00]), pubRaw]));

  const pkcs8Der = derSeq([
    derIntBigInt(BigInt(version)),
    algSeq,
    derOctetString(keyRaw),
    attrsCtx,
    pubCtx,
  ]);

  let fold = (h) => {
    h = mix(h, 1n);
    h = mix(h, BigInt(sub));
    h = mix(h, BigInt(version));
    h = foldLenBytes(h, algOid.bytes);
    if (hasParamOid) {
      h = foldLenBytes(h, paramOid.bytes);
    } else {
      h = mix(h, 0x05n);
    }
    h = foldLenBytes(h, keyRaw);
    for (const a of attrs) {
      h = foldLenBytes(h, a.oid);
      h = foldLenBytes(h, a.val);
    }
    h = mix(h, 0n);
    h = foldLenBytes(h, pubRaw);
    h = mix(h, BigInt(pkcs8Der.length));
    return h;
  };

  return { kind: 1, sub, payload: pkcs8Der, fold };
}

function buildKind2(rng, idx) {
  const numRev = 3 + (idx % 4); // 3..=6 revoked certs
  const sub = numRev;
  const version = idx % 2 === 0 ? 1n : -129n; // also exercises negative signed i64!
  const sigAlg = idx % 2 === 0 ? OIDS.ecdsaWithSHA384 : OIDS.sha256WithRSA;

  const y0 = 2020 + (idx % 25);
  const m0 = 1 + (idx % 12);
  const d0 = 1 + (idx % 28);
  const thisUpd = derUtcTime(y0, m0, d0, 8, 30, 0);
  const nextUpd = derGenTime(y0 + 1, m0, d0, 8, 30, 0);

  const revEntries = [];
  const revTlvs = [];
  const signedReasons = [0n, 1n, 4n, 5n, -1n, -128n, -32768n, 100000n];
  for (let k = 0; k < numRev; k++) {
    const slen = 8 + ((idx + k) % 10);
    const sraw = randomBytes(rng, slen);
    sraw[0] = (k & 1) === 0 ? (sraw[0] | 0x80) : ((sraw[0] & 0x7f) | 0x01);
    const ser = derUintFromBytes(sraw);
    const rtime = derUtcTime(2020 + ((idx + k) % 25), 1 + ((idx + k) % 12), 1 + ((idx + k * 3) % 28), 12, k * 5, 15);
    const reason = signedReasons[(idx + k) % signedReasons.length];
    const comment = derIa5(`revoked#${idx}:${k}@crl.local`);
    revEntries.push({ mag: ser.mag, unix: rtime.unix, reason, comment: comment.bytes });
    revTlvs.push(derSeq([ser.tlv, rtime.tlv, derIntBigInt(reason), comment.tlv]));
  }

  const crlNum = BigInt(1000 + idx * 97);
  const deltaBase = idx % 2 === 0 ? BigInt(-1_000_000 - idx * 33) : BigInt(1_000_000 + idx * 33);
  const issuerTag = derUtf8(`crl-issuer-tag-${idx}-✓`);
  // High-tag-number form: CONTEXT-SPECIFIC [35] EXPLICIT (0xBF 0x23)
  const highTagExt = derCtxExplicit(35, issuerTag.tlv);
  const crlExts = derCtxExplicit(0, derSeq([
    derIntBigInt(crlNum),
    derIntBigInt(deltaBase),
    highTagExt,
  ]));

  const crlDer = derSeq([
    derIntBigInt(version),
    derSeq([sigAlg.tlv, derNull()]),
    thisUpd.tlv,
    nextUpd.tlv,
    derSeq(revTlvs),
    crlExts,
  ]);

  let fold = (h) => {
    h = mix(h, 2n);
    h = mix(h, BigInt(sub));
    h = mix(h, BigInt.asUintN(64, version));
    h = foldLenBytes(h, sigAlg.bytes);
    h = mix(h, thisUpd.unix);
    h = mix(h, nextUpd.unix);
    h = mix(h, BigInt(numRev));
    for (const e of revEntries) {
      h = foldLenBytes(h, e.mag);
      h = mix(h, e.unix);
      h = mix(h, BigInt.asUintN(64, e.reason));
      h = foldLenBytes(h, e.comment);
    }
    h = mix(h, crlNum);
    h = mix(h, BigInt.asUintN(64, deltaBase));
    h = foldLenBytes(h, issuerTag.bytes);
    h = mix(h, BigInt(crlDer.length));
    return h;
  };

  return { kind: 2, sub, payload: crlDer, fold };
}

function buildKind3(idx) {
  const sub = idx % 10;
  let payload;
  const v = (idx % 120) + 1;
  switch (sub) {
    case 0: // Indefinite length (0x80)
      payload = Buffer.from([0x30, 0x80, 0x02, 0x01, v, 0x00, 0x00]);
      break;
    case 1: // Non-minimal long-form length (0x81 0x03)
      payload = Buffer.from([0x30, 0x81, 0x03, 0x02, 0x01, v]);
      break;
    case 2: // Non-canonical BOOLEAN (not 0x00 or 0xFF, or wrong length)
      if (idx % 3 === 0) payload = Buffer.from([0x01, 0x01, 0x01 + (idx % 0xfe)]);
      else if (idx % 3 === 1) payload = Buffer.from([0x01, 0x00]);
      else payload = Buffer.from([0x01, 0x02, 0x00, 0x00]);
      break;
    case 3: // Non-canonical INTEGER (empty, redundant 0x00, redundant 0xFF)
      if (idx % 3 === 0) payload = Buffer.from([0x02, 0x00]);
      else if (idx % 3 === 1) payload = Buffer.from([0x02, 0x02, 0x00, v & 0x7f]);
      else payload = Buffer.from([0x02, 0x02, 0xff, 0x80 | (v & 0x7f)]);
      break;
    case 4: // Malformed BIT STRING (empty, unused>0 on empty, unused>=8)
      if (idx % 3 === 0) payload = Buffer.from([0x03, 0x00]);
      else if (idx % 3 === 1) payload = Buffer.from([0x03, 0x01, 1 + (idx % 7)]);
      else payload = Buffer.from([0x03, 0x02, 8 + (idx % 20), 0x00]);
      break;
    case 5: // Malformed OID (empty, leading 0x80, unterminated)
      if (idx % 3 === 0) payload = Buffer.from([0x06, 0x00]);
      else if (idx % 3 === 1) payload = Buffer.from([0x06, 0x02, 0x80, 0x01]);
      else payload = Buffer.from([0x06, 0x02, 0x2a, 0x86]);
      break;
    case 6: // Invalid PrintableString ('@') or invalid UTF-8 (0xFF 0xFE)
      if (idx % 2 === 0) payload = Buffer.from([0x13, 0x05, 0x61, 0x40, 0x62, 0x2e, 0x63]);
      else payload = Buffer.from([0x0c, 0x02, 0xff, 0xfe]);
      break;
    case 7: // Invalid UTCTime / GeneralizedTime
      if (idx % 3 === 0) payload = Buffer.concat([Buffer.from([0x17, 0x0d]), Buffer.from("991301000000Z", "ascii")]);
      else if (idx % 3 === 1) payload = Buffer.concat([Buffer.from([0x18, 0x0f]), Buffer.from("20250229000000Z", "ascii")]);
      else payload = Buffer.concat([Buffer.from([0x17, 0x0c]), Buffer.from("250101000000", "ascii")]);
      break;
    case 8: // Invalid / non-minimal Tag
      if (idx % 3 === 0) payload = Buffer.from([0x9f, 0x05, 0x01, 0x00]); // short tag in long form
      else if (idx % 3 === 1) payload = Buffer.from([0x5f, 0x80, 0x20, 0x01, 0x00]); // leading zero high-tag
      else payload = Buffer.from([0x21, 0x01, 0xff]); // constructed BOOLEAN
      break;
    default: // Unsorted SET OF, truncated SEQUENCE, or trailing byte
      if (idx % 3 === 0) payload = Buffer.from([0x31, 0x06, 0x02, 0x01, 0x05, 0x02, 0x01, 0x02]);
      else if (idx % 3 === 1) payload = Buffer.from([0x30, 0x08, 0x02, 0x01, 0x01]);
      else payload = Buffer.from([0x30, 0x03, 0x02, 0x01, 0x01, 0x00]);
      break;
  }

  let fold = (h) => {
    h = mix(h, 3n);
    h = mix(h, BigInt(sub));
    h = mix(h, 0x52_45_4a_00n | BigInt(sub));
    h = mix(h, BigInt(payload.length));
    return h;
  };
  return { kind: 3, sub, payload, fold };
}

// ---------------------------------------------------------------------------
// Assemble 800-record `"DER1"` Binary Bundle & Compute Oracle Checksum
// ---------------------------------------------------------------------------
const rng = makeRng(0x296a_51de);
const COUNT_PER_KIND = 200;
const records = [];
for (let i = 0; i < COUNT_PER_KIND; i++) {
  records.push(buildKind0(rng, i));
  records.push(buildKind1(rng, i));
  records.push(buildKind2(rng, i));
  records.push(buildKind3(i));
}

const header = Buffer.alloc(16);
header.write("DER1", 0, "ascii");
header.writeUInt32LE(records.length, 4);
header.writeUInt32LE(0, 8);
header.writeUInt32LE(0, 12);

const chunks = [header];
let oracleHash = FNV_OFFSET;
for (const rec of records) {
  const rh = Buffer.alloc(6);
  rh[0] = rec.kind;
  rh[1] = rec.sub;
  rh.writeUInt32LE(rec.payload.length, 2);
  chunks.push(rh, rec.payload);
  oracleHash = rec.fold(oracleHash);
}
oracleHash = mix(oracleHash, BigInt(records.length));
if (oracleHash === REJECTED) oracleHash ^= 1n;

const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
console.log(`fixture.bin: ${fixture.length} bytes (${records.length} records)`);
console.log(`SHA-256:     ${sha256}`);
console.log(`Oracle hex:  0x${oracleHash.toString(16).padStart(16, "0")}`);
console.log(`Oracle dec:  ${oracleHash.toString(10)}`);

// Also emit a tiny 4-record smoke bundle (1 of each kind) + its expected oracle hash
// for embedding directly in `blood/kernel.blood` VM smoke tests!
const smokeRng = makeRng(0x296a_51de);
const smokeRecs = [
  buildKind0(smokeRng, 0),
  buildKind1(smokeRng, 0),
  buildKind2(smokeRng, 0),
  buildKind3(0),
];
const sh = Buffer.alloc(16);
sh.write("DER1", 0, "ascii");
sh.writeUInt32LE(smokeRecs.length, 4);
const sChunks = [sh];
let smokeHash = FNV_OFFSET;
for (const rec of smokeRecs) {
  const rh = Buffer.alloc(6);
  rh[0] = rec.kind;
  rh[1] = rec.sub;
  rh.writeUInt32LE(rec.payload.length, 2);
  sChunks.push(rh, rec.payload);
  smokeHash = rec.fold(smokeHash);
}
smokeHash = mix(smokeHash, BigInt(smokeRecs.length));
if (smokeHash === REJECTED) smokeHash ^= 1n;
const smokeBuf = Buffer.concat(sChunks);
console.log(`Smoke (${smokeBuf.length}B): 0x${smokeHash.toString(16).padStart(16, "0")} (${smokeHash.toString(10)})`);
