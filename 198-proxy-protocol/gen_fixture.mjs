#!/usr/bin/env node
// Deterministic fixture generator for 198-proxy-protocol (HAProxy PROXY Protocol v1 & v2).
// Emits 2,000 contiguous self-delimited PROXY headers (40% v1 text + 60% v2 binary with
// rich TLVs including ALPN, AUTHORITY, UNIQUE_ID, NETNS, NOOP, valid Castagnoli CRC32C,
// nested SSL with VERSION/CN/CIPHER/SIG_ALG/KEY_ALG/GROUP/SIG_SCHEME, and AWS/Azure/GCP),
// totaling ~245-265 KiB.
// Includes an independent wire-level FNV-1a 64-bit parser oracle and CRC-32C self-check.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const MASK64 = 0xffffffffffffffffn;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

const V2_SIG = Buffer.from([
  0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a,
]);

// Official & cloud TLV types
const PP2_TYPE_ALPN = 0x01;
const PP2_TYPE_AUTHORITY = 0x02;
const PP2_TYPE_CRC32C = 0x03;
const PP2_TYPE_NOOP = 0x04;
const PP2_TYPE_UNIQUE_ID = 0x05;
const PP2_TYPE_SSL = 0x20;
const PP2_TYPE_SSL_VERSION = 0x21;
const PP2_TYPE_SSL_CN = 0x22;
const PP2_TYPE_SSL_CIPHER = 0x23;
const PP2_TYPE_SSL_SIG_ALG = 0x24;
const PP2_TYPE_SSL_KEY_ALG = 0x25;
const PP2_TYPE_SSL_GROUP = 0x26;
const PP2_TYPE_SSL_SIG_SCHEME = 0x27;
const PP2_TYPE_NETNS = 0x30;
const PP2_TYPE_GCP = 0xe0;
const PP2_TYPE_AWS = 0xea;
const PP2_TYPE_AZURE = 0xee;

// Deterministic SplitMix64 PRNG
let rngState = 0x1980_cafe_babe_2026n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}
function nextInt(max) {
  return Number(nextU64() % BigInt(max));
}
function pick(arr) {
  return arr[nextInt(arr.length)];
}

// Castagnoli CRC-32C table (reflected polynomial 0x82F63B78)
const CRC32C_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let b = 0; b < 8; b++) {
    c = (c & 1) !== 0 ? (0x82f63b78 ^ (c >>> 1)) >>> 0 : c >>> 1;
  }
  CRC32C_TABLE[i] = c >>> 0;
}

