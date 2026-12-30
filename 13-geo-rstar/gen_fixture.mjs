#!/usr/bin/env node
// Deterministic binary fixture generator for 13-geo-rstar benchmark.
// Guarantees wide safety margins away from all floating-point tie/rounding boundaries
// so Blood (`geo_rstar`) and Rust (`geo` 0.34 + `rstar` 0.14) produce identical FNV-1a checksums.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const MAGIC = 0x47454f31; // "GEO1"
const N_PTS = 3000;
const N_RECTS = 400;
const N_KNN = 150;
const N_POLYS = 40;
const POLY_VERTS = 17; // 16 distinct vertices + closing vertex
const N_LINES = 120;
const LINE_VERTS = 40;
const N_CONTAINS_PTS = 500;
const N_HAVERSINE = 600;
const SIMPLIFY_EPS = 0.08;
const MEAN_EARTH_RADIUS = 6_371_008.8;

// Deterministic Mulberry32 PRNG (no Math.random, no clock).
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function quant(v) {
  return Math.round(v * 1e6) / 1e6;
}

function haversine(ax, ay, bx, by) {
  const toRad = Math.PI / 180.0;
  const phi1 = ay * toRad;
  const phi2 = by * toRad;
  const dphi = (by - ay) * toRad;
  const dlam = (bx - ax) * toRad;
  const s1 = Math.sin(0.5 * dphi);
  const s2 = Math.sin(0.5 * dlam);
  const a = Math.min(1.0, Math.max(0.0, s1 * s1 + Math.cos(phi1) * Math.cos(phi2) * s2 * s2));
  return 2.0 * MEAN_EARTH_RADIUS * Math.asin(Math.sqrt(a));
}

function farFromHalf(valTimes100) {
  const frac = Math.abs(valTimes100 - Math.round(valTimes100));
  return frac < 0.42;
}

function pointSegDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / l2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function signedArea(ring) {
  const n = ring.length;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  let px = ring[1][0] - x0;
  let py = ring[1][1] - y0;
  let sum = 0;
  for (let i = 2; i < n; i++) {
    const cx = ring[i][0] - x0;
    const cy = ring[i][1] - y0;
    sum += px * cy - py * cx;
    px = cx;
    py = cy;
  }
  return 0.5 * sum;
}

// Verify RDP recursion has wide margin away from SIMPLIFY_EPS and no near-tied farthest vertices.
function checkRdpClean(coords, start, end, eps) {
  if (end <= start + 1) return true;
  const ax = coords[start][0];
  const ay = coords[start][1];
  const bx = coords[end][0];
  const by = coords[end][1];
  let best1 = -1;
  let best2 = -1;
  let bestIdx = start;
  for (let i = start + 1; i < end; i++) {
    const d = pointSegDist(coords[i][0], coords[i][1], ax, ay, bx, by);
    if (d >= best1) {
      best2 = best1;
      best1 = d;
      bestIdx = i;
    } else if (d > best2) {
      best2 = d;
    }
  }
  if (Math.abs(best1 - eps) < 5e-3) return false;
  if (best1 > eps) {
    if (best2 >= 0 && best1 - best2 < 2e-3) return false;
    return checkRdpClean(coords, start, bestIdx, eps) && checkRdpClean(coords, bestIdx, end, eps);
  }
  return true;
}

const rng = makeRng(0x13a5_c0de);

// 1. Generate 3,000 distinct points in South America box [-60, -30] x [-30, 0]
const pts = [];
for (let i = 0; i < N_PTS; i++) {
  let x, y;
  while (true) {
    x = quant(-60.0 + rng() * 30.0);
    y = quant(-30.0 + rng() * 30.0);
    // Ensure Haversine pair (i - N_HAVERSINE, i) is far from .xx5 rounding boundary
    if (i >= N_HAVERSINE && i < 2 * N_HAVERSINE) {
      const p0 = pts[i - N_HAVERSINE];
      const d = haversine(p0[0], p0[1], x, y);
      if (!farFromHalf(d * 100.0)) continue;
    }
    break;
  }
  pts.push([x, y]);
}

// 2. Generate 400 search rectangles with no point within 1e-4 of any boundary
const rects = [];
for (let i = 0; i < N_RECTS; i++) {
  let minX, minY, maxX, maxY;
  while (true) {
    const cx = -58.0 + rng() * 26.0;
    const cy = -28.0 + rng() * 26.0;
    const hw = 0.8 + rng() * 3.5;
    const hh = 0.8 + rng() * 3.5;
    minX = quant(cx - hw);
    maxX = quant(cx + hw);
    minY = quant(cy - hh);
    maxY = quant(cy + hh);
    let ok = true;
    for (let j = 0; j < N_PTS; j++) {
      const px = pts[j][0];
      const py = pts[j][1];
      if (
        Math.abs(px - minX) < 1e-4 ||
        Math.abs(px - maxX) < 1e-4 ||
        Math.abs(py - minY) < 1e-4 ||
        Math.abs(py - maxY) < 1e-4
      ) {
        ok = false;
        break;
      }
    }
    if (ok) break;
  }
  rects.push([minX, minY, maxX, maxY]);
}

// 3. Generate 150 kNN query points (k=8) with guaranteed strict gap between 8th and 9th nearest
const knns = [];
const distsBuf = new Float64Array(N_PTS);
for (let i = 0; i < N_KNN; i++) {
  let qx, qy;
  while (true) {
    qx = quant(-59.5 + rng() * 29.0);
    qy = quant(-29.5 + rng() * 29.0);
    for (let j = 0; j < N_PTS; j++) {
      const dx = pts[j][0] - qx;
      const dy = pts[j][1] - qy;
      distsBuf[j] = dx * dx + dy * dy;
    }
    // Find 9 smallest distances
    const top = Array.from(distsBuf).sort((a, b) => a - b).slice(0, 9);
    if (top[8] - top[7] > 1e-3) break;
  }
  knns.push([qx, qy]);
}

