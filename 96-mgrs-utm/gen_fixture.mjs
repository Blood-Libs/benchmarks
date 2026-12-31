#!/usr/bin/env node
// Deterministic WGS84 UTM & MGRS benchmark fixture generator for 96-mgrs-utm.
// Binary layout:
//   [0..4]   ASCII magic "MGRS"
//   [4..8]   n_points: u32 LE (3200)
//   [8..]    n_points * 16 bytes: [lat: f64 LE][lon: f64 LE]
// Covers all 60 UTM zones across Northern & Southern hemispheres (-79.5..+83.5 deg),
// explicitly including Norway 32V and Svalbard 31X/33X/35X/37X exceptions, while keeping
// every point safely away from zone/band edges, integer/half-meter easting/northing edges,
// and half-step 1e-5 deg rounding edges so Blood and Rust Karney/Kruger 6th-order engines
// produce 100% bit-identical results across VM, Native, and WASM32.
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

// Karney 6th-order WGS84 UTM forward/inverse for fixture margin filtering
const WGS84_A = 6378137.0;
const WGS84_F = 1.0 / 298.257223563;
const WGS84_E2 = WGS84_F * (2.0 - WGS84_F);
const WGS84_E = Math.sqrt(WGS84_E2);
const WGS84_A_RECT = 6367449.1458234154;
const UTM_K0 = 0.9996;
const UTM_K0_A = UTM_K0 * WGS84_A_RECT;
const DEG2RAD = Math.PI / 180.0;
const RAD2DEG = 180.0 / Math.PI;
const ALPHA = [
  0.00083773182062446983,
  7.6085277735723075e-7,
  1.1976455033294527e-9,
  2.4291706072013587e-12,
  5.7117576778658038e-15,
  1.4911177312583895e-17,
];
const BETA = [
  0.00083773216405794875,
  5.9058701522202033e-8,
  1.6734826652839968e-10,
  2.1647980400627059e-13,
  3.7879780461686053e-16,
  7.2487488906941545e-19,
];

function utmZone(lat, lon) {
  if (lat >= 56.0 && lat < 64.0 && lon >= 3.0 && lon < 12.0) return 32;
  if (lat >= 72.0 && lat <= 84.0 && lon >= 0.0 && lon < 42.0) {
    if (lon < 9.0) return 31;
    if (lon < 21.0) return 33;
    if (lon < 33.0) return 35;
    return 37;
  }
  return Math.min(60, Math.max(1, Math.floor((lon + 180.0) / 6.0) + 1));
}

function utmForward(lat, lon) {
  const zone = utmZone(lat, lon);
  const cm = zone * 6.0 - 183.0;
  const phi = lat * DEG2RAD;
  const lam = (lon - cm) * DEG2RAD;
  const sp = Math.sin(phi);
  const t = Math.sinh(Math.atanh(sp) - WGS84_E * Math.atanh(WGS84_E * sp));
  const xi0 = Math.atan2(t, Math.cos(lam));
  const eta0 = Math.atanh(Math.sin(lam) / Math.hypot(1.0, t));
  let xi = xi0;
  let eta = eta0;
  for (let j = 1; j <= 6; j++) {
    const a = ALPHA[j - 1];
    xi += a * Math.sin(2 * j * xi0) * Math.cosh(2 * j * eta0);
    eta += a * Math.cos(2 * j * xi0) * Math.sinh(2 * j * eta0);
  }
  const easting = 500000.0 + UTM_K0_A * eta;
  const northing = UTM_K0_A * xi + (lat < 0 ? 10000000.0 : 0.0);
  return { zone, north: lat >= 0, easting, northing };
}

