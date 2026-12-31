#!/usr/bin/env node
// Deterministic generator & independent wire-oracle for 258-ublox-ubx/fixture.bin.
// Emits 2,400 concatenated valid UBX packets (200 cycles x 12 packets = 290,800 bytes)
// simulating a high-rate 10 Hz RTK/rover GNSS log across NAV-PVT, NAV-POSLLH,
// NAV-STATUS, NAV-DOP, NAV-VELNED, NAV-TIMEUTC, NAV-SAT (16 SVs), RXM-RAWX
// (2x12 dual-band measurements), MON-VER (3 extensions), ACK-ACK/ACK-NAK, and TIM-TP,
// and computes the exact FNV-1a 64-bit parity checksum over the wire bytes.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dir = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dir, "fixture.bin");

const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStrBytes(h, bytes) {
  return foldBytes(mix(h, BigInt(bytes.length)), bytes);
}

// Deterministic xorshift32 PRNG (no Math.random, no wall clock)
let rngState = 0x5542_5831;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}

function fletcher8(buf, start, end) {
  let ckA = 0;
  let ckB = 0;
  for (let i = start; i < end; i++) {
    ckA = (ckA + buf[i]) & 0xff;
    ckB = (ckB + ckA) & 0xff;
  }
  return [ckA, ckB];
}

function makeFrame(msgClass, msgId, payload) {
  const frame = new Uint8Array(8 + payload.length);
  frame[0] = 0xb5;
  frame[1] = 0x62;
  frame[2] = msgClass & 0xff;
  frame[3] = msgId & 0xff;
  frame[4] = payload.length & 0xff;
  frame[5] = (payload.length >>> 8) & 0xff;
  frame.set(payload, 6);
  const [ckA, ckB] = fletcher8(frame, 2, 6 + payload.length);
  frame[6 + payload.length] = ckA;
  frame[7 + payload.length] = ckB;
  return frame;
}

function writeCstrSlot(buf, offset, width, text) {
  const enc = Buffer.from(text, "utf8");
  const n = Math.min(enc.length, width - 1);
  for (let i = 0; i < n; i++) buf[offset + i] = enc[i];
  for (let i = n; i < width; i++) buf[offset + i] = 0;
}

function buildNavPvt(epoch, itow) {
  const p = new Uint8Array(92);
  const dv = new DataView(p.buffer);
  const secTotal = Math.floor(epoch / 10);
  const subMs = (epoch % 10) * 100;
  dv.setUint32(0, itow, true);
  dv.setUint16(4, 2026, true);
  p[6] = 12;
  p[7] = 31;
  p[8] = 12 + Math.floor(secTotal / 3600);
  p[9] = Math.floor((secTotal % 3600) / 60);
  p[10] = secTotal % 60;
  p[11] = 0x0f; // validDate | validTime | fullyResolved | validMag
  dv.setUint32(12, 16 + (epoch % 9), true);
  dv.setInt32(16, subMs * 1_000_000 - 125_000 + ((epoch % 5) - 2) * 1000, true);
  p[20] = 3; // 3D fix
  p[21] = (epoch % 5 === 0) ? 0x63 : 0xa3; // Float vs Fixed RTK
  p[22] = 0xe0;
  p[23] = 18 + (epoch % 10);
  dv.setInt32(24, -466_333_094 + epoch * 42, true);
  dv.setInt32(28, -235_505_199 - epoch * 27, true);
  dv.setInt32(32, 760_120 + (epoch % 25) * 15, true);
  dv.setInt32(36, 762_500 + (epoch % 25) * 15, true);
  dv.setUint32(40, 11 + (epoch % 7), true);
  dv.setUint32(44, 16 + (epoch % 11), true);
  dv.setInt32(48, 3_420 + (epoch % 31) * 10, true);
  dv.setInt32(52, -1_180 + (epoch % 19) * 15, true);
  dv.setInt32(56, ((epoch % 7) - 3) * 12, true);
  dv.setInt32(60, 3_620 + (epoch % 29) * 10, true);
  dv.setInt32(64, 34_100_000 + (epoch % 180) * 1_000, true);
  dv.setUint32(68, 18 + (epoch % 5), true);
  dv.setUint32(72, 110_000 + (epoch % 15) * 1_000, true);
  dv.setUint16(76, 95 + (epoch % 25), true);
  p[78] = 0x00;
  dv.setInt32(84, 34_105_000 + (epoch % 180) * 1_000, true);
  dv.setInt16(88, -2140 + (epoch % 11), true);
  dv.setUint16(90, 40 + (epoch % 5), true);
  return makeFrame(0x01, 0x07, p);
}

