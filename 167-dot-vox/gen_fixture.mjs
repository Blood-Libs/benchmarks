#!/usr/bin/env node
// Deterministic fixture generator & independent wire-format FNV-1a 64-bit oracle
// for 167-dot-vox (MagicaVoxel .vox v150 / v200 3D voxel scenes).
//
// Produces fixture.bin (~250 KiB): length-prefixed stream of 12 realistic .vox scenes
// totaling ~50,000 voxels, multi-model SIZE+XYZI, nTRN/nGRP/nSHP scene graphs with
// multi-frame _t/_r/_f animations covering all 48 signed permutation matrices, LAYR,
// custom & default RGBA palettes, custom & default IMAP, MATL PBR materials, and
// v200 extension chunks (rOBJ, rCAM, NOTE).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Official MagicaVoxel default 256-color palette (little-endian 0xAABBGGRR).
const DEFAULT_PALETTE_U32 = new Uint32Array([
  0xffffffff, 0xffccffff, 0xff99ffff, 0xff66ffff, 0xff33ffff, 0xff00ffff, 0xffffccff, 0xffccccff,
  0xff99ccff, 0xff66ccff, 0xff33ccff, 0xff00ccff, 0xffff99ff, 0xffcc99ff, 0xff9999ff, 0xff6699ff,
  0xff3399ff, 0xff0099ff, 0xffff66ff, 0xffcc66ff, 0xff9966ff, 0xff6666ff, 0xff3366ff, 0xff0066ff,
  0xffff33ff, 0xffcc33ff, 0xff9933ff, 0xff6633ff, 0xff3333ff, 0xff0033ff, 0xffff00ff, 0xffcc00ff,
  0xff9900ff, 0xff6600ff, 0xff3300ff, 0xff0000ff, 0xffffffcc, 0xffccffcc, 0xff99ffcc, 0xff66ffcc,
  0xff33ffcc, 0xff00ffcc, 0xffffcccc, 0xffcccccc, 0xff99cccc, 0xff66cccc, 0xff33cccc, 0xff00cccc,
  0xffff99cc, 0xffcc99cc, 0xff9999cc, 0xff6699cc, 0xff3399cc, 0xff0099cc, 0xffff66cc, 0xffcc66cc,
  0xff9966cc, 0xff6666cc, 0xff3366cc, 0xff0066cc, 0xffff33cc, 0xffcc33cc, 0xff9933cc, 0xff6633cc,
  0xff3333cc, 0xff0033cc, 0xffff00cc, 0xffcc00cc, 0xff9900cc, 0xff6600cc, 0xff3300cc, 0xff0000cc,
  0xffffff99, 0xffccff99, 0xff99ff99, 0xff66ff99, 0xff33ff99, 0xff00ff99, 0xffffcc99, 0xffcccc99,
  0xff99cc99, 0xff66cc99, 0xff33cc99, 0xff00cc99, 0xffff9999, 0xffcc9999, 0xff999999, 0xff669999,
  0xff339999, 0xff009999, 0xffff6699, 0xffcc6699, 0xff996699, 0xff666699, 0xff336699, 0xff006699,
  0xffff3399, 0xffcc3399, 0xff993399, 0xff663399, 0xff333399, 0xff003399, 0xffff0099, 0xffcc0099,
  0xff990099, 0xff660099, 0xff330099, 0xff000099, 0xffffff66, 0xffccff66, 0xff99ff66, 0xff66ff66,
  0xff33ff66, 0xff00ff66, 0xffffcc66, 0xffcccc66, 0xff99cc66, 0xff66cc66, 0xff33cc66, 0xff00cc66,
  0xffff9966, 0xffcc9966, 0xff999966, 0xff669966, 0xff339966, 0xff009966, 0xffff6666, 0xffcc6666,
  0xff996666, 0xff666666, 0xff336666, 0xff006666, 0xffff3366, 0xffcc3366, 0xff993366, 0xff663366,
  0xff333366, 0xff003366, 0xffff0066, 0xffcc0066, 0xff990066, 0xff660066, 0xff330066, 0xff000066,
  0xffffff33, 0xffccff33, 0xff99ff33, 0xff66ff33, 0xff33ff33, 0xff00ff33, 0xffffcc33, 0xffcccc33,
  0xff99cc33, 0xff66cc33, 0xff33cc33, 0xff00cc33, 0xffff9933, 0xffcc9933, 0xff999933, 0xff669933,
  0xff339933, 0xff009933, 0xffff6633, 0xffcc6633, 0xff996633, 0xff666633, 0xff336633, 0xff006633,
  0xffff3333, 0xffcc3333, 0xff993333, 0xff663333, 0xff333333, 0xff003333, 0xffff0033, 0xffcc0033,
  0xff990033, 0xff660033, 0xff330033, 0xff000033, 0xffffff00, 0xffccff00, 0xff99ff00, 0xff66ff00,
  0xff33ff00, 0xff00ff00, 0xffffcc00, 0xffcccc00, 0xff99cc00, 0xff66cc00, 0xff33cc00, 0xff00cc00,
  0xffff9900, 0xffcc9900, 0xff999900, 0xff669900, 0xff339900, 0xff009900, 0xffff6600, 0xffcc6600,
  0xff996600, 0xff666600, 0xff336600, 0xff006600, 0xffff3300, 0xffcc3300, 0xff993300, 0xff663300,
  0xff333300, 0xff003300, 0xffff0000, 0xffcc0000, 0xff990000, 0xff660000, 0xff330000, 0xff0000ee,
  0xff0000dd, 0xff0000bb, 0xff0000aa, 0xff000088, 0xff000077, 0xff000055, 0xff000044, 0xff000022,
  0xff000011, 0xff00ee00, 0xff00dd00, 0xff00bb00, 0xff00aa00, 0xff008800, 0xff007700, 0xff005500,
  0xff004400, 0xff002200, 0xff001100, 0xffee0000, 0xffdd0000, 0xffbb0000, 0xffaa0000, 0xff880000,
  0xff770000, 0xff550000, 0xff440000, 0xff220000, 0xff110000, 0xffeeeeee, 0xffdddddd, 0xffbbbbbb,
  0xffaaaaaa, 0xff888888, 0xff777777, 0xff555555, 0xff444444, 0xff222222, 0xff111111, 0x00000000,
]);

