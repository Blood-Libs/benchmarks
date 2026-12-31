#!/usr/bin/env node
// Deterministic IEEE 1588-2019 (PTPv2.1) & IEEE 802.1AS (gPTP) wire benchmark fixture
// generator and independent FNV-1a 64-bit wire oracle for 200-ptp-ieee1588.
//
// Produces `fixture.bin`: u16 LE length-prefixed stream of 3,200 real PTPv2 / PTPv2.1
// packets covering all 10 IEEE 1588 message types plus IEEE 802.1AS gPTP Follow_Up
// Information TLVs, PATH_TRACE TLVs (4..8 hops), Unicast Negotiation TLVs,
// ALTERNATE_TIME_OFFSET_INDICATOR TLVs, MANAGEMENT TLVs, and PAD TLVs.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic SplitMix64 PRNG (BigInt)
let prngState = 0x5054505f31353838n; // "PTP_1588"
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

function makeClockId(seedIdx) {
  const b = Buffer.alloc(8);
  b[0] = 0x00;
  b[1] = 0x1b;
  b[2] = 0x21;
  b[3] = 0xff;
  b[4] = 0xfe;
  b[5] = (seedIdx >> 16) & 0xff;
  b[6] = (seedIdx >> 8) & 0xff;
  b[7] = seedIdx & 0xff;
  return b;
}

// Pool of realistic grandmaster, boundary clock, and slave ClockIdentities
const CLOCK_POOL = [];
for (let i = 0; i < 64; i++) {
  CLOCK_POOL.push(makeClockId(0x100000 + i * 0x137));
}

const VALID_ACCURACIES = [
  0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x21, 0x22,
  0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e,
  0x2f, 0x30, 0x31, 0xfe,
];

const VALID_TIME_SOURCES = [0x10, 0x20, 0x30, 0x39, 0x40, 0x50, 0x60, 0x90, 0xa0];

const FLAG_MASK_2019 = 0x677f;

function writeU48BE(buf, off, valBig) {
  buf[off] = Number((valBig >> 40n) & 0xffn);
  buf[off + 1] = Number((valBig >> 32n) & 0xffn);
  buf[off + 2] = Number((valBig >> 24n) & 0xffn);
  buf[off + 3] = Number((valBig >> 16n) & 0xffn);
  buf[off + 4] = Number((valBig >> 8n) & 0xffn);
  buf[off + 5] = Number(valBig & 0xffn);
}

function writeTimestamp(buf, off, secsBig, nanos) {
  writeU48BE(buf, off, secsBig);
  buf.writeUInt32BE(nanos >>> 0, off + 6);
}

function writePortId(buf, off, clockBuf, portNum) {
  clockBuf.copy(buf, off, 0, 8);
  buf.writeUInt16BE(portNum & 0xffff, off + 8);
}

function buildPacket(headerOpts, bodyBuf, tlvs = []) {
  let tlvTotal = 0;
  for (const t of tlvs) {
    if (t.value.length % 2 !== 0) {
      throw new Error(`Odd TLV length: ${t.value.length}`);
    }
    tlvTotal += 4 + t.value.length;
  }
  const totalLen = 34 + bodyBuf.length + tlvTotal;
  const pkt = Buffer.alloc(totalLen);

  const sdoId = headerOpts.sdoId & 0x0fff;
  const majorSdo = (sdoId >> 8) & 0x0f;
  const minorSdo = sdoId & 0xff;
  const msgType = headerOpts.messageType & 0x0f;
  const verMinor = headerOpts.versionMinor & 0x0f;

  pkt[0] = (majorSdo << 4) | msgType;
  pkt[1] = (verMinor << 4) | 2; // PTPv2
  pkt.writeUInt16BE(totalLen, 2);
  pkt[4] = headerOpts.domainNumber & 0xff;
  pkt[5] = minorSdo;
  pkt.writeUInt16BE(headerOpts.flags & FLAG_MASK_2019, 6);
  pkt.writeBigInt64BE(headerOpts.correctionField, 8);
  pkt.writeUInt32BE(0, 16); // messageTypeSpecific = 0
  writePortId(pkt, 20, headerOpts.sourceClock, headerOpts.sourcePort);
  pkt.writeUInt16BE(headerOpts.sequenceId & 0xffff, 30);
  pkt[32] = 0; // controlField = 0 (IEEE 1588-2019)
  pkt.writeInt8(headerOpts.logMessageInterval, 33);

  bodyBuf.copy(pkt, 34);
  let pos = 34 + bodyBuf.length;
  for (const t of tlvs) {
    pkt.writeUInt16BE(t.type & 0xffff, pos);
    pkt.writeUInt16BE(t.value.length & 0xffff, pos + 2);
    t.value.copy(pkt, pos + 4);
    pos += 4 + t.value.length;
  }
  return pkt;
}

