#!/usr/bin/env node
// Deterministic OpenEXR 2.0 HDR Cinema/VFX benchmark fixture generator (`fixture.bin`)
// and independent JS wire-format FNV-1a 64-bit parity oracle.
//
// Produces 8 canonical OpenEXR 2.0 images covering:
//   - RGBA HALF (f16, sorted channels A, B, G, R) x NONE, RLE, ZIPS (1 line), ZIP (16 lines)
//   - RGB  FLOAT (f32, sorted channels B, G, R)   x NONE, RLE, ZIPS (1 line), ZIP (16 lines)
// Framed as a stream of `(len: u32_be, exr_bytes[len])`.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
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

// Exact IEEE 754 binary32 -> binary16 (round-to-nearest-even) matching `half::f16` & `exr_hdr.f32_to_f16`.
const f32Scratch = new ArrayBuffer(4);
const f32View = new Float32Array(f32Scratch);
const u32View = new Uint32Array(f32Scratch);

function f32ToBits(v) {
  f32View[0] = v;
  return u32View[0] >>> 0;
}

function f32BitsToF16(bits) {
  const sign = (bits >>> 16) & 0x8000;
  const exp = (bits >>> 23) & 0xff;
  const mant = bits & 0x007fffff;

  if (exp >= 113 && exp <= 142) {
    const hExp = exp - 112;
    const hMant = mant >>> 13;
    const rem = mant & 0x1fff;
    const roundUp = rem > 0x1000 || (rem === 0x1000 && (hMant & 1) !== 0) ? 1 : 0;
    return (sign | ((hExp << 10) + hMant + roundUp)) & 0xffff;
  }
  if (exp === 0xff) {
    return mant === 0 ? sign | 0x7c00 : sign | 0x7e00 | (mant >>> 13);
  }
  if (exp > 142) {
    return sign | 0x7c00;
  }
  if (exp < 102) {
    return sign;
  }
  const sig = 0x00800000 | mant;
  const shift = 126 - exp;
  const hMant = sig >>> shift;
  const halfway = 1 << (shift - 1);
  const lowMask = (1 << shift) - 1;
  const rem = sig & lowMask;
  const roundUp = rem > halfway || (rem === halfway && (hMant & 1) !== 0) ? 1 : 0;
  return (sign | (hMant + roundUp)) & 0xffff;
}

function f32ToF16(v) {
  return f32BitsToF16(f32ToBits(v));
}

// OpenEXR predictor & byte separator (identical to IlmImf / exrs / exr_hdr)
function separateAndDiff(raw) {
  const n = raw.length;
  const out = Buffer.allocUnsafe(n);
  const half1 = (n + 1) >> 1;
  const half2 = n >> 1;
  for (let i = 0; i < half2; i++) {
    out[i] = raw[i * 2];
    out[half1 + i] = raw[i * 2 + 1];
  }
  if ((n & 1) === 1) {
    out[half1 - 1] = raw[n - 1];
  }
  let prev = out[0];
  for (let i = 1; i < n; i++) {
    const cur = out[i];
    out[i] = (cur - prev + 128) & 0xff;
    prev = cur;
  }
  return out;
}

// OpenEXR RLE compressor (identical to IlmImf ImfRle.cpp / exrs)
function compressRle(src) {
  const out = [];
  const n = src.length;
  let runStart = 0;
  let runEnd = 1;
  while (runStart < n) {
    while (runEnd < n && src[runStart] === src[runEnd] && runEnd - runStart - 1 < 127) {
      runEnd++;
    }
    if (runEnd - runStart >= 3) {
      out.push((runEnd - runStart - 1) & 0xff);
      out.push(src[runStart]);
      runStart = runEnd;
      runEnd = runStart + 1;
    } else {
      while (
        runEnd < n &&
        (runEnd + 1 >= n ||
          src[runEnd] !== src[runEnd + 1] ||
          runEnd + 2 >= n ||
          src[runEnd + 1] !== src[runEnd + 2]) &&
        runEnd - runStart < 127
      ) {
        runEnd++;
      }
      out.push((256 - (runEnd - runStart)) & 0xff);
      for (let k = runStart; k < runEnd; k++) out.push(src[k]);
      runStart = runEnd;
      runEnd = runStart + 1;
    }
  }
  return Buffer.from(out);
}

