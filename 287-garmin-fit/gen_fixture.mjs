#!/usr/bin/env node
// Deterministic generator for _bench/287-garmin-fit/fixture.bin.
// Emits a chained 2-file canonical Garmin/ANT+ .FIT binary (~200 KiB):
//   File 1 (LE, arch=0): Road Cycling activity (file_id, device_info, sport,
//     developer_data_id, field_description, event start/stop, 3,600 GPS/HR/
//     cadence/power/grade/temp/speed/altitude records + scaled developer field
//     core_temp + occasional invalid sentinels, 4 laps, session, activity).
//   File 2 (BE, arch=1): Trail Running activity (file_id, sport, event,
//     2,700 records mixing full-timestamp and compressed-timestamp 5-bit
//     rollover headers, 600 HRV partial-invalid uint16 arrays, 3 laps,
//     session, activity).
// Zero external dependencies; bit-for-bit reproducible across runs.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Official FIT SDK 16-entry nibble CRC-16 (poly 0xA001, init 0x0000)
const CRC_NIB = [
  0x0000, 0xCC01, 0xD801, 0x1400,
  0xF001, 0x3C00, 0x2800, 0xE401,
  0xA001, 0x6C00, 0x7800, 0xB401,
  0x5000, 0x9C01, 0x8801, 0x4400,
];

function fitCrc16(bytes, start = 0, end = bytes.length) {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const b = bytes[i];
    let tmp = CRC_NIB[crc & 0xF];
    crc = ((crc >> 4) & 0x0FFF) ^ tmp ^ CRC_NIB[b & 0xF];
    tmp = CRC_NIB[crc & 0xF];
    crc = ((crc >> 4) & 0x0FFF) ^ tmp ^ CRC_NIB[(b >> 4) & 0xF];
  }
  return crc & 0xFFFF;
}

// Deterministic Mulberry32 PRNG
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// FIT Base Type wire codes
const BT_ENUM    = 0x00;
const BT_SINT8   = 0x01;
const BT_UINT8   = 0x02;
const BT_SINT16  = 0x83;
const BT_UINT16  = 0x84;
const BT_SINT32  = 0x85;
const BT_UINT32  = 0x86;
const BT_STRING  = 0x07;
const BT_UINT32Z = 0x8C;
const BT_BYTE    = 0x0D;

const FIT_EPOCH_UNIX = 631065600n;

class FitFileBuilder {
  constructor(protocolVersion, profileVersion) {
    this.protocolVersion = protocolVersion;
    this.profileVersion = profileVersion;
    this.body = [];
  }

  pushU8(v) {
    this.body.push(v & 0xFF);
  }

  pushI8(v) {
    this.body.push(v & 0xFF);
  }

  pushU16(v, be) {
    if (be) {
      this.body.push((v >>> 8) & 0xFF, v & 0xFF);
    } else {
      this.body.push(v & 0xFF, (v >>> 8) & 0xFF);
    }
  }

  pushI16(v, be) {
    this.pushU16(v & 0xFFFF, be);
  }

  pushU32(v, be) {
    if (be) {
      this.body.push((v >>> 24) & 0xFF, (v >>> 16) & 0xFF, (v >>> 8) & 0xFF, v & 0xFF);
    } else {
      this.body.push(v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF);
    }
  }

  pushI32(v, be) {
    this.pushU32(v >>> 0, be);
  }

  pushBytes(arr) {
    for (const b of arr) this.body.push(b & 0xFF);
  }

  pushString(str, fieldSize) {
    const raw = Buffer.from(str, 'utf8');
    const copyLen = Math.min(raw.length, fieldSize);
    for (let i = 0; i < copyLen; i++) this.body.push(raw[i]);
    for (let i = copyLen; i < fieldSize; i++) this.body.push(0);
  }

  writeDef(localNum, be, globalMesgNum, fields, devFields = []) {
    const hasDev = devFields.length > 0;
    this.pushU8((hasDev ? 0x60 : 0x40) | (localNum & 0x0F));
    this.pushU8(0); // reserved
    this.pushU8(be ? 1 : 0); // arch
    this.pushU16(globalMesgNum, be);
    this.pushU8(fields.length);
    for (const [fnum, fsz, bt] of fields) {
      this.pushU8(fnum);
      this.pushU8(fsz);
      this.pushU8(bt);
    }
    if (hasDev) {
      this.pushU8(devFields.length);
      for (const [fnum, fsz, devIdx] of devFields) {
        this.pushU8(fnum);
        this.pushU8(fsz);
        this.pushU8(devIdx);
      }
    }
  }

  beginData(localNum) {
    this.pushU8(localNum & 0x0F);
  }

  beginCompressedData(localNum, offset5) {
    this.pushU8(0x80 | ((localNum & 0x03) << 5) | (offset5 & 0x1F));
  }