const DEFAULT_INDEX_MAP = new Uint8Array(256);
for (let i = 0; i < 256; i++) DEFAULT_INDEX_MAP[i] = (i + 1) & 0xff;

// All 48 valid MagicaVoxel _r signed permutation matrix bytes.
const VALID_ROTATIONS = [];
for (const perm of [0x04, 0x08, 0x09, 0x01, 0x02, 0x06]) {
  for (let sign = 0; sign < 8; sign++) {
    VALID_ROTATIONS.push(perm | (sign << 4));
  }
}

// Deterministic xorshift32 PRNG.
function makeRng(seed) {
  let state = seed >>> 0;
  return {
    next() {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state >>> 0;
    },
    range(lo, hi) {
      return lo + (this.next() % (hi - lo + 1));
    },
  };
}

// Binary writers.
function u32le(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
}

function i32le(v) {
  const b = Buffer.alloc(4);
  b.writeInt32LE(v | 0, 0);
  return b;
}

function voxString(s) {
  const sb = Buffer.from(s, "utf8");
  return Buffer.concat([u32le(sb.length), sb]);
}

function voxDict(entries) {
  const parts = [u32le(entries.length)];
  for (const [k, v] of entries) {
    parts.push(voxString(k), voxString(v));
  }
  return Buffer.concat(parts);
}

function leafChunk(id, content) {
  return Buffer.concat([Buffer.from(id, "ascii"), u32le(content.length), u32le(0), content]);
}

function buildModelChunks(sx, sy, sz, voxels) {
  const sizeContent = Buffer.concat([u32le(sx), u32le(sy), u32le(sz)]);
  const xyzi = Buffer.alloc(4 + voxels.length * 4);
  xyzi.writeUInt32LE(voxels.length, 0);
  for (let i = 0; i < voxels.length; i++) {
    const v = voxels[i];
    const off = 4 + i * 4;
    xyzi[off] = v[0] & 0xff;
    xyzi[off + 1] = v[1] & 0xff;
    xyzi[off + 2] = v[2] & 0xff;
    xyzi[off + 3] = v[3] & 0xff; // 1..255 wire color index
  }
  return Buffer.concat([leafChunk("SIZE", sizeContent), leafChunk("XYZI", xyzi)]);
}

function buildTrnChunk(nodeId, attrs, childId, layerId, frames) {
  const parts = [
    u32le(nodeId),
    voxDict(attrs),
    u32le(childId),
    i32le(-1),
    u32le(layerId >>> 0),
    u32le(frames.length),
  ];
  for (const f of frames) parts.push(voxDict(f));
  return leafChunk("nTRN", Buffer.concat(parts));
}

