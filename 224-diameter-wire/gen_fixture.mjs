#!/usr/bin/env node
// Deterministic RFC 6733 Diameter AAA fixture generator and independent FNV-1a 64-bit oracle.
// Generates native RFC 6733 message_length-framed Diameter stream (no outer framing prefix).

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG (no Math.random, no wall clock)
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;
const NTP_OFFSET = 2208988800;

const FLAG_R = 0x80;
const FLAG_P = 0x40;
const AVP_V = 0x80;
const AVP_M = 0x40;
const VENDOR_3GPP = 10415;

// Command codes (all supported by diameter 0.7.1 and diameter_wire v0.1.0)
const CMD_CE = 257;
const CMD_RA = 258;
const CMD_AA = 265;
const CMD_AC = 271;
const CMD_CC = 272;
const CMD_DW = 280;

// Application IDs (all supported by diameter 0.7.1 and diameter_wire v0.1.0)
const APP_COMMON = 0;
const APP_ACCOUNTING = 3;
const APP_CREDIT_CONTROL = 4;
const APP_RX = 16777236;
const APP_GX = 16777238;

const mix = (h, v) => ((h ^ BigInt.asUintN(64, v)) * FNV_PRIME) & MASK64;

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

const foldSlice = (h, buf) => foldBytes(mix(h, BigInt(buf.length)), buf);

function pad4(len) {
  return (4 - (len & 3)) & 3;
}

function u32be(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}

function i32be(v) {
  const b = Buffer.alloc(4);
  b.writeInt32BE(v | 0, 0);
  return b;
}

function u64be(v) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt.asUintN(64, v), 0);
  return b;
}

function i64be(v) {
  const b = Buffer.alloc(8);
  b.writeBigInt64BE(BigInt(v), 0);
  return b;
}

function f32be(v) {
  const b = Buffer.alloc(4);
  b.writeFloatBE(v, 0);
  return b;
}

function f64be(v) {
  const b = Buffer.alloc(8);
  b.writeDoubleBE(v, 0);
  return b;
}

function addrIpv4(octets) {
  return Buffer.from([0, 1, octets[0], octets[1], octets[2], octets[3]]);
}

function addrIpv6(octets) {
  return Buffer.from([0, 2, ...octets]);
}

function avp(code, vendorId, flags, typeTag, payload, children = null) {
  const hasV = vendorId !== null && vendorId !== undefined;
  const f = (flags | (hasV ? AVP_V : 0)) & 0xe0;
  let body = payload;
  if (children !== null) {
    body = Buffer.concat(children.map((c) => c.wire));
  }
  const hdrLen = hasV ? 12 : 8;
  const unpaddedLen = hdrLen + body.length;
  const pad = pad4(unpaddedLen);
  const wire = Buffer.alloc(unpaddedLen + pad);
  wire.writeUInt32BE(code >>> 0, 0);
  wire[4] = f;
  wire[5] = (unpaddedLen >>> 16) & 0xff;
  wire[6] = (unpaddedLen >>> 8) & 0xff;
  wire[7] = unpaddedLen & 0xff;
  if (hasV) {
    wire.writeUInt32BE(vendorId >>> 0, 8);
  }
  body.copy(wire, hdrLen);
  return { code, vendorId: hasV ? vendorId : null, flags: f, length: unpaddedLen, typeTag, body, children, wire };
}