  finish() {
    const dataSize = this.body.length;
    const out = Buffer.alloc(14 + dataSize + 2);
    out[0] = 14;
    out[1] = this.protocolVersion;
    out.writeUInt16LE(this.profileVersion, 2);
    out.writeUInt32LE(dataSize, 4);
    out.write('.FIT', 8, 4, 'ascii');
    const hcrc = fitCrc16(out, 0, 12);
    out.writeUInt16LE(hcrc, 12);
    for (let i = 0; i < dataSize; i++) out[14 + i] = this.body[i];
    const dcrc = fitCrc16(out, hcrc === 0 ? 0 : 14, 14 + dataSize);
    out.writeUInt16LE(dcrc, 14 + dataSize);
    return out;
  }
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Oracle (100% matching kernel.blood and kernel.rs)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xFFFFFFFFFFFFFFFFn;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = mix(h, BigInt(buf[i]));
  }
  return h;
}

const f64View = new DataView(new ArrayBuffer(8));
function f64ToBits(x) {
  f64View.setFloat64(0, x, true);
  return f64View.getBigUint64(0, true);
}

// Oracle tracks every emitted record/field identically to fitparser 0.12.0 + Blood FitStream
let oracleH = FNV_OFFSET;
let oracleRecords = 0n;
let oracleFields = 0n;

function oracleBeginRecord(globalMesgNum) {
  oracleRecords += 1n;
  oracleH = mix(oracleH, 0xF170n);
  oracleH = mix(oracleH, BigInt(globalMesgNum));
  return { count: 0n };
}

function oracleInt(rec, fnum, val) {
  rec.count += 1n;
  oracleFields += 1n;
  oracleH = mix(oracleH, BigInt(fnum));
  oracleH = mix(oracleH, 1n);
  oracleH = mix(oracleH, BigInt(val) & MASK64);
}

function oracleTimestamp(rec, fnum, fitSecs) {
  rec.count += 1n;
  oracleFields += 1n;
  oracleH = mix(oracleH, BigInt(fnum));
  oracleH = mix(oracleH, 2n);
  oracleH = mix(oracleH, (BigInt(fitSecs) + FIT_EPOCH_UNIX) & MASK64);
}

function oracleF64(rec, fnum, fval) {
  rec.count += 1n;
  oracleFields += 1n;
  oracleH = mix(oracleH, BigInt(fnum));
  oracleH = mix(oracleH, 3n);
  oracleH = mix(oracleH, f64ToBits(fval));
}

function oracleString(rec, fnum, str) {
  const bytes = Buffer.from(str, 'utf8');
  rec.count += 1n;
  oracleFields += 1n;
  oracleH = mix(oracleH, BigInt(fnum));
  oracleH = mix(oracleH, 4n);
  oracleH = mix(oracleH, BigInt(bytes.length));
  oracleH = foldBytes(oracleH, bytes);
}

function oracleByteArray(rec, fnum, bytes) {
  rec.count += 1n;
  oracleFields += 1n;
  oracleH = mix(oracleH, BigInt(fnum));
  oracleH = mix(oracleH, 5n);
  oracleH = mix(oracleH, BigInt(bytes.length));
  for (const b of bytes) {
    oracleH = mix(oracleH, 1n);
    oracleH = mix(oracleH, BigInt(b));
  }
}

function oracleScaledU16Array(rec, fnum, vals, scale) {
  rec.count += 1n;
  oracleFields += 1n;
  oracleH = mix(oracleH, BigInt(fnum));
  oracleH = mix(oracleH, 5n);
  oracleH = mix(oracleH, BigInt(vals.length));
  for (const v of vals) {
    if (v === 0xFFFF) {
      oracleH = mix(oracleH, 0n);
    } else {
      oracleH = mix(oracleH, 3n);
      oracleH = mix(oracleH, f64ToBits(v / scale));
    }
  }
}

function oracleEndRecord(rec) {
  oracleH = mix(oracleH, rec.count);
}

const rng = makeRng(0x287F1701);

// ===========================================================================
// FILE 1: Road Cycling Activity (Little-Endian, 3,600 records + Developer Data)
// ===========================================================================
const f1 = new FitFileBuilder(0x20, 21218);
const startTs1 = 1100000000;

