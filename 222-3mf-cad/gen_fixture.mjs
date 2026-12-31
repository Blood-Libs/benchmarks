#!/usr/bin/env node
// Deterministic 3MF (3D Manufacturing Format) CAD assembly fixture generator
// and independent FNV-1a 64-bit parity oracle for `222-3mf-cad`.
//
// Produces `fixture.bin` — a valid OPC ZIP `.3mf` package (Deflate method 8,
// CRC-32, fixed DOS timestamp 1980-01-01) compatible with both Blood
// `threemf_cad` v0.1.0 and Rust `threemf` 0.8.2 (`hannobraun/3mf-rs`).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic dyadic-rational quantization (1/128 mm = 0.0078125 mm)
// Every coordinate & matrix entry is an exact IEEE-754 f64 value with an exact
// short terminating decimal representation -> 100% bit-identical across JS,
// Rust `f64::from_str`, and Blood `std.num.parse_f64_bytes`.
// ---------------------------------------------------------------------------
function q128(x) {
  const v = Math.round(x * 128) / 128;
  return Object.is(v, -0) ? 0 : v;
}

function fmtNum(v) {
  if (v === 0) return "0";
  // Exact terminating decimal string (no scientific notation for |v| >= 1/128)
  return String(v);
}

// ---------------------------------------------------------------------------
// Procedural Watertight CAD Mesh Builders
// ---------------------------------------------------------------------------

// 1. Extruded involute-like spur gear with inner bore (watertight closed solid)
function buildSpurGear({ teeth, outerR, rootR, boreR, height, radialStepsPerTooth, zRings }) {
  const nRing = teeth * radialStepsPerTooth;
  const vertices = [];
  const triangles = [];

  // Outer profile radius function (smooth trapezoidal tooth profile)
  const outerProfile = [];
  for (let i = 0; i < nRing; i++) {
    const theta = (2 * Math.PI * i) / nRing;
    const phase = (i % radialStepsPerTooth) / radialStepsPerTooth;
    let r;
    if (phase < 0.25) {
      r = rootR + ((outerR - rootR) * phase) / 0.25;
    } else if (phase < 0.5) {
      r = outerR;
    } else if (phase < 0.75) {
      r = outerR - ((outerR - rootR) * (phase - 0.5)) / 0.25;
    } else {
      r = rootR;
    }
    outerProfile.push({ x: q128(r * Math.cos(theta)), y: q128(r * Math.sin(theta)) });
  }

  const innerProfile = [];
  for (let i = 0; i < nRing; i++) {
    const theta = (2 * Math.PI * i) / nRing;
    innerProfile.push({ x: q128(boreR * Math.cos(theta)), y: q128(boreR * Math.sin(theta)) });
  }

  // Outer wall rings: z = 0 .. zRings (inclusive) => (zRings + 1) * nRing vertices
  const outerBase = vertices.length;
  for (let iz = 0; iz <= zRings; iz++) {
    const z = q128((height * iz) / zRings);
    // Subtle helical twist of 1/16 rad across height for richer float coordinates
    const twist = (iz / zRings) * 0.125;
    const ct = Math.cos(twist);
    const st = Math.sin(twist);
    for (let i = 0; i < nRing; i++) {
      const p = outerProfile[i];
      vertices.push({
        x: q128(p.x * ct - p.y * st),
        y: q128(p.x * st + p.y * ct),
        z,
      });
    }
  }

  // Inner bore rings: bottom & top + intermediate rings (2 rings sufficient, or zRings)
  const innerRings = Math.max(2, Math.floor(zRings / 2));
  const innerBase = vertices.length;
  for (let iz = 0; iz <= innerRings; iz++) {
    const z = q128((height * iz) / innerRings);
    for (let i = 0; i < nRing; i++) {
      const p = innerProfile[i];
      vertices.push({ x: p.x, y: p.y, z });
    }
  }

  // Outer wall quads (outward normals)
  for (let iz = 0; iz < zRings; iz++) {
    const r0 = outerBase + iz * nRing;
    const r1 = outerBase + (iz + 1) * nRing;
    for (let i = 0; i < nRing; i++) {
      const j = (i + 1) % nRing;
      triangles.push([r0 + i, r0 + j, r1 + j]);
      triangles.push([r0 + i, r1 + j, r1 + i]);
    }
  }

  // Inner bore wall quads (inward normals pointing toward bore axis)
  for (let iz = 0; iz < innerRings; iz++) {
    const r0 = innerBase + iz * nRing;
    const r1 = innerBase + (iz + 1) * nRing;
    for (let i = 0; i < nRing; i++) {
      const j = (i + 1) % nRing;
      triangles.push([r0 + i, r1 + j, r0 + j]);
      triangles.push([r0 + i, r1 + i, r1 + j]);
    }
  }

  // Bottom annular cap (z = 0, normal -z)
  const oBot = outerBase;
  const iBot = innerBase;
  for (let i = 0; i < nRing; i++) {
    const j = (i + 1) % nRing;
    triangles.push([oBot + i, iBot + j, oBot + j]);
    triangles.push([oBot + i, iBot + i, iBot + j]);
  }

  // Top annular cap (z = height, normal +z)
  const oTop = outerBase + zRings * nRing;
  const iTop = innerBase + innerRings * nRing;
  for (let i = 0; i < nRing; i++) {
    const j = (i + 1) % nRing;
    triangles.push([oTop + i, oTop + j, iTop + j]);
    triangles.push([oTop + i, iTop + j, iTop + i]);
  }

  return { vertices, triangles };
}

