#!/usr/bin/env node
// Deterministic Google Encoded Polyline (precision 5 & 6) benchmark fixture generator for 84-mvt-polyline.
// Binary format:
//   [magic: 4 bytes = "POLY"]
//   [n_routes: u32 LE]
//   repeated n_routes times:
//     [precision: u8 (5 or 6)][len: u32 LE][ascii_polyline_bytes: len]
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

const rng = mulberry32(0x84b01e01);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

function encodeDelta(deltaBig) {
  let v = deltaBig << 1n;
  if (deltaBig < 0n) {
    v = ~v;
  }
  let out = '';
  while (v >= 0x20n) {
    out += String.fromCharCode(Number((0x20n | (v & 0x1fn)) + 63n));
    v >>= 5n;
  }
  out += String.fromCharCode(Number(v + 63n));
  return out;
}

function encodeScaledRoute(scaledCoords) {
  let prevLat = 0n;
  let prevLon = 0n;
  let out = '';
  for (const [slat, slon] of scaledCoords) {
    out += encodeDelta(slat - prevLat);
    out += encodeDelta(slon - prevLon);
    prevLat = slat;
    prevLon = slon;
  }
  return out;
}

// Realistic geographic anchor points across all 4 quadrants (N/S, E/W)
const ANCHORS = [
  [-23.55052, -46.63331], // Sao Paulo (SW)
  [37.77493, -122.41942], // San Francisco (NW)
  [48.85661, 2.35222],    // Paris (NE)
  [35.67620, 139.65030],  // Tokyo (NE)
  [-33.86882, 151.20929], // Sydney (SE)
  [59.32932, 18.06858],   // Stockholm (NE)
  [-34.60372, -58.38159], // Buenos Aires (SW)
  [1.35208, 103.81984],   // Singapore (NE, near equator)
  [-1.29207, 36.82195],   // Nairobi (SE, near equator)
  [64.14658, -21.94264],  // Reykjavik (NW, high lat)
  [-41.28646, 174.77624], // Wellington (SE, near antimeridian)
  [21.30694, -157.85833], // Honolulu (NW)
  [40.71278, -74.00597],  // New York (NW)
  [-22.90685, -43.17290], // Rio de Janeiro (SW)
  [51.50735, -0.12776],   // London (NW)
  [28.61394, 77.20902],   // New Delhi (NE)
];

const N_ROUTES = 64;
const routes = [];
let totalPts = 0;

for (let r = 0; r < N_ROUTES; r++) {
  const precision = r % 2 === 0 ? 5 : 6;
  const factor = precision === 5 ? 100000 : 1000000;
  const maxLat = 89 * factor;
  const maxLon = 179 * factor;

  const [baseLat, baseLon] = ANCHORS[r % ANCHORS.length];
  let curLat = Math.round(baseLat * factor);
  let curLon = Math.round(baseLon * factor);

  const nPts = randInt(240, 420);
  const pts = [];
  // Heading drift to simulate smooth roads mixed with tight turns and occasional highway jumps
  let driftLat = randInt(-40, 40) * (precision === 6 ? 10 : 1);
  let driftLon = randInt(-40, 40) * (precision === 6 ? 10 : 1);

  for (let i = 0; i < nPts; i++) {
    if (i > 0) {
      if (i % 37 === 0) {
        // Larger waypoint / ferry / highway jump
        const jumpScale = precision === 6 ? 50000 : 5000;
        curLat += randInt(-jumpScale, jumpScale);
        curLon += randInt(-jumpScale, jumpScale);
        driftLat = randInt(-60, 60) * (precision === 6 ? 10 : 1);
        driftLon = randInt(-60, 60) * (precision === 6 ? 10 : 1);
      } else {
        const jitter = precision === 6 ? 450 : 45;
        driftLat = Math.max(-jitter * 4, Math.min(jitter * 4, driftLat + randInt(-jitter, jitter)));
        driftLon = Math.max(-jitter * 4, Math.min(jitter * 4, driftLon + randInt(-jitter, jitter)));
        curLat += driftLat + randInt(-jitter, jitter);
        curLon += driftLon + randInt(-jitter, jitter);
      }
      if (curLat > maxLat) curLat = maxLat - randInt(10, 500);
      if (curLat < -maxLat) curLat = -maxLat + randInt(10, 500);
      if (curLon > maxLon) curLon = maxLon - randInt(10, 500);
      if (curLon < -maxLon) curLon = -maxLon + randInt(10, 500);
    }
    pts.push([BigInt(curLat), BigInt(curLon)]);
  }

  const encoded = encodeScaledRoute(pts);
  routes.push({ precision, bytes: Buffer.from(encoded, 'ascii'), nPts });
  totalPts += nPts;
}

let totalBytes = 4 + 4;
for (const rt of routes) totalBytes += 1 + 4 + rt.bytes.length;

const out = Buffer.allocUnsafe(totalBytes);
let off = 0;
out.write('POLY', off, 'ascii');
off += 4;
out.writeUInt32LE(routes.length, off);
off += 4;
for (const rt of routes) {
  out.writeUInt8(rt.precision, off);
  off += 1;
  out.writeUInt32LE(rt.bytes.length, off);
  off += 4;
  rt.bytes.copy(out, off);
  off += rt.bytes.length;
}

writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `84-mvt-polyline fixture.bin: ${out.length} bytes (${routes.length} routes, ${totalPts} coords), sha256=${sha}`
);