// 1. file_id (mesg 0, slot 0)
f1.writeDef(0, false, 0, [
  [0, 1, BT_ENUM],
  [1, 2, BT_UINT16],
  [2, 2, BT_UINT16],
  [3, 4, BT_UINT32Z],
  [4, 4, BT_UINT32],
  [8, 16, BT_STRING],
]);
f1.beginData(0);
f1.pushU8(4); // activity
f1.pushU16(1, false); // garmin
f1.pushU16(3843, false); // edge_1040
f1.pushU32(3401928374, false);
f1.pushU32(startTs1, false);
f1.pushString('Edge 1040 Solar', 16);
{
  const r = oracleBeginRecord(0);
  oracleInt(r, 0, 4);
  oracleInt(r, 1, 1);
  oracleInt(r, 2, 3843);
  oracleInt(r, 3, 3401928374);
  oracleTimestamp(r, 4, startTs1);
  oracleString(r, 8, 'Edge 1040 Solar');
  oracleEndRecord(r);
}

// 2. device_info (mesg 23, slot 1)
f1.writeDef(1, false, 23, [
  [0, 1, BT_UINT8],
  [2, 2, BT_UINT16],
  [3, 4, BT_UINT32Z],
  [5, 2, BT_UINT16],
  [10, 2, BT_UINT16],
  [11, 1, BT_UINT8],
  [27, 12, BT_STRING],
  [32, 1, BT_UINT8],
  [253, 4, BT_UINT32],
]);
f1.beginData(1);
f1.pushU8(0);
f1.pushU16(1, false);
f1.pushU32(3401928374, false);
f1.pushU16(2140, false); // software_version / 100 = 21.4
f1.pushU16(1024, false); // battery_voltage / 256 = 4.0 V
f1.pushU8(2); // good
f1.pushString('Edge 1040', 12);
f1.pushU8(94);
f1.pushU32(startTs1, false);
{
  const r = oracleBeginRecord(23);
  oracleInt(r, 0, 0);
  oracleInt(r, 2, 1);
  oracleInt(r, 3, 3401928374);
  oracleF64(r, 5, 2140 / 100.0);
  oracleF64(r, 10, 1024 / 256.0);
  oracleInt(r, 11, 2);
  oracleString(r, 27, 'Edge 1040');
  oracleInt(r, 32, 94);
  oracleTimestamp(r, 253, startTs1);
  oracleEndRecord(r);
}

// 3. sport (mesg 12, slot 2)
f1.writeDef(2, false, 12, [
  [0, 1, BT_ENUM],
  [1, 1, BT_ENUM],
  [3, 16, BT_STRING],
]);
f1.beginData(2);
f1.pushU8(2); // cycling
f1.pushU8(7); // road
f1.pushString('Road Cycling', 16);
{
  const r = oracleBeginRecord(12);
  oracleInt(r, 0, 2);
  oracleInt(r, 1, 7);
  oracleString(r, 3, 'Road Cycling');
  oracleEndRecord(r);
}

// 4. developer_data_id (mesg 207, slot 3)
const appUuid = [0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF, 0x01];
f1.writeDef(3, false, 207, [
  [1, 16, BT_BYTE],
  [2, 2, BT_UINT16],
  [3, 1, BT_UINT8],
  [4, 4, BT_UINT32],
]);
f1.beginData(3);
f1.pushBytes(appUuid);
f1.pushU16(1, false);
f1.pushU8(0);
f1.pushU32(102, false);
{
  const r = oracleBeginRecord(207);
  oracleByteArray(r, 1, appUuid);
  oracleInt(r, 2, 1);
  oracleInt(r, 3, 0);
  oracleInt(r, 4, 102);
  oracleEndRecord(r);
}

// 5. field_description (mesg 206, slot 4) -> dev_idx=0, field_num=0, UInt16 (132), scale=10, offset=0
f1.writeDef(4, false, 206, [
  [0, 1, BT_UINT8],
  [1, 1, BT_UINT8],
  [2, 1, BT_UINT8],
  [3, 12, BT_STRING],
  [6, 1, BT_UINT8],
  [7, 1, BT_SINT8],
  [8, 4, BT_STRING],
]);
f1.beginData(4);
f1.pushU8(0);
f1.pushU8(0);
f1.pushU8(BT_UINT16);
f1.pushString('core_temp', 12);
f1.pushU8(10);
f1.pushI8(0);
f1.pushString('C', 4);
{
  const r = oracleBeginRecord(206);
  oracleInt(r, 0, 0);
  oracleInt(r, 1, 0);
  oracleInt(r, 2, BT_UINT16);
  oracleString(r, 3, 'core_temp');
  oracleInt(r, 6, 10);
  oracleInt(r, 7, 0);
  oracleString(r, 8, 'C');
  oracleEndRecord(r);
}