function buildGrpChunk(nodeId, attrs, children) {
  const parts = [u32le(nodeId), voxDict(attrs), u32le(children.length)];
  for (const c of children) parts.push(u32le(c));
  return leafChunk("nGRP", Buffer.concat(parts));
}

function buildShpChunk(nodeId, attrs, models) {
  const parts = [u32le(nodeId), voxDict(attrs), u32le(models.length)];
  for (const m of models) {
    parts.push(u32le(m.modelId), voxDict(m.attrs));
  }
  return leafChunk("nSHP", Buffer.concat(parts));
}

function buildLayrChunk(id, attrs) {
  return leafChunk("LAYR", Buffer.concat([u32le(id), voxDict(attrs), i32le(-1)]));
}

function buildMatlChunk(id, props) {
  return leafChunk("MATL", Buffer.concat([u32le(id), voxDict(props)]));
}

function buildRgbaChunk(rng, themeOffset) {
  const buf = Buffer.alloc(1024);
  for (let i = 0; i < 255; i++) {
    const base = DEFAULT_PALETTE_U32[i];
    const r = ((base & 0xff) + themeOffset * 17 + (rng.next() % 19)) & 0xff;
    const g = (((base >>> 8) & 0xff) + themeOffset * 29 + (rng.next() % 17)) & 0xff;
    const b = (((base >>> 16) & 0xff) + themeOffset * 43 + (rng.next() % 23)) & 0xff;
    const a = i > 235 ? 180 : 255;
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = a;
  }
  // slot 255 unused
  buf[255 * 4] = 0;
  buf[255 * 4 + 1] = 0;
  buf[255 * 4 + 2] = 0;
  buf[255 * 4 + 3] = 0;
  return leafChunk("RGBA", buf);
}

function buildImapChunk(seed) {
  const buf = Buffer.alloc(256);
  const shift = (seed * 7 + 3) & 0xff;
  for (let i = 0; i < 256; i++) {
    buf[i] = ((i + 1 + shift) & 0xff);
  }
  return leafChunk("IMAP", buf);
}

function buildRobjChunk(attrs) {
  return leafChunk("rOBJ", voxDict(attrs));
}

function buildRcamChunk(id, attrs) {
  return leafChunk("rCAM", Buffer.concat([i32le(id), voxDict(attrs)]));
}

function buildNoteChunk(names) {
  const parts = [u32le(names.length)];
  for (const nm of names) parts.push(voxString(nm));
  return leafChunk("NOTE", Buffer.concat(parts));
}

function generateVoxelGeometry(rng, sx, sy, sz, targetCount, colorLo, colorHi, shapeMode) {
  const voxels = [];
  const seen = new Set();
  const cx = sx / 2;
  const cy = sy / 2;
  const cz = sz / 2;

  function addVoxel(x, y, z, color) {
    if (x < 0 || x >= sx || y < 0 || y >= sy || z < 0 || z >= sz) return false;
    const key = (x << 16) | (y << 8) | z;
    if (seen.has(key)) return false;
    seen.add(key);
    const ci = Math.max(1, Math.min(255, color));
    voxels.push([x, y, z, ci]);
    return true;
  }

  // Deterministic geometric shell/heightmap/cluster patterns for realistic voxel distributions.
  for (let x = 0; x < sx && voxels.length < targetCount; x++) {
    for (let y = 0; y < sy && voxels.length < targetCount; y++) {
      for (let z = 0; z < sz && voxels.length < targetCount; z++) {
        let hit = false;
        if (shapeMode === 0) {
          // Hollow architectural box + crenellations
          const border = x === 0 || x === sx - 1 || y === 0 || y === sy - 1 || z === 0 || z === sz - 1;
          const pillar = (x % 4 === 0) && (y % 4 === 0);
          hit = border || pillar;
        } else if (shapeMode === 1) {
          // Heightmap terrain
          const h = Math.floor((sz * 0.4) + Math.sin(x * 0.25) * (sz * 0.22) + Math.cos(y * 0.22) * (sz * 0.22));
          hit = z <= h && (z >= h - 3 || z === 0);
        } else if (shapeMode === 2) {
          // Organic ellipsoid / crystal shell
          const dx = (x - cx) / (sx * 0.48);
          const dy = (y - cy) / (sy * 0.48);
          const dz = (z - cz) / (sz * 0.48);
          const d2 = dx * dx + dy * dy + dz * dz;
          hit = d2 <= 1.0 && d2 >= 0.42;
        } else {
          // Mechanical stepped frame / struts
          const dx = Math.abs(x - cx);
          const dy = Math.abs(y - cy);
          const dz = Math.abs(z - cz);
          hit = (dx <= sx * 0.25 && dy <= sy * 0.45) || (dy <= sy * 0.2 && dz <= sz * 0.45) || (z % 5 === 0 && dx + dy < sx * 0.55);
        }
        if (hit && ((rng.next() & 7) < 7)) {
          const ci = colorLo + ((x * 3 + y * 5 + z * 7 + (rng.next() % 5)) % (colorHi - colorLo + 1));
          addVoxel(x, y, z, ci);
        }
      }
    }
  }

  // Top up to exact targetCount deterministically so voxel totals hit ~50,000 cleanly.
  let guard = 0;
  while (voxels.length < targetCount && guard < targetCount * 20) {
    guard++;
    const x = rng.next() % sx;
    const y = rng.next() % sy;
    const z = rng.next() % sz;
    const ci = rng.range(colorLo, colorHi);
    addVoxel(x, y, z, ci);
  }
  return voxels;
}