// Build a canonical OpenEXR 2.0 single-part flat scanline image
function buildExr({ width, height, compression, isRgbaHalf, sceneSeed, comment }) {
  // Sorted channels: RGBA HALF => A, B, G, R; RGB FLOAT => B, G, R
  const channels = isRgbaHalf
    ? [
        { name: "A", sampleType: 1, bps: 2, pLinear: 1 },
        { name: "B", sampleType: 1, bps: 2, pLinear: 0 },
        { name: "G", sampleType: 1, bps: 2, pLinear: 0 },
        { name: "R", sampleType: 1, bps: 2, pLinear: 0 },
      ]
    : [
        { name: "B", sampleType: 2, bps: 4, pLinear: 0 },
        { name: "G", sampleType: 2, bps: 4, pLinear: 0 },
        { name: "R", sampleType: 2, bps: 4, pLinear: 0 },
      ];

  // Deterministic synthetic HDR radiance scene (smooth cinema sky/lighting + specular highlights + flat matte bands)
  // Storing raw bit patterns per channel [c][y * width + x]
  const totalPixels = width * height;
  const chBits = channels.map(() => new Uint32Array(totalPixels));

  for (let y = 0; y < height; y++) {
    const ny = y / height;
    const band = (y >> 2) & 7;
    for (let x = 0; x < width; x++) {
      const nx = x / width;
      const idx = y * width + x;

      // Specular sun disc + linear HDR sky gradient + studio color ramp
      const dx = nx - (0.3 + 0.08 * (sceneSeed % 5));
      const dy = ny - (0.25 + 0.07 * (sceneSeed % 4));
      const d2 = dx * dx + dy * dy;
      const sun = d2 < 0.018 ? 6.5 * (1.0 - d2 / 0.018) : 0.0;

      // Smooth deterministic modulation with flat matte patches (realistic for both RLE & ZIP)
      const isFlatRegion = (x & 15) < 6 && (y & 7) < 4;
      let rVal, gVal, bVal, aVal;
      if (isFlatRegion) {
        rVal = 0.25 + band * 0.125;
        gVal = 0.1875 + (sceneSeed % 4) * 0.125;
        bVal = 0.5 + (band & 3) * 0.25;
        aVal = 1.0;
      } else {
        const wave = ((x * 3 + y * 5 + sceneSeed * 17) & 31) / 64.0;
        rVal = Math.fround(0.15 + nx * 1.4 + sun + wave * 0.25);
        gVal = Math.fround(0.12 + ny * 0.95 + sun * 0.85 + wave * 0.15);
        bVal = Math.fround(0.20 + (1.0 - ny) * 1.8 + sun * 0.6);
        aVal = x >= 4 && x < width - 4 && y >= 4 && y < height - 4 ? 1.0 : 0.5;
      }

      if (isRgbaHalf) {
        chBits[0][idx] = f32ToF16(aVal);
        chBits[1][idx] = f32ToF16(bVal);
        chBits[2][idx] = f32ToF16(gVal);
        chBits[3][idx] = f32ToF16(rVal);
      } else {
        chBits[0][idx] = f32ToBits(bVal);
        chBits[1][idx] = f32ToBits(gVal);
        chBits[2][idx] = f32ToBits(rVal);
      }
    }
  }

  // Helper to assemble attribute chunks
  const parts = [];
  function pushU32LE(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    parts.push(b);
  }
  function pushAttr(name, typeName, payloadBuf) {
    parts.push(Buffer.from(name, "ascii"), Buffer.from([0]));
    parts.push(Buffer.from(typeName, "ascii"), Buffer.from([0]));
    const sz = Buffer.allocUnsafe(4);
    sz.writeInt32LE(payloadBuf.length, 0);
    parts.push(sz, payloadBuf);
  }

  // 1. Magic + Version 2 (single-part scanline)
  pushU32LE(0x01312f76);
  pushU32LE(2);

  // 2. Mandatory OpenEXR 2.0 attributes + cinema metadata
  const chChunks = [];
  for (const ch of channels) {
    const nb = Buffer.from(ch.name, "ascii");
    const rec = Buffer.alloc(nb.length + 1 + 16);
    nb.copy(rec, 0);
    let o = nb.length + 1;
    rec.writeInt32LE(ch.sampleType, o);
    rec[o + 4] = ch.pLinear;
    rec.writeInt32LE(1, o + 8);
    rec.writeInt32LE(1, o + 12);
    chChunks.push(rec);
  }
  chChunks.push(Buffer.from([0]));
  pushAttr("channels", "chlist", Buffer.concat(chChunks));

  pushAttr("compression", "compression", Buffer.from([compression]));

  const winBuf = Buffer.allocUnsafe(16);
  winBuf.writeInt32LE(0, 0);
  winBuf.writeInt32LE(0, 4);
  winBuf.writeInt32LE(width - 1, 8);
  winBuf.writeInt32LE(height - 1, 12);
  pushAttr("dataWindow", "box2i", winBuf);
  pushAttr("displayWindow", "box2i", Buffer.from(winBuf));

  pushAttr("lineOrder", "lineOrder", Buffer.from([0])); // INCREASING_Y

  const aspectBuf = Buffer.allocUnsafe(4);
  aspectBuf.writeFloatLE(1.0, 0);
  pushAttr("pixelAspectRatio", "float", aspectBuf);

  const centerBuf = Buffer.allocUnsafe(8);
  centerBuf.writeFloatLE(0.0, 0);
  centerBuf.writeFloatLE(0.0, 4);
  pushAttr("screenWindowCenter", "v2f", centerBuf);

  const swWidthBuf = Buffer.allocUnsafe(4);
  swWidthBuf.writeFloatLE(1.0, 0);
  pushAttr("screenWindowWidth", "float", swWidthBuf);

  // Realistic VFX metadata
  pushAttr("comments", "string", Buffer.from(comment, "ascii"));
  const expBuf = Buffer.allocUnsafe(4);
  expBuf.writeFloatLE(0.041666668, 0);
  pushAttr("exposure", "float", expBuf);
  const chrBuf = Buffer.allocUnsafe(32);
  const rec709 = [0.64, 0.33, 0.30, 0.60, 0.15, 0.06, 0.3127, 0.329];
  for (let i = 0; i < 8; i++) chrBuf.writeFloatLE(rec709[i], i * 4);
  pushAttr("chromaticities", "chromaticities", chrBuf);

  // Header end terminator
  parts.push(Buffer.from([0]));

  const headerBuf = Buffer.concat(parts);

  // 3. Build scanline blocks
  const linesPerBlock = compression === 3 ? 16 : 1;
  const chunkCount = Math.ceil(height / linesPerBlock);
  const bpp = channels.reduce((s, c) => s + c.bps, 0);

  const offsetTableSize = chunkCount * 8;
  let curOffset = headerBuf.length + offsetTableSize;
  const offsets = new BigUint64Array(chunkCount);
  const chunkBufs = [];

  for (let bi = 0; bi < chunkCount; bi++) {
    const y0 = bi * linesPerBlock;
    const lines = Math.min(linesPerBlock, height - y0);
    const rawLen = lines * width * bpp;
    const rawBlk = Buffer.allocUnsafe(rawLen);

    let p = 0;
    for (let ly = 0; ly < lines; ly++) {
      const y = y0 + ly;
      const rowStart = y * width;
      for (let c = 0; c < channels.length; c++) {
        const arr = chBits[c];
        if (channels[c].bps === 2) {
          for (let x = 0; x < width; x++) {
            rawBlk.writeUInt16LE(arr[rowStart + x], p);
            p += 2;
          }
        } else {
          for (let x = 0; x < width; x++) {
            rawBlk.writeUInt32LE(arr[rowStart + x], p);
            p += 4;
          }
        }
      }
    }

    let packed = rawBlk;
    if (compression === 1) {
      const pre = separateAndDiff(rawBlk);
      const rle = compressRle(pre);
      if (rle.length < rawBlk.length) packed = rle;
    } else if (compression === 2 || compression === 3) {
      const pre = separateAndDiff(rawBlk);
      const z = zlib.deflateSync(pre, { level: 6 });
      if (z.length < rawBlk.length) packed = z;
    }

    offsets[bi] = BigInt(curOffset);
    const chHdr = Buffer.allocUnsafe(8);
    chHdr.writeInt32LE(y0, 0);
    chHdr.writeInt32LE(packed.length, 4);
    chunkBufs.push(chHdr, packed);
    curOffset += 8 + packed.length;
  }

  const offsetTableBuf = Buffer.allocUnsafe(offsetTableSize);
  for (let bi = 0; bi < chunkCount; bi++) {
    offsetTableBuf.writeBigUInt64LE(offsets[bi], bi * 8);
  }

  const exrBytes = Buffer.concat([headerBuf, offsetTableBuf, ...chunkBufs]);
  return { exrBytes, width, height, compression, channels, chBits };
}

