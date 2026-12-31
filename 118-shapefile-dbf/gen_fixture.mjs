#!/usr/bin/env node
// Deterministic ESRI Shapefile benchmark fixture generator + independent FNV-1a oracle
// for _bench/118-shapefile-dbf/fixture.bin.
//
// Format: 4 concatenated length-prefixed (u32 LE) ESRI `.shp` files:
//   1. 500 PointZ shapes (ShapeType 11)
//   2. 150 multi-part PolyLine shapes (ShapeType 3, 2,400 vertices across 375 parts)
//   3. 120 Polygon shapes with CW outer rings + CCW holes (ShapeType 5, 2,820 vertices across 300 rings)
//   4. 80 MultiPointM shapes (ShapeType 28, 1,200 measured points)
//
// Zero Math.random(), zero timestamps -> bit-identical output across runs.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic xorshift64* PRNG (fixed seed)
let rngState = 0x9e3779b97f4a7c15n;
function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x ^= (x << 25n) & 0xffffffffffffffffn;
  x ^= x >> 27n;
  rngState = x & 0xffffffffffffffffn;
  return (rngState * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn;
}

// Exact dyadic coordinate in [lo, hi] (multiple of 1/1024, never -0.0)
function randDyadic(lo, hi) {
  const r = Number(nextU64() & 0xfffffn) / 1048576.0;
  const raw = lo + r * (hi - lo);
  const q = Math.round(raw * 1024.0) / 1024.0;
  return Object.is(q, -0) ? 0.0 : q;
}

function normZero(v) {
  return Object.is(v, -0) ? 0.0 : v;
}

function ringSignedArea(pts) {
  let acc = 0.0;
  for (let i = 0; i + 1 < pts.length; i++) {
    acc += (pts[i + 1][0] - pts[i][0]) * (pts[i + 1][1] + pts[i][1]);
  }
  return acc * 0.5;
}

function makeShpHeader(fileLengthWords, shapeType, bbox) {
  const buf = Buffer.alloc(100);
  buf.writeInt32BE(9994, 0);
  // bytes 4..24 unused zeros
  buf.writeInt32BE(fileLengthWords, 24);
  buf.writeInt32LE(1000, 28);
  buf.writeInt32LE(shapeType, 32);
  buf.writeDoubleLE(normZero(bbox.xmin), 36);
  buf.writeDoubleLE(normZero(bbox.ymin), 44);
  buf.writeDoubleLE(normZero(bbox.xmax), 52);
  buf.writeDoubleLE(normZero(bbox.ymax), 60);
  buf.writeDoubleLE(normZero(bbox.zmin), 68);
  buf.writeDoubleLE(normZero(bbox.zmax), 76);
  buf.writeDoubleLE(normZero(bbox.mmin), 84);
  buf.writeDoubleLE(normZero(bbox.mmax), 92);
  return buf;
}

function buildPointZFile(count) {
  const recs = [];
  let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
  let zmin = Infinity, zmax = -Infinity, mmin = Infinity, mmax = -Infinity;

  for (let i = 0; i < count; i++) {
    const x = randDyadic(-180.0, 180.0);
    const y = randDyadic(-85.0, 85.0);
    const z = randDyadic(-50.0, 4500.0);
    const m = randDyadic(0.0, 1000.0);
    if (x < xmin) xmin = x;
    if (y < ymin) ymin = y;
    if (x > xmax) xmax = x;
    if (y > ymax) ymax = y;
    if (z < zmin) zmin = z;
    if (z > zmax) zmax = z;
    if (m < mmin) mmin = m;
    if (m > mmax) mmax = m;

    const rec = Buffer.alloc(8 + 36);
    rec.writeInt32BE(i + 1, 0);
    rec.writeInt32BE(18, 4); // 36 bytes / 2
    rec.writeInt32LE(11, 8); // PointZ
    rec.writeDoubleLE(x, 12);
    rec.writeDoubleLE(y, 20);
    rec.writeDoubleLE(z, 28);
    rec.writeDoubleLE(m, 36);
    recs.push(rec);
  }

  const bodyLen = recs.reduce((s, b) => s + b.length, 0);
  const hdr = makeShpHeader((100 + bodyLen) / 2, 11, {
    xmin, ymin, xmax, ymax, zmin, zmax, mmin, mmax,
  });
  return Buffer.concat([hdr, ...recs]);
}