const SCENE_SPECS = [
  { name: "castle_tower",    ver: 150, models: [[28, 28, 40, 1500, 0], [32, 32, 16, 1300, 0], [16, 16, 28, 1000, 3]], customPal: false, customImap: false, layers: 6,  mats: 14, extras: false },
  { name: "pine_forest",     ver: 150, models: [[24, 24, 36, 1300, 2], [28, 28, 28, 1200, 2], [20, 20, 16, 900, 1], [16, 16, 14, 800, 2]], customPal: true,  customImap: false, layers: 8,  mats: 18, extras: false },
  { name: "racing_car",      ver: 150, models: [[48, 24, 16, 1800, 3], [14, 14, 14, 1100, 2], [26, 20, 12, 1200, 3]], customPal: true,  customImap: true,  layers: 6,  mats: 20, extras: false },
  { name: "terrain_island",  ver: 150, models: [[48, 48, 24, 2600, 1], [48, 48, 12, 1900, 1]], customPal: true,  customImap: false, layers: 5,  mats: 12, extras: false },
  { name: "mech_robot",      ver: 150, models: [[24, 20, 32, 1200, 3], [14, 14, 26, 900, 3], [16, 16, 28, 1000, 3], [18, 18, 18, 800, 2]], customPal: false, customImap: false, layers: 8,  mats: 22, extras: false },
  { name: "stone_bridge",    ver: 150, models: [[56, 20, 24, 1900, 0], [18, 18, 32, 1300, 0], [14, 14, 20, 1100, 2]], customPal: true,  customImap: false, layers: 6,  mats: 16, extras: false },
  { name: "crystal_cavern",  ver: 200, models: [[40, 40, 28, 1500, 1], [18, 18, 34, 1100, 2], [16, 16, 26, 1000, 2], [14, 14, 20, 800, 2]], customPal: true,  customImap: false, layers: 10, mats: 24, extras: true  },
  { name: "starship_hull",   ver: 200, models: [[52, 32, 18, 1800, 3], [22, 22, 22, 1300, 3], [20, 18, 16, 1100, 2]], customPal: true,  customImap: true,  layers: 8,  mats: 24, extras: true  },
  { name: "dungeon_room",    ver: 200, models: [[44, 44, 24, 1500, 0], [16, 16, 28, 1000, 0], [18, 14, 14, 900, 0], [12, 12, 20, 700, 2]], customPal: false, customImap: false, layers: 8,  mats: 18, extras: true  },
  { name: "city_block",      ver: 200, models: [[32, 32, 56, 1900, 0], [28, 28, 44, 1500, 0], [24, 18, 16, 1100, 3]], customPal: true,  customImap: false, layers: 12, mats: 20, extras: true  },
  { name: "pagoda_temple",   ver: 200, models: [[36, 36, 20, 1200, 0], [30, 30, 18, 1100, 0], [24, 24, 16, 900, 0], [16, 16, 22, 800, 2]], customPal: true,  customImap: false, layers: 8,  mats: 16, extras: false },
  { name: "sky_archipelago", ver: 200, models: [[44, 44, 24, 1600, 1], [22, 22, 36, 1300, 3], [32, 24, 14, 1100, 2]], customPal: true,  customImap: true,  layers: 10, mats: 22, extras: true  },
];