const SPECS = [
  { width: 64, height: 48, compression: 0, isRgbaHalf: true, sceneSeed: 1, comment: "exr0: RGBA16F NONE matte plate" },
  { width: 96, height: 64, compression: 1, isRgbaHalf: true, sceneSeed: 2, comment: "exr1: RGBA16F RLE sky+matte" },
  { width: 96, height: 64, compression: 2, isRgbaHalf: true, sceneSeed: 3, comment: "exr2: RGBA16F ZIPS 1-line zlib" },
  { width: 128, height: 80, compression: 3, isRgbaHalf: true, sceneSeed: 4, comment: "exr3: RGBA16F ZIP 16-line zlib" },
  { width: 48, height: 32, compression: 0, isRgbaHalf: false, sceneSeed: 5, comment: "exr4: RGB32F NONE radiance" },
  { width: 80, height: 48, compression: 1, isRgbaHalf: false, sceneSeed: 6, comment: "exr5: RGB32F RLE lighting pass" },
  { width: 64, height: 48, compression: 2, isRgbaHalf: false, sceneSeed: 7, comment: "exr6: RGB32F ZIPS 1-line zlib" },
  { width: 96, height: 64, compression: 3, isRgbaHalf: false, sceneSeed: 8, comment: "exr7: RGB32F ZIP 16-line zlib" },
];

