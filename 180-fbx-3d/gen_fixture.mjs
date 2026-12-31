#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 180-fbx-3d.
// Produces _bench/180-fbx-3d/fixture.bin (~220 KiB) containing 2 realistic
// Autodesk FBX Binary 3D scenes framed as (len: u32_be, bytes[len]):
//
//   Scene 0 — FBX Binary v7.4 (7400, 32-bit node offsets, 13B null records):
//     FBXHeaderExtension, GlobalSettings, Documents, Definitions,
//     Objects (8 parametric Geometry meshes with large Vertices/PolygonVertexIndex/
//     Normals/UV/UVIndex + auxiliary ArrBool/ArrI64/ArrF32 mixing encoding=0 raw
//     and encoding=1 zlib-compressed, plus 8 Models and 4 Materials),
//     Connections (OO & OP), canonical 16-byte aligned Autodesk footer.
//
//   Scene 1 — FBX Binary v7.5 (7500, 64-bit node offsets, 25B null records):
//     Same rich 3D scene structure with different deterministic geometry,
//     exercising 64-bit node headers/offsets, 25-byte null records, all 13
//     official FBX property types (C, Y, I, L, F, D, b, i, l, f, d, S, R),
//     mixed raw & zlib arrays, and canonical v7.5 footer.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG (no Math.random, no Date.now).
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// ---------------------------------------------------------------------------
// Canonical FBX Binary Builder (v7400 32-bit & v7500 64-bit)
// ---------------------------------------------------------------------------

const FBX_MAGIC = Buffer.from([
  0x4b, 0x61, 0x79, 0x64, 0x61, 0x72, 0x61, 0x20,
  0x46, 0x42, 0x58, 0x20, 0x42, 0x69, 0x6e, 0x61,
  0x72, 0x79, 0x20, 0x20, 0x00, 0x1a, 0x00,
]);

const FOOTER_UNKNOWN1 = Buffer.from([
  0xf0, 0xb1, 0xa2, 0x03, 0xd4, 0xc5, 0xd6, 0x67,
  0xb8, 0x79, 0xfa, 0x8b, 0x1c, 0xfd, 0x2e, 0x7f,
]);

const FOOTER_UNKNOWN3 = Buffer.from([
  0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e,
  0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b,
]);

function encProp(p) {
  switch (p.t) {
    case 'C': {
      const b = Buffer.allocUnsafe(2);
      b[0] = 0x43;
      b[1] = p.v ? 0x59 : 0x54; // 'Y' / 'T' (zero warnings in fbxcel)
      return b;
    }
    case 'Y': {
      const b = Buffer.allocUnsafe(3);
      b[0] = 0x59;
      b.writeInt16LE(p.v, 1);
      return b;
    }
    case 'I': {
      const b = Buffer.allocUnsafe(5);
      b[0] = 0x49;
      b.writeInt32LE(p.v, 1);
      return b;
    }
    case 'L': {
      const b = Buffer.allocUnsafe(9);
      b[0] = 0x4c;
      b.writeBigInt64LE(BigInt(p.v), 1);
      return b;
    }
    case 'F': {
      const b = Buffer.allocUnsafe(5);
      b[0] = 0x46;
      b.writeFloatLE(p.v, 1);
      return b;
    }
    case 'D': {
      const b = Buffer.allocUnsafe(9);
      b[0] = 0x44;
      b.writeDoubleLE(p.v, 1);
      return b;
    }
    case 'S': {
      const s = Buffer.isBuffer(p.v) ? p.v : Buffer.from(p.v, 'utf8');
      const b = Buffer.allocUnsafe(5 + s.length);
      b[0] = 0x53;
      b.writeUInt32LE(s.length, 1);
      s.copy(b, 5);
      return b;
    }
    case 'R': {
      const r = Buffer.from(p.v);
      const b = Buffer.allocUnsafe(5 + r.length);
      b[0] = 0x52;
      b.writeUInt32LE(r.length, 1);
      r.copy(b, 5);
      return b;
    }
    case 'b':
    case 'i':
    case 'l':
    case 'f':
    case 'd': {
      const vals = p.v;
      const n = vals.length;
      let raw;
      if (p.t === 'b') {
        raw = Buffer.allocUnsafe(n);
        for (let k = 0; k < n; k++) raw[k] = vals[k] ? 0x59 : 0x54;
      } else if (p.t === 'i') {
        raw = Buffer.allocUnsafe(n * 4);
        for (let k = 0; k < n; k++) raw.writeInt32LE(vals[k], k * 4);
      } else if (p.t === 'l') {
        raw = Buffer.allocUnsafe(n * 8);
        for (let k = 0; k < n; k++) raw.writeBigInt64LE(BigInt(vals[k]), k * 8);
      } else if (p.t === 'f') {
        raw = Buffer.allocUnsafe(n * 4);
        for (let k = 0; k < n; k++) raw.writeFloatLE(vals[k], k * 4);
      } else {
        raw = Buffer.allocUnsafe(n * 8);
        for (let k = 0; k < n; k++) raw.writeDoubleLE(vals[k], k * 8);
      }
      const payload = p.z ? deflateSync(raw, { level: 6 }) : raw;
      const b = Buffer.allocUnsafe(13 + payload.length);
      b[0] = p.t.charCodeAt(0);
      b.writeUInt32LE(n, 1);
      b.writeUInt32LE(p.z ? 1 : 0, 5);
      b.writeUInt32LE(payload.length, 9);
      payload.copy(b, 13);
      return b;
    }
    default:
      throw new Error(`Unknown prop type: ${p.t}`);
  }
}

