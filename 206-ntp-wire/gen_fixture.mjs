#!/usr/bin/env node
// Deterministic RFC 5905 (NTPv3/NTPv4) + RFC 7822 Extension Fields + RFC 8915 NTS
// wire benchmark fixture generator and independent FNV-1a 64-bit wire oracle
// for 206-ntp-wire.
//
// Produces `fixture.bin`: u16 LE length-prefixed stream of 3,000 real NTPv3/NTPv4
// packets (~235 KiB) mixing basic 48B Client/Server/Broadcast/Symmetric packets,
// Stratum 0 Kiss-o'-Death packets, and NTPv4 packets with RFC 7822 / RFC 8915 NTS
// Extension Fields (`UniqueIdentifier`, `NtsCookie`, `NtsCookiePlaceholder`,
// `NtsAuthenticator`, `NoOperation`).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic SplitMix64 PRNG (BigInt)
let prngState = 0x4e54505f35393035n; // "NTP_5905"
const MASK64 = 0xffffffffffffffffn;

function nextU64() {
  prngState = (prngState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = prngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}

function nextRange(max) {
  return Number(nextU64() % BigInt(max));
}

function fillRandomBytes(len) {
  const buf = Buffer.alloc(len);
  for (let i = 0; i < len; i += 4) {
    const v = nextU32();
    const rem = Math.min(4, len - i);
    for (let j = 0; j < rem; j++) {
      buf[i + j] = (v >>> (j * 8)) & 0xff;
    }
  }
  return buf;
}

const PRIMARY_REFIDS = [
  Buffer.from("GPS\0", "ascii"),
  Buffer.from("ATOM", "ascii"),
  Buffer.from("NIST", "ascii"),
  Buffer.from("PPS\0", "ascii"),
  Buffer.from("GOOG", "ascii"),
  Buffer.from("LOCL", "ascii"),
  Buffer.from("PTB\0", "ascii"),
  Buffer.from("DCF\0", "ascii"),
];

const KOD_CODES = [
  Buffer.from("DENY", "ascii"),
  Buffer.from("RSTR", "ascii"),
  Buffer.from("RATE", "ascii"),
  Buffer.from("INIT", "ascii"),
  Buffer.from("STEP", "ascii"),
  Buffer.from("NTSN", "ascii"),
];

const EXT_UNIQUE_IDENTIFIER = 0x0104;
const EXT_NTS_COOKIE = 0x0204;
const EXT_NTS_COOKIE_PLACEHOLDER = 0x0304;
const EXT_NTS_AUTHENTICATOR = 0x0404;
const EXT_NO_OPERATION = 0x0200;

function makeExtField(fieldType, bodyBuf) {
  const wireLen = 4 + bodyBuf.length;
  if (wireLen < 16 || wireLen % 4 !== 0) {
    throw new Error(`Invalid EF length ${wireLen} for type 0x${fieldType.toString(16)}`);
  }
  const ef = Buffer.alloc(wireLen);
  ef.writeUInt16BE(fieldType & 0xffff, 0);
  ef.writeUInt16BE(wireLen & 0xffff, 2);
  bodyBuf.copy(ef, 4);
  return ef;
}

function makeNtsAuthenticator(nonceLen, ctLen) {
  const padNonce = (nonceLen + 3) & ~3;
  const padCt = (ctLen + 3) & ~3;
  const body = Buffer.alloc(4 + padNonce + padCt);
  body.writeUInt16BE(nonceLen, 0);
  body.writeUInt16BE(ctLen, 2);
  fillRandomBytes(nonceLen).copy(body, 4);
  fillRandomBytes(ctLen).copy(body, 4 + padNonce);
  return makeExtField(EXT_NTS_AUTHENTICATOR, body);
}

// Base NTP seconds around 2026-12-31 (~3,999,000,000 in Era 0) and Era 1 wrap samples
const BASE_NTP_SECS = 3_999_000_000n;

function makeNtpTimestamp(offsetSec, fracOverride = null) {
  const secs = (BASE_NTP_SECS + BigInt(offsetSec)) & 0xffffffffn;
  const frac = fracOverride !== null ? BigInt(fracOverride) & 0xffffffffn : BigInt(nextU32());
  return (secs << 32n) | frac;
}

function buildNtpPacket(opts, extFields = []) {
  let extTotal = 0;
  for (const ef of extFields) {
    extTotal += ef.length;
  }
  // RFC 7822 §7.5.1.4: last extension field without MAC must be >= 28 bytes
  if (extFields.length > 0 && extFields[extFields.length - 1].length < 28) {
    throw new Error(`Last EF < 28 bytes: ${extFields[extFields.length - 1].length}`);
  }
  const pkt = Buffer.alloc(48 + extTotal);
  const li = opts.leap & 0x03;
  const vn = opts.version & 0x07;
  const mode = opts.mode & 0x07;
  pkt[0] = (li << 6) | (vn << 3) | mode;
  pkt[1] = opts.stratum & 0xff;
  pkt.writeInt8(opts.poll, 2);
  pkt.writeInt8(opts.precision, 3);
  pkt.writeUInt32BE(opts.rootDelay >>> 0, 4);
  pkt.writeUInt32BE(opts.rootDispersion >>> 0, 8);
  opts.refId.copy(pkt, 12, 0, 4);
  pkt.writeBigUInt64BE(opts.refTs, 16);
  pkt.writeBigUInt64BE(opts.origTs, 24);
  pkt.writeBigUInt64BE(opts.recvTs, 32);
  pkt.writeBigUInt64BE(opts.xmitTs, 40);

  let pos = 48;
  for (const ef of extFields) {
    ef.copy(pkt, pos);
    pos += ef.length;
  }
  return pkt;
}

function makeSecondaryRefId() {
  const b = Buffer.alloc(4);
  b[0] = 10 + nextRange(200);
  b[1] = nextRange(256);
  b[2] = nextRange(256);
  b[3] = 1 + nextRange(254);
  return b;
}

function generatePackets() {
  const packets = [];

  // 1. 750 x Basic 48B NTPv4 Client / Server (Stratum 1 primary + Stratum 2..15 secondary)
  for (let i = 0; i < 750; i++) {
    const isServer = i % 2 === 0;
    const isPrimary = isServer && i % 6 === 0;
    const stratum = !isServer ? 0 : isPrimary ? 1 : 2 + nextRange(14);
    const refId = !isServer
      ? Buffer.alloc(4)
      : isPrimary
        ? PRIMARY_REFIDS[i % PRIMARY_REFIDS.length]
        : makeSecondaryRefId();
    const baseOff = i * 7;
    packets.push(
      buildNtpPacket({
        leap: isServer ? (i % 50 === 0 ? 1 : i % 75 === 0 ? 2 : 0) : 0,
        version: 4,
        mode: isServer ? 4 : 3,
        stratum,
        poll: 4 + nextRange(7), // 4..10
        precision: -18 - nextRange(8), // -18..-25
        rootDelay: isServer ? nextRange(0x0001_0000) : 0,
        rootDispersion: isServer ? 64 + nextRange(0x0000_8000) : 0,
        refId,
        refTs: isServer ? makeNtpTimestamp(baseOff - 120) : 0n,
        origTs: isServer ? makeNtpTimestamp(baseOff) : 0n,
        recvTs: isServer ? makeNtpTimestamp(baseOff + 1) : 0n,
        xmitTs: makeNtpTimestamp(baseOff + 2),
      })
    );
  }

  // 2. 450 x Basic 48B NTPv4 Broadcast (5) & SymmetricActive (1) / SymmetricPassive (2)
  for (let i = 0; i < 450; i++) {
    const mode = i % 3 === 0 ? 5 : i % 3 === 1 ? 1 : 2;
    const stratum = 1 + nextRange(5);
    const refId = stratum === 1 ? PRIMARY_REFIDS[i % PRIMARY_REFIDS.length] : makeSecondaryRefId();
    const baseOff = 10_000 + i * 11;
    packets.push(
      buildNtpPacket({
        leap: i % 40 === 0 ? 3 : 0,
        version: 4,
        mode,
        stratum,
        poll: 6 + nextRange(5),
        precision: -20 - nextRange(5),
        rootDelay: nextRange(0x0000_4000),
        rootDispersion: nextRange(0x0000_4000),
        refId,
        refTs: makeNtpTimestamp(baseOff - 64),
        origTs: mode === 5 ? 0n : makeNtpTimestamp(baseOff),
        recvTs: mode === 5 ? 0n : makeNtpTimestamp(baseOff + 1),
        xmitTs: makeNtpTimestamp(baseOff + 2),
      })
    );
  }

  // 3. 450 x Basic 48B NTPv3 Client / Server / Symmetric (including post-2036 Era 1 wrap samples)
  for (let i = 0; i < 450; i++) {
    const mode = i % 3 === 0 ? 3 : i % 3 === 1 ? 4 : 1;
    const stratum = mode === 3 ? 0 : 1 + nextRange(8);
    const refId =
      stratum === 0
        ? Buffer.alloc(4)
        : stratum === 1
          ? PRIMARY_REFIDS[i % PRIMARY_REFIDS.length]
          : makeSecondaryRefId();
    // Exercise Era 0 -> Era 1 rollover on last 100 packets
    const baseOff = i >= 350 ? 295_967_290 + i : 20_000 + i * 13;
    packets.push(
      buildNtpPacket({
        leap: i % 15 === 0 ? 3 : 0,
        version: 3,
        mode,
        stratum,
        poll: 4 + nextRange(8),
        precision: -10 - nextRange(12),
        rootDelay: nextRange(0x0002_0000),
        rootDispersion: nextRange(0x0001_0000),
        refId,
        refTs: mode === 3 ? 0n : makeNtpTimestamp(baseOff - 30),
        origTs: mode === 3 ? 0n : makeNtpTimestamp(baseOff),
        recvTs: mode === 3 ? 0n : makeNtpTimestamp(baseOff + 1),
        xmitTs: makeNtpTimestamp(baseOff + 2),
      })
    );
  }

  // 4. 350 x Stratum 0 Kiss-o'-Death 48B packets (DENY, RSTR, RATE, INIT, STEP, NTSN)
  for (let i = 0; i < 350; i++) {
    const kod = KOD_CODES[i % KOD_CODES.length];
    const baseOff = 40_000 + i * 5;
    packets.push(
      buildNtpPacket({
        leap: 3, // Unsynchronized per RFC 5905 §7.4
        version: i % 5 === 0 ? 3 : 4,
        mode: 4,
        stratum: 0,
        poll: 6 + nextRange(5),
        precision: 0,
        rootDelay: 0,
        rootDispersion: 0,
        refId: kod,
        refTs: 0n,
        origTs: makeNtpTimestamp(baseOff),
        recvTs: 0n,
        xmitTs: 0n,
      })
    );
  }

  // 5. 400 x NTPv4 NTS Client Requests:
  //    UniqueIdentifier (0x0104, 36B) + NtsCookie (0x0204, 52B) + NtsCookiePlaceholder (0x0304, 52B)
  //    Total packet size = 48 + 36 + 52 + 52 = 188B
  for (let i = 0; i < 400; i++) {
    const uid = makeExtField(EXT_UNIQUE_IDENTIFIER, fillRandomBytes(32));
    const cookie = makeExtField(EXT_NTS_COOKIE, fillRandomBytes(48));
    const placeholder = makeExtField(EXT_NTS_COOKIE_PLACEHOLDER, Buffer.alloc(48));
    const baseOff = 60_000 + i * 9;
    packets.push(
      buildNtpPacket(
        {
          leap: 0,
          version: 4,
          mode: 3,
          stratum: 0,
          poll: 6 + nextRange(4),
          precision: -20,
          rootDelay: 0,
          rootDispersion: 0,
          refId: Buffer.alloc(4),
          refTs: 0n,
          origTs: 0n,
          recvTs: 0n,
          xmitTs: makeNtpTimestamp(baseOff),
        },
        [uid, cookie, placeholder]
      )
    );
  }

  // 6. 350 x NTPv4 NTS Authenticated Responses:
  //    UniqueIdentifier (0x0104, 36B) + NtsAuthenticator (0x0404, 40B: 16B nonce + 16B AEAD tag)
  //    Total packet size = 48 + 36 + 40 = 124B
  for (let i = 0; i < 350; i++) {
    const uid = makeExtField(EXT_UNIQUE_IDENTIFIER, fillRandomBytes(32));
    const auth = makeNtsAuthenticator(16, 16);
    const stratum = i % 3 === 0 ? 1 : 2 + nextRange(4);
    const refId = stratum === 1 ? PRIMARY_REFIDS[i % PRIMARY_REFIDS.length] : makeSecondaryRefId();
    const baseOff = 80_000 + i * 7;
    packets.push(
      buildNtpPacket(
        {
          leap: 0,
          version: 4,
          mode: 4,
          stratum,
          poll: 6 + nextRange(4),
          precision: -22,
          rootDelay: nextRange(0x0000_2000),
          rootDispersion: 32 + nextRange(0x0000_2000),
          refId,
          refTs: makeNtpTimestamp(baseOff - 16),
          origTs: makeNtpTimestamp(baseOff),
          recvTs: makeNtpTimestamp(baseOff + 1),
          xmitTs: makeNtpTimestamp(baseOff + 2),
        },
        [uid, auth]
      )
    );
  }

  // 7. 250 x NTPv4 Single Extension Field packets (RFC 7822 §7.5.1.4 28B NoOp / 36B UniqueId)
  //    Total packet size = 76B or 84B
  for (let i = 0; i < 250; i++) {
    const ef =
      i % 2 === 0
        ? makeExtField(EXT_NO_OPERATION, Buffer.alloc(24)) // 28B total
        : makeExtField(EXT_UNIQUE_IDENTIFIER, fillRandomBytes(32)); // 36B total
    const baseOff = 100_000 + i * 5;
    packets.push(
      buildNtpPacket(
        {
          leap: 0,
          version: 4,
          mode: i % 2 === 0 ? 3 : 4,
          stratum: i % 2 === 0 ? 0 : 2,
          poll: 6,
          precision: -21,
          rootDelay: i % 2 === 0 ? 0 : 512,
          rootDispersion: i % 2 === 0 ? 0 : 256,
          refId: i % 2 === 0 ? Buffer.alloc(4) : makeSecondaryRefId(),
          refTs: i % 2 === 0 ? 0n : makeNtpTimestamp(baseOff - 10),
          origTs: i % 2 === 0 ? 0n : makeNtpTimestamp(baseOff),
          recvTs: i % 2 === 0 ? 0n : makeNtpTimestamp(baseOff + 1),
          xmitTs: makeNtpTimestamp(baseOff + 2),
        },
        [ef]
      )
    );
  }

  // Deterministic Fisher-Yates shuffle
  for (let i = packets.length - 1; i > 0; i--) {
    const j = nextRange(i + 1);
    const tmp = packets[i];
    packets[i] = packets[j];
    packets[j] = tmp;
  }

  return packets;
}

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Wire Oracle (must match Blood & Rust bit-for-bit)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function oracleOneCall(stream) {
  let pos = 0;
  let h = FNV_OFFSET;
  let pktCount = 0n;
  let totalEfs = 0n;

  while (pos < stream.length) {
    if (stream.length - pos < 2) return REJECTED;
    const plen = stream.readUInt16LE(pos);
    pos += 2;
    if (plen < 48 || plen > stream.length - pos) return REJECTED;
    const raw = stream.subarray(pos, pos + plen);
    pos += plen;

    const b0 = raw[0];
    const leap = (b0 >>> 6) & 0x03;
    const version = (b0 >>> 3) & 0x07;
    const mode = b0 & 0x07;
    if (version !== 3 && version !== 4) return REJECTED;
    if (version === 3 && raw.length !== 48) return REJECTED;

    h = mix(h, BigInt(leap));
    h = mix(h, BigInt(version));
    h = mix(h, BigInt(mode));
    h = mix(h, BigInt(raw[1])); // stratum
    h = mix(h, BigInt(raw[2])); // poll raw byte
    h = mix(h, BigInt(raw[3])); // precision raw byte
    h = mix(h, BigInt(raw.readUInt32BE(4))); // root_delay
    h = mix(h, BigInt(raw.readUInt32BE(8))); // root_dispersion
    h = mix(h, BigInt(raw.readUInt32BE(12))); // reference_id BE u32
    h = mix(h, raw.readBigUInt64BE(16)); // reference_timestamp
    h = mix(h, raw.readBigUInt64BE(24)); // origin_timestamp
    h = mix(h, raw.readBigUInt64BE(32)); // receive_timestamp
    h = mix(h, raw.readBigUInt64BE(40)); // transmit_timestamp

    let ep = 48;
    let efCount = 0n;
    while (ep < raw.length) {
      const rem = raw.length - ep;
      if (rem <= 24) return REJECTED;
      const ftype = raw.readUInt16BE(ep);
      const flen = raw.readUInt16BE(ep + 2);
      if (flen < 16 || flen % 4 !== 0 || flen > rem) return REJECTED;
      const val = raw.subarray(ep + 4, ep + flen);
      h = mix(h, BigInt(ftype));
      h = mix(h, BigInt(val.length));
      h = foldBytes(h, val);
      ep += flen;
      efCount += 1n;
    }
    h = mix(h, efCount);
    totalEfs += efCount;
    pktCount += 1n;
  }

  if (pktCount === 0n) return REJECTED;
  h = mix(h, pktCount);
  h = mix(h, totalEfs);
  return h === REJECTED ? h ^ 1n : h;
}

const packets = generatePackets();
const chunks = [];
for (const p of packets) {
  const lp = Buffer.alloc(2);
  lp.writeUInt16LE(p.length, 0);
  chunks.push(lp, p);
}
const fixture = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, fixture);

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const checksum = oracleOneCall(fixture);
const totalEfs = 400 * 3 + 350 * 2 + 250 * 1;

console.log(`wrote ${OUT_PATH}`);
console.log(`packets=${packets.length} total_efs=${totalEfs} bytes=${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256=${sha256}`);
console.log(`oracle_checksum_hex=0x${checksum.toString(16).padStart(16, "0")}`);
console.log(`oracle_checksum_dec=${checksum.toString(10)}`);
