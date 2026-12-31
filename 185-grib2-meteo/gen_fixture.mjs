#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 185-grib2-meteo.
// Produces _bench/185-grib2-meteo/fixture.bin (~225 KiB) containing a realistic
// NOAA GFS / regional meteorological multi-message, multi-submessage WMO GRIB2 stream:
//
//   12 GRIB2 messages / 24 submessages = 140,544 total grid points:
//     - 4 messages (8 submessages) on 64x48  (3,072 pts) grids
//     - 2 messages (4 submessages) on 80x60  (4,800 pts) grids
//     - 6 messages (12 submessages) on 112x72 (8,064 pts) grids
//   Fields: Temperature 2m (TMP), Pressure MSL (PRMSL), Wind U/V 10m (UGRD/VGRD),
//           Relative Humidity 2m (RH), Total Precipitation (APCP, Template 4.8),
//           Geopotential Height 500 hPa (HGT), Dew Point 2m (DPT), Cloud Cover (TCDC),
//           Surface Pressure (PRES), Vertical Velocity (VVEL), Snow/Land constant fields.
//   Packing: Template 5.0 Simple Packing with D=0 and exact integer power-of-2 E in [-4..2],
//            covering 8, 10, 12, 16 bits/value AND 0-bit constant fields, with and without
//            Section 6 bitmaps (indicator 0 and 255) plus Section 2 Local Use on 3 messages.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG (no Math.random, no Date.now).
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function encodeGribI8(v) {
  if (v < 0) return (0x80 | ((-v) & 0x7f)) & 0xff;
  return v & 0x7f;
}

function encodeGribI16(v) {
  if (v < 0) return (0x8000 | ((-v) & 0x7fff)) & 0xffff;
  return v & 0x7fff;
}

function encodeGribI32(v) {
  if (v < 0) return (0x80000000 | ((-v) & 0x7fffffff)) >>> 0;
  return v >>> 0;
}

function decodeGribI16(raw) {
  const mag = raw & 0x7fff;
  return (raw & 0x8000) !== 0 ? -mag : mag;
}

function f32ToBits(v) {
  const ab = new ArrayBuffer(4);
  new DataView(ab).setFloat32(0, v, false);
  return new DataView(ab).getUint32(0, false);
}

function bitsToF32(bits) {
  const ab = new ArrayBuffer(4);
  new DataView(ab).setUint32(0, bits >>> 0, false);
  return new DataView(ab).getFloat32(0, false);
}

function packBitsBE(codes, bpv) {
  if (bpv === 0 || codes.length === 0) return Buffer.alloc(0);
  const outBytes = Math.ceil((codes.length * bpv) / 8);
  const out = Buffer.alloc(outBytes);
  let bitPos = 0;
  for (let i = 0; i < codes.length; i++) {
    const val = codes[i] >>> 0;
    for (let b = bpv - 1; b >= 0; b--) {
      const bit = (val >>> b) & 1;
      if (bit) {
        out[bitPos >>> 3] |= (0x80 >>> (bitPos & 7));
      }
      bitPos++;
    }
  }
  return out;
}

function buildSection1(s1) {
  const buf = Buffer.alloc(21);
  buf.writeUInt32BE(21, 0);
  buf[4] = 1;
  buf.writeUInt16BE(s1.center, 5);
  buf.writeUInt16BE(s1.subcenter, 7);
  buf[9] = s1.masterVer;
  buf[10] = s1.localVer;
  buf[11] = s1.refSig;
  buf.writeUInt16BE(s1.year, 12);
  buf[14] = s1.month;
  buf[15] = s1.day;
  buf[16] = s1.hour;
  buf[17] = s1.minute;
  buf[18] = s1.second;
  buf[19] = s1.prodStatus;
  buf[20] = s1.dataType;
  return buf;
}

function buildSection2(payload) {
  const buf = Buffer.alloc(5 + payload.length);
  buf.writeUInt32BE(buf.length, 0);
  buf[4] = 2;
  payload.copy(buf, 5);
  return buf;
}

