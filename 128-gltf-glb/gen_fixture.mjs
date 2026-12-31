#!/usr/bin/env node
// Deterministic fixture generator and independent Khronos glTF 2.0 + GLB oracle for 128-gltf-glb.
// Produces 6 complete GLB 2.0 files (u32_be length-prefixed, ~185 KiB total), each with:
//   - 16 nodes (mixed TRS + 4x4 column-major matrices in a valid acyclic tree)
//   - 6 multi-primitive meshes (2 primitives per mesh = 12 primitives per GLB)
//   - 4 PBR metallic-roughness materials (OPAQUE/MASK/BLEND, textures, emissive, doubleSided)
//   - 2 cameras (1 perspective, 1 orthographic), 1 skin (4 joints), 2 animations (LINEAR/STEP/CUBICSPLINE)
//   - 18 bufferViews & 18 accessors (POSITION VEC3 f32, NORMAL VEC3 f32, TEXCOORD_0 VEC2 f32,
//     INDICES U16/U32, MAT4 inverseBindMatrices, animation keyframes)
//   - Real binary BIN chunk populated with exact IEEE-754 little-endian f32 & U16/U32 geometry.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG (zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x517cc1b727220a95n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}
function nextRange(max) {
  return nextU32() % max;
}
// Exact dyadic rational in [-8.0, +7.875] (multiples of 1/8) — bit-exact in f32 and f64
function nextDyadic(minEighths = -64, maxEighths = 63) {
  const span = maxEighths - minEighths + 1;
  return (minEighths + nextRange(span)) / 8.0;
}

// ---------------------------------------------------------------------------
// IEEE-754 f32 bit conversion + FNV-1a 64-bit
// ---------------------------------------------------------------------------
const f32Buf = new ArrayBuffer(4);
const f32View = new DataView(f32Buf);
function f32ToBits(v) {
  f32View.setFloat32(0, v, true);
  return f32View.getUint32(0, true);
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function mixF32(h, v) {
  return mix(h, f32ToBits(v));
}

// ---------------------------------------------------------------------------
// Binary buffer writer
// ---------------------------------------------------------------------------
class BinBuilder {
  constructor() {
    this.chunks = [];
    this.len = 0;
  }
  align4() {
    const rem = this.len & 3;
    if (rem !== 0) {
      const pad = Buffer.alloc(4 - rem, 0);
      this.chunks.push(pad);
      this.len += 4 - rem;
    }
  }
  pushBuffer(buf) {
    const off = this.len;
    this.chunks.push(buf);
    this.len += buf.length;
    return { byteOffset: off, byteLength: buf.length };
  }
  finish() {
    this.align4();
    return Buffer.concat(this.chunks, this.len);
  }
}

function makeGeomGroup(bb, vertexCount, triCount, useU32Indices) {
  const posBuf = Buffer.alloc(vertexCount * 12);
  const normBuf = Buffer.alloc(vertexCount * 12);
  const uvBuf = Buffer.alloc(vertexCount * 8);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let v = 0; v < vertexCount; v++) {
    const x = nextDyadic(-64, 63);
    const y = nextDyadic(-64, 63);
    const z = nextDyadic(-64, 63);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;

    posBuf.writeFloatLE(x, v * 12);
    posBuf.writeFloatLE(y, v * 12 + 4);
    posBuf.writeFloatLE(z, v * 12 + 8);

    // Axis-aligned exact dyadic normals
    const axis = v % 3;
    const sign = (v & 1) === 0 ? 1.0 : -1.0;
    normBuf.writeFloatLE(axis === 0 ? sign : 0.0, v * 12);
    normBuf.writeFloatLE(axis === 1 ? sign : 0.0, v * 12 + 4);
    normBuf.writeFloatLE(axis === 2 ? sign : 0.0, v * 12 + 8);

    const u = (v % 16) / 16.0;
    const w = ((v >> 4) % 16) / 16.0;
    uvBuf.writeFloatLE(u, v * 8);
    uvBuf.writeFloatLE(w, v * 8 + 4);
  }

  const idxCount = triCount * 3;
  const idxBuf = Buffer.alloc(idxCount * (useU32Indices ? 4 : 2));
  for (let t = 0; t < triCount; t++) {
    const i0 = (t * 3 + nextRange(7)) % vertexCount;
    const i1 = (i0 + 1 + nextRange(5)) % vertexCount;
    const i2 = (i1 + 1 + nextRange(5)) % vertexCount;
    if (useU32Indices) {
      idxBuf.writeUInt32LE(i0, (t * 3) * 4);
      idxBuf.writeUInt32LE(i1, (t * 3 + 1) * 4);
      idxBuf.writeUInt32LE(i2, (t * 3 + 2) * 4);
    } else {
      idxBuf.writeUInt16LE(i0, (t * 3) * 2);
      idxBuf.writeUInt16LE(i1, (t * 3 + 1) * 2);
      idxBuf.writeUInt16LE(i2, (t * 3 + 2) * 2);
    }
  }

  bb.align4();
  const posSpan = bb.pushBuffer(posBuf);
  const normSpan = bb.pushBuffer(normBuf);
  const uvSpan = bb.pushBuffer(uvBuf);
  const idxSpan = bb.pushBuffer(idxBuf);
  bb.align4();

  return {
    vertexCount,
    idxCount,
    useU32Indices,
    posSpan,
    normSpan,
    uvSpan,
    idxSpan,
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
  };
}

