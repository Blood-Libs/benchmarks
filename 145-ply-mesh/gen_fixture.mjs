#!/usr/bin/env node
// Deterministic Stanford PLY 1.0 benchmark fixture generator + independent wire oracle.
// Generates `fixture.bin` (~195 KiB) containing 3 u32_be length-prefixed PLY 1.0 files:
//   1. `ascii 1.0`                : 1,000 vertices (x,y,z,nx,ny,nz: float; r,g,b: uchar) + 800 faces (tri/quad)
//   2. `binary_little_endian 1.0` : 1,500 vertices + 1,200 faces (tri/quad)
//   3. `binary_big_endian 1.0`    : 1,200 vertices + 1,000 faces (tri/quad)
// Total: 3,700 vertices and 3,000 mixed triangle/quad faces across all 3 official encodings.
// All floats are exact dyadic powers-of-two fractions (k / 32) so f32::to_bits() is 100%
// bit-for-bit identical across Blood, Rust (`ply-rs 0.1.3`), and JavaScript.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

// Deterministic xorshift64* PRNG
let rngState = 0x504c594d45534831n; // "PLYMESH1"
function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x ^= (x << 25n) & MASK64;
  x ^= x >> 27n;
  rngState = x;
  return (x * 0x2545f4914f6cdd1dn) & MASK64;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn) >>> 0;
}

const f32Buf = new ArrayBuffer(4);
const f32Arr = new Float32Array(f32Buf);
const u32Arr = new Uint32Array(f32Buf);
function f32ToBits(v) {
  f32Arr[0] = v;
  return BigInt(u32Arr[0] >>> 0);
}

// Exact dyadic coordinate in [-127.96875, +127.96875] (step 1/32 = 0.03125).
// Guaranteed: exact in IEEE-754 f32, no scientific notation, <= 8 decimal digits.
function nextDyadicCoord() {
  const k = (nextU32() % 8191) - 4095; // [-4095, +4095]
  const v = k * 0.03125;
  return v === 0 ? 0 : v;
}

// Exact dyadic normal component in [-1.0, +1.0] (step 1/32 = 0.03125).
function nextDyadicNormal() {
  const k = (nextU32() % 65) - 32; // [-32, +32]
  const v = k * 0.03125;
  return v === 0 ? 0 : v;
}

function generateMeshData(vCount, fCount) {
  const vertices = new Array(vCount);
  for (let i = 0; i < vCount; i++) {
    vertices[i] = {
      x: nextDyadicCoord(),
      y: nextDyadicCoord(),
      z: nextDyadicCoord(),
      nx: nextDyadicNormal(),
      ny: nextDyadicNormal(),
      nz: nextDyadicNormal(),
      r: nextU32() & 0xff,
      g: nextU32() & 0xff,
      b: nextU32() & 0xff,
    };
  }
  const faces = new Array(fCount);
  for (let i = 0; i < fCount; i++) {
    // Mix of triangles (3 indices) and quads (4 indices)
    const arity = (nextU32() & 1) === 0 ? 3 : 4;
    const indices = new Array(arity);
    for (let k = 0; k < arity; k++) {
      indices[k] = nextU32() % vCount;
    }
    faces[i] = indices;
  }
  return { vertices, faces };
}

function buildHeader(encoding, vCount, fCount, tag) {
  return [
    "ply",
    `format ${encoding} 1.0`,
    `comment Stanford PLY benchmark mesh (${tag})`,
    `obj_info coordinate_frame right_handed_z_up`,
    `element vertex ${vCount}`,
    "property float x",
    "property float y",
    "property float z",
    "property float nx",
    "property float ny",
    "property float nz",
    "property uchar r",
    "property uchar g",
    "property uchar b",
    `element face ${fCount}`,
    "property list uchar int vertex_indices",
    "end_header",
    "",
  ].join("\n");
}

function formatAsciiFloat(v) {
  const s = v === 0 ? "0" : String(v);
  if (!/^-?\d+(\.\d+)?$/.test(s)) {
    throw new Error(`Unexpected ASCII float formatting: ${s}`);
  }
  return s;
}

function encodePlyAscii(vCount, fCount) {
  const { vertices, faces } = generateMeshData(vCount, fCount);
  const parts = [buildHeader("ascii", vCount, fCount, "ascii-mesh")];
  for (const v of vertices) {
    parts.push(
      `${formatAsciiFloat(v.x)} ${formatAsciiFloat(v.y)} ${formatAsciiFloat(v.z)} ` +
        `${formatAsciiFloat(v.nx)} ${formatAsciiFloat(v.ny)} ${formatAsciiFloat(v.nz)} ` +
        `${v.r} ${v.g} ${v.b}\n`
    );
  }
  for (const f of faces) {
    parts.push(`${f.length} ${f.join(" ")}\n`);
  }
  return Buffer.from(parts.join(""), "utf8");
}