function buildNavPosLlh(epoch, itow) {
  const p = new Uint8Array(28);
  const dv = new DataView(p.buffer);
  dv.setUint32(0, itow, true);
  dv.setInt32(4, -466_333_094 + epoch * 42, true);
  dv.setInt32(8, -235_505_199 - epoch * 27, true);
  dv.setInt32(12, 760_120 + (epoch % 25) * 15, true);
  dv.setInt32(16, 762_500 + (epoch % 25) * 15, true);
  dv.setUint32(20, 12 + (epoch % 6), true);
  dv.setUint32(24, 18 + (epoch % 9), true);
  return makeFrame(0x01, 0x02, p);
}

function buildNavStatus(epoch, itow) {
  const p = new Uint8Array(16);
  const dv = new DataView(p.buffer);
  dv.setUint32(0, itow, true);
  p[4] = 3; // 3D fix
  p[5] = 0x0f;
  p[6] = 0x81;
  p[7] = 0x01;
  dv.setUint32(8, 1_840, true);
  dv.setUint32(12, 600_000 + epoch * 100, true);
  return makeFrame(0x01, 0x03, p);
}

function buildNavDop(epoch, itow) {
  const p = new Uint8Array(18);
  const dv = new DataView(p.buffer);
  dv.setUint32(0, itow, true);
  dv.setUint16(4, 145 + (epoch % 15), true);
  dv.setUint16(6, 122 + (epoch % 13), true);
  dv.setUint16(8, 78 + (epoch % 9), true);
  dv.setUint16(10, 102 + (epoch % 11), true);
  dv.setUint16(12, 68 + (epoch % 7), true);
  dv.setUint16(14, 49 + (epoch % 6), true);
  dv.setUint16(16, 46 + (epoch % 6), true);
  return makeFrame(0x01, 0x04, p);
}

function buildNavVelNed(epoch, itow) {
  const p = new Uint8Array(36);
  const dv = new DataView(p.buffer);
  dv.setUint32(0, itow, true);
  dv.setInt32(4, 342 + (epoch % 17), true);
  dv.setInt32(8, -118 + (epoch % 13), true);
  dv.setInt32(12, ((epoch % 5) - 2) * 3, true);
  dv.setUint32(16, 363 + (epoch % 19), true);
  dv.setUint32(20, 362 + (epoch % 19), true);
  dv.setInt32(24, 34_100_000 + (epoch % 90) * 1_000, true);
  dv.setUint32(28, 3 + (epoch % 4), true);
  dv.setUint32(32, 95_000 + (epoch % 10) * 500, true);
  return makeFrame(0x01, 0x12, p);
}

function buildNavTimeUtc(epoch, itow) {
  const p = new Uint8Array(20);
  const dv = new DataView(p.buffer);
  const secTotal = Math.floor(epoch / 10);
  dv.setUint32(0, itow, true);
  dv.setUint32(4, 19 + (epoch % 7), true);
  dv.setInt32(8, ((epoch % 10) * 100_000_000) - 50_000, true);
  dv.setUint16(12, 2026, true);
  p[14] = 12;
  p[15] = 31;
  p[16] = 12 + Math.floor(secTotal / 3600);
  p[17] = Math.floor((secTotal % 3600) / 60);
  p[18] = secTotal % 60;
  p[19] = 0x37;
  return makeFrame(0x01, 0x21, p);
}

function buildNavSat(epoch, itow) {
  const numSvs = 16;
  const p = new Uint8Array(8 + numSvs * 12);
  const dv = new DataView(p.buffer);
  dv.setUint32(0, itow, true);
  p[4] = 1; // version
  p[5] = numSvs;
  const gnssSeq = [0, 0, 0, 0, 0, 2, 2, 2, 2, 3, 3, 3, 6, 6, 6, 6];
  for (let k = 0; k < numSvs; k++) {
    const off = 8 + k * 12;
    const r = nextU32();
    p[off] = gnssSeq[k];
    p[off + 1] = 1 + ((k * 3 + epoch) % 30);
    p[off + 2] = 28 + (r % 24);
    dv.setInt8(off + 3, 8 + ((r >>> 8) % 78));
    dv.setInt16(off + 4, (k * 22 + epoch * 3) % 360, true);
    dv.setInt16(off + 6, ((r >>> 16) % 41) - 20, true);
    const quality = (k < 13) ? 7 : 4;
    const flags = quality | (1 << 3) | (1 << 4) | (1 << 6) | (1 << 8) | (1 << 11) | (1 << 17);
    dv.setUint32(off + 8, flags, true);
  }
  return makeFrame(0x01, 0x35, p);
}