function buildSection3LatLon(g) {
  const buf = Buffer.alloc(72);
  const npts = g.ni * g.nj;
  buf.writeUInt32BE(72, 0);
  buf[4] = 3;
  buf[5] = 0; // source
  buf.writeUInt32BE(npts, 6);
  buf[10] = 0;
  buf[11] = 0;
  buf.writeUInt16BE(0, 12); // Template 3.0 Lat/Lon
  // Earth shape: code 6 (sphere R = 6,371,229 m)
  buf[14] = 6;
  // offsets 15..29 remain 0
  buf.writeUInt32BE(g.ni, 30);
  buf.writeUInt32BE(g.nj, 34);
  buf.writeUInt32BE(0, 38); // basic angle
  buf.writeUInt32BE(0xffffffff, 42); // subdivisions
  buf.writeUInt32BE(encodeGribI32(g.la1), 46);
  buf.writeUInt32BE(encodeGribI32(g.lo1), 50);
  buf[54] = 0x30; // resolution & component flags
  buf.writeUInt32BE(encodeGribI32(g.la2), 55);
  buf.writeUInt32BE(encodeGribI32(g.lo2), 59);
  buf.writeUInt32BE(g.di, 63);
  buf.writeUInt32BE(g.dj, 67);
  buf[71] = g.scanMode;
  return buf;
}

function buildSection4(p) {
  if (p.template === 8) {
    // Template 4.8 (Statistical accumulation, 1 time range = 58 bytes)
    const buf = Buffer.alloc(58);
    buf.writeUInt32BE(58, 0);
    buf[4] = 4;
    buf.writeUInt16BE(0, 5);
    buf.writeUInt16BE(8, 7);
    buf[9] = p.cat;
    buf[10] = p.num;
    buf[11] = 2; // forecast
    buf[12] = 0;
    buf[13] = 96; // GFS process id
    buf.writeUInt16BE(0, 14);
    buf[16] = 0;
    buf[17] = 1; // Hour
    buf.writeUInt32BE(p.ftime >>> 0, 18);
    // First fixed surface
    buf[22] = p.surfType;
    buf[23] = encodeGribI8(p.surfScale);
    buf.writeUInt32BE(encodeGribI32(p.surfVal), 24);
    // Second fixed surface (missing)
    buf[28] = 255;
    buf[29] = 0xff;
    buf.writeUInt32BE(0xffffffff, 30);
    // End of overall time interval
    buf.writeUInt16BE(2026, 34);
    buf[36] = 12;
    buf[37] = 31;
    buf[38] = (p.ftime + 6) % 24;
    buf[39] = 0;
    buf[40] = 0;
    buf[41] = 1; // 1 time range
    buf.writeUInt32BE(0, 42); // num missing
    // StatisticalProcess (12B)
    buf[46] = 1; // Accumulation
    buf[47] = 2; // Successive times processed have same start time of forecast
    buf[48] = 1; // Hour
    buf.writeUInt32BE(6, 49); // 6h accumulation
    buf[53] = 255; // Missing increment unit
    buf.writeUInt32BE(0, 54);
    return buf;
  }

  // Template 4.0 (34 bytes)
  const buf = Buffer.alloc(34);
  buf.writeUInt32BE(34, 0);
  buf[4] = 4;
  buf.writeUInt16BE(0, 5);
  buf.writeUInt16BE(0, 7);
  buf[9] = p.cat;
  buf[10] = p.num;
  buf[11] = 2;
  buf[12] = 0;
  buf[13] = 96;
  buf.writeUInt16BE(0, 14);
  buf[16] = 0;
  buf[17] = 1; // Hour
  buf.writeUInt32BE(p.ftime >>> 0, 18);
  buf[22] = p.surfType;
  buf[23] = encodeGribI8(p.surfScale);
  buf.writeUInt32BE(encodeGribI32(p.surfVal), 24);
  buf[28] = 255;
  buf[29] = 0xff;
  buf.writeUInt32BE(0xffffffff, 30);
  return buf;
}