const MAT_TYPES = ["_diffuse", "_metal", "_glass", "_emit", "_media"];

function buildScene(spec, sceneIdx) {
  const rng = makeRng(0x1670_0001 ^ ((sceneIdx + 1) * 0x9e3779b1));
  const chunks = [];
  let totalVoxels = 0;

  // 1. Models (SIZE + XYZI)
  for (let m = 0; m < spec.models.length; m++) {
    const [sx, sy, sz, count, mode] = spec.models[m];
    const colorLo = 1 + ((sceneIdx * 17 + m * 23) % 180);
    const colorHi = Math.min(255, colorLo + 45);
    const voxels = generateVoxelGeometry(rng, sx, sy, sz, count, colorLo, colorHi, mode);
    totalVoxels += voxels.length;
    chunks.push(buildModelChunks(sx, sy, sz, voxels));
  }

  // 2. Scene graph: node 0 = root nTRN -> node 1 = root nGRP -> child branches
  // Node IDs are assigned sequentially 0..N-1 so dot_vox's Vec<SceneNode> aligns 1-to-1.
  const childTrnIds = [];
  const branchCount = spec.models.length + 2; // includes instanced repeats
  let nextId = 2;
  const branchChunks = [];
  for (let b = 0; b < branchCount; b++) {
    const trnId = nextId++;
    const shpId = nextId++;
    childTrnIds.push(trnId);

    const frameCount = b % 2 === 0 ? 3 : 2;
    const frames = [];
    for (let f = 0; f < frameCount; f++) {
      const tx = rng.range(-120, 120);
      const ty = rng.range(-120, 120);
      const tz = rng.range(-40, 80);
      const rotByte = VALID_ROTATIONS[(sceneIdx * 7 + b * 3 + f * 5) % VALID_ROTATIONS.length];
      const fEntries = [
        ["_t", `${tx} ${ty} ${tz}`],
        ["_r", `${rotByte}`],
      ];
      if (frameCount > 1) {
        fEntries.push(["_f", `${f * 10}`]);
      }
      frames.push(fEntries);
    }

    const trnAttrs = [["_name", `${spec.name}_inst_${b}`]];
    if (b === branchCount - 1) trnAttrs.push(["_hidden", "0"]);
    branchChunks.push(buildTrnChunk(trnId, trnAttrs, shpId, b % spec.layers, frames));

    const shpModels = [];
    const primaryModel = b % spec.models.length;
    shpModels.push({ modelId: primaryModel, attrs: [["_f", "0"]] });
    if (b % 3 === 0 && spec.models.length > 1) {
      shpModels.push({ modelId: (primaryModel + 1) % spec.models.length, attrs: [["_f", "10"]] });
    }
    branchChunks.push(buildShpChunk(shpId, [], shpModels));
  }

  // Root nTRN (0) and root nGRP (1)
  chunks.push(buildTrnChunk(0, [["_name", `${spec.name}_root`]], 1, 0xffffffff, [[]]));
  chunks.push(buildGrpChunk(1, [["_name", `${spec.name}_grp`]], childTrnIds));
  for (const bc of branchChunks) chunks.push(bc);

  // 3. Layers (LAYR)
  for (let l = 0; l < spec.layers; l++) {
    const lattrs = [["_name", `layer_${spec.name}_${l}`]];
    if (l % 4 === 3) lattrs.push(["_hidden", "1"]);
    if (l % 2 === 0) {
      const r = (40 + l * 27 + sceneIdx * 13) & 0xff;
      const g = (80 + l * 19 + sceneIdx * 29) & 0xff;
      const b = (120 + l * 31 + sceneIdx * 7) & 0xff;
      lattrs.push(["_color", `${r} ${g} ${b}`]);
    }
    chunks.push(buildLayrChunk(l, lattrs));
  }

  // 4. Optional RGBA custom palette & IMAP index map
  if (spec.customPal) {
    chunks.push(buildRgbaChunk(rng, sceneIdx + 1));
  }
  if (spec.customImap) {
    chunks.push(buildImapChunk(sceneIdx + 1));
  }

  // 5. PBR Materials (MATL)
  for (let m = 0; m < spec.mats; m++) {
    const matId = 1 + ((m * 11 + sceneIdx * 3) % 254);
    const mt = MAT_TYPES[(m + sceneIdx) % MAT_TYPES.length];
    const props = [
      ["_type", mt],
      ["_weight", ((1 + (m % 9)) / 10).toFixed(2)],
      ["_rough", ((m % 10) / 10).toFixed(2)],
      ["_ior", (0.2 + (m % 5) * 0.1).toFixed(2)],
    ];
    if (mt === "_metal") {
      props.push(["_metal", (0.5 + (m % 5) * 0.1).toFixed(2)]);
      props.push(["_sp", "0.85"]);
      props.push(["_plastic", "1"]);
    } else if (mt === "_glass") {
      props.push(["_att", "0.25"]);
      props.push(["_trans", "0.8"]);
      props.push(["_ri", "1.45"]);
    } else if (mt === "_emit") {
      props.push(["_emit", "0.75"]);
      props.push(["_flux", "2.5"]);
      props.push(["_ldr", "0.15"]);
    } else if (mt === "_media") {
      props.push(["_d", "0.12"]);
      props.push(["_g", "0.4"]);
      props.push(["_media", "1"]);
      props.push(["_media_type", "scatter"]);
    } else {
      props.push(["_spec", "0.5"]);
    }
    chunks.push(buildMatlChunk(matId, props));
  }

  // 6. Optional v200 extension chunks (rOBJ, rCAM, NOTE) — skipped cleanly by dot_vox 5.2.0
  if (spec.extras) {
    chunks.push(buildRobjChunk([["_type", "_inf"], ["_i", "0.75"], ["_k", "255 245 230"], ["_angle", "45 60"]]));
    chunks.push(buildRcamChunk(0, [["_mode", "pers"], ["_focus", "0 0 12"], ["_angle", "25 40 0"], ["_radius", "64"], ["_fov", "45"]]));
    chunks.push(buildNoteChunk(["NOTE", spec.name, "Metal", "Emissive"]));
  }

  const mainChildren = Buffer.concat(chunks);
  const header = Buffer.concat([
    Buffer.from("VOX ", "ascii"),
    u32le(spec.ver),
    Buffer.from("MAIN", "ascii"),
    u32le(0),
    u32le(mainChildren.length),
  ]);
  const full = Buffer.concat([header, mainChildren]);
  return {
    bytes: full,
    name: spec.name,
    ver: spec.ver,
    modelCount: spec.models.length,
    voxelCount: totalVoxels,
    sceneNodeCount: 2 + branchCount * 2,
    layerCount: spec.layers,
    matCount: spec.mats,
    customPal: spec.customPal,
    customImap: spec.customImap,
  };
}