// 2. Parametric fluted torus (bearing cage)
function buildTorus({ majorR, minorR, uSegs, vSegs }) {
  const vertices = [];
  const triangles = [];
  for (let iu = 0; iu < uSegs; iu++) {
    const u = (2 * Math.PI * iu) / uSegs;
    const cu = Math.cos(u);
    const su = Math.sin(u);
    const flute = 1 + 0.0625 * Math.cos(6 * u);
    for (let iv = 0; iv < vSegs; iv++) {
      const v = (2 * Math.PI * iv) / vSegs;
      const rr = majorR + minorR * flute * Math.cos(v);
      vertices.push({
        x: q128(rr * cu),
        y: q128(rr * su),
        z: q128(minorR * Math.sin(v) + minorR),
      });
    }
  }
  for (let iu = 0; iu < uSegs; iu++) {
    const nu = (iu + 1) % uSegs;
    for (let iv = 0; iv < vSegs; iv++) {
      const nv = (iv + 1) % vSegs;
      const a = iu * vSegs + iv;
      const b = nu * vSegs + iv;
      const c = nu * vSegs + nv;
      const d = iu * vSegs + nv;
      triangles.push([a, b, c]);
      triangles.push([a, c, d]);
    }
  }
  return { vertices, triangles };
}

// 3. Ribbed cylindrical housing shell (closed hollow cylinder)
function buildHousingShell({ outerR, innerR, height, uSegs, zSegs }) {
  const vertices = [];
  const triangles = [];
  const oBase = 0;
  for (let iz = 0; iz <= zSegs; iz++) {
    const z = q128((height * iz) / zSegs);
    const rib = iz % 2 === 1 ? 1.5 : 0.0;
    for (let iu = 0; iu < uSegs; iu++) {
      const a = (2 * Math.PI * iu) / uSegs;
      const r = outerR + rib * (0.5 + 0.5 * Math.cos(8 * a));
      vertices.push({ x: q128(r * Math.cos(a)), y: q128(r * Math.sin(a)), z });
    }
  }
  const iBase = vertices.length;
  for (let iz = 0; iz <= 2; iz++) {
    const z = q128((height * iz) / 2);
    for (let iu = 0; iu < uSegs; iu++) {
      const a = (2 * Math.PI * iu) / uSegs;
      vertices.push({ x: q128(innerR * Math.cos(a)), y: q128(innerR * Math.sin(a)), z });
    }
  }
  for (let iz = 0; iz < zSegs; iz++) {
    const r0 = oBase + iz * uSegs;
    const r1 = oBase + (iz + 1) * uSegs;
    for (let i = 0; i < uSegs; i++) {
      const j = (i + 1) % uSegs;
      triangles.push([r0 + i, r0 + j, r1 + j]);
      triangles.push([r0 + i, r1 + j, r1 + i]);
    }
  }
  for (let iz = 0; iz < 2; iz++) {
    const r0 = iBase + iz * uSegs;
    const r1 = iBase + (iz + 1) * uSegs;
    for (let i = 0; i < uSegs; i++) {
      const j = (i + 1) % uSegs;
      triangles.push([r0 + i, r1 + j, r0 + j]);
      triangles.push([r0 + i, r1 + i, r1 + j]);
    }
  }
  for (let i = 0; i < uSegs; i++) {
    const j = (i + 1) % uSegs;
    triangles.push([oBase + i, iBase + j, oBase + j]);
    triangles.push([oBase + i, iBase + i, iBase + j]);
    const ot = oBase + zSegs * uSegs;
    const it = iBase + 2 * uSegs;
    triangles.push([ot + i, ot + j, it + j]);
    triangles.push([ot + i, it + j, it + i]);
  }
  return { vertices, triangles };
}