// 6. event (mesg 21, slot 5): Timer Start
f1.writeDef(5, false, 21, [
  [0, 1, BT_ENUM],
  [1, 1, BT_ENUM],
  [3, 4, BT_UINT32],
  [4, 1, BT_UINT8],
  [253, 4, BT_UINT32],
]);
f1.beginData(5);
f1.pushU8(0); // timer
f1.pushU8(0); // start
f1.pushU32(0, false); // manual trigger
f1.pushU8(0);
f1.pushU32(startTs1, false);
{
  const r = oracleBeginRecord(21);
  oracleInt(r, 0, 0);
  oracleInt(r, 1, 0);
  oracleInt(r, 3, 0);
  oracleInt(r, 4, 0);
  oracleTimestamp(r, 253, startTs1);
  oracleEndRecord(r);
}

// 7. record (mesg 20, slot 6, LE, 11 native fields + 1 developer field core_temp)
f1.writeDef(
  6,
  false,
  20,
  [
    [0, 4, BT_SINT32],   // position_lat
    [1, 4, BT_SINT32],   // position_long
    [3, 1, BT_UINT8],    // heart_rate
    [4, 1, BT_UINT8],    // cadence
    [5, 4, BT_UINT32],   // distance (scale 100)
    [7, 2, BT_UINT16],   // power
    [9, 2, BT_SINT16],   // grade (scale 100)
    [13, 1, BT_SINT8],   // temperature
    [73, 4, BT_UINT32],  // enhanced_speed (scale 1000)
    [78, 4, BT_UINT32],  // enhanced_altitude (scale 5, offset 500)
    [253, 4, BT_UINT32], // timestamp
  ],
  [[0, 2, 0]], // dev field: core_temp (UInt16, scale 10)
);

const NUM_REC_F1 = 3600;
let lat1 = 448012340;
let lon1 = -900456780;
let dist1 = 0;
let altRaw1 = 3120; // (3120 / 5) - 500 = 124.0 m

for (let i = 0; i < NUM_REC_F1; i++) {
  const r1 = rng();
  const r2 = rng();
  lat1 += ((r1 % 201) | 0) - 95;
  lon1 += (((r1 >>> 8) % 201) | 0) - 100;
  const speedRaw = 6500 + ((r1 >>> 16) % 5500); // 6.500 .. 11.999 m/s
  dist1 += Math.floor(speedRaw / 10); // cm -> scale 100 = m
  const altDelta = ((r2 % 11) | 0) - 5;
  altRaw1 = Math.max(2600, Math.min(8000, altRaw1 + altDelta));
  // Inject occasional invalid sentinels (~2% HR dropout, ~3% cadence dropout, ~4% power dropout)
  const hr = (i % 53 === 17) ? 0xFF : (128 + (r2 % 56));
  const cad = (i % 37 === 11) ? 0xFF : (72 + ((r2 >>> 8) % 34));
  const pwr = (i % 29 === 7) ? 0xFFFF : (165 + ((r2 >>> 16) % 220));
  const grade = (((r2 >>> 24) % 1601) | 0) - 800; // -8.00% .. +8.00%
  const temp = 16 + ((i / 600) | 0);
  const coreTempRaw = (i % 97 === 5) ? 0xFFFF : (368 + (i % 22)); // 36.8 .. 38.9 C
  const ts = startTs1 + i;

  f1.beginData(6);
  f1.pushI32(lat1, false);
  f1.pushI32(lon1, false);
  f1.pushU8(hr);
  f1.pushU8(cad);
  f1.pushU32(dist1, false);
  f1.pushU16(pwr, false);
  f1.pushI16(grade, false);
  f1.pushI8(temp);
  f1.pushU32(speedRaw, false);
  f1.pushU32(altRaw1, false);
  f1.pushU32(ts, false);
  f1.pushU16(coreTempRaw, false);

  const rec = oracleBeginRecord(20);
  oracleInt(rec, 0, lat1);
  oracleInt(rec, 1, lon1);
  if (hr !== 0xFF) oracleInt(rec, 3, hr);
  if (cad !== 0xFF) oracleInt(rec, 4, cad);
  oracleF64(rec, 5, dist1 / 100.0);
  if (pwr !== 0xFFFF) oracleInt(rec, 7, pwr);
  oracleF64(rec, 9, grade / 100.0);
  oracleInt(rec, 13, temp);
  oracleF64(rec, 73, speedRaw / 1000.0);
  oracleF64(rec, 78, altRaw1 / 5.0 - 500.0);
  oracleTimestamp(rec, 253, ts);
  if (coreTempRaw !== 0xFFFF) oracleF64(rec, 0, coreTempRaw / 10.0);
  oracleEndRecord(rec);
}

// 8. event stop_all (mesg 21, slot 5)
const endTs1 = startTs1 + NUM_REC_F1;
f1.beginData(5);
f1.pushU8(0); // timer
f1.pushU8(4); // stop_all
f1.pushU32(0, false);
f1.pushU8(0);
f1.pushU32(endTs1, false);
{
  const r = oracleBeginRecord(21);
  oracleInt(r, 0, 0);
  oracleInt(r, 1, 4);
  oracleInt(r, 3, 0);
  oracleInt(r, 4, 0);
  oracleTimestamp(r, 253, endTs1);
  oracleEndRecord(r);
}