// 4. Generate 40 polygons (20 convex + 20 concave star-like; half CCW, half CW)
// All non-collinear, signed_area*100 far from .5, and no test point in pts[0..500] near any edge.
const polys = [];
for (let i = 0; i < N_POLYS; i++) {
  const isConcave = i >= 20;
  const isCw = i % 2 === 1;
  let ring;
  while (true) {
    const cx = -55.0 + rng() * 20.0;
    const cy = -25.0 + rng() * 20.0;
    const baseR = 2.0 + rng() * 3.0;
    const phase = rng() * 0.35;
    const verts = [];
    const kVerts = POLY_VERTS - 1; // 16
    for (let v = 0; v < kVerts; v++) {
      const ang = phase + (2 * Math.PI * v) / kVerts;
      let r = baseR;
      if (isConcave) {
        r = v % 2 === 0 ? baseR * (1.0 + 0.12 * rng()) : baseR * (0.42 + 0.12 * rng());
      } else {
        // Strictly convex ellipse-like perturbation
        r = baseR * (0.95 + 0.08 * Math.cos(2 * ang + i));
      }
      verts.push([quant(cx + r * Math.cos(ang)), quant(cy + r * Math.sin(ang))]);
    }
    if (isCw) verts.reverse();
    ring = [...verts, [verts[0][0], verts[0][1]]];

    // Check signed area away from .xx5
    const area = signedArea(ring);
    if (Math.abs(area) < 1.0 || !farFromHalf(area * 100.0)) continue;

    // Check no 3 consecutive vertices are nearly collinear
    let colOk = true;
    for (let v = 0; v < kVerts; v++) {
      const a = verts[v];
      const b = verts[(v + 1) % kVerts];
      const c = verts[(v + 2) % kVerts];
      const cross = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
      if (cross < 1e-3) {
        colOk = false;
        break;
      }
    }
    if (!colOk) continue;

    // Check none of the 500 contains-test points are within 1e-3 of any polygon edge
    let edgeOk = true;
    for (let j = 0; j < N_CONTAINS_PTS && edgeOk; j++) {
      const px = pts[j][0];
      const py = pts[j][1];
      for (let v = 0; v < kVerts; v++) {
        if (pointSegDist(px, py, ring[v][0], ring[v][1], ring[v + 1][0], ring[v + 1][1]) < 1e-3) {
          edgeOk = false;
          break;
        }
      }
    }
    if (!edgeOk) continue;
    break;
  }
  polys.push(ring);
}

// 5. Generate 120 linestrings of 40 vertices with clean RDP separation
const lines = [];
for (let i = 0; i < N_LINES; i++) {
  let coords;
  while (true) {
    const x0 = -58.0 + rng() * 20.0;
    const y0 = -28.0 + rng() * 20.0;
    const dir = rng() * Math.PI * 2;
    const dx = Math.cos(dir) * 0.22;
    const dy = Math.sin(dir) * 0.22;
    const nx = -Math.sin(dir);
    const ny = Math.cos(dir);
    coords = [];
    for (let v = 0; v < LINE_VERTS; v++) {
      const wave =
        Math.sin(v * 0.55 + i * 0.3) * 0.28 +
        Math.cos(v * 1.3 + i * 0.7) * 0.14 +
        (rng() - 0.5) * 0.09;
      coords.push([quant(x0 + dx * v + nx * wave), quant(y0 + dy * v + ny * wave)]);
    }
    if (checkRdpClean(coords, 0, LINE_VERTS - 1, SIMPLIFY_EPS)) break;
  }
  lines.push(coords);
}

// Serialize little-endian binary payload
const totalBytes =
  32 +
  N_PTS * 16 +
  N_RECTS * 32 +
  N_KNN * 16 +
  N_POLYS * POLY_VERTS * 16 +
  N_LINES * LINE_VERTS * 16;

const buf = Buffer.alloc(totalBytes);
let off = 0;
const wU32 = (v) => {
  buf.writeUInt32LE(v >>> 0, off);
  off += 4;
};
const wF64 = (v) => {
  buf.writeDoubleLE(v, off);
  off += 8;
};

wU32(MAGIC);
wU32(N_PTS);
wU32(N_RECTS);
wU32(N_KNN);
wU32(N_POLYS);
wU32(POLY_VERTS);
wU32(N_LINES);
wU32(LINE_VERTS);

for (const [x, y] of pts) {
  wF64(x);
  wF64(y);
}
for (const [a, b, c, d] of rects) {
  wF64(a);
  wF64(b);
  wF64(c);
  wF64(d);
}
for (const [x, y] of knns) {
  wF64(x);
  wF64(y);
}
for (const ring of polys) {
  for (const [x, y] of ring) {
    wF64(x);
    wF64(y);
  }
}
for (const ls of lines) {
  for (const [x, y] of ls) {
    wF64(x);
    wF64(y);
  }
}

if (off !== totalBytes) {
  throw new Error(`offset mismatch: ${off} != ${totalBytes}`);
}

writeFileSync(OUT_PATH, buf);
const sha = createHash('sha256').update(buf).digest('hex');
console.log(
  `13-geo-rstar fixture written: ${buf.length} bytes (pts=${N_PTS}, rects=${N_RECTS}, knn=${N_KNN}, polys=${N_POLYS}x${POLY_VERTS}, lines=${N_LINES}x${LINE_VERTS}), sha256=${sha}`,
);