function encodePlyBinary(encoding, vCount, fCount, tag) {
  const le = encoding === "binary_little_endian";
  const { vertices, faces } = generateMeshData(vCount, fCount);
  const headerBuf = Buffer.from(buildHeader(encoding, vCount, fCount, tag), "utf8");

  let faceBytes = 0;
  for (const f of faces) {
    faceBytes += 1 + f.length * 4;
  }
  const payload = Buffer.alloc(vCount * 27 + faceBytes);
  let off = 0;

  for (const v of vertices) {
    if (le) {
      payload.writeFloatLE(v.x, off);
      payload.writeFloatLE(v.y, off + 4);
      payload.writeFloatLE(v.z, off + 8);
      payload.writeFloatLE(v.nx, off + 12);
      payload.writeFloatLE(v.ny, off + 16);
      payload.writeFloatLE(v.nz, off + 20);
    } else {
      payload.writeFloatBE(v.x, off);
      payload.writeFloatBE(v.y, off + 4);
      payload.writeFloatBE(v.z, off + 8);
      payload.writeFloatBE(v.nx, off + 12);
      payload.writeFloatBE(v.ny, off + 16);
      payload.writeFloatBE(v.nz, off + 20);
    }
    payload[off + 24] = v.r;
    payload[off + 25] = v.g;
    payload[off + 26] = v.b;
    off += 27;
  }

  for (const f of faces) {
    payload[off++] = f.length;
    for (const idx of f) {
      if (le) {
        payload.writeInt32LE(idx, off);
      } else {
        payload.writeInt32BE(idx, off);
      }
      off += 4;
    }
  }

  return Buffer.concat([headerBuf, payload]);
}

const plyAscii = encodePlyAscii(1000, 800);
const plyBinLe = encodePlyBinary("binary_little_endian", 1500, 1200, "binary-le-mesh");
const plyBinBe = encodePlyBinary("binary_big_endian", 1200, 1000, "binary-be-mesh");

function frameFiles(files) {
  const chunks = [];
  for (const f of files) {
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(f.length, 0);
    chunks.push(lenBuf, f);
  }
  return Buffer.concat(chunks);
}

