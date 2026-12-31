#!/usr/bin/env node
// Deterministic fixture generator and independent HAProxy PROXY Protocol v1/v2 wire oracle
// for 124-socks-proxy-wire.
//
// Produces 1,650 u16_be length-prefixed HAProxy PROXY Protocol packets (~180 KiB total):
//   - 400 x v1 TCP4
//   - 400 x v1 TCP6 (full 8-group, RFC 5952 compressed, leading/trailing ::, IPv4-embedded)
//   - 100 x v1 UNKNOWN (short & extended up to 107 bytes)
//   - 350 x v2 IPv4 + TLVs (ALPN, Authority, valid CRC32C, SSL + sub-TLVs, UniqueId, NoOp, NetNs, AWS VPCE)
//   - 350 x v2 IPv6 + TLVs (same realistic TLV mix with valid Castagnoli CRC32C)
//   -  50 x v2 LOCAL/UNSPEC (25x len=0) + UNIX (25x 216-byte paths + TLVs + valid CRC32C)
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (SplitMix64, zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x1240a9c37f4a7c15n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}
function nextRange(max) {
  return nextU32() % max;
}
function nextU8() {
  return nextU32() & 0xff;
}
function nextU16() {
  return nextU32() & 0xffff;
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit wrapping oracle (exact WORKLOAD.md contract)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & U64_MASK)) * FNV_PRIME) & U64_MASK;
}
function foldBytes(h, bytes) {
  let acc = h;
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc ^ BigInt(bytes[i])) * FNV_PRIME) & U64_MASK;
  }
  return acc;
}

// ---------------------------------------------------------------------------
// Castagnoli CRC-32C (polynomial 0x82F63B78, RFC 3720 / HAProxy PP2_TYPE_CRC32C)
// ---------------------------------------------------------------------------
const CRC32C_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i >>> 0;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? ((c >>> 1) ^ 0x82f63b78) >>> 0 : c >>> 1;
  }
  CRC32C_TABLE[i] = c;
}
function crc32c(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (CRC32C_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

// Sanity check against standard Castagnoli test vector "123456789" -> 0xE3069283
if (crc32c(Buffer.from("123456789")) !== 0xe3069283) {
  throw new Error("CRC32C self-test failed");
}

// ---------------------------------------------------------------------------
// Address helpers (generate raw octets + valid text representations)
// ---------------------------------------------------------------------------
function randIpv4() {
  return Uint8Array.from([nextU8(), nextU8(), nextU8(), nextU8()]);
}
function ipv4Text(octets) {
  return `${octets[0]}.${octets[1]}.${octets[2]}.${octets[3]}`;
}

function segmentsToOctets(segs) {
  const out = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    out[i * 2] = (segs[i] >>> 8) & 0xff;
    out[i * 2 + 1] = segs[i] & 0xff;
  }
  return out;
}

function formatIpv6Canonical(segs) {
  let bestStart = 8;
  let bestLen = 0;
  let curStart = 0;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (segs[i] === 0) {
      if (curLen === 0) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestLen = curLen;
        bestStart = curStart;
      }
    } else {
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    bestStart = 8;
    bestLen = 0;
  }
  let out = "";
  for (let j = 0; j < 8; ) {
    if (bestLen >= 2 && j === bestStart) {
      out += "::";
      j += bestLen;
      continue;
    }
    if (j > 0 && !(bestLen >= 2 && j === bestStart + bestLen)) {
      out += ":";
    }
    out += segs[j].toString(16);
    j++;
  }
  return out;
}