function utmInverse(zone, north, easting, northing) {
  const xi = (northing - (north ? 0.0 : 10000000.0)) / UTM_K0_A;
  const eta = (easting - 500000.0) / UTM_K0_A;
  let xi0 = xi;
  let eta0 = eta;
  for (let j = 1; j <= 6; j++) {
    const b = BETA[j - 1];
    xi0 -= b * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    eta0 -= b * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const chi = Math.asin(Math.sin(xi0) / Math.cosh(eta0));
  const dlon = Math.atan2(Math.sinh(eta0), Math.cos(xi0)) * RAD2DEG;
  const tauP = Math.tan(chi);
  let tau = tauP;
  for (let it = 0; it < 6; it++) {
    const sigma = Math.sinh(WGS84_E * Math.atanh((WGS84_E * tau) / Math.hypot(1.0, tau)));
    const tauI = tau * Math.hypot(1.0, sigma) - sigma * Math.hypot(1.0, tau);
    const dtau =
      ((tauP - tauI) / Math.hypot(1.0, tauI)) *
      ((1.0 + (1.0 - WGS84_E2) * tau * tau) / ((1.0 - WGS84_E2) * Math.hypot(1.0, tau)));
    tau += dtau;
  }
  const lat = Math.atan(tau) * RAD2DEG;
  const lon = zone * 6.0 - 183.0 + dlon;
  return { lat, lon };
}

function safeFracMeter(v) {
  const f = v - Math.floor(v);
  return (f >= 0.08 && f <= 0.42) || (f >= 0.58 && f <= 0.92);
}

function safeScaled1e5(deg) {
  const s = deg * 100000.0;
  const distToHalf = Math.abs(s - Math.floor(s) - 0.5);
  return distToHalf >= 0.12;
}

function isSafePoint(lat, lon) {
  if (lat < -79.4 || lat > 83.4 || lon < -179.6 || lon > 179.6) return false;
  if (Math.abs(lat) < 0.25) return false;
  // Avoid exact 8-degree latitude band edges (C..X: -80, -72, ..., 64, 72, 84)
  const bandRem = ((lat + 80.0) % 8.0 + 8.0) % 8.0;
  if (bandRem < 0.2 || bandRem > 7.8) return false;
  // Avoid exact 6-degree zone edges & Norway/Svalbard exception edges
  const zoneRem = ((lon + 180.0) % 6.0 + 6.0) % 6.0;
  if (zoneRem < 0.2 || zoneRem > 5.8) return false;
  if (lat >= 55.5 && lat <= 64.5 && (Math.abs(lon - 3.0) < 0.3 || Math.abs(lon - 12.0) < 0.3)) {
    return false;
  }
  if (lat >= 71.5 && [0, 9, 21, 33, 42].some((b) => Math.abs(lon - b) < 0.35)) {
    return false;
  }
  const u = utmForward(lat, lon);
  if (u.easting < 120000 || u.easting > 880000) return false;
  if (u.northing < 120000 || u.northing > 9880000) return false;
  if (!safeFracMeter(u.easting) || !safeFracMeter(u.northing)) return false;
  // Stay away from 100 km square boundaries
  const eTile = u.easting % 100000.0;
  const nTile = u.northing % 100000.0;
  if (eTile < 50.0 || eTile > 99950.0 || nTile < 50.0 || nTile > 99950.0) return false;
  // Check 1m MGRS cell center round-trip and UTM inverse rounding margins
  const eCenter = Math.floor(u.easting) + 0.5;
  const nCenter = Math.floor(u.northing) + 0.5;
  const mgrsRt = utmInverse(u.zone, u.north, eCenter, nCenter);
  const utmRt = utmInverse(u.zone, u.north, u.easting, u.northing);
  return (
    safeScaled1e5(mgrsRt.lat) &&
    safeScaled1e5(mgrsRt.lon) &&
    safeScaled1e5(utmRt.lat) &&
    safeScaled1e5(utmRt.lon)
  );
}

const rng = mulberry32(0x96007a51);
const N_POINTS = 3200;
const points = [];

// Regional buckets: global (65%), Southern Hemisphere cities/regions (20%),
// Norway 32V exception (8%), Svalbard 31X/33X/35X/37X exception (7%)
const REGIONS = [
  { latLo: -78.5, latHi: 71.5, lonLo: -179.4, lonHi: 179.4 }, // Global
  { latLo: -54.0, latHi: -1.0, lonLo: -75.0, lonHi: -35.0 }, // South America
  { latLo: -43.0, latHi: -11.0, lonLo: 113.0, lonHi: 178.0 }, // Oceania
  { latLo: 24.0, latHi: 49.0, lonLo: -124.0, lonHi: -67.0 }, // North America
  { latLo: 36.0, latHi: 55.0, lonLo: -9.0, lonHi: 38.0 }, // Europe
  { latLo: 1.0, latHi: 54.0, lonLo: 68.0, lonHi: 145.0 }, // Asia
  { latLo: 56.4, latHi: 63.6, lonLo: 3.4, lonHi: 11.6 }, // Norway 32V
  { latLo: 72.5, latHi: 83.2, lonLo: 0.5, lonHi: 41.5 }, // Svalbard X
];

while (points.length < N_POINTS) {
  const idx = points.length;
  let reg;
  if (idx % 16 === 0) reg = REGIONS[6];
  else if (idx % 16 === 1) reg = REGIONS[7];
  else reg = REGIONS[idx % 6];

  const lat = Number((reg.latLo + rng() * (reg.latHi - reg.latLo)).toFixed(6));
  const lon = Number((reg.lonLo + rng() * (reg.lonHi - reg.lonLo)).toFixed(6));
  if (isSafePoint(lat, lon)) {
    points.push([lat, lon]);
  }
}

const out = Buffer.alloc(8 + N_POINTS * 16);
out.write('MGRS', 0, 4, 'ascii');
out.writeUInt32LE(N_POINTS, 4);
let off = 8;
for (const [lat, lon] of points) {
  out.writeDoubleLE(lat, off);
  out.writeDoubleLE(lon, off + 8);
  off += 16;
}

writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `96-mgrs-utm fixture.bin: ${out.length} bytes (${N_POINTS} WGS84 points), sha256=${sha}`
);