function makeGptpFollowUpInfoTlv() {
  const v = Buffer.alloc(28);
  v[0] = 0x00;
  v[1] = 0x80;
  v[2] = 0xc2; // IEEE 802.1 OUI
  v[3] = 0x00;
  v[4] = 0x00;
  v[5] = 0x01; // subType 1 = Follow_Up Information TLV
  const rateOffset = (nextRange(200000) - 100000) | 0;
  v.writeInt32BE(rateOffset, 6);
  v.writeUInt16BE(nextRange(64), 10); // gmTimeBaseIndicator
  v.writeInt16BE(nextRange(3) - 1, 12); // lastGmPhaseChange.msb
  v.writeBigUInt64BE(nextU64() & 0x0000ffffffffffffn, 14); // lastGmPhaseChange.lsb
  v.writeUInt16BE(nextRange(65536), 22); // fractional_ns
  v.writeInt32BE((nextRange(50000) - 25000) | 0, 24); // scaledLastGmFreqChange
  return { type: 0x0003, value: v };
}

function makePathTraceTlv(hops) {
  const v = Buffer.alloc(hops * 8);
  for (let i = 0; i < hops; i++) {
    CLOCK_POOL[(i + nextRange(CLOCK_POOL.length)) % CLOCK_POOL.length].copy(v, i * 8);
  }
  return { type: 0x0008, value: v };
}

function makeAltTimeOffsetTlv(keyField, nameStr) {
  const nameBuf = Buffer.from(nameStr, "ascii");
  const rawLen = 16 + nameBuf.length;
  const paddedLen = rawLen + (rawLen & 1);
  const v = Buffer.alloc(paddedLen);
  v[0] = keyField & 0xff;
  v.writeInt32BE(-10800 + keyField * 3600, 1);
  v.writeInt32BE(3600, 5);
  writeU48BE(v, 9, 1800000000n + BigInt(keyField * 86400));
  v[15] = nameBuf.length;
  nameBuf.copy(v, 16);
  return { type: 0x0009, value: v };
}

function makeReqUnicastTlv(msgType, logPeriod, dur) {
  const v = Buffer.alloc(6);
  v[0] = (msgType & 0x0f) << 4;
  v.writeInt8(logPeriod, 1);
  v.writeUInt32BE(dur >>> 0, 2);
  return { type: 0x0004, value: v };
}

function makeGrantUnicastTlv(msgType, logPeriod, dur, renewal) {
  const v = Buffer.alloc(8);
  v[0] = (msgType & 0x0f) << 4;
  v.writeInt8(logPeriod, 1);
  v.writeUInt32BE(dur >>> 0, 2);
  v[6] = 0;
  v[7] = renewal ? 1 : 0;
  return { type: 0x0005, value: v };
}

function makeCancelUnicastTlv(msgType, flags) {
  const v = Buffer.alloc(2);
  v[0] = ((msgType & 0x0f) << 4) | (flags & 0x03);
  v[1] = 0;
  return { type: 0x0006, value: v };
}