function crc32c(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (CRC32C_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

// Self-check Castagnoli standard check vector ("123456789" -> 0xe3069283)
if (crc32c(Buffer.from('123456789', 'ascii')) !== 0xe3069283) {
  throw new Error('CRC-32C self-check failed');
}

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

// Realistic pools
const ALPNS = ['h2', 'http/1.1', 'h3', 'grpc', 'mqtt', 'imap'];
const AUTHORITIES = [
  'api.example.com',
  'edge-eu-west.acme.io',
  'checkout.shop.example.org',
  'auth.internal.corp',
  'ws-gateway.cloud.net',
  'static-cdn.example.net',
  'grpc-orders.prod.svc',
];
const NETNS_LIST = ['default', 'ns-edge-01', 'ns-dmz-eu', 'ns-mesh-a', 'ns-tenant-42'];
const SSL_VERSIONS = ['TLSv1.3', 'TLSv1.2'];
const SSL_CNS = [
  'edge-client-01.acme.io',
  'mtls-worker.prod.internal',
  'gateway.partner.example.org',
  'service-mesh-node-7',
];
const SSL_CIPHERS = [
  'TLS_AES_256_GCM_SHA384',
  'TLS_AES_128_GCM_SHA256',
  'TLS_CHACHA20_POLY1305_SHA256',
  'ECDHE-ECDSA-AES128-GCM-SHA256',
];
const SSL_SIG_ALGS = ['SHA256', 'SHA384', 'RSA-PSS-SHA256', 'ECDSA-SHA256'];
const SSL_KEY_ALGS = ['RSA2048', 'RSA4096', 'EC256', 'EC384'];
const SSL_GROUPS = ['X25519', 'P-256', 'P-384'];
const SSL_SCHEMES = ['rsa_pss_rsae_sha256', 'ecdsa_secp256r1_sha256', 'ed25519'];
const UNIX_SRCS = [
  '/run/haproxy/frontend-0.sock',
  '/var/run/envoy/ingress.sock',
  '/tmp/lb-client-42.sock',
  '/run/nginx/proxy-in.sock',
];
const UNIX_DSTS = [
  '/run/backend/app-worker-1.sock',
  '/var/run/api/upstream.sock',
  '/run/service/grpc-backend.sock',
  '/tmp/backend-http.sock',
];

function randIpv4Bytes() {
  const prefixes = [
    [10, nextInt(256), nextInt(256), 1 + nextInt(254)],
    [192, 168, nextInt(256), 1 + nextInt(254)],
    [172, 16 + nextInt(16), nextInt(256), 1 + nextInt(254)],
    [198, 51, 100, 1 + nextInt(254)],
    [203, 0, 113, 1 + nextInt(254)],
    [192, 0, 2, 1 + nextInt(254)],
  ];
  return pick(prefixes);
}

function formatIpv4(b) {
  return `${b[0]}.${b[1]}.${b[2]}.${b[3]}`;
}

function randIpv6Bytes(style) {
  const out = new Uint8Array(16);
  if (style === 0) {
    // 2001:db8::xxxx:yyyy (compressed middle)
    out[0] = 0x20; out[1] = 0x01; out[2] = 0x0d; out[3] = 0xb8;
    out[12] = nextInt(256); out[13] = nextInt(256);
    out[14] = nextInt(256); out[15] = 1 + nextInt(254);
  } else if (style === 1) {
    // IPv4-mapped ::ffff:a.b.c.d
    out[10] = 0xff; out[11] = 0xff;
    const v4 = randIpv4Bytes();
    out[12] = v4[0]; out[13] = v4[1]; out[14] = v4[2]; out[15] = v4[3];
  } else if (style === 2) {
    // Full 8 non-zero groups
    for (let i = 0; i < 16; i += 2) {
      out[i] = 1 + nextInt(255);
      out[i + 1] = nextInt(256);
    }
  } else {
    // fe80::xxxx:ff:fe00:yyyy
    out[0] = 0xfe; out[1] = 0x80;
    out[8] = nextInt(256); out[9] = nextInt(256);
    out[11] = 0xff; out[12] = 0xfe;
    out[14] = nextInt(256); out[15] = 1 + nextInt(254);
  }
  return out;
}

function formatIpv6(bytes, style) {
  const g = [];
  for (let i = 0; i < 8; i++) {
    g.push((bytes[i * 2] << 8) | bytes[i * 2 + 1]);
  }
  if (style === 1) {
    return `::ffff:${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`;
  }
  if (style === 2) {
    // Full 8 groups (mix uppercase/lowercase occasionally)
    const upper = nextInt(4) === 0;
    return g
      .map((w) => {
        const s = w.toString(16);
        return upper ? s.toUpperCase() : s;
      })
      .join(':');
  }
  // Canonical RFC 5952 compression
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (g[i] === 0) {
      if (curLen === 0) curStart = i;
      curLen++;
      if (curLen >= 2 && curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curLen = 0;
    }
  }
  let out = '';
  for (let i = 0; i < 8; ) {
    if (bestLen >= 2 && i === bestStart) {
      out += '::';
      i += bestLen;
      continue;
    }
    if (i > 0 && !(bestLen >= 2 && i === bestStart + bestLen)) {
      out += ':';
    }
    out += g[i].toString(16);
    i++;
  }
  return out;
}

function encodeTlv(type, valueBuf) {
  const out = Buffer.alloc(3 + valueBuf.length);
  out[0] = type;
  out.writeUInt16BE(valueBuf.length, 1);
  valueBuf.copy(out, 3);
  return out;
}

function buildSslTlv(rich) {
  const subs = [];
  subs.push(encodeTlv(PP2_TYPE_SSL_VERSION, Buffer.from(pick(SSL_VERSIONS), 'ascii')));
  subs.push(encodeTlv(PP2_TYPE_SSL_CIPHER, Buffer.from(pick(SSL_CIPHERS), 'ascii')));
  const flags = rich ? 0x07 : 0x01; // SSL | CERT_CONN | CERT_SESS vs SSL only
  const verify = rich && nextInt(8) === 0 ? 10 : 0;
  if (rich) {
    subs.push(encodeTlv(PP2_TYPE_SSL_CN, Buffer.from(pick(SSL_CNS), 'ascii')));
    subs.push(encodeTlv(PP2_TYPE_SSL_SIG_ALG, Buffer.from(pick(SSL_SIG_ALGS), 'ascii')));
    subs.push(encodeTlv(PP2_TYPE_SSL_KEY_ALG, Buffer.from(pick(SSL_KEY_ALGS), 'ascii')));
    if (nextInt(3) === 0) {
      subs.push(encodeTlv(PP2_TYPE_SSL_GROUP, Buffer.from(pick(SSL_GROUPS), 'ascii')));
      subs.push(encodeTlv(PP2_TYPE_SSL_SIG_SCHEME, Buffer.from(pick(SSL_SCHEMES), 'ascii')));
    }
  }
  const subBuf = Buffer.concat(subs);
  const val = Buffer.alloc(5 + subBuf.length);
  val[0] = flags;
  val.writeUInt32BE(verify, 1);
  subBuf.copy(val, 5);
  return encodeTlv(PP2_TYPE_SSL, val);
}

function buildV2Header(cmd, family, proto, addrBuf, tlvList, addCrc32c) {
  const tlvs = [...tlvList];
  let crcValOffsetInTlv = -1;
  if (addCrc32c) {
    let curOff = 0;
    for (const t of tlvs) curOff += t.length;
    crcValOffsetInTlv = curOff + 3;
    tlvs.push(encodeTlv(PP2_TYPE_CRC32C, Buffer.alloc(4, 0)));
  }
  const tlvBuf = tlvs.length > 0 ? Buffer.concat(tlvs) : Buffer.alloc(0);
  const payloadLen = addrBuf.length + tlvBuf.length;
  const full = Buffer.alloc(16 + payloadLen);
  V2_SIG.copy(full, 0);
  full[12] = 0x20 | (cmd & 0x0f);
  full[13] = ((family & 0x0f) << 4) | (proto & 0x0f);
  full.writeUInt16BE(payloadLen, 14);
  addrBuf.copy(full, 16);
  tlvBuf.copy(full, 16 + addrBuf.length);

  if (addCrc32c) {
    const absOff = 16 + addrBuf.length + crcValOffsetInTlv;
    const sum = crc32c(full);
    full.writeUInt32BE(sum, absOff);
  }
  return full;
}

function makeUnixAddrBuf(srcStr, dstStr) {
  const out = Buffer.alloc(216, 0);
  Buffer.from(srcStr, 'ascii').copy(out, 0, 0, Math.min(srcStr.length, 108));
  Buffer.from(dstStr, 'ascii').copy(out, 108, 0, Math.min(dstStr.length, 108));
  return out;
}

function makeRichTlvs(idx, includeSsl) {
  const tlvs = [];
  if (idx % 3 !== 2) {
    tlvs.push(encodeTlv(PP2_TYPE_ALPN, Buffer.from(pick(ALPNS), 'ascii')));
  }
  if (idx % 4 !== 3) {
    tlvs.push(encodeTlv(PP2_TYPE_AUTHORITY, Buffer.from(pick(AUTHORITIES), 'ascii')));
  }
  if (includeSsl) {
    tlvs.push(buildSslTlv(idx % 2 === 0));
  }
  if (idx % 3 === 0) {
    const uid = Buffer.alloc(16);
    for (let k = 0; k < 16; k++) uid[k] = nextInt(256);
    tlvs.push(encodeTlv(PP2_TYPE_UNIQUE_ID, uid));
  }
  if (idx % 4 === 1) {
    tlvs.push(encodeTlv(PP2_TYPE_NETNS, Buffer.from(pick(NETNS_LIST), 'ascii')));
  }
  if (idx % 5 === 0) {
    tlvs.push(encodeTlv(PP2_TYPE_NOOP, Buffer.alloc(4 + nextInt(9), 0)));
  }
  // Cloud vendor TLVs (AWS PrivateLink, Azure PLS, GCP PSC)
  if (idx % 9 === 0) {
    const vpce = `vpce-${(0x10000000 + nextInt(0x7fffffff)).toString(16)}${(0x10000000 + nextInt(0x7fffffff)).toString(16)}`;
    const v = Buffer.alloc(1 + vpce.length);
    v[0] = 0x01;
    Buffer.from(vpce, 'ascii').copy(v, 1);
    tlvs.push(encodeTlv(PP2_TYPE_AWS, v));
  } else if (idx % 11 === 0) {
    const v = Buffer.alloc(5);
    v[0] = 0x01;
    v.writeUInt32LE((nextInt(0x7fffffff) + 1) >>> 0, 1);
    tlvs.push(encodeTlv(PP2_TYPE_AZURE, v));
  } else if (idx % 13 === 0) {
    const v = Buffer.alloc(8);
    v.writeBigUInt64BE(nextU64(), 0);
    tlvs.push(encodeTlv(PP2_TYPE_GCP, v));
  }
  return tlvs;
}

// Build 2,200 mixed headers:
// 40% v1 (880): TCP4 + TCP6 + UNKNOWN
// 60% v2 (1320): LOCAL Unspec (0B) + PROXY IPv4 + PROXY IPv6 + PROXY Unix (rich TLVs)
const TOTAL_HEADERS = 2200;
const chunks = [];
const stats = {
  v1_tcp4: 0,
  v1_tcp6: 0,
  v1_unknown: 0,
  v2_local_unspec: 0,
  v2_ipv4: 0,
  v2_ipv6: 0,
  v2_unix: 0,
  v2_crc32c: 0,
  v2_ssl: 0,
  total_tlvs: 0,
};

for (let i = 0; i < TOTAL_HEADERS; i++) {
  const slot = i % 10;
  // Slots 0, 2, 5, 8 => 40% v1 (880 headers)
  // Slots 1, 3, 4, 6, 7, 9 => 60% v2 (1,320 headers)
  if (slot === 0 || slot === 2 || slot === 5 || slot === 8) {
    const v1Idx = Math.floor(i / 10) * 4 + (slot === 0 ? 0 : slot === 2 ? 1 : slot === 5 ? 2 : 3);
    if (v1Idx % 10 === 9) {
      const variants = [
        'PROXY UNKNOWN\r\n',
        'PROXY UNKNOWN healthcheck\r\n',
        'PROXY UNKNOWN 10.0.0.1 10.0.0.2 80 443\r\n',
        'PROXY UNKNOWN ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff 65535 65535\r\n',
      ];
      chunks.push(Buffer.from(pick(variants), 'ascii'));
      stats.v1_unknown++;
    } else if (v1Idx % 8 < 3) {
      const st1 = nextInt(4);
      const st2 = nextInt(4);
      const src = formatIpv6(randIpv6Bytes(st1), st1);
      const dst = formatIpv6(randIpv6Bytes(st2), st2);
      const sp = 1024 + nextInt(64512);
      const dp = pick([80, 443, 8080, 8443, 9090, 5432, 6379]);
      const line = `PROXY TCP6 ${src} ${dst} ${sp} ${dp}\r\n`;
      if (line.length > 107) throw new Error(`v1 line too long: ${line.length}`);
      chunks.push(Buffer.from(line, 'ascii'));
      stats.v1_tcp6++;
    } else {
      const src = formatIpv4(randIpv4Bytes());
      const dst = formatIpv4(randIpv4Bytes());
      const sp = nextInt(65536);
      const dp = pick([80, 443, 8080, 8443, 3306, 5432, 65535]);
      chunks.push(Buffer.from(`PROXY TCP4 ${src} ${dst} ${sp} ${dp}\r\n`, 'ascii'));
      stats.v1_tcp4++;
    }
  } else {
    // v2 header (60% = 1,320 headers)
    const v2Slot = i % 20;
    if (v2Slot === 1) {
      // 110 LOCAL UNSPEC headers (length = 0, 16B — 100% parity with ppp 2.3.0)
      const proto = nextInt(3);
      chunks.push(buildV2Header(0, 0, proto, Buffer.alloc(0), [], false));
      stats.v2_local_unspec++;
    } else if (v2Slot === 9 || v2Slot === 11 || v2Slot === 19) {
      // 330 Unix socket headers (232B + TLVs)
      const cmd = nextInt(5) === 0 ? 0 : 1;
      const proto = nextInt(4) === 0 ? 2 : 1;
      const addrBuf = makeUnixAddrBuf(pick(UNIX_SRCS), pick(UNIX_DSTS));
      const tlvs = [];
      tlvs.push(encodeTlv(PP2_TYPE_NETNS, Buffer.from(pick(NETNS_LIST), 'ascii')));
      if (i % 2 === 0) {
        const uid = Buffer.alloc(16);
        for (let k = 0; k < 16; k++) uid[k] = nextInt(256);
        tlvs.push(encodeTlv(PP2_TYPE_UNIQUE_ID, uid));
      }
      if (i % 3 === 0) {
        tlvs.push(encodeTlv(PP2_TYPE_AUTHORITY, Buffer.from(pick(AUTHORITIES), 'ascii')));
      }
      const addCrc = i % 2 === 1;
      if (addCrc) stats.v2_crc32c++;
      chunks.push(buildV2Header(cmd, 3, proto, addrBuf, tlvs, addCrc));
      stats.v2_unix++;
    } else if (v2Slot === 4 || v2Slot === 7 || v2Slot === 14 || v2Slot === 17) {
      // 440 IPv6 headers rich in TLVs
      const cmd = nextInt(10) === 0 ? 0 : 1;
      const proto = nextInt(6) === 0 ? 2 : 1;
      const addrBuf = Buffer.alloc(36);
      Buffer.from(randIpv6Bytes(nextInt(4))).copy(addrBuf, 0);
      Buffer.from(randIpv6Bytes(nextInt(4))).copy(addrBuf, 16);
      addrBuf.writeUInt16BE(1024 + nextInt(64512), 32);
      addrBuf.writeUInt16BE(pick([443, 8443, 80, 9443, 53]), 34);
      const hasSsl = proto === 1 && i % 3 !== 2;
      const tlvs = makeRichTlvs(i, hasSsl);
      if (hasSsl) stats.v2_ssl++;
      const addCrc = i % 3 !== 0;
      if (addCrc) stats.v2_crc32c++;
      chunks.push(buildV2Header(cmd, 2, proto, addrBuf, tlvs, addCrc));
      stats.v2_ipv6++;
    } else {
      // 440 IPv4 headers rich in TLVs
      const cmd = nextInt(12) === 0 ? 0 : 1;
      const proto = nextInt(6) === 0 ? 2 : 1;
      const addrBuf = Buffer.alloc(12);
      const s = randIpv4Bytes();
      const d = randIpv4Bytes();
      addrBuf[0] = s[0]; addrBuf[1] = s[1]; addrBuf[2] = s[2]; addrBuf[3] = s[3];
      addrBuf[4] = d[0]; addrBuf[5] = d[1]; addrBuf[6] = d[2]; addrBuf[7] = d[3];
      addrBuf.writeUInt16BE(nextInt(65536), 8);
      addrBuf.writeUInt16BE(pick([443, 80, 8080, 8443, 53, 5432]), 10);
      const hasSsl = proto === 1 && i % 3 !== 0;
      const tlvs = makeRichTlvs(i, hasSsl);
      if (hasSsl) stats.v2_ssl++;
      const addCrc = i % 2 === 0;
      if (addCrc) stats.v2_crc32c++;
      chunks.push(buildV2Header(cmd, 1, proto, addrBuf, tlvs, addCrc));
      stats.v2_ipv4++;
    }
  }
}

const fixture = Buffer.concat(chunks);

// ---------------------------------------------------------------------------
// Independent Wire-Level Oracle (matches Blood proxy_protocol & Rust ppp 2.3.0)
// ---------------------------------------------------------------------------
function parseIpv4Oracle(str) {
  const parts = str.split('.');
  if (parts.length !== 4) throw new Error(`bad ipv4: ${str}`);
  return parts.map((p) => {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(p)) throw new Error(`bad octet: ${p}`);
    const n = Number(p);
    if (n > 255) throw new Error(`octet > 255: ${p}`);
    return n;
  });
}

function parseIpv6Oracle(str) {
  const halves = str.split('::');
  if (halves.length > 2) throw new Error(`bad ipv6: ${str}`);
  function parsePart(part) {
    if (part === '') return [];
    const tokens = part.split(':');
    const words = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) throw new Error(`bad embedded v4: ${str}`);
        const v4 = parseIpv4Oracle(tok);
        words.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) throw new Error(`bad hex group: ${tok}`);
        words.push(parseInt(tok, 16));
      }
    }
    return words;
  }
  let words;
  if (halves.length === 1) {
    words = parsePart(halves[0]);
    if (words.length !== 8) throw new Error(`bad ipv6 group count: ${str}`);
  } else {
    const left = parsePart(halves[0]);
    const right = parsePart(halves[1]);
    if (left.length + right.length >= 8) throw new Error(`bad ipv6 :: count: ${str}`);
    words = [...left, ...new Array(8 - left.length - right.length).fill(0), ...right];
  }
  const out = [];
  for (const w of words) {
    out.push((w >> 8) & 0xff, w & 0xff);
  }
  return out;
}