function randIpv6AndText() {
  const style = nextRange(5);
  const segs = new Uint16Array(8);
  if (style === 0) {
    // Full 8 non-zero segments
    for (let i = 0; i < 8; i++) segs[i] = 1 + nextRange(0xffff);
    const text = Array.from(segs, (s) => s.toString(16)).join(":");
    return { octets: segmentsToOctets(segs), text };
  }
  if (style === 1) {
    // 2001:db8::<host>
    segs[0] = 0x2001;
    segs[1] = 0x0db8;
    segs[6] = nextU16();
    segs[7] = 1 + nextRange(0xfffe);
    return { octets: segmentsToOctets(segs), text: formatIpv6Canonical(segs) };
  }
  if (style === 2) {
    // Leading compression ::a:b or ::1
    segs[6] = nextRange(3) === 0 ? 0 : nextU16();
    segs[7] = 1 + nextRange(0xfffe);
    return { octets: segmentsToOctets(segs), text: formatIpv6Canonical(segs) };
  }
  if (style === 3) {
    // Trailing compression fe80:xxxx::
    segs[0] = 0xfe80;
    segs[1] = 1 + nextRange(0xfffe);
    return { octets: segmentsToOctets(segs), text: formatIpv6Canonical(segs) };
  }
  // IPv4-mapped ::ffff:a.b.c.d
  const v4 = randIpv4();
  segs[5] = 0xffff;
  segs[6] = (v4[0] << 8) | v4[1];
  segs[7] = (v4[2] << 8) | v4[3];
  return { octets: segmentsToOctets(segs), text: `::ffff:${ipv4Text(v4)}` };
}

function randIpv6Octets() {
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = nextU8();
  return out;
}

// ---------------------------------------------------------------------------
// Realistic vocabularies for v2 TLVs
// ---------------------------------------------------------------------------
const ALPNS = ["h2", "http/1.1", "h3", "grpc-exp", "mqtt"];
const AUTHORITIES = [
  "api.example.com",
  "edge-sa-east.internal",
  "checkout.shop.example.org",
  "ws.realtime.net",
  "cdn-04.media.example.io",
  "auth.corp.local",
];
const SSL_VERSIONS = ["TLSv1.3", "TLSv1.2"];
const SSL_CIPHERS = [
  "TLS_AES_256_GCM_SHA384",
  "TLS_AES_128_GCM_SHA256",
  "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
];
const SSL_CNS = [
  "svc-payments.internal",
  "edge-proxy-07.prod",
  "partner-gw.example.net",
  "client-mtls-42.corp",
];
const SSL_SIG_ALGS = ["SHA256", "SHA384", "ED25519"];
const SSL_KEY_ALGS = ["EC256", "RSA2048", "RSA4096"];
const NETNS_NAMES = ["/var/run/netns/edge", "/var/run/netns/tenant-a", "/var/run/netns/ingress"];
const UNIX_SRCS = [
  "/run/haproxy/frontend-01.sock",
  "/var/run/envoy/listener.sock",
  "/tmp/proxy-client.sock",
];
const UNIX_DSTS = [
  "/run/backend/upstream-a.sock",
  "/var/run/app/worker.sock",
  "/tmp/proxy-server.sock",
];

function hexChars(len) {
  const digits = "0123456789abcdef";
  let s = "";
  for (let i = 0; i < len; i++) s += digits[nextRange(16)];
  return s;
}

function encodeTlv(kind, valueBuf) {
  const out = Buffer.allocUnsafe(3 + valueBuf.length);
  out[0] = kind;
  out.writeUInt16BE(valueBuf.length, 1);
  valueBuf.copy(out, 3);
  return out;
}

function buildSslTlv() {
  const hasCert = nextRange(2) === 1;
  const client = hasCert ? 0x07 : 0x01;
  const verify = hasCert ? 0 : 1;
  const subTlvs = [];
  subTlvs.push({ kind: 0x21, val: Buffer.from(SSL_VERSIONS[nextRange(SSL_VERSIONS.length)]) });
  if (hasCert) {
    subTlvs.push({ kind: 0x22, val: Buffer.from(SSL_CNS[nextRange(SSL_CNS.length)]) });
  }
  subTlvs.push({ kind: 0x23, val: Buffer.from(SSL_CIPHERS[nextRange(SSL_CIPHERS.length)]) });
  if (nextRange(2) === 1) {
    subTlvs.push({ kind: 0x24, val: Buffer.from(SSL_SIG_ALGS[nextRange(SSL_SIG_ALGS.length)]) });
    subTlvs.push({ kind: 0x25, val: Buffer.from(SSL_KEY_ALGS[nextRange(SSL_KEY_ALGS.length)]) });
  }
  const subBuf = Buffer.concat(subTlvs.map((s) => encodeTlv(s.kind, s.val)));
  const sslPayload = Buffer.allocUnsafe(5 + subBuf.length);
  sslPayload[0] = client;
  sslPayload.writeUInt32BE(verify, 1);
  subBuf.copy(sslPayload, 5);
  return { kind: 0x20, val: sslPayload, ssl: { client, verify, subTlvs } };
}