const fixtureBuf = frameFiles([plyAscii, plyBinLe, plyBinBe]);
writeFileSync(OUT_PATH, fixtureBuf);

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (exact FNV-1a parity verification)
// ---------------------------------------------------------------------------

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function oracleOneCall(data) {
  let pos = 0;
  const n = data.length;
  let h = FNV_OFFSET;
  let fileCount = 0n;
  let totalVertices = 0n;
  let totalFaces = 0n;

  while (pos < n) {
    if (n - pos < 4) return { checksum: REJECTED };
    const flen = data.readUInt32BE(pos);
    pos += 4;
    if (flen === 0 || n - pos < flen) return { checksum: REJECTED };
    const ply = data.subarray(pos, pos + flen);
    pos += flen;

    // Parse header lines
    let p = 0;
    const readLine = () => {
      const nl = ply.indexOf(0x0a, p);
      if (nl < 0) throw new Error("missing newline in header");
      const end = nl > p && ply[nl - 1] === 0x0d ? nl - 1 : nl;
      const s = ply.subarray(p, end).toString("utf8");
      p = nl + 1;
      return s;
    };

    if (readLine().trimEnd() !== "ply") throw new Error("bad magic");
    let enc = null;
    let major = 0n;
    let minor = 0n;
    let comments = 0n;
    let objInfos = 0n;
    const elements = [];

    for (;;) {
      const line = readLine();
      if (line === "end_header") break;
      const toks = line.trim().split(/\s+/);
      if (toks[0] === "format") {
        enc = toks[1];
        const [maj, min] = toks[2].split(".");
        major = BigInt(maj);
        minor = BigInt(min);
      } else if (toks[0] === "comment") {
        comments += 1n;
      } else if (toks[0] === "obj_info") {
        objInfos += 1n;
      } else if (toks[0] === "element") {
        elements.push({ name: toks[1], count: Number(toks[2]), props: [] });
      } else if (toks[0] === "property") {
        elements[elements.length - 1].props.push(toks.slice(1));
      } else {
        throw new Error(`unexpected header line: ${line}`);
      }
    }

    const encTag =
      enc === "ascii" ? 1n : enc === "binary_little_endian" ? 2n : enc === "binary_big_endian" ? 3n : 0n;
    if (encTag === 0n) throw new Error("bad encoding");

    h = mix(h, 0x10n);
    h = mix(h, encTag);
    h = mix(h, major);
    h = mix(h, minor);
    h = mix(h, comments);
    h = mix(h, objInfos);
    h = mix(h, BigInt(elements.length));

    if (enc === "ascii") {
      const bodyLines = ply.subarray(p).toString("utf8").split(/\r?\n/);
      let li = 0;
      for (const el of elements) {
        if (el.name === "vertex") {
          h = mix(h, 0x20n);
          h = mix(h, BigInt(el.count));
          for (let i = 0; i < el.count; i++) {
            const toks = bodyLines[li++].trim().split(/\s+/);
            for (let f = 0; f < 6; f++) {
              h = mix(h, f32ToBits(Number(toks[f])));
            }
            const r = BigInt(Number(toks[6]));
            const g = BigInt(Number(toks[7]));
            const b = BigInt(Number(toks[8]));
            h = mix(h, (r << 16n) | (g << 8n) | b);
            totalVertices += 1n;
          }
        } else if (el.name === "face") {
          h = mix(h, 0x30n);
          h = mix(h, BigInt(el.count));
          for (let i = 0; i < el.count; i++) {
            const toks = bodyLines[li++].trim().split(/\s+/);
            const cnt = Number(toks[0]);
            h = mix(h, BigInt(cnt));
            for (let k = 0; k < cnt; k++) {
              const idx = Number(toks[1 + k]) | 0;
              h = mix(h, BigInt(idx >>> 0));
            }
            totalFaces += 1n;
          }
        } else {
          throw new Error(`unexpected element ${el.name}`);
        }
      }
    } else {
      const le = enc === "binary_little_endian";
      let off = p;
      for (const el of elements) {
        if (el.name === "vertex") {
          h = mix(h, 0x20n);
          h = mix(h, BigInt(el.count));
          for (let i = 0; i < el.count; i++) {
            for (let f = 0; f < 6; f++) {
              const bits = le ? ply.readUInt32LE(off) : ply.readUInt32BE(off);
              h = mix(h, BigInt(bits >>> 0));
              off += 4;
            }
            const r = BigInt(ply[off++]);
            const g = BigInt(ply[off++]);
            const b = BigInt(ply[off++]);
            h = mix(h, (r << 16n) | (g << 8n) | b);
            totalVertices += 1n;
          }
        } else if (el.name === "face") {
          h = mix(h, 0x30n);
          h = mix(h, BigInt(el.count));
          for (let i = 0; i < el.count; i++) {
            const cnt = ply[off++];
            h = mix(h, BigInt(cnt));
            for (let k = 0; k < cnt; k++) {
              const idx = le ? ply.readInt32LE(off) : ply.readInt32BE(off);
              h = mix(h, BigInt(idx >>> 0));
              off += 4;
            }
            totalFaces += 1n;
          }
        } else {
          throw new Error(`unexpected element ${el.name}`);
        }
      }
      if (off !== ply.length) throw new Error(`trailing binary bytes: ${off} vs ${ply.length}`);
    }

    fileCount += 1n;
  }

  if (fileCount === 0n || totalVertices === 0n || totalFaces === 0n) {
    return { checksum: REJECTED, fileCount, totalVertices, totalFaces };
  }
  h = mix(h, fileCount);
  h = mix(h, totalVertices);
  h = mix(h, totalFaces);
  return { checksum: h, fileCount, totalVertices, totalFaces };
}

const sha256 = createHash("sha256").update(fixtureBuf).digest("hex");
const { checksum, fileCount, totalVertices, totalFaces } = oracleOneCall(fixtureBuf);
console.log(`Wrote ${OUT_PATH}`);
console.log(`  ASCII PLY  : ${plyAscii.length} bytes (${(plyAscii.length / 1024).toFixed(2)} KiB) — 1000 vertices, 800 faces`);
console.log(`  BinLE PLY  : ${plyBinLe.length} bytes (${(plyBinLe.length / 1024).toFixed(2)} KiB) — 1500 vertices, 1200 faces`);
console.log(`  BinBE PLY  : ${plyBinBe.length} bytes (${(plyBinBe.length / 1024).toFixed(2)} KiB) — 1200 vertices, 1000 faces`);
console.log(`Total size   : ${fixtureBuf.length} bytes (${(fixtureBuf.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256      : ${sha256}`);
console.log(`Files        : ${fileCount}`);
console.log(`Vertices     : ${totalVertices}`);
console.log(`Faces        : ${totalFaces}`);
console.log(`FNV-1a       : 0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);
