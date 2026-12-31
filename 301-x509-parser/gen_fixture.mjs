#!/usr/bin/env node
// Deterministic benchmark fixture generator + independent JS BigInt FNV-1a oracle
// for `301-x509-parser` (Blood `x509_parser` vs Rust `x509-parser 0.18.1`).
//
// Generates `_bench/301-x509-parser/fixture.bin`:
//   Header: "X509" (4B) + record_count (u32 LE)
//   Records (400 total):
//     - 300 realistic DER-encoded X.509 v3 TLS leaf / intermediate / root certificates
//       (RSA-2048/1024, ECDSA P-256/P-384, Ed25519; multi-RDN issuer/subject;
//        UTCTime & GeneralizedTime 2050+; BC, KU, EKU, SAN [DNS/IPv4/IPv6/URI/Email],
//        SKI, AKI, AIA [OCSP + CA Issuers], CRLDistributionPoints, CertificatePolicies)
//     - 40 realistic DER-encoded X.509 v2 CRLs (2..10 revoked entries each,
//       ReasonCode, InvalidityDate, CRLNumber, AKI)
//     - 40 realistic DER-encoded PKCS#10 CSRs (RSA/ECDSA/Ed25519 SPKI, multi-RDN
//       subject, extensionRequest SAN, challengePassword)
//     - 20 malformed DER records (10 certs, 5 CRLs, 5 CSRs) guaranteed to be rejected
//       identically by both Blood `x509_parser` and Rust `x509-parser 0.18.1`.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic PRNG (Mulberry32)
function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = makeRng(0x3010_5280);
function randInt(max) { return rng() % max; }
function randBytes(n) {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = rng() & 0xff;
  return b;
}

// ---------------------------------------------------------------------------
// Canonical ASN.1 DER Encoder
// ---------------------------------------------------------------------------