const V2_SIG = Buffer.from([
  0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a,
]);

function buildV2Packet(spec) {
  const { command, family, protocol, addrBuf, tlvs, includeCrc } = spec;
  const tlvRecords = tlvs.map((t) => ({ ...t }));
  let crcIndex = -1;
  if (includeCrc) {
    // Place CRC32C either at start, middle, or end deterministically
    const insertAt = nextRange(tlvRecords.length + 1);
    tlvRecords.splice(insertAt, 0, { kind: 0x03, val: Buffer.alloc(4, 0), isCrc: true });
    crcIndex = insertAt;
  }

  const encodedTlvs = tlvRecords.map((t) => encodeTlv(t.kind, t.val));
  const tlvBlock = Buffer.concat(encodedTlvs);
  const payloadLen = addrBuf.length + tlvBlock.length;
  const pkt = Buffer.allocUnsafe(16 + payloadLen);
  V2_SIG.copy(pkt, 0);
  pkt[12] = 0x20 | command;
  pkt[13] = family | protocol;
  pkt.writeUInt16BE(payloadLen, 14);
  addrBuf.copy(pkt, 16);
  tlvBlock.copy(pkt, 16 + addrBuf.length);

  let verifiedCrc = null;
  if (crcIndex >= 0) {
    let off = 16 + addrBuf.length;
    for (let i = 0; i < crcIndex; i++) off += encodedTlvs[i].length;
    const crcValOff = off + 3;
    const crc = crc32c(pkt);
    pkt.writeUInt32BE(crc, crcValOff);
    tlvRecords[crcIndex].val = Buffer.from([
      (crc >>> 24) & 0xff,
      (crc >>> 16) & 0xff,
      (crc >>> 8) & 0xff,
      crc & 0xff,
    ]);
    verifiedCrc = crc;
  }

  return { pkt, tlvRecords, verifiedCrc };
}

function buildRichTlvs() {
  const tlvs = [];
  tlvs.push({ kind: 0x01, val: Buffer.from(ALPNS[nextRange(ALPNS.length)]) });
  tlvs.push({ kind: 0x02, val: Buffer.from(AUTHORITIES[nextRange(AUTHORITIES.length)]) });
  if (nextRange(3) !== 0) {
    tlvs.push(buildSslTlv());
  }
  if (nextRange(2) === 1) {
    const uid = Buffer.allocUnsafe(8 + nextRange(9));
    for (let i = 0; i < uid.length; i++) uid[i] = nextU8();
    tlvs.push({ kind: 0x05, val: uid });
  }
  if (nextRange(3) === 0) {
    tlvs.push({ kind: 0x04, val: Buffer.alloc(1 + nextRange(6), 0) });
  }
  if (nextRange(4) === 0) {
    tlvs.push({ kind: 0x30, val: Buffer.from(NETNS_NAMES[nextRange(NETNS_NAMES.length)]) });
  }
  if (nextRange(3) === 0) {
    const vpce = Buffer.from(`vpce-${hexChars(17)}`);
    const awsVal = Buffer.allocUnsafe(1 + vpce.length);
    awsVal[0] = 0x01;
    vpce.copy(awsVal, 1);
    tlvs.push({ kind: 0xea, val: awsVal });
  }
  return tlvs;
}

// ---------------------------------------------------------------------------
// Generate 1,650 packets (exact required mix, deterministically shuffled)
// ---------------------------------------------------------------------------
const items = [];

// 400 x v1 TCP4
for (let i = 0; i < 400; i++) {
  const src = randIpv4();
  const dst = randIpv4();
  const sp = nextU16();
  const dp = nextU16();
  const pkt = Buffer.from(`PROXY TCP4 ${ipv4Text(src)} ${ipv4Text(dst)} ${sp} ${dp}\r\n`);
  items.push({ version: 1, kind: 1, pkt, src, dst, sp, dp });
}

// 400 x v1 TCP6
for (let i = 0; i < 400; i++) {
  const srcObj = randIpv6AndText();
  const dstObj = randIpv6AndText();
  const sp = nextU16();
  const dp = nextU16();
  const pkt = Buffer.from(`PROXY TCP6 ${srcObj.text} ${dstObj.text} ${sp} ${dp}\r\n`);
  if (pkt.length > 107) throw new Error(`v1 TCP6 exceeded 107 bytes: ${pkt.length}`);
  items.push({ version: 1, kind: 2, pkt, src: srcObj.octets, dst: dstObj.octets, sp, dp });
}