// 4. Parametric dome flange cap (watertight sphere-cap solid)
function buildDomeFlange({ radius, height, uSegs, vSegs }) {
  const vertices = [];
  const triangles = [];
  const botCenter = 0;
  vertices.push({ x: 0, y: 0, z: 0 });
  const topPole = 1;
  vertices.push({ x: 0, y: 0, z: q128(height) });

  const ringBase = vertices.length;
  for (let iv = 0; iv < vSegs; iv++) {
    const phi = (0.5 * Math.PI * iv) / vSegs;
    const r = radius * Math.cos(phi);
    const z = height * Math.sin(phi);
    for (let iu = 0; iu < uSegs; iu++) {
      const theta = (2 * Math.PI * iu) / uSegs;
      vertices.push({
        x: q128(r * Math.cos(theta)),
        y: q128(r * Math.sin(theta)),
        z: q128(z),
      });
    }
  }

  // Bottom disk (normal -z)
  for (let iu = 0; iu < uSegs; iu++) {
    const nu = (iu + 1) % uSegs;
    triangles.push([botCenter, ringBase + nu, ringBase + iu]);
  }
  // Dome rings
  for (let iv = 0; iv < vSegs - 1; iv++) {
    const r0 = ringBase + iv * uSegs;
    const r1 = ringBase + (iv + 1) * uSegs;
    for (let iu = 0; iu < uSegs; iu++) {
      const nu = (iu + 1) % uSegs;
      triangles.push([r0 + iu, r0 + nu, r1 + nu]);
      triangles.push([r0 + iu, r1 + nu, r1 + iu]);
    }
  }
  // Top fan to pole
  const lastRing = ringBase + (vSegs - 1) * uSegs;
  for (let iu = 0; iu < uSegs; iu++) {
    const nu = (iu + 1) % uSegs;
    triangles.push([lastRing + iu, lastRing + nu, topPole]);
  }

  return { vertices, triangles };
}

