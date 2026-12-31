#!/usr/bin/env node
// Deterministic Binary STL mesh stream benchmark fixture generator for 88-stl-obj-gcode.
// Binary format:
//   [magic: 4 bytes = "STLB"]
//   [n_meshes: u32 LE]
//   repeated n_meshes times:
//     [mesh_len: u32 LE]
//     [binary_stl_bytes: mesh_len]   (80-byte header + u32 LE tri_count + tri_count * 50 bytes)
// Generates procedural watertight 3D solids (UV-spheres, tori, prisms, stepped cones) using
// exact finite IEEE-754 f32 coordinates (no -0.0, no NaN/Inf). Several meshes intentionally start
// their 80-byte binary header with "solid " to exercise the classic Binary-vs-ASCII STL trap.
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

const rng = mulberry32(0x88571001);
const cleanF32 = (v) => {
  const f = Math.fround(v);
  return Object.is(f, -0) || f === 0 ? 0 : f;
};

function makeTri(a, b, c) {
  const v0 = [cleanF32(a[0]), cleanF32(a[1]), cleanF32(a[2])];
  const v1 = [cleanF32(b[0]), cleanF32(b[1]), cleanF32(b[2])];
  const v2 = [cleanF32(c[0]), cleanF32(c[1]), cleanF32(c[2])];
  const ux = v1[0] - v0[0], uy = v1[1] - v0[1], uz = v1[2] - v0[2];
  const vx = v2[0] - v0[0], vy = v2[1] - v0[1], vz = v2[2] - v0[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-9) {
    nx /= len;
    ny /= len;
    nz /= len;
  } else {
    nx = 0; ny = 0; nz = 1;
  }
  return {
    n: [cleanF32(nx), cleanF32(ny), cleanF32(nz)],
    v0,
    v1,
    v2,
  };
}

function buildUvSphere(cx, cy, cz, r, stacks, slices) {
  const tris = [];
  const pt = (st, sl) => {
    const phi = (Math.PI * st) / stacks;
    const theta = (2 * Math.PI * sl) / slices;
    return [
      cx + r * Math.sin(phi) * Math.cos(theta),
      cy + r * Math.sin(phi) * Math.sin(theta),
      cz + r * Math.cos(phi),
    ];
  };
  for (let st = 0; st < stacks; st++) {
    for (let sl = 0; sl < slices; sl++) {
      const sl1 = (sl + 1) % slices;
      const p00 = pt(st, sl);
      const p10 = pt(st + 1, sl);
      const p11 = pt(st + 1, sl1);
      const p01 = pt(st, sl1);
      if (st > 0) tris.push(makeTri(p00, p10, p01));
      if (st + 1 < stacks) tris.push(makeTri(p01, p10, p11));
    }
  }
  return tris;
}

function buildTorus(cx, cy, cz, R, r, majSegs, minSegs) {
  const tris = [];
  const pt = (i, j) => {
    const u = (2 * Math.PI * i) / majSegs;
    const v = (2 * Math.PI * j) / minSegs;
    const ring = R + r * Math.cos(v);
    return [
      cx + ring * Math.cos(u),
      cy + ring * Math.sin(u),
      cz + r * Math.sin(v),
    ];
  };
  for (let i = 0; i < majSegs; i++) {
    const i1 = (i + 1) % majSegs;
    for (let j = 0; j < minSegs; j++) {
      const j1 = (j + 1) % minSegs;
      const p00 = pt(i, j);
      const p10 = pt(i1, j);
      const p11 = pt(i1, j1);
      const p01 = pt(i, j1);
      tris.push(makeTri(p00, p10, p11));
      tris.push(makeTri(p00, p11, p01));
    }
  }
  return tris;
}