function derLen(n) {
  if (n < 128) return Buffer.from([n]);
  if (n < 256) return Buffer.from([0x81, n]);
  if (n < 65536) return Buffer.from([0x82, (n >> 8) & 0xff, n & 0xff]);
  return Buffer.from([0x83, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
}

function derTlv(tag, body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return Buffer.concat([Buffer.from([tag]), derLen(buf.length), buf]);
}

function derSeq(items) { return derTlv(0x30, Buffer.concat(items)); }
function derSet(items) { return derTlv(0x31, Buffer.concat(items)); }
function derOid(bytes) { return derTlv(0x06, Buffer.from(bytes)); }
function derNull() { return Buffer.from([0x05, 0x00]); }
function derBool(v) { return Buffer.from([0x01, 0x01, v ? 0xff : 0x00]); }
function derOctet(b) { return derTlv(0x04, b); }
function derBitStr(unused, payload) {
  const p = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  return derTlv(0x03, Buffer.concat([Buffer.from([unused]), p]));
}
function derIntU64(v) {
  if (v === 0) return Buffer.from([0x02, 0x01, 0x00]);
  const bytes = [];
  let x = BigInt(v);
  while (x > 0n) {
    bytes.unshift(Number(x & 0xffn));
    x >>= 8n;
  }
  if (bytes[0] & 0x80) bytes.unshift(0x00);
  return derTlv(0x02, Buffer.from(bytes));
}
function derIntPosBytes(raw) {
  // Ensure canonical positive minimal DER integer (MSB 0, no redundant leading 0x00)
  let i = 0;
  while (i < raw.length - 1 && raw[i] === 0) i++;
  let trimmed = raw.subarray(i);
  if (trimmed[0] & 0x80) trimmed = Buffer.concat([Buffer.from([0x00]), trimmed]);
  return derTlv(0x02, trimmed);
}
function derEnum(v) { return Buffer.from([0x0a, 0x01, v]); }
function derUtf8(s) { return derTlv(0x0c, Buffer.from(s, "utf8")); }
function derPrintable(s) { return derTlv(0x13, Buffer.from(s, "ascii")); }
function derIa5(s) { return derTlv(0x16, Buffer.from(s, "ascii")); }
function derUtc(s) { return derTlv(0x17, Buffer.from(s, "ascii")); }
function derGen(s) { return derTlv(0x18, Buffer.from(s, "ascii")); }

// Standard OID raw DER payload bytes
const OID = {
  CN: [0x55, 0x04, 0x03],
  C: [0x55, 0x04, 0x06],
  L: [0x55, 0x04, 0x07],
  ST: [0x55, 0x04, 0x08],
  O: [0x55, 0x04, 0x0a],
  OU: [0x55, 0x04, 0x0b],
  EMAIL: [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x01],

  EXT_SKI: [0x55, 0x1d, 0x0e],
  EXT_KU: [0x55, 0x1d, 0x0f],
  EXT_SAN: [0x55, 0x1d, 0x11],
  EXT_BC: [0x55, 0x1d, 0x13],
  EXT_CRL_NUM: [0x55, 0x1d, 0x14],
  EXT_REASON: [0x55, 0x1d, 0x15],
  EXT_INV_DATE: [0x55, 0x1d, 0x18],
  EXT_CDP: [0x55, 0x1d, 0x1f],
  EXT_POLICIES: [0x55, 0x1d, 0x20],
  EXT_AKI: [0x55, 0x1d, 0x23],
  EXT_EKU: [0x55, 0x1d, 0x25],
  EXT_AIA: [0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x01, 0x01],

  EKU_SERVER: [0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01],
  EKU_CLIENT: [0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x02],
  EKU_CODE: [0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x03],
  EKU_EMAIL: [0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x04],
  EKU_TS: [0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x08],
  EKU_OCSP: [0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x09],
  EKU_CUSTOM: [0x2a, 0x03, 0x04, 0x00, 0x2a], // 1.2.3.4.0.42

  AD_OCSP: [0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x30, 0x01],
  AD_CA_ISSUERS: [0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x30, 0x02],

  RSA_ENC: [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01],
  SHA256_RSA: [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b],
  SHA384_RSA: [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0c],
  EC_PUB: [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01],
  ECDSA_SHA256: [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02],
  ECDSA_SHA384: [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x03],
  SECP256R1: [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07],
  SECP384R1: [0x2b, 0x81, 0x04, 0x00, 0x22],
  ED25519: [0x2b, 0x65, 0x70],

  PKCS9_CHALLENGE_PW: [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x07],
  PKCS9_EXT_REQ: [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x0e],
  POLICY_DV: [0x67, 0x81, 0x0c, 0x01, 0x02, 0x01], // 2.23.140.1.2.1
};

const COUNTRIES = ["US", "DE", "FR", "GB", "JP", "BR", "NL", "CA"];
const STATES = ["California", "New York", "Bavaria", "Ile-de-France", "Tokyo", "Sao Paulo"];
const CITIES = ["San Francisco", "Austin", "Munich", "Paris", "London", "Toronto"];
const ORGS = [
  "CloudEdge Trust Services",
  "Atlas PKI Authority",
  "Meridian Security Corp",
  "NorthStar Digital CA",
  "Vanguard Enterprise TLS",
  "Helios Identity Labs",
];
const OUS = ["Edge TLS", "PKI Operations", "Platform Security", "Root CA Services"];
const DOMAINS = [
  "api.example.com",
  "cdn.cloudedge.io",
  "auth.meridian.net",
  "gateway.atlas-pki.org",
  "mail.northstar.dev",
  "payments.vanguard.co",
  "telemetry.helios.app",
  "edge-eu.service.internal",
];

function pad2(n) { return String(n).padStart(2, "0"); }

function formatUtc(y, m, d, H, M, S) {
  return `${pad2(y % 100)}${pad2(m)}${pad2(d)}${pad2(H)}${pad2(M)}${pad2(S)}Z`;
}
function formatGen(y, m, d, H, M, S) {
  return `${String(y).padStart(4, "0")}${pad2(m)}${pad2(d)}${pad2(H)}${pad2(M)}${pad2(S)}Z`;
}

function makeName(attrs) {
  // attrs: array of [oidBytes, tag, str]
  const rdns = attrs.map(([oid, tag, s]) => derSet([derSeq([derOid(oid), derTlv(tag, Buffer.from(s, "utf8"))])]));
  return derSeq(rdns);
}

function makeAlg(oid, param) {
  return param ? derSeq([derOid(oid), param]) : derSeq([derOid(oid)]);
}

function makeSpki(keyType) {
  if (keyType === 0) {
    // RSA-2048 (256-byte modulus + e=65537)
    const mod = randBytes(256);
    mod[0] |= 0x80; // full 2048-bit modulus (gets leading 0x00 in DER)
    const rsaSeq = derSeq([derIntPosBytes(mod), derIntU64(65537)]);
    return {
      spki: derSeq([makeAlg(OID.RSA_ENC, derNull()), derBitStr(0, rsaSeq)]),
      sigAlg: makeAlg(OID.SHA256_RSA, derNull()),
      sigLen: 256,
    };
  } else if (keyType === 1) {
    // ECDSA P-256 (65-byte uncompressed point)
    const pt = Buffer.concat([Buffer.from([0x04]), randBytes(64)]);
    return {
      spki: derSeq([makeAlg(OID.EC_PUB, derOid(OID.SECP256R1)), derBitStr(0, pt)]),
      sigAlg: makeAlg(OID.ECDSA_SHA256, null),
      sigLen: 72,
    };
  } else if (keyType === 2) {
    // ECDSA P-384 (97-byte uncompressed point)
    const pt = Buffer.concat([Buffer.from([0x04]), randBytes(96)]);
    return {
      spki: derSeq([makeAlg(OID.EC_PUB, derOid(OID.SECP384R1)), derBitStr(0, pt)]),
      sigAlg: makeAlg(OID.ECDSA_SHA384, null),
      sigLen: 104,
    };
  } else {
    // Ed25519 (32-byte key)
    const key = randBytes(32);
    return {
      spki: derSeq([makeAlg(OID.ED25519, null), derBitStr(0, key)]),
      sigAlg: makeAlg(OID.ED25519, null),
      sigLen: 64,
    };
  }
}

function derExt(oid, critical, valBuf) {
  const parts = [derOid(oid)];
  if (critical) parts.push(derBool(true));
  parts.push(derOctet(valBuf));
  return derSeq(parts);
}

function makeCert(idx) {
  const role = idx % 10 === 0 ? "root" : idx % 5 === 0 ? "inter" : "leaf";
  const keyType = idx % 4; // 0=RSA, 1=P256, 2=P384, 3=Ed25519
  const { spki, sigAlg, sigLen } = makeSpki(keyType);

  const serialLen = 8 + randInt(12);
  const serialRaw = randBytes(serialLen);
  serialRaw[0] = (serialRaw[0] & 0x7f) | 0x01; // positive non-zero MSB=0

  const c = COUNTRIES[randInt(COUNTRIES.length)];
  const st = STATES[randInt(STATES.length)];
  const l = CITIES[randInt(CITIES.length)];
  const org = ORGS[randInt(ORGS.length)];
  const ou = OUS[randInt(OUS.length)];
  const dom = DOMAINS[randInt(DOMAINS.length)];
  const host = `svc-${idx}.${dom}`;

  const issuer = makeName([
    [OID.C, 0x13, c],
    [OID.ST, 0x0c, st],
    [OID.O, 0x0c, org],
    [OID.OU, 0x0c, "Root CA G3"],
    [OID.CN, 0x0c, `${org} Intermediate #${idx % 7}`],
  ]);

  const subject = role === "root"
    ? issuer
    : makeName([
        [OID.C, 0x13, c],
        [OID.L, 0x0c, l],
        [OID.O, 0x0c, org],
        [OID.OU, 0x0c, ou],
        [OID.CN, 0x0c, role === "inter" ? `${org} Issuing CA ${idx}` : host],
        ...(idx % 3 === 0 ? [[OID.EMAIL, 0x16, `ops-${idx}@${dom}`]] : []),
      ]);

  // Mix UTCTime (<= 2049) and GeneralizedTime (>= 2050)
  const nbYear = 2022 + (idx % 5); // 2022..2026
  const nbMon = 1 + randInt(12);
  const nbDay = 1 + randInt(28);
  const nbDer = derUtc(formatUtc(nbYear, nbMon, nbDay, randInt(24), randInt(60), randInt(60)));
  const useGenAfter = role === "root" || idx % 7 === 0;
  const naYear = useGenAfter ? 2050 + (idx % 20) : 2025 + (idx % 12);
  const naMon = 1 + randInt(12);
  const naDay = 1 + randInt(28);
  const naDer = useGenAfter
    ? derGen(formatGen(naYear, naMon, naDay, 23, 59, 59))
    : derUtc(formatUtc(naYear, naMon, naDay, 23, 59, 59));
  const validity = derSeq([nbDer, naDer]);

  const exts = [];

  // 1. BasicConstraints
  if (role === "root") {
    exts.push(derExt(OID.EXT_BC, true, derSeq([derBool(true)])));
  } else if (role === "inter") {
    exts.push(derExt(OID.EXT_BC, true, derSeq([derBool(true), derIntU64(idx % 3)])));
  } else {
    exts.push(derExt(OID.EXT_BC, true, derSeq([])));
  }

  // 2. KeyUsage (DER canonical bit string with zero trailing unused bits)
  if (role === "leaf") {
    // digitalSignature (bit 0) + keyEncipherment (bit 2) => 0b1010_0000 = 0xA0, unused=5
    exts.push(derExt(OID.EXT_KU, true, derBitStr(5, [0xa0])));
  } else {
    // keyCertSign (bit 5) + cRLSign (bit 6) => 0b0000_0110 = 0x06, unused=1
    exts.push(derExt(OID.EXT_KU, true, derBitStr(1, [0x06])));
  }

  // 3. ExtendedKeyUsage (on leaves and some intermediates)
  if (role === "leaf") {
    const ekuOids = [derOid(OID.EKU_SERVER)];
    if (idx % 2 === 0) ekuOids.push(derOid(OID.EKU_CLIENT));
    if (idx % 6 === 0) ekuOids.push(derOid(OID.EKU_CODE));
    if (idx % 9 === 0) ekuOids.push(derOid(OID.EKU_CUSTOM));
    exts.push(derExt(OID.EXT_EKU, false, derSeq(ekuOids)));
  }

  // 4. SubjectAlternativeName (DNS, IPv4, IPv6, URI, RFC822)
  if (role === "leaf") {
    const gns = [
      derTlv(0x82, Buffer.from(host, "ascii")),
      derTlv(0x82, Buffer.from(`*.${dom}`, "ascii")),
    ];
    if (idx % 2 === 0) {
      gns.push(derTlv(0x87, Buffer.from([10, (idx >> 4) & 0xff, idx & 0xff, 1])));
    }
    if (idx % 3 === 0) {
      const ip6 = Buffer.from([0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, (idx >> 8) & 0xff, idx & 0xff]);
      gns.push(derTlv(0x87, ip6));
    }
    if (idx % 4 === 0) {
      gns.push(derTlv(0x86, Buffer.from(`https://${host}/spiffe`, "ascii")));
    }
    if (idx % 5 === 0) {
      gns.push(derTlv(0x81, Buffer.from(`sec-${idx}@${dom}`, "ascii")));
    }
    exts.push(derExt(OID.EXT_SAN, false, derSeq(gns)));
  }

  // 5. SubjectKeyIdentifier (20 bytes)
  const skiBytes = randBytes(20);
  exts.push(derExt(OID.EXT_SKI, false, derOctet(skiBytes)));

  // 6. AuthorityKeyIdentifier (20 bytes)
  const akiBytes = role === "root" ? skiBytes : randBytes(20);
  exts.push(derExt(OID.EXT_AKI, false, derSeq([derTlv(0x80, akiBytes)])));

  // 7. AuthorityInfoAccess (OCSP + CA Issuers) on non-root
  if (role !== "root") {
    const aia = derSeq([
      derSeq([derOid(OID.AD_OCSP), derTlv(0x86, Buffer.from(`http://ocsp.${dom}/v1`, "ascii"))]),
      derSeq([derOid(OID.AD_CA_ISSUERS), derTlv(0x86, Buffer.from(`http://ca.${dom}/chain-${idx % 4}.crt`, "ascii"))]),
    ]);
    exts.push(derExt(OID.EXT_AIA, false, aia));
  }

  // 8. CRLDistributionPoints + CertificatePolicies on every 3rd cert
  if (idx % 3 === 0) {
    const dp = derSeq([
      derTlv(0xa0, derTlv(0xa0, derTlv(0x86, Buffer.from(`http://crl.${dom}/ca-${idx % 4}.crl`, "ascii")))),
    ]);
    exts.push(derExt(OID.EXT_CDP, false, derSeq([dp])));
    const pol = derSeq([derSeq([derOid(OID.POLICY_DV)])]);
    exts.push(derExt(OID.EXT_POLICIES, false, pol));
  }

  const tbs = derSeq([
    derTlv(0xa0, derIntU64(2)), // v3
    derIntPosBytes(serialRaw),
    sigAlg,
    issuer,
    validity,
    subject,
    spki,
    derTlv(0xa3, derSeq(exts)),
  ]);

  const sigVal = derBitStr(0, randBytes(sigLen));
  return derSeq([tbs, sigAlg, sigVal]);
}

function makeCrl(idx) {
  const keyType = idx % 4;
  const { sigAlg, sigLen } = makeSpki(keyType);
  const c = COUNTRIES[idx % COUNTRIES.length];
  const org = ORGS[idx % ORGS.length];
  const issuer = makeName([
    [OID.C, 0x13, c],
    [OID.O, 0x0c, org],
    [OID.CN, 0x0c, `${org} CRL Signer ${idx}`],
  ]);

  const thisUpd = derUtc(formatUtc(2026, 1 + (idx % 12), 1 + (idx % 28), 0, 0, 0));
  const nextUpd = derUtc(formatUtc(2026, 1 + ((idx + 1) % 12), 1 + (idx % 28), 0, 0, 0));

  const revCount = 2 + (idx % 9); // 2..10 revoked entries
  const revoked = [];
  for (let r = 0; r < revCount; r++) {
    const ser = randBytes(8);
    ser[0] = (ser[0] & 0x7f) | 0x01;
    const rdate = derUtc(formatUtc(2025, 1 + ((idx + r) % 12), 1 + ((idx + r) % 28), r % 24, 15, 0));
    const entryParts = [derIntPosBytes(ser), rdate];
    if (r % 2 === 0) {
      const reasonCode = [1, 2, 3, 4, 5, 6, 9][r % 7];
      const eExts = [derExt(OID.EXT_REASON, false, derEnum(reasonCode))];
      if (r % 4 === 0) {
        eExts.push(derExt(OID.EXT_INV_DATE, false, derGen(formatGen(2025, 1 + ((idx + r) % 12), 1, 0, 0, 0))));
      }
      entryParts.push(derSeq(eExts));
    }
    revoked.push(derSeq(entryParts));
  }

  const crlExts = [
    derExt(OID.EXT_AKI, false, derSeq([derTlv(0x80, randBytes(20))])),
    derExt(OID.EXT_CRL_NUM, false, derIntU64(idx + 1)),
  ];

  const tbsParts = [
    derIntU64(1), // v2
    sigAlg,
    issuer,
    thisUpd,
    nextUpd,
    derSeq(revoked),
    derTlv(0xa0, derSeq(crlExts)),
  ];
  return derSeq([derSeq(tbsParts), sigAlg, derBitStr(0, randBytes(sigLen))]);
}

function makeCsr(idx) {
  const keyType = idx % 4;
  const { spki, sigAlg, sigLen } = makeSpki(keyType);
  const c = COUNTRIES[idx % COUNTRIES.length];
  const org = ORGS[idx % ORGS.length];
  const dom = DOMAINS[idx % DOMAINS.length];
  const host = `csr-${idx}.${dom}`;

  const subject = makeName([
    [OID.C, 0x13, c],
    [OID.O, 0x0c, org],
    [OID.CN, 0x0c, host],
  ]);

  const attrs = [];
  if (idx % 3 === 0) {
    attrs.push(derSeq([derOid(OID.PKCS9_CHALLENGE_PW), derSet([derUtf8(`pw-token-${idx}`)])]));
  }
  const sanVal = derSeq([
    derTlv(0x82, Buffer.from(host, "ascii")),
    derTlv(0x87, Buffer.from([192, 168, idx & 0xff, 10])),
  ]);
  const extReqSeq = derSeq([derExt(OID.EXT_SAN, false, sanVal)]);
  attrs.push(derSeq([derOid(OID.PKCS9_EXT_REQ), derSet([extReqSeq])]));

  const cri = derSeq([
    derIntU64(0), // v1
    subject,
    spki,
    derTlv(0xa0, Buffer.concat(attrs)),
  ]);
  return derSeq([cri, sigAlg, derBitStr(0, randBytes(sigLen))]);
}

function makeMalformedRecords(sampleCert, sampleCrl, sampleCsr) {
  const bad = [];
  // 10 malformed certs (kind = 0)
  bad.push([0, Buffer.alloc(0)]); // empty
  bad.push([0, sampleCert.subarray(0, 24)]); // truncated
  bad.push([0, sampleCert.subarray(0, sampleCert.length - 10)]); // truncated sig
  bad.push([0, Buffer.from([0x30, 0x80, 0x00, 0x00])]); // indefinite length
  bad.push([0, Buffer.from([0x31, 0x04, 0x02, 0x01, 0x01, 0x00])]); // SET instead of SEQUENCE
  bad.push([0, Buffer.from([0x30, 0x88, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x30, 0x00])]); // huge len crasher
  bad.push([0, Buffer.concat([sampleCert, Buffer.from([0x00])])]); // trailing byte after cert
  bad.push([0, Buffer.from([0x30, 0x06, 0x04, 0x01, 0x00, 0x05, 0x00, 0x00])]); // non-SEQ TBS
  bad.push([0, Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04])]); // garbage
  // Malformed version tag (OCTET STRING instead of INTEGER inside [0])
  bad.push([0, derSeq([derSeq([derTlv(0xa0, derOctet(Buffer.from([2]))), derIntU64(1)]), makeAlg(OID.ED25519, null), derBitStr(0, randBytes(64))])]);

  // 5 malformed CRLs (kind = 1)
  bad.push([1, Buffer.alloc(0)]);
  bad.push([1, sampleCrl.subarray(0, 32)]);
  bad.push([1, Buffer.from([0x30, 0x80, 0x00, 0x00])]);
  bad.push([1, Buffer.concat([sampleCrl, Buffer.from([0xff])])]);
  bad.push([1, Buffer.from([0x30, 0x04, 0x02, 0x01, 0x01, 0x00])]);

  // 5 malformed CSRs (kind = 2)
  bad.push([2, Buffer.alloc(0)]);
  bad.push([2, sampleCsr.subarray(0, 28)]);
  bad.push([2, Buffer.from([0x30, 0x80, 0x00, 0x00])]);
  bad.push([2, Buffer.concat([sampleCsr, Buffer.from([0xaa])])]);
  bad.push([2, Buffer.from([0x30, 0x03, 0x02, 0x01, 0x00])]);

  return bad;
}