function buildRxmRawx(epoch, subIdx, itow) {
  const numMeas = 12;
  const p = new Uint8Array(16 + numMeas * 32);
  const dv = new DataView(p.buffer);
  const rcvTow = (itow + subIdx * 50) * 0.001;
  dv.setFloat64(0, rcvTow, true);
  dv.setUint16(8, 2350, true);
  dv.setInt8(10, 18);
  p[11] = numMeas;
  p[12] = 0x01; // leapSec valid
  p[13] = 1; // version
  const gnssSeq = [0, 0, 0, 0, 2, 2, 2, 3, 3, 6, 6, 6];
  for (let k = 0; k < numMeas; k++) {
    const off = 16 + k * 32;
    const r = nextU32();
    const pr = 20_100_000.0 + k * 215_432.125 + epoch * 12.5 + (r & 0x3ff) * 0.0625;
    const cp = 105_600_000.0 + k * 1_132_100.25 + epoch * 65.75 + ((r >>> 10) & 0x3ff) * 0.125;
    const dopp = ((k % 2 === 0) ? 1 : -1) * (420.5 + k * 135.25 + (epoch % 40) * 1.5);
    dv.setFloat64(off, pr, true);
    dv.setFloat64(off + 8, cp, true);
    dv.setFloat32(off + 16, dopp, true);
    p[off + 20] = gnssSeq[k];
    p[off + 21] = 1 + ((k * 2 + subIdx + epoch) % 31);
    p[off + 22] = (subIdx === 0) ? 0 : 3; // L1 vs L2C/E5b sigId
    p[off + 23] = (gnssSeq[k] === 6) ? (k % 14) : 0;
    dv.setUint16(off + 24, (12_000 + epoch * 100 + k * 50) & 0xffff, true);
    p[off + 26] = 34 + (r % 18);
    p[off + 27] = 2;
    p[off + 28] = 1;
    p[off + 29] = 1;
    p[off + 30] = 0x07;
    p[off + 31] = 0;
  }
  return makeFrame(0x02, 0x15, p);
}

function buildMonVer(epoch) {
  const exts = [
    `FWVER=HPG 1.${30 + (epoch % 5)}`,
    "PROTVER=27.31",
    `MOD=ZED-F9P-0${epoch % 4}`,
  ];
  const p = new Uint8Array(40 + exts.length * 30);
  writeCstrSlot(p, 0, 30, "EXT CORE 1.00 (3fda8e)");
  writeCstrSlot(p, 30, 10, "00190000");
  for (let i = 0; i < exts.length; i++) {
    writeCstrSlot(p, 40 + i * 30, 30, exts[i]);
  }
  return makeFrame(0x0a, 0x04, p);
}

function buildAck(epoch) {
  const isAck = (epoch % 2) === 0;
  const p = new Uint8Array([0x06, isAck ? 0x08 : 0x01]);
  return makeFrame(0x05, isAck ? 0x01 : 0x00, p);
}

function buildTimTp(epoch, itow) {
  const p = new Uint8Array(16);
  const dv = new DataView(p.buffer);
  dv.setUint32(0, itow, true);
  dv.setUint32(4, (epoch * 0x0100_0000) >>> 0, true);
  dv.setInt32(8, -3_200 + (epoch % 41) * 150, true);
  dv.setUint16(12, 2350, true);
  p[14] = 0x0b;
  p[15] = 0x30;
  return makeFrame(0x0d, 0x01, p);
}

// Generate 200 cycles x 12 packets = 2,400 UBX packets
const CYCLES = 200;
const frames = [];
for (let c = 0; c < CYCLES; c++) {
  const itow = 345_600_000 + c * 100;
  frames.push(buildNavPvt(c, itow));
  frames.push(buildNavPosLlh(c, itow));
  frames.push(buildNavStatus(c, itow));
  frames.push(buildNavDop(c, itow));
  frames.push(buildNavVelNed(c, itow));
  frames.push(buildNavTimeUtc(c, itow));
  frames.push(buildNavSat(c, itow));
  frames.push(buildRxmRawx(c, 0, itow));
  frames.push(buildRxmRawx(c, 1, itow));
  frames.push(buildMonVer(c));
  frames.push(buildAck(c));
  frames.push(buildTimTp(c, itow));
}

let totalLen = 0;
for (const f of frames) totalLen += f.length;
const blob = new Uint8Array(totalLen);
let off = 0;
for (const f of frames) {
  blob.set(f, off);
  off += f.length;
}

writeFileSync(OUT_PATH, blob);
const sha256 = createHash("sha256").update(blob).digest("hex");