function serializeFbx(version, rootChildren) {
  const is64 = version >= 7500;
  const hdrLen = is64 ? 25 : 13;
  const nullRec = Buffer.alloc(hdrLen, 0);
  const chunks = [];
  let offset = 0;

  function emit(buf) {
    chunks.push(buf);
    offset += buf.length;
  }

  // 27-byte header
  emit(FBX_MAGIC);
  const vbuf = Buffer.allocUnsafe(4);
  vbuf.writeUInt32LE(version, 0);
  emit(vbuf);

  function writeNodeHeaderBuf(endOffset, numProps, propsLen, nameLen) {
    const h = Buffer.allocUnsafe(hdrLen);
    if (is64) {
      h.writeBigUInt64LE(BigInt(endOffset), 0);
      h.writeBigUInt64LE(BigInt(numProps), 8);
      h.writeBigUInt64LE(BigInt(propsLen), 16);
      h[24] = nameLen;
    } else {
      h.writeUInt32LE(endOffset >>> 0, 0);
      h.writeUInt32LE(numProps >>> 0, 4);
      h.writeUInt32LE(propsLen >>> 0, 8);
      h[12] = nameLen;
    }
    return h;
  }

  function writeNode(node) {
    const nameBuf = Buffer.from(node.name, 'utf8');
    const props = node.props || [];
    const children = node.children || [];
    const propBufs = props.map(encProp);
    const propsLen = propBufs.reduce((a, b) => a + b.length, 0);

    const hdrIdx = chunks.length;
    emit(Buffer.alloc(hdrLen, 0)); // placeholder
    emit(nameBuf);
    for (const pb of propBufs) emit(pb);
    for (const ch of children) writeNode(ch);

    // Emit explicit null record iff node has children OR 0 properties
    if (children.length > 0 || props.length === 0) {
      emit(nullRec);
    }
    const endOffset = offset;
    chunks[hdrIdx] = writeNodeHeaderBuf(endOffset, props.length, propsLen, nameBuf.length);
  }

  for (const ch of rootChildren) writeNode(ch);
  // Root null record
  emit(nullRec);

  // Canonical 16-byte aligned footer
  emit(FOOTER_UNKNOWN1);
  const padLen = (16 - (offset % 16)) % 16;
  if (padLen > 0) emit(Buffer.alloc(padLen, 0));
  emit(Buffer.alloc(4, 0)); // unknown2
  emit(vbuf); // version repeated
  emit(Buffer.alloc(120, 0)); // 120 zeroes
  emit(FOOTER_UNKNOWN3);

  return Buffer.concat(chunks);
}

// Helper for canonical FBX binary object name (`"Name\0\x01Class"`).
function fbxIdStr(name, cls) {
  return Buffer.concat([Buffer.from(name, 'utf8'), Buffer.from([0x00, 0x01]), Buffer.from(cls, 'utf8')]);
}