// ---------------------------------------------------------------------------
// Assemble Model Specification
// ---------------------------------------------------------------------------
const modelSpec = {
  unit: "millimeter",
  unitCode: 1,
  metadata: [
    { name: "Title", value: "Planetary Gearbox CAD Assembly" },
    { name: "Designer", value: "Precision CAD Works" },
    { name: "Description", value: "Multi-part parametric planetary gear train with housing, sun gear, carrier, and mounting flanges" },
    { name: "Copyright", value: "Copyright (c) 2026 Precision CAD Works" },
    { name: "LicenseTerms", value: "Apache-2.0" },
    { name: "CreationDate", value: "2026-12-31" },
    { name: "ModificationDate", value: "2026-12-31" },
    { name: "Application", value: "blood-libs-3mf-gen 1.0" },
  ],
  basematerials: [
    {
      id: 1,
      base: [
        { name: "PLA Matte Black", displaycolor: "#202020FF" },
        { name: "PETG Signal Orange", displaycolor: "#FF5500FF" },
        { name: "ABS Industrial Grey", displaycolor: "#7A7F85FF" },
        { name: "PA12 Carbon Nylon", displaycolor: "#181A1CFF" },
        { name: "ASA Ivory White", displaycolor: "#F2EFE9FF" },
        { name: "TPU Shore 95A Cyan", displaycolor: "#00A8C6FF" },
      ],
    },
    {
      id: 2,
      base: [
        { name: "Anodized Aluminum", displaycolor: "#C0C6CCFF" },
        { name: "Machined Brass", displaycolor: "#C8A248FF" },
        { name: "Hardened Steel", displaycolor: "#525860FF" },
      ],
    },
  ],
  objects: [
    {
      id: 10,
      name: "Spur Gear 24T",
      partnumber: "PG-SUN-24",
      pid: 2,
      pindex: 2,
      mesh: buildSpurGear({ teeth: 24, outerR: 28, rootR: 23.5, boreR: 8, height: 14, radialStepsPerTooth: 4, zRings: 14 }),
      components: null,
    },
    {
      id: 11,
      name: "Planet Gear 16T",
      partnumber: "PG-PLN-16",
      pid: 2,
      pindex: 1,
      mesh: buildSpurGear({ teeth: 16, outerR: 16, rootR: 12.5, boreR: 5, height: 14, radialStepsPerTooth: 4, zRings: 10 }),
      components: null,
    },
    {
      id: 12,
      name: "Toroidal Bearing Cage",
      partnumber: "PG-BRG-01",
      pid: 1,
      pindex: 3,
      mesh: buildTorus({ majorR: 38, minorR: 4.5, uSegs: 48, vSegs: 24 }),
      components: null,
    },
    {
      id: 13,
      name: "Cylindrical Housing Shell",
      partnumber: "PG-HSG-01",
      pid: 1,
      pindex: 0,
      mesh: buildHousingShell({ outerR: 54, innerR: 48, height: 26, uSegs: 48, zSegs: 16 }),
      components: null,
    },
    {
      id: 14,
      name: "Mounting Flange Dome",
      partnumber: "PG-FLG-01",
      pid: 1,
      pindex: 1,
      mesh: buildDomeFlange({ radius: 52, height: 12, uSegs: 36, vSegs: 14 }),
      components: null,
    },
    {
      id: 20,
      name: "Planet Carrier Subassembly",
      partnumber: "PG-CAR-01",
      pid: null,
      pindex: null,
      mesh: null,
      components: [
        { objectid: 11, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 42, 0, 4] },
        { objectid: 11, transform: [-0.5, 0.875, 0, -0.875, -0.5, 0, 0, 0, 1, -21, 36.375, 4] },
        { objectid: 11, transform: [-0.5, -0.875, 0, 0.875, -0.5, 0, 0, 0, 1, -21, -36.375, 4] },
        { objectid: 12, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1.5] },
      ],
    },
    {
      id: 21,
      name: "Complete Gearbox Unit",
      partnumber: "PG-UNIT-01",
      pid: null,
      pindex: null,
      mesh: null,
      components: [
        { objectid: 10, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 4] },
        { objectid: 20, transform: null },
        { objectid: 13, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] },
        { objectid: 14, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 26] },
      ],
    },
  ],
  build: [
    { objectid: 21, partnumber: "UNIT-A", transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] },
    { objectid: 21, partnumber: "UNIT-B", transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 128, 0, 0] },
    { objectid: 10, partnumber: "SPARE-SUN", transform: [0.5, 0, 0, 0, 0.5, 0, 0, 0, 0.5, 0, 128, 0] },
    { objectid: 12, partnumber: "SPARE-BRG", transform: null },
  ],
};

