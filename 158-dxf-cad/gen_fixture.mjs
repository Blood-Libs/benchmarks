#!/usr/bin/env node
// Deterministic generator + independent JS FNV-1a oracle for 158-dxf-cad/fixture.bin.
// Generates a realistic AutoCAD R2000 (AC1015) ASCII DXF architectural/mechanical drawing
// (~210 KiB) with HEADER, 12 named LAYERS, and 1,200 CAD entities (400 LINE, 200 CIRCLE,
// 180 ARC, 150 LWPOLYLINE [4..8 vertices with bulge/widths], 120 3DFACE, 80 TEXT, 70 POINT).
// All floating-point coordinates are exact dyadic fractions (k * 0.125) so IEEE-754 f64::to_bits()
// is 100% bit-for-bit identical across Blood, Rust `dxf 0.6.2`, and JavaScript.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// Deterministic xorshift32 PRNG (no Math.random(), no Date/time)
let rngState = 0x5eed0158 >>> 0;
function nextU32() {
  let x = rngState;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}
function nextRange(max) {
  return nextU32() % max;
}
function nextSignedDyadic(maxAbsEighths) {
  const span = maxAbsEighths * 2 + 1;
  const k = (nextU32() % span) - maxAbsEighths;
  return k * 0.125;
}
function nextPosDyadic(minEighths, maxEighths) {
  const k = minEighths + (nextU32() % (maxEighths - minEighths + 1));
  return k * 0.125;
}

function fmtF64(v) {
  if (Object.is(v, -0) || v === 0) return "0.0";
  const s = Number.isInteger(v) ? `${v}.0` : String(v);
  return s;
}

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);
function f64ToBits(v) {
  f64View.setFloat64(0, v, true);
  return f64View.getBigUint64(0, true);
}
function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, str) {
  const bytes = Buffer.from(str, "utf8");
  h = mix(h, BigInt(bytes.length));
  for (let i = 0; i < bytes.length; i++) {
    h = mix(h, BigInt(bytes[i]));
  }
  return h;
}
function foldF64(h, v) {
  return mix(h, f64ToBits(v));
}
function foldPoint(h, p) {
  h = foldF64(h, p.x);
  h = foldF64(h, p.y);
  h = foldF64(h, p.z);
  return h;
}

const lines = [];
function pair(code, val) {
  const cs = String(code).padStart(3, " ");
  lines.push(cs, String(val));
}
function pairF(code, v) {
  pair(code, fmtF64(v));
}

let handleCounter = 0x100;
function nextHandle() {
  const h = handleCounter.toString(16).toUpperCase();
  handleCounter += 1;
  return h;
}

// 1. HEADER
const header = {
  version: "AC1015",
  versionRank: 4n,
  insbase: { x: 0.0, y: 0.0, z: 0.0 },
  extmin: { x: -128.5, y: -96.25, z: -12.0 },
  extmax: { x: 512.75, y: 384.5, z: 48.25 },
  clayer: "WALLS",
};

pair(0, "SECTION");
pair(2, "HEADER");
pair(9, "$ACADVER");
pair(1, header.version);
pair(9, "$INSBASE");
pairF(10, header.insbase.x);
pairF(20, header.insbase.y);
pairF(30, header.insbase.z);
pair(9, "$EXTMIN");
pairF(10, header.extmin.x);
pairF(20, header.extmin.y);
pairF(30, header.extmin.z);
pair(9, "$EXTMAX");
pairF(10, header.extmax.x);
pairF(20, header.extmax.y);
pairF(30, header.extmax.z);
pair(9, "$CLAYER");
pair(8, header.clayer);
pair(0, "ENDSEC");