function avpOctets(code, vid, flags, buf) { return avp(code, vid, flags, 1, buf); }
function avpI32(code, vid, flags, v) { return avp(code, vid, flags, 2, i32be(v)); }
function avpI64(code, vid, flags, v) { return avp(code, vid, flags, 3, i64be(v)); }
function avpU32(code, vid, flags, v) { return avp(code, vid, flags, 4, u32be(v)); }
function avpU64(code, vid, flags, v) { return avp(code, vid, flags, 5, u64be(v)); }
function avpF32(code, vid, flags, v) { return avp(code, vid, flags, 6, f32be(v)); }
function avpF64(code, vid, flags, v) { return avp(code, vid, flags, 7, f64be(v)); }
function avpEnum(code, vid, flags, v) { return avp(code, vid, flags, 8, i32be(v)); }
function avpTime(code, vid, flags, unixSec) { return avp(code, vid, flags, 9, u32be((unixSec + NTP_OFFSET) >>> 0)); }
function avpUtf8(code, vid, flags, s) { return avp(code, vid, flags, 10, Buffer.from(s, 'utf8')); }
function avpId(code, vid, flags, s) { return avp(code, vid, flags, 11, Buffer.from(s, 'utf8')); }
function avpUri(code, vid, flags, s) { return avp(code, vid, flags, 12, Buffer.from(s, 'utf8')); }
function avpAddr(code, vid, flags, buf) { return avp(code, vid, flags, 13, buf); }
function avpGrouped(code, vid, flags, children) { return avp(code, vid, flags, 14, Buffer.alloc(0), children); }

function buildMessage(flags, cmdCode, appId, hbh, e2e, avps) {
  const body = Buffer.concat(avps.map((a) => a.wire));
  const length = 20 + body.length;
  const hdr = Buffer.alloc(20);
  hdr[0] = 1;
  hdr[1] = (length >>> 16) & 0xff;
  hdr[2] = (length >>> 8) & 0xff;
  hdr[3] = length & 0xff;
  hdr[4] = flags & 0xf0;
  hdr[5] = (cmdCode >>> 16) & 0xff;
  hdr[6] = (cmdCode >>> 8) & 0xff;
  hdr[7] = cmdCode & 0xff;
  hdr.writeUInt32BE(appId >>> 0, 8);
  hdr.writeUInt32BE(hbh >>> 0, 12);
  hdr.writeUInt32BE(e2e >>> 0, 16);
  return Buffer.concat([hdr, body]);
}

const REALMS = [
  'epc.blood-libs.example',
  'ims.blood-libs.example',
  'ocs.blood-libs.example',
  'pcrf.blood-libs.example',
  'roam.blood-libs.example',
];

const HOSTS = [
  'pgw01.epc.blood-libs.example',
  'pgw02.epc.blood-libs.example',
  'dra01.core.blood-libs.example',
  'ocs01.ocs.blood-libs.example',
  'pcrf01.pcrf.blood-libs.example',
  'af01.ims.blood-libs.example',
];

const APNS = ['internet.mnc001.mcc310.gprs', 'ims.mnc001.mcc310.gprs', 'iot.mnc010.mcc724.gprs', 'enterprise.apn.example'];
const SERVICE_CONTEXTS = ['32251@3gpp.org', '32260@3gpp.org', '32274@3gpp.org'];
const CURRENCIES = [840, 978, 986, 826];
const FLOAT32_RATES = [0.25, 1.5, -0.75, 2.125, 0.0625, 3.5];
const FLOAT64_PREC = [0.00125, 1.000000125, -0.00048828125, 12.3456789012345, 99.95, 0.125];

