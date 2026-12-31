#!/usr/bin/env node
// Deterministic STUN / TURN / ICE wire benchmark fixture generator + independent wire oracle.
// Generates `fixture.bin` containing 1,400 u16_be length-prefixed STUN/TURN/ICE messages
// covering RFC 5389, RFC 5766, RFC 8445, and RFC 8489 — all with valid CRC-32 FINGERPRINTs.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

const MAGIC_COOKIE = 0x2112a442;
const MAGIC_COOKIE_HI = 0x2112;
const FINGERPRINT_XOR = 0x5354554e;

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

// Precompute IEEE CRC-32 table (polynomial 0xEDB88320)
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i >>> 0;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
  }
  CRC_TABLE[i] = c;
}

function crc32Ieee(buf, len = buf.length) {
  let crc = 0xffffffff;
  for (let i = 0; i < len; i++) {
    crc = ((crc >>> 8) ^ CRC_TABLE[(crc ^ buf[i]) & 0xff]) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Deterministic xorshift64* PRNG
let rngState = 0x5354554e5455524en;
function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x ^= (x << 25n) & MASK64;
  x ^= x >> 27n;
  rngState = x;
  return (x * 0x2545f4914f6cdd1dn) & MASK64;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn) >>> 0;
}
function nextU16() {
  return nextU32() & 0xffff;
}
function nextByte() {
  return nextU32() & 0xff;
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}

// RFC 5389 §6 MessageType encoding
function encodeMsgType(cls, method) {
  const cBits = cls === 0 ? 0x0000 : cls === 1 ? 0x0010 : cls === 2 ? 0x0100 : 0x0110;
  const mBits = (method & 0x000f) | ((method & 0x0070) << 1) | ((method & 0x0f80) << 2);
  return (cBits | mBits) & 0x3fff;
}

function pad4(n) {
  return (n + 3) & ~3;
}

function makeAttr(type, valBuf) {
  const padded = pad4(valBuf.length);
  const out = Buffer.alloc(4 + padded);
  out.writeUInt16BE(type, 0);
  out.writeUInt16BE(valBuf.length, 2);
  valBuf.copy(out, 4);
  return out;
}

function makePlainAddrVal(isV6, ipBytes, port) {
  const out = Buffer.alloc(isV6 ? 20 : 8);
  out[0] = 0;
  out[1] = isV6 ? 2 : 1;
  out.writeUInt16BE(port, 2);
  ipBytes.copy(out, 4);
  return out;
}

function makeXorAddrVal(isV6, ipBytes, port, tid) {
  const out = Buffer.alloc(isV6 ? 20 : 8);
  out[0] = 0;
  out[1] = isV6 ? 2 : 1;
  out.writeUInt16BE((port ^ MAGIC_COOKIE_HI) & 0xffff, 2);
  const cookie = Buffer.from([0x21, 0x12, 0xa4, 0x42]);
  if (!isV6) {
    for (let i = 0; i < 4; i++) out[4 + i] = ipBytes[i] ^ cookie[i];
  } else {
    for (let i = 0; i < 4; i++) out[4 + i] = ipBytes[i] ^ cookie[i];
    for (let i = 0; i < 12; i++) out[8 + i] = ipBytes[4 + i] ^ tid[i];
  }
  return out;
}

function randIpv4() {
  const b = Buffer.alloc(4);
  const net = pick([10, 100, 172, 192, 198, 203]);
  b[0] = net;
  b[1] = nextByte();
  b[2] = nextByte();
  b[3] = 1 + (nextByte() % 253);
  return b;
}

function randIpv6() {
  const b = Buffer.alloc(16);
  b[0] = 0x20;
  b[1] = 0x01;
  b[2] = 0x0d;
  b[3] = 0xb8;
  for (let i = 4; i < 16; i++) b[i] = nextByte();
  return b;
}

function randTid() {
  const b = Buffer.alloc(12);
  for (let i = 0; i < 12; i++) b[i] = nextByte();
  return b;
}

function randPort() {
  return 1024 + (nextU16() % 64000);
}

function makeU32Buf(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}

function makeU64Buf(v) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(v & MASK64, 0);
  return b;
}