// 100 x v1 UNKNOWN
for (let i = 0; i < 100; i++) {
  let line;
  if (i % 3 === 0) {
    line = "PROXY UNKNOWN\r\n";
  } else if (i % 3 === 1) {
    line = `PROXY UNKNOWN ${ipv4Text(randIpv4())} ${ipv4Text(randIpv4())} ${nextU16()} ${nextU16()}\r\n`;
  } else {
    line = `PROXY UNKNOWN fe80::${hexChars(4)} fe80::${hexChars(4)} ${nextU16()} ${nextU16()}\r\n`;
  }
  const pkt = Buffer.from(line);
  items.push({ version: 1, kind: 0, pkt });
}

// 350 x v2 IPv4 + TLVs
for (let i = 0; i < 350; i++) {
  const src = randIpv4();
  const dst = randIpv4();
  const sp = nextU16();
  const dp = nextU16();
  const protocol = nextRange(4) === 0 ? 0x02 : 0x01; // mostly STREAM, some DGRAM
  const addrBuf = Buffer.allocUnsafe(12);
  Buffer.from(src).copy(addrBuf, 0);
  Buffer.from(dst).copy(addrBuf, 4);
  addrBuf.writeUInt16BE(sp, 8);
  addrBuf.writeUInt16BE(dp, 10);
  const tlvs = buildRichTlvs();
  const includeCrc = i % 3 !== 2; // ~67% carry valid CRC32C
  const { pkt, tlvRecords, verifiedCrc } = buildV2Packet({
    command: 0x01,
    family: 0x10,
    protocol,
    addrBuf,
    tlvs,
    includeCrc,
  });
  items.push({
    version: 2,
    command: 0x01,
    family: 0x10,
    protocol,
    addrKind: 1,
    src,
    dst,
    sp,
    dp,
    pkt,
    tlvRecords,
    verifiedCrc,
  });
}

// 350 x v2 IPv6 + TLVs
for (let i = 0; i < 350; i++) {
  const src = randIpv6Octets();
  const dst = randIpv6Octets();
  const sp = nextU16();
  const dp = nextU16();
  const protocol = nextRange(4) === 0 ? 0x02 : 0x01;
  const addrBuf = Buffer.allocUnsafe(36);
  Buffer.from(src).copy(addrBuf, 0);
  Buffer.from(dst).copy(addrBuf, 16);
  addrBuf.writeUInt16BE(sp, 32);
  addrBuf.writeUInt16BE(dp, 34);
  const tlvs = buildRichTlvs();
  const includeCrc = i % 3 !== 2;
  const { pkt, tlvRecords, verifiedCrc } = buildV2Packet({
    command: 0x01,
    family: 0x20,
    protocol,
    addrBuf,
    tlvs,
    includeCrc,
  });
  items.push({
    version: 2,
    command: 0x01,
    family: 0x20,
    protocol,
    addrKind: 2,
    src,
    dst,
    sp,
    dp,
    pkt,
    tlvRecords,
    verifiedCrc,
  });
}

// 25 x v2 LOCAL/UNSPEC (payload_len = 0, health-check headers)
for (let i = 0; i < 25; i++) {
  const protocol = i % 3;
  const { pkt, tlvRecords, verifiedCrc } = buildV2Packet({
    command: 0x00,
    family: 0x00,
    protocol,
    addrBuf: Buffer.alloc(0),
    tlvs: [],
    includeCrc: false,
  });
  items.push({
    version: 2,
    command: 0x00,
    family: 0x00,
    protocol,
    addrKind: 0,
    pkt,
    tlvRecords,
    verifiedCrc,
  });
}