function generateMessages() {
  const rng = makeRng(0x22404449);
  const pick = (arr) => arr[rng() % arr.length];
  const randBytes = (len) => {
    const b = Buffer.alloc(len);
    for (let i = 0; i < len; i++) b[i] = rng() & 0xff;
    return b;
  };

  const chunks = [];
  const counts = { cer: 0, cea: 0, ccr: 0, cca: 0, aar: 0, aaa: 0, acr: 0, rar: 0, dwr: 0, dwa: 0 };
  const SESSIONS = 72; // 72 * 8 = 576 messages (~221 KiB)
  const baseUnix = 1735689600; // 2025-01-01T00:00:00Z

  for (let s = 0; s < SESSIONS; s++) {
    const originHost = HOSTS[s % HOSTS.length];
    const destHost = HOSTS[(s + 3) % HOSTS.length];
    const originRealm = REALMS[s % REALMS.length];
    const destRealm = REALMS[(s + 2) % REALMS.length];
    const sessionId = `${originHost};${1700000 + s};${(s * 17 + 3) >>> 0}`;
    const msisdn = `55119${String(10000000 + (rng() % 89999999))}`;
    const imsi = `72405${String(1000000000 + (rng() % 899999999))}`;
    const ts = baseUnix + s * 317 + (rng() % 60);
    const hbhBase = (0x10000000 + s * 16) >>> 0;
    const e2eBase = (0x80000000 + s * 16) >>> 0;
    const ip4 = [10, (s >> 3) & 0xff, (s & 0x07) + 1, (rng() % 250) + 1];
    const ip6 = [0x20, 0x01, 0x0d, 0xb8, 0x00, s & 0xff, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, (s >> 4) & 0xff, (s & 0x0f) + 1];

    // 1. CER (Capabilities-Exchange-Request)
    chunks.push(buildMessage(FLAG_R, CMD_CE, APP_COMMON, hbhBase, e2eBase, [
      avpId(264, null, AVP_M, originHost),
      avpId(296, null, AVP_M, originRealm),
      avpAddr(257, null, AVP_M, addrIpv4(ip4)),
      avpAddr(257, null, AVP_M, addrIpv6(ip6)),
      avpU32(266, null, AVP_M, VENDOR_3GPP),
      avpUtf8(269, null, 0, 'blood-libs-diameter-gen/0.1'),
      avpU32(278, null, AVP_M, (1000 + s) >>> 0),
      avpU32(265, null, AVP_M, VENDOR_3GPP),
      avpU32(258, null, AVP_M, APP_CREDIT_CONTROL),
      avpU32(299, null, AVP_M, 0),
      avpGrouped(260, null, AVP_M, [
        avpU32(266, null, AVP_M, VENDOR_3GPP),
        avpU32(258, null, AVP_M, APP_GX),
      ]),
      avpU32(267, null, 0, 10203),
    ]));
    counts.cer++;

    // 2. CEA (Capabilities-Exchange-Answer)
    chunks.push(buildMessage(0, CMD_CE, APP_COMMON, hbhBase, e2eBase, [
      avpU32(268, null, AVP_M, 2001),
      avpId(264, null, AVP_M, destHost),
      avpId(296, null, AVP_M, destRealm),
      avpAddr(257, null, AVP_M, addrIpv4([10, 200, s & 0xff, 10])),
      avpAddr(257, null, AVP_M, addrIpv6([0x20, 0x01, 0x0d, 0xb8, 0xde, 0xad, 0x00, 0x02, 0, 0, 0, 0, 0, 0, 0, (s & 0xff) || 1])),
      avpU32(266, null, AVP_M, VENDOR_3GPP),
      avpUtf8(269, null, 0, 'diameter-ocs-peer/2.4'),
      avpU32(278, null, AVP_M, (2000 + s) >>> 0),
      avpU32(265, null, AVP_M, VENDOR_3GPP),
      avpU32(258, null, AVP_M, APP_CREDIT_CONTROL),
      avpU32(267, null, 0, 20400),
    ]));
    counts.cea++;

    // 3. CCR (Credit-Control-Request with 4-level Grouped + 3GPP Vendor-Specific + Float32/Float64)
    const reqType = (s % 3) + 1;
    const reqNum = (s % 5);
    const totalOct = BigInt(1_048_576) * BigInt((rng() % 512) + 1);
    const inOct = totalOct / 3n;
    const outOct = totalOct - inOct;
    const moneyDigits = BigInt((s % 2 === 0 ? 1 : -1) * (10000 + (rng() % 900000)));
    const tzOffset = ((s % 25) - 12) * 3600;

    chunks.push(buildMessage(FLAG_R | FLAG_P, CMD_CC, APP_CREDIT_CONTROL, hbhBase + 1, e2eBase + 1, [
      avpUtf8(263, null, AVP_M, sessionId),
      avpId(264, null, AVP_M, originHost),
      avpId(296, null, AVP_M, originRealm),
      avpId(283, null, AVP_M, destRealm),
      avpId(293, null, AVP_M, destHost),
      avpU32(258, null, AVP_M, APP_CREDIT_CONTROL),
      avpUtf8(461, null, AVP_M, pick(SERVICE_CONTEXTS)),
      avpEnum(416, null, AVP_M, reqType),
      avpU32(415, null, AVP_M, reqNum),
      avpUtf8(1, null, AVP_M, `sub-${s}@${originRealm}`),
      avpTime(55, null, AVP_M, ts),
      avpOctets(411, null, 0, randBytes(10 + (s % 5))),
      avpEnum(301, null, 0, s % 16),
      avpEnum(455, null, AVP_M, 1),
      avpGrouped(443, null, AVP_M, [
        avpEnum(450, null, AVP_M, 0),
        avpUtf8(444, null, AVP_M, msisdn),
      ]),
      avpGrouped(443, null, AVP_M, [
        avpEnum(450, null, AVP_M, 1),
        avpUtf8(444, null, AVP_M, imsi),
      ]),
      avpGrouped(458, null, 0, [
        avpEnum(459, null, 0, 0),
        avpOctets(460, null, 0, Buffer.from(`35391805${String(10000000 + s)}`, 'ascii')),
      ]),
      avpGrouped(456, null, AVP_M, [
        avpU32(432, null, AVP_M, 100 + (s % 10)),
        avpU32(439, null, AVP_M, 1000 + (s % 4)),
        avpGrouped(437, null, AVP_M, [
          avpU32(420, null, AVP_M, 300 + (s % 120)),
          avpU64(421, null, AVP_M, totalOct),
          avpGrouped(413, null, AVP_M, [
            avpGrouped(445, null, AVP_M, [
              avpI64(447, null, AVP_M, moneyDigits),
              avpI32(429, null, AVP_M, -4),
            ]),
            avpU32(425, null, AVP_M, pick(CURRENCIES)),
          ]),
        ]),
        avpGrouped(446, null, AVP_M, [
          avpEnum(452, null, AVP_M, s % 3),
          avpU64(412, null, AVP_M, inOct),
          avpU64(414, null, AVP_M, outOct),
          avpU64(417, null, AVP_M, BigInt(10 + (s % 50))),
        ]),
      ]),
      avpGrouped(873, VENDOR_3GPP, AVP_M, [
        avpGrouped(874, VENDOR_3GPP, AVP_M, [
          avpUtf8(30, null, AVP_M, pick(APNS)),
          avpI32(571, VENDOR_3GPP, 0, tzOffset),
          avpF32(9901, VENDOR_3GPP, 0, pick(FLOAT32_RATES)),
          avpF64(9902, VENDOR_3GPP, 0, pick(FLOAT64_PREC)),
        ]),
      ]),
      avpGrouped(284, null, AVP_M, [
        avpId(280, null, AVP_M, 'dra01.core.blood-libs.example'),
        avpOctets(33, null, AVP_M, randBytes(12)),
      ]),
      avpId(282, null, AVP_M, originHost),
    ]));
    counts.ccr++;

    // 4. CCA (Credit-Control-Answer with Granted-Service-Unit + Cost-Information + DOIC)
    chunks.push(buildMessage(FLAG_P, CMD_CC, APP_CREDIT_CONTROL, hbhBase + 1, e2eBase + 1, [
      avpUtf8(263, null, AVP_M, sessionId),
      avpU32(268, null, AVP_M, 2001),
      avpId(264, null, AVP_M, destHost),
      avpId(296, null, AVP_M, destRealm),
      avpU32(258, null, AVP_M, APP_CREDIT_CONTROL),
      avpEnum(416, null, AVP_M, reqType),
      avpU32(415, null, AVP_M, reqNum),
      avpEnum(418, null, AVP_M, 1),
      avpEnum(427, null, AVP_M, 1),
      avpGrouped(456, null, AVP_M, [
        avpU32(432, null, AVP_M, 100 + (s % 10)),
        avpU32(268, null, AVP_M, 2001),
        avpU32(448, null, AVP_M, 3600),
        avpGrouped(431, null, AVP_M, [
          avpTime(451, null, AVP_M, ts + 3600),
          avpU32(420, null, AVP_M, 1800),
          avpU64(421, null, AVP_M, totalOct * 2n),
          avpU64(412, null, AVP_M, inOct * 2n),
          avpU64(414, null, AVP_M, outOct * 2n),
        ]),
        avpGrouped(457, null, AVP_M, [
          avpU32(453, null, AVP_M, (s % 4) + 1),
          avpEnum(454, null, AVP_M, 2),
          avpGrouped(445, null, AVP_M, [
            avpI64(447, null, AVP_M, BigInt(500000 + s * 13)),
            avpI32(429, null, AVP_M, -2),
          ]),
        ]),
      ]),
      avpGrouped(423, null, AVP_M, [
        avpGrouped(445, null, AVP_M, [
          avpI64(447, null, AVP_M, BigInt(250 + s)),
          avpI32(429, null, AVP_M, -2),
        ]),
        avpU32(425, null, AVP_M, pick(CURRENCIES)),
        avpUtf8(424, null, AVP_M, 'MB'),
      ]),
      avpGrouped(621, null, 0, [
        avpU64(622, null, 0, 1n),
      ]),
      avpGrouped(623, null, 0, [
        avpU64(624, null, 0, BigInt(1000 + s)),
        avpEnum(626, null, 0, 0),
        avpU32(627, null, 0, (s % 5) * 5),
        avpU32(625, null, 0, 30),
      ]),
    ]));
    counts.cca++;

    // 5. AAR (3GPP Rx AA-Request)
    chunks.push(buildMessage(FLAG_R | FLAG_P, CMD_AA, APP_RX, hbhBase + 2, e2eBase + 2, [
      avpUtf8(263, null, AVP_M, `${sessionId};rx`),
      avpU32(258, null, AVP_M, APP_RX),
      avpId(264, null, AVP_M, 'af01.ims.blood-libs.example'),
      avpId(296, null, AVP_M, 'ims.blood-libs.example'),
      avpId(283, null, AVP_M, 'pcrf.blood-libs.example'),
      avpUtf8(1, null, AVP_M, `sip:${msisdn}@ims.blood-libs.example`),
      avpOctets(25, null, AVP_M, randBytes(16)),
      avpEnum(274, null, AVP_M, 3),
      avpU32(291, null, AVP_M, 7200),
      avpU32(276, null, AVP_M, 300),
      avpEnum(277, null, AVP_M, 0),
      avpTime(55, null, AVP_M, ts + 2),
      avpGrouped(440, null, 0, [
        avpU32(441, null, 0, 10 + (s % 8)),
        avpOctets(442, null, 0, randBytes(11 + (s % 6))),
      ]),
    ]));
    counts.aar++;

    // 6. AAA (3GPP Rx AA-Answer with DiameterURI Redirect-Host)
    chunks.push(buildMessage(FLAG_P, CMD_AA, APP_RX, hbhBase + 2, e2eBase + 2, [
      avpUtf8(263, null, AVP_M, `${sessionId};rx`),
      avpU32(268, null, AVP_M, 2001),
      avpId(264, null, AVP_M, 'pcrf01.pcrf.blood-libs.example'),
      avpId(296, null, AVP_M, 'pcrf.blood-libs.example'),
      avpU32(258, null, AVP_M, APP_RX),
      avpUri(292, null, AVP_M, `aaa://${destHost}:3868;transport=tcp`),
      avpEnum(261, null, AVP_M, 2),
      avpU32(262, null, AVP_M, 600),
      avpU32(27, null, AVP_M, 3600),
      avpU32(270, null, AVP_M, 1),
      avpEnum(271, null, AVP_M, 1),
    ]));
    counts.aaa++;

    // 7. Alternating ACR (Accounting) and RAR (3GPP Gx Re-Auth with Vendor-Specific Float32/Float64)
    if (s % 2 === 0) {
      chunks.push(buildMessage(FLAG_R | FLAG_P, CMD_AC, APP_ACCOUNTING, hbhBase + 3, e2eBase + 3, [
        avpUtf8(263, null, AVP_M, `${sessionId};acct`),
        avpId(264, null, AVP_M, originHost),
        avpId(296, null, AVP_M, originRealm),
        avpId(283, null, AVP_M, destRealm),
        avpEnum(480, null, AVP_M, (s % 4) + 1),
        avpU32(485, null, AVP_M, s >>> 0),
        avpU32(259, null, AVP_M, APP_ACCOUNTING),
        avpOctets(44, null, AVP_M, randBytes(14)),
        avpUtf8(50, null, AVP_M, `multi-sess-${s}`),
        avpU64(287, null, AVP_M, BigInt(100000 + s * 7)),
        avpU32(85, null, AVP_M, 600),
        avpEnum(483, null, AVP_M, 1),
        avpTime(55, null, AVP_M, ts + 5),
      ]));
      counts.acr++;
    } else {
      chunks.push(buildMessage(FLAG_R | FLAG_P, CMD_RA, APP_GX, hbhBase + 3, e2eBase + 3, [
        avpUtf8(263, null, AVP_M, `${sessionId};gx`),
        avpId(264, null, AVP_M, 'pcrf01.pcrf.blood-libs.example'),
        avpId(296, null, AVP_M, 'pcrf.blood-libs.example'),
        avpId(283, null, AVP_M, originRealm),
        avpId(293, null, AVP_M, originHost),
        avpU32(258, null, AVP_M, APP_GX),
        avpEnum(285, null, AVP_M, 1),
        avpGrouped(873, VENDOR_3GPP, AVP_M, [
          avpGrouped(874, VENDOR_3GPP, AVP_M, [
            avpUtf8(30, null, AVP_M, pick(APNS)),
            avpI32(571, VENDOR_3GPP, 0, -10800),
            avpF32(9901, VENDOR_3GPP, 0, pick(FLOAT32_RATES)),
            avpF64(9902, VENDOR_3GPP, 0, pick(FLOAT64_PREC)),
          ]),
        ]),
      ]));
      counts.rar++;
    }

    // 8. Alternating DWR and DWA (Device-Watchdog)
    if (s % 2 === 0) {
      chunks.push(buildMessage(FLAG_R, CMD_DW, APP_COMMON, hbhBase + 4, e2eBase + 4, [
        avpId(264, null, AVP_M, originHost),
        avpId(296, null, AVP_M, originRealm),
        avpU32(278, null, AVP_M, (1000 + s) >>> 0),
      ]));
      counts.dwr++;
    } else {
      chunks.push(buildMessage(0, CMD_DW, APP_COMMON, hbhBase + 4, e2eBase + 4, [
        avpU32(268, null, AVP_M, 2001),
        avpId(264, null, AVP_M, destHost),
        avpId(296, null, AVP_M, destRealm),
        avpU32(278, null, AVP_M, (2000 + s) >>> 0),
        avpGrouped(297, null, AVP_M, [
          avpU32(266, null, AVP_M, VENDOR_3GPP),
          avpU32(298, null, AVP_M, 2001),
        ]),
      ]));
      counts.dwa++;
    }
  }

  return { data: Buffer.concat(chunks), counts };
}