function makeErrorCodeVal(code, reason) {
  const rb = Buffer.from(reason, "utf8");
  const out = Buffer.alloc(4 + rb.length);
  out[0] = 0;
  out[1] = 0;
  out[2] = Math.floor(code / 100);
  out[3] = code % 100;
  rb.copy(out, 4);
  return out;
}

function makeUnknownAttrsVal(ids) {
  const out = Buffer.alloc(ids.length * 2);
  for (let i = 0; i < ids.length; i++) out.writeUInt16BE(ids[i], i * 2);
  return out;
}

function buildMessage(cls, method, tid, attrs) {
  let bodyLen = 0;
  for (const a of attrs) bodyLen += a.length;
  // Include 8 bytes for FINGERPRINT
  const totalBodyLen = bodyLen + 8;
  const msg = Buffer.alloc(20 + totalBodyLen);
  msg.writeUInt16BE(encodeMsgType(cls, method), 0);
  msg.writeUInt16BE(totalBodyLen, 2);
  msg.writeUInt32BE(MAGIC_COOKIE, 4);
  tid.copy(msg, 8);
  let off = 20;
  for (const a of attrs) {
    a.copy(msg, off);
    off += a.length;
  }
  const crc = crc32Ieee(msg, off);
  const fp = (crc ^ FINGERPRINT_XOR) >>> 0;
  msg.writeUInt16BE(0x8028, off);
  msg.writeUInt16BE(4, off + 2);
  msg.writeUInt32BE(fp, off + 4);
  return msg;
}

const SOFTWARES = [
  "coturn-4.6.2",
  "libwebrtc/128.0",
  "gstreamer-stun/2.0.6",
  "stun_turn_wire/0.1.0",
  "pion-ice/3.1",
  "turn-relay/SãoPaulo",
  "edge-stun/東京",
];

const REALMS = ["turn.example.org", "rtc.cloud.net", "ice.media.io", "relay.edge.br"];

const ERRORS = [
  [300, "Try Alternate"],
  [400, "Bad Request"],
  [401, "Unauthorized"],
  [420, "Unknown Attribute"],
  [437, "Allocation Mismatch"],
  [438, "Stale Nonce"],
  [487, "Role Conflict"],
  [500, "Server Error"],
];

const MSG_COUNT = 1520;
const frames = [];

