#!/usr/bin/env node
// Deterministic fixture generator for 335-spade Blood vs Rust benchmark.
// Produces fixture.bin with:
//   - 1200 bulk_load points + 300 incremental insert points (1500 total, verified strictly unique DT)
//   - 500 query points (60 OnVertex, 40 OnEdge @ t=0.25, 320 OnFace, 80 OutsideOfConvexHull),
//     every query verified to have a strictly unique nearest neighbor and non-tie barycentric rounding
//   - 200 CDT points + 40 verified strictly non-crossing constraint segments
// Zero Math.random(), zero timestamps -> bit-identical SHA-256 on every run.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic SplitMix64 PRNG
let state = 0x335a_59ad_e215_1001n;
const MASK64 = (1n << 64n) - 1n;
function nextU64() {
  state = (state + 0x9e3779b97f4a7c15n) & MASK64;
  let z = state;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

// Exact binary64 multiple of 1/512 in [-half, +half]
function randGridCoord(half) {
  const span = BigInt(half * 2 * 512);
  const raw = Number(nextU64() % (span + 1n));
  return raw / 512.0 - half;
}

function dist2(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

function orient2d(a, b, c) {
  return (a.x - c.x) * (b.y - c.y) - (a.y - c.y) * (b.x - c.x);
}

function incircle(a, b, c, d) {
  const adx = a.x - d.x, ady = a.y - d.y;
  const bdx = b.x - d.x, bdy = b.y - d.y;
  const cdx = c.x - d.x, cdy = c.y - d.y;
  const al = adx * adx + ady * ady;
  const bl = bdx * bdx + bdy * bdy;
  const cl = cdx * cdx + cdy * cdy;
  return al * (bdx * cdy - cdx * bdy) + bl * (cdx * ady - adx * cdy) + cl * (adx * bdy - bdx * ady);
}

function heightFn(p) {
  return 2.5 * p.x - 1.75 * p.y + (p.x * p.x - p.y * p.y) / 2048.0 + 500.0;
}

function barycentricValue(v0, v1, v2, q) {
  const det = (v1.y - v2.y) * (v0.x - v2.x) + (v2.x - v1.x) * (v0.y - v2.y);
  const l0 = ((v1.y - v2.y) * (q.x - v2.x) + (v2.x - v1.x) * (q.y - v2.y)) / det;
  const l1 = ((v2.y - v0.y) * (q.x - v2.x) + (v0.x - v2.x) * (q.y - v2.y)) / det;
  const l2 = 1.0 - l0 - l1;
  return heightFn(v0) * l0 + heightFn(v1) * l1 + heightFn(v2) * l2;
}

function safeRound100(v) {
  const s = v * 100.0;
  const frac = Math.abs(s - Math.round(s));
  return frac < 0.35;
}

function hasUniqueNearest(pts, q, minGap) {
  let d1 = Infinity;
  let d2 = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = dist2(pts[i], q);
    if (d < d1) {
      d2 = d1;
      d1 = d;
    } else if (d < d2) {
      d2 = d;
    }
  }
  return d2 - d1 > minGap;
}

// Andrew's monotone chain convex hull (CCW)
function convexHullCCW(pts) {
  const idx = pts.map((_, i) => i).sort((i, j) => (pts[i].x !== pts[j].x ? pts[i].x - pts[j].x : pts[i].y - pts[j].y));
  const lower = [];
  for (const i of idx) {
    while (lower.length >= 2 && orient2d(pts[lower[lower.length - 2]], pts[lower[lower.length - 1]], pts[i]) <= 0) {
      lower.pop();
    }
    lower.push(i);
  }
  const upper = [];
  for (let k = idx.length - 1; k >= 0; k--) {
    const i = idx[k];
    while (upper.length >= 2 && orient2d(pts[upper[upper.length - 2]], pts[upper[upper.length - 1]], pts[i]) <= 0) {
      upper.pop();
    }
    upper.push(i);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

// Bowyer-Watson Delaunay triangulation in JS for mathematical uniqueness verification
function bowyerWatson(pts) {
  const n = pts.length;
  // Super-triangle well outside [-500, 500]^2
  const all = pts.concat([
    { x: -100000, y: -100000 },
    { x: 100000, y: -100000 },
    { x: 0, y: 100000 },
  ]);
  let tris = [[n, n + 1, n + 2]];

  for (let pi = 0; pi < n; pi++) {
    const p = all[pi];
    const bad = [];
    const good = [];
    for (let ti = 0; ti < tris.length; ti++) {
      const t = tris[ti];
      const ic = incircle(all[t[0]], all[t[1]], all[t[2]], p);
      if (ic > 0) {
        bad.push(t);
      } else {
        good.push(t);
      }
    }
    // Find boundary edges of polygonal hole (edges appearing once among bad triangles)
    const edgeCount = new Map();
    for (const t of bad) {
      for (let e = 0; e < 3; e++) {
        const a = t[e];
        const b = t[(e + 1) % 3];
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        const prev = edgeCount.get(key);
        if (prev) {
          prev.count++;
        } else {
          edgeCount.set(key, { a, b, count: 1 });
        }
      }
    }
    for (const info of edgeCount.values()) {
      if (info.count === 1) {
        // Orient CCW
        if (orient2d(all[info.a], all[info.b], p) > 0) {
          good.push([info.a, info.b, pi]);
        } else {
          good.push([info.b, info.a, pi]);
        }
      }
    }
    tris = good;
  }
  return tris.filter((t) => t[0] < n && t[1] < n && t[2] < n);
}

// Verify strict non-cocircularity across all adjacent triangles
function checkStrictDelaunayUniqueness(pts, tris) {
  const edgeMap = new Map();
  let minAbsIncircle = Infinity;
  let minAbsOrient = Infinity;
  for (let ti = 0; ti < tris.length; ti++) {
    const [a, b, c] = tris[ti];
    const o = Math.abs(orient2d(pts[a], pts[b], pts[c]));
    if (o < minAbsOrient) minAbsOrient = o;
    const edges = [
      [a, b, c],
      [b, c, a],
      [c, a, b],
    ];
    for (const [u, v, opp] of edges) {
      const key = u < v ? `${u},${v}` : `${v},${u}`;
      if (edgeMap.has(key)) {
        const prev = edgeMap.get(key);
        const ic = Math.abs(incircle(pts[prev.u], pts[prev.v], pts[prev.opp], pts[opp]));
        if (ic < minAbsIncircle) minAbsIncircle = ic;
      } else {
        edgeMap.set(key, { u, v, opp });
      }
    }
  }
  return { minAbsOrient, minAbsIncircle };
}

function segmentsIntersectStrictOrTouch(a, b, c, d) {
  const o1 = orient2d(a, b, c);
  const o2 = orient2d(a, b, d);
  const o3 = orient2d(c, d, a);
  const o4 = orient2d(c, d, b);
  if ((o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0)) return true;
  if (Math.abs(o1) < 1e-6 || Math.abs(o2) < 1e-6 || Math.abs(o3) < 1e-6 || Math.abs(o4) < 1e-6) {
    return true;
  }
  return false;
}

// 1. Generate 1500 well-separated points (1200 bulk + 300 incremental)
const N_BULK = 1200;
const N_INC = 300;
const N_TOTAL = N_BULK + N_INC;
const dtPts = [];
while (dtPts.length < N_TOTAL) {
  const p = { x: randGridCoord(500), y: randGridCoord(500) };
  let ok = true;
  for (let i = 0; i < dtPts.length; i++) {
    if (dist2(dtPts[i], p) < 4.0) {
      ok = false;
      break;
    }
  }
  if (ok) dtPts.push(p);
}

const tris = bowyerWatson(dtPts);
const uniq = checkStrictDelaunayUniqueness(dtPts, tris);
if (uniq.minAbsOrient < 1e-2 || uniq.minAbsIncircle < 1e-1) {
  throw new Error(`DT not strictly unique: orient=${uniq.minAbsOrient}, incircle=${uniq.minAbsIncircle}`);
}
const hull = convexHullCCW(dtPts);

// 2. Generate 500 verified query points
const queries = [];
// 60 exact OnVertex points (all unique, non-tie barycentric)
for (let i = 0; i < dtPts.length && queries.length < 60; i += 11) {
  const q = dtPts[i];
  if (safeRound100(heightFn(q)) && hasUniqueNearest(dtPts, q, 2.0)) {
    queries.push(q);
  }
}
if (queries.length !== 60) throw new Error("Failed to pick 60 OnVertex queries");

// 40 exact OnEdge points at t = 0.25 on convex hull edges (or interior edges if hull < 40)
const candEdges = [];
for (let i = 0; i < hull.length; i++) {
  candEdges.push([hull[i], hull[(i + 1) % hull.length]]);
}
for (let ti = 0; ti < tris.length && candEdges.length < 160; ti += 17) {
  candEdges.push([tris[ti][0], tris[ti][1]]);
}
let edgeQueries = 0;
for (let i = 0; i < candEdges.length && edgeQueries < 40; i++) {
  const p0 = dtPts[candEdges[i][0]];
  const p1 = dtPts[candEdges[i][1]];
  // Exact multiple of 1/2048 -> strictly collinear on edge, strictly closer to p0 than p1
  const q = { x: (3.0 * p0.x + p1.x) * 0.25, y: (3.0 * p0.y + p1.y) * 0.25 };
  const expectedBary = 0.75 * heightFn(p0) + 0.25 * heightFn(p1);
  if (
    orient2d(p0, p1, q) === 0.0 &&
    hasUniqueNearest(dtPts, q, 1.0) &&
    safeRound100(expectedBary)
  ) {
    queries.push(q);
    edgeQueries++;
  }
}
if (edgeQueries !== 40) throw new Error(`Only got ${edgeQueries} OnEdge queries`);

// 320 strict OnFace points inside verified Delaunay triangles
let faceQueries = 0;
for (let ti = 0; ti < tris.length && faceQueries < 320; ti += 5) {
  const p0 = dtPts[tris[ti][0]];
  const p1 = dtPts[tris[ti][1]];
  const p2 = dtPts[tris[ti][2]];
  // Exact binary64 interior point (0.5, 0.25, 0.25)
  const q = {
    x: (2.0 * p0.x + p1.x + p2.x) * 0.25,
    y: (2.0 * p0.y + p1.y + p2.y) * 0.25,
  };
  if (
    orient2d(p0, p1, q) > 0.5 &&
    orient2d(p1, p2, q) > 0.5 &&
    orient2d(p2, p0, q) > 0.5 &&
    hasUniqueNearest(dtPts, q, 1.0) &&
    safeRound100(barycentricValue(p0, p1, p2, q))
  ) {
    queries.push(q);
    faceQueries++;
  }
}
if (faceQueries !== 320) throw new Error(`Only got ${faceQueries} OnFace queries`);

// 80 strict OutsideOfConvexHull points
let outQueries = 0;
let angleIdx = 0;
while (outQueries < 80) {
  const ang = (2.0 * Math.PI * angleIdx) / 80.0 + 0.013;
  angleIdx++;
  const r = 760.0 + (angleIdx % 7) * 20.0;
  const q = {
    x: Math.round(Math.cos(ang) * r * 512.0) / 512.0,
    y: Math.round(Math.sin(ang) * r * 512.0) / 512.0,
  };
  let outside = false;
  for (let i = 0; i < hull.length; i++) {
    const a = dtPts[hull[i]];
    const b = dtPts[hull[(i + 1) % hull.length]];
    // Hull is CCW, so outside means right of a->b (orient2d < -50)
    if (orient2d(a, b, q) < -50.0) {
      outside = true;
      break;
    }
  }
  if (outside && hasUniqueNearest(dtPts, q, 2.0)) {
    queries.push(q);
    outQueries++;
  }
}

// 3. Generate 200 general-position CDT points + 40 strictly non-crossing constraint pairs
const N_CDT_PTS = 200;
const N_CDT_CONS = 40;
const cdtPts = [];
while (cdtPts.length < N_CDT_PTS) {
  const p = { x: randGridCoord(400), y: randGridCoord(400) };
  let ok = true;
  for (let i = 0; i < cdtPts.length; i++) {
    if (dist2(cdtPts[i], p) < 25.0) {
      ok = false;
      break;
    }
  }
  if (ok) cdtPts.push(p);
}
const cdtTris = bowyerWatson(cdtPts);
const cdtUniq = checkStrictDelaunayUniqueness(cdtPts, cdtTris);
if (cdtUniq.minAbsOrient < 1e-2 || cdtUniq.minAbsIncircle < 1e-1) {
  throw new Error(`CDT points not strictly unique`);
}

// Pick 40 pairwise non-crossing, non-degenerate constraint edges with diverse lengths
const cdtCons = [];
const usedVerts = new Set();
let attempts = 0;
while (cdtCons.length < N_CDT_CONS && attempts < 20000) {
  attempts++;
  const a = Number(nextU64() % BigInt(N_CDT_PTS));
  const b = Number(nextU64() % BigInt(N_CDT_PTS));
  if (a === b || usedVerts.has(a) || usedVerts.has(b)) continue;
  const d2 = dist2(cdtPts[a], cdtPts[b]);
  if (d2 < 2500.0 || d2 > 60000.0) continue; // Crossing multiple triangles!
  // Ensure no other vertex is near-collinear with (a, b)
  let bad = false;
  for (let k = 0; k < N_CDT_PTS; k++) {
    if (k === a || k === b) continue;
    if (Math.abs(orient2d(cdtPts[a], cdtPts[b], cdtPts[k])) < 1.0) {
      bad = true;
      break;
    }
  }
  if (bad) continue;
  for (const [ca, cb] of cdtCons) {
    if (segmentsIntersectStrictOrTouch(cdtPts[a], cdtPts[b], cdtPts[ca], cdtPts[cb])) {
      bad = true;
      break;
    }
  }
  if (!bad) {
    cdtCons.push([a, b]);
    usedVerts.add(a);
    usedVerts.add(b);
  }
}
if (cdtCons.length !== N_CDT_CONS) {
  throw new Error(`Only found ${cdtCons.length} non-crossing CDT constraints`);
}

// 4. Serialize binary fixture
const totalBytes =
  24 +
  N_BULK * 16 +
  N_INC * 16 +
  queries.length * 16 +
  N_CDT_PTS * 16 +
  N_CDT_CONS * 8;
const buf = Buffer.alloc(totalBytes);
let off = 0;
buf.write("SPDE", 0, 4, "ascii");
off += 4;
buf.writeUInt32LE(N_BULK, off); off += 4;
buf.writeUInt32LE(N_INC, off); off += 4;
buf.writeUInt32LE(queries.length, off); off += 4;
buf.writeUInt32LE(N_CDT_PTS, off); off += 4;
buf.writeUInt32LE(N_CDT_CONS, off); off += 4;

for (let i = 0; i < N_BULK; i++) {
  buf.writeDoubleLE(dtPts[i].x, off); off += 8;
  buf.writeDoubleLE(dtPts[i].y, off); off += 8;
}
for (let i = N_BULK; i < N_TOTAL; i++) {
  buf.writeDoubleLE(dtPts[i].x, off); off += 8;
  buf.writeDoubleLE(dtPts[i].y, off); off += 8;
}
for (let i = 0; i < queries.length; i++) {
  buf.writeDoubleLE(queries[i].x, off); off += 8;
  buf.writeDoubleLE(queries[i].y, off); off += 8;
}
for (let i = 0; i < N_CDT_PTS; i++) {
  buf.writeDoubleLE(cdtPts[i].x, off); off += 8;
  buf.writeDoubleLE(cdtPts[i].y, off); off += 8;
}
for (let i = 0; i < N_CDT_CONS; i++) {
  buf.writeUInt32LE(cdtCons[i][0], off); off += 4;
  buf.writeUInt32LE(cdtCons[i][1], off); off += 4;
}
if (off !== totalBytes) throw new Error(`Offset mismatch ${off} vs ${totalBytes}`);

fs.writeFileSync(OUT_PATH, buf);
console.log(
  `Wrote ${OUT_PATH}: ${totalBytes} bytes ` +
  `(bulk=${N_BULK}, inc=${N_INC}, dt_tris=${tris.length}, hull=${hull.length}, ` +
  `queries=${queries.length}, cdt_pts=${N_CDT_PTS}, cdt_cons=${N_CDT_CONS}, ` +
  `minOrient=${uniq.minAbsOrient.toFixed(4)}, minIncircle=${uniq.minAbsIncircle.toFixed(2)})`
);
