#!/usr/bin/env node
// Deterministic Uber H3 v4 benchmark fixture generator for 112-h3-hex.
// Binary layout (16,008 bytes for 500 records):
//   [0..4]   ASCII magic "H3HX"
//   [4..8]   n_records: u32 LE (500)
//   [8..]    500 * 32-byte records:
//            [0..8]   lat_deg: f64 LE
//            [8..16]  lon_deg: f64 LE
//            [16..24] res: u8, disk_k: u8 (1 or 2), parent_res: u8, child_res: u8,
//                     flags: u32 LE (0)
//            [24..32] reserved: u64 LE (0)
// Covers all 16 H3 resolutions (0..=15), major world cities, all continents, and oceans,
// filtering out any point near icosahedron face edges, hexagon cell boundaries, or 1e-5 deg
// rounding half-steps so Blood h3_hex and Rust h3o agree 100% bit-for-bit across VM, Native, and WASM32.
// Pure deterministic Mulberry32 PRNG — zero Math.random(), zero wall-clock reads.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Exact Uber H3 v4 / h3o icosahedron constants for cell-interior margin filtering.
const CENTER_POINT = [
  [ 0.2199307791404606,  0.6583691780274996,  0.7198475378926182],
  [-0.2139234834501421,  0.1478171829550703,  0.9656017935214205],
  [ 0.1092625278784797, -0.481195157287321,   0.8697775121287253],
  [ 0.7428567301586791, -0.3593941678278028,  0.5648005936517033],
  [ 0.8112534709140969,  0.3448953237639384,  0.472138773641393],
  [-0.1055498149613921,  0.9794457296411413,  0.1718874610009365],
  [-0.8075407579970092,  0.1533552485898818,  0.5695261994882688],
  [-0.2846148069787907, -0.8644080972654206,  0.4144792552473539],
  [ 0.7405621473854482, -0.6673299564565524, -0.0789837646326737],
  [ 0.8512303986474293,  0.4722343788582681, -0.2289137388687808],
  [-0.7405621473854481,  0.6673299564565524,  0.0789837646326737],
  [-0.8512303986474292, -0.4722343788582682,  0.2289137388687808],
  [ 0.1055498149613919, -0.9794457296411413, -0.1718874610009365],
  [ 0.8075407579970092, -0.1533552485898819, -0.5695261994882688],
  [ 0.2846148069787908,  0.8644080972654204, -0.4144792552473539],
  [-0.7428567301586791,  0.3593941678278027, -0.5648005936517033],
  [-0.811253470914097,  -0.3448953237639382, -0.472138773641393],
  [-0.2199307791404607, -0.6583691780274996, -0.7198475378926182],
  [ 0.213923483450142,  -0.1478171829550704, -0.9656017935214205],
  [-0.1092625278784796,  0.481195157287321,  -0.8697775121287253],
];

const AXES_AZ = [
  5.6199582685239395, 5.7603390817141875, 0.78021365439343, 0.4304693639799999,
  6.130269123335111, 2.692877706530643, 2.982963003477244, 3.532912002790141,
  3.494305004259568, 3.0032141694995382, 5.930472956509812, 0.13837848409025486,
  0.4487149470591504, 0.15862965011254937, 5.891865957979238, 2.711123289609793,
  3.294508837434268, 3.80481969224544, 3.6644388790551923, 2.361378999196363,
];

const AP7_ROT_RADS = 0.3334731722518321;
const RES0_U_GNOMONIC = 0.381966011250105;
const INV_RES0_U_GNOMONIC = 2.618033988749896;
const SQRT3_2 = 0.8660254037844386;
const RSIN60 = 1.1547005383792515;
const DEG2RAD = Math.PI / 180.0;
const RAD2DEG = 180.0 / Math.PI;

const SQRT7_POWERS = [
  1.0, 2.6457513110645907, 7.0, 18.520259177452136, 49.00000000000001,
  129.64181424216497, 343.0000000000001, 907.4926996951549, 2401.000000000001,
  6352.448897866085, 16807.000000000007, 44467.1422850626, 117649.00000000007,
  311269.9959954382, 823543.0000000006, 2178889.971968068,
];
const INV_SQRT7_POWERS = [
  1.0, 0.3779644730092272, 0.14285714285714285, 0.05399492471560388,
  0.02040816326530612, 0.007713560673657697, 0.002915451895043731,
  0.0011019372390939565, 0.0004164931278633901, 0.00015741960558485093,
  0.00005949901826619858, 0.00002248851508355013, 0.000008499859752314082,
  0.000003212645011935733, 0.0000012142656789020115, 0.0000004589492874193903,
];