function makeAckCancelUnicastTlv(msgType, flags) {
  const v = Buffer.alloc(2);
  v[0] = ((msgType & 0x0f) << 4) | (flags & 0x03);
  v[1] = 0;
  return { type: 0x0007, value: v };
}

function makeManagementTlv(mgmtId, payloadBytes) {
  const v = Buffer.alloc(2 + payloadBytes.length);
  v.writeUInt16BE(mgmtId & 0xffff, 0);
  payloadBytes.copy(v, 2);
  return { type: 0x0001, value: v };
}

function makePadTlv(len) {
  return { type: 0x8008, value: Buffer.alloc(len) };
}

function generatePackets() {
  const packets = [];
  let seq = 1;
  let baseSec = 1767168000n; // 2025-12-31T08:00:00Z TAI-ish

  const randomHeader = (msgType, sdoId, flags, logInt) => ({
    messageType: msgType,
    sdoId,
    versionMinor: nextRange(5) === 0 ? 0 : 1, // 80% PTPv2.1, 20% PTPv2.0
    domainNumber: [0, 24, 44, 127][nextRange(4)],
    flags,
    correctionField: (BigInt(nextRange(500000) - 50000) << 16n) + BigInt(nextRange(65536)),
    sourceClock: CLOCK_POOL[nextRange(CLOCK_POOL.length)],
    sourcePort: 1 + nextRange(16),
    sequenceId: seq++ & 0xffff,
    logMessageInterval: logInt,
  });

  const nextTs = () => {
    baseSec += BigInt(nextRange(2));
    return { secs: baseSec, nanos: nextRange(1_000_000_000) };
  };

  // 1. 520 Sync (0x0)
  for (let i = 0; i < 520; i++) {
    const body = Buffer.alloc(10);
    const ts = nextTs();
    writeTimestamp(body, 0, ts.secs, ts.nanos);
    const flags = (i & 1 ? 0x0200 : 0x0000) | 0x0008; // twoStep | ptpTimescale
    packets.push(buildPacket(randomHeader(0x0, i % 3 === 0 ? 0x100 : 0x000, flags, -3), body));
  }

  // 2. 520 FollowUp (0x8) with IEEE 802.1AS gPTP Follow_Up Information TLV
  for (let i = 0; i < 520; i++) {
    const body = Buffer.alloc(10);
    const ts = nextTs();
    writeTimestamp(body, 0, ts.secs, ts.nanos);
    const tlvs = [makeGptpFollowUpInfoTlv()];
    if (i % 8 === 0) {
      tlvs.push(makePadTlv(4));
    }
    packets.push(buildPacket(randomHeader(0x8, 0x100, 0x0008 | 0x0010 | 0x0020, -3), body, tlvs));
  }

  // 3. 360 DelayReq (0x1)
  for (let i = 0; i < 360; i++) {
    const body = Buffer.alloc(10);
    const ts = nextTs();
    writeTimestamp(body, 0, ts.secs, ts.nanos);
    const flags = i % 4 === 0 ? 0x0400 : 0x0000; // unicast
    packets.push(buildPacket(randomHeader(0x1, 0x000, flags, 0x7f), body));
  }

  // 4. 360 DelayResp (0x9)
  for (let i = 0; i < 360; i++) {
    const body = Buffer.alloc(20);
    const ts = nextTs();
    writeTimestamp(body, 0, ts.secs, ts.nanos);
    writePortId(body, 10, CLOCK_POOL[nextRange(CLOCK_POOL.length)], 1 + nextRange(8));
    const flags = (i % 4 === 0 ? 0x0400 : 0x0000) | 0x0008;
    packets.push(buildPacket(randomHeader(0x9, 0x000, flags, -4), body));
  }

  // 5. 240 PdelayReq (0x2)
  for (let i = 0; i < 240; i++) {
    const body = Buffer.alloc(20);
    const ts = nextTs();
    writeTimestamp(body, 0, ts.secs, ts.nanos);
    packets.push(buildPacket(randomHeader(0x2, 0x100, 0x0008, 0), body));
  }

  // 6. 240 PdelayResp (0x3)
  for (let i = 0; i < 240; i++) {
    const body = Buffer.alloc(20);
    const ts = nextTs();
    writeTimestamp(body, 0, ts.secs, ts.nanos);
    writePortId(body, 10, CLOCK_POOL[nextRange(CLOCK_POOL.length)], 1 + nextRange(8));
    packets.push(buildPacket(randomHeader(0x3, 0x100, 0x0200 | 0x0008, 0x7f), body));
  }

  // 7. 240 PdelayRespFollowUp (0xA)
  for (let i = 0; i < 240; i++) {
    const body = Buffer.alloc(20);
    const ts = nextTs();
    writeTimestamp(body, 0, ts.secs, ts.nanos);
    writePortId(body, 10, CLOCK_POOL[nextRange(CLOCK_POOL.length)], 1 + nextRange(8));
    packets.push(buildPacket(randomHeader(0xa, 0x100, 0x0008, 0x7f), body));
  }

  // 8. 360 Announce (0xB) with PATH_TRACE TLV (4..8 clocks) + occasional AltTimeOffset TLV
  for (let i = 0; i < 360; i++) {
    const body = Buffer.alloc(30);
    const ts = nextTs();
    writeTimestamp(body, 0, ts.secs, ts.nanos);
    body.writeInt16BE(37, 10); // currentUtcOffset = +37s (TAI - UTC)
    body[12] = 0;
    body[13] = [64, 128, 248][nextRange(3)]; // grandmasterPriority1
    body[14] = [6, 7, 52, 187, 248][nextRange(5)]; // clockClass
    body[15] = VALID_ACCURACIES[nextRange(VALID_ACCURACIES.length)]; // clockAccuracy
    body.writeUInt16BE(0x4000 + nextRange(0x3000), 16); // offsetScaledLogVariance
    body[18] = 128 + nextRange(64); // grandmasterPriority2
    const gmClock = CLOCK_POOL[nextRange(8)];
    gmClock.copy(body, 19);
    const hops = 4 + (i % 5); // 4..8 hops in PathTrace
    body.writeUInt16BE(hops - 1, 27); // stepsRemoved
    body[29] = VALID_TIME_SOURCES[nextRange(VALID_TIME_SOURCES.length)];
    const flags = 0x0004 | 0x0008 | 0x0010 | 0x0020 | (i % 17 === 0 ? 0x0040 : 0);
    const tlvs = [makePathTraceTlv(hops)];
    if (i % 6 === 0) {
      tlvs.push(makeAltTimeOffsetTlv(1 + (i % 4), i % 12 === 0 ? "UTC" : "BRT0"));
    }
    packets.push(buildPacket(randomHeader(0xb, 0x000, flags, 1), body, tlvs));
  }

  // 9. 200 Signaling (0xC) with Unicast Negotiation TLVs
  for (let i = 0; i < 200; i++) {
    const body = Buffer.alloc(10);
    writePortId(body, 0, CLOCK_POOL[nextRange(CLOCK_POOL.length)], 1 + nextRange(4));
    const tlvs = [
      makeReqUnicastTlv([0x0, 0x9, 0xb][i % 3], -4 + (i % 5), 60 + (i % 600)),
      makeGrantUnicastTlv([0x0, 0x9, 0xb][i % 3], -4 + (i % 5), 60 + (i % 600), (i & 1) === 0),
    ];
    if (i % 3 === 0) {
      tlvs.push(makeCancelUnicastTlv(0x0, 0x01));
      tlvs.push(makeAckCancelUnicastTlv(0x0, 0x01));
    }
    packets.push(buildPacket(randomHeader(0xc, 0x000, 0x0400, 0x7f), body, tlvs));
  }

  // 10. 160 Management (0xD) with MANAGEMENT TLV + PAD TLV
  for (let i = 0; i < 160; i++) {
    const body = Buffer.alloc(14);
    writePortId(body, 0, CLOCK_POOL[nextRange(CLOCK_POOL.length)], 0xffff);
    body[10] = 4; // startingBoundaryHops
    body[11] = 2 + (i % 3); // boundaryHops
    body[12] = i % 5; // actionField (GET..ACKNOWLEDGE)
    body[13] = 0; // reserved
    const payloadLen = 4 + (i % 4) * 4;
    const payload = Buffer.alloc(payloadLen);
    for (let k = 0; k < payloadLen; k++) {
      payload[k] = (i * 17 + k * 31) & 0xff;
    }
    const tlvs = [makeManagementTlv(0x2000 + (i % 16), payload), makePadTlv((i % 3) * 4)];
    packets.push(buildPacket(randomHeader(0xd, 0x000, 0x0000, 0x7f), body, tlvs));
  }

  // Deterministic Fisher-Yates shuffle so branch prediction sees realistic mixed traffic
  for (let i = packets.length - 1; i > 0; i--) {
    const j = nextRange(i + 1);
    const tmp = packets[i];
    packets[i] = packets[j];
    packets[j] = tmp;
  }

  return packets;
}