// Independent Wire Oracle (parses fixture.bin from scratch with zero shared state)
const STANDARD_TYPES = new Map([
  // Base + Credit-Control + DOIC + DRMP (vendor = 0)
  ['0:1', 10], ['0:25', 1], ['0:27', 4], ['0:30', 10], ['0:33', 1], ['0:44', 1],
  ['0:50', 10], ['0:55', 9], ['0:85', 4], ['0:257', 13], ['0:258', 4], ['0:259', 4],
  ['0:260', 14], ['0:261', 8], ['0:262', 4], ['0:263', 10], ['0:264', 11], ['0:265', 4],
  ['0:266', 4], ['0:267', 4], ['0:268', 4], ['0:269', 10], ['0:270', 4], ['0:271', 8],
  ['0:272', 4], ['0:273', 8], ['0:274', 8], ['0:276', 4], ['0:277', 8], ['0:278', 4],
  ['0:279', 14], ['0:280', 11], ['0:281', 10], ['0:282', 11], ['0:283', 11], ['0:284', 14],
  ['0:285', 8], ['0:287', 5], ['0:291', 4], ['0:292', 12], ['0:293', 11], ['0:294', 11],
  ['0:295', 8], ['0:296', 11], ['0:297', 14], ['0:298', 4], ['0:299', 4], ['0:301', 8],
  ['0:411', 1], ['0:412', 5], ['0:413', 14], ['0:414', 5], ['0:415', 4], ['0:416', 8],
  ['0:417', 5], ['0:418', 8], ['0:419', 5], ['0:420', 4], ['0:421', 5], ['0:422', 8],
  ['0:423', 14], ['0:424', 10], ['0:425', 4], ['0:426', 8], ['0:427', 8], ['0:428', 8],
  ['0:429', 2], ['0:430', 14], ['0:431', 14], ['0:432', 4], ['0:433', 8], ['0:434', 14],
  ['0:435', 10], ['0:436', 8], ['0:437', 14], ['0:439', 4], ['0:440', 14], ['0:441', 4],
  ['0:442', 1], ['0:443', 14], ['0:444', 10], ['0:445', 14], ['0:446', 14], ['0:447', 3],
  ['0:448', 4], ['0:449', 8], ['0:450', 8], ['0:451', 9], ['0:452', 8], ['0:453', 4],
  ['0:454', 8], ['0:455', 8], ['0:456', 14], ['0:457', 14], ['0:458', 14], ['0:459', 8],
  ['0:460', 1], ['0:461', 10], ['0:480', 8], ['0:483', 8], ['0:485', 4],
  ['0:621', 14], ['0:622', 5], ['0:623', 14], ['0:624', 5], ['0:625', 4], ['0:626', 8], ['0:627', 4],
  // 3GPP Vendor-Specific (10415)
  ['10415:571', 2], ['10415:873', 14], ['10415:874', 14],
  ['10415:9901', 6], ['10415:9902', 7],
]);