function buildGlb(sceneId) {
  const bb = new BinBuilder();

  // 3 geometry groups -> 12 bufferViews (0..11) + 12 accessors (0..11)
  const gA = makeGeomGroup(bb, 224, 112, false); // U16 indices (336)
  const gB = makeGeomGroup(bb, 256, 128, true);  // U32 indices (384)
  const gC = makeGeomGroup(bb, 192, 96, false);  // U16 indices (288), explicit byteStride=12 on POS

  // Skin inverseBindMatrices (4 joints * 64B = 256B) -> bv/acc 12
  const ibmBuf = Buffer.alloc(4 * 64);
  for (let j = 0; j < 4; j++) {
    const base = j * 64;
    const tx = nextDyadic(-16, 16);
    const ty = nextDyadic(-16, 16);
    const tz = nextDyadic(-16, 16);
    const m = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      tx, ty, tz, 1,
    ];
    for (let k = 0; k < 16; k++) ibmBuf.writeFloatLE(m[k], base + k * 4);
  }
  bb.align4();
  const ibmSpan = bb.pushBuffer(ibmBuf);

  // Anim 0: 4 keyframes, CUBICSPLINE (input=4 scalar -> 16B, output=12 vec3 -> 144B) -> bv/acc 13, 14
  const a0InBuf = Buffer.alloc(4 * 4);
  for (let k = 0; k < 4; k++) a0InBuf.writeFloatLE(k * 0.5, k * 4);
  const a0OutBuf = Buffer.alloc(12 * 12);
  for (let k = 0; k < 12; k++) {
    a0OutBuf.writeFloatLE(nextDyadic(-8, 8), k * 12);
    a0OutBuf.writeFloatLE(nextDyadic(-8, 8), k * 12 + 4);
    a0OutBuf.writeFloatLE(nextDyadic(-8, 8), k * 12 + 8);
  }
  const a0InSpan = bb.pushBuffer(a0InBuf);
  const a0OutSpan = bb.pushBuffer(a0OutBuf);

  // Anim 1: 8 keyframes, input=8 scalar (32B), output0=8 vec4 (128B, STEP), output1=8 vec3 (96B, LINEAR) -> bv/acc 15, 16, 17
  const a1InBuf = Buffer.alloc(8 * 4);
  for (let k = 0; k < 8; k++) a1InBuf.writeFloatLE(k * 0.25, k * 4);
  const a1RotBuf = Buffer.alloc(8 * 16);
  const unitQuats = [
    [0, 0, 0, 1],
    [0, 0, 1, 0],
    [0, 1, 0, 0],
    [1, 0, 0, 0],
  ];
  for (let k = 0; k < 8; k++) {
    const q = unitQuats[(k + sceneId) % 4];
    a1RotBuf.writeFloatLE(q[0], k * 16);
    a1RotBuf.writeFloatLE(q[1], k * 16 + 4);
    a1RotBuf.writeFloatLE(q[2], k * 16 + 8);
    a1RotBuf.writeFloatLE(q[3], k * 16 + 12);
  }
  const a1ScaleBuf = Buffer.alloc(8 * 12);
  for (let k = 0; k < 8; k++) {
    a1ScaleBuf.writeFloatLE(1.0 + (k % 4) * 0.25, k * 12);
    a1ScaleBuf.writeFloatLE(1.0 + ((k + 1) % 4) * 0.25, k * 12 + 4);
    a1ScaleBuf.writeFloatLE(1.0 + ((k + 2) % 4) * 0.25, k * 12 + 8);
  }
  const a1InSpan = bb.pushBuffer(a1InBuf);
  const a1RotSpan = bb.pushBuffer(a1RotBuf);
  const a1ScaleSpan = bb.pushBuffer(a1ScaleBuf);

  const binBuf = bb.finish();

  const bufferViews = [
    // Group A (0..3)
    { buffer: 0, byteOffset: gA.posSpan.byteOffset, byteLength: gA.posSpan.byteLength, target: 34962 },
    { buffer: 0, byteOffset: gA.normSpan.byteOffset, byteLength: gA.normSpan.byteLength, target: 34962 },
    { buffer: 0, byteOffset: gA.uvSpan.byteOffset, byteLength: gA.uvSpan.byteLength, target: 34962 },
    { buffer: 0, byteOffset: gA.idxSpan.byteOffset, byteLength: gA.idxSpan.byteLength, target: 34963 },
    // Group B (4..7)
    { buffer: 0, byteOffset: gB.posSpan.byteOffset, byteLength: gB.posSpan.byteLength, target: 34962 },
    { buffer: 0, byteOffset: gB.normSpan.byteOffset, byteLength: gB.normSpan.byteLength, target: 34962 },
    { buffer: 0, byteOffset: gB.uvSpan.byteOffset, byteLength: gB.uvSpan.byteLength, target: 34962 },
    { buffer: 0, byteOffset: gB.idxSpan.byteOffset, byteLength: gB.idxSpan.byteLength, target: 34963 },
    // Group C (8..11) — explicit byteStride: 12 on POSITION
    { buffer: 0, byteOffset: gC.posSpan.byteOffset, byteLength: gC.posSpan.byteLength, byteStride: 12, target: 34962 },
    { buffer: 0, byteOffset: gC.normSpan.byteOffset, byteLength: gC.normSpan.byteLength, target: 34962 },
    { buffer: 0, byteOffset: gC.uvSpan.byteOffset, byteLength: gC.uvSpan.byteLength, target: 34962 },
    { buffer: 0, byteOffset: gC.idxSpan.byteOffset, byteLength: gC.idxSpan.byteLength, target: 34963 },
    // Skin & Animations (12..17)
    { buffer: 0, byteOffset: ibmSpan.byteOffset, byteLength: ibmSpan.byteLength },
    { buffer: 0, byteOffset: a0InSpan.byteOffset, byteLength: a0InSpan.byteLength },
    { buffer: 0, byteOffset: a0OutSpan.byteOffset, byteLength: a0OutSpan.byteLength },
    { buffer: 0, byteOffset: a1InSpan.byteOffset, byteLength: a1InSpan.byteLength },
    { buffer: 0, byteOffset: a1RotSpan.byteOffset, byteLength: a1RotSpan.byteLength },
    { buffer: 0, byteOffset: a1ScaleSpan.byteOffset, byteLength: a1ScaleSpan.byteLength },
  ];

  const accessors = [
    // Group A (0..3)
    { bufferView: 0, componentType: 5126, count: gA.vertexCount, type: "VEC3", min: gA.min, max: gA.max },
    { bufferView: 1, componentType: 5126, count: gA.vertexCount, type: "VEC3" },
    { bufferView: 2, componentType: 5126, count: gA.vertexCount, type: "VEC2" },
    { bufferView: 3, componentType: 5123, count: gA.idxCount, type: "SCALAR" },
    // Group B (4..7)
    { bufferView: 4, componentType: 5126, count: gB.vertexCount, type: "VEC3", min: gB.min, max: gB.max },
    { bufferView: 5, componentType: 5126, count: gB.vertexCount, type: "VEC3" },
    { bufferView: 6, componentType: 5126, count: gB.vertexCount, type: "VEC2" },
    { bufferView: 7, componentType: 5125, count: gB.idxCount, type: "SCALAR" },
    // Group C (8..11)
    { bufferView: 8, componentType: 5126, count: gC.vertexCount, type: "VEC3", min: gC.min, max: gC.max },
    { bufferView: 9, componentType: 5126, count: gC.vertexCount, type: "VEC3" },
    { bufferView: 10, componentType: 5126, count: gC.vertexCount, type: "VEC2" },
    { bufferView: 11, componentType: 5123, count: gC.idxCount, type: "SCALAR" },
    // Skin & Animations (12..17)
    { bufferView: 12, componentType: 5126, count: 4, type: "MAT4" },
    { bufferView: 13, componentType: 5126, count: 4, type: "SCALAR", min: [0.0], max: [1.5] },
    { bufferView: 14, componentType: 5126, count: 12, type: "VEC3" },
    { bufferView: 15, componentType: 5126, count: 8, type: "SCALAR", min: [0.0], max: [1.75] },
    { bufferView: 16, componentType: 5126, count: 8, type: "VEC4" },
    { bufferView: 17, componentType: 5126, count: 8, type: "VEC3" },
  ];

  // 6 multi-primitive meshes (2 primitives each = 12 primitives per GLB)
  const primDef = (grpIdx, matIdx) => {
    const base = grpIdx * 4;
    return {
      attributes: {
        POSITION: base,
        NORMAL: base + 1,
        TEXCOORD_0: base + 2,
      },
      indices: base + 3,
      material: matIdx,
      mode: 4,
    };
  };
  const meshes = [
    { name: `Mesh_${sceneId}_0`, primitives: [primDef(0, 0), primDef(1, 1)] },
    { name: `Mesh_${sceneId}_1`, primitives: [primDef(1, 2), primDef(2, 3)] },
    { name: `Mesh_${sceneId}_2`, primitives: [primDef(2, 0), primDef(0, 1)] },
    { name: `Mesh_${sceneId}_3`, primitives: [primDef(0, 2), primDef(2, 3)] },
    { name: `Mesh_${sceneId}_4`, primitives: [primDef(1, 0), primDef(0, 3)] },
    { name: `Mesh_${sceneId}_5`, primitives: [primDef(2, 1), primDef(1, 2)] },
  ];

  // 4 PBR materials + 2 textures + 2 samplers + 2 images
  const alphaModes = ["OPAQUE", "MASK", "BLEND", "OPAQUE"];
  const materials = [];
  for (let m = 0; m < 4; m++) {
    const mat = {
      name: `Mat_${sceneId}_${m}`,
      pbrMetallicRoughness: {
        baseColorFactor: [
          (1 + ((sceneId + m) % 8)) / 8.0,
          (1 + ((sceneId + m * 2) % 8)) / 8.0,
          (1 + ((sceneId + m * 3) % 8)) / 8.0,
          1.0,
        ],
        metallicFactor: ((m + sceneId) % 5) * 0.25,
        roughnessFactor: (1 + ((m + sceneId) % 4)) * 0.25,
      },
      emissiveFactor: [((m & 1) * 0.25), ((m >> 1) * 0.125), 0.0],
      alphaMode: alphaModes[m],
      doubleSided: (m + sceneId) % 2 === 1,
    };
    if (m === 1) mat.alphaCutoff = 0.25 + (sceneId % 4) * 0.125;
    if (m % 2 === 0) {
      mat.pbrMetallicRoughness.baseColorTexture = { index: m >> 1, texCoord: 0 };
    }
    materials.push(mat);
  }

  // 16-node acyclic hierarchy (roots: 0, 1; mix of TRS and 4x4 matrices)
  const makeTrsNode = (name, children, extra = {}) => ({
    name,
    ...(children.length > 0 ? { children } : {}),
    translation: [nextDyadic(-32, 32), nextDyadic(-32, 32), nextDyadic(-32, 32)],
    rotation: unitQuats[nextRange(4)],
    scale: [0.5 + nextRange(4) * 0.25, 0.5 + nextRange(4) * 0.25, 0.5 + nextRange(4) * 0.25],
    ...extra,
  });
  const makeMatNode = (name, children, extra = {}) => {
    const sx = 0.5 + nextRange(4) * 0.25;
    const sy = 0.5 + nextRange(4) * 0.25;
    const sz = 0.5 + nextRange(4) * 0.25;
    const tx = nextDyadic(-32, 32);
    const ty = nextDyadic(-32, 32);
    const tz = nextDyadic(-32, 32);
    return {
      name,
      ...(children.length > 0 ? { children } : {}),
      matrix: [
        sx, 0, 0, 0,
        0, sy, 0, 0,
        0, 0, sz, 0,
        tx, ty, tz, 1,
      ],
      ...extra,
    };
  };

  // Tree:
  // 0 -> [2, 3, 4], 1 -> [5, 6]
  // 2 -> [7, 8], 3 -> [9, 10], 4 -> [11]
  // 5 -> [12, 13], 6 -> [14, 15]
  const nodes = [
    makeTrsNode(`N_${sceneId}_00`, [2, 3, 4], { mesh: 0, skin: 0 }),
    makeMatNode(`N_${sceneId}_01`, [5, 6], { camera: 0 }),
    makeTrsNode(`N_${sceneId}_02`, [7, 8], { mesh: 1 }),
    makeTrsNode(`N_${sceneId}_03`, [9, 10], { mesh: 2 }),
    makeTrsNode(`N_${sceneId}_04`, [11], { mesh: 3 }),
    makeMatNode(`N_${sceneId}_05`, [12, 13], { mesh: 4 }),
    makeMatNode(`N_${sceneId}_06`, [14, 15], { mesh: 5 }),
    makeTrsNode(`N_${sceneId}_07_J0`, [], { mesh: 0 }),
    makeTrsNode(`N_${sceneId}_08_J1`, [], { mesh: 1 }),
    makeTrsNode(`N_${sceneId}_09_J2`, [], { mesh: 2 }),
    makeTrsNode(`N_${sceneId}_10_J3`, [], { mesh: 3 }),
    makeTrsNode(`N_${sceneId}_11`, [], { mesh: 4 }),
    makeMatNode(`N_${sceneId}_12`, [], { mesh: 5 }),
    makeMatNode(`N_${sceneId}_13_Cam`, [], { camera: 1 }),
    makeTrsNode(`N_${sceneId}_14`, [], { mesh: 0 }),
    makeTrsNode(`N_${sceneId}_15`, [], { mesh: 2 }),
  ];

  const doc = {
    asset: { version: "2.0", generator: `gltf_glb_bench_${sceneId}` },
    scene: 0,
    scenes: [{ name: `Scene_${sceneId}`, nodes: [0, 1] }],
    nodes,
    meshes,
    materials,
    textures: [
      { sampler: 0, source: 0, name: "TexAlbedo" },
      { sampler: 1, source: 1, name: "TexRough" },
    ],
    samplers: [
      { magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 },
      { magFilter: 9728, minFilter: 9729, wrapS: 33071, wrapT: 33648 },
    ],
    images: [
      { uri: `albedo_${sceneId}.png` },
      { uri: `rough_${sceneId}.png` },
    ],
    cameras: [
      {
        name: "MainPerspective",
        type: "perspective",
        perspective: { aspectRatio: 1.5, yfov: 0.75, zfar: 128.0, znear: 0.125 },
      },
      {
        name: "HudOrtho",
        type: "orthographic",
        orthographic: { xmag: 4.0, ymag: 2.0, zfar: 64.0, znear: 0.25 },
      },
    ],
    skins: [
      {
        name: `Skin_${sceneId}`,
        inverseBindMatrices: 12,
        skeleton: 0,
        joints: [7, 8, 9, 10],
      },
    ],
    animations: [
      {
        name: `AnimMove_${sceneId}`,
        samplers: [
          { input: 13, interpolation: "CUBICSPLINE", output: 14 },
        ],
        channels: [
          { sampler: 0, target: { node: 2, path: "translation" } },
        ],
      },
      {
        name: `AnimSpinScale_${sceneId}`,
        samplers: [
          { input: 15, interpolation: "STEP", output: 16 },
          { input: 15, interpolation: "LINEAR", output: 17 },
        ],
        channels: [
          { sampler: 0, target: { node: 3, path: "rotation" } },
          { sampler: 1, target: { node: 4, path: "scale" } },
        ],
      },
    ],
    buffers: [{ byteLength: binBuf.length }],
    bufferViews,
    accessors,
  };

  // Encode GLB 2.0 with 4-byte alignment padding (0x20 for JSON, 0x00 for BIN)
  const jsonRaw = Buffer.from(JSON.stringify(doc), "utf8");
  const jsonPad = (4 - (jsonRaw.length & 3)) & 3;
  const jsonChunkLen = jsonRaw.length + jsonPad;

  const binPad = (4 - (binBuf.length & 3)) & 3;
  const binChunkLen = binBuf.length + binPad;

  const totalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;
  const glb = Buffer.alloc(totalLen);
  let off = 0;

  // GLB Header
  glb.writeUInt32LE(0x46546c67, off); off += 4;
  glb.writeUInt32LE(2, off); off += 4;
  glb.writeUInt32LE(totalLen, off); off += 4;

  // JSON chunk
  glb.writeUInt32LE(jsonChunkLen, off); off += 4;
  glb.writeUInt32LE(0x4e4f534a, off); off += 4;
  jsonRaw.copy(glb, off); off += jsonRaw.length;
  for (let i = 0; i < jsonPad; i++) glb[off++] = 0x20;

  // BIN chunk
  glb.writeUInt32LE(binChunkLen, off); off += 4;
  glb.writeUInt32LE(0x004e4942, off); off += 4;
  binBuf.copy(glb, off); off += binBuf.length;
  for (let i = 0; i < binPad; i++) glb[off++] = 0x00;

  return glb;
}