// ---------------------------------------------------------------------------
// Independent Wire Oracle (FNV-1a 64-bit) — must match Blood and Rust bit-for-bit
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf, start, end) {
  for (let i = start; i < end; i++) {
    h = mix(h, buf[i]);
  }
  return h;
}

function readU48BE(buf, off) {
  return (BigInt(buf.readUInt16BE(off)) << 32n) | BigInt(buf.readUInt32BE(off + 2));
}

function foldClockId(h, buf, off) {
  return mix(h, buf.readBigUInt64BE(off));
}

function foldPortId(h, buf, off) {
  h = foldClockId(h, buf, off);
  return mix(h, buf.readUInt16BE(off + 8));
}

function foldTimestamp(h, buf, off) {
  const secs = readU48BE(buf, off);
  const nanos = buf.readUInt32BE(off + 6);
  if (nanos >= 1_000_000_000) return null;
  h = mix(h, secs);
  return mix(h, nanos);
}

const BODY_LENS = new Map([
  [0x0, 10],
  [0x1, 10],
  [0x2, 20],
  [0x3, 20],
  [0x8, 10],
  [0x9, 20],
  [0xa, 20],
  [0xb, 30],
  [0xc, 10],
  [0xd, 14],
]);

function oracleOneCall(stream) {
  let pos = 0;
  let h = FNV_OFFSET;
  let pktCount = 0n;
  let totalTlvs = 0n;

  while (pos < stream.length) {
    if (stream.length - pos < 2) return REJECTED;
    const plen = stream.readUInt16LE(pos);
    pos += 2;
    if (plen === 0 || plen > stream.length - pos) return REJECTED;
    const pkt = stream.subarray(pos, pos + plen);
    pos += plen;

    if (pkt.length < 34) return REJECTED;
    const b0 = pkt[0];
    const b1 = pkt[1];
    if ((b1 & 0x0f) !== 2) return REJECTED;
    const mt = b0 & 0x0f;
    const bodyLen = BODY_LENS.get(mt);
    if (bodyLen === undefined) return REJECTED;
    const msgLen = pkt.readUInt16BE(2);
    if (msgLen < 34 + bodyLen || msgLen > pkt.length) return REJECTED;

    const sdoId = ((b0 & 0xf0) << 4) | pkt[5];
    const domain = pkt[4];
    const flags = pkt.readUInt16BE(6) & FLAG_MASK_2019;
    const corr = pkt.readBigUInt64BE(8);
    const seqId = pkt.readUInt16BE(30);
    const logInt = pkt[33];

    h = mix(h, mt);
    h = mix(h, sdoId);
    h = mix(h, b1);
    h = mix(h, domain);
    h = mix(h, flags);
    h = mix(h, corr);
    h = foldPortId(h, pkt, 20);
    h = mix(h, seqId);
    h = mix(h, logInt);

    const b = 34;
    if (mt === 0x0 || mt === 0x1 || mt === 0x2 || mt === 0x8) {
      h = foldTimestamp(h, pkt, b);
      if (h === null) return REJECTED;
    } else if (mt === 0x3 || mt === 0x9 || mt === 0xa) {
      h = foldTimestamp(h, pkt, b);
      if (h === null) return REJECTED;
      h = foldPortId(h, pkt, b + 10);
    } else if (mt === 0xb) {
      h = foldTimestamp(h, pkt, b);
      if (h === null) return REJECTED;
      h = mix(h, pkt.readUInt16BE(b + 10)); // current_utc_offset as u16
      h = mix(h, pkt[b + 13]); // gm_priority1
      h = mix(h, pkt[b + 14]); // clock_class
      h = mix(h, pkt[b + 15]); // clock_accuracy
      h = mix(h, pkt.readUInt16BE(b + 16)); // offset_scaled_log_variance
      h = mix(h, pkt[b + 18]); // gm_priority2
      h = foldClockId(h, pkt, b + 19);
      h = mix(h, pkt.readUInt16BE(b + 27)); // steps_removed
      h = mix(h, pkt[b + 29]); // time_source
    } else if (mt === 0xc || mt === 0xd) {
      h = foldPortId(h, pkt, b);
    }

    let tpos = b + bodyLen;
    let tlvCount = 0n;
    while (tpos < msgLen) {
      if (msgLen - tpos < 4) return REJECTED;
      const tType = pkt.readUInt16BE(tpos);
      const tLen = pkt.readUInt16BE(tpos + 2);
      if ((tLen & 1) !== 0 || tpos + 4 + tLen > msgLen) return REJECTED;
      h = mix(h, tType);
      h = mix(h, tLen);
      h = foldBytes(h, pkt, tpos + 4, tpos + 4 + tLen);
      tpos += 4 + tLen;
      tlvCount += 1n;
    }
    h = mix(h, tlvCount);
    totalTlvs += tlvCount;
    pktCount += 1n;
  }

  if (pktCount === 0n) return REJECTED;
  h = mix(h, pktCount);
  h = mix(h, totalTlvs);
  return h === REJECTED ? h ^ 1n : h;
}