function oracleFoldAvpList(h0, buf, start, end) {
  let h = h0;
  let pos = start;
  let count = 0n;
  while (pos < end) {
    if (end - pos < 8) throw new Error('truncated avp header');
    const code = buf.readUInt32BE(pos);
    const flags = buf[pos + 4];
    const len = (buf[pos + 5] << 16) | (buf[pos + 6] << 8) | buf[pos + 7];
    const hasV = (flags & 0x80) !== 0;
    const hdrLen = hasV ? 12 : 8;
    if (len < hdrLen || pos + len > end) throw new Error(`bad avp len ${len} for ${code}`);
    const vid = hasV ? buf.readUInt32BE(pos + 8) : null;
    const pad = pad4(len);
    for (let k = 0; k < pad; k++) {
      if (buf[pos + len + k] !== 0) throw new Error('non-zero padding');
    }
    const payload = buf.subarray(pos + hdrLen, pos + len);
    pos += len + pad;

    h = mix(h, BigInt(code));
    h = mix(h, BigInt(flags));
    h = mix(h, BigInt(len));
    if (vid !== null) {
      h = mix(mix(h, 1n), BigInt(vid));
    } else {
      h = mix(h, 0n);
    }

    const key = `${vid === null ? 0 : vid}:${code}`;
    const tag = STANDARD_TYPES.get(key);
    if (!tag) throw new Error(`unknown AVP in oracle: ${key}`);

    h = mix(h, BigInt(tag));
    switch (tag) {
      case 1: // OctetString
      case 10: // UTF8String
      case 11: // Identity
      case 12: // DiameterURI
      case 13: // Address (2-byte family + octets)
        h = foldSlice(h, payload);
        break;
      case 2: // Integer32
      case 8: // Enumerated
        if (payload.length !== 4) throw new Error('expected 4B');
        h = mix(h, BigInt(payload.readInt32BE(0) >>> 0));
        break;
      case 3: // Integer64
        if (payload.length !== 8) throw new Error('expected 8B');
        h = mix(h, BigInt.asUintN(64, payload.readBigInt64BE(0)));
        break;
      case 4: // Unsigned32
      case 6: // Float32 bits
        if (payload.length !== 4) throw new Error('expected 4B');
        h = mix(h, BigInt(payload.readUInt32BE(0)));
        break;
      case 5: // Unsigned64
      case 7: // Float64 bits
        if (payload.length !== 8) throw new Error('expected 8B');
        h = mix(h, payload.readBigUInt64BE(0));
        break;
      case 9: // Time -> unix seconds
        if (payload.length !== 4) throw new Error('expected 4B');
        h = mix(h, BigInt.asUintN(64, BigInt(payload.readUInt32BE(0)) - BigInt(NTP_OFFSET)));
        break;
      case 14: // Grouped
        h = oracleFoldAvpList(h, buf, pos - pad - payload.length, pos - pad);
        break;
      default:
        throw new Error(`unexpected tag ${tag}`);
    }
    count++;
  }
  return mix(h, count);
}