function buildSection5Simple(numEncoded, refVal, expE, decD, bpv) {
  const buf = Buffer.alloc(21);
  buf.writeUInt32BE(21, 0);
  buf[4] = 5;
  buf.writeUInt32BE(numEncoded >>> 0, 5);
  buf.writeUInt16BE(0, 9); // Template 5.0 Simple Packing
  buf.writeUInt32BE(f32ToBits(refVal), 11);
  buf.writeUInt16BE(encodeGribI16(expE), 15);
  buf.writeUInt16BE(encodeGribI16(decD), 17);
  buf[19] = bpv & 0xff;
  buf[20] = 0; // original field type = floating point
  return buf;
}

function buildSection6(bitmapBuf) {
  if (!bitmapBuf) {
    const buf = Buffer.alloc(6);
    buf.writeUInt32BE(6, 0);
    buf[4] = 6;
    buf[5] = 255;
    return buf;
  }
  const buf = Buffer.alloc(6 + bitmapBuf.length);
  buf.writeUInt32BE(buf.length, 0);
  buf[4] = 6;
  buf[5] = 0;
  bitmapBuf.copy(buf, 6);
  return buf;
}

function buildSection7(payload) {
  const buf = Buffer.alloc(5 + payload.length);
  buf.writeUInt32BE(buf.length, 0);
  buf[4] = 7;
  payload.copy(buf, 5);
  return buf;
}

function buildGrib2Message(discipline, s1, localUse, grid, subSpecs, rng) {
  const parts = [];
  // Section 0 placeholder (16B)
  const s0 = Buffer.alloc(16);
  s0.write('GRIB', 0, 'ascii');
  s0[6] = discipline & 0xff;
  s0[7] = 2;
  parts.push(s0);

  parts.push(buildSection1(s1));
  if (localUse) {
    parts.push(buildSection2(localUse));
  }
  parts.push(buildSection3LatLon(grid));

  const npts = grid.ni * grid.nj;
  for (const sub of subSpecs) {
    parts.push(buildSection4(sub.prod));

    let bitmapBuf = null;
    let numEncoded = npts;
    if (sub.maskModulo > 0) {
      const bmBytes = Math.ceil(npts / 8);
      bitmapBuf = Buffer.alloc(bmBytes);
      numEncoded = 0;
      for (let i = 0; i < npts; i++) {
        // Realistic spatial mask pattern (land/sea + coastal bands)
        const x = i % grid.ni;
        const y = Math.floor(i / grid.ni);
        const masked = ((x * 7 + y * 13 + sub.maskPhase) % sub.maskModulo) === 0;
        if (!masked) {
          bitmapBuf[i >>> 3] |= (0x80 >>> (i & 7));
          numEncoded++;
        }
      }
    }

    const codes = new Uint32Array(numEncoded);
    if (sub.bpv > 0) {
      const maxCode = sub.maxCode;
      for (let k = 0; k < numEncoded; k++) {
        const wave = Math.floor((Math.sin(k * 0.037 + sub.phase) + 1) * 0.5 * (maxCode * 0.6));
        const noise = rng() % Math.max(1, Math.floor(maxCode * 0.4));
        codes[k] = (wave + noise) % (maxCode + 1);
      }
    }

    parts.push(buildSection5Simple(numEncoded, sub.refVal, sub.expE, 0, sub.bpv));
    parts.push(buildSection6(bitmapBuf));
    parts.push(buildSection7(sub.bpv === 0 ? Buffer.alloc(0) : packBitsBE(codes, sub.bpv)));
  }

  parts.push(Buffer.from('7777', 'ascii'));
  const msg = Buffer.concat(parts);
  msg.writeBigUInt64BE(BigInt(msg.length), 8);
  return msg;
}

// ---------------------------------------------------------------------------
// 12 Messages / 24 Submessages Specification (122,880 grid points, ~221 KiB)
// ---------------------------------------------------------------------------

const rng = makeRng(0x185_9202);