const packets = generatePackets();
const parts = [];
const countsByType = new Map();
let totalTlvCount = 0;

for (const pkt of packets) {
  const hdr = Buffer.alloc(2);
  hdr.writeUInt16LE(pkt.length, 0);
  parts.push(hdr, pkt);
  const mt = pkt[0] & 0x0f;
  countsByType.set(mt, (countsByType.get(mt) || 0) + 1);
  // count TLVs
  let tpos = 34 + BODY_LENS.get(mt);
  while (tpos < pkt.length) {
    const tlen = pkt.readUInt16BE(tpos + 2);
    tpos += 4 + tlen;
    totalTlvCount++;
  }
}

const stream = Buffer.concat(parts);
fs.writeFileSync(OUT_PATH, stream);

const sha256 = crypto.createHash("sha256").update(stream).digest("hex");
const checksum = oracleOneCall(stream);
if (checksum === REJECTED) {
  throw new Error("Oracle returned REJECTED!");
}

console.log(`fixture: ${OUT_PATH}`);
console.log(`size:    ${stream.length} bytes (${(stream.length / 1024).toFixed(2)} KiB)`);
console.log(`packets: ${packets.length}`);
console.log(`tlvs:    ${totalTlvCount}`);
console.log(`sha256:  ${sha256}`);
console.log(`oracle:  0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);
console.log("counts:", Object.fromEntries([...countsByType.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => [`0x${k.toString(16)}`, v])));