// 9. 4 x lap (mesg 19, slot 7)
f1.writeDef(7, false, 19, [
  [0, 1, BT_ENUM],
  [1, 1, BT_ENUM],
  [2, 4, BT_UINT32],
  [7, 4, BT_UINT32],
  [8, 4, BT_UINT32],
  [9, 4, BT_UINT32],
  [11, 2, BT_UINT16],
  [15, 1, BT_UINT8],
  [16, 1, BT_UINT8],
  [19, 2, BT_UINT16],
  [21, 2, BT_UINT16],
  [22, 2, BT_UINT16],
  [25, 1, BT_ENUM],
  [253, 4, BT_UINT32],
  [254, 2, BT_UINT16],
]);
for (let lap = 0; lap < 4; lap++) {
  const lStart = startTs1 + lap * 900;
  const lEnd = lStart + 900;
  const lDist = Math.floor(dist1 / 4);
  f1.beginData(7);
  f1.pushU8(9); // lap
  f1.pushU8(1); // stop
  f1.pushU32(lStart, false);
  f1.pushU32(900000, false);
  f1.pushU32(900000, false);
  f1.pushU32(lDist, false);
  f1.pushU16(245 + lap * 12, false);
  f1.pushU8(152 + lap);
  f1.pushU8(178 + lap);
  f1.pushU16(258 + lap * 5, false);
  f1.pushU16(95 + lap * 10, false);
  f1.pushU16(90 + lap * 8, false);
  f1.pushU8(2); // cycling
  f1.pushU32(lEnd, false);
  f1.pushU16(lap, false);

  const r = oracleBeginRecord(19);
  oracleInt(r, 0, 9);
  oracleInt(r, 1, 1);
  oracleTimestamp(r, 2, lStart);
  oracleF64(r, 7, 900000 / 1000.0);
  oracleF64(r, 8, 900000 / 1000.0);
  oracleF64(r, 9, lDist / 100.0);
  oracleInt(r, 11, 245 + lap * 12);
  oracleInt(r, 15, 152 + lap);
  oracleInt(r, 16, 178 + lap);
  oracleInt(r, 19, 258 + lap * 5);
  oracleInt(r, 21, 95 + lap * 10);
  oracleInt(r, 22, 90 + lap * 8);
  oracleInt(r, 25, 2);
  oracleTimestamp(r, 253, lEnd);
  oracleInt(r, 254, lap);
  oracleEndRecord(r);
}

// 10. session (mesg 18, slot 8)
f1.writeDef(8, false, 18, [
  [0, 1, BT_ENUM],
  [1, 1, BT_ENUM],
  [2, 4, BT_UINT32],
  [5, 1, BT_ENUM],
  [6, 1, BT_ENUM],
  [7, 4, BT_UINT32],
  [8, 4, BT_UINT32],
  [9, 4, BT_UINT32],
  [11, 2, BT_UINT16],
  [16, 1, BT_UINT8],
  [17, 1, BT_UINT8],
  [20, 2, BT_UINT16],
  [21, 2, BT_UINT16],
  [22, 2, BT_UINT16],
  [23, 2, BT_UINT16],
  [26, 2, BT_UINT16],
  [253, 4, BT_UINT32],
  [254, 2, BT_UINT16],
]);
f1.beginData(8);
f1.pushU8(9);
f1.pushU8(1);
f1.pushU32(startTs1, false);
f1.pushU8(2);
f1.pushU8(7);
f1.pushU32(3600000, false);
f1.pushU32(3600000, false);
f1.pushU32(dist1, false);
f1.pushU16(1052, false);
f1.pushU8(154);
f1.pushU8(183);
f1.pushU16(265, false);
f1.pushU16(384, false);
f1.pushU16(440, false);
f1.pushU16(412, false);
f1.pushU16(4, false);
f1.pushU32(endTs1, false);
f1.pushU16(0, false);
{
  const r = oracleBeginRecord(18);
  oracleInt(r, 0, 9);
  oracleInt(r, 1, 1);
  oracleTimestamp(r, 2, startTs1);
  oracleInt(r, 5, 2);
  oracleInt(r, 6, 7);
  oracleF64(r, 7, 3600000 / 1000.0);
  oracleF64(r, 8, 3600000 / 1000.0);
  oracleF64(r, 9, dist1 / 100.0);
  oracleInt(r, 11, 1052);
  oracleInt(r, 16, 154);
  oracleInt(r, 17, 183);
  oracleInt(r, 20, 265);
  oracleInt(r, 21, 384);
  oracleInt(r, 22, 440);
  oracleInt(r, 23, 412);
  oracleInt(r, 26, 4);
  oracleTimestamp(r, 253, endTs1);
  oracleInt(r, 254, 0);
  oracleEndRecord(r);
}

