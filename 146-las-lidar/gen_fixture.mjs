#!/usr/bin/env node
// Deterministic fixture generator & independent JS wire oracle for
// 146-las-lidar (ASPRS LAS 1.2 Format 3 + LAS 1.4 Format 6 + LAS 1.4 Format 8).
//
// Produces `_bench/146-las-lidar/fixture.bin` (~240 KiB) containing 3 length-prefixed
// (`u32_be`) canonical ASPRS LAS files totaling 7,000 LiDAR points:
//   1. LAS 1.2 Format 3 (34B/pt): 2,500 points + 2 VLRs (GeoTIFF CRS + Classification Lookup)
//   2. LAS 1.4 Format 6 (30B/pt): 2,500 points + 1 VLR (WKT CRS) + 1 EVLR
//   3. LAS 1.4 Format 8 (38B/pt): 2,000 points + 2 VLRs (WKT CRS + Sensor Metadata)
//
// Zero randomness (`Math.random()` never used), zero timestamps.
// All scales, offsets, and GPS times are exact binary powers of 2 / dyadic fractions so
// IEEE-754 `f64::to_bits()` matches 100% bit-for-bit across Blood, Rust `las 0.11.3`, and JS.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic xorshift64* PRNG
// ---------------------------------------------------------------------------
const MASK64 = 0xffff_ffff_ffff_ffffn;
let rngState = 0x517c_c1b7_2722_0a95n;

function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x ^= (x << 25n) & MASK64;
  x ^= x >> 27n;
  rngState = x;
  return (x * 0x2545_f491_4f6c_dd1dn) & MASK64;
}

function nextU32() {
  return Number(nextU64() & 0xffff_ffffn);
}

function nextRange(n) {
  return nextU32() % n;
}

// ---------------------------------------------------------------------------
// Exact FNV-1a 64-bit contract (identical to Blood & Rust kernels)
// ---------------------------------------------------------------------------
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const FNV_PRIME = 0x0100_0000_01b3n;
const REJECTED = 0xdead_beef_dead_beefn;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldSlice(h, bytes) {
  h = mix(h, BigInt(bytes.length));
  return foldBytes(h, bytes);
}

const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);

function f64ToBits(v) {
  f64View.setFloat64(0, v, true);
  return f64View.getBigUint64(0, true);
}

const enc = new TextEncoder();

function writeFixedAscii(buf, off, len, str) {
  const bytes = enc.encode(str);
  if (bytes.length > len) {
    throw new Error(`string too long for ${len}B field: ${str}`);
  }
  buf.fill(0, off, off + len);
  buf.set(bytes, off);
}

function trimNulSlice(bytes) {
  let end = bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) {
      end = i;
      break;
    }
  }
  return bytes.subarray(0, end);
}

// ---------------------------------------------------------------------------
// Binary LAS file builder
// ---------------------------------------------------------------------------
function makeVlrBytes(userId, recordId, description, payload) {
  const out = new Uint8Array(54 + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0, true);
  writeFixedAscii(out, 2, 16, userId);
  dv.setUint16(18, recordId, true);
  dv.setUint16(20, payload.length, true);
  writeFixedAscii(out, 22, 32, description);
  out.set(payload, 54);
  return out;
}

function makeEvlrBytes(userId, recordId, description, payload) {
  const out = new Uint8Array(60 + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0, true);
  writeFixedAscii(out, 2, 16, userId);
  dv.setUint16(18, recordId, true);
  dv.setBigUint64(20, BigInt(payload.length), true);
  writeFixedAscii(out, 28, 32, description);
  out.set(payload, 60);
  return out;
}

function makeGeoTiffDirPayload() {
  const out = new Uint8Array(32);
  const dv = new DataView(out.buffer);
  // Header: version=1, key_revision=1, minor_revision=0, number_of_keys=3
  dv.setUint16(0, 1, true);
  dv.setUint16(2, 1, true);
  dv.setUint16(4, 0, true);
  dv.setUint16(6, 3, true);
  // Key 1: GTModelTypeGeoKey (1024) = 1 (Projected)
  dv.setUint16(8, 1024, true);
  dv.setUint16(10, 0, true);
  dv.setUint16(12, 1, true);
  dv.setUint16(14, 1, true);
  // Key 2: ProjectedCSTypeGeoKey (3072) = 32610 (WGS 84 / UTM 10N)
  dv.setUint16(16, 3072, true);
  dv.setUint16(18, 0, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 32610, true);
  // Key 3: VerticalCSTypeGeoKey (4096) = 5703 (NAVD88 height)
  dv.setUint16(24, 4096, true);
  dv.setUint16(26, 0, true);
  dv.setUint16(28, 1, true);
  dv.setUint16(30, 5703, true);
  return out;
}

