#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 155-ktx2-dds.
// Produces _bench/155-ktx2-dds/fixture.bin (~240 KiB) containing 12 real GPU texture
// containers framed as (kind: u8 [0=KTX2, 1=DDS], len: u32_be, bytes[len]):
//
//   6x Khronos KTX2 (~117 KiB):
//     #0: 2D R8G8B8A8_UNORM (64x64, 5 mips, DFD v1.3 RGBSDA 4 samples, 5 KVD)
//     #1: 2D BC7_UNORM_BLOCK (128x128, 6 mips, DFD v1.3 BC7 1 sample, 4 KVD)
//     #2: 2D R16G16B16A16_SFLOAT (44x44, 4 mips, DFD v1.3 RGBSDA float 4 samples, 5 KVD)
//     #3: Cubemap BC3_SRGB_BLOCK (48x48, 6 faces x 3 mips, DFD v1.3 BC3 sRGB 2 samples, 5 KVD)
//     #4: Texture2DArray R8G8B8A8_SRGB (32x32, 4 layers x 3 mips, DFD v1.3 sRGB 4 samples, 6 KVD)
//     #5: 3D Volume R8G8_UNORM (32x32x6, 3 mips, Zstandard scheme=2 + 128B SGD 8B-aligned, 4 KVD)
//
//   6x Microsoft DDS / DX10 (~123 KiB):
//     #6:  Legacy D3D DXT1 (160x160, 6 mips, FourCC "DXT1")
//     #7:  Legacy D3D DXT5 (128x128, 6 mips, FourCC "DXT5")
//     #8:  Legacy D3D RGBA8 bitmask A8B8G8R8 (64x64, 5 mips, R/G/B/A bitmasks)
//     #9:  DX10 BC7_UNorm (128x128, 6 mips, Texture2D, AlphaMode::Straight)
//     #10: DX10 R16G16B16A16_Float (44x44, 4 mips, Texture2D, AlphaMode::PreMultiplied)
//     #11: DX10 Texture2DArray R8G8B8A8_UNorm_sRGB (32x32, 4 layers x 3 mips, AlphaMode::Opaque)

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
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

function makePayload(rng, len, tagByte) {
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    const r = rng();
    buf[i] = ((r ^ (i * 131) ^ tagByte) & 0xff);
  }
  return buf;
}

function divCeil(n, d) {
  return Math.floor((n + d - 1) / d);
}