// 11. activity (mesg 34, slot 9)
f1.writeDef(9, false, 34, [
  [0, 4, BT_UINT32],
  [1, 2, BT_UINT16],
  [2, 1, BT_ENUM],
  [3, 1, BT_ENUM],
  [4, 1, BT_ENUM],
  [253, 4, BT_UINT32],
]);
f1.beginData(9);
f1.pushU32(3600000, false);
f1.pushU16(1, false);
f1.pushU8(0); // manual
f1.pushU8(26); // activity
f1.pushU8(1); // stop
f1.pushU32(endTs1, false);
{
  const r = oracleBeginRecord(34);
  oracleF64(r, 0, 3600000 / 1000.0);
  oracleInt(r, 1, 1);
  oracleInt(r, 2, 0);
  oracleInt(r, 3, 26);
  oracleInt(r, 4, 1);
  oracleTimestamp(r, 253, endTs1);
  oracleEndRecord(r);
}

const bytesFile1 = f1.finish();

// ===========================================================================
// FILE 2 (Chained!): Trail Running Activity (Big-Endian, Compressed Timestamps + HRV)
// ===========================================================================
const f2 = new FitFileBuilder(0x20, 21218);
const startTs2 = 1100100000;

// 1. file_id (mesg 0, slot 0, BE)
f2.writeDef(0, true, 0, [
  [0, 1, BT_ENUM],
  [1, 2, BT_UINT16],
  [2, 2, BT_UINT16],
  [3, 4, BT_UINT32Z],
  [4, 4, BT_UINT32],
  [8, 16, BT_STRING],
]);
f2.beginData(0);
f2.pushU8(4);
f2.pushU16(1, true);
f2.pushU16(3943, true);
f2.pushU32(3409876543, true);
f2.pushU32(startTs2, true);
f2.pushString('Fenix 7X Pro', 16);
{
  const r = oracleBeginRecord(0);
  oracleInt(r, 0, 4);
  oracleInt(r, 1, 1);
  oracleInt(r, 2, 3943);
  oracleInt(r, 3, 3409876543);
  oracleTimestamp(r, 4, startTs2);
  oracleString(r, 8, 'Fenix 7X Pro');
  oracleEndRecord(r);
}

// 2. sport (mesg 12, slot 1, BE)
f2.writeDef(1, true, 12, [
  [0, 1, BT_ENUM],
  [1, 1, BT_ENUM],
  [3, 12, BT_STRING],
]);
f2.beginData(1);
f2.pushU8(1); // running
f2.pushU8(3); // trail
f2.pushString('Trail Run', 12);
{
  const r = oracleBeginRecord(12);
  oracleInt(r, 0, 1);
  oracleInt(r, 1, 3);
  oracleString(r, 3, 'Trail Run');
  oracleEndRecord(r);
}

// 3. event start (mesg 21, slot 2, BE)
f2.writeDef(2, true, 21, [
  [0, 1, BT_ENUM],
  [1, 1, BT_ENUM],
  [3, 4, BT_UINT32],
  [253, 4, BT_UINT32],
]);
f2.beginData(2);
f2.pushU8(0);
f2.pushU8(0);
f2.pushU32(0, true);
f2.pushU32(startTs2, true);
{
  const r = oracleBeginRecord(21);
  oracleInt(r, 0, 0);
  oracleInt(r, 1, 0);
  oracleInt(r, 3, 0);
  oracleTimestamp(r, 253, startTs2);
  oracleEndRecord(r);
}

// 4. Redefine slot 0 (BE full-timestamp record) and slot 3 (BE compressed-timestamp record)
f2.writeDef(0, true, 20, [
  [0, 4, BT_SINT32],
  [1, 4, BT_SINT32],
  [3, 1, BT_UINT8],
  [4, 1, BT_UINT8],
  [5, 4, BT_UINT32],
  [13, 1, BT_SINT8],
  [73, 4, BT_UINT32],
  [78, 4, BT_UINT32],
  [253, 4, BT_UINT32],
]);
f2.writeDef(3, true, 20, [
  [0, 4, BT_SINT32],
  [1, 4, BT_SINT32],
  [3, 1, BT_UINT8],
  [4, 1, BT_UINT8],
  [5, 4, BT_UINT32],
  [13, 1, BT_SINT8],
  [73, 4, BT_UINT32],
  [78, 4, BT_UINT32],
]);

const NUM_REC_F2 = 2700;
let lat2 = -280123456;
let lon2 = -556789012;
let dist2 = 0;
let altRaw2 = 6200; // (6200 / 5) - 500 = 740.0 m
let curTs2 = startTs2;