function buildPolyLineFile(count) {
  const recs = [];
  let gxmin = Infinity, gymin = Infinity, gxmax = -Infinity, gymax = -Infinity;

  for (let i = 0; i < count; i++) {
    // Alternating 2 parts (9+7 = 16 verts) and 3 parts (6+5+5 = 16 verts) => 150 * 16 = 2,400 verts
    const partLens = i % 2 === 0 ? [9, 7] : [6, 5, 5];
    const numParts = partLens.length;
    const parts = [];
    const pts = [];
    let off = 0;
    let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;

    const baseX = randDyadic(-120.0, 120.0);
    const baseY = randDyadic(-60.0, 60.0);

    for (let p = 0; p < numParts; p++) {
      parts.push(off);
      let cx = normZero(baseX + p * 2.5);
      let cy = normZero(baseY - p * 1.25);
      for (let v = 0; v < partLens[p]; v++) {
        cx = normZero(Math.round((cx + randDyadic(-0.75, 1.25)) * 1024.0) / 1024.0);
        cy = normZero(Math.round((cy + randDyadic(-0.75, 1.25)) * 1024.0) / 1024.0);
        pts.push([cx, cy]);
        if (cx < xmin) xmin = cx;
        if (cy < ymin) ymin = cy;
        if (cx > xmax) xmax = cx;
        if (cy > ymax) ymax = cy;
      }
      off += partLens[p];
    }

    if (xmin < gxmin) gxmin = xmin;
    if (ymin < gymin) gymin = ymin;
    if (xmax > gxmax) gxmax = xmax;
    if (ymax > gymax) gymax = ymax;

    const numPoints = pts.length;
    const contentLen = 4 + 32 + 4 + 4 + 4 * numParts + 16 * numPoints;
    const rec = Buffer.alloc(8 + contentLen);
    rec.writeInt32BE(i + 1, 0);
    rec.writeInt32BE(contentLen / 2, 4);
    let pos = 8;
    rec.writeInt32LE(3, pos); pos += 4;
    rec.writeDoubleLE(xmin, pos); pos += 8;
    rec.writeDoubleLE(ymin, pos); pos += 8;
    rec.writeDoubleLE(xmax, pos); pos += 8;
    rec.writeDoubleLE(ymax, pos); pos += 8;
    rec.writeInt32LE(numParts, pos); pos += 4;
    rec.writeInt32LE(numPoints, pos); pos += 4;
    for (const pi of parts) {
      rec.writeInt32LE(pi, pos); pos += 4;
    }
    for (const [x, y] of pts) {
      rec.writeDoubleLE(x, pos); pos += 8;
      rec.writeDoubleLE(y, pos); pos += 8;
    }
    recs.push(rec);
  }

  const bodyLen = recs.reduce((s, b) => s + b.length, 0);
  const hdr = makeShpHeader((100 + bodyLen) / 2, 3, {
    xmin: gxmin, ymin: gymin, xmax: gxmax, ymax: gymax,
    zmin: 0.0, zmax: 0.0, mmin: 0.0, mmax: 0.0,
  });
  return Buffer.concat([hdr, ...recs]);
}

function makeCircleRing(cx, cy, rx, ry, sides, clockwise) {
  const pts = [];
  for (let k = 0; k < sides; k++) {
    // Clockwise in Cartesian (y up) decreases angle; CCW increases angle
    const angle = (clockwise ? -1 : 1) * (2.0 * Math.PI * k) / sides;
    const jitter = 1.0 + 0.08 * Math.sin(k * 3.0);
    const x = normZero(Math.round((cx + rx * jitter * Math.cos(angle)) * 1024.0) / 1024.0);
    const y = normZero(Math.round((cy + ry * jitter * Math.sin(angle)) * 1024.0) / 1024.0);
    pts.push([x, y]);
  }
  pts.push([pts[0][0], pts[0][1]]); // closed ring
  const area = ringSignedArea(pts);
  if (clockwise && area <= 0.0) {
    throw new Error(`Expected CW outer ring area > 0, got ${area}`);
  }
  if (!clockwise && area >= 0.0) {
    throw new Error(`Expected CCW inner hole area < 0, got ${area}`);
  }
  return pts;
}