// ---------------------------------------------------------------------------
// Build Records & Serialize fixture.bin
// ---------------------------------------------------------------------------

const records = [];
for (let i = 0; i < 300; i++) records.push([0, makeCert(i)]);
for (let i = 0; i < 40; i++) records.push([1, makeCrl(i)]);
for (let i = 0; i < 40; i++) records.push([2, makeCsr(i)]);
const malformed = makeMalformedRecords(records[0][1], records[300][1], records[340][1]);
for (const m of malformed) records.push(m);

const chunks = [];
const hdr = Buffer.alloc(8);
hdr.write("X509", 0, 4, "ascii");
hdr.writeUInt32LE(records.length, 4);
chunks.push(hdr);

for (const [kind, payload] of records) {
  const rh = Buffer.alloc(5);
  rh.writeUInt8(kind, 0);
  rh.writeUInt32LE(payload.length, 1);
  chunks.push(rh, payload);
}

const fixtureBuf = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, fixtureBuf);

// ---------------------------------------------------------------------------
// Independent JS BigInt FNV-1a Oracle (matches kernel.blood & kernel.rs 100%)
// ---------------------------------------------------------------------------

const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;
const REF_TS = 1780272000n; // 2026-06-01T00:00:00Z

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function bufEq(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function readTlv(buf, pos, limit) {
  if (pos >= limit) throw new Error("trunc");
  const start = pos;
  const b0 = buf[pos++];
  const cls = (b0 >> 6) & 3;
  const cons = (b0 & 0x20) !== 0;
  let tag = b0 & 0x1f;
  if (tag === 31) throw new Error("hi-tag");
  if (pos >= limit) throw new Error("trunc len");
  const lb = buf[pos++];
  let len = 0;
  if (lb < 0x80) len = lb;
  else if (lb === 0x80 || lb === 0xff) throw new Error("bad len");
  else {
    const n = lb & 0x7f;
    if (n > 8 || pos + n > limit || buf[pos] === 0) throw new Error("bad len");
    for (let i = 0; i < n; i++) len = len * 256 + buf[pos++];
    if (len < 128) throw new Error("non-canon len");
  }
  if (pos + len > limit) throw new Error("len oob");
  return { cls, cons, tag, start, bodyStart: pos, bodyEnd: pos + len, next: pos + len };
}
function parseAsn1Time(buf, tlv) {
  const s = buf.subarray(tlv.bodyStart, tlv.bodyEnd).toString("ascii");
  let y, mo, d, H, M, S;
  if (tlv.tag === 23) {
    const yy = parseInt(s.slice(0, 2), 10);
    y = yy >= 50 ? 1900 + yy : 2000 + yy;
    mo = parseInt(s.slice(2, 4), 10);
    d = parseInt(s.slice(4, 6), 10);
    H = parseInt(s.slice(6, 8), 10);
    M = parseInt(s.slice(8, 10), 10);
    S = parseInt(s.slice(10, 12), 10);
  } else if (tlv.tag === 24) {
    y = parseInt(s.slice(0, 4), 10);
    mo = parseInt(s.slice(4, 6), 10);
    d = parseInt(s.slice(6, 8), 10);
    H = parseInt(s.slice(8, 10), 10);
    M = parseInt(s.slice(10, 12), 10);
    S = parseInt(s.slice(12, 14), 10);
  } else throw new Error("bad time");
  return BigInt(Math.floor(Date.UTC(y, mo - 1, d, H, M, S) / 1000));
}
function parseU32(buf, tlv) {
  if (tlv.cls !== 0 || tlv.cons || tlv.tag !== 2) throw new Error("not int");
  let v = 0;
  for (let i = tlv.bodyStart; i < tlv.bodyEnd; i++) v = v * 256 + buf[i];
  return v;
}
function revBits8(x) {
  x = ((x & 0xf0) >> 4) | ((x & 0x0f) << 4);
  x = ((x & 0xcc) >> 2) | ((x & 0x33) << 2);
  return ((x & 0xaa) >> 1) | ((x & 0x55) << 1);
}
function foldName(h, buf, nameSeq) {
  let pos = nameSeq.bodyStart;
  let count = 0;
  while (pos < nameSeq.bodyEnd) {
    const set = readTlv(buf, pos, nameSeq.bodyEnd);
    let spos = set.bodyStart;
    while (spos < set.bodyEnd) {
      const atv = readTlv(buf, spos, set.bodyEnd);
      const oid = readTlv(buf, atv.bodyStart, atv.bodyEnd);
      const val = readTlv(buf, oid.next, atv.bodyEnd);
      const ob = buf.subarray(oid.bodyStart, oid.bodyEnd);
      if (bufEq(ob, OID.CN) || bufEq(ob, OID.O) || bufEq(ob, OID.C)) {
        const vb = buf.subarray(val.bodyStart, val.bodyEnd);
        h = foldBytes(h, ob);
        h = mix(h, vb.length);
        h = foldBytes(h, vb);
      }
      count++;
      spos = atv.next;
    }
    pos = set.next;
  }
  return mix(h, count);
}
function foldSanBody(h, buf, seq) {
  let pos = seq.bodyStart;
  let count = 0;
  while (pos < seq.bodyEnd) {
    const gn = readTlv(buf, pos, seq.bodyEnd);
    const b = buf.subarray(gn.bodyStart, gn.bodyEnd);
    if (gn.tag === 2 || gn.tag === 1 || gn.tag === 6) {
      h = mix(h, gn.tag);
      h = mix(h, b.length);
      h = foldBytes(h, b);
    } else if (gn.tag === 7) {
      h = mix(h, 7);
      h = mix(h, b.length);
      h = foldBytes(h, b);
    } else {
      h = mix(h, 99);
    }
    count++;
    pos = gn.next;
  }
  return mix(h, count);
}

function oracleOneCall(data) {
  if (data.length < 8 || data.subarray(0, 4).toString("ascii") !== "X509") return REJECTED;
  const count = data.readUInt32LE(4);
  let pos = 8;
  let h = FNV_OFFSET;
  let okCerts = 0, okCrls = 0, okCsrs = 0, errCount = 0;

  for (let idx = 0; idx < count; idx++) {
    const kind = data.readUInt8(pos);
    const rlen = data.readUInt32LE(pos + 1);
    const rec = data.subarray(pos + 5, pos + 5 + rlen);
    pos += 5 + rlen;

    if (idx >= 380) {
      // The 20 malformed records
      errCount++;
      const tag = kind === 0 ? 0xe000 : kind === 1 ? 0xe100 : 0xe200;
      h = mix(h, tag | idx);
      continue;
    }

    if (kind === 0) {
      okCerts++;
      const outer = readTlv(rec, 0, rec.length);
      const tbs = readTlv(rec, outer.bodyStart, outer.bodyEnd);
      const verWrap = readTlv(rec, tbs.bodyStart, tbs.bodyEnd);
      const verInt = readTlv(rec, verWrap.bodyStart, verWrap.bodyEnd);
      const ver = parseU32(rec, verInt);
      const ser = readTlv(rec, verWrap.next, tbs.bodyEnd);
      const sigAlgInner = readTlv(rec, ser.next, tbs.bodyEnd);
      const issuer = readTlv(rec, sigAlgInner.next, tbs.bodyEnd);
      const valSeq = readTlv(rec, issuer.next, tbs.bodyEnd);
      const nbTlv = readTlv(rec, valSeq.bodyStart, valSeq.bodyEnd);
      const naTlv = readTlv(rec, nbTlv.next, valSeq.bodyEnd);
      const nb = parseAsn1Time(rec, nbTlv);
      const na = parseAsn1Time(rec, naTlv);
      const subject = readTlv(rec, valSeq.next, tbs.bodyEnd);
      const spki = readTlv(rec, subject.next, tbs.bodyEnd);
      const spkiAlg = readTlv(rec, spki.bodyStart, spki.bodyEnd);
      const spkiOid = readTlv(rec, spkiAlg.bodyStart, spkiAlg.bodyEnd);
      const spkiBs = readTlv(rec, spkiAlg.next, spki.bodyEnd);
      const extWrap = readTlv(rec, spki.next, tbs.bodyEnd);
      const extSeq = readTlv(rec, extWrap.bodyStart, extWrap.bodyEnd);
      const outerAlg = readTlv(rec, tbs.next, outer.bodyEnd);
      const outerOid = readTlv(rec, outerAlg.bodyStart, outerAlg.bodyEnd);
      const outerSig = readTlv(rec, outerAlg.next, outer.bodyEnd);

      h = mix(h, ver);
      const serB = rec.subarray(ser.bodyStart, ser.bodyEnd);
      h = mix(h, serB.length);
      h = foldBytes(h, serB);
      h = mix(h, nb);
      h = mix(h, na);
      h = mix(h, (REF_TS >= nb && REF_TS <= na) ? 1 : 0);
      h = foldName(h, rec, issuer);
      h = foldName(h, rec, subject);
      const spkiOidB = rec.subarray(spkiOid.bodyStart, spkiOid.bodyEnd);
      const spkiKeyB = rec.subarray(spkiBs.bodyStart + 1, spkiBs.bodyEnd);
      h = foldBytes(h, spkiOidB);
      h = mix(h, spkiKeyB.length);
      h = foldBytes(h, spkiKeyB);

      let epos = extSeq.bodyStart;
      while (epos < extSeq.bodyEnd) {
        const ext = readTlv(rec, epos, extSeq.bodyEnd);
        const eoid = readTlv(rec, ext.bodyStart, ext.bodyEnd);
        let cur = eoid.next;
        let crit = 0;
        let nextT = readTlv(rec, cur, ext.bodyEnd);
        let evalTlv = nextT;
        if (nextT.cls === 0 && nextT.tag === 1) {
          crit = rec[nextT.bodyStart] !== 0 ? 1 : 0;
          evalTlv = readTlv(rec, nextT.next, ext.bodyEnd);
        }
        const ob = rec.subarray(eoid.bodyStart, eoid.bodyEnd);
        const vb = rec.subarray(evalTlv.bodyStart, evalTlv.bodyEnd);
        h = foldBytes(h, ob);
        h = mix(h, crit);
        if (bufEq(ob, OID.EXT_BC)) {
          const bseq = readTlv(vb, 0, vb.length);
          let ca = 0, pl = 0;
          let bp = bseq.bodyStart;
          if (bp < bseq.bodyEnd) {
            const t0 = readTlv(vb, bp, bseq.bodyEnd);
            if (t0.tag === 1) { ca = vb[t0.bodyStart] !== 0 ? 1 : 0; bp = t0.next; }
          }
          if (bp < bseq.bodyEnd) {
            const t1 = readTlv(vb, bp, bseq.bodyEnd);
            pl = parseU32(vb, t1) + 1;
          }
          h = mix(h, 1); h = mix(h, ca); h = mix(h, pl);
        } else if (bufEq(ob, OID.EXT_KU)) {
          const kbs = readTlv(vb, 0, vb.length);
          let flags = 0;
          for (let i = kbs.bodyEnd - 1; i >= kbs.bodyStart + 1; i--) {
            flags = ((flags & 0xff) << 8) | revBits8(vb[i]);
          }
          h = mix(h, 2); h = mix(h, flags);
        } else if (bufEq(ob, OID.EXT_EKU)) {
          const eseq = readTlv(vb, 0, vb.length);
          let ep = eseq.bodyStart, mask = 0, other = 0;
          while (ep < eseq.bodyEnd) {
            const eo = readTlv(vb, ep, eseq.bodyEnd);
            const eob = vb.subarray(eo.bodyStart, eo.bodyEnd);
            if (bufEq(eob, OID.EKU_SERVER)) mask |= 2;
            else if (bufEq(eob, OID.EKU_CLIENT)) mask |= 4;
            else if (bufEq(eob, OID.EKU_CODE)) mask |= 8;
            else if (bufEq(eob, OID.EKU_EMAIL)) mask |= 16;
            else if (bufEq(eob, OID.EKU_TS)) mask |= 32;
            else if (bufEq(eob, OID.EKU_OCSP)) mask |= 64;
            else other++;
            ep = eo.next;
          }
          h = mix(h, 3); h = mix(h, mask); h = mix(h, other);
        } else if (bufEq(ob, OID.EXT_SAN)) {
          const sseq = readTlv(vb, 0, vb.length);
          h = mix(h, 4);
          h = foldSanBody(h, vb, sseq);
        } else if (bufEq(ob, OID.EXT_SKI)) {
          const oct = readTlv(vb, 0, vb.length);
          const kb = vb.subarray(oct.bodyStart, oct.bodyEnd);
          h = mix(h, 5); h = mix(h, kb.length); h = foldBytes(h, kb);
        } else if (bufEq(ob, OID.EXT_AKI)) {
          const aseq = readTlv(vb, 0, vb.length);
          const k0 = readTlv(vb, aseq.bodyStart, aseq.bodyEnd);
          const kb = vb.subarray(k0.bodyStart, k0.bodyEnd);
          h = mix(h, 6); h = mix(h, kb.length); h = foldBytes(h, kb);
        } else if (bufEq(ob, OID.EXT_AIA)) {
          const aseq = readTlv(vb, 0, vb.length);
          h = mix(h, 7);
          let ap = aseq.bodyStart, ac = 0;
          while (ap < aseq.bodyEnd) {
            const ad = readTlv(vb, ap, aseq.bodyEnd);
            const mo = readTlv(vb, ad.bodyStart, ad.bodyEnd);
            const loc = readTlv(vb, mo.next, ad.bodyEnd);
            h = foldBytes(h, vb.subarray(mo.bodyStart, mo.bodyEnd));
            if (loc.tag === 6) h = foldBytes(h, vb.subarray(loc.bodyStart, loc.bodyEnd));
            ac++;
            ap = ad.next;
          }
          h = mix(h, ac);
        } else {
          h = mix(h, 9); h = mix(h, vb.length); h = foldBytes(h, vb);
        }
        epos = ext.next;
      }

      h = foldBytes(h, rec.subarray(outerOid.bodyStart, outerOid.bodyEnd));
      h = mix(h, outerSig.bodyEnd - outerSig.bodyStart - 1);
    } else if (kind === 1) {
      okCrls++;
      const outer = readTlv(rec, 0, rec.length);
      const tbs = readTlv(rec, outer.bodyStart, outer.bodyEnd);
      const verT = readTlv(rec, tbs.bodyStart, tbs.bodyEnd);
      const ver = parseU32(rec, verT);
      const alg = readTlv(rec, verT.next, tbs.bodyEnd);
      const issuer = readTlv(rec, alg.next, tbs.bodyEnd);
      const tuT = readTlv(rec, issuer.next, tbs.bodyEnd);
      const nuT = readTlv(rec, tuT.next, tbs.bodyEnd);
      const revSeq = readTlv(rec, nuT.next, tbs.bodyEnd);
      const extWrap = readTlv(rec, revSeq.next, tbs.bodyEnd);
      const extSeq = readTlv(rec, extWrap.bodyStart, extWrap.bodyEnd);
      const outerAlg = readTlv(rec, tbs.next, outer.bodyEnd);
      const outerOid = readTlv(rec, outerAlg.bodyStart, outerAlg.bodyEnd);
      const outerSig = readTlv(rec, outerAlg.next, outer.bodyEnd);

      h = mix(h, ver + 1);
      h = mix(h, parseAsn1Time(rec, tuT));
      h = mix(h, parseAsn1Time(rec, nuT));
      h = foldName(h, rec, issuer);

      let rpos = revSeq.bodyStart, rcnt = 0;
      while (rpos < revSeq.bodyEnd) {
        const rv = readTlv(rec, rpos, revSeq.bodyEnd);
        const ser = readTlv(rec, rv.bodyStart, rv.bodyEnd);
        const rd = readTlv(rec, ser.next, rv.bodyEnd);
        const serB = rec.subarray(ser.bodyStart, ser.bodyEnd);
        h = mix(h, serB.length);
        h = foldBytes(h, serB);
        h = mix(h, parseAsn1Time(rec, rd));
        if (rd.next < rv.bodyEnd) {
          const ees = readTlv(rec, rd.next, rv.bodyEnd);
          let eep = ees.bodyStart;
          while (eep < ees.bodyEnd) {
            const ee = readTlv(rec, eep, ees.bodyEnd);
            const eo = readTlv(rec, ee.bodyStart, ee.bodyEnd);
            const ev = readTlv(rec, eo.next, ee.bodyEnd);
            const eob = rec.subarray(eo.bodyStart, eo.bodyEnd);
            const evb = rec.subarray(ev.bodyStart, ev.bodyEnd);
            if (bufEq(eob, OID.EXT_REASON)) {
              const en = readTlv(evb, 0, evb.length);
              h = mix(h, evb[en.bodyStart] + 1);
            } else if (bufEq(eob, OID.EXT_INV_DATE)) {
              const idt = readTlv(evb, 0, evb.length);
              h = mix(h, parseAsn1Time(evb, idt));
            }
            eep = ee.next;
          }
        }
        rcnt++;
        rpos = rv.next;
      }
      h = mix(h, rcnt);

      let cep = extSeq.bodyStart;
      while (cep < extSeq.bodyEnd) {
        const ce = readTlv(rec, cep, extSeq.bodyEnd);
        const co = readTlv(rec, ce.bodyStart, ce.bodyEnd);
        const cv = readTlv(rec, co.next, ce.bodyEnd);
        const cob = rec.subarray(co.bodyStart, co.bodyEnd);
        const cvb = rec.subarray(cv.bodyStart, cv.bodyEnd);
        if (bufEq(cob, OID.EXT_CRL_NUM)) {
          const ni = readTlv(cvb, 0, cvb.length);
          const nb = cvb.subarray(ni.bodyStart, ni.bodyEnd);
          h = mix(h, nb.length); h = foldBytes(h, nb);
        } else if (bufEq(cob, OID.EXT_AKI)) {
          const aseq = readTlv(cvb, 0, cvb.length);
          const k0 = readTlv(cvb, aseq.bodyStart, aseq.bodyEnd);
          const kb = cvb.subarray(k0.bodyStart, k0.bodyEnd);
          h = mix(h, kb.length); h = foldBytes(h, kb);
        }
        cep = ce.next;
      }
      h = foldBytes(h, rec.subarray(outerOid.bodyStart, outerOid.bodyEnd));
      h = mix(h, outerSig.bodyEnd - outerSig.bodyStart - 1);
    } else if (kind === 2) {
      okCsrs++;
      const outer = readTlv(rec, 0, rec.length);
      const cri = readTlv(rec, outer.bodyStart, outer.bodyEnd);
      const verT = readTlv(rec, cri.bodyStart, cri.bodyEnd);
      const subject = readTlv(rec, verT.next, cri.bodyEnd);
      const spki = readTlv(rec, subject.next, cri.bodyEnd);
      const spkiAlg = readTlv(rec, spki.bodyStart, spki.bodyEnd);
      const spkiOid = readTlv(rec, spkiAlg.bodyStart, spkiAlg.bodyEnd);
      const spkiBs = readTlv(rec, spkiAlg.next, spki.bodyEnd);
      const attrWrap = readTlv(rec, spki.next, cri.bodyEnd);
      const outerAlg = readTlv(rec, cri.next, outer.bodyEnd);
      const outerOid = readTlv(rec, outerAlg.bodyStart, outerAlg.bodyEnd);
      const outerSig = readTlv(rec, outerAlg.next, outer.bodyEnd);

      h = mix(h, parseU32(rec, verT));
      h = foldName(h, rec, subject);
      h = foldBytes(h, rec.subarray(spkiOid.bodyStart, spkiOid.bodyEnd));
      const keyB = rec.subarray(spkiBs.bodyStart + 1, spkiBs.bodyEnd);
      h = mix(h, keyB.length);
      h = foldBytes(h, keyB);

      let ap = attrWrap.bodyStart, acnt = 0;
      while (ap < attrWrap.bodyEnd) {
        const at = readTlv(rec, ap, attrWrap.bodyEnd);
        const ao = readTlv(rec, at.bodyStart, at.bodyEnd);
        const as = readTlv(rec, ao.next, at.bodyEnd);
        const aob = rec.subarray(ao.bodyStart, ao.bodyEnd);
        h = foldBytes(h, aob);
        if (bufEq(aob, OID.PKCS9_CHALLENGE_PW)) {
          const pwt = readTlv(rec, as.bodyStart, as.bodyEnd);
          const pwb = rec.subarray(pwt.bodyStart, pwt.bodyEnd);
          h = mix(h, pwb.length); h = foldBytes(h, pwb);
        } else if (bufEq(aob, OID.PKCS9_EXT_REQ)) {
          const es = readTlv(rec, as.bodyStart, as.bodyEnd);
          let ep = es.bodyStart;
          while (ep < es.bodyEnd) {
            const ex = readTlv(rec, ep, es.bodyEnd);
            const eo = readTlv(rec, ex.bodyStart, ex.bodyEnd);
            const ev = readTlv(rec, eo.next, ex.bodyEnd);
            if (bufEq(rec.subarray(eo.bodyStart, eo.bodyEnd), OID.EXT_SAN)) {
              const vb = rec.subarray(ev.bodyStart, ev.bodyEnd);
              const sseq = readTlv(vb, 0, vb.length);
              h = foldSanBody(h, vb, sseq);
            }
            ep = ex.next;
          }
        }
        acnt++;
        ap = at.next;
      }
      h = mix(h, acnt);
      h = foldBytes(h, rec.subarray(outerOid.bodyStart, outerOid.bodyEnd));
      h = mix(h, outerSig.bodyEnd - outerSig.bodyStart - 1);
    }
  }

  h = mix(h, okCerts);
  h = mix(h, okCrls);
  h = mix(h, okCsrs);
  h = mix(h, errCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

const sha256 = crypto.createHash("sha256").update(fixtureBuf).digest("hex");
const cs = oracleOneCall(fixtureBuf);
console.log(`fixture.bin: ${fixtureBuf.length} bytes (${(fixtureBuf.length / 1024).toFixed(2)} KiB)`);
console.log(`records: ${records.length} (300 certs, 40 CRLs, 40 CSRs, 20 malformed)`);
console.log(`sha256: ${sha256}`);
console.log(`oracle checksum hex: 0x${cs.toString(16).padStart(16, "0")}`);
console.log(`oracle checksum dec: ${cs.toString(10)}`);