function oracleOneCall(buf) {
  let pos = 0;
  let h = FNV_OFFSET;
  let msgCount = 0n;
  while (pos < buf.length) {
    if (buf.length - pos < 20) throw new Error('truncated header');
    const ver = buf[pos];
    if (ver !== 1) throw new Error(`bad version ${ver}`);
    const mlen = (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3];
    if (mlen < 20 || (mlen & 3) !== 0 || pos + mlen > buf.length) throw new Error(`bad mlen ${mlen}`);
    const flags = buf[pos + 4];
    const cmd = (buf[pos + 5] << 16) | (buf[pos + 6] << 8) | buf[pos + 7];
    const appId = buf.readUInt32BE(pos + 8);
    const hbh = buf.readUInt32BE(pos + 12);
    const e2e = buf.readUInt32BE(pos + 16);

    h = mix(h, BigInt(mlen));
    h = mix(h, BigInt(flags));
    h = mix(h, BigInt(cmd));
    h = mix(h, BigInt(appId));
    h = mix(h, BigInt(hbh));
    h = mix(h, BigInt(e2e));

    h = oracleFoldAvpList(h, buf, pos + 20, pos + mlen);
    pos += mlen;
    msgCount++;
  }
  if (msgCount === 0n) return REJECTED;
  h = mix(h, msgCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

const { data, counts } = generateMessages();
writeFileSync(OUT_PATH, data);
const sha256 = createHash('sha256').update(data).digest('hex');
const checksum = oracleOneCall(data);
const totalMsgs = Object.values(counts).reduce((a, b) => a + b, 0);

console.log(JSON.stringify({
  out: OUT_PATH,
  bytes: data.length,
  kib: +(data.length / 1024).toFixed(2),
  messages: totalMsgs,
  counts,
  sha256,
  fnv1a_hex: `0x${checksum.toString(16).padStart(16, '0')}`,
  fnv1a_dec: checksum.toString(10),
}, null, 2));