for (let i = 0; i < MSG_COUNT; i++) {
  const tid = randTid();
  const kind = i % 8;
  let msg;

  if (kind === 0) {
    // ICE Binding Request (Controlling + USE-CANDIDATE)
    const u = `u${(nextU32() & 0xffff).toString(16)}:p${(nextU32() & 0xffffff).toString(16)}`;
    const attrs = [
      makeAttr(0x0006, Buffer.from(u, "utf8")),
      makeAttr(0x0024, makeU32Buf(0x6e000000 | (nextU32() & 0x00ffffff))),
      makeAttr(0x802a, makeU64Buf(nextU64())),
      makeAttr(0x0025, Buffer.alloc(0)),
    ];
    if ((i & 1) === 0) attrs.push(makeAttr(0x8022, Buffer.from(pick(SOFTWARES), "utf8")));
    msg = buildMessage(0, 0x001, tid, attrs);
  } else if (kind === 1) {
    // ICE Binding Request (Controlled)
    const u = `c${(nextU32() & 0xfffff).toString(16)}:r${(nextU32() & 0xffff).toString(16)}`;
    const attrs = [
      makeAttr(0x0006, Buffer.from(u, "utf8")),
      makeAttr(0x0024, makeU32Buf(0x41000000 | (nextU32() & 0x00ffffff))),
      makeAttr(0x8029, makeU64Buf(nextU64())),
    ];
    msg = buildMessage(0, 0x001, tid, attrs);
  } else if (kind === 2) {
    // STUN Binding Success Response (IPv4 XOR-MAPPED-ADDRESS + MAPPED-ADDRESS)
    const ip4 = randIpv4();
    const port = randPort();
    const attrs = [
      makeAttr(0x0020, makeXorAddrVal(false, ip4, port, tid)),
      makeAttr(0x8022, Buffer.from(pick(SOFTWARES), "utf8")),
    ];
    if (i % 16 === 2) {
      attrs.push(makeAttr(0x0001, makePlainAddrVal(false, ip4, port)));
    }
    msg = buildMessage(2, 0x001, tid, attrs);
  } else if (kind === 3) {
    // STUN Binding Success Response (IPv6 XOR-MAPPED-ADDRESS)
    const ip6 = randIpv6();
    const port = randPort();
    const attrs = [
      makeAttr(0x0020, makeXorAddrVal(true, ip6, port, tid)),
      makeAttr(0x8022, Buffer.from(pick(SOFTWARES), "utf8")),
    ];
    msg = buildMessage(2, 0x001, tid, attrs);
  } else if (kind === 4) {
    // STUN Binding / Allocate Error Response
    const [code, reason] = ERRORS[Math.floor(i / 8) % ERRORS.length];
    const attrs = [makeAttr(0x0009, makeErrorCodeVal(code, reason))];
    if (code === 420) {
      attrs.push(makeAttr(0x000a, makeUnknownAttrsVal([0x0017, 0x0018, 0x0022])));
    } else if (code === 401 || code === 438) {
      attrs.push(makeAttr(0x0014, Buffer.from(pick(REALMS), "utf8")));
      attrs.push(makeAttr(0x0015, Buffer.from(`n-${nextU32().toString(16)}-${nextU32().toString(16)}`, "utf8")));
    } else if (code === 300) {
      const isV6 = (i & 8) !== 0;
      attrs.push(makeAttr(0x8023, makePlainAddrVal(isV6, isV6 ? randIpv6() : randIpv4(), 3478)));
    }
    attrs.push(makeAttr(0x8022, Buffer.from(pick(SOFTWARES), "utf8")));
    msg = buildMessage(3, (i & 16) === 0 ? 0x001 : 0x003, tid, attrs);
  } else if (kind === 5) {
    // TURN Allocate Request / Success Response alternating
    if (((i >> 3) & 1) === 0) {
      const protoBuf = Buffer.from([(i & 16) === 0 ? 17 : 6, 0, 0, 0]);
      const evenBuf = Buffer.from([(i & 32) === 0 ? 0x80 : 0x00]);
      const attrs = [
        makeAttr(0x0006, Buffer.from(`turn_${i}`, "utf8")),
        makeAttr(0x0014, Buffer.from(pick(REALMS), "utf8")),
        makeAttr(0x0015, Buffer.from(`nonce_${nextU32().toString(16)}`, "utf8")),
        makeAttr(0x0019, protoBuf),
        makeAttr(0x000d, makeU32Buf(600 + (nextU32() % 3000))),
        makeAttr(0x0018, evenBuf),
        makeAttr(0x001a, Buffer.alloc(0)),
      ];
      msg = buildMessage(0, 0x003, tid, attrs);
    } else {
      const v6Rel = (i & 16) !== 0;
      const v6Map = (i & 32) !== 0;
      const attrs = [
        makeAttr(0x0016, makeXorAddrVal(v6Rel, v6Rel ? randIpv6() : randIpv4(), randPort(), tid)),
        makeAttr(0x0020, makeXorAddrVal(v6Map, v6Map ? randIpv6() : randIpv4(), randPort(), tid)),
        makeAttr(0x000d, makeU32Buf(600 + (nextU32() % 3000))),
        makeAttr(0x0022, makeU64Buf(nextU64())),
        makeAttr(0x8022, Buffer.from(pick(SOFTWARES), "utf8")),
      ];
      msg = buildMessage(2, 0x003, tid, attrs);
    }
  } else if (kind === 6) {
    // TURN CreatePermission / ChannelBind alternating
    if (((i >> 3) & 1) === 0) {
      const attrs = [
        makeAttr(0x0012, makeXorAddrVal(false, randIpv4(), randPort(), tid)),
        makeAttr(0x0012, makeXorAddrVal(true, randIpv6(), randPort(), tid)),
        makeAttr(0x0006, Buffer.from(`perm_${i}`, "utf8")),
        makeAttr(0x0014, Buffer.from(pick(REALMS), "utf8")),
        makeAttr(0x0015, Buffer.from(`tok_${nextU32().toString(16)}`, "utf8")),
      ];
      msg = buildMessage(0, 0x008, tid, attrs);
    } else {
      const ch = 0x4000 + (nextU16() & 0x3fff);
      const chBuf = Buffer.alloc(4);
      chBuf.writeUInt16BE(ch, 0);
      const isV6 = (i & 16) !== 0;
      const attrs = [
        makeAttr(0x000c, chBuf),
        makeAttr(0x0012, makeXorAddrVal(isV6, isV6 ? randIpv6() : randIpv4(), randPort(), tid)),
        makeAttr(0x0006, Buffer.from(`chan_${i}`, "utf8")),
        makeAttr(0x0014, Buffer.from(pick(REALMS), "utf8")),
        makeAttr(0x0015, Buffer.from(`cb_${nextU32().toString(16)}`, "utf8")),
      ];
      msg = buildMessage(0, 0x009, tid, attrs);
    }
  } else {
    // TURN Send (0x006) / Data (0x007) Indications with DATA payload
    const isSend = ((i >> 3) & 1) === 0;
    const isV6 = (i & 16) !== 0;
    const dataLen = 64 + (nextU32() % 97); // 64..160 bytes
    const payload = Buffer.alloc(dataLen);
    for (let k = 0; k < dataLen; k++) payload[k] = nextByte();
    const attrs = [
      makeAttr(0x0012, makeXorAddrVal(isV6, isV6 ? randIpv6() : randIpv4(), randPort(), tid)),
    ];
    if (isSend) attrs.push(makeAttr(0x001a, Buffer.alloc(0)));
    attrs.push(makeAttr(0x0013, payload));
    msg = buildMessage(1, isSend ? 0x006 : 0x007, tid, attrs);
  }

  const lenPrefix = Buffer.alloc(2);
  lenPrefix.writeUInt16BE(msg.length, 0);
  frames.push(lenPrefix, msg);
}