// 2. TABLES (12 named LAYERs)
const LAYERS = [
  { name: "0",         color: 7,  isOn: true,  ltype: "CONTINUOUS" },
  { name: "WALLS",     color: 1,  isOn: true,  ltype: "CONTINUOUS" },
  { name: "DOORS",     color: 2,  isOn: true,  ltype: "CONTINUOUS" },
  { name: "WINDOWS",   color: 3,  isOn: true,  ltype: "CONTINUOUS" },
  { name: "HVAC",      color: 4,  isOn: true,  ltype: "CONTINUOUS" },
  { name: "ELECTRIC",  color: 5,  isOn: true,  ltype: "CONTINUOUS" },
  { name: "PLUMBING",  color: 6,  isOn: true,  ltype: "CONTINUOUS" },
  { name: "STRUCT",    color: 7,  isOn: true,  ltype: "CONTINUOUS" },
  { name: "FURNITURE", color: 8,  isOn: false, ltype: "CONTINUOUS" },
  { name: "DIMS",      color: 9,  isOn: true,  ltype: "CONTINUOUS" },
  { name: "AXIS",      color: 10, isOn: true,  ltype: "CONTINUOUS" },
  { name: "ANNOT",     color: 11, isOn: true,  ltype: "CONTINUOUS" },
];

pair(0, "SECTION");
pair(2, "TABLES");
pair(0, "TABLE");
pair(2, "LAYER");
pair(5, nextHandle());
pair(100, "AcDbSymbolTable");
pair(70, LAYERS.length);
for (const ly of LAYERS) {
  pair(0, "LAYER");
  pair(5, nextHandle());
  pair(100, "AcDbSymbolTableRecord");
  pair(100, "AcDbLayerTableRecord");
  pair(2, ly.name);
  pair(70, 0);
  pair(62, ly.isOn ? ly.color : -ly.color);
  pair(6, ly.ltype);
}
pair(0, "ENDTAB");
pair(0, "ENDSEC");

// 3. ENTITIES (1,200 CAD entities)
const entities = [];

function pickLayer() {
  return LAYERS[1 + nextRange(LAYERS.length - 1)].name;
}
function pickColor(idx) {
  // Mix BYLAYER (0 in color.index()) and concrete ACI colors 1..=15
  if ((idx & 3) === 0) return 0; // BYLAYER (omitted)
  return 1 + (idx % 15);
}

pair(0, "SECTION");
pair(2, "ENTITIES");

// 400 LINE
for (let i = 0; i < 400; i++) {
  const layer = pickLayer();
  const color = pickColor(i);
  const p1 = { x: nextSignedDyadic(1600), y: nextSignedDyadic(1200), z: nextSignedDyadic(64) };
  const p2 = { x: nextSignedDyadic(1600), y: nextSignedDyadic(1200), z: nextSignedDyadic(64) };
  pair(0, "LINE");
  pair(5, nextHandle());
  pair(100, "AcDbEntity");
  pair(8, layer);
  if (color > 0) pair(62, color);
  pair(100, "AcDbLine");
  pairF(10, p1.x); pairF(20, p1.y); pairF(30, p1.z);
  pairF(11, p2.x); pairF(21, p2.y); pairF(31, p2.z);
  entities.push({ tag: 1n, layer, color, p1, p2 });
}

// 200 CIRCLE
for (let i = 0; i < 200; i++) {
  const layer = pickLayer();
  const color = pickColor(i + 1);
  const center = { x: nextSignedDyadic(1600), y: nextSignedDyadic(1200), z: nextSignedDyadic(32) };
  const radius = nextPosDyadic(2, 320);
  pair(0, "CIRCLE");
  pair(5, nextHandle());
  pair(100, "AcDbEntity");
  pair(8, layer);
  if (color > 0) pair(62, color);
  pair(100, "AcDbCircle");
  pairF(10, center.x); pairF(20, center.y); pairF(30, center.z);
  pairF(40, radius);
  entities.push({ tag: 2n, layer, color, center, radius });
}

// 180 ARC
for (let i = 0; i < 180; i++) {
  const layer = pickLayer();
  const color = pickColor(i + 2);
  const center = { x: nextSignedDyadic(1600), y: nextSignedDyadic(1200), z: nextSignedDyadic(32) };
  const radius = nextPosDyadic(4, 240);
  const startAngle = nextRange(180) * 1.0;
  const endAngle = startAngle + 15.0 + nextRange(160) * 1.0;
  pair(0, "ARC");
  pair(5, nextHandle());
  pair(100, "AcDbEntity");
  pair(8, layer);
  if (color > 0) pair(62, color);
  pair(100, "AcDbCircle");
  pairF(10, center.x); pairF(20, center.y); pairF(30, center.z);
  pairF(40, radius);
  pair(100, "AcDbArc");
  pairF(50, startAngle);
  pairF(51, endAngle);
  entities.push({ tag: 3n, layer, color, center, radius, startAngle, endAngle });
}