// Independent wire-oracle reproducing the exact Blood + Rust benchmark fold
function oracleOneCall(data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pos = 0;
  let h = FNV_OFFSET;
  let count = 0n;

  while (pos < data.length) {
    if (pos + 8 > data.length) return REJECTED;
    if (data[pos] !== 0xb5 || data[pos + 1] !== 0x62) return REJECTED;
    const cls = data[pos + 2];
    const id = data[pos + 3];
    const plen = dv.getUint16(pos + 4, true);
    if (pos + 8 + plen > data.length) return REJECTED;
    const [ca, cb] = fletcher8(data, pos + 2, pos + 6 + plen);
    if (ca !== data[pos + 6 + plen] || cb !== data[pos + 7 + plen]) return REJECTED;

    const p0 = pos + 6;
    count += 1n;
    h = mix(h, BigInt((cls << 8) | id));
    h = mix(h, BigInt(plen));

    if (cls === 0x01 && id === 0x07) {
      // NAV-PVT (92B)
      h = mix(h, BigInt(dv.getUint32(p0 + 0, true)));
      h = mix(h, BigInt(dv.getUint16(p0 + 4, true)));
      h = mix(h, BigInt(data[p0 + 6]));
      h = mix(h, BigInt(data[p0 + 7]));
      h = mix(h, BigInt(data[p0 + 8]));
      h = mix(h, BigInt(data[p0 + 9]));
      h = mix(h, BigInt(data[p0 + 10]));
      h = mix(h, BigInt(data[p0 + 11]));
      h = mix(h, BigInt(dv.getUint32(p0 + 12, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 16, true)));
      h = mix(h, BigInt(data[p0 + 20]));
      h = mix(h, BigInt(data[p0 + 21]));
      h = mix(h, BigInt(data[p0 + 22]));
      h = mix(h, BigInt(data[p0 + 23]));
      h = mix(h, BigInt(dv.getUint32(p0 + 24, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 28, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 32, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 36, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 40, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 44, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 48, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 52, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 56, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 60, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 64, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 68, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 72, true)));
      h = mix(h, BigInt(dv.getUint16(p0 + 76, true)));
      h = mix(h, BigInt(data[p0 + 78]));
      h = mix(h, BigInt(dv.getUint32(p0 + 84, true)));
      h = mix(h, BigInt(dv.getUint16(p0 + 88, true)));
      h = mix(h, BigInt(dv.getUint16(p0 + 90, true)));
    } else if (cls === 0x01 && id === 0x02) {
      // NAV-POSLLH (28B)
      for (let fOff = 0; fOff < 28; fOff += 4) {
        h = mix(h, BigInt(dv.getUint32(p0 + fOff, true)));
      }
    } else if (cls === 0x01 && id === 0x03) {
      // NAV-STATUS (16B)
      h = mix(h, BigInt(dv.getUint32(p0 + 0, true)));
      h = mix(h, BigInt(data[p0 + 4]));
      h = mix(h, BigInt(data[p0 + 5]));
      h = mix(h, BigInt(data[p0 + 6]));
      h = mix(h, BigInt(data[p0 + 7]));
      h = mix(h, BigInt(dv.getUint32(p0 + 8, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 12, true)));
    } else if (cls === 0x01 && id === 0x04) {
      // NAV-DOP (18B)
      h = mix(h, BigInt(dv.getUint32(p0 + 0, true)));
      for (let fOff = 4; fOff < 18; fOff += 2) {
        h = mix(h, BigInt(dv.getUint16(p0 + fOff, true)));
      }
    } else if (cls === 0x01 && id === 0x12) {
      // NAV-VELNED (36B)
      for (let fOff = 0; fOff < 36; fOff += 4) {
        h = mix(h, BigInt(dv.getUint32(p0 + fOff, true)));
      }
    } else if (cls === 0x01 && id === 0x21) {
      // NAV-TIMEUTC (20B)
      h = mix(h, BigInt(dv.getUint32(p0 + 0, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 4, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 8, true)));
      h = mix(h, BigInt(dv.getUint16(p0 + 12, true)));
      h = mix(h, BigInt(data[p0 + 14]));
      h = mix(h, BigInt(data[p0 + 15]));
      h = mix(h, BigInt(data[p0 + 16]));
      h = mix(h, BigInt(data[p0 + 17]));
      h = mix(h, BigInt(data[p0 + 18]));
      h = mix(h, BigInt(data[p0 + 19]));
    } else if (cls === 0x01 && id === 0x35) {
      // NAV-SAT (8 + N*12)
      h = mix(h, BigInt(dv.getUint32(p0 + 0, true)));
      h = mix(h, BigInt(data[p0 + 4]));
      h = mix(h, BigInt(data[p0 + 5]));
      let nSv = 0n;
      for (let sOff = 8; sOff + 12 <= plen; sOff += 12) {
        nSv += 1n;
        h = mix(h, BigInt(data[p0 + sOff + 0]));
        h = mix(h, BigInt(data[p0 + sOff + 1]));
        h = mix(h, BigInt(data[p0 + sOff + 2]));
        h = mix(h, BigInt(data[p0 + sOff + 3]));
        h = mix(h, BigInt(dv.getUint16(p0 + sOff + 4, true)));
        h = mix(h, BigInt(dv.getUint16(p0 + sOff + 6, true)));
        h = mix(h, BigInt(dv.getUint32(p0 + sOff + 8, true)));
      }
      h = mix(h, nSv);
    } else if (cls === 0x02 && id === 0x15) {
      // RXM-RAWX (16 + N*32)
      h = mix(h, dv.getBigUint64(p0 + 0, true));
      h = mix(h, BigInt(dv.getUint16(p0 + 8, true)));
      h = mix(h, BigInt(data[p0 + 10]));
      h = mix(h, BigInt(data[p0 + 11]));
      h = mix(h, BigInt(data[p0 + 12]));
      h = mix(h, BigInt(data[p0 + 13]));
      let nMeas = 0n;
      for (let mOff = 16; mOff + 32 <= plen; mOff += 32) {
        nMeas += 1n;
        h = mix(h, dv.getBigUint64(p0 + mOff + 0, true));
        h = mix(h, dv.getBigUint64(p0 + mOff + 8, true));
        h = mix(h, BigInt(dv.getUint32(p0 + mOff + 16, true)));
        h = mix(h, BigInt(data[p0 + mOff + 20]));
        h = mix(h, BigInt(data[p0 + mOff + 21]));
        h = mix(h, BigInt(data[p0 + mOff + 23]));
        h = mix(h, BigInt(dv.getUint16(p0 + mOff + 24, true)));
        h = mix(h, BigInt(data[p0 + mOff + 26]));
        h = mix(h, BigInt(data[p0 + mOff + 27]));
        h = mix(h, BigInt(data[p0 + mOff + 28]));
        h = mix(h, BigInt(data[p0 + mOff + 29]));
        h = mix(h, BigInt(data[p0 + mOff + 30]));
      }
      h = mix(h, nMeas);
    } else if (cls === 0x0a && id === 0x04) {
      // MON-VER (40 + N*30)
      const swSlot = data.subarray(p0, p0 + 30);
      const swEnd = swSlot.indexOf(0);
      if (swEnd < 0) return REJECTED;
      h = foldStrBytes(h, swSlot.subarray(0, swEnd));
      const hwSlot = data.subarray(p0 + 30, p0 + 40);
      const hwEnd = hwSlot.indexOf(0);
      if (hwEnd < 0) return REJECTED;
      h = foldStrBytes(h, hwSlot.subarray(0, hwEnd));
      let nExt = 0n;
      for (let eOff = 40; eOff + 30 <= plen; eOff += 30) {
        const slot = data.subarray(p0 + eOff, p0 + eOff + 30);
        const z = slot.indexOf(0);
        if (z < 0) return REJECTED;
        if (z > 0) {
          nExt += 1n;
          h = foldStrBytes(h, slot.subarray(0, z));
        }
      }
      h = mix(h, nExt);
    } else if (cls === 0x05 && (id === 0x00 || id === 0x01)) {
      // ACK-NAK / ACK-ACK (2B)
      h = mix(h, BigInt(data[p0 + 0]));
      h = mix(h, BigInt(data[p0 + 1]));
    } else if (cls === 0x0d && id === 0x01) {
      // TIM-TP (16B)
      h = mix(h, BigInt(dv.getUint32(p0 + 0, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 4, true)));
      h = mix(h, BigInt(dv.getUint32(p0 + 8, true)));
      h = mix(h, BigInt(dv.getUint16(p0 + 12, true)));
      h = mix(h, BigInt(data[p0 + 14]));
      h = mix(h, BigInt(data[p0 + 15]));
    } else {
      return REJECTED;
    }

    pos += 8 + plen;
  }

  if (count === 0n) return REJECTED;
  h = mix(h, count);
  return h === REJECTED ? (h ^ 1n) : h;
}

const cs = oracleOneCall(blob);
console.log(`fixture.bin: ${blob.length} bytes (${frames.length} packets)`);
console.log(`sha256:      ${sha256}`);
console.log(`oracle_hex:  0x${cs.toString(16).padStart(16, "0")}`);
console.log(`oracle_dec:  ${cs.toString(10)}`);