function oracleOneCall(buf) {
  let pos = 0;
  let h = FNV_OFFSET;
  let hdrCount = 0;
  let tlvTotal = 0;
  let crcChecked = 0;

  while (pos < buf.length) {
    if (buf[pos] === 0x0d) {
      // V2 binary
      if (pos + 16 > buf.length) throw new Error('truncated v2');
      if (!buf.subarray(pos, pos + 12).equals(V2_SIG)) throw new Error('bad v2 sig');
      const vc = buf[pos + 12];
      const fp = buf[pos + 13];
      const ver = (vc >> 4) & 0xf;
      const cmd = vc & 0xf;
      const fam = (fp >> 4) & 0xf;
      const proto = fp & 0xf;
      if (ver !== 2 || cmd > 1 || fam > 3 || proto > 2) throw new Error('bad v2 meta');
      const plen = buf.readUInt16BE(pos + 14);
      const consumed = 16 + plen;
      if (pos + consumed > buf.length) throw new Error('truncated v2 body');

      h = mix(h, 2);
      h = mix(h, consumed);
      h = mix(h, cmd);
      h = mix(h, fam);
      h = mix(h, proto);

      let addrLen = 0;
      if (fam === 1) {
        addrLen = 12;
        for (let k = 0; k < 8; k++) h = mix(h, buf[pos + 16 + k]);
        h = mix(h, buf.readUInt16BE(pos + 24));
        h = mix(h, buf.readUInt16BE(pos + 26));
      } else if (fam === 2) {
        addrLen = 36;
        for (let k = 0; k < 32; k++) h = mix(h, buf[pos + 16 + k]);
        h = mix(h, buf.readUInt16BE(pos + 48));
        h = mix(h, buf.readUInt16BE(pos + 50));
      } else if (fam === 3) {
        addrLen = 216;
        for (let k = 0; k < 216; k++) h = mix(h, buf[pos + 16 + k]);
      }

      let tpos = pos + 16 + addrLen;
      const tend = pos + consumed;
      let tlvCount = 0;
      while (tpos < tend) {
        if (tend - tpos < 3) throw new Error('truncated tlv hdr');
        const ttype = buf[tpos];
        const tlen = buf.readUInt16BE(tpos + 1);
        if (tpos + 3 + tlen > tend) throw new Error('truncated tlv val');

        if (ttype === PP2_TYPE_CRC32C) {
          if (tlen !== 4) throw new Error('bad crc32c tlv len');
          const expected = buf.readUInt32BE(tpos + 3);
          const copy = Buffer.from(buf.subarray(pos, tend));
          copy.fill(0, tpos - pos + 3, tpos - pos + 7);
          const actual = crc32c(copy);
          if (actual !== expected) throw new Error(`crc32c mismatch: ${actual} != ${expected}`);
          crcChecked++;
        }

        h = mix(h, ttype);
        h = mix(h, tlen);
        for (let k = 0; k < tlen; k++) {
          h = mix(h, buf[tpos + 3 + k]);
        }
        tpos += 3 + tlen;
        tlvCount++;
      }
      h = mix(h, tlvCount);
      tlvTotal += tlvCount;
      pos += consumed;
      hdrCount++;
    } else if (buf[pos] === 0x50) {
      // V1 text
      const cr = buf.indexOf(0x0d, pos);
      if (cr < 0 || cr + 1 >= buf.length || buf[cr + 1] !== 0x0a) throw new Error('bad v1 crlf');
      const consumed = cr - pos + 2;
      if (consumed > 107) throw new Error(`v1 > 107: ${consumed}`);
      const line = buf.subarray(pos, cr).toString('utf8');
      const parts = line.split(' ');
      if (parts[0] !== 'PROXY') throw new Error('bad v1 prefix');

      h = mix(h, 1);
      h = mix(h, consumed);
      if (parts[1] === 'UNKNOWN') {
        h = mix(h, 0);
      } else if (parts[1] === 'TCP4') {
        if (parts.length !== 6) throw new Error(`bad tcp4: ${line}`);
        const s = parseIpv4Oracle(parts[2]);
        const d = parseIpv4Oracle(parts[3]);
        const sp = Number(parts[4]);
        const dp = Number(parts[5]);
        h = mix(h, 1);
        for (const b of s) h = mix(h, b);
        for (const b of d) h = mix(h, b);
        h = mix(h, sp);
        h = mix(h, dp);
      } else if (parts[1] === 'TCP6') {
        if (parts.length !== 6) throw new Error(`bad tcp6: ${line}`);
        const s = parseIpv6Oracle(parts[2]);
        const d = parseIpv6Oracle(parts[3]);
        const sp = Number(parts[4]);
        const dp = Number(parts[5]);
        h = mix(h, 2);
        for (const b of s) h = mix(h, b);
        for (const b of d) h = mix(h, b);
        h = mix(h, sp);
        h = mix(h, dp);
      } else {
        throw new Error(`bad v1 proto: ${line}`);
      }
      pos += consumed;
      hdrCount++;
    } else {
      throw new Error(`unexpected byte at ${pos}: 0x${buf[pos].toString(16)}`);
    }
  }

  if (hdrCount === 0) return { checksum: REJECTED, hdrCount: 0, tlvTotal: 0, crcChecked: 0 };
  h = mix(h, hdrCount);
  h = mix(h, tlvTotal);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, hdrCount, tlvTotal, crcChecked };
}

const oracle = oracleOneCall(fixture);
stats.total_tlvs = oracle.tlvTotal;

writeFileSync(OUT_PATH, fixture);
const sha256 = createHash('sha256').update(fixture).digest('hex');

console.log(JSON.stringify({
  path: OUT_PATH,
  bytes: fixture.length,
  kib: Number((fixture.length / 1024).toFixed(2)),
  sha256,
  headers: oracle.hdrCount,
  v1_total: stats.v1_tcp4 + stats.v1_tcp6 + stats.v1_unknown,
  v2_total: stats.v2_local_unspec + stats.v2_ipv4 + stats.v2_ipv6 + stats.v2_unix,
  stats,
  crc32c_verified: oracle.crcChecked,
  checksum_hex: '0x' + oracle.checksum.toString(16).padStart(16, '0'),
  checksum_dec: oracle.checksum.toString(10),
}, null, 2));