function buildCylinder(cx, cy, cz, rBot, rTop, h, segs, rings) {
  const tris = [];
  const botCenter = [cx, cy, cz];
  const topCenter = [cx, cy, cz + h];
  const ringPt = (k, s) => {
    const t = k / rings;
    const rr = rBot + (rTop - rBot) * t;
    const ang = (2 * Math.PI * s) / segs;
    return [cx + rr * Math.cos(ang), cy + rr * Math.sin(ang), cz + h * t];
  };
  for (let s = 0; s < segs; s++) {
    const s1 = (s + 1) % segs;
    tris.push(makeTri(botCenter, ringPt(0, s1), ringPt(0, s)));
    tris.push(makeTri(topCenter, ringPt(rings, s), ringPt(rings, s1)));
    for (let k = 0; k < rings; k++) {
      const p00 = ringPt(k, s);
      const p10 = ringPt(k, s1);
      const p11 = ringPt(k + 1, s1);
      const p01 = ringPt(k + 1, s);
      tris.push(makeTri(p00, p10, p11));
      tris.push(makeTri(p00, p11, p01));
    }
  }
  return tris;
}

function encodeBinaryStl(headerStr, tris) {
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write(headerStr.slice(0, 79), 0, 'ascii');
  buf.writeUInt32LE(tris.length, 80);
  let off = 84;
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    buf.writeFloatLE(t.n[0], off); off += 4;
    buf.writeFloatLE(t.n[1], off); off += 4;
    buf.writeFloatLE(t.n[2], off); off += 4;
    buf.writeFloatLE(t.v0[0], off); off += 4;
    buf.writeFloatLE(t.v0[1], off); off += 4;
    buf.writeFloatLE(t.v0[2], off); off += 4;
    buf.writeFloatLE(t.v1[0], off); off += 4;
    buf.writeFloatLE(t.v1[1], off); off += 4;
    buf.writeFloatLE(t.v1[2], off); off += 4;
    buf.writeFloatLE(t.v2[0], off); off += 4;
    buf.writeFloatLE(t.v2[1], off); off += 4;
    buf.writeFloatLE(t.v2[2], off); off += 4;
    buf.writeUInt16LE(i & 0x00ff, off); off += 2;
  }
  return buf;
}

const N_MESHES = 24;
const meshBufs = [];
let totalTris = 0;

for (let m = 0; m < N_MESHES; m++) {
  const cx = (rng() - 0.5) * 40;
  const cy = (rng() - 0.5) * 40;
  const cz = (rng() - 0.5) * 40;
  let tris;
  const kind = m % 3;
  if (kind === 0) {
    const r = 5 + rng() * 15;
    tris = buildUvSphere(cx, cy, cz, r, 10, 12); // 216 tris
  } else if (kind === 1) {
    const R = 10 + rng() * 10;
    const r = 2 + rng() * 3;
    tris = buildTorus(cx, cy, cz, R, r, 12, 8); // 192 tris
  } else {
    const rBot = 4 + rng() * 8;
    const rTop = 2 + rng() * 6;
    const h = 8 + rng() * 14;
    tris = buildCylinder(cx, cy, cz, rBot, rTop, h, 16, 4); // 160 tris
  }
  // Every 6th mesh starts with "solid " in its binary header to test the classic STL trap
  const hdr = m % 6 === 0
    ? `solid BinaryTrapMesh_${String(m).padStart(2, '0')} generated by blood-sniper`
    : `BloodSniper BinarySTL Mesh_${String(m).padStart(2, '0')} kind=${kind}`;
  const stl = encodeBinaryStl(hdr, tris);
  meshBufs.push(stl);
  totalTris += tris.length;
}

let totalBytes = 8;
for (const b of meshBufs) totalBytes += 4 + b.length;

const out = Buffer.allocUnsafe(totalBytes);
let off = 0;
out.write('STLB', off, 'ascii'); off += 4;
out.writeUInt32LE(meshBufs.length, off); off += 4;
for (const b of meshBufs) {
  out.writeUInt32LE(b.length, off); off += 4;
  b.copy(out, off); off += b.length;
}

writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `88-stl-obj-gcode fixture.bin: ${out.length} bytes (${meshBufs.length} binary STL meshes, ${totalTris} triangles), sha256=${sha}`
);