for (let i = 0; i < NUM_REC_F2; i++) {
  const r1 = rng();
  const r2 = rng();
  const stepSec = i === 0 ? 0 : (1 + (r1 % 3)); // 1..3s steps -> frequent 32s rollovers!
  curTs2 += stepSec;
  lat2 += ((r1 % 141) | 0) - 70;
  lon2 += (((r1 >>> 8) % 141) | 0) - 70;
  const speedRaw = 2400 + ((r1 >>> 16) % 2400); // 2.400 .. 4.799 m/s
  dist2 += Math.floor((speedRaw * Math.max(stepSec, 1)) / 10);
  altRaw2 = Math.max(4000, Math.min(12000, altRaw2 + ((r2 % 15) | 0) - 7));
  const hr = (i % 61 === 13) ? 0xFF : (138 + (r2 % 48));
  const cad = (i % 43 === 9) ? 0xFF : (82 + ((r2 >>> 8) % 16));
  const temp = 11 - ((i / 900) | 0); // drops slightly into cooler mountain air

  const useCompressed = i > 0 && (i % 30 !== 0);
  if (useCompressed) {
    f2.beginCompressedData(3, curTs2 & 0x1F);
  } else {
    f2.beginData(0);
  }
  f2.pushI32(lat2, true);
  f2.pushI32(lon2, true);
  f2.pushU8(hr);
  f2.pushU8(cad);
  f2.pushU32(dist2, true);
  f2.pushI8(temp);
  f2.pushU32(speedRaw, true);
  f2.pushU32(altRaw2, true);
  if (!useCompressed) {
    f2.pushU32(curTs2, true);
  }

  const rec = oracleBeginRecord(20);
  oracleInt(rec, 0, lat2);
  oracleInt(rec, 1, lon2);
  if (hr !== 0xFF) oracleInt(rec, 3, hr);
  if (cad !== 0xFF) oracleInt(rec, 4, cad);
  oracleF64(rec, 5, dist2 / 100.0);
  oracleInt(rec, 13, temp);
  oracleF64(rec, 73, speedRaw / 1000.0);
  oracleF64(rec, 78, altRaw2 / 5.0 - 500.0);
  oracleTimestamp(rec, 253, curTs2);
  oracleEndRecord(rec);
}

// 5. 600 x hrv (mesg 78, slot 4, BE): 5-element uint16 arrays with partial 0xFFFF sentinels
f2.writeDef(4, true, 78, [[0, 10, BT_UINT16]]);
for (let i = 0; i < 600; i++) {
  const rv = rng();
  const validCount = 2 + (rv % 4); // 2..5 valid R-R intervals
  const arr = [];
  f2.beginData(4);
  for (let k = 0; k < 5; k++) {
    const val = k < validCount ? (340 + ((rv >>> (k * 4)) % 280)) : 0xFFFF;
    arr.push(val);
    f2.pushU16(val, true);
  }
  const rec = oracleBeginRecord(78);
  oracleScaledU16Array(rec, 0, arr, 1000.0);
  oracleEndRecord(rec);
}

// 6. 3 x lap (mesg 19, slot 5, BE)
f2.writeDef(5, true, 19, [
  [0, 1, BT_ENUM],
  [1, 1, BT_ENUM],
  [2, 4, BT_UINT32],
  [7, 4, BT_UINT32],
  [8, 4, BT_UINT32],
  [9, 4, BT_UINT32],
  [11, 2, BT_UINT16],
  [15, 1, BT_UINT8],
  [16, 1, BT_UINT8],
  [21, 2, BT_UINT16],
  [22, 2, BT_UINT16],
  [25, 1, BT_ENUM],
  [253, 4, BT_UINT32],
  [254, 2, BT_UINT16],
]);
const dur2 = curTs2 - startTs2;
for (let lap = 0; lap < 3; lap++) {
  const lStart = startTs2 + Math.floor((dur2 * lap) / 3);
  const lEnd = startTs2 + Math.floor((dur2 * (lap + 1)) / 3);
  const lDurMs = (lEnd - lStart) * 1000;
  const lDist = Math.floor(dist2 / 3);
  f2.beginData(5);
  f2.pushU8(9);
  f2.pushU8(1);
  f2.pushU32(lStart, true);
  f2.pushU32(lDurMs, true);
  f2.pushU32(lDurMs, true);
  f2.pushU32(lDist, true);
  f2.pushU16(310 + lap * 15, true);
  f2.pushU8(160 + lap);
  f2.pushU8(184 + lap);
  f2.pushU16(210 + lap * 20, true);
  f2.pushU16(185 + lap * 15, true);
  f2.pushU8(1); // running
  f2.pushU32(lEnd, true);
  f2.pushU16(lap, true);

  const r = oracleBeginRecord(19);
  oracleInt(r, 0, 9);
  oracleInt(r, 1, 1);
  oracleTimestamp(r, 2, lStart);
  oracleF64(r, 7, lDurMs / 1000.0);
  oracleF64(r, 8, lDurMs / 1000.0);
  oracleF64(r, 9, lDist / 100.0);
  oracleInt(r, 11, 310 + lap * 15);
  oracleInt(r, 15, 160 + lap);
  oracleInt(r, 16, 184 + lap);
  oracleInt(r, 21, 210 + lap * 20);
  oracleInt(r, 22, 185 + lap * 15);
  oracleInt(r, 25, 1);
  oracleTimestamp(r, 253, lEnd);
  oracleInt(r, 254, lap);
  oracleEndRecord(r);
}