function makeDeterministicPayload(len, seedXor) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = (nextU32() ^ seedXor ^ (i * 13)) & 0xff;
  }
  return out;
}

// Valid ASPRS classifications avoiding legacy overlap code 12 so Blood and las 0.11.3
// agree 100% on `classification` without las-rs's code-12 -> Unclassified remap.
const LEGACY_CLASSES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18];
const EXTENDED_CLASSES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 64, 65, 100];

function buildLasFile({
  versionMinor,
  fileSourceId,
  globalEncoding,
  pointFormat,
  pointCount,
  scale,
  offsetX,
  offsetY,
  offsetZ,
  gpsBase,
  gpsStep,
  vlrs,
  evlrs,
}) {
  const headerSize = versionMinor === 4 ? 375 : 227;
  const recordLen = pointFormat === 3 ? 34 : pointFormat === 6 ? 30 : 38;
  const isExtended = pointFormat >= 6;
  const hasColor = pointFormat === 3 || pointFormat === 8;
  const hasNir = pointFormat === 8;

  const vlrChunks = vlrs.map((v) => makeVlrBytes(v.userId, v.recordId, v.description, v.data));
  const vlrTotal = vlrChunks.reduce((acc, c) => acc + c.length, 0);
  const offsetToPointData = headerSize + vlrTotal;
  const pointDataLen = pointCount * recordLen;

  const evlrChunks = evlrs.map((v) => makeEvlrBytes(v.userId, v.recordId, v.description, v.data));
  const evlrTotal = evlrChunks.reduce((acc, c) => acc + c.length, 0);
  const startOfFirstEvlr = evlrs.length > 0 ? offsetToPointData + pointDataLen : 0;

  const totalLen = offsetToPointData + pointDataLen + evlrTotal;
  const buf = new Uint8Array(totalLen);
  const dv = new DataView(buf.buffer);

  let pos = offsetToPointData;
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  const retCounts = new Array(15).fill(0);

  for (let i = 0; i < pointCount; i++) {
    const rx = (nextU32() % 262144) - 131072; // [-131072, 131071]
    const ry = (nextU32() % 262144) - 131072;
    const rz = (nextU32() % 65536) - 16384;   // [-16384, 49151]

    const wx = scale * rx + offsetX;
    const wy = scale * ry + offsetY;
    const wz = scale * rz + offsetZ;
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
    if (wz < minZ) minZ = wz;
    if (wz > maxZ) maxZ = wz;

    const intensity = nextU32() & 0xffff;
    const maxRet = isExtended ? 15 : 5;
    const numReturns = 1 + nextRange(maxRet);
    const retNum = 1 + nextRange(numReturns);
    retCounts[retNum - 1] += 1;

    const synthetic = (nextU32() & 7) === 0;
    const keyPoint = (nextU32() & 15) === 0;
    const withheld = (nextU32() & 31) === 0;
    const overlap = isExtended ? ((nextU32() & 7) === 1) : false;
    const scanDir = (nextU32() & 1) === 1;
    const edge = (nextU32() & 63) === 0;
    const scannerChannel = isExtended ? (nextU32() & 3) : 0;
    const classification = isExtended
      ? EXTENDED_CLASSES[nextRange(EXTENDED_CLASSES.length)]
      : LEGACY_CLASSES[nextRange(LEGACY_CLASSES.length)];
    const userData = nextU32() & 0xff;
    const pointSourceId = fileSourceId;
    const gpsTime = gpsBase + i * gpsStep;

    dv.setInt32(pos, rx, true);
    dv.setInt32(pos + 4, ry, true);
    dv.setInt32(pos + 8, rz, true);
    dv.setUint16(pos + 12, intensity, true);

    if (!isExtended) {
      const f0 =
        (retNum & 7) |
        ((numReturns & 7) << 3) |
        (scanDir ? 64 : 0) |
        (edge ? 128 : 0);
      const f1 =
        (classification & 31) |
        (synthetic ? 32 : 0) |
        (keyPoint ? 64 : 0) |
        (withheld ? 128 : 0);
      const scanAngleRank = nextRange(181) - 90; // [-90, +90]
      buf[pos + 14] = f0;
      buf[pos + 15] = f1;
      dv.setInt8(pos + 16, scanAngleRank);
      buf[pos + 17] = userData;
      dv.setUint16(pos + 18, pointSourceId, true);
      dv.setFloat64(pos + 20, gpsTime, true);
      // Format 3: RGB at 28..34
      dv.setUint16(pos + 28, nextU32() & 0xffff, true);
      dv.setUint16(pos + 30, nextU32() & 0xffff, true);
      dv.setUint16(pos + 32, nextU32() & 0xffff, true);
    } else {
      const f0 = (retNum & 15) | ((numReturns & 15) << 4);
      const f1 =
        (synthetic ? 1 : 0) |
        (keyPoint ? 2 : 0) |
        (withheld ? 4 : 0) |
        (overlap ? 8 : 0) |
        ((scannerChannel & 3) << 4) |
        (scanDir ? 64 : 0) |
        (edge ? 128 : 0);
      const scanAngleRaw = nextRange(30001) - 15000; // [-15000, +15000] -> [-90, +90] deg
      buf[pos + 14] = f0;
      buf[pos + 15] = f1;
      buf[pos + 16] = classification;
      buf[pos + 17] = userData;
      dv.setInt16(pos + 18, scanAngleRaw, true);
      dv.setUint16(pos + 20, pointSourceId, true);
      dv.setFloat64(pos + 22, gpsTime, true);
      if (hasColor) {
        dv.setUint16(pos + 30, nextU32() & 0xffff, true);
        dv.setUint16(pos + 32, nextU32() & 0xffff, true);
        dv.setUint16(pos + 34, nextU32() & 0xffff, true);
      }
      if (hasNir) {
        // Strictly >= 1 so las-rs `some_or_none_if_zero` yields Some(nir) identically to Blood
        const nirVal = 1 + (nextU32() % 65535);
        dv.setUint16(pos + 36, nirVal, true);
      }
    }
    pos += recordLen;
  }

  // Write Public Header Block
  buf[0] = 0x4c; // 'L'
  buf[1] = 0x41; // 'A'
  buf[2] = 0x53; // 'S'
  buf[3] = 0x46; // 'F'
  dv.setUint16(4, fileSourceId, true);
  dv.setUint16(6, globalEncoding, true);
  for (let g = 0; g < 16; g++) {
    buf[8 + g] = ((fileSourceId + g * 17) & 0xff);
  }
  buf[24] = 1;
  buf[25] = versionMinor;
  writeFixedAscii(buf, 26, 32, "RIEGL VQ-1560 II-S");
  writeFixedAscii(buf, 58, 32, "las_lidar 0.1.0");
  dv.setUint16(90, 180, true); // Day 180
  dv.setUint16(92, 2026, true); // Year 2026
  dv.setUint16(94, headerSize, true);
  dv.setUint32(96, offsetToPointData, true);
  dv.setUint32(100, vlrs.length, true);
  buf[104] = pointFormat;
  dv.setUint16(105, recordLen, true);

  if (versionMinor < 4) {
    dv.setUint32(107, pointCount, true);
    for (let r = 0; r < 5; r++) {
      dv.setUint32(111 + r * 4, retCounts[r], true);
    }
  } else {
    // LAS 1.4 extended formats 6 & 8: legacy counts must be 0 per ASPRS LAS 1.4 R15
    dv.setUint32(107, 0, true);
    for (let r = 0; r < 5; r++) {
      dv.setUint32(111 + r * 4, 0, true);
    }
  }

  dv.setFloat64(131, scale, true);
  dv.setFloat64(139, scale, true);
  dv.setFloat64(147, scale, true);
  dv.setFloat64(155, offsetX, true);
  dv.setFloat64(163, offsetY, true);
  dv.setFloat64(171, offsetZ, true);
  // ASPRS wire order: max_x, min_x, max_y, min_y, max_z, min_z
  dv.setFloat64(179, maxX, true);
  dv.setFloat64(187, minX, true);
  dv.setFloat64(195, maxY, true);
  dv.setFloat64(203, minY, true);
  dv.setFloat64(211, maxZ, true);
  dv.setFloat64(219, minZ, true);

  if (versionMinor === 4) {
    dv.setBigUint64(227, 0n, true); // start_of_waveform_data
    dv.setBigUint64(235, BigInt(startOfFirstEvlr), true);
    dv.setUint32(243, evlrs.length, true);
    dv.setBigUint64(247, BigInt(pointCount), true);
    for (let r = 0; r < 15; r++) {
      dv.setBigUint64(255 + r * 8, BigInt(retCounts[r]), true);
    }
  }

  // Copy VLRs right after header
  let vpos = headerSize;
  for (const vc of vlrChunks) {
    buf.set(vc, vpos);
    vpos += vc.length;
  }

  // Copy EVLRs right after points
  let epos = startOfFirstEvlr;
  for (const ec of evlrChunks) {
    buf.set(ec, epos);
    epos += ec.length;
  }

  return buf;
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (parses `fixture.bin` from raw bytes alone!)
// ---------------------------------------------------------------------------
function oracleOneCall(data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let h = FNV_OFFSET;
  let pos = 0;
  let fileCount = 0n;
  let totalPoints = 0n;

  while (pos < data.length) {
    if (data.length - pos < 4) return REJECTED;
    const fileLen = dv.getUint32(pos, false); // u32_be
    pos += 4;
    if (fileLen === 0 || fileLen > data.length - pos) return REJECTED;
    const f = data.subarray(pos, pos + fileLen);
    const fdv = new DataView(f.buffer, f.byteOffset, f.byteLength);
    pos += fileLen;

    if (f.length < 227) return REJECTED;
    if (f[0] !== 0x4c || f[1] !== 0x41 || f[2] !== 0x53 || f[3] !== 0x46) return REJECTED;

    const fileSourceId = fdv.getUint16(4, true);
    const vMajor = f[24];
    const vMinor = f[25];
    const headerSize = fdv.getUint16(94, true);
    const offsetToPoints = fdv.getUint32(96, true);
    const numVlrs = fdv.getUint32(100, true);
    const fmt = f[104];
    const recLen = fdv.getUint16(105, true);
    const legacyPts = fdv.getUint32(107, true);
    const sx = fdv.getFloat64(131, true);
    const sy = fdv.getFloat64(139, true);
    const sz = fdv.getFloat64(147, true);
    const ox = fdv.getFloat64(155, true);
    const oy = fdv.getFloat64(163, true);
    const oz = fdv.getFloat64(171, true);

    let numPts = BigInt(legacyPts);
    let startEvlr = 0;
    let numEvlrs = 0;
    if (vMinor === 4) {
      startEvlr = Number(fdv.getBigUint64(235, true));
      numEvlrs = fdv.getUint32(243, true);
      if (legacyPts === 0) {
        numPts = fdv.getBigUint64(247, true);
      }
    }

    h = mix(h, BigInt(fileLen));
    h = mix(h, BigInt(vMajor));
    h = mix(h, BigInt(vMinor));
    h = mix(h, BigInt(fileSourceId));
    h = mix(h, BigInt(fmt));
    h = mix(h, numPts);

    // VLRs
    let vpos = headerSize;
    for (let i = 0; i < numVlrs; i++) {
      const uid = trimNulSlice(f.subarray(vpos + 2, vpos + 18));
      const rid = fdv.getUint16(vpos + 18, true);
      const rlen = fdv.getUint16(vpos + 20, true);
      const vdata = f.subarray(vpos + 54, vpos + 54 + rlen);
      h = mix(h, BigInt(rid));
      h = foldSlice(h, uid);
      h = foldSlice(h, vdata);
      vpos += 54 + rlen;
    }
    h = mix(h, BigInt(numVlrs));

    // EVLRs
    let evCount = 0n;
    if (vMinor === 4 && startEvlr > 0 && numEvlrs > 0) {
      let epos = startEvlr;
      for (let i = 0; i < numEvlrs; i++) {
        const uid = trimNulSlice(f.subarray(epos + 2, epos + 18));
        const rid = fdv.getUint16(epos + 18, true);
        const rlen = Number(fdv.getBigUint64(epos + 20, true));
        const edata = f.subarray(epos + 60, epos + 60 + rlen);
        h = mix(h, BigInt(rid));
        h = foldSlice(h, uid);
        h = foldSlice(h, edata);
        epos += 60 + rlen;
        evCount += 1n;
      }
    }
    h = mix(h, evCount);

    // Points
    const isExt = fmt >= 6;
    const hasGps = fmt !== 0 && fmt !== 2;
    const hasColor = fmt === 2 || fmt === 3 || fmt === 5 || fmt === 7 || fmt === 8 || fmt === 10;
    const hasNir = fmt === 8 || fmt === 10;
    let ppos = offsetToPoints;
    const nPtsNum = Number(numPts);

    for (let i = 0; i < nPtsNum; i++) {
      const rx = fdv.getInt32(ppos, true);
      const ry = fdv.getInt32(ppos + 4, true);
      const rz = fdv.getInt32(ppos + 8, true);
      const x = sx * rx + ox;
      const y = sy * ry + oy;
      const z = sz * rz + oz;
      const intensity = fdv.getUint16(ppos + 12, true);

      let retNum, numRet, cls, flagsBits, userData, psId;
      let gps = null;
      let color = null;
      let nir = null;

      if (!isExt) {
        const f0 = f[ppos + 14];
        const f1 = f[ppos + 15];
        retNum = f0 & 7;
        numRet = (f0 >> 3) & 7;
        const scanDir = (f0 >> 6) & 1;
        const edge = (f0 >> 7) & 1;
        cls = f1 & 31;
        const syn = (f1 >> 5) & 1;
        const kp = (f1 >> 6) & 1;
        const wh = (f1 >> 7) & 1;
        const ov = cls === 12 ? 1 : 0;
        flagsBits = syn | (kp << 1) | (wh << 2) | (ov << 3) | (scanDir << 6) | (edge << 7);
        userData = f[ppos + 17];
        psId = fdv.getUint16(ppos + 18, true);
        if (hasGps) gps = fdv.getFloat64(ppos + 20, true);
        if (hasColor) {
          const coff = fmt === 2 ? ppos + 20 : ppos + 28;
          color = [
            fdv.getUint16(coff, true),
            fdv.getUint16(coff + 2, true),
            fdv.getUint16(coff + 4, true),
          ];
        }
      } else {
        const f0 = f[ppos + 14];
        const f1 = f[ppos + 15];
        retNum = f0 & 15;
        numRet = (f0 >> 4) & 15;
        flagsBits = f1; // exact same bit layout: syn|kp|wh|ov|(ch<<4)|(dir<<6)|(edge<<7)
        cls = f[ppos + 16];
        userData = f[ppos + 17];
        psId = fdv.getUint16(ppos + 20, true);
        gps = fdv.getFloat64(ppos + 22, true);
        if (hasColor) {
          color = [
            fdv.getUint16(ppos + 30, true),
            fdv.getUint16(ppos + 32, true),
            fdv.getUint16(ppos + 34, true),
          ];
        }
        if (hasNir) {
          nir = fdv.getUint16(ppos + 36, true);
        }
      }

      h = mix(h, f64ToBits(x));
      h = mix(h, f64ToBits(y));
      h = mix(h, f64ToBits(z));
      h = mix(h, BigInt(intensity));
      h = mix(h, BigInt(retNum));
      h = mix(h, BigInt(numRet));
      h = mix(h, BigInt(cls));
      h = mix(h, BigInt(flagsBits));
      h = mix(h, BigInt(userData));
      h = mix(h, BigInt(psId));

      if (gps !== null) {
        h = mix(h, 1n);
        h = mix(h, f64ToBits(gps));
      } else {
        h = mix(h, 0n);
      }
      if (color !== null) {
        h = mix(h, 1n);
        h = mix(h, BigInt(color[0]));
        h = mix(h, BigInt(color[1]));
        h = mix(h, BigInt(color[2]));
      } else {
        h = mix(h, 0n);
      }
      if (nir !== null) {
        h = mix(h, 1n);
        h = mix(h, BigInt(nir));
      } else {
        h = mix(h, 0n);
      }

      ppos += recLen;
    }

    h = mix(h, numPts);
    totalPoints += numPts;
    fileCount += 1n;
  }

  if (fileCount === 0n) return REJECTED;
  h = mix(h, totalPoints);
  h = mix(h, fileCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

// ---------------------------------------------------------------------------
// Generate the 3 canonical LAS files & write `fixture.bin`
// ---------------------------------------------------------------------------
const wktUtm10 = enc.encode(
  'PROJCS["WGS 84 / UTM zone 10N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],UNIT["metre",1],AUTHORITY["EPSG","32610"]]\0',
);
const wktUtm32 = enc.encode(
  'PROJCS["ETRS89 / UTM zone 32N",GEOGCS["ETRS89",DATUM["European_Terrestrial_Reference_System_1989",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],UNIT["metre",1],AUTHORITY["EPSG","25832"]]\0',
);

const file1 = buildLasFile({
  versionMinor: 2,
  fileSourceId: 101,
  globalEncoding: 1, // Adjusted Standard GPS Time
  pointFormat: 3,
  pointCount: 2500,
  scale: 0.0078125, // 1/128 (exact binary power of 2)
  offsetX: 512.0,
  offsetY: 1024.0,
  offsetZ: 64.0,
  gpsBase: 1048576.0, // 2^20
  gpsStep: 0.0625,    // 1/16
  vlrs: [
    {
      userId: "LASF_Projection",
      recordId: 34735,
      description: "GeoTIFF GeoKeyDirectoryTag",
      data: makeGeoTiffDirPayload(),
    },
    {
      userId: "LASF_Spec",
      recordId: 1,
      description: "Classification Lookup",
      data: makeDeterministicPayload(32, 0x11),
    },
  ],
  evlrs: [],
});

const file2 = buildLasFile({
  versionMinor: 4,
  fileSourceId: 202,
  globalEncoding: 1 | 16, // Adjusted Standard GPS Time + WKT CRS
  pointFormat: 6,
  pointCount: 2500,
  scale: 0.0078125, // 1/128
  offsetX: 512.0,
  offsetY: 2048.0,
  offsetZ: 128.0,
  gpsBase: 2097152.0, // 2^21
  gpsStep: 0.03125,   // 1/32
  vlrs: [
    {
      userId: "LASF_Projection",
      recordId: 2112,
      description: "OGC Coordinate System WKT",
      data: wktUtm10,
    },
  ],
  evlrs: [
    {
      userId: "BloodLiDAR",
      recordId: 4001,
      description: "Swath Calibration Telemetry",
      data: makeDeterministicPayload(128, 0x42),
    },
  ],
});

const file3 = buildLasFile({
  versionMinor: 4,
  fileSourceId: 303,
  globalEncoding: 1 | 8 | 16, // Adjusted Standard + Synthetic Return + WKT CRS
  pointFormat: 8,
  pointCount: 2000,
  scale: 0.0078125, // 1/128
  offsetX: 512.0,
  offsetY: 4096.0,
  offsetZ: 256.0,
  gpsBase: 4194304.0, // 2^22
  gpsStep: 0.0625,    // 1/16
  vlrs: [
    {
      userId: "LASF_Projection",
      recordId: 2112,
      description: "OGC Coordinate System WKT",
      data: wktUtm32,
    },
    {
      userId: "BloodLiDAR",
      recordId: 7001,
      description: "NIR Radiometric Calibration",
      data: makeDeterministicPayload(64, 0x77),
    },
  ],
  evlrs: [],
});

const files = [file1, file2, file3];
const totalBytes = files.reduce((acc, f) => acc + 4 + f.length, 0);
const fixture = new Uint8Array(totalBytes);
const outDv = new DataView(fixture.buffer);
let off = 0;
for (const f of files) {
  outDv.setUint32(off, f.length, false); // u32_be length prefix
  off += 4;
  fixture.set(f, off);
  off += f.length;
}

fs.writeFileSync(OUT_PATH, fixture);
const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const checksum = oracleOneCall(fixture);
if (checksum === REJECTED) {
  throw new Error("Oracle returned REJECTED!");
}

console.log(`fixture.bin written: ${OUT_PATH}`);
console.log(`  file1 (LAS 1.2 fmt 3, 2500 pts, 2 VLRs):           ${file1.length} bytes`);
console.log(`  file2 (LAS 1.4 fmt 6, 2500 pts, 1 VLR, 1 EVLR):    ${file2.length} bytes`);
console.log(`  file3 (LAS 1.4 fmt 8, 2000 pts, 2 VLRs):           ${file3.length} bytes`);
console.log(`  total size:  ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  sha256:      ${sha256}`);
console.log(`  oracle_hex:  0x${checksum.toString(16).padStart(16, "0")}`);
console.log(`  oracle_dec:  ${checksum.toString(10)}`);