// ---------------------------------------------------------------------------
// Serialize 3MF XML (100% compatible with both `threemf_cad` & Rust `threemf 0.8.2`)
// ---------------------------------------------------------------------------
function xmlEsc(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function serializeModelXml(spec) {
  const lines = [];
  lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  lines.push(
    `<model unit="${spec.unit}" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">`
  );
  for (const m of spec.metadata) {
    lines.push(`  <metadata name="${xmlEsc(m.name)}">${xmlEsc(m.value)}</metadata>`);
  }
  lines.push(`  <resources>`);
  for (const bm of spec.basematerials) {
    lines.push(`    <m:basematerials id="${bm.id}">`);
    for (const b of bm.base) {
      lines.push(`      <m:base name="${xmlEsc(b.name)}" displaycolor="${xmlEsc(b.displaycolor)}"/>`);
    }
    lines.push(`    </m:basematerials>`);
  }
  for (const obj of spec.objects) {
    let attrs = `id="${obj.id}"`;
    if (obj.name !== null) attrs += ` name="${xmlEsc(obj.name)}"`;
    if (obj.partnumber !== null) attrs += ` partnumber="${xmlEsc(obj.partnumber)}"`;
    if (obj.pid !== null) attrs += ` pid="${obj.pid}"`;
    if (obj.pindex !== null) attrs += ` pindex="${obj.pindex}"`;
    lines.push(`    <object ${attrs}>`);
    if (obj.mesh) {
      lines.push(`      <mesh>`);
      lines.push(`        <vertices>`);
      for (const v of obj.mesh.vertices) {
        lines.push(`          <vertex x="${fmtNum(v.x)}" y="${fmtNum(v.y)}" z="${fmtNum(v.z)}"/>`);
      }
      lines.push(`        </vertices>`);
      lines.push(`        <triangles>`);
      for (const [v1, v2, v3] of obj.mesh.triangles) {
        lines.push(`          <triangle v1="${v1}" v2="${v2}" v3="${v3}"/>`);
      }
      lines.push(`        </triangles>`);
      lines.push(`      </mesh>`);
    }
    if (obj.components) {
      lines.push(`      <components>`);
      for (const c of obj.components) {
        let cattrs = `objectid="${c.objectid}"`;
        if (c.transform !== null) {
          cattrs += ` transform="${c.transform.map(fmtNum).join(" ")}"`;
        }
        lines.push(`        <component ${cattrs}/>`);
      }
      lines.push(`      </components>`);
    }
    lines.push(`    </object>`);
  }
  lines.push(`  </resources>`);
  lines.push(`  <build>`);
  for (const it of spec.build) {
    let iattrs = `objectid="${it.objectid}"`;
    if (it.partnumber !== null) iattrs += ` partnumber="${xmlEsc(it.partnumber)}"`;
    if (it.transform !== null) {
      iattrs += ` transform="${it.transform.map(fmtNum).join(" ")}"`;
    }
    lines.push(`    <item ${iattrs}/>`);
  }
  lines.push(`  </build>`);
  lines.push(`</model>\n`);
  return Buffer.from(lines.join("\n"), "utf8");
}

// ---------------------------------------------------------------------------
// Deterministic ZIP Builder (RFC 1951 Deflate + CRC-32 + fixed DOS date)
// ---------------------------------------------------------------------------
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localChunks = [];
  const cdChunks = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const plain = e.data;
    const crc = crc32(plain);
    const comp = zlib.deflateRawSync(plain, { level: 6 });

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0x0021, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(plain.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localChunks.push(lh, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x0021, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(plain.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    cdChunks.push(cd, nameBuf);

    offset += 30 + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Parity Oracle
// ---------------------------------------------------------------------------
const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

const f64ViewBuf = new ArrayBuffer(8);
const f64View = new Float64Array(f64ViewBuf);
const u64View = new BigUint64Array(f64ViewBuf);

function f64Bits(x) {
  if (x === 0) return 0n;
  f64View[0] = x;
  return u64View[0];
}

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, s) {
  const b = Buffer.from(s, "utf8");
  return foldBytes(mix(h, b.length), b);
}

function foldOptStr(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0);
  return foldStr(mix(h, 1), opt);
}

function foldOptU64(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0);
  return mix(mix(h, 1), opt);
}

function foldOptTransform(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0);
  h = mix(h, 1);
  for (let i = 0; i < 12; i++) {
    h = mix(h, f64Bits(opt[i]));
  }
  return h;
}