const GRIDS = {
  small:  { ni: 64,  nj: 48, la1: 60000000, lo1: 0,         la2: 36500000, lo2: 31500000,  di: 500000, dj: 500000, scanMode: 0x00 }, // 3,072 pts
  medium: { ni: 80,  nj: 60, la1: 50000000, lo1: 230000000, la2: 20500000, lo2: 269500000, di: 500000, dj: 500000, scanMode: 0x00 }, // 4,800 pts
  large:  { ni: 112, nj: 72, la1: 72000000, lo1: 0,         la2: 36500000, lo2: 55500000,  di: 500000, dj: 500000, scanMode: 0x00 }, // 8,064 pts
};

const MESSAGES = [
  // Msg 0 (large 104x72): Temp 2m (16b) + Dew Point 2m (16b) — NOAA GFS f000
  {
    discipline: 0,
    s1: { center: 7, subcenter: 0, masterVer: 2, localVer: 1, refSig: 1, year: 2026, month: 12, day: 31, hour: 0, minute: 0, second: 0, prodStatus: 0, dataType: 1 },
    localUse: Buffer.from('GFS-0P50-T00Z', 'ascii'),
    grid: GRIDS.large,
    subs: [
      { prod: { template: 0, cat: 0, num: 0, ftime: 0, surfType: 103, surfScale: 0, surfVal: 2 },  refVal: 220.0, expE: -4, bpv: 16, maxCode: 1800, maskModulo: 0, maskPhase: 0, phase: 0.1 },
      { prod: { template: 0, cat: 0, num: 6, ftime: 0, surfType: 103, surfScale: 0, surfVal: 2 },  refVal: 210.0, expE: -4, bpv: 16, maxCode: 1600, maskModulo: 0, maskPhase: 0, phase: 0.7 },
    ],
  },
  // Msg 1 (large 104x72): Pressure MSL (16b) + Geopotential Height 500 hPa (16b) — f006
  {
    discipline: 0,
    s1: { center: 7, subcenter: 0, masterVer: 2, localVer: 1, refSig: 1, year: 2026, month: 12, day: 31, hour: 0, minute: 0, second: 0, prodStatus: 0, dataType: 1 },
    localUse: null,
    grid: GRIDS.large,
    subs: [
      { prod: { template: 0, cat: 3, num: 1, ftime: 6, surfType: 101, surfScale: 0, surfVal: 0 },     refVal: 96000.0, expE: 0, bpv: 16, maxCode: 8500, maskModulo: 0, maskPhase: 0, phase: 1.2 },
      { prod: { template: 0, cat: 3, num: 5, ftime: 6, surfType: 100, surfScale: 0, surfVal: 50000 }, refVal: 4800.0,  expE: -2, bpv: 16, maxCode: 5200, maskModulo: 0, maskPhase: 0, phase: 1.9 },
    ],
  },
  // Msg 2 (large 104x72): Wind U 10m (16b) + Wind V 10m (16b) — f012
  {
    discipline: 0,
    s1: { center: 7, subcenter: 0, masterVer: 2, localVer: 1, refSig: 1, year: 2026, month: 12, day: 31, hour: 0, minute: 0, second: 0, prodStatus: 0, dataType: 1 },
    localUse: null,
    grid: GRIDS.large,
    subs: [
      { prod: { template: 0, cat: 2, num: 2, ftime: 12, surfType: 103, surfScale: 0, surfVal: 10 }, refVal: -48.0, expE: -3, bpv: 16, maxCode: 768, maskModulo: 0, maskPhase: 0, phase: 2.3 },
      { prod: { template: 0, cat: 2, num: 3, ftime: 12, surfType: 103, surfScale: 0, surfVal: 10 }, refVal: -48.0, expE: -3, bpv: 16, maxCode: 768, maskModulo: 0, maskPhase: 0, phase: 2.8 },
    ],
  },
  // Msg 3 (large 104x72): Precipitation 6h Accum Template 4.8 (16b + bitmap) + Temp 850 hPa (12b) — f018
  {
    discipline: 0,
    s1: { center: 7, subcenter: 0, masterVer: 2, localVer: 1, refSig: 1, year: 2026, month: 12, day: 31, hour: 0, minute: 0, second: 0, prodStatus: 0, dataType: 1 },
    localUse: null,
    grid: GRIDS.large,
    subs: [
      { prod: { template: 8, cat: 1, num: 8, ftime: 12, surfType: 1, surfScale: 0, surfVal: 0 },      refVal: 0.0,   expE: -4, bpv: 16, maxCode: 2400, maskModulo: 5, maskPhase: 1, phase: 3.1 },
      { prod: { template: 0, cat: 0, num: 0, ftime: 18, surfType: 100, surfScale: 0, surfVal: 85000 }, refVal: 230.0, expE: -3, bpv: 12, maxCode: 640,  maskModulo: 0, maskPhase: 0, phase: 3.6 },
    ],
  },
  // Msg 4 (large 112x72): Relative Humidity 2m (16b) + Cloud Cover (12b) — f024
  {
    discipline: 0,
    s1: { center: 98, subcenter: 0, masterVer: 4, localVer: 1, refSig: 1, year: 2026, month: 12, day: 31, hour: 6, minute: 0, second: 0, prodStatus: 0, dataType: 1 },
    localUse: Buffer.from('ECMWF-IFS-REG', 'ascii'),
    grid: GRIDS.large,
    subs: [
      { prod: { template: 0, cat: 1, num: 1, ftime: 24, surfType: 103, surfScale: 0, surfVal: 2 },  refVal: 0.0, expE: -2, bpv: 16, maxCode: 400, maskModulo: 0, maskPhase: 0, phase: 4.0 },
      { prod: { template: 0, cat: 6, num: 1, ftime: 24, surfType: 10, surfScale: 0, surfVal: 0 },   refVal: 0.0, expE: -2, bpv: 12, maxCode: 400, maskModulo: 0, maskPhase: 0, phase: 4.4 },
    ],
  },
  // Msg 5 (large 112x72): Surface Pressure (16b) + Vertical Velocity 500 hPa (12b) — f030
  {
    discipline: 0,
    s1: { center: 98, subcenter: 0, masterVer: 4, localVer: 1, refSig: 1, year: 2026, month: 12, day: 31, hour: 6, minute: 0, second: 0, prodStatus: 0, dataType: 1 },
    localUse: null,
    grid: GRIDS.large,
    subs: [
      { prod: { template: 0, cat: 3, num: 0, ftime: 30, surfType: 1, surfScale: 0, surfVal: 0 },     refVal: 60000.0, expE: 1,  bpv: 16, maxCode: 22000, maskModulo: 0, maskPhase: 0, phase: 4.9 },
      { prod: { template: 0, cat: 2, num: 8, ftime: 30, surfType: 100, surfScale: 0, surfVal: 50000 }, refVal: -16.0, expE: -4, bpv: 12, maxCode: 512,   maskModulo: 0, maskPhase: 0, phase: 5.3 },
    ],
  },
  // Msg 6 (medium 80x60): Wind U 250 hPa (12b + bitmap) + Wind V 250 hPa (12b + bitmap) — f036
  {
    discipline: 0,
    s1: { center: 7, subcenter: 0, masterVer: 2, localVer: 1, refSig: 1, year: 2026, month: 12, day: 31, hour: 12, minute: 0, second: 0, prodStatus: 0, dataType: 1 },
    localUse: null,
    grid: GRIDS.medium,
    subs: [
      { prod: { template: 0, cat: 2, num: 2, ftime: 36, surfType: 100, surfScale: 0, surfVal: 25000 }, refVal: -64.0, expE: -2, bpv: 12, maxCode: 640, maskModulo: 7, maskPhase: 2, phase: 5.7 },
      { prod: { template: 0, cat: 2, num: 3, ftime: 36, surfType: 100, surfScale: 0, surfVal: 25000 }, refVal: -64.0, expE: -2, bpv: 12, maxCode: 640, maskModulo: 7, maskPhase: 3, phase: 6.1 },
    ],
  },
  // Msg 7 (medium 80x60): Temp 2m (10b) + Humidity 850 hPa (10b) — f042
  {
    discipline: 0,
    s1: { center: 7, subcenter: 0, masterVer: 2, localVer: 1, refSig: 1, year: 2026, month: 12, day: 31, hour: 12, minute: 0, second: 0, prodStatus: 0, dataType: 1 },
    localUse: null,
    grid: GRIDS.medium,
    subs: [
      { prod: { template: 0, cat: 0, num: 0, ftime: 42, surfType: 103, surfScale: 0, surfVal: 2 },     refVal: 230.0, expE: -3, bpv: 10, maxCode: 800, maskModulo: 0, maskPhase: 0, phase: 6.5 },
      { prod: { template: 0, cat: 1, num: 1, ftime: 42, surfType: 100, surfScale: 0, surfVal: 85000 }, refVal: 0.0,   expE: -2, bpv: 10, maxCode: 400, maskModulo: 0, maskPhase: 0, phase: 6.9 },
    ],
  },
  // Msg 8 (small 64x48): Sea Surface Temp Oceanographic (16b + land bitmap) + Salinity/Wave (12b + bitmap) — f048
  {
    discipline: 10,
    s1: { center: 34, subcenter: 0, masterVer: 5, localVer: 1, refSig: 0, year: 2026, month: 12, day: 31, hour: 18, minute: 0, second: 0, prodStatus: 0, dataType: 2 },
    localUse: Buffer.from('JMA-OCEAN', 'ascii'),
    grid: GRIDS.small,
    subs: [
      { prod: { template: 0, cat: 3, num: 0, ftime: 48, surfType: 1, surfScale: 0, surfVal: 0 }, refVal: 270.0, expE: -4, bpv: 16, maxCode: 640, maskModulo: 4, maskPhase: 0, phase: 7.3 },
      { prod: { template: 0, cat: 0, num: 3, ftime: 48, surfType: 1, surfScale: 0, surfVal: 0 }, refVal: 0.0,   expE: -3, bpv: 12, maxCode: 160, maskModulo: 4, maskPhase: 0, phase: 7.8 },
    ],
  },
  // Msg 9 (small 64x48): Wind Speed 10m (10b + bitmap) + Gust 10m (10b) — f054
  {
    discipline: 0,
    s1: { center: 7, subcenter: 0, masterVer: 2, localVer: 1, refSig: 1, year: 2026, month: 12, day: 31, hour: 18, minute: 0, second: 0, prodStatus: 0, dataType: 1 },
    localUse: null,
    grid: GRIDS.small,
    subs: [
      { prod: { template: 0, cat: 2, num: 1, ftime: 54, surfType: 103, surfScale: 0, surfVal: 10 }, refVal: 0.0, expE: -3, bpv: 10, maxCode: 400, maskModulo: 6, maskPhase: 2, phase: 8.2 },
      { prod: { template: 0, cat: 2, num: 22, ftime: 54, surfType: 1,  surfScale: 0, surfVal: 0 },  refVal: 0.0, expE: -2, bpv: 10, maxCode: 320, maskModulo: 0, maskPhase: 0, phase: 8.6 },
    ],
  },
  // Msg 10 (small 64x48): Low Cloud Cover (8b) + Mid Cloud Cover (8b + bitmap) — f060
  {
    discipline: 0,
    s1: { center: 7, subcenter: 0, masterVer: 2, localVer: 1, refSig: 1, year: 2026, month: 12, day: 31, hour: 18, minute: 0, second: 0, prodStatus: 0, dataType: 1 },
    localUse: null,
    grid: GRIDS.small,
    subs: [
      { prod: { template: 0, cat: 6, num: 3, ftime: 60, surfType: 214, surfScale: 0, surfVal: 0 }, refVal: 0.0, expE: -1, bpv: 8, maxCode: 200, maskModulo: 0, maskPhase: 0, phase: 9.0 },
      { prod: { template: 0, cat: 6, num: 4, ftime: 60, surfType: 224, surfScale: 0, surfVal: 0 }, refVal: 0.0, expE: -1, bpv: 8, maxCode: 200, maskModulo: 9, maskPhase: 4, phase: 9.4 },
    ],
  },
  // Msg 11 (small 64x48): Constant Snow Depth (bpv=0, no bitmap) + Masked Constant Ice Cover (bpv=0, with bitmap) — f066
  {
    discipline: 2,
    s1: { center: 7, subcenter: 0, masterVer: 2, localVer: 1, refSig: 1, year: 2026, month: 12, day: 31, hour: 18, minute: 0, second: 0, prodStatus: 0, dataType: 1 },
    localUse: null,
    grid: GRIDS.small,
    subs: [
      { prod: { template: 0, cat: 1, num: 11, ftime: 66, surfType: 1, surfScale: 0, surfVal: 0 }, refVal: 0.0,    expE: 0, bpv: 0, maxCode: 0, maskModulo: 0, maskPhase: 0, phase: 0.0 },
      { prod: { template: 0, cat: 0, num: 0,  ftime: 66, surfType: 1, surfScale: 0, surfVal: 0 }, refVal: 271.25, expE: 0, bpv: 0, maxCode: 0, maskModulo: 5, maskPhase: 3, phase: 0.0 },
    ],
  },
];