// ---------------------------------------------------------------------------
// Independent JS Wire-Format Parser & FNV-1a 64-bit Checksum Oracle
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf, start = 0, end = buf.length) {
  for (let i = start; i < end; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function readDict(buf, off) {
  const n = buf.readUInt32LE(off);
  off += 4;
  const entries = [];
  for (let i = 0; i < n; i++) {
    const kl = buf.readUInt32LE(off); off += 4;
    const kb = buf.subarray(off, off + kl); off += kl;
    const vl = buf.readUInt32LE(off); off += 4;
    const vb = buf.subarray(off, off + vl); off += vl;
    entries.push([kb, vb]);
  }
  return [entries, off];
}

function foldDict(h0, entries) {
  let xorAcc = 0n;
  let sumAcc = 0n;
  for (const [kb, vb] of entries) {
    let eh = FNV_OFFSET;
    eh = mix(eh, kb.length);
    eh = foldBytes(eh, kb);
    eh = mix(eh, vb.length);
    eh = foldBytes(eh, vb);
    xorAcc = (xorAcc ^ eh) & MASK64;
    sumAcc = (sumAcc + eh) & MASK64;
  }
  let h = mix(h0, entries.length);
  h = mix(h, xorAcc);
  return mix(h, sumAcc);
}

function findDictVal(entries, keyStr) {
  for (const [kb, vb] of entries) {
    if (kb.toString("utf8") === keyStr) return vb.toString("utf8");
  }
  return null;
}

function f32Bits(v) {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setFloat32(0, v, true);
  return dv.getUint32(0, true);
}

function rotToColsBits(byte) {
  const nz1 = byte & 3;
  const nz2 = (byte >> 2) & 3;
  const nz3 = 3 - nz1 - nz2;
  const s0 = (byte & 0x10) === 0 ? 1.0 : -1.0;
  const s1 = (byte & 0x20) === 0 ? 1.0 : -1.0;
  const s2 = (byte & 0x40) === 0 ? 1.0 : -1.0;
  const cols = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  cols[nz1][0] = s0;
  cols[nz2][1] = s1;
  cols[nz3][2] = s2;
  const out = [];
  for (let c = 0; c < 3; c++) {
    for (let r = 0; r < 3; r++) out.push(f32Bits(cols[c][r]));
  }
  return out;
}

function oracleFoldVox(h0, blob) {
  if (blob.subarray(0, 4).toString("ascii") !== "VOX ") throw new Error("bad magic");
  const version = blob.readUInt32LE(4);
  if (blob.subarray(8, 12).toString("ascii") !== "MAIN") throw new Error("bad MAIN");
  const mainContent = blob.readUInt32LE(12);
  const mainChildren = blob.readUInt32LE(16);

  let hModels = FNV_OFFSET, modelCount = 0;
  let pendingSize = null;
  let hScenes = FNV_OFFSET, sceneCount = 0;
  let hLayers = FNV_OFFSET, layerCount = 0;
  let hMats = FNV_OFFSET, matCount = 0;
  let palette = Uint32Array.from(DEFAULT_PALETTE_U32);
  let imap = Uint8Array.from(DEFAULT_INDEX_MAP);

  let off = 20 + mainContent;
  const end = off + mainChildren;
  while (off < end) {
    const id = blob.subarray(off, off + 4).toString("ascii");
    const cs = blob.readUInt32LE(off + 4);
    const ch = blob.readUInt32LE(off + 8);
    const content = blob.subarray(off + 12, off + 12 + cs);
    off += 12 + cs + ch;
    if (ch !== 0) continue;

    if (id === "SIZE") {
      pendingSize = [content.readUInt32LE(0), content.readUInt32LE(4), content.readUInt32LE(8)];
    } else if (id === "XYZI") {
      const nv = content.readUInt32LE(0);
      if (pendingSize) {
        hModels = mix(hModels, pendingSize[0]);
        hModels = mix(hModels, pendingSize[1]);
        hModels = mix(hModels, pendingSize[2]);
        hModels = mix(hModels, nv);
        for (let i = 0; i < nv; i++) {
          const o = 4 + i * 4;
          const vx = content[o];
          const vy = content[o + 1];
          const vz = content[o + 2];
          const vi = content[o + 3] > 0 ? content[o + 3] - 1 : 0;
          const packed = (vx | (vy << 8) | (vz << 16) | (vi << 24)) >>> 0;
          hModels = mix(hModels, packed);
        }
        modelCount++;
      }
    } else if (id === "RGBA") {
      palette = new Uint32Array(256);
      for (let i = 0; i < 256; i++) palette[i] = content.readUInt32LE(i * 4);
    } else if (id === "IMAP") {
      imap = Uint8Array.from(content.subarray(0, 256));
    } else if (id === "nTRN") {
      let [attrs, p] = readDict(content, 4);
      const child = content.readUInt32LE(p); p += 4;
      p += 4; // reserved
      const layerId = content.readUInt32LE(p); p += 4;
      const nf = content.readUInt32LE(p); p += 4;
      hScenes = mix(hScenes, 1);
      hScenes = foldDict(hScenes, attrs);
      hScenes = mix(hScenes, child);
      hScenes = mix(hScenes, layerId);
      hScenes = mix(hScenes, nf);
      for (let f = 0; f < nf; f++) {
        let fattrs;
        [fattrs, p] = readDict(content, p);
        hScenes = foldDict(hScenes, fattrs);
        const tVal = findDictVal(fattrs, "_t");
        if (tVal !== null) {
          const parts = tVal.split(/\s+/).map(Number);
          hScenes = mix(hScenes, 1);
          hScenes = mix(hScenes, parts[0] >>> 0);
          hScenes = mix(hScenes, parts[1] >>> 0);
          hScenes = mix(hScenes, parts[2] >>> 0);
        } else {
          hScenes = mix(hScenes, 0);
        }
        const rVal = findDictVal(fattrs, "_r");
        if (rVal !== null) {
          const rb = Number(rVal);
          hScenes = mix(hScenes, 1);
          for (const bits of rotToColsBits(rb)) hScenes = mix(hScenes, bits);
        } else {
          hScenes = mix(hScenes, 0);
        }
      }
      sceneCount++;
    } else if (id === "nGRP") {
      let [attrs, p] = readDict(content, 4);
      const nc = content.readUInt32LE(p); p += 4;
      hScenes = mix(hScenes, 2);
      hScenes = foldDict(hScenes, attrs);
      hScenes = mix(hScenes, nc);
      for (let i = 0; i < nc; i++) {
        hScenes = mix(hScenes, content.readUInt32LE(p)); p += 4;
      }
      sceneCount++;
    } else if (id === "nSHP") {
      let [attrs, p] = readDict(content, 4);
      const nm = content.readUInt32LE(p); p += 4;
      hScenes = mix(hScenes, 3);
      hScenes = foldDict(hScenes, attrs);
      hScenes = mix(hScenes, nm);
      for (let i = 0; i < nm; i++) {
        const mid = content.readUInt32LE(p); p += 4;
        let mattrs;
        [mattrs, p] = readDict(content, p);
        hScenes = mix(hScenes, mid);
        hScenes = foldDict(hScenes, mattrs);
      }
      sceneCount++;
    } else if (id === "LAYR") {
      const [attrs] = readDict(content, 4);
      hLayers = foldDict(hLayers, attrs);
      const hid = findDictVal(attrs, "_hidden") === "1" ? 1 : 0;
      hLayers = mix(hLayers, hid);
      const col = findDictVal(attrs, "_color");
      if (col !== null) {
        const [r, g, b] = col.split(/\s+/).map(Number);
        hLayers = mix(hLayers, 1);
        hLayers = mix(hLayers, (r | (g << 8) | (b << 16)) >>> 0);
      } else {
        hLayers = mix(hLayers, 0);
      }
      layerCount++;
    } else if (id === "MATL") {
      const mid = content.readUInt32LE(0);
      const [props] = readDict(content, 4);
      hMats = mix(hMats, mid);
      hMats = foldDict(hMats, props);
      matCount++;
    }
  }

  let h = mix(h0, version);
  h = mix(h, modelCount);
  h = mix(h, hModels);
  for (let i = 0; i < 256; i++) h = mix(h, palette[i]);
  h = foldBytes(h, imap);
  h = mix(h, sceneCount);
  h = mix(h, hScenes);
  h = mix(h, layerCount);
  h = mix(h, hLayers);
  h = mix(h, matCount);
  return mix(h, hMats);
}

function oracleOneCall(stream) {
  let pos = 0;
  let h = FNV_OFFSET;
  let total = 0;
  while (pos < stream.length) {
    const blen = stream.readUInt32BE(pos);
    pos += 4;
    const blob = stream.subarray(pos, pos + blen);
    pos += blen;
    h = mix(h, blen);
    h = oracleFoldVox(h, blob);
    total++;
  }
  h = mix(h, total);
  return h === REJECTED ? (h ^ 1n) : h;
}

// Generate all 12 scenes and write fixture.bin.
const frames = [];
let sumVoxels = 0, sumModels = 0, sumNodes = 0, sumLayers = 0, sumMats = 0;
const summary = [];
for (let i = 0; i < SCENE_SPECS.length; i++) {
  const sc = buildScene(SCENE_SPECS[i], i);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(sc.bytes.length, 0);
  frames.push(lenBuf, sc.bytes);
  sumVoxels += sc.voxelCount;
  sumModels += sc.modelCount;
  sumNodes += sc.sceneNodeCount;
  sumLayers += sc.layerCount;
  sumMats += sc.matCount;
  summary.push(sc);
}

const stream = Buffer.concat(frames);
fs.writeFileSync(OUT_PATH, stream);

const sha256 = crypto.createHash("sha256").update(stream).digest("hex");
const checksum = oracleOneCall(stream);

console.log(`fixture.bin: ${stream.length} bytes (${(stream.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:     ${sha256}`);
console.log(`Totals:      ${summary.length} scenes, ${sumModels} models, ${sumVoxels} voxels, ${sumNodes} scene nodes, ${sumLayers} layers, ${sumMats} MATL`);
console.log(`Oracle FNV:  0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);
for (let i = 0; i < summary.length; i++) {
  const s = summary[i];
  console.log(
    `  [${String(i).padStart(2, "0")}] ${s.name.padEnd(16)} v${s.ver} ${String(s.bytes.length).padStart(6)}B  models=${s.modelCount} voxels=${s.voxelCount} nodes=${s.sceneNodeCount} layers=${s.layerCount} mats=${s.matCount} pal=${s.customPal ? "custom" : "default"} imap=${s.customImap ? "custom" : "default"}`
  );
}