function oracleChecksum(spec) {
  let h = FNV_OFFSET;
  h = mix(h, 1); // 1 model in archive
  h = mix(h, spec.unitCode);

  h = mix(h, spec.metadata.length);
  for (const m of spec.metadata) {
    h = foldStr(h, m.name);
    h = foldStr(h, m.value);
  }

  h = mix(h, spec.objects.length);
  for (const obj of spec.objects) {
    h = mix(h, obj.id);
    h = foldOptStr(h, obj.name);
    h = foldOptStr(h, obj.partnumber);
    h = foldOptU64(h, obj.pid);
    h = foldOptU64(h, obj.pindex);

    if (obj.mesh) {
      h = mix(h, 1);
      h = mix(h, obj.mesh.vertices.length);
      for (const v of obj.mesh.vertices) {
        h = mix(h, f64Bits(v.x));
        h = mix(h, f64Bits(v.y));
        h = mix(h, f64Bits(v.z));
      }
      h = mix(h, obj.mesh.triangles.length);
      for (const [v1, v2, v3] of obj.mesh.triangles) {
        h = mix(h, v1);
        h = mix(h, v2);
        h = mix(h, v3);
      }
    } else {
      h = mix(h, 0);
    }

    const comps = obj.components ?? [];
    h = mix(h, comps.length);
    for (const c of comps) {
      h = mix(h, c.objectid);
      h = foldOptTransform(h, c.transform);
    }
  }

  h = mix(h, spec.build.length);
  for (const it of spec.build) {
    h = mix(h, it.objectid);
    h = foldOptStr(h, it.partnumber);
    h = foldOptTransform(h, it.transform);
  }

  return h === REJECTED ? (h ^ 1n) : h;
}

// ---------------------------------------------------------------------------
// Generate & Report
// ---------------------------------------------------------------------------
const contentTypesXml = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n` +
    `  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n` +
    `  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n` +
    `</Types>\n`,
  "utf8"
);

const relsXml = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
    `  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n` +
    `</Relationships>\n`,
  "utf8"
);

const modelXml = serializeModelXml(modelSpec);
const archive = buildZip([
  { name: "[Content_Types].xml", data: contentTypesXml },
  { name: "_rels/.rels", data: relsXml },
  { name: "3D/3dmodel.model", data: modelXml },
]);

fs.writeFileSync(OUT_PATH, archive);

let totalVerts = 0;
let totalTris = 0;
let totalComps = 0;
for (const o of modelSpec.objects) {
  if (o.mesh) {
    totalVerts += o.mesh.vertices.length;
    totalTris += o.mesh.triangles.length;
  }
  if (o.components) totalComps += o.components.length;
}

const sha256 = crypto.createHash("sha256").update(archive).digest("hex");
const cs = oracleChecksum(modelSpec);
console.log(`Generated: ${OUT_PATH}`);
console.log(`Compressed .3mf bytes: ${archive.length} (${(archive.length / 1024).toFixed(2)} KiB)`);
console.log(`Uncompressed 3dmodel.model bytes: ${modelXml.length} (${(modelXml.length / 1024).toFixed(2)} KiB)`);
console.log(`Objects: ${modelSpec.objects.length} (5 mesh + 2 component assemblies), Vertices: ${totalVerts}, Triangles: ${totalTris}, Components: ${totalComps}, Build items: ${modelSpec.build.length}`);
console.log(`SHA-256: ${sha256}`);
console.log(`Oracle FNV-1a (dec): ${cs.toString(10)}`);
console.log(`Oracle FNV-1a (hex): 0x${cs.toString(16).padStart(16, "0")}`);