const msgBuffers = MESSAGES.map((m) =>
  buildGrib2Message(m.discipline, m.s1, m.localUse, m.grid, m.subs, rng)
);
const fixture = Buffer.concat(msgBuffers);
writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// Independent Pure-JS Wire Oracle (FNV-1a 64-bit, exact parity with Blood & Rust)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;
const CANONICAL_NAN = 0x7fc00000;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function oracleOneCall(buf) {
  let pos = 0;
  let h = FNV_OFFSET;
  let msgIdx = 0;
  let subCount = 0;
  let totalPoints = 0;

  while (pos < buf.length) {
    if (buf.length - pos < 20) throw new Error('truncated msg');
    if (buf.toString('ascii', pos, pos + 4) !== 'GRIB') throw new Error('bad magic');
    const discipline = buf[pos + 6];
    const edition = buf[pos + 7];
    if (edition !== 2) throw new Error('bad edition');
    const totalLen = Number(buf.readBigUInt64BE(pos + 8));
    if (totalLen < 20 || pos + totalLen > buf.length) throw new Error('bad total_length');
    const msgEnd = pos + totalLen;
    if (buf.toString('ascii', msgEnd - 4, msgEnd) !== '7777') throw new Error('missing 7777');

    // Section 1
    let sp = pos + 16;
    const s1Len = buf.readUInt32BE(sp);
    if (buf[sp + 4] !== 1) throw new Error('expected sec1');
    const center = buf.readUInt16BE(sp + 5);
    const subcenter = buf.readUInt16BE(sp + 7);
    const masterVer = buf[sp + 9];
    const localVer = buf[sp + 10];
    const year = buf.readUInt16BE(sp + 12);
    const month = buf[sp + 14];
    const day = buf[sp + 15];
    const hour = buf[sp + 16];
    sp += s1Len;

    let subIdx = 0;
    let s3NumPts = 0;
    let s3Tmpl = 0;
    const bodyEnd = msgEnd - 4;

    while (sp < bodyEnd) {
      let sLen = buf.readUInt32BE(sp);
      let sNum = buf[sp + 4];
      if (sNum === 2) {
        sp += sLen;
        sLen = buf.readUInt32BE(sp);
        sNum = buf[sp + 4];
      }
      if (sNum === 3) {
        s3NumPts = buf.readUInt32BE(sp + 6);
        s3Tmpl = buf.readUInt16BE(sp + 12);
        sp += sLen;
        sLen = buf.readUInt32BE(sp);
        sNum = buf[sp + 4];
      }
      if (sNum !== 4) throw new Error(`expected sec4, got ${sNum}`);
      const s4Tmpl = buf.readUInt16BE(sp + 7);
      const cat = buf[sp + 9];
      const pnum = buf[sp + 10];
      const ftime = buf.readUInt32BE(sp + 18);
      const surf1Type = buf[sp + 22];
      sp += sLen;

      // Section 5
      sLen = buf.readUInt32BE(sp);
      sNum = buf[sp + 4];
      if (sNum !== 5) throw new Error('expected sec5');
      const s5NumVals = buf.readUInt32BE(sp + 5);
      const s5Tmpl = buf.readUInt16BE(sp + 9);
      const refVal = bitsToF32(buf.readUInt32BE(sp + 11));
      const expE = decodeGribI16(buf.readUInt16BE(sp + 15));
      const decD = decodeGribI16(buf.readUInt16BE(sp + 17));
      const bpv = buf[sp + 19];
      if (s5Tmpl !== 0 || decD !== 0) throw new Error('unexpected s5 template/D');
      sp += sLen;

      // Section 6
      sLen = buf.readUInt32BE(sp);
      sNum = buf[sp + 4];
      if (sNum !== 6) throw new Error('expected sec6');
      const bmInd = buf[sp + 5];
      const bmSlice = bmInd === 0 ? buf.subarray(sp + 6, sp + sLen) : null;
      sp += sLen;

      // Section 7
      sLen = buf.readUInt32BE(sp);
      sNum = buf[sp + 4];
      if (sNum !== 7) throw new Error('expected sec7');
      const dataSlice = buf.subarray(sp + 5, sp + sLen);
      sp += sLen;

      // Fold metadata (exact order shared with Blood & Rust)
      h = mix(h, msgIdx);
      h = mix(h, subIdx);
      h = mix(h, discipline);
      h = mix(h, totalLen);
      h = mix(h, center);
      h = mix(h, subcenter);
      h = mix(h, masterVer);
      h = mix(h, localVer);
      h = mix(h, year);
      h = mix(h, month);
      h = mix(h, day);
      h = mix(h, hour);
      h = mix(h, s3NumPts);
      h = mix(h, s3Tmpl);
      h = mix(h, s4Tmpl);
      h = mix(h, cat);
      h = mix(h, pnum);
      h = mix(h, ftime);
      h = mix(h, surf1Type);
      h = mix(h, s5NumVals);
      h = mix(h, s5Tmpl);
      h = mix(h, bmInd);

      // Unpack all grid points
      const binFactor = Math.fround(Math.pow(2, expE));
      let bitCursor = 0;
      for (let i = 0; i < s3NumPts; i++) {
        let present = true;
        if (bmSlice) {
          present = ((bmSlice[i >>> 3] & (0x80 >>> (i & 7))) !== 0);
        }
        let bits;
        if (!present) {
          bits = CANONICAL_NAN;
        } else if (bpv === 0) {
          bits = f32ToBits(refVal);
        } else {
          let code = 0;
          for (let b = 0; b < bpv; b++) {
            const bit = (dataSlice[bitCursor >>> 3] >>> (7 - (bitCursor & 7))) & 1;
            code = ((code << 1) | bit) >>> 0;
            bitCursor++;
          }
          const val = Math.fround(Math.fround(refVal) + Math.fround(Math.fround(code) * binFactor));
          bits = Number.isNaN(val) ? CANONICAL_NAN : f32ToBits(val);
        }
        h = mix(h, bits >>> 0);
      }

      totalPoints += s3NumPts;
      subCount++;
      subIdx++;
    }
    pos = msgEnd;
    msgIdx++;
  }

  h = mix(h, subCount);
  h = mix(h, totalPoints);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, msgCount: msgIdx, subCount, totalPoints };
}

const sha256 = createHash('sha256').update(fixture).digest('hex');
const oracle = oracleOneCall(fixture);

console.log(`Wrote ${OUT_PATH}`);
console.log(`Bytes:       ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:     ${sha256}`);
console.log(`Messages:    ${oracle.msgCount}`);
console.log(`Submessages: ${oracle.subCount}`);
console.log(`Grid points: ${oracle.totalPoints}`);
console.log(`Checksum:    0x${oracle.checksum.toString(16).padStart(16, '0')} (${oracle.checksum.toString(10)})`);