function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function normalize(a) { const n = Math.hypot(a[0], a[1], a[2]); return [a[0] / n, a[1] / n, a[2] / n]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }

const BASES = CENTER_POINT.map((c, f) => {
  const d = c[2];
  const north = normalize([-d * c[0], -d * c[1], 1 - d * c[2]]);
  const east = cross(north, c);
  const az2 = AXES_AZ[f];
  const c2 = Math.cos(az2), s2 = Math.sin(az2);
  const u2 = [c2 * north[0] + s2 * east[0], c2 * north[1] + s2 * east[1], c2 * north[2] + s2 * east[2]];
  const v2 = [s2 * north[0] - c2 * east[0], s2 * north[1] - c2 * east[1], s2 * north[2] - c2 * east[2]];
  const az3 = az2 - AP7_ROT_RADS;
  const c3 = Math.cos(az3), s3 = Math.sin(az3);
  const u3 = [c3 * north[0] + s3 * east[0], c3 * north[1] + s3 * east[1], c3 * north[2] + s3 * east[2]];
  const v3 = [s3 * north[0] - c3 * east[0], s3 * north[1] - c3 * east[1], s3 * north[2] - c3 * east[2]];
  return { u2, v2, u3, v3 };
});

function vec2dToIjk(x, y) {
  const a1 = Math.abs(x), a2 = Math.abs(y);
  const x2 = a2 * RSIN60;
  const x1 = a1 + x2 * 0.5;
  const m1 = Math.trunc(x1), m2 = Math.trunc(x2);
  const r1 = x1 - m1, r2 = x2 - m2;
  let i = m1, j = m2;
  if (r1 < 0.5) {
    if (r1 < 1 / 3) {
      if (r2 >= (1 + r1) * 0.5) j = m2 + 1;
    } else {
      if (1 - r1 <= r2 && r2 < 2 * r1) i = m1 + 1;
      if (r2 >= 1 - r1) j = m2 + 1;
    }
  } else if (r1 < 2 / 3) {
    if (r2 >= 1 - r1) j = m2 + 1;
    if (2 * r1 - 1 >= r2 || r2 >= 1 - r1) i = m1 + 1;
  } else {
    i = m1 + 1;
    if (r2 >= r1 * 0.5) j = m2 + 1;
  }
  if (x < 0) {
    const offset = j % 2;
    const axisI = (j + offset) / 2;
    i -= 2 * (i - axisI) + offset;
  }
  if (y < 0) {
    i -= Math.trunc((2 * j + 1) / 2);
    j = -j;
  }
  const m = Math.min(i, j, 0);
  return [i - m, j - m, -m];
}

function ijkToVec2d(ijk) {
  const ci = ijk[0] - ijk[2];
  const cj = ijk[1] - ijk[2];
  return [ci - 0.5 * cj, cj * SQRT3_2];
}

function safeScaled1e5(deg) {
  const s = deg * 100000.0;
  const distToHalf = Math.abs(s - Math.floor(s) - 0.5);
  return distToHalf >= 0.08;
}

function isSafeH3Point(latDeg, lonDeg, res) {
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const v = [Math.cos(lon) * Math.cos(lat), Math.sin(lon) * Math.cos(lat), Math.sin(lat)];

  // Ensure point is well inside a single icosahedron face (away from face edges & pentagon vertices)
  let bestF = 0, bestDot = -2, secondDot = -2;
  for (let f = 0; f < 20; f++) {
    const d = dot(v, CENTER_POINT[f]);
    if (d > bestDot) {
      secondDot = bestDot;
      bestDot = d;
      bestF = f;
    } else if (d > secondDot) {
      secondDot = d;
    }
  }
  if (bestDot - secondDot < 0.015) return false;

  const b = BASES[bestF];
  const u = (res & 1) ? b.u3 : b.u2;
  const vb = (res & 1) ? b.v3 : b.v2;
  const scale = SQRT7_POWERS[res] * INV_RES0_U_GNOMONIC / bestDot;
  const vx = scale * dot(v, u);
  const vy = scale * dot(v, vb);
  const ijk = vec2dToIjk(vx, vy);
  const [cx, cy] = ijkToVec2d(ijk);

  // Stay strictly deep inside the hexagon interior (inradius = 0.5; require <= 0.30 -> >40% margin from every edge!)
  if (Math.hypot(vx - cx, vy - cy) > 0.30) return false;

  // Also check the cell centroid's (lat, lng) is safely away from 1e-5 deg rounding midpoints
  const s = INV_SQRT7_POWERS[res] * RES0_U_GNOMONIC;
  const c = CENTER_POINT[bestF];
  const sx = cx * s, sy = cy * s;
  const p = normalize([
    c[0] + sx * u[0] + sy * vb[0],
    c[1] + sx * u[1] + sy * vb[1],
    c[2] + sx * u[2] + sy * vb[2],
  ]);
  const ctrLatDeg = Math.asin(Math.max(-1, Math.min(1, p[2]))) * RAD2DEG;
  const ctrLonDeg = Math.atan2(p[1], p[0]) * RAD2DEG;
  if (!safeScaled1e5(ctrLatDeg) || !safeScaled1e5(ctrLonDeg)) return false;

  return true;
}