function gcd(a, b) {
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

function lcm(a, b) {
  return (a / gcd(a, b)) * b;
}

function alignUp(v, align) {
  if (align <= 1) return v;
  const r = v % align;
  return r === 0 ? v : v + (align - r);
}

// ---------------------------------------------------------------------------
// KTX2 Canonical Builder
// ---------------------------------------------------------------------------

const KTX2_MAGIC = Buffer.from([
  0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
]);

function buildBasicDfd(spec) {
  const blockSize = 8 + 16 + spec.samples.length * 16;
  const totalSize = 4 + blockSize;
  const buf = Buffer.alloc(totalSize);
  let off = 0;
  buf.writeUInt32LE(totalSize, off); off += 4;
  // BlockHeader: vendor_id=0, descriptor_type=0, version_number=2, blockSize
  buf.writeUInt32LE(0, off); off += 4;
  buf.writeUInt16LE(2, off); off += 2;
  buf.writeUInt16LE(blockSize, off); off += 2;
  // Basic fixed 16B
  buf[off++] = spec.colorModel;
  buf[off++] = spec.colorPrimaries;
  buf[off++] = spec.transferFunction;
  buf[off++] = spec.flags;
  for (let i = 0; i < 4; i++) buf[off++] = spec.blockDims[i] - 1;
  for (let i = 0; i < 8; i++) buf[off++] = spec.bytesPlanes[i];
  // Samples
  for (const s of spec.samples) {
    buf.writeUInt16LE(s.bitOffset, off); off += 2;
    buf[off++] = s.bitLength - 1;
    buf[off++] = (s.channelType & 0x0f) | ((s.qualifiers & 0x0f) << 4);
    for (let i = 0; i < 4; i++) buf[off++] = s.positions[i];
    buf.writeUInt32LE(s.lower >>> 0, off); off += 4;
    buf.writeUInt32LE(s.upper >>> 0, off); off += 4;
  }
  return buf;
}

function buildKvd(entries) {
  // Sort by UTF-8 byte order per KTX2 v2.0 spec
  const sorted = [...entries].sort((a, b) => Buffer.compare(Buffer.from(a[0], 'utf8'), Buffer.from(b[0], 'utf8')));
  const parts = [];
  for (const [keyStr, val] of sorted) {
    const k = Buffer.from(keyStr, 'utf8');
    const v = Buffer.isBuffer(val) ? val : Buffer.from(val, 'utf8');
    const entryLen = k.length + 1 + v.length;
    const pad = (4 - (entryLen % 4)) % 4;
    const rec = Buffer.alloc(4 + entryLen + pad);
    rec.writeUInt32LE(entryLen, 0);
    k.copy(rec, 4);
    rec[4 + k.length] = 0;
    v.copy(rec, 4 + k.length + 1);
    parts.push(rec);
  }
  return Buffer.concat(parts);
}

function buildKtx2(opts) {
  const dfdBuf = buildBasicDfd(opts.dfd);
  const kvdBuf = opts.kvd.length > 0 ? buildKvd(opts.kvd) : Buffer.alloc(0);
  const sgdBuf = opts.sgd ? opts.sgd : Buffer.alloc(0);
  const levels = opts.levels; // [{ data: Buffer, uncompressedLen: number }]
  const levelCount = levels.length;

  const headerAndIndexLen = 80 + levelCount * 24;
  const dfdOff = headerAndIndexLen;
  const dfdLen = dfdBuf.length;

  let cur = dfdOff + dfdLen;
  let kvdOff = 0;
  let kvdLen = 0;
  if (kvdBuf.length > 0) {
    cur = alignUp(cur, 4);
    kvdOff = cur;
    kvdLen = kvdBuf.length;
    cur += kvdLen;
  }

  let sgdOff = 0;
  let sgdLen = 0;
  if (sgdBuf.length > 0) {
    cur = alignUp(cur, 8);
    sgdOff = cur;
    sgdLen = sgdBuf.length;
    cur += sgdLen;
  }

  const levelAlign = opts.supercompressionScheme === 0
    ? lcm(Math.max(1, opts.dfd.bytesPlanes[0]), 4)
    : 1;

  // Store levels smallest (N-1) to largest (0) per KTX2 v2.0 spec
  const levelOffsets = new Array(levelCount);
  for (let i = levelCount - 1; i >= 0; i--) {
    cur = alignUp(cur, levelAlign);
    levelOffsets[i] = cur;
    cur += levels[i].data.length;
  }

  const out = Buffer.alloc(cur);
  // 80-byte header
  KTX2_MAGIC.copy(out, 0);
  out.writeUInt32LE(opts.vkFormat, 12);
  out.writeUInt32LE(opts.typeSize, 16);
  out.writeUInt32LE(opts.pixelWidth, 20);
  out.writeUInt32LE(opts.pixelHeight, 24);
  out.writeUInt32LE(opts.pixelDepth, 28);
  out.writeUInt32LE(opts.layerCount, 32);
  out.writeUInt32LE(opts.faceCount, 36);
  out.writeUInt32LE(levelCount, 40);
  out.writeUInt32LE(opts.supercompressionScheme, 44);
  out.writeUInt32LE(dfdOff, 48);
  out.writeUInt32LE(dfdLen, 52);
  out.writeUInt32LE(kvdOff, 56);
  out.writeUInt32LE(kvdLen, 60);
  out.writeBigUInt64LE(BigInt(sgdOff), 64);
  out.writeBigUInt64LE(BigInt(sgdLen), 72);

  // Level Index (level 0 .. N-1)
  for (let i = 0; i < levelCount; i++) {
    const base = 80 + i * 24;
    out.writeBigUInt64LE(BigInt(levelOffsets[i]), base);
    out.writeBigUInt64LE(BigInt(levels[i].data.length), base + 8);
    out.writeBigUInt64LE(BigInt(levels[i].uncompressedLen), base + 16);
  }

  dfdBuf.copy(out, dfdOff);
  if (kvdLen > 0) kvdBuf.copy(out, kvdOff);
  if (sgdLen > 0) sgdBuf.copy(out, sgdOff);
  for (let i = 0; i < levelCount; i++) {
    levels[i].data.copy(out, levelOffsets[i]);
  }
  return out;
}

function makeKtx2MipLevels(rng, w, h, d, layers, faces, mipCount, blockW, blockH, blockBytes, tagBase, uncompMult = 1) {
  const levels = [];
  let mw = w;
  let mh = Math.max(1, h);
  let md = Math.max(1, d);
  const effLayers = Math.max(1, layers);
  for (let m = 0; m < mipCount; m++) {
    const bx = divCeil(mw, blockW);
    const by = divCeil(mh, blockH);
    const len = bx * by * blockBytes * md * faces * effLayers;
    levels.push({
      data: makePayload(rng, len, (tagBase + m * 7) & 0xff),
      uncompressedLen: len * uncompMult,
    });
    mw = Math.max(1, mw >> 1);
    mh = Math.max(1, mh >> 1);
    md = Math.max(1, md >> 1);
  }
  return levels;
}

// ---------------------------------------------------------------------------
// DDS / DX10 Canonical Builder
// ---------------------------------------------------------------------------

const DDS_MAGIC = 0x20534444;
const DDSD_CAPS = 0x1;
const DDSD_HEIGHT = 0x2;
const DDSD_WIDTH = 0x4;
const DDSD_PITCH = 0x8;
const DDSD_PIXELFORMAT = 0x1000;
const DDSD_MIPMAPCOUNT = 0x20000;
const DDSD_LINEARSIZE = 0x80000;

const DDPF_ALPHA_PIXELS = 0x1;
const DDPF_FOURCC = 0x4;
const DDPF_RGB = 0x40;

const DDSCAPS_COMPLEX = 0x8;
const DDSCAPS_TEXTURE = 0x1000;
const DDSCAPS_MIPMAP = 0x400000;

const FOURCC_DXT1 = 0x31545844;
const FOURCC_DXT5 = 0x35545844;
const FOURCC_DX10 = 0x30315844;

function ddsMipSize(w, h, blockW, blockH, blockBytes, bpp) {
  if (blockBytes !== null) {
    return Math.max(1, divCeil(w, blockW)) * Math.max(1, divCeil(h, blockH)) * blockBytes;
  }
  return divCeil(w * bpp, 8) * h;
}

function buildDds(opts) {
  const { width, height, mipCount, arraySize, isDx10, dxgiFormat, alphaMode, pf, blockW, blockH, blockBytes, bpp, rng, tagBase } = opts;

  let stride = 0;
  let mw = width;
  let mh = height;
  for (let m = 0; m < mipCount; m++) {
    stride += ddsMipSize(mw, mh, blockW, blockH, blockBytes, bpp);
    mw = Math.max(1, mw >> 1);
    mh = Math.max(1, mh >> 1);
  }
  const totalDataLen = stride * arraySize;
  const headerLen = isDx10 ? 148 : 128;
  const out = Buffer.alloc(headerLen + totalDataLen);

  let flags = DDSD_CAPS | DDSD_HEIGHT | DDSD_WIDTH | DDSD_PIXELFORMAT;
  let caps = DDSCAPS_TEXTURE;
  if (mipCount > 1) {
    flags |= DDSD_MIPMAPCOUNT;
    caps |= DDSCAPS_COMPLEX | DDSCAPS_MIPMAP;
  }
  if (arraySize > 1) {
    caps |= DDSCAPS_COMPLEX;
  }

  let pitchOrLinear;
  if (blockBytes !== null) {
    flags |= DDSD_LINEARSIZE;
    pitchOrLinear = ddsMipSize(width, height, blockW, blockH, blockBytes, null);
  } else {
    flags |= DDSD_PITCH;
    pitchOrLinear = divCeil(width * bpp, 8);
  }

  out.writeUInt32LE(DDS_MAGIC, 0);
  out.writeUInt32LE(124, 4);
  out.writeUInt32LE(flags, 8);
  out.writeUInt32LE(height, 12);
  out.writeUInt32LE(width, 16);
  out.writeUInt32LE(pitchOrLinear, 20);
  out.writeUInt32LE(0, 24); // depth
  out.writeUInt32LE(mipCount > 1 ? mipCount : 0, 28);
  // reserved1[11] at 32..76 are already zero
  // DDS_PIXELFORMAT at 76..108
  out.writeUInt32LE(32, 76);
  out.writeUInt32LE(pf.flags, 80);
  out.writeUInt32LE(pf.fourcc, 84);
  out.writeUInt32LE(pf.rgbBitCount, 88);
  out.writeUInt32LE(pf.rMask, 92);
  out.writeUInt32LE(pf.gMask, 96);
  out.writeUInt32LE(pf.bMask, 100);
  out.writeUInt32LE(pf.aMask, 104);
  out.writeUInt32LE(caps, 108);
  out.writeUInt32LE(0, 112); // caps2

  if (isDx10) {
    out.writeUInt32LE(dxgiFormat, 128);
    out.writeUInt32LE(3, 132); // Texture2D
    out.writeUInt32LE(0, 136); // misc_flag
    out.writeUInt32LE(arraySize, 140);
    out.writeUInt32LE(alphaMode, 144);
  }

  const payload = makePayload(rng, totalDataLen, tagBase);
  payload.copy(out, headerLen);
  return out;
}

// ---------------------------------------------------------------------------
// Generate the 12 GPU Texture Containers (~240 KiB total)
// ---------------------------------------------------------------------------

function generateAll() {
  const rng = makeRng(0x155b100d);
  const records = [];

  // KTX2 #0: 2D R8G8B8A8_UNORM (64x64, 5 mips, RGBSDA 4 samples, 5 KVD)
  records.push([0, buildKtx2({
    vkFormat: 37, typeSize: 1,
    pixelWidth: 64, pixelHeight: 64, pixelDepth: 0, layerCount: 0, faceCount: 1,
    supercompressionScheme: 0,
    dfd: {
      colorModel: 1, colorPrimaries: 1, transferFunction: 1, flags: 0,
      blockDims: [1, 1, 1, 1],
      bytesPlanes: [4, 0, 0, 0, 0, 0, 0, 0],
      samples: [
        { bitOffset: 0, bitLength: 8, channelType: 0, qualifiers: 0, positions: [0, 0, 0, 0], lower: 0, upper: 255 },
        { bitOffset: 8, bitLength: 8, channelType: 1, qualifiers: 0, positions: [0, 0, 0, 0], lower: 0, upper: 255 },
        { bitOffset: 16, bitLength: 8, channelType: 2, qualifiers: 0, positions: [0, 0, 0, 0], lower: 0, upper: 255 },
        { bitOffset: 24, bitLength: 8, channelType: 15, qualifiers: 0, positions: [0, 0, 0, 0], lower: 0, upper: 255 },
      ],
    },
    kvd: [
      ['KTXwriter', 'ktx2_dds-bench 0.1.0\0'],
      ['KTXorientation', 'rd\0'],
      ['KTXswizzle', 'rgba\0'],
      ['KTXwriterScParams', '--uncompressed\0'],
      ['blood.asset.id', 'tex_albedo_2d_rgba8_00\0'],
    ],
    sgd: null,
    levels: makeKtx2MipLevels(rng, 64, 64, 0, 0, 1, 5, 1, 1, 4, 0x11),
  })]);

  // KTX2 #1: 2D BC7_UNORM_BLOCK (128x128, 6 mips, BC7 1 sample, 4 KVD)
  records.push([0, buildKtx2({
    vkFormat: 145, typeSize: 1,
    pixelWidth: 128, pixelHeight: 128, pixelDepth: 0, layerCount: 0, faceCount: 1,
    supercompressionScheme: 0,
    dfd: {
      colorModel: 134, colorPrimaries: 1, transferFunction: 1, flags: 0,
      blockDims: [4, 4, 1, 1],
      bytesPlanes: [16, 0, 0, 0, 0, 0, 0, 0],
      samples: [
        { bitOffset: 0, bitLength: 128, channelType: 0, qualifiers: 0, positions: [0, 0, 0, 0], lower: 0, upper: 0xffffffff },
      ],
    },
    kvd: [
      ['KTXwriter', 'ktx2_dds-bench 0.1.0\0'],
      ['KTXorientation', 'rd\0'],
      ['blood.compression', 'bc7-hq\0'],
      ['blood.asset.id', 'tex_normal_bc7_01\0'],
    ],
    sgd: null,
    levels: makeKtx2MipLevels(rng, 128, 128, 0, 0, 1, 6, 4, 4, 16, 0x22),
  })]);

  // KTX2 #2: 2D R16G16B16A16_SFLOAT (44x44, 4 mips, RGBSDA float 4 samples, 5 KVD)
  records.push([0, buildKtx2({
    vkFormat: 97, typeSize: 2,
    pixelWidth: 44, pixelHeight: 44, pixelDepth: 0, layerCount: 0, faceCount: 1,
    supercompressionScheme: 0,
    dfd: {
      colorModel: 1, colorPrimaries: 4, transferFunction: 1, flags: 1,
      blockDims: [1, 1, 1, 1],
      bytesPlanes: [8, 0, 0, 0, 0, 0, 0, 0],
      samples: [
        { bitOffset: 0, bitLength: 16, channelType: 0, qualifiers: 12, positions: [0, 0, 0, 0], lower: 0xbf800000, upper: 0x3f800000 },
        { bitOffset: 16, bitLength: 16, channelType: 1, qualifiers: 12, positions: [0, 0, 0, 0], lower: 0xbf800000, upper: 0x3f800000 },
        { bitOffset: 32, bitLength: 16, channelType: 2, qualifiers: 12, positions: [0, 0, 0, 0], lower: 0xbf800000, upper: 0x3f800000 },
        { bitOffset: 48, bitLength: 16, channelType: 15, qualifiers: 12, positions: [0, 0, 0, 0], lower: 0xbf800000, upper: 0x3f800000 },
      ],
    },
    kvd: [
      ['KTXwriter', 'ktx2_dds-bench 0.1.0\0'],
      ['KTXorientation', 'rd\0'],
      ['KTXcolorspace', 'bt2020-linear\0'],
      ['blood.hdr.exposure', '1.0\0'],
      ['blood.asset.id', 'tex_env_rgba16f_02\0'],
    ],
    sgd: null,
    levels: makeKtx2MipLevels(rng, 44, 44, 0, 0, 1, 4, 1, 1, 8, 0x33),
  })]);

  // KTX2 #3: Cubemap BC3_SRGB_BLOCK (48x48, 6 faces x 3 mips, BC3 sRGB 2 samples, 5 KVD)
  records.push([0, buildKtx2({
    vkFormat: 138, typeSize: 1,
    pixelWidth: 48, pixelHeight: 48, pixelDepth: 0, layerCount: 0, faceCount: 6,
    supercompressionScheme: 0,
    dfd: {
      colorModel: 130, colorPrimaries: 1, transferFunction: 2, flags: 0,
      blockDims: [4, 4, 1, 1],
      bytesPlanes: [16, 0, 0, 0, 0, 0, 0, 0],
      samples: [
        { bitOffset: 0, bitLength: 64, channelType: 15, qualifiers: 1, positions: [0, 0, 0, 0], lower: 0, upper: 0xffffffff },
        { bitOffset: 64, bitLength: 64, channelType: 0, qualifiers: 0, positions: [0, 0, 0, 0], lower: 0, upper: 0xffffffff },
      ],
    },
    kvd: [
      ['KTXwriter', 'ktx2_dds-bench 0.1.0\0'],
      ['KTXorientation', 'rd\0'],
      ['KTXcubemapIncomplete', Buffer.from([0x3f])],
      ['blood.skybox', 'noon-clear\0'],
      ['blood.asset.id', 'tex_sky_cube_bc3_03\0'],
    ],
    sgd: null,
    levels: makeKtx2MipLevels(rng, 48, 48, 0, 0, 6, 3, 4, 4, 16, 0x44),
  })]);

  // KTX2 #4: Texture2DArray R8G8B8A8_SRGB (32x32, 4 layers x 3 mips, 6 KVD)
  records.push([0, buildKtx2({
    vkFormat: 43, typeSize: 1,
    pixelWidth: 32, pixelHeight: 32, pixelDepth: 0, layerCount: 4, faceCount: 1,
    supercompressionScheme: 0,
    dfd: {
      colorModel: 1, colorPrimaries: 1, transferFunction: 2, flags: 0,
      blockDims: [1, 1, 1, 1],
      bytesPlanes: [4, 0, 0, 0, 0, 0, 0, 0],
      samples: [
        { bitOffset: 0, bitLength: 8, channelType: 0, qualifiers: 0, positions: [0, 0, 0, 0], lower: 0, upper: 255 },
        { bitOffset: 8, bitLength: 8, channelType: 1, qualifiers: 0, positions: [0, 0, 0, 0], lower: 0, upper: 255 },
        { bitOffset: 16, bitLength: 8, channelType: 2, qualifiers: 0, positions: [0, 0, 0, 0], lower: 0, upper: 255 },
        { bitOffset: 24, bitLength: 8, channelType: 15, qualifiers: 1, positions: [0, 0, 0, 0], lower: 0, upper: 255 },
      ],
    },
    kvd: [
      ['KTXwriter', 'ktx2_dds-bench 0.1.0\0'],
      ['KTXorientation', 'rd\0'],
      ['KTXanimData', Buffer.from([4, 0, 0, 0, 60, 0, 0, 0, 0, 0, 0, 0])],
      ['blood.atlas.layers', '4\0'],
      ['blood.material', 'terrain-splat\0'],
      ['blood.asset.id', 'tex_terrain_arr_srgb_04\0'],
    ],
    sgd: null,
    levels: makeKtx2MipLevels(rng, 32, 32, 0, 4, 1, 3, 1, 1, 4, 0x55),
  })]);

  // KTX2 #5: 3D Volume R8G8_UNORM (32x32x6, 3 mips, Zstandard scheme=2 + 128B SGD, 4 KVD)
  records.push([0, buildKtx2({
    vkFormat: 16, typeSize: 1,
    pixelWidth: 32, pixelHeight: 32, pixelDepth: 6, layerCount: 0, faceCount: 1,
    supercompressionScheme: 2,
    dfd: {
      colorModel: 1, colorPrimaries: 1, transferFunction: 1, flags: 0,
      blockDims: [1, 1, 1, 1],
      bytesPlanes: [2, 0, 0, 0, 0, 0, 0, 0],
      samples: [
        { bitOffset: 0, bitLength: 8, channelType: 0, qualifiers: 0, positions: [0, 0, 0, 0], lower: 0, upper: 255 },
        { bitOffset: 8, bitLength: 8, channelType: 1, qualifiers: 0, positions: [0, 0, 0, 0], lower: 0, upper: 255 },
      ],
    },
    kvd: [
      ['KTXwriter', 'ktx2_dds-bench 0.1.0\0'],
      ['KTXorientation', 'rdi\0'],
      ['KTXwriterScParams', '--zcmp 9\0'],
      ['blood.asset.id', 'tex_fog_vol3d_rg8_05\0'],
    ],
    sgd: makePayload(rng, 128, 0x6a),
    levels: makeKtx2MipLevels(rng, 32, 32, 6, 0, 1, 3, 1, 1, 2, 0x66, 2),
  })]);

  // DDS #6: Legacy D3D DXT1 (160x160, 6 mips)
  records.push([1, buildDds({
    width: 160, height: 160, mipCount: 6, arraySize: 1, isDx10: false,
    dxgiFormat: 0, alphaMode: 0,
    pf: { flags: DDPF_FOURCC, fourcc: FOURCC_DXT1, rgbBitCount: 0, rMask: 0, gMask: 0, bMask: 0, aMask: 0 },
    blockW: 4, blockH: 4, blockBytes: 8, bpp: null, rng, tagBase: 0x71,
  })]);

  // DDS #7: Legacy D3D DXT5 (128x128, 6 mips)
  records.push([1, buildDds({
    width: 128, height: 128, mipCount: 6, arraySize: 1, isDx10: false,
    dxgiFormat: 0, alphaMode: 0,
    pf: { flags: DDPF_FOURCC, fourcc: FOURCC_DXT5, rgbBitCount: 0, rMask: 0, gMask: 0, bMask: 0, aMask: 0 },
    blockW: 4, blockH: 4, blockBytes: 16, bpp: null, rng, tagBase: 0x82,
  })]);

  // DDS #8: Legacy D3D RGBA8 bitmask A8B8G8R8 (64x64, 5 mips)
  records.push([1, buildDds({
    width: 64, height: 64, mipCount: 5, arraySize: 1, isDx10: false,
    dxgiFormat: 0, alphaMode: 0,
    pf: {
      flags: DDPF_RGB | DDPF_ALPHA_PIXELS, fourcc: 0, rgbBitCount: 32,
      rMask: 0x000000ff, gMask: 0x0000ff00, bMask: 0x00ff0000, aMask: 0xff000000,
    },
    blockW: null, blockH: null, blockBytes: null, bpp: 32, rng, tagBase: 0x93,
  })]);

  // DDS #9: DX10 BC7_UNorm (128x128, 6 mips)
  records.push([1, buildDds({
    width: 128, height: 128, mipCount: 6, arraySize: 1, isDx10: true,
    dxgiFormat: 98, alphaMode: 1,
    pf: { flags: DDPF_FOURCC, fourcc: FOURCC_DX10, rgbBitCount: 0, rMask: 0, gMask: 0, bMask: 0, aMask: 0 },
    blockW: 4, blockH: 4, blockBytes: 16, bpp: null, rng, tagBase: 0xa4,
  })]);

  // DDS #10: DX10 R16G16B16A16_Float (44x44, 4 mips)
  records.push([1, buildDds({
    width: 44, height: 44, mipCount: 4, arraySize: 1, isDx10: true,
    dxgiFormat: 10, alphaMode: 2,
    pf: { flags: DDPF_FOURCC, fourcc: FOURCC_DX10, rgbBitCount: 0, rMask: 0, gMask: 0, bMask: 0, aMask: 0 },
    blockW: null, blockH: null, blockBytes: null, bpp: 64, rng, tagBase: 0xb5,
  })]);

  // DDS #11: DX10 Texture2DArray R8G8B8A8_UNorm_sRGB (32x32, 4 layers x 3 mips)
  records.push([1, buildDds({
    width: 32, height: 32, mipCount: 3, arraySize: 4, isDx10: true,
    dxgiFormat: 29, alphaMode: 3,
    pf: { flags: DDPF_FOURCC, fourcc: FOURCC_DX10, rgbBitCount: 0, rMask: 0, gMask: 0, bMask: 0, aMask: 0 },
    blockW: null, blockH: null, blockBytes: null, bpp: 32, rng, tagBase: 0xc6,
  })]);

  // Frame as (kind: u8, len: u32_be, bytes[len])
  const framed = [];
  for (const [kind, blob] of records) {
    const hdr = Buffer.alloc(5);
    hdr[0] = kind;
    hdr.writeUInt32BE(blob.length, 1);
    framed.push(hdr, blob);
  }
  return { records, stream: Buffer.concat(framed) };
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (FNV-1a 64-bit, exact parity w/ Blood & Rust)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function oracleKtx2(h, buf) {
  // Validate magic
  if (buf.length < 80 || !buf.subarray(0, 12).equals(KTX2_MAGIC)) {
    throw new Error('oracle: bad ktx2 magic');
  }
  const vkFormat = buf.readUInt32LE(12);
  const typeSize = buf.readUInt32LE(16);
  const pw = buf.readUInt32LE(20);
  const ph = buf.readUInt32LE(24);
  const pd = buf.readUInt32LE(28);
  const lc = buf.readUInt32LE(32);
  const fc = buf.readUInt32LE(36);
  const mlc = buf.readUInt32LE(40);
  const sc = buf.readUInt32LE(44);
  const dfdOff = buf.readUInt32LE(48);
  const dfdLen = buf.readUInt32LE(52);
  const kvdOff = buf.readUInt32LE(56);
  const kvdLen = buf.readUInt32LE(60);
  const sgdOff = Number(buf.readBigUInt64LE(64));
  const sgdLen = Number(buf.readBigUInt64LE(72));

  h = mix(h, vkFormat);
  h = mix(h, typeSize);
  h = mix(h, pw);
  h = mix(h, ph);
  h = mix(h, pd);
  h = mix(h, lc);
  h = mix(h, fc);
  h = mix(h, mlc);
  h = mix(h, sc);

  // DFD
  let pos = dfdOff + 4;
  const dfdEnd = dfdOff + dfdLen;
  let dfdCount = 0;
  while (pos < dfdEnd) {
    const w0 = buf.readUInt32LE(pos);
    const vendor = w0 & 0x1ffff;
    const descType = (w0 >>> 17) & 0x7fff;
    const ver = buf.readUInt16LE(pos + 4);
    const bsz = buf.readUInt16LE(pos + 6);
    const body = buf.subarray(pos + 8, pos + bsz);
    if (vendor === 0 && descType === 0 && ver === 2) {
      h = mix(h, 1);
      h = mix(h, body[0]);
      h = mix(h, body[1]);
      h = mix(h, body[2]);
      h = mix(h, body[3]);
      for (let i = 0; i < 4; i++) h = mix(h, body[4 + i] + 1);
      for (let i = 0; i < 8; i++) h = mix(h, body[8 + i]);
      let sCount = 0;
      for (let sp = 16; sp < body.length; sp += 16) {
        h = mix(h, body.readUInt16LE(sp));
        h = mix(h, body[sp + 2] + 1);
        h = mix(h, body[sp + 3] & 0x0f);
        h = mix(h, (body[sp + 3] >>> 4) & 0x0f);
        for (let k = 0; k < 4; k++) h = mix(h, body[sp + 4 + k]);
        h = mix(h, body.readUInt32LE(sp + 8));
        h = mix(h, body.readUInt32LE(sp + 12));
        sCount++;
      }
      h = mix(h, sCount);
    } else {
      h = mix(h, 2);
      h = mix(h, vendor);
      h = mix(h, descType);
      h = mix(h, ver);
      h = mix(h, body.length);
      h = foldBytes(h, body);
    }
    pos += bsz;
    dfdCount++;
  }
  h = mix(h, dfdCount);

  // KVD
  let kp = kvdOff;
  const kvdEnd = kvdOff + kvdLen;
  let kvdCount = 0;
  while (kp < kvdEnd) {
    const entryLen = buf.readUInt32LE(kp);
    kp += 4;
    const entry = buf.subarray(kp, kp + entryLen);
    const nul = entry.indexOf(0);
    const key = entry.subarray(0, nul);
    const val = entry.subarray(nul + 1);
    h = mix(h, key.length);
    h = foldBytes(h, key);
    h = mix(h, val.length);
    h = foldBytes(h, val);
    const pad = (4 - (entryLen % 4)) % 4;
    kp += entryLen + pad;
    kvdCount++;
  }
  h = mix(h, kvdCount);

  // SGD
  const sgd = buf.subarray(sgdOff, sgdOff + sgdLen);
  h = mix(h, sgd.length);
  h = foldBytes(h, sgd);

  // Levels
  const effLevels = Math.max(1, mlc);
  for (let i = 0; i < effLevels; i++) {
    const base = 80 + i * 24;
    const loff = Number(buf.readBigUInt64LE(base));
    const llen = Number(buf.readBigUInt64LE(base + 8));
    const ulen = buf.readBigUInt64LE(base + 16);
    const ldata = buf.subarray(loff, loff + llen);
    h = mix(h, ulen);
    h = mix(h, ldata.length);
    h = foldBytes(h, ldata);
  }
  h = mix(h, effLevels);
  return h;
}

function oracleDds(h, buf) {
  if (buf.length < 128 || buf.readUInt32LE(0) !== DDS_MAGIC) {
    throw new Error('oracle: bad dds magic');
  }
  const flags = buf.readUInt32LE(8);
  const height = buf.readUInt32LE(12);
  const width = buf.readUInt32LE(16);
  const depth = (flags & 0x800000) ? buf.readUInt32LE(24) : 1;
  const mipCount = (flags & DDSD_MIPMAPCOUNT) ? buf.readUInt32LE(28) : 1;
  const pfFlags = buf.readUInt32LE(80);
  const hasFourcc = (pfFlags & DDPF_FOURCC) !== 0;
  const fourcc = hasFourcc ? buf.readUInt32LE(84) : 0;
  const rgbBitCount = (pfFlags & (DDPF_RGB | 0x20000)) ? buf.readUInt32LE(88) : 0;
  const isDx10 = hasFourcc && fourcc === FOURCC_DX10;

  let dxgiRaw = 0;
  let hasD3d = 0;
  let numLayers = 1;
  let resDim = 0, miscFlag = 0, arrSize = 0, alphaMode = 0;
  let dataStart = 128;
  let blockW = null, blockH = null, blockBytes = null, bpp = null;

  if (isDx10) {
    dataStart = 148;
    dxgiRaw = buf.readUInt32LE(128);
    resDim = buf.readUInt32LE(132);
    miscFlag = buf.readUInt32LE(136);
    arrSize = buf.readUInt32LE(140);
    alphaMode = buf.readUInt32LE(144);
    numLayers = (miscFlag & 0x4) ? arrSize * 6 : arrSize;
    hasD3d = 0;
    if (dxgiRaw === 98) { blockW = 4; blockH = 4; blockBytes = 16; }
    else if (dxgiRaw === 10) { bpp = 64; }
    else if (dxgiRaw === 29) { bpp = 32; }
    else throw new Error(`oracle: unsupported dxgi ${dxgiRaw}`);
  } else {
    if (fourcc === FOURCC_DXT1) { dxgiRaw = 72; hasD3d = 1; blockW = 4; blockH = 4; blockBytes = 8; }
    else if (fourcc === FOURCC_DXT5) { dxgiRaw = 78; hasD3d = 1; blockW = 4; blockH = 4; blockBytes = 16; }
    else if (!hasFourcc && rgbBitCount === 32) { dxgiRaw = 0; hasD3d = 1; bpp = 32; }
    else throw new Error('oracle: unsupported legacy dds');
  }

  h = mix(h, width);
  h = mix(h, height);
  h = mix(h, depth);
  h = mix(h, mipCount);
  h = mix(h, numLayers);
  h = mix(h, dxgiRaw);
  h = mix(h, hasD3d);
  if (isDx10) {
    h = mix(h, 1);
    h = mix(h, dxgiRaw);
    h = mix(h, resDim);
    h = mix(h, miscFlag);
    h = mix(h, arrSize);
    h = mix(h, alphaMode);
  } else {
    h = mix(h, 0);
    h = mix(h, fourcc);
    h = mix(h, rgbBitCount);
  }

  let stride = 0;
  let mw = width, mh = height;
  for (let m = 0; m < mipCount; m++) {
    stride += ddsMipSize(mw, mh, blockW, blockH, blockBytes, bpp);
    mw = Math.max(1, mw >> 1);
    mh = Math.max(1, mh >> 1);
  }
  const body = buf.subarray(dataStart);
  for (let layer = 0; layer < numLayers; layer++) {
    const lslice = body.subarray(layer * stride, (layer + 1) * stride);
    h = mix(h, lslice.length);
    h = foldBytes(h, lslice);
  }
  return h;
}

function oracleOneCall(stream) {
  let h = FNV_OFFSET;
  let pos = 0;
  let ktx2Count = 0;
  let ddsCount = 0;
  while (pos < stream.length) {
    const kind = stream[pos];
    const len = stream.readUInt32BE(pos + 1);
    pos += 5;
    const blob = stream.subarray(pos, pos + len);
    pos += len;
    h = mix(h, kind);
    h = mix(h, len);
    if (kind === 0) {
      h = oracleKtx2(h, blob);
      ktx2Count++;
    } else if (kind === 1) {
      h = oracleDds(h, blob);
      ddsCount++;
    } else {
      throw new Error(`bad kind ${kind}`);
    }
  }
  h = mix(h, ktx2Count);
  h = mix(h, ddsCount);
  h = mix(h, ktx2Count + ddsCount);
  return h;
}

const { records, stream } = generateAll();
writeFileSync(OUT_PATH, stream);

const sha256 = createHash('sha256').update(stream).digest('hex');
const checksum = oracleOneCall(stream);
let ktx2Bytes = 0;
let ddsBytes = 0;
for (const [kind, blob] of records) {
  if (kind === 0) ktx2Bytes += blob.length;
  else ddsBytes += blob.length;
}

console.log(`wrote ${OUT_PATH}`);
console.log(`size=${stream.length} bytes (${(stream.length / 1024).toFixed(2)} KiB)`);
console.log(`ktx2_files=6 (${ktx2Bytes} bytes, ${(ktx2Bytes / 1024).toFixed(2)} KiB)`);
console.log(`dds_files=6 (${ddsBytes} bytes, ${(ddsBytes / 1024).toFixed(2)} KiB)`);
console.log(`sha256=${sha256}`);
console.log(`oracle_checksum_hex=0x${checksum.toString(16).padStart(16, '0')}`);
console.log(`oracle_checksum_dec=${checksum.toString(10)}`);