// ---------------------------------------------------------------------------
// Independent JS wire oracle (parses raw fixture.bin bytes -> FNV-1a u64)
// ---------------------------------------------------------------------------
function oracleOneCall(data) {
  let pos = 0;
  let count = 0;
  let h = FNV_OFFSET;

  while (pos < data.length) {
    if (data.length - pos < 4) return REJECTED;
    const glbLen = data.readUInt32BE(pos);
    pos += 4;
    if (glbLen === 0 || data.length - pos < glbLen) return REJECTED;
    const glb = data.subarray(pos, pos + glbLen);
    pos += glbLen;

    // Parse GLB header + JSON + BIN
    if (glb.length < 20) return REJECTED;
    if (glb.readUInt32LE(0) !== 0x46546c67) return REJECTED;
    if (glb.readUInt32LE(4) !== 2) return REJECTED;
    const declLen = glb.readUInt32LE(8);
    if (declLen > glb.length) return REJECTED;

    const jsonLen = glb.readUInt32LE(12);
    if (glb.readUInt32LE(16) !== 0x4e4f534a) return REJECTED;
    const jsonBytes = glb.subarray(20, 20 + jsonLen);
    const binHdrOff = 20 + jsonLen;
    if (declLen - binHdrOff < 8) return REJECTED;
    const binLen = glb.readUInt32LE(binHdrOff);
    if (glb.readUInt32LE(binHdrOff + 4) !== 0x004e4942) return REJECTED;
    const bin = glb.subarray(binHdrOff + 8, binHdrOff + 8 + binLen);

    const doc = JSON.parse(jsonBytes.toString("utf8"));

    // 1. Fold section counts
    h = mix(h, (doc.scenes ?? []).length);
    h = mix(h, (doc.nodes ?? []).length);
    h = mix(h, (doc.meshes ?? []).length);
    h = mix(h, (doc.materials ?? []).length);
    h = mix(h, (doc.cameras ?? []).length);
    h = mix(h, (doc.skins ?? []).length);
    h = mix(h, (doc.animations ?? []).length);
    h = mix(h, (doc.bufferViews ?? []).length);
    h = mix(h, (doc.accessors ?? []).length);

    // 2. Default scene + scenes
    h = mix(h, doc.scene !== undefined ? doc.scene + 1 : 0);
    for (const sc of doc.scenes ?? []) {
      const nds = sc.nodes ?? [];
      h = mix(h, nds.length);
      for (const n of nds) h = mix(h, n);
    }

    // 3. Nodes + transforms
    for (const nd of doc.nodes ?? []) {
      const ch = nd.children ?? [];
      h = mix(h, ch.length);
      for (const c of ch) h = mix(h, c);
      h = mix(h, nd.mesh !== undefined ? nd.mesh + 1 : 0);
      h = mix(h, nd.camera !== undefined ? nd.camera + 1 : 0);
      h = mix(h, nd.skin !== undefined ? nd.skin + 1 : 0);
      if (nd.matrix !== undefined) {
        h = mix(h, 1);
        for (let k = 0; k < 16; k++) h = mixF32(h, nd.matrix[k]);
      } else {
        h = mix(h, 2);
        const tr = nd.translation ?? [0, 0, 0];
        const ro = nd.rotation ?? [0, 0, 0, 1];
        const sc = nd.scale ?? [1, 1, 1];
        for (let k = 0; k < 3; k++) h = mixF32(h, tr[k]);
        for (let k = 0; k < 4; k++) h = mixF32(h, ro[k]);
        for (let k = 0; k < 3; k++) h = mixF32(h, sc[k]);
      }
    }

    // 4. PBR materials
    for (const mat of doc.materials ?? []) {
      const pbr = mat.pbrMetallicRoughness ?? {};
      const bcf = pbr.baseColorFactor ?? [1, 1, 1, 1];
      for (let k = 0; k < 4; k++) h = mixF32(h, bcf[k]);
      h = mixF32(h, pbr.metallicFactor ?? 1.0);
      h = mixF32(h, pbr.roughnessFactor ?? 1.0);
      const em = mat.emissiveFactor ?? [0, 0, 0];
      for (let k = 0; k < 3; k++) h = mixF32(h, em[k]);
      const am = mat.alphaMode ?? "OPAQUE";
      h = mix(h, am === "OPAQUE" ? 0 : am === "MASK" ? 1 : 2);
      h = mixF32(h, mat.alphaCutoff ?? 0.5);
      h = mix(h, mat.doubleSided ? 1 : 0);
      if (pbr.baseColorTexture) {
        const ti = pbr.baseColorTexture;
        h = mix(h, (ti.index + 1) | ((ti.texCoord ?? 0) << 16));
      } else {
        h = mix(h, 0);
      }
    }

    // 5. Cameras
    for (const cam of doc.cameras ?? []) {
      if (cam.type === "perspective") {
        const p = cam.perspective;
        h = mix(h, 1);
        h = mixF32(h, p.yfov);
        h = mixF32(h, p.znear);
        h = mixF32(h, p.aspectRatio ?? 0.0);
        h = mixF32(h, p.zfar ?? 0.0);
      } else {
        const o = cam.orthographic;
        h = mix(h, 2);
        h = mixF32(h, o.xmag);
        h = mixF32(h, o.ymag);
        h = mixF32(h, o.znear);
        h = mixF32(h, o.zfar);
      }
    }

    // 6. Skins
    for (const sk of doc.skins ?? []) {
      h = mix(h, sk.joints.length);
      for (const j of sk.joints) h = mix(h, j);
      h = mix(h, sk.skeleton !== undefined ? sk.skeleton + 1 : 0);
      h = mix(h, sk.inverseBindMatrices !== undefined ? sk.inverseBindMatrices + 1 : 0);
    }

    // 7. Animations
    for (const an of doc.animations ?? []) {
      h = mix(h, an.samplers.length);
      for (const smp of an.samplers) {
        h = mix(h, smp.input);
        h = mix(h, smp.output);
        const it = smp.interpolation ?? "LINEAR";
        h = mix(h, it === "LINEAR" ? 0 : it === "STEP" ? 1 : 2);
      }
      h = mix(h, an.channels.length);
      for (const ch of an.channels) {
        h = mix(h, ch.sampler);
        h = mix(h, ch.target.node !== undefined ? ch.target.node + 1 : 0);
        const p = ch.target.path;
        h = mix(h, p === "translation" ? 0 : p === "rotation" ? 1 : p === "scale" ? 2 : 3);
      }
    }

    // 8. Meshes + Primitives + Binary Geometry (POSITION f32 bits + INDICES u16/u32)
    for (const mesh of doc.meshes ?? []) {
      h = mix(h, mesh.primitives.length);
      for (const prim of mesh.primitives) {
        h = mix(h, prim.mode ?? 4);
        h = mix(h, prim.material !== undefined ? prim.material + 1 : 0);

        // POSITION VEC3 f32
        const posAcc = doc.accessors[prim.attributes.POSITION];
        const posBv = doc.bufferViews[posAcc.bufferView];
        const posStride = posBv.byteStride ?? 12;
        const posStart = (posBv.byteOffset ?? 0) + (posAcc.byteOffset ?? 0);
        let vCount = 0;
        for (let i = 0; i < posAcc.count; i++) {
          const off = posStart + i * posStride;
          h = mix(h, bin.readUInt32LE(off));
          h = mix(h, bin.readUInt32LE(off + 4));
          h = mix(h, bin.readUInt32LE(off + 8));
          vCount++;
        }
        h = mix(h, vCount);

        // INDICES U16 / U32
        const idxAcc = doc.accessors[prim.indices];
        const idxBv = doc.bufferViews[idxAcc.bufferView];
        const idxStart = (idxBv.byteOffset ?? 0) + (idxAcc.byteOffset ?? 0);
        let iCount = 0;
        for (let i = 0; i < idxAcc.count; i++) {
          let val;
          if (idxAcc.componentType === 5121) {
            val = bin[idxStart + i];
          } else if (idxAcc.componentType === 5123) {
            val = bin.readUInt16LE(idxStart + i * 2);
          } else {
            val = bin.readUInt32LE(idxStart + i * 4);
          }
          h = mix(h, val);
          iCount++;
        }
        h = mix(h, iCount);
      }
    }

    count++;
  }

  if (count === 0) return REJECTED;
  return mix(h, count);
}

// ---------------------------------------------------------------------------
// Emit 6 u32_be length-prefixed GLB 2.0 files to fixture.bin
// ---------------------------------------------------------------------------
const parts = [];
let totalGlbBytes = 0;
for (let i = 0; i < 6; i++) {
  const glb = buildGlb(i);
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32BE(glb.length, 0);
  parts.push(hdr, glb);
  totalGlbBytes += glb.length;
}
const fixture = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
const checksum = oracleOneCall(fixture);
console.log(`wrote ${OUT_PATH}`);
console.log(`  glbs: 6, total_bytes: ${fixture.length} (glb_payload: ${totalGlbBytes})`);
console.log(`  sha256: ${sha256}`);
console.log(`  oracle_checksum_hex: 0x${checksum.toString(16).padStart(16, "0")}`);
console.log(`  oracle_checksum_dec: ${checksum.toString(10)}`);