// 150 LWPOLYLINE (4..8 vertices with bulge and optional widths)
for (let i = 0; i < 150; i++) {
  const layer = pickLayer();
  const color = pickColor(i + 3);
  const flags = (i & 1) === 0 ? 1 : 0;
  const vcount = 4 + nextRange(5); // 4..8 vertices
  const vertices = [];
  pair(0, "LWPOLYLINE");
  pair(5, nextHandle());
  pair(100, "AcDbEntity");
  pair(8, layer);
  if (color > 0) pair(62, color);
  pair(100, "AcDbPolyline");
  pair(90, vcount);
  pair(70, flags);
  for (let k = 0; k < vcount; k++) {
    const x = nextSignedDyadic(1600);
    const y = nextSignedDyadic(1200);
    const sw = (k === 0 && (i & 3) === 0) ? 0.25 : 0.0;
    const ew = (k === 0 && (i & 3) === 0) ? 0.25 : 0.0;
    const bulge = (k & 1) === 1 ? ((nextRange(9) - 4) * 0.125) : 0.0;
    pairF(10, x);
    pairF(20, y);
    if (sw !== 0.0) pairF(40, sw);
    if (ew !== 0.0) pairF(41, ew);
    if (bulge !== 0.0) pairF(42, bulge);
    vertices.push({ x, y, sw, ew, bulge });
  }
  entities.push({ tag: 4n, layer, color, flags, vertices });
}

// 120 3DFACE
for (let i = 0; i < 120; i++) {
  const layer = pickLayer();
  const color = pickColor(i);
  const x0 = nextSignedDyadic(1200);
  const y0 = nextSignedDyadic(900);
  const z0 = nextSignedDyadic(64);
  const dx = nextPosDyadic(8, 120);
  const dy = nextPosDyadic(8, 120);
  const dz = nextSignedDyadic(32);
  const p1 = { x: x0, y: y0, z: z0 };
  const p2 = { x: x0 + dx, y: y0, z: z0 };
  const p3 = { x: x0 + dx, y: y0 + dy, z: z0 + dz };
  const p4 = { x: x0, y: y0 + dy, z: z0 + dz };
  const edgeFlags = nextRange(16);
  pair(0, "3DFACE");
  pair(5, nextHandle());
  pair(100, "AcDbEntity");
  pair(8, layer);
  if (color > 0) pair(62, color);
  pair(100, "AcDbFace");
  pairF(10, p1.x); pairF(20, p1.y); pairF(30, p1.z);
  pairF(11, p2.x); pairF(21, p2.y); pairF(31, p2.z);
  pairF(12, p3.x); pairF(22, p3.y); pairF(32, p3.z);
  pairF(13, p4.x); pairF(23, p4.y); pairF(33, p4.z);
  if (edgeFlags !== 0) pair(70, edgeFlags);
  entities.push({ tag: 5n, layer, color, p1, p2, p3, p4, edgeFlags });
}

// 80 TEXT
const TEXT_PREFIXES = ["RM", "AHU", "PNL", "COL", "EL", "DR", "WIN", "GRID"];
for (let i = 0; i < 80; i++) {
  const layer = pickLayer();
  const color = pickColor(i + 1);
  const loc = { x: nextSignedDyadic(1600), y: nextSignedDyadic(1200), z: 0.0 };
  const height = nextPosDyadic(8, 40);
  const rotation = (nextRange(8) * 45) * 1.0;
  const value = `${TEXT_PREFIXES[i % TEXT_PREFIXES.length]}-${100 + i} SEC-${1 + (i % 6)}`;
  pair(0, "TEXT");
  pair(5, nextHandle());
  pair(100, "AcDbEntity");
  pair(8, layer);
  if (color > 0) pair(62, color);
  pair(100, "AcDbText");
  pairF(10, loc.x); pairF(20, loc.y); pairF(30, loc.z);
  pairF(40, height);
  pair(1, value);
  if (rotation !== 0.0) pairF(50, rotation);
  pair(100, "AcDbText");
  entities.push({ tag: 6n, layer, color, loc, height, rotation, value });
}