const streamParts = [];
let h = FNV_OFFSET;
let totalRawPixels = 0;

for (let idx = 0; idx < SPECS.length; idx++) {
  const img = buildExr(SPECS[idx]);
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(img.exrBytes.length, 0);
  streamParts.push(lenBuf, img.exrBytes);

  const bpp = img.channels.reduce((s, c) => s + c.bps, 0);
  totalRawPixels += img.width * img.height * bpp;

  // Oracle FNV-1a fold matching Blood kernel.blood & Rust kernel.rs bit-for-bit
  h = mix(h, img.exrBytes.length);
  h = mix(h, img.width);
  h = mix(h, img.height);
  h = mix(h, img.compression);
  h = mix(h, img.channels.length);
  for (const ch of img.channels) {
    const nb = Buffer.from(ch.name, "ascii");
    h = mix(h, nb.length);
    h = foldBytes(h, nb);
    h = mix(h, ch.sampleType);
  }
  for (let y = 0; y < img.height; y++) {
    const row = y * img.width;
    for (let x = 0; x < img.width; x++) {
      const pi = row + x;
      for (let c = 0; c < img.channels.length; c++) {
        h = mix(h, img.chBits[c][pi]);
      }
    }
  }

  console.log(
    `  [${idx}] ${img.width}x${img.height} ${img.channels.length}ch(${img.channels[0].sampleType === 1 ? "F16" : "F32"}) comp=${img.compression} raw=${img.width * img.height * bpp}B exr=${img.exrBytes.length}B`
  );
}

h = mix(h, SPECS.length);
if (h === REJECTED) h ^= 1n;

const fixture = Buffer.concat(streamParts);
fs.writeFileSync(OUT_PATH, fixture);

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB), uncompressed pixels=${totalRawPixels} bytes (${(totalRawPixels / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:     ${sha256}`);
console.log(`Oracle FNV:  0x${h.toString(16).padStart(16, "0")} (${h.toString(10)})`);