// 7. session (mesg 18, slot 6, BE)
f2.writeDef(6, true, 18, [
  [0, 1, BT_ENUM],
  [1, 1, BT_ENUM],
  [2, 4, BT_UINT32],
  [5, 1, BT_ENUM],
  [6, 1, BT_ENUM],
  [7, 4, BT_UINT32],
  [8, 4, BT_UINT32],
  [9, 4, BT_UINT32],
  [11, 2, BT_UINT16],
  [16, 1, BT_UINT8],
  [17, 1, BT_UINT8],
  [22, 2, BT_UINT16],
  [23, 2, BT_UINT16],
  [26, 2, BT_UINT16],
  [253, 4, BT_UINT32],
  [254, 2, BT_UINT16],
]);
f2.beginData(6);
f2.pushU8(9);
f2.pushU8(1);
f2.pushU32(startTs2, true);
f2.pushU8(1); // running
f2.pushU8(3); // trail
f2.pushU32(dur2 * 1000, true);
f2.pushU32(dur2 * 1000, true);
f2.pushU32(dist2, true);
f2.pushU16(975, true);
f2.pushU8(162);
f2.pushU8(187);
f2.pushU16(690, true);
f2.pushU16(600, true);
f2.pushU16(3, true);
f2.pushU32(curTs2, true);
f2.pushU16(0, true);
{
  const r = oracleBeginRecord(18);
  oracleInt(r, 0, 9);
  oracleInt(r, 1, 1);
  oracleTimestamp(r, 2, startTs2);
  oracleInt(r, 5, 1);
  oracleInt(r, 6, 3);
  oracleF64(r, 7, (dur2 * 1000) / 1000.0);
  oracleF64(r, 8, (dur2 * 1000) / 1000.0);
  oracleF64(r, 9, dist2 / 100.0);
  oracleInt(r, 11, 975);
  oracleInt(r, 16, 162);
  oracleInt(r, 17, 187);
  oracleInt(r, 22, 690);
  oracleInt(r, 23, 600);
  oracleInt(r, 26, 3);
  oracleTimestamp(r, 253, curTs2);
  oracleInt(r, 254, 0);
  oracleEndRecord(r);
}

// 8. activity (mesg 34, slot 7, BE)
f2.writeDef(7, true, 34, [
  [0, 4, BT_UINT32],
  [1, 2, BT_UINT16],
  [2, 1, BT_ENUM],
  [3, 1, BT_ENUM],
  [4, 1, BT_ENUM],
  [253, 4, BT_UINT32],
]);
f2.beginData(7);
f2.pushU32(dur2 * 1000, true);
f2.pushU16(1, true);
f2.pushU8(0);
f2.pushU8(26);
f2.pushU8(1);
f2.pushU32(curTs2, true);
{
  const r = oracleBeginRecord(34);
  oracleF64(r, 0, (dur2 * 1000) / 1000.0);
  oracleInt(r, 1, 1);
  oracleInt(r, 2, 0);
  oracleInt(r, 3, 26);
  oracleInt(r, 4, 1);
  oracleTimestamp(r, 253, curTs2);
  oracleEndRecord(r);
}

const bytesFile2 = f2.finish();
const fixture = Buffer.concat([bytesFile1, bytesFile2]);

oracleH = mix(oracleH, oracleRecords);
oracleH = mix(oracleH, oracleFields);
if (oracleH === REJECTED) oracleH ^= 1n;

writeFileSync(OUT_PATH, fixture);
const sha256 = createHash('sha256').update(fixture).digest('hex');

console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  file1 (LE): ${bytesFile1.length} bytes | file2 (BE): ${bytesFile2.length} bytes`);
console.log(`  records: ${oracleRecords} | valid_fields: ${oracleFields}`);
console.log(`  SHA-256: ${sha256}`);
console.log(`  Oracle FNV-1a: 0x${oracleH.toString(16).padStart(16, '0')} (${oracleH.toString(10)})`);