// 70 POINT
for (let i = 0; i < 70; i++) {
  const layer = pickLayer();
  const color = pickColor(i + 2);
  const loc = { x: nextSignedDyadic(1600), y: nextSignedDyadic(1200), z: nextSignedDyadic(64) };
  const angle = (nextRange(12) * 30) * 1.0;
  pair(0, "POINT");
  pair(5, nextHandle());
  pair(100, "AcDbEntity");
  pair(8, layer);
  if (color > 0) pair(62, color);
  pair(100, "AcDbPoint");
  pairF(10, loc.x); pairF(20, loc.y); pairF(30, loc.z);
  if (angle !== 0.0) pairF(50, angle);
  entities.push({ tag: 7n, layer, color, loc, angle });
}

pair(0, "ENDSEC");
pair(0, "EOF");

const payload = Buffer.from(lines.join("\r\n") + "\r\n", "utf8");
writeFileSync(OUT_PATH, payload);

// Independent JS oracle checksum matching blood/kernel.blood and rust/src/kernel.rs
let h = FNV_OFFSET;
h = mix(h, 0x10n);
h = mix(h, header.versionRank);
h = foldPoint(h, header.insbase);
h = foldPoint(h, header.extmin);
h = foldPoint(h, header.extmax);
h = foldBytes(h, header.clayer);

h = mix(h, 0x20n);
h = mix(h, BigInt(LAYERS.length));
for (const ly of LAYERS) {
  h = foldBytes(h, ly.name);
  h = mix(h, BigInt(ly.color));
  h = mix(h, ly.isOn ? 1n : 0n);
  h = foldBytes(h, ly.ltype);
}

h = mix(h, 0x30n);
h = mix(h, BigInt(entities.length));
for (const e of entities) {
  h = foldBytes(h, e.layer);
  h = mix(h, BigInt(e.color));
  h = mix(h, e.tag);
  if (e.tag === 1n) {
    h = foldPoint(h, e.p1);
    h = foldPoint(h, e.p2);
  } else if (e.tag === 2n) {
    h = foldPoint(h, e.center);
    h = foldF64(h, e.radius);
  } else if (e.tag === 3n) {
    h = foldPoint(h, e.center);
    h = foldF64(h, e.radius);
    h = foldF64(h, e.startAngle);
    h = foldF64(h, e.endAngle);
  } else if (e.tag === 4n) {
    h = mix(h, BigInt(e.flags >>> 0));
    h = mix(h, BigInt(e.vertices.length));
    for (const v of e.vertices) {
      h = foldF64(h, v.x);
      h = foldF64(h, v.y);
      h = foldF64(h, v.sw);
      h = foldF64(h, v.ew);
      h = foldF64(h, v.bulge);
    }
  } else if (e.tag === 5n) {
    h = foldPoint(h, e.p1);
    h = foldPoint(h, e.p2);
    h = foldPoint(h, e.p3);
    h = foldPoint(h, e.p4);
    h = mix(h, BigInt(e.edgeFlags >>> 0));
  } else if (e.tag === 6n) {
    h = foldPoint(h, e.loc);
    h = foldF64(h, e.height);
    h = foldF64(h, e.rotation);
    h = foldBytes(h, e.value);
  } else if (e.tag === 7n) {
    h = foldPoint(h, e.loc);
    h = foldF64(h, e.angle);
  }
}
h = mix(h, BigInt(LAYERS.length));
h = mix(h, BigInt(entities.length));
if (h === REJECTED) h ^= 1n;

const sha256 = createHash("sha256").update(payload).digest("hex");
console.log(`wrote ${OUT_PATH}`);
console.log(`size=${payload.length} bytes (${(payload.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256=${sha256}`);
console.log(`layers=${LAYERS.length} entities=${entities.length}`);
console.log(`oracle_checksum_hex=0x${h.toString(16).padStart(16, "0")}`);
console.log(`oracle_checksum_dec=${h.toString(10)}`);