function buildPolygonFile(count) {
  const recs = [];
  let gxmin = Infinity, gymin = Infinity, gxmax = -Infinity, gymax = -Infinity;

  for (let i = 0; i < count; i++) {
    const cx = randDyadic(-150.0, 150.0);
    const cy = randDyadic(-70.0, 70.0);
    const rx = randDyadic(4.0, 9.0);
    const ry = randDyadic(4.0, 9.0);

    const rings = [];
    // Outer ring (12 sides => 13 closed vertices, strictly CW)
    rings.push(makeCircleRing(cx, cy, rx, ry, 12, true));
    if (i % 2 === 0) {
      // 1 inner hole (8 sides => 9 closed vertices, strictly CCW) => 22 verts
      rings.push(makeCircleRing(cx, cy, rx * 0.4, ry * 0.4, 8, false));
    } else {
      // 2 inner holes (5 sides => 6 closed vertices each, strictly CCW) => 25 verts
      rings.push(makeCircleRing(cx - rx * 0.35, cy, rx * 0.2, ry * 0.25, 5, false));
      rings.push(makeCircleRing(cx + rx * 0.35, cy, rx * 0.2, ry * 0.25, 5, false));
    }
    // 60 * 22 + 60 * 25 = 2,820 vertices across 300 rings

    const parts = [];
    const pts = [];
    let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
    for (const ring of rings) {
      parts.push(pts.length);
      for (const [x, y] of ring) {
        pts.push([x, y]);
        if (x < xmin) xmin = x;
        if (y < ymin) ymin = y;
        if (x > xmax) xmax = x;
        if (y > ymax) ymax = y;
      }
    }

    if (xmin < gxmin) gxmin = xmin;
    if (ymin < gymin) gymin = ymin;
    if (xmax > gxmax) gxmax = xmax;
    if (ymax > gymax) gymax = ymax;

    const numParts = parts.length;
    const numPoints = pts.length;
    const contentLen = 4 + 32 + 4 + 4 + 4 * numParts + 16 * numPoints;
    const rec = Buffer.alloc(8 + contentLen);
    rec.writeInt32BE(i + 1, 0);
    rec.writeInt32BE(contentLen / 2, 4);
    let pos = 8;
    rec.writeInt32LE(5, pos); pos += 4;
    rec.writeDoubleLE(xmin, pos); pos += 8;
    rec.writeDoubleLE(ymin, pos); pos += 8;
    rec.writeDoubleLE(xmax, pos); pos += 8;
    rec.writeDoubleLE(ymax, pos); pos += 8;
    rec.writeInt32LE(numParts, pos); pos += 4;
    rec.writeInt32LE(numPoints, pos); pos += 4;
    for (const pi of parts) {
      rec.writeInt32LE(pi, pos); pos += 4;
    }
    for (const [x, y] of pts) {
      rec.writeDoubleLE(x, pos); pos += 8;
      rec.writeDoubleLE(y, pos); pos += 8;
    }
    recs.push(rec);
  }

  const bodyLen = recs.reduce((s, b) => s + b.length, 0);
  const hdr = makeShpHeader((100 + bodyLen) / 2, 5, {
    xmin: gxmin, ymin: gymin, xmax: gxmax, ymax: gymax,
    zmin: 0.0, zmax: 0.0, mmin: 0.0, mmax: 0.0,
  });
  return Buffer.concat([hdr, ...recs]);
}

