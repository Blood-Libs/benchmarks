#!/usr/bin/env node
// Deterministic fixture generator for 55-wkt-wkb benchmark (OGC Simple Features WKT).
// Emits 120 realistic WKT geometries separated by '\n' covering all 7 OGC types
// (Point, LineString, Polygon with interior holes, ISO MultiPoint, MultiLineString,
// MultiPolygon, GeometryCollection) in both XY and XYZ dimensions plus EMPTY cases.
//
// Parity invariant (Blood wkt_wkb vs Rust georust/wkt 0.15.0):
//   - All coordinates are exact dyadic fractions k / 8 (multiples of 0.125), so
//     IEEE-754 f64 representation is exact and round(v * 1000) == k * 125 has zero
//     halfway rounding ambiguity across parsers and targets.
//   - MultiPoint uses ISO parenthesized syntax `MULTIPOINT ((x y), ...)`.
//   - GeometryCollection Z carries explicit Z on the collection and its members so
//     dimension() is unambiguously XYZ in both libraries.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TOTAL_GEOMS = 120;

// Format k / 8 as an exact decimal literal (always exact in IEEE-754 f64).
function dyadic8(k) {
  const neg = k < 0;
  const abs = Math.abs(k);
  const whole = Math.floor(abs / 8);
  const rem = abs % 8;
  const fracTable = ["", ".125", ".25", ".375", ".5", ".625", ".75", ".875"];
  const sign = neg && (whole > 0 || rem > 0) ? "-" : "";
  return `${sign}${whole}${fracTable[rem]}`;
}

function coordXY(kx, ky) {
  return `${dyadic8(kx)} ${dyadic8(ky)}`;
}

function coordXYZ(kx, ky, kz) {
  return `${dyadic8(kx)} ${dyadic8(ky)} ${dyadic8(kz)}`;
}

function ringCoords(cx, cy, r, sides, isZ, baseZ, ccw) {
  const pts = [];
  for (let s = 0; s < sides; s++) {
    // Deterministic octagon/polygon offsets in 1/8 units (integer steps)
    const idx = ccw ? s : (sides - s) % sides;
    const angle = (2 * Math.PI * idx) / sides;
    const dx = Math.round(Math.cos(angle) * r);
    const dy = Math.round(Math.sin(angle) * r);
    const kx = cx + dx;
    const ky = cy + dy;
    const kz = baseZ + ((idx * 3) % 17);
    pts.push(isZ ? coordXYZ(kx, ky, kz) : coordXY(kx, ky));
  }
  pts.push(pts[0]); // close ring
  return `(${pts.join(", ")})`;
}

function makeLineCoords(i, count, isZ, offsetScale) {
  const pts = [];
  let kx = ((i * 53) % 1400) - 700;
  let ky = ((i * 37) % 700) - 350;
  let kz = 40 + ((i * 19) % 320);
  for (let k = 0; k < count; k++) {
    kx += ((k * 7 + i * 3 + offsetScale) % 19) - 8;
    ky += ((k * 11 + i * 5 + offsetScale) % 17) - 7;
    kz += ((k * 5 + i) % 9) - 4;
    pts.push(isZ ? coordXYZ(kx, ky, kz) : coordXY(kx, ky));
  }
  return `(${pts.join(", ")})`;
}

function makeGeom(i) {
  const isZ = i % 2 === 1;
  const dimHdr = isZ ? " Z" : "";
  const cx = ((i * 89) % 1200) - 600;
  const cy = ((i * 61) % 600) - 300;
  const cz = 80 + ((i * 23) % 400);

  // Include explicit EMPTY geometries periodically (indices 28 and 84)
  if (i === 28) {
    return "POINT EMPTY";
  }
  if (i === 85) {
    return "LINESTRING Z EMPTY";
  }

  switch (i % 7) {
    case 0: {
      // Point
      return isZ
        ? `POINT Z (${coordXYZ(cx, cy, cz)})`
        : `POINT (${coordXY(cx, cy)})`;
    }
    case 1: {
      // LineString (16..28 vertices)
      const n = 16 + (i % 13);
      return `LINESTRING${dimHdr} ${makeLineCoords(i, n, isZ, 1)}`;
    }
    case 2: {
      // Polygon with exterior ring + 1 or 2 interior hole rings
      const ext = ringCoords(cx, cy, 80, 12, isZ, cz, true);
      const hole1 = ringCoords(cx - 24, cy - 16, 16, 6, isZ, cz + 4, false);
      if (i % 4 === 2) {
        const hole2 = ringCoords(cx + 24, cy + 16, 14, 6, isZ, cz + 8, false);
        return `POLYGON${dimHdr} (${ext}, ${hole1}, ${hole2})`;
      }
      return `POLYGON${dimHdr} (${ext}, ${hole1})`;
    }
    case 3: {
      // ISO MultiPoint ((x y), ...) with 12..18 points
      const n = 12 + (i % 7);
      const members = [];
      for (let k = 0; k < n; k++) {
        const px = cx + ((k * 17 + i * 3) % 97) - 48;
        const py = cy + ((k * 23 + i * 5) % 83) - 41;
        const pz = cz + ((k * 11) % 45);
        members.push(isZ ? `(${coordXYZ(px, py, pz)})` : `(${coordXY(px, py)})`);
      }
      return `MULTIPOINT${dimHdr} (${members.join(", ")})`;
    }
    case 4: {
      // MultiLineString (3..4 lines x 8..12 vertices)
      const lineCount = 3 + (i % 2);
      const lines = [];
      for (let l = 0; l < lineCount; l++) {
        const verts = 8 + ((i + l) % 5);
        lines.push(makeLineCoords(i + l * 13, verts, isZ, l + 2));
      }
      return `MULTILINESTRING${dimHdr} (${lines.join(", ")})`;
    }
    case 5: {
      // MultiPolygon (2..3 polygons, first with an interior hole)
      const polyCount = 2 + (i % 2);
      const polys = [];
      for (let p = 0; p < polyCount; p++) {
        const ox = cx + p * 120;
        const oy = cy - p * 80;
        const oz = cz + p * 16;
        const ext = ringCoords(ox, oy, 48, 8, isZ, oz, true);
        if (p === 0) {
          const hole = ringCoords(ox, oy, 16, 5, isZ, oz + 2, false);
          polys.push(`(${ext}, ${hole})`);
        } else {
          polys.push(`(${ext})`);
        }
      }
      return `MULTIPOLYGON${dimHdr} (${polys.join(", ")})`;
    }
    default: {
      // GeometryCollection (Point + LineString + Polygon with matching dimension)
      const pt = isZ
        ? `POINT Z (${coordXYZ(cx, cy, cz)})`
        : `POINT (${coordXY(cx, cy)})`;
      const ls = `LINESTRING${dimHdr} ${makeLineCoords(i, 8, isZ, 5)}`;
      const ext = ringCoords(cx + 32, cy - 24, 32, 6, isZ, cz + 6, true);
      const hole = ringCoords(cx + 32, cy - 24, 10, 4, isZ, cz + 6, false);
      const poly = `POLYGON${dimHdr} (${ext}, ${hole})`;
      return `GEOMETRYCOLLECTION${dimHdr} (${pt}, ${ls}, ${poly})`;
    }
  }
}

const lines = [];
for (let i = 0; i < TOTAL_GEOMS; i++) {
  lines.push(makeGeom(i));
}

const bytes = Buffer.from(lines.join("\n") + "\n", "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, bytes);
console.log(
  `wrote ${outPath}: ${bytes.length} bytes (${TOTAL_GEOMS} WKT geometries)`
);