// 25 x v2 UNIX + TLVs + CRC32C
for (let i = 0; i < 25; i++) {
  const srcPath = Buffer.alloc(108, 0);
  const dstPath = Buffer.alloc(108, 0);
  Buffer.from(`${UNIX_SRCS[i % UNIX_SRCS.length]}.${i}`).copy(srcPath, 0);
  Buffer.from(`${UNIX_DSTS[i % UNIX_DSTS.length]}.${i}`).copy(dstPath, 0);
  const addrBuf = Buffer.concat([srcPath, dstPath]);
  const command = i % 2;
  const protocol = i % 2 === 0 ? 0x01 : 0x02;
  const tlvs = [
    { kind: 0x02, val: Buffer.from(AUTHORITIES[nextRange(AUTHORITIES.length)]) },
    { kind: 0x30, val: Buffer.from(NETNS_NAMES[nextRange(NETNS_NAMES.length)]) },
  ];
  const { pkt, tlvRecords, verifiedCrc } = buildV2Packet({
    command,
    family: 0x30,
    protocol,
    addrBuf,
    tlvs,
    includeCrc: true,
  });
  items.push({
    version: 2,
    command,
    family: 0x30,
    protocol,
    addrKind: 3,
    src: srcPath,
    dst: dstPath,
    pkt,
    tlvRecords,
    verifiedCrc,
  });
}

// Deterministic Fisher-Yates shuffle
for (let i = items.length - 1; i > 0; i--) {
  const j = nextRange(i + 1);
  const tmp = items[i];
  items[i] = items[j];
  items[j] = tmp;
}

// ---------------------------------------------------------------------------
// Serialize fixture.bin (u16_be length-prefixed) & compute independent oracle FNV-1a
// ---------------------------------------------------------------------------
const chunks = [];
let h = FNV_OFFSET;
let totalV1Bytes = 0;
let totalV2Bytes = 0;
let totalTlvs = 0;
let totalCrcChecked = 0;
let totalSslSubTlvs = 0;

for (const it of items) {
  const hdrLen = Buffer.allocUnsafe(2);
  hdrLen.writeUInt16BE(it.pkt.length, 0);
  chunks.push(hdrLen, it.pkt);

  if (it.version === 1) {
    totalV1Bytes += it.pkt.length;
    h = mix(h, 1);
    h = mix(h, it.pkt.length);
    h = mix(h, it.kind);
    if (it.kind === 1 || it.kind === 2) {
      h = foldBytes(h, it.src);
      h = foldBytes(h, it.dst);
      h = mix(h, it.sp);
      h = mix(h, it.dp);
    }
  } else {
    totalV2Bytes += it.pkt.length;
    h = mix(h, 2);
    h = mix(h, it.pkt.length);
    h = mix(h, it.command);
    h = mix(h, it.family);
    h = mix(h, it.protocol);
    h = mix(h, it.addrKind);
    if (it.addrKind === 1 || it.addrKind === 2) {
      h = foldBytes(h, it.src);
      h = foldBytes(h, it.dst);
      h = mix(h, it.sp);
      h = mix(h, it.dp);
    } else if (it.addrKind === 3) {
      h = foldBytes(h, it.src);
      h = foldBytes(h, it.dst);
    }
    let tlvCount = 0;
    for (const t of it.tlvRecords) {
      h = mix(h, t.kind);
      h = mix(h, t.val.length);
      h = foldBytes(h, t.val);
      if (t.kind === 0x03) {
        h = mix(h, it.verifiedCrc);
        totalCrcChecked++;
      } else if (t.kind === 0x20) {
        h = mix(h, t.ssl.client);
        h = mix(h, t.ssl.verify);
        let subCount = 0;
        for (const s of t.ssl.subTlvs) {
          h = mix(h, s.kind);
          h = mix(h, s.val.length);
          h = foldBytes(h, s.val);
          subCount++;
          totalSslSubTlvs++;
        }
        h = mix(h, subCount);
      }
      tlvCount++;
      totalTlvs++;
    }
    h = mix(h, tlvCount);
  }
}

h = mix(h, items.length);

const outBuf = Buffer.concat(chunks);
writeFileSync(OUT_PATH, outBuf);
const sha256 = createHash("sha256").update(outBuf).digest("hex");

console.log(`fixture: ${OUT_PATH}`);
console.log(`packets: ${items.length} (v1=${totalV1Bytes}B, v2=${totalV2Bytes}B, total=${outBuf.length}B)`);
console.log(`tlvs: ${totalTlvs} (crc32c_verified=${totalCrcChecked}, ssl_sub_tlvs=${totalSslSubTlvs})`);
console.log(`sha256: ${sha256}`);
console.log(`oracle_fnv1a_hex: 0x${h.toString(16).padStart(16, "0")}`);
console.log(`oracle_fnv1a_dec: ${h.toString(10)}`);