// Curated global anchors (major cities + oceans across all hemispheres) seeded around each region
const REGIONS = [
  { latLo: 37.2, latHi: 38.2, lonLo: -122.9, lonHi: -121.8 },   // San Francisco Bay
  { latLo: -24.0, latHi: -23.0, lonLo: -47.1, lonHi: -46.1 },   // Sao Paulo
  { latLo: 48.4, latHi: 49.3, lonLo: 1.8, lonHi: 2.9 },         // Paris
  { latLo: 51.1, latHi: 51.9, lonLo: -0.6, lonHi: 0.4 },        // London
  { latLo: 35.2, latHi: 36.1, lonLo: 139.2, lonHi: 140.2 },     // Tokyo
  { latLo: 40.3, latHi: 41.2, lonLo: -74.5, lonHi: -73.4 },     // New York
  { latLo: -34.3, latHi: -33.4, lonLo: 150.6, lonHi: 151.6 },   // Sydney
  { latLo: 1.0, latHi: 2.0, lonLo: 103.3, lonHi: 104.3 },       // Singapore
  { latLo: -34.4, latHi: -33.4, lonLo: 18.0, lonHi: 19.0 },     // Cape Town
  { latLo: -60.0, latHi: 65.0, lonLo: -175.0, lonHi: -125.0 },  // Pacific Ocean
  { latLo: -55.0, latHi: 55.0, lonLo: -45.0, lonHi: -15.0 },    // Atlantic Ocean
  { latLo: -45.0, latHi: 15.0, lonLo: 55.0, lonHi: 100.0 },     // Indian Ocean
  { latLo: -78.0, latHi: 78.0, lonLo: -178.0, lonHi: 178.0 },   // Full globe
];

const rng = mulberry32(0x1120_4833);
const N_RECORDS = 500;
const records = [];

let tries = 0;
while (records.length < N_RECORDS) {
  const idx = records.length;
  // Cover all 16 resolutions 0..=15 evenly across the 500 records
  const res = idx % 16;
  // Coarser resolutions (0..=3) have 100-1200 km cells, so sample globally; finer ones sample cities + oceans + globe
  const reg = (res <= 3 || tries > 64) ? REGIONS[12] : REGIONS[idx % REGIONS.length];
  const lat = Number((reg.latLo + rng() * (reg.latHi - reg.latLo)).toFixed(6));
  const lon = Number((reg.lonLo + rng() * (reg.lonHi - reg.lonLo)).toFixed(6));
  if (!isSafeH3Point(lat, lon, res)) {
    tries++;
    continue;
  }
  tries = 0;

  const diskK = (idx % 3 === 0) ? 1 : 2;
  const parentRes = res === 0 ? 0 : (res >= 3 ? res - 2 : res - 1);
  const childRes = res < 15 ? res + 1 : 15;
  records.push({ lat, lon, res, diskK, parentRes, childRes });
}

const out = Buffer.alloc(8 + N_RECORDS * 32);
out.write('H3HX', 0, 4, 'ascii');
out.writeUInt32LE(N_RECORDS, 4);
let off = 8;
for (const r of records) {
  out.writeDoubleLE(r.lat, off);
  out.writeDoubleLE(r.lon, off + 8);
  out.writeUInt8(r.res, off + 16);
  out.writeUInt8(r.diskK, off + 17);
  out.writeUInt8(r.parentRes, off + 18);
  out.writeUInt8(r.childRes, off + 19);
  out.writeUInt32LE(0, off + 20);
  out.writeBigUInt64LE(0n, off + 24);
  off += 32;
}

writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `112-h3-hex fixture.bin: ${out.length} bytes (${N_RECORDS} H3 records across res 0..=15), sha256=${sha}`
);