function buildMultiPointMFile(count) {
  const recs = [];
  let gxmin = Infinity, gymin = Infinity, gxmax = -Infinity, gymax = -Infinity;
  let gmmin = Infinity, gmmax = -Infinity;

  for (let i = 0; i < count; i++) {
    // 12, 14, 16, 18 points cycling => average 15 => 80 * 15 = 1,200 points
    const numPoints = 12 + (i % 4) * 2;
    const pts = [];
    let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
    let mmin = Infinity, mmax = -Infinity;

    const baseX = randDyadic(-170.0, 170.0);
    const baseY = randDyadic(-80.0, 80.0);

    for (let k = 0; k < numPoints; k++) {
      const x = normZero(Math.round((baseX + randDyadic(-5.0, 5.0)) * 1024.0) / 1024.0);
      const y = normZero(Math.round((baseY + randDyadic(-5.0, 5.0)) * 1024.0) / 1024.0);
      const m = randDyadic(0.0, 2000.0);
      pts.push([x, y, m]);
      if (x < xmin) xmin = x;
      if (y < ymin) ymin = y;
      if (x > xmax) xmax = x;
      if (y > ymax) ymax = y;
      if (m < mmin) mmin = m;
      if (m > mmax) mmax = m;
    }

    if (xmin < gxmin) gxmin = xmin;
    if (ymin < gymin) gymin = ymin;
    if (xmax > gxmax) gxmax = xmax;
    if (ymax > gymax) gymax = ymax;
    if (mmin < gmmin) gmmin = mmin;
    if (mmax > gmmax) gmmax = mmax;

    const contentLen = 4 + 32 + 4 + 16 * numPoints + 16 + 8 * numPoints;
    const rec = Buffer.alloc(8 + contentLen);
    rec.writeInt32BE(i + 1, 0);
    rec.writeInt32BE(contentLen / 2, 4);
    let pos = 8;
    rec.writeInt32LE(28, pos); pos += 4;
    rec.writeDoubleLE(xmin, pos); pos += 8;
    rec.writeDoubleLE(ymin, pos); pos += 8;
    rec.writeDoubleLE(xmax, pos); pos += 8;
    rec.writeDoubleLE(ymax, pos); pos += 8;
    rec.writeInt32LE(numPoints, pos); pos += 4;
    for (const [x, y] of pts) {
      rec.writeDoubleLE(x, pos); pos += 8;
      rec.writeDoubleLE(y, pos); pos += 8;
    }
    rec.writeDoubleLE(mmin, pos); pos += 8;
    rec.writeDoubleLE(mmax, pos); pos += 8;
    for (const [, , m] of pts) {
      rec.writeDoubleLE(m, pos); pos += 8;
    }
    recs.push(rec);
  }

  const bodyLen = recs.reduce((s, b) => s + b.length, 0);
  const hdr = makeShpHeader((100 + bodyLen) / 2, 28, {
    xmin: gxmin, ymin: gymin, xmax: gxmax, ymax: gymax,
    zmin: 0.0, zmax: 0.0, mmin: gmmin, mmax: gmmax,
  });
  return Buffer.concat([hdr, ...recs]);
}