const fixture = Buffer.concat(frames);
writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (must match Blood and Rust bit-for-bit!)
// ---------------------------------------------------------------------------
function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf, start = 0, end = buf.length) {
  for (let i = start; i < end; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function foldAddr(h, isV6, port, octets) {
  h = mix(h, isV6 ? 6n : 4n);
  h = mix(h, BigInt(port));
  return foldBytes(h, octets);
}

function oracleOneCall(data) {
  const n = data.length;
  let pos = 0;
  let msgCount = 0n;
  let h = FNV_OFFSET;

  while (pos < n) {
    if (n - pos < 2) return REJECTED;
    const msgLen = data.readUInt16BE(pos);
    pos += 2;
    if (msgLen < 20 || n - pos < msgLen) return REJECTED;
    const msg = data.subarray(pos, pos + msgLen);
    pos += msgLen;

    const rawType = msg.readUInt16BE(0);
    if ((rawType & 0xc000) !== 0) return REJECTED;
    const bodyLen = msg.readUInt16BE(2);
    if ((bodyLen & 3) !== 0 || 20 + bodyLen !== msgLen) return REJECTED;
    if (msg.readUInt32BE(4) !== MAGIC_COOKIE) return REJECTED;

    const cls = ((rawType & 0x0010) >> 4) | ((rawType & 0x0100) >> 7);
    const method = (rawType & 0x000f) | ((rawType & 0x00e0) >> 1) | ((rawType & 0x3e00) >> 2);
    const tid = msg.subarray(8, 20);

    h = mix(h, BigInt(cls));
    h = mix(h, BigInt(method));
    h = foldBytes(h, tid);

    let off = 20;
    let attrCount = 0n;
    let sawFp = false;

    while (off < msgLen) {
      if (msgLen - off < 4) return REJECTED;
      const atype = msg.readUInt16BE(off);
      const alen = msg.readUInt16BE(off + 2);
      const padded = 4 + pad4(alen);
      if (msgLen - off < padded) return REJECTED;
      const val = msg.subarray(off + 4, off + 4 + alen);

      h = mix(h, BigInt(atype));
      if (atype === 0x0001 || atype === 0x8023) {
        const fam = val[1];
        const port = val.readUInt16BE(2);
        if (fam === 1 && alen === 8) {
          h = foldAddr(h, false, port, val.subarray(4, 8));
        } else if (fam === 2 && alen === 20) {
          h = foldAddr(h, true, port, val.subarray(4, 20));
        } else return REJECTED;
      } else if (atype === 0x0020 || atype === 0x0012 || atype === 0x0016) {
        const fam = val[1];
        const port = (val.readUInt16BE(2) ^ MAGIC_COOKIE_HI) & 0xffff;
        if (fam === 1 && alen === 8) {
          const ip = Buffer.from([val[4] ^ 0x21, val[5] ^ 0x12, val[6] ^ 0xa4, val[7] ^ 0x42]);
          h = foldAddr(h, false, port, ip);
        } else if (fam === 2 && alen === 20) {
          const ip = Buffer.alloc(16);
          ip[0] = val[4] ^ 0x21;
          ip[1] = val[5] ^ 0x12;
          ip[2] = val[6] ^ 0xa4;
          ip[3] = val[7] ^ 0x42;
          for (let k = 0; k < 12; k++) ip[4 + k] = val[8 + k] ^ tid[k];
          h = foldAddr(h, true, port, ip);
        } else return REJECTED;
      } else if (atype === 0x0006 || atype === 0x0014 || atype === 0x0015 || atype === 0x8022) {
        h = mix(h, BigInt(alen));
        h = foldBytes(h, val);
      } else if (atype === 0x0009) {
        if (alen < 4) return REJECTED;
        const code = (val[2] & 0x07) * 100 + val[3];
        const rlen = alen - 4;
        h = mix(h, BigInt(code));
        h = mix(h, BigInt(rlen));
        h = foldBytes(h, val, 4, alen);
      } else if (atype === 0x000a) {
        if ((alen & 1) !== 0) return REJECTED;
        const cnt = alen >> 1;
        h = mix(h, BigInt(cnt));
        for (let k = 0; k < cnt; k++) {
          h = mix(h, BigInt(val.readUInt16BE(k * 2)));
        }
      } else if (atype === 0x000c) {
        if (alen !== 4) return REJECTED;
        const ch = val.readUInt16BE(0);
        if (ch < 0x4000 || ch > 0x7fff) return REJECTED;
        h = mix(h, BigInt(ch));
      } else if (atype === 0x000d || atype === 0x0024) {
        if (alen !== 4) return REJECTED;
        h = mix(h, BigInt(val.readUInt32BE(0)));
      } else if (atype === 0x0013) {
        h = mix(h, BigInt(alen));
        h = foldBytes(h, val);
      } else if (atype === 0x0018) {
        if (alen !== 1) return REJECTED;
        h = mix(h, (val[0] & 0x80) !== 0 ? 1n : 0n);
      } else if (atype === 0x0019) {
        if (alen !== 4) return REJECTED;
        h = mix(h, BigInt(val[0]));
      } else if (atype === 0x001a || atype === 0x0025) {
        if (alen !== 0) return REJECTED;
        h = mix(h, 1n);
      } else if (atype === 0x0022 || atype === 0x8029 || atype === 0x802a) {
        if (alen !== 8) return REJECTED;
        h = mix(h, val.readBigUInt64BE(0));
      } else if (atype === 0x8028) {
        if (alen !== 4) return REJECTED;
        const wireFp = val.readUInt32BE(0);
        const expectedCrc = (wireFp ^ FINGERPRINT_XOR) >>> 0;
        const computedCrc = crc32Ieee(msg, off);
        if (computedCrc !== expectedCrc) return REJECTED;
        sawFp = true;
        h = mix(h, BigInt(computedCrc));
      } else {
        return REJECTED;
      }

      attrCount += 1n;
      off += padded;
    }

    if (!sawFp) return REJECTED;
    h = mix(h, attrCount);
    msgCount += 1n;
  }

  if (msgCount === 0n) return REJECTED;
  return mix(h, msgCount);
}

const sha256 = createHash("sha256").update(fixture).digest("hex");
const cs = oracleOneCall(fixture);
console.log(`fixture: ${OUT_PATH}`);
console.log(`messages: ${MSG_COUNT}`);
console.log(`bytes: ${fixture.length}`);
console.log(`sha256: ${sha256}`);
console.log(`oracle_checksum_hex: 0x${cs.toString(16).padStart(16, "0")}`);
console.log(`oracle_checksum_dec: ${cs.toString(10)}`);
if (cs === REJECTED) process.exit(1);