// Generates a realistic parametric 3D mesh (torus / wave / dome / cylinder grid)
// with deterministic quantized coordinates, normals, UVs, and polygon indices.
function buildMeshData(rng, meshIdx, segU, segV, sceneTag) {
  const verts = [];
  const uvs = [];
  const pvi = [];
  const normals = [];
  const uvIdx = [];
  const vertVis = [];
  const boneWeights = [];
  const boneIds = [];

  const rMajor = 2.0 + (meshIdx % 4) * 0.5 + sceneTag * 0.25;
  const rMinor = 0.5 + ((meshIdx + 1) % 3) * 0.25;
  const freq = 1 + (meshIdx % 3);

  const stride = segU + 1;
  for (let v = 0; v <= segV; v++) {
    const tv = v / segV;
    const phi = tv * Math.PI * 2.0;
    const cp = Math.cos(phi);
    const sp = Math.sin(phi);
    for (let u = 0; u <= segU; u++) {
      const tu = u / segU;
      const theta = tu * Math.PI * 2.0;
      const ct = Math.cos(theta);
      const st = Math.sin(theta);
      const ripple = 0.0625 * Math.sin(freq * theta + phi);
      const jitter = (((rng() & 0xff) - 128) / 4096.0);
      const rad = rMajor + (rMinor + ripple + jitter) * cp;
      // Round slightly via binary float scaling so values are clean, finite IEEE-754
      const x = Math.round(rad * ct * 1024) / 1024;
      const y = Math.round((rMinor + ripple) * sp * 1024) / 1024;
      const z = Math.round(rad * st * 1024) / 1024;
      verts.push(x, y, z);
      uvs.push(Math.round(tu * 1024) / 1024, Math.round(tv * 1024) / 1024);
      vertVis.push(((u + v + meshIdx) & 1) === 0);
      boneWeights.push(Math.fround((u + 1) / (stride + 1)));
    }
  }

  for (let b = 0; b < 16; b++) {
    boneIds.push(100000 + sceneTag * 50000 + meshIdx * 100 + b);
  }

  for (let v = 0; v < segV; v++) {
    for (let u = 0; u < segU; u++) {
      const i0 = v * stride + u;
      const i1 = i0 + 1;
      const i2 = i0 + stride + 1;
      const i3 = i0 + stride;
      // FBX quad convention: final vertex index encoded as -(idx + 1)
      pvi.push(i0, i1, i2, -(i3 + 1));
      uvIdx.push(i0, i1, i2, i3);
      // Per-polygon-vertex normal (4 corners per quad)
      for (let c = 0; c < 4; c++) {
        const idx = c === 0 ? i0 : c === 1 ? i1 : c === 2 ? i2 : i3;
        const vx = verts[idx * 3];
        const vy = verts[idx * 3 + 1];
        const vz = verts[idx * 3 + 2];
        const len = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1.0;
        normals.push(
          Math.round((vx / len) * 2048) / 2048,
          Math.round((vy / len) * 2048) / 2048,
          Math.round((vz / len) * 2048) / 2048,
        );
      }
    }
  }

  return { verts, uvs, pvi, normals, uvIdx, vertVis, boneWeights, boneIds };
}