function wrapLengthPrefixed(files) {
  const chunks = [];
  for (const f of files) {
    const lp = Buffer.alloc(4);
    lp.writeUInt32LE(f.length, 0);
    chunks.push(lp, f);
  }
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Independent Node.js FNV-1a oracle (mirrors blood/kernel.blood & rust/src/kernel.rs)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

const f64Tmp = Buffer.alloc(8);
function f64Bits(v) {
  f64Tmp.writeDoubleLE(v, 0);
  return f64Tmp.readBigUInt64LE(0);
}

function oracleOneCall(buf) {
  let h = FNV_OFFSET;
  let pos = 0;
  let fileCount = 0n;
  while (pos < buf.length) {
    const len = buf.readUInt32LE(pos);
    pos += 4;
    const shp = buf.subarray(pos, pos + len);
    pos += len;

    const fileCode = shp.readInt32BE(0);
    if (fileCode !== 9994) throw new Error("bad file code");
    const fileLenWords = shp.readInt32BE(24);
    const shapeType = shp.readInt32LE(32);
    h = mix(h, BigInt(shapeType));
    h = mix(h, BigInt(fileLenWords));
    for (let k = 0; k < 8; k++) {
      h = mix(h, shp.readBigUInt64LE(36 + k * 8));
    }

    let rpos = 100;
    const fend = fileLenWords * 2;
    let shapeCount = 0n;
    while (rpos < fend) {
      const contentWords = shp.readInt32BE(rpos + 4);
      const clen = contentWords * 2;
      const c = shp.subarray(rpos + 8, rpos + 8 + clen);
      rpos += 8 + clen;

      const st = c.readInt32LE(0);
      if (st === 11) {
        // PointZ
        h = mix(h, 11n);
        h = mix(h, c.readBigUInt64LE(4));
        h = mix(h, c.readBigUInt64LE(12));
        h = mix(h, c.readBigUInt64LE(20));
        h = mix(h, c.readBigUInt64LE(28));
      } else if (st === 3) {
        // PolyLine
        h = mix(h, 3n);
        for (let b = 0; b < 4; b++) h = mix(h, c.readBigUInt64LE(4 + b * 8));
        const nparts = c.readInt32LE(36);
        const npts = c.readInt32LE(40);
        h = mix(h, BigInt(nparts));
        h = mix(h, BigInt(npts));
        const parts = [];
        for (let p = 0; p < nparts; p++) parts.push(c.readInt32LE(44 + p * 4));
        const xyOff = 44 + nparts * 4;
        for (let p = 0; p < nparts; p++) {
          const s = parts[p];
          const e = p + 1 < nparts ? parts[p + 1] : npts;
          h = mix(h, BigInt(e - s));
          for (let i = s; i < e; i++) {
            h = mix(h, c.readBigUInt64LE(xyOff + i * 16));
            h = mix(h, c.readBigUInt64LE(xyOff + i * 16 + 8));
          }
        }
      } else if (st === 5) {
        // Polygon
        h = mix(h, 5n);
        for (let b = 0; b < 4; b++) h = mix(h, c.readBigUInt64LE(4 + b * 8));
        const nparts = c.readInt32LE(36);
        const npts = c.readInt32LE(40);
        h = mix(h, BigInt(nparts));
        h = mix(h, BigInt(npts));
        const parts = [];
        for (let p = 0; p < nparts; p++) parts.push(c.readInt32LE(44 + p * 4));
        const xyOff = 44 + nparts * 4;
        for (let p = 0; p < nparts; p++) {
          const s = parts[p];
          const e = p + 1 < nparts ? parts[p + 1] : npts;
          const ring = [];
          for (let i = s; i < e; i++) {
            ring.push([c.readDoubleLE(xyOff + i * 16), c.readDoubleLE(xyOff + i * 16 + 8)]);
          }
          const area = ringSignedArea(ring);
          const tag = area >= 0.0 ? 1n : 2n;
          h = mix(h, tag);
          h = mix(h, BigInt(e - s));
          for (let i = s; i < e; i++) {
            h = mix(h, c.readBigUInt64LE(xyOff + i * 16));
            h = mix(h, c.readBigUInt64LE(xyOff + i * 16 + 8));
          }
        }
      } else if (st === 28) {
        // MultiPointM
        h = mix(h, 28n);
        for (let b = 0; b < 4; b++) h = mix(h, c.readBigUInt64LE(4 + b * 8));
        const npts = c.readInt32LE(36);
        const xyOff = 40;
        const mRangeOff = xyOff + npts * 16;
        h = mix(h, c.readBigUInt64LE(mRangeOff));
        h = mix(h, c.readBigUInt64LE(mRangeOff + 8));
        h = mix(h, BigInt(npts));
        const mValsOff = mRangeOff + 16;
        for (let i = 0; i < npts; i++) {
          h = mix(h, c.readBigUInt64LE(xyOff + i * 16));
          h = mix(h, c.readBigUInt64LE(xyOff + i * 16 + 8));
          h = mix(h, c.readBigUInt64LE(mValsOff + i * 8));
        }
      } else {
        throw new Error(`unexpected shape type ${st}`);
      }
      shapeCount += 1n;
    }
    h = mix(h, shapeCount);
    fileCount += 1n;
  }
  return mix(h, fileCount);
}

const f1 = buildPointZFile(500);
const f2 = buildPolyLineFile(150);
const f3 = buildPolygonFile(120);
const f4 = buildMultiPointMFile(80);
const fixture = wrapLengthPrefixed([f1, f2, f3, f4]);

fs.writeFileSync(OUT_PATH, fixture);
const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const oracleHash = oracleOneCall(fixture);

console.log(
  `generated ${OUT_PATH}: ${fixture.length} bytes ` +
  `(PointZ=${f1.length}, PolyLine=${f2.length}, Polygon=${f3.length}, MultiPointM=${f4.length})`
);
console.log(`SHA256=${sha256}`);
console.log(`ORACLE_FNV1A=0x${oracleHash.toString(16).padStart(16, "0")} (${oracleHash.toString(10)})`);