function buildScene(version, seed, sceneTag) {
  const rng = makeRng(seed);
  const objects = [];
  const connections = [];

  // 8 Geometry meshes + 8 Models + 4 Materials
  const meshCount = 8;
  for (let m = 0; m < meshCount; m++) {
    // Grid sizes calibrated so 2 full scenes (16 meshes total) land around ~220-235 KiB
    const segU = 13 + (m % 3); // 13..15
    const segV = 12 + ((m + sceneTag) % 3); // 12..14
    const md = buildMeshData(rng, m, segU, segV, sceneTag);
    const geomId = 1000000 + sceneTag * 100000 + m * 10 + 1;
    const modelId = 2000000 + sceneTag * 100000 + m * 10 + 1;
    const matId = 3000000 + sceneTag * 100000 + (m % 4) * 10 + 1;

    // Mix zlib-compressed (encoding=1) and raw (encoding=0) across meshes & channels
    const zVerts = (m % 2) === 0;
    const zPvi = (m % 2) === 1;
    const zNorm = true; // large normals compressed on all 8 meshes (heavy zlib workout!)
    const zUv = (m % 3) !== 0;
    const zAux = (m % 2) === 0;

    const rawTag = Buffer.allocUnsafe(24);
    for (let k = 0; k < 24; k++) rawTag[k] = (rng() ^ (m * 37 + k * 13)) & 0xff;

    objects.push({
      name: 'Geometry',
      props: [
        { t: 'L', v: geomId },
        { t: 'S', v: fbxIdStr(`Mesh_${sceneTag}_${m}`, 'Geometry') },
        { t: 'S', v: 'Mesh' },
      ],
      children: [
        { name: 'GeometryVersion', props: [{ t: 'I', v: 124 }] },
        { name: 'Vertices', props: [{ t: 'd', v: md.verts, z: zVerts }] },
        { name: 'PolygonVertexIndex', props: [{ t: 'i', v: md.pvi, z: zPvi }] },
        {
          name: 'LayerElementNormal',
          props: [{ t: 'I', v: 0 }],
          children: [
            { name: 'Version', props: [{ t: 'I', v: 101 }] },
            { name: 'Name', props: [{ t: 'S', v: `NormalMap_${m}` }] },
            { name: 'MappingInformationType', props: [{ t: 'S', v: 'ByPolygonVertex' }] },
            { name: 'ReferenceInformationType', props: [{ t: 'S', v: 'Direct' }] },
            { name: 'Normals', props: [{ t: 'd', v: md.normals, z: zNorm }] },
          ],
        },
        {
          name: 'LayerElementUV',
          props: [{ t: 'I', v: 0 }],
          children: [
            { name: 'Version', props: [{ t: 'I', v: 101 }] },
            { name: 'Name', props: [{ t: 'S', v: `UVChannel_${m}` }] },
            { name: 'MappingInformationType', props: [{ t: 'S', v: 'ByPolygonVertex' }] },
            { name: 'ReferenceInformationType', props: [{ t: 'S', v: 'IndexToDirect' }] },
            { name: 'UV', props: [{ t: 'd', v: md.uvs, z: zUv }] },
            { name: 'UVIndex', props: [{ t: 'i', v: md.uvIdx, z: !zUv }] },
          ],
        },
        {
          name: 'CustomMeshMetadata',
          props: [
            { t: 'C', v: (m & 1) === 0 },
            { t: 'Y', v: -1024 + m * 137 },
            { t: 'F', v: Math.fround(0.125 * (m + 1)) },
            { t: 'D', v: 1.5 + m * 0.25 },
            { t: 'R', v: rawTag },
          ],
          children: [
            { name: 'VertexMask', props: [{ t: 'b', v: md.vertVis, z: zAux }] },
            { name: 'SkinWeights', props: [{ t: 'f', v: md.boneWeights, z: !zAux }] },
            { name: 'BoneIds', props: [{ t: 'l', v: md.boneIds, z: zAux }] },
            { name: 'EmptyMarker', props: [] },
          ],
        },
      ],
    });

    objects.push({
      name: 'Model',
      props: [
        { t: 'L', v: modelId },
        { t: 'S', v: fbxIdStr(`Node_${sceneTag}_${m}`, 'Model') },
        { t: 'S', v: 'Mesh' },
      ],
      children: [
        { name: 'Version', props: [{ t: 'I', v: 232 }] },
        {
          name: 'Properties70',
          props: [],
          children: [
            {
              name: 'P',
              props: [
                { t: 'S', v: 'Lcl Translation' },
                { t: 'S', v: 'Lcl Translation' },
                { t: 'S', v: '' },
                { t: 'S', v: 'A' },
                { t: 'D', v: (m - 3.5) * 4.0 },
                { t: 'D', v: sceneTag * 2.5 },
                { t: 'D', v: (m % 3) * -1.5 },
              ],
            },
            {
              name: 'P',
              props: [
                { t: 'S', v: 'Lcl Scaling' },
                { t: 'S', v: 'Lcl Scaling' },
                { t: 'S', v: '' },
                { t: 'S', v: 'A' },
                { t: 'D', v: 1.0 },
                { t: 'D', v: 1.0 },
                { t: 'D', v: 1.0 },
              ],
            },
            {
              name: 'P',
              props: [
                { t: 'S', v: 'Visibility' },
                { t: 'S', v: 'Visibility' },
                { t: 'S', v: '' },
                { t: 'S', v: 'A' },
                { t: 'C', v: true },
              ],
            },
          ],
        },
        { name: 'Shading', props: [{ t: 'C', v: true }] },
        { name: 'Culling', props: [{ t: 'S', v: 'CullingOff' }] },
      ],
    });

    connections.push({
      name: 'C',
      props: [{ t: 'S', v: 'OO' }, { t: 'L', v: geomId }, { t: 'L', v: modelId }],
    });
    connections.push({
      name: 'C',
      props: [{ t: 'S', v: 'OO' }, { t: 'L', v: modelId }, { t: 'L', v: 0 }],
    });
    connections.push({
      name: 'C',
      props: [
        { t: 'S', v: 'OP' },
        { t: 'L', v: matId },
        { t: 'L', v: modelId },
        { t: 'S', v: 'DiffuseColor' },
      ],
    });
  }

  for (let mat = 0; mat < 4; mat++) {
    const matId = 3000000 + sceneTag * 100000 + mat * 10 + 1;
    objects.push({
      name: 'Material',
      props: [
        { t: 'L', v: matId },
        { t: 'S', v: fbxIdStr(`PbrMat_${sceneTag}_${mat}`, 'Material') },
        { t: 'S', v: '' },
      ],
      children: [
        { name: 'Version', props: [{ t: 'I', v: 102 }] },
        { name: 'ShadingModel', props: [{ t: 'S', v: 'phong' }] },
        { name: 'MultiLayer', props: [{ t: 'I', v: 0 }] },
        {
          name: 'Properties70',
          props: [],
          children: [
            {
              name: 'P',
              props: [
                { t: 'S', v: 'DiffuseColor' },
                { t: 'S', v: 'Color' },
                { t: 'S', v: '' },
                { t: 'S', v: 'A' },
                { t: 'D', v: 0.25 + mat * 0.2 },
                { t: 'D', v: 0.85 - mat * 0.15 },
                { t: 'D', v: 0.4 + mat * 0.1 },
              ],
            },
            {
              name: 'P',
              props: [
                { t: 'S', v: 'ShininessExponent' },
                { t: 'S', v: 'Number' },
                { t: 'S', v: '' },
                { t: 'S', v: 'A' },
                { t: 'F', v: Math.fround(16.0 + mat * 8.0) },
              ],
            },
          ],
        },
      ],
    });
  }

  const root = [
    {
      name: 'FBXHeaderExtension',
      props: [],
      children: [
        { name: 'FBXHeaderVersion', props: [{ t: 'I', v: 1003 }] },
        { name: 'FBXVersion', props: [{ t: 'I', v: version }] },
        { name: 'EncryptionType', props: [{ t: 'Y', v: 0 }] },
        {
          name: 'CreationTimeStamp',
          props: [],
          children: [
            { name: 'Version', props: [{ t: 'I', v: 1000 }] },
            { name: 'Year', props: [{ t: 'I', v: 2026 }] },
            { name: 'Month', props: [{ t: 'I', v: 12 }] },
            { name: 'Day', props: [{ t: 'I', v: 31 }] },
          ],
        },
        { name: 'Creator', props: [{ t: 'S', v: `FBX Binary Benchmark Scene v${version}` }] },
      ],
    },
    {
      name: 'GlobalSettings',
      props: [],
      children: [
        { name: 'Version', props: [{ t: 'I', v: 1000 }] },
        {
          name: 'Properties70',
          props: [],
          children: [
            {
              name: 'P',
              props: [
                { t: 'S', v: 'UpAxis' },
                { t: 'S', v: 'int' },
                { t: 'S', v: 'Integer' },
                { t: 'S', v: '' },
                { t: 'I', v: 1 },
              ],
            },
            {
              name: 'P',
              props: [
                { t: 'S', v: 'UnitScaleFactor' },
                { t: 'S', v: 'double' },
                { t: 'S', v: 'Number' },
                { t: 'S', v: '' },
                { t: 'D', v: 1.0 },
              ],
            },
          ],
        },
      ],
    },
    { name: 'Objects', props: [], children: objects },
    { name: 'Connections', props: [], children: connections },
  ];

  return serializeFbx(version, root);
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (exact FNV-1a 64-bit contract)
// ---------------------------------------------------------------------------

const MASK64 = (1n << 64n) - 1n;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function oracleFoldFbx(h, blob) {
  if (blob.length < 27 || !blob.subarray(0, 23).equals(FBX_MAGIC)) {
    throw new Error('Bad FBX magic');
  }
  const version = blob.readUInt32LE(23);
  const is64 = version >= 7500;
  const hdrLen = is64 ? 25 : 13;
  h = mix(h, Math.floor(version / 1000));
  h = mix(h, Math.floor((version % 1000) / 100));

  let pos = 27;
  const stack = [];
  let nodeCount = 0n;
  let propCount = 0n;
  let elemCount = 0n;
  let sawEnd = false;

  while (true) {
    if (stack.length > 0 && pos === stack[stack.length - 1]) {
      stack.pop();
      h = mix(h, 2n);
      continue;
    }
    let endOff, numProps, propLen, nameLen;
    if (is64) {
      endOff = Number(blob.readBigUInt64LE(pos));
      numProps = Number(blob.readBigUInt64LE(pos + 8));
      propLen = Number(blob.readBigUInt64LE(pos + 16));
      nameLen = blob[pos + 24];
    } else {
      endOff = blob.readUInt32LE(pos);
      numProps = blob.readUInt32LE(pos + 4);
      propLen = blob.readUInt32LE(pos + 8);
      nameLen = blob[pos + 12];
    }
    pos += hdrLen;
    if (endOff === 0 && numProps === 0 && propLen === 0 && nameLen === 0) {
      if (stack.length === 0) {
        // Parse footer
        const winStart = pos + 16;
        let found = -1;
        for (let si = 128; si < 144; si++) {
          if (blob[winStart + si] !== 0) {
            found = si;
            break;
          }
        }
        if (found < 0) throw new Error('Bad footer');
        const padLen = found - 128;
        const fver = blob.readUInt32LE(winStart + padLen + 4);
        if (fver !== version) throw new Error('Footer version mismatch');
        const u3 = blob.subarray(winStart + padLen + 128, winStart + padLen + 144);
        if (!u3.equals(FOOTER_UNKNOWN3)) throw new Error('Bad footer unknown3');
        h = mix(h, 3n);
        h = mix(h, Math.floor(fver / 1000));
        h = mix(h, Math.floor((fver % 1000) / 100));
        h = mix(h, padLen);
        h = foldBytes(h, u3);
        sawEnd = true;
        break;
      }
      const expected = stack.pop();
      if (expected !== pos) throw new Error(`End offset mismatch: ${expected} vs ${pos}`);
      h = mix(h, 2n);
      continue;
    }

    const name = blob.subarray(pos, pos + nameLen);
    pos += nameLen;
    const propsEnd = pos + propLen;
    h = mix(h, 1n);
    h = mix(h, name.length);
    h = foldBytes(h, name);
    nodeCount += 1n;

    let p = pos;
    for (let k = 0; k < numProps; k++) {
      const code = blob[p++];
      propCount += 1n;
      if (code === 0x43) {
        const v = (blob[p++] & 1) !== 0 ? 1n : 0n;
        h = mix(h, 0x43n);
        h = mix(h, v);
      } else if (code === 0x59) {
        const v = blob.readUInt16LE(p); p += 2;
        h = mix(h, 0x59n);
        h = mix(h, v);
      } else if (code === 0x49) {
        const v = blob.readUInt32LE(p); p += 4;
        h = mix(h, 0x49n);
        h = mix(h, v);
      } else if (code === 0x4c) {
        const v = blob.readBigUInt64LE(p); p += 8;
        h = mix(h, 0x4cn);
        h = mix(h, v);
      } else if (code === 0x46) {
        const v = blob.readUInt32LE(p); p += 4;
        h = mix(h, 0x46n);
        h = mix(h, v);
      } else if (code === 0x44) {
        const v = blob.readBigUInt64LE(p); p += 8;
        h = mix(h, 0x44n);
        h = mix(h, v);
      } else if (code === 0x53 || code === 0x52) {
        const slen = blob.readUInt32LE(p); p += 4;
        const sl = blob.subarray(p, p + slen); p += slen;
        h = mix(h, BigInt(code));
        h = mix(h, slen);
        h = foldBytes(h, sl);
      } else if (code === 0x62 || code === 0x69 || code === 0x6c || code === 0x66 || code === 0x64) {
        const alen = blob.readUInt32LE(p);
        const enc = blob.readUInt32LE(p + 4);
        const clen = blob.readUInt32LE(p + 8);
        p += 12;
        const rawPayload = blob.subarray(p, p + clen);
        p += clen;
        const decoded = enc === 1 ? inflateSync(rawPayload) : rawPayload;
        h = mix(h, BigInt(code));
        h = mix(h, alen);
        if (code === 0x62) {
          for (let ei = 0; ei < alen; ei++) {
            h = mix(h, (decoded[ei] & 1) !== 0 ? 1n : 0n);
            elemCount += 1n;
          }
        } else if (code === 0x69 || code === 0x66) {
          for (let ei = 0; ei < alen; ei++) {
            h = mix(h, decoded.readUInt32LE(ei * 4));
            elemCount += 1n;
          }
        } else {
          for (let ei = 0; ei < alen; ei++) {
            h = mix(h, decoded.readBigUInt64LE(ei * 8));
            elemCount += 1n;
          }
        }
      } else {
        throw new Error(`Unknown prop tag: ${code}`);
      }
    }
    pos = propsEnd;
    stack.push(endOff);
  }
  if (!sawEnd) throw new Error('Missing EndFbx');
  h = mix(h, nodeCount);
  h = mix(h, propCount);
  h = mix(h, elemCount);
  return { h, nodeCount, propCount, elemCount };
}

function oracleOneCall(stream) {
  let pos = 0;
  let h = FNV_OFFSET;
  let scenes = 0n;
  let totalNodes = 0n;
  let totalProps = 0n;
  let totalElems = 0n;
  while (pos < stream.length) {
    const blen = stream.readUInt32BE(pos);
    pos += 4;
    const blob = stream.subarray(pos, pos + blen);
    pos += blen;
    h = mix(h, blen);
    const res = oracleFoldFbx(h, blob);
    h = res.h;
    totalNodes += res.nodeCount;
    totalProps += res.propCount;
    totalElems += res.elemCount;
    scenes += 1n;
  }
  h = mix(h, scenes);
  if (h === REJECTED) h = h ^ 1n;
  return { h, scenes, totalNodes, totalProps, totalElems };
}

// ---------------------------------------------------------------------------
// Generate fixture.bin
// ---------------------------------------------------------------------------

const scene74 = buildScene(7400, 0x18074001, 0);
const scene75 = buildScene(7500, 0x18075002, 1);

const frameParts = [];
for (const s of [scene74, scene75]) {
  const lp = Buffer.allocUnsafe(4);
  lp.writeUInt32BE(s.length, 0);
  frameParts.push(lp, s);
}
const fixture = Buffer.concat(frameParts);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash('sha256').update(fixture).digest('hex');
const oracle = oracleOneCall(fixture);

console.log(`Wrote ${OUT_PATH}`);
console.log(`  Scene 0 (v7400): ${scene74.length} bytes (${(scene74.length / 1024).toFixed(2)} KiB)`);
console.log(`  Scene 1 (v7500): ${scene75.length} bytes (${(scene75.length / 1024).toFixed(2)} KiB)`);
console.log(`  Total fixture  : ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  SHA-256        : ${sha256}`);
console.log(`  Stats          : scenes=${oracle.scenes}, nodes=${oracle.totalNodes}, props=${oracle.totalProps}, array_elems=${oracle.totalElems}`);
console.log(`  FNV-1a hex     : 0x${oracle.h.toString(16).padStart(16, '0')}`);
console.log(`  FNV-1a dec     : ${oracle.h.toString(10)}`);
