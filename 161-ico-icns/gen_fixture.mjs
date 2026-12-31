#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 161-ico-icns.
// Produces _bench/161-ico-icns/fixture.bin (~220-260 KiB) containing 8 real icon
// containers framed as (kind: u8 [0=ICO/CUR, 1=ICNS], len: u32_be, bytes[len]):
//
//   5x Windows ICO / CUR:
//     #0: App Icon Bundle 32bpp BGRA (16x16, 32x32, 48x48, 64x64)
//     #1: Toolbar Icon Bundle mixed 32bpp BGRA + 24bpp BGR (16, 32, 48, 64)
//     #2: Legacy Palette Bundle (16x16 4bpp, 32x32 8bpp, 48x48 8bpp, 64x64 8bpp)
//     #3: Classic Multi-Depth Bundle (16x16 1bpp, 24x24 4bpp, 32x32 16bpp, 48x48 24bpp, 64x64 24bpp)
//     #4: Windows Cursor (.cur) Bundle with hotspots (16x16 32bpp, 32x32 24bpp, 48x48 32bpp, 32x32 8bpp)
//
//   4x macOS ICNS Families:
//     #5: Full macOS App Icon A (TOC, icnV, is32+s8mk 16, il32+l8mk 32, ih32+h8mk 48, it32+t8mk 128)
//     #6: Full macOS App Icon B (TOC, icnV, is32+s8mk 16, il32+l8mk 32, ih32+h8mk 48, it32+t8mk 128)
//     #7: Full macOS App Icon C high-detail (TOC, icnV, is32+s8mk, il32+l8mk, ih32+h8mk, it32+t8mk)
//     #8: macOS Retina ARGB + Classic Palette Family (TOC, is32+s8mk, il32+l8mk, ih32+h8mk,
//         ic04 16x16 ARGB, ic05 32x32 ARGB, ics4+ics# 16x16 Palette4, icl8+ICN# 32x32 Palette8)

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// ---------------------------------------------------------------------------
// Deterministic Synthetic Icon Artwork Generator (Rounded Squircle + Emblem)
// ---------------------------------------------------------------------------

function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// Generates realistic icon RGBA8 artwork: flat transparent corners, smooth squircle body,
// horizontal color bands (realistic RLE runs!), and geometric inner glyph.
function makeIconRgba(w, h, themeSeed, binaryAlpha) {
  const rng = makeRng(themeSeed);
  const c1 = [40 + (rng() % 180), 40 + (rng() % 180), 40 + (rng() % 180)];
  const c2 = [30 + (rng() % 200), 30 + (rng() % 200), 30 + (rng() % 200)];
  const accent = [200 + (rng() % 55), 180 + (rng() % 75), 60 + (rng() % 160)];
  const out = Buffer.allocUnsafe(w * h * 4);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const rx = Math.max(1, w * 0.44);
  const ry = Math.max(1, h * 0.44);

  for (let y = 0; y < h; y++) {
    // Quantized vertical band produces realistic PackBits RLE runs mixed with edges
    const band = Math.floor((y * 8) / h);
    const t = band / 7;
    const br = Math.round(c1[0] * (1 - t) + c2[0] * t);
    const bg = Math.round(c1[1] * (1 - t) + c2[1] * t);
    const bb = Math.round(c1[2] * (1 - t) + c2[2] * t);

    for (let x = 0; x < w; x++) {
      const dx = Math.abs(x - cx) / rx;
      const dy = Math.abs(y - cy) / ry;
      const d4 = dx * dx * dx * dx + dy * dy * dy * dy;
      const off = (y * w + x) * 4;

      let r = 0, g = 0, b = 0, a = 0;
      if (d4 <= 1.0) {
        r = br; g = bg; b = bb; a = 255;
        // Inner ring / emblem
        const dist2 = dx * dx + dy * dy;
        if (dist2 < 0.28) {
          r = accent[0];
          g = accent[1];
          b = accent[2];
        } else if (dist2 < 0.36) {
          // Subtle noise edge for realistic literal runs
          const j = rng() & 0x1f;
          r = Math.min(255, br + j);
          g = Math.max(0, bg - (j >> 1));
          b = Math.min(255, bb + (j >> 1));
        }
      } else if (!binaryAlpha && d4 <= 1.22) {
        // Anti-aliased halo with non-binary alpha (for 32bpp ICO & ICNS *8mk / ARGB)
        const frac = Math.max(0, Math.min(1, (1.22 - d4) / 0.22));
        r = br; g = bg; b = bb;
        a = Math.max(16, Math.min(240, Math.round(frac * 255)));
      }
      out[off] = r;
      out[off + 1] = g;
      out[off + 2] = b;
      out[off + 3] = a;
    }
  }
  // Guarantee at least one opaque pixel so 32bpp alpha is never all-zero
  const mid = (Math.floor(h / 2) * w + Math.floor(w / 2)) * 4;
  out[mid + 3] = 255;
  return out;
}

// ---------------------------------------------------------------------------
// Windows ICO / CUR Builders (1, 4, 8, 16, 24, 32 bpp)
// ---------------------------------------------------------------------------

function bmpRowStride(w, bpp) {
  return Math.floor((w * bpp + 31) / 32) * 4;
}

function buildAndMask(w, h, rgba) {
  const stride = bmpRowStride(w, 1);
  const out = Buffer.alloc(stride * h);
  const maskBytes = Math.ceil(w / 8);
  for (let row = 0; row < h; row++) {
    const srcRow = (h - 1 - row) * w * 4;
    const dstRow = row * stride;
    for (let bi = 0; bi < maskBytes; bi++) {
      let mb = 0;
      for (let bit = 0; bit < 8; bit++) {
        const col = bi * 8 + bit;
        if (col >= w) break;
        if (rgba[srcRow + col * 4 + 3] === 0) {
          mb |= (1 << (7 - bit));
        }
      }
      out[dstRow + bi] = mb;
    }
  }
  return out;
}

function buildBmpHeader(w, h, bpp, colorsUsed = 0) {
  const hdr = Buffer.alloc(40);
  hdr.writeUInt32LE(40, 0);
  hdr.writeInt32LE(w, 4);
  hdr.writeInt32LE(h * 2, 8);
  hdr.writeUInt16LE(1, 12);
  hdr.writeUInt16LE(bpp, 14);
  hdr.writeUInt32LE(0, 16); // BI_RGB
  hdr.writeUInt32LE(colorsUsed, 32);
  return hdr;
}

function encodeIcoBmp32(w, h, rgba) {
  const hdr = buildBmpHeader(w, h, 32);
  const xor = Buffer.allocUnsafe(w * h * 4);
  for (let row = 0; row < h; row++) {
    const srcRow = (h - 1 - row) * w * 4;
    const dstRow = row * w * 4;
    for (let x = 0; x < w; x++) {
      xor[dstRow + x * 4] = rgba[srcRow + x * 4 + 2];
      xor[dstRow + x * 4 + 1] = rgba[srcRow + x * 4 + 1];
      xor[dstRow + x * 4 + 2] = rgba[srcRow + x * 4];
      xor[dstRow + x * 4 + 3] = rgba[srcRow + x * 4 + 3];
    }
  }
  const mask = buildAndMask(w, h, rgba);
  return { colorCount: 0, bpp: 32, data: Buffer.concat([hdr, xor, mask]) };
}

function encodeIcoBmp24(w, h, rgba) {
  const hdr = buildBmpHeader(w, h, 24);
  const stride = bmpRowStride(w, 24);
  const xor = Buffer.alloc(stride * h);
  for (let row = 0; row < h; row++) {
    const srcRow = (h - 1 - row) * w * 4;
    const dstRow = row * stride;
    for (let x = 0; x < w; x++) {
      xor[dstRow + x * 3] = rgba[srcRow + x * 4 + 2];
      xor[dstRow + x * 3 + 1] = rgba[srcRow + x * 4 + 1];
      xor[dstRow + x * 3 + 2] = rgba[srcRow + x * 4];
    }
  }
  const mask = buildAndMask(w, h, rgba);
  return { colorCount: 0, bpp: 24, data: Buffer.concat([hdr, xor, mask]) };
}

function encodeIcoBmp16(w, h, rgba) {
  const hdr = buildBmpHeader(w, h, 16);
  const stride = bmpRowStride(w, 16);
  const xor = Buffer.alloc(stride * h);
  for (let row = 0; row < h; row++) {
    const srcRow = (h - 1 - row) * w * 4;
    const dstRow = row * stride;
    for (let x = 0; x < w; x++) {
      const r5 = (rgba[srcRow + x * 4] >> 3) & 0x1f;
      const g5 = (rgba[srcRow + x * 4 + 1] >> 3) & 0x1f;
      const b5 = (rgba[srcRow + x * 4 + 2] >> 3) & 0x1f;
      xor.writeUInt16LE((r5 << 10) | (g5 << 5) | b5, dstRow + x * 2);
    }
  }
  const mask = buildAndMask(w, h, rgba);
  return { colorCount: 0, bpp: 16, data: Buffer.concat([hdr, xor, mask]) };
}

function encodeIcoBmpIndexed(w, h, bpp, seed) {
  const rng = makeRng(seed);
  const maxColors = 1 << bpp;
  const hdr = buildBmpHeader(w, h, bpp, 0);
  const pal = Buffer.alloc(maxColors * 4);
  for (let i = 0; i < maxColors; i++) {
    pal[i * 4] = (i * 37 + (rng() & 0x3f)) & 0xff;     // B
    pal[i * 4 + 1] = (i * 73 + (rng() & 0x3f)) & 0xff; // G
    pal[i * 4 + 2] = (i * 113 + (rng() & 0x3f)) & 0xff; // R
    pal[i * 4 + 3] = 0;
  }
  const stride = bmpRowStride(w, bpp);
  const xor = Buffer.alloc(stride * h);
  const rgbaMask = Buffer.alloc(w * h * 4);
  for (let row = 0; row < h; row++) {
    const y = h - 1 - row;
    const dstRow = row * stride;
    for (let x = 0; x < w; x++) {
      const idx = ((x * 5 + y * 3 + (rng() % 7)) & (maxColors - 1));
      const transparent = ((x === 0 || x === w - 1) && (y === 0 || y === h - 1));
      rgbaMask[(y * w + x) * 4 + 3] = transparent ? 0 : 255;
      if (bpp === 8) {
        xor[dstRow + x] = idx;
      } else if (bpp === 4) {
        const byteOff = dstRow + (x >> 1);
        if ((x & 1) === 0) xor[byteOff] |= (idx << 4);
        else xor[byteOff] |= (idx & 0x0f);
      } else {
        const byteOff = dstRow + (x >> 3);
        if (idx & 1) xor[byteOff] |= (1 << (7 - (x & 7)));
      }
    }
  }
  const mask = buildAndMask(w, h, rgbaMask);
  return { colorCount: maxColors >= 256 ? 0 : maxColors, bpp, data: Buffer.concat([hdr, pal, xor, mask]) };
}

function buildIcoFile(resourceType, entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(resourceType, 2);
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(entries.length * 16);
  let offset = 6 + entries.length * 16;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const off = i * 16;
    dir[off] = e.w >= 256 ? 0 : e.w;
    dir[off + 1] = e.h >= 256 ? 0 : e.h;
    dir[off + 2] = e.colorCount;
    dir[off + 3] = 0;
    if (resourceType === 2) {
      dir.writeUInt16LE(e.hx, off + 4);
      dir.writeUInt16LE(e.hy, off + 6);
    } else {
      dir.writeUInt16LE(1, off + 4);
      dir.writeUInt16LE(e.bpp, off + 6);
    }
    dir.writeUInt32LE(e.data.length, off + 8);
    dir.writeUInt32LE(offset, off + 12);
    offset += e.data.length;
  }
  return Buffer.concat([header, dir, ...entries.map((e) => e.data)]);
}

// ---------------------------------------------------------------------------
// macOS ICNS Builders (PackBits RLE24, ARGB, *8mk, Palette4/8 + MonoA, TOC)
// ---------------------------------------------------------------------------

function encodeRleChannel(rgba, numPixels, channel) {
  const out = [];
  let pixel = 0;
  let litStart = 0;
  while (pixel < numPixels) {
    const val = rgba[pixel * 4 + channel];
    let runLen = 1;
    while (pixel + runLen < numPixels && runLen < 130 && rgba[(pixel + runLen) * 4 + channel] === val) {
      runLen++;
    }
    if (runLen >= 3) {
      while (litStart < pixel) {
        const litLen = Math.min(128, pixel - litStart);
        out.push(litLen - 1);
        for (let j = 0; j < litLen; j++) out.push(rgba[(litStart + j) * 4 + channel]);
        litStart += litLen;
      }
      out.push(runLen + 125);
      out.push(val);
      pixel += runLen;
      litStart = pixel;
    } else {
      pixel += runLen;
    }
  }
  while (litStart < pixel) {
    const litLen = Math.min(128, pixel - litStart);
    out.push(litLen - 1);
    for (let j = 0; j < litLen; j++) out.push(rgba[(litStart + j) * 4 + channel]);
    litStart += litLen;
  }
  return Buffer.from(out);
}

function encodeIcnsRle24(w, h, rgba) {
  const numPixels = w * h;
  const parts = [];
  if (w === 128 && h === 128) parts.push(Buffer.from([0, 0, 0, 0]));
  parts.push(encodeRleChannel(rgba, numPixels, 0));
  parts.push(encodeRleChannel(rgba, numPixels, 1));
  parts.push(encodeRleChannel(rgba, numPixels, 2));
  return Buffer.concat(parts);
}

function encodeIcnsMask8(w, h, rgba) {
  const n = w * h;
  const out = Buffer.allocUnsafe(n);
  for (let i = 0; i < n; i++) out[i] = rgba[i * 4 + 3];
  return out;
}

function encodeIcnsArgb(w, h, rgba) {
  const numPixels = w * h;
  return Buffer.concat([
    Buffer.from('ARGB', 'ascii'),
    encodeRleChannel(rgba, numPixels, 3),
    encodeRleChannel(rgba, numPixels, 0),
    encodeRleChannel(rgba, numPixels, 1),
    encodeRleChannel(rgba, numPixels, 2),
  ]);
}

function buildIcnsFile(chunks, withToc, versionBe) {
  const all = [];
  if (versionBe !== null) {
    const vb = Buffer.alloc(4);
    vb.writeUInt32BE(versionBe >>> 0, 0);
    all.push({ tag: 'icnV', data: vb });
  }
  for (const c of chunks) all.push(c);

  const finalChunks = [];
  if (withToc) {
    const toc = Buffer.alloc(all.length * 8);
    for (let i = 0; i < all.length; i++) {
      toc.write(all[i].tag, i * 8, 4, 'ascii');
      toc.writeUInt32BE(8 + all[i].data.length, i * 8 + 4);
    }
    finalChunks.push({ tag: 'TOC ', data: toc });
  }
  for (const c of all) finalChunks.push(c);

  let total = 8;
  for (const c of finalChunks) total += 8 + c.data.length;
  const out = Buffer.allocUnsafe(total);
  out.write('icns', 0, 4, 'ascii');
  out.writeUInt32BE(total, 4);
  let pos = 8;
  for (const c of finalChunks) {
    out.write(c.tag, pos, 4, 'ascii');
    out.writeUInt32BE(8 + c.data.length, pos + 4);
    c.data.copy(out, pos + 8);
    pos += 8 + c.data.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Independent Wire Oracle (Parses & Decodes Serialized Fixture Bytes -> FNV-1a 64)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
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

const MAC_PALETTE_16 = [
  [0xff, 0xff, 0xff], [0xfc, 0xf3, 0x05], [0xff, 0x64, 0x02], [0xdd, 0x08, 0x06],
  [0xf2, 0x08, 0x84], [0x46, 0x00, 0xa5], [0x00, 0x00, 0xd4], [0x02, 0xab, 0xea],
  [0x1f, 0xb7, 0x14], [0x00, 0x64, 0x11], [0x56, 0x2c, 0x05], [0x90, 0x71, 0x3a],
  [0xc0, 0xc0, 0xc0], [0x80, 0x80, 0x80], [0x40, 0x40, 0x40], [0x00, 0x00, 0x00],
];

function macPalette256(idx) {
  if (idx < 215) {
    const r = (5 - Math.floor(idx / 36)) * 51;
    const rem = idx % 36;
    const g = (5 - Math.floor(rem / 6)) * 51;
    const b = (5 - (rem % 6)) * 51;
    return [r, g, b];
  }
  if (idx === 255) return [0, 0, 0];
  const ramp = [0xee, 0xdd, 0xbb, 0xaa, 0x88, 0x77, 0x55, 0x44, 0x22, 0x11];
  const off = idx - 215;
  const g = Math.floor(off / 10);
  const v = ramp[off % 10];
  if (g === 0) return [v, 0, 0];
  if (g === 1) return [0, v, 0];
  if (g === 2) return [0, 0, v];
  return [v, v, v];
}

function oracleDecodeIcoBmp(buf) {
  if (buf.readUInt32LE(0) !== 40) throw new Error('bad bmp hdr');
  const w = buf.readInt32LE(4);
  const h = buf.readInt32LE(8) / 2;
  const bpp = buf.readUInt16LE(14);
  const clrUsed = buf.readUInt32LE(32);
  const maxC = bpp <= 8 ? (1 << bpp) : 0;
  const numC = maxC === 0 ? 0 : (clrUsed === 0 || clrUsed > maxC ? maxC : clrUsed);
  const pal = [];
  for (let i = 0; i < numC; i++) {
    const o = 40 + i * 4;
    pal.push([buf[o + 2], buf[o + 1], buf[o]]);
  }
  const xorOff = 40 + numC * 4;
  const xorStride = bmpRowStride(w, bpp);
  const andOff = xorOff + xorStride * h;
  const andStride = bmpRowStride(w, 1);
  const rgba = Buffer.alloc(w * h * 4, 255);

  for (let row = 0; row < h; row++) {
    const y = h - 1 - row;
    const src = xorOff + row * xorStride;
    const dst = y * w * 4;
    for (let x = 0; x < w; x++) {
      const p = dst + x * 4;
      if (bpp === 32) {
        rgba[p] = buf[src + x * 4 + 2];
        rgba[p + 1] = buf[src + x * 4 + 1];
        rgba[p + 2] = buf[src + x * 4];
        rgba[p + 3] = buf[src + x * 4 + 3];
      } else if (bpp === 24) {
        rgba[p] = buf[src + x * 3 + 2];
        rgba[p + 1] = buf[src + x * 3 + 1];
        rgba[p + 2] = buf[src + x * 3];
      } else if (bpp === 16) {
        const c = buf.readUInt16LE(src + x * 2);
        rgba[p] = Math.floor((((c >> 10) & 31) * 255 + 15) / 31);
        rgba[p + 1] = Math.floor((((c >> 5) & 31) * 255 + 15) / 31);
        rgba[p + 2] = Math.floor(((c & 31) * 255 + 15) / 31);
      } else if (bpp === 8) {
        const rgb = pal[buf[src + x]];
        rgba[p] = rgb[0]; rgba[p + 1] = rgb[1]; rgba[p + 2] = rgb[2];
      } else if (bpp === 4) {
        const byte = buf[src + (x >> 1)];
        const idx = (x & 1) === 0 ? (byte >> 4) : (byte & 0x0f);
        const rgb = pal[idx];
        rgba[p] = rgb[0]; rgba[p + 1] = rgb[1]; rgba[p + 2] = rgb[2];
      } else if (bpp === 1) {
        const byte = buf[src + (x >> 3)];
        const idx = (byte >> (7 - (x & 7))) & 1;
        const rgb = pal[idx];
        rgba[p] = rgb[0]; rgba[p + 1] = rgb[1]; rgba[p + 2] = rgb[2];
      }
    }
  }
  if (bpp !== 32) {
    for (let row = 0; row < h; row++) {
      const y = h - 1 - row;
      const src = andOff + row * andStride;
      const dst = y * w * 4;
      for (let x = 0; x < w; x++) {
        if ((buf[src + (x >> 3)] >> (7 - (x & 7))) & 1) {
          rgba[dst + x * 4 + 3] = 0;
        }
      }
    }
  }
  return { w, h, rgba };
}

function oracleDecodeRleChannel(src, pos, numPixels, ch, dst) {
  let done = 0;
  while (done < numPixels) {
    const ctrl = src[pos++];
    if (ctrl >= 128) {
      const runLen = ctrl - 125;
      const val = src[pos++];
      for (let k = 0; k < runLen; k++) {
        dst[(done + k) * 4 + ch] = val;
      }
      done += runLen;
    } else {
      const litLen = ctrl + 1;
      for (let k = 0; k < litLen; k++) {
        dst[(done + k) * 4 + ch] = src[pos++];
      }
      done += litLen;
    }
  }
  return pos;
}

const ICNS_TYPES = {
  is32: { w: 16, h: 16, enc: 'rle24', mask: 's8mk' },
  il32: { w: 32, h: 32, enc: 'rle24', mask: 'l8mk' },
  ih32: { w: 48, h: 48, enc: 'rle24', mask: 'h8mk' },
  it32: { w: 128, h: 128, enc: 'rle24', mask: 't8mk' },
  ic04: { w: 16, h: 16, enc: 'argb', mask: null },
  ic05: { w: 32, h: 32, enc: 'argb', mask: null },
  ics4: { w: 16, h: 16, enc: 'pal4', mask: 'ics#' },
  icl8: { w: 32, h: 32, enc: 'pal8', mask: 'ICN#' },
};

function oracleChecksum(stream) {
  let pos = 0;
  let h = FNV_OFFSET;
  let icoCount = 0;
  let icnsCount = 0;

  while (pos < stream.length) {
    const kind = stream[pos];
    const blen = stream.readUInt32BE(pos + 1);
    pos += 5;
    const blob = stream.subarray(pos, pos + blen);
    pos += blen;

    h = mix(h, kind);
    h = mix(h, blen);

    if (kind === 0) {
      const rtype = blob.readUInt16LE(2);
      const count = blob.readUInt16LE(4);
      h = mix(h, rtype);
      h = mix(h, count);
      for (let i = 0; i < count; i++) {
        const off = 6 + i * 16;
        const hx = rtype === 2 ? blob.readUInt16LE(off + 4) : 0;
        const hy = rtype === 2 ? blob.readUInt16LE(off + 6) : 0;
        const dsize = blob.readUInt32LE(off + 8);
        const doff = blob.readUInt32LE(off + 12);
        const dec = oracleDecodeIcoBmp(blob.subarray(doff, doff + dsize));
        h = mix(h, dec.w);
        h = mix(h, dec.h);
        h = mix(h, hx);
        h = mix(h, hy);
        h = mix(h, dec.rgba.length);
        h = foldBytes(h, dec.rgba);
      }
      icoCount++;
    } else if (kind === 1) {
      const totalLen = blob.readUInt32BE(4);
      const chunks = [];
      let p = 8;
      while (p < totalLen) {
        const tag = blob.subarray(p, p + 4).toString('ascii');
        const rawOt = blob.readUInt32BE(p);
        const clen = blob.readUInt32BE(p + 4);
        chunks.push({ tag, rawOt, data: blob.subarray(p + 8, p + clen) });
        p += clen;
      }
      const findChunk = (t) => chunks.find((c) => c.tag === t);
      const avail = [];
      for (const c of chunks) {
        const spec = ICNS_TYPES[c.tag];
        if (!spec) continue;
        if (!spec.mask || findChunk(spec.mask)) avail.push({ c, spec });
      }
      h = mix(h, avail.length);
      for (const { c, spec } of avail) {
        const numPx = spec.w * spec.h;
        const rgba = Buffer.alloc(numPx * 4);
        if (spec.enc === 'rle24') {
          let rp = (c.data.length >= 4 && c.data.readUInt32BE(0) === 0) ? 4 : 0;
          rp = oracleDecodeRleChannel(c.data, rp, numPx, 0, rgba);
          rp = oracleDecodeRleChannel(c.data, rp, numPx, 1, rgba);
          rp = oracleDecodeRleChannel(c.data, rp, numPx, 2, rgba);
          if (rp !== c.data.length) throw new Error('rle trailing');
          const m = findChunk(spec.mask).data;
          for (let i = 0; i < numPx; i++) rgba[i * 4 + 3] = m[i];
        } else if (spec.enc === 'argb') {
          let rp = 4;
          rp = oracleDecodeRleChannel(c.data, rp, numPx, 3, rgba);
          rp = oracleDecodeRleChannel(c.data, rp, numPx, 0, rgba);
          rp = oracleDecodeRleChannel(c.data, rp, numPx, 1, rgba);
          rp = oracleDecodeRleChannel(c.data, rp, numPx, 2, rgba);
          if (rp !== c.data.length) throw new Error('argb trailing');
        } else if (spec.enc === 'pal4') {
          for (let i = 0; i < numPx / 2; i++) {
            const b = c.data[i];
            const c0 = MAC_PALETTE_16[b >> 4];
            const c1 = MAC_PALETTE_16[b & 0x0f];
            rgba[i * 8] = c0[0]; rgba[i * 8 + 1] = c0[1]; rgba[i * 8 + 2] = c0[2];
            rgba[i * 8 + 4] = c1[0]; rgba[i * 8 + 5] = c1[1]; rgba[i * 8 + 6] = c1[2];
          }
          const m = findChunk(spec.mask).data;
          const half = m.length / 2;
          for (let i = 0; i < half; i++) {
            const mb = m[half + i];
            for (let b = 0; b < 8; b++) {
              rgba[(i * 8 + b) * 4 + 3] = ((mb >> (7 - b)) & 1) ? 255 : 0;
            }
          }
        } else if (spec.enc === 'pal8') {
          for (let i = 0; i < numPx; i++) {
            const rgb = macPalette256(c.data[i]);
            rgba[i * 4] = rgb[0]; rgba[i * 4 + 1] = rgb[1]; rgba[i * 4 + 2] = rgb[2];
          }
          const m = findChunk(spec.mask).data;
          const half = m.length / 2;
          for (let i = 0; i < half; i++) {
            const mb = m[half + i];
            for (let b = 0; b < 8; b++) {
              rgba[(i * 8 + b) * 4 + 3] = ((mb >> (7 - b)) & 1) ? 255 : 0;
            }
          }
        }
        h = mix(h, c.rawOt);
        h = mix(h, spec.w);
        h = mix(h, spec.h);
        h = mix(h, rgba.length);
        h = foldBytes(h, rgba);
      }
      icnsCount++;
    } else {
      throw new Error(`unknown kind ${kind}`);
    }
  }
  const total = icoCount + icnsCount;
  h = mix(h, icoCount);
  h = mix(h, icnsCount);
  h = mix(h, total);
  return h === REJECTED ? (h ^ 1n) : h;
}

// ---------------------------------------------------------------------------
// Assemble All 8 Deterministic Containers
// ---------------------------------------------------------------------------

function main() {
  const records = [];

  // #0: App Icon Bundle 32bpp BGRA (16, 32, 48, 64)
  records.push({
    kind: 0,
    blob: buildIcoFile(1, [
      { w: 16, h: 16, ...encodeIcoBmp32(16, 16, makeIconRgba(16, 16, 1001, false)) },
      { w: 32, h: 32, ...encodeIcoBmp32(32, 32, makeIconRgba(32, 32, 1002, false)) },
      { w: 48, h: 48, ...encodeIcoBmp32(48, 48, makeIconRgba(48, 48, 1003, false)) },
      { w: 64, h: 64, ...encodeIcoBmp32(64, 64, makeIconRgba(64, 64, 1004, false)) },
    ]),
  });

  // #1: Toolbar Icon Bundle mixed 32bpp + 24bpp (16, 32, 48, 64)
  records.push({
    kind: 0,
    blob: buildIcoFile(1, [
      { w: 16, h: 16, ...encodeIcoBmp32(16, 16, makeIconRgba(16, 16, 2001, false)) },
      { w: 32, h: 32, ...encodeIcoBmp24(32, 32, makeIconRgba(32, 32, 2002, true)) },
      { w: 48, h: 48, ...encodeIcoBmp24(48, 48, makeIconRgba(48, 48, 2003, true)) },
      { w: 64, h: 64, ...encodeIcoBmp32(64, 64, makeIconRgba(64, 64, 2004, false)) },
    ]),
  });

  // #2: Legacy Palette Bundle (16 4bpp, 32 8bpp, 48 8bpp, 64 8bpp)
  records.push({
    kind: 0,
    blob: buildIcoFile(1, [
      { w: 16, h: 16, ...encodeIcoBmpIndexed(16, 16, 4, 3001) },
      { w: 32, h: 32, ...encodeIcoBmpIndexed(32, 32, 8, 3002) },
      { w: 48, h: 48, ...encodeIcoBmpIndexed(48, 48, 8, 3003) },
      { w: 64, h: 64, ...encodeIcoBmpIndexed(64, 64, 8, 3004) },
    ]),
  });

  // #3: Classic Multi-Depth Bundle (16 1bpp, 24 4bpp, 32 16bpp, 48 24bpp, 64 24bpp)
  records.push({
    kind: 0,
    blob: buildIcoFile(1, [
      { w: 16, h: 16, ...encodeIcoBmpIndexed(16, 16, 1, 4001) },
      { w: 24, h: 24, ...encodeIcoBmpIndexed(24, 24, 4, 4002) },
      { w: 32, h: 32, ...encodeIcoBmp16(32, 32, makeIconRgba(32, 32, 4003, true)) },
      { w: 48, h: 48, ...encodeIcoBmp24(48, 48, makeIconRgba(48, 48, 4004, true)) },
      { w: 64, h: 64, ...encodeIcoBmp24(64, 64, makeIconRgba(64, 64, 4005, true)) },
    ]),
  });

  // #4: Windows Cursor (.cur) Bundle with hotspots
  records.push({
    kind: 0,
    blob: buildIcoFile(2, [
      { w: 16, h: 16, hx: 0, hy: 0, ...encodeIcoBmp32(16, 16, makeIconRgba(16, 16, 5001, false)) },
      { w: 32, h: 32, hx: 7, hy: 2, ...encodeIcoBmp24(32, 32, makeIconRgba(32, 32, 5002, true)) },
      { w: 48, h: 48, hx: 15, hy: 15, ...encodeIcoBmp32(48, 48, makeIconRgba(48, 48, 5003, false)) },
      { w: 32, h: 32, hx: 23, hy: 23, ...encodeIcoBmpIndexed(32, 32, 8, 5004) },
    ]),
  });

  // #5: Full macOS App Icon Family A (is32+s8mk, il32+l8mk, ih32+h8mk, it32+t8mk)
  const a16 = makeIconRgba(16, 16, 6001, false);
  const a32 = makeIconRgba(32, 32, 6002, false);
  const a48 = makeIconRgba(48, 48, 6003, false);
  const a128 = makeIconRgba(128, 128, 6004, false);
  records.push({
    kind: 1,
    blob: buildIcnsFile([
      { tag: 'is32', data: encodeIcnsRle24(16, 16, a16) },
      { tag: 's8mk', data: encodeIcnsMask8(16, 16, a16) },
      { tag: 'il32', data: encodeIcnsRle24(32, 32, a32) },
      { tag: 'l8mk', data: encodeIcnsMask8(32, 32, a32) },
      { tag: 'ih32', data: encodeIcnsRle24(48, 48, a48) },
      { tag: 'h8mk', data: encodeIcnsMask8(48, 48, a48) },
      { tag: 'it32', data: encodeIcnsRle24(128, 128, a128) },
      { tag: 't8mk', data: encodeIcnsMask8(128, 128, a128) },
    ], true, 0x41200000),
  });

  // #6: Full macOS App Icon Family B (distinct theme + PackBits RLE 16/32/48/128)
  const b16 = makeIconRgba(16, 16, 7001, false);
  const b32 = makeIconRgba(32, 32, 7002, false);
  const b48 = makeIconRgba(48, 48, 7003, false);
  const b128 = makeIconRgba(128, 128, 7004, false);
  records.push({
    kind: 1,
    blob: buildIcnsFile([
      { tag: 'is32', data: encodeIcnsRle24(16, 16, b16) },
      { tag: 's8mk', data: encodeIcnsMask8(16, 16, b16) },
      { tag: 'il32', data: encodeIcnsRle24(32, 32, b32) },
      { tag: 'l8mk', data: encodeIcnsMask8(32, 32, b32) },
      { tag: 'ih32', data: encodeIcnsRle24(48, 48, b48) },
      { tag: 'h8mk', data: encodeIcnsMask8(48, 48, b48) },
      { tag: 'it32', data: encodeIcnsRle24(128, 128, b128) },
      { tag: 't8mk', data: encodeIcnsMask8(128, 128, b128) },
    ], true, 0x41400000),
  });

  // #7: Full macOS App Icon Family C (smooth radial gradient -> heavier literal/run mix)
  function makeDetailedIconRgba(w, h, seed) {
    const rng = makeRng(seed);
    const out = makeIconRgba(w, h, seed, false);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        if (out[off + 3] > 0) {
          // Smooth horizontal gradient + fine micro-dither for realistic PackBits literal packets
          out[off] = (out[off] + ((x * 3 + y) & 0x3f)) & 0xff;
          out[off + 1] = (out[off + 1] + ((x + y * 5) & 0x3f)) & 0xff;
          out[off + 2] = (out[off + 2] + ((rng() & 0x07))) & 0xff;
        }
      }
    }
    return out;
  }
  const d16 = makeDetailedIconRgba(16, 16, 7501);
  const d32 = makeDetailedIconRgba(32, 32, 7502);
  const d48 = makeDetailedIconRgba(48, 48, 7503);
  const d128 = makeDetailedIconRgba(128, 128, 7504);
  records.push({
    kind: 1,
    blob: buildIcnsFile([
      { tag: 'is32', data: encodeIcnsRle24(16, 16, d16) },
      { tag: 's8mk', data: encodeIcnsMask8(16, 16, d16) },
      { tag: 'il32', data: encodeIcnsRle24(32, 32, d32) },
      { tag: 'l8mk', data: encodeIcnsMask8(32, 32, d32) },
      { tag: 'ih32', data: encodeIcnsRle24(48, 48, d48) },
      { tag: 'h8mk', data: encodeIcnsMask8(48, 48, d48) },
      { tag: 'it32', data: encodeIcnsRle24(128, 128, d128) },
      { tag: 't8mk', data: encodeIcnsMask8(128, 128, d128) },
    ], true, 0x41600000),
  });

  // #8: macOS Retina ARGB + Classic Palette Family
  const c16 = makeIconRgba(16, 16, 8001, false);
  const c32 = makeIconRgba(32, 32, 8002, false);
  const c48 = makeIconRgba(48, 48, 8003, false);
  const rng8 = makeRng(8004);
  const ics4 = Buffer.allocUnsafe(128);
  for (let i = 0; i < 128; i++) ics4[i] = rng8() & 0xff;
  const icsMask = Buffer.allocUnsafe(64);
  for (let i = 0; i < 64; i++) icsMask[i] = (i < 32 ? (rng8() & 0xff) : 0xfe);
  const icl8 = Buffer.allocUnsafe(1024);
  for (let i = 0; i < 1024; i++) icl8[i] = rng8() & 0xff;
  const icnMask = Buffer.allocUnsafe(256);
  for (let i = 0; i < 256; i++) icnMask[i] = (i < 128 ? (rng8() & 0xff) : 0xfc);

  records.push({
    kind: 1,
    blob: buildIcnsFile([
      { tag: 'is32', data: encodeIcnsRle24(16, 16, c16) },
      { tag: 's8mk', data: encodeIcnsMask8(16, 16, c16) },
      { tag: 'il32', data: encodeIcnsRle24(32, 32, c32) },
      { tag: 'l8mk', data: encodeIcnsMask8(32, 32, c32) },
      { tag: 'ih32', data: encodeIcnsRle24(48, 48, c48) },
      { tag: 'h8mk', data: encodeIcnsMask8(48, 48, c48) },
      { tag: 'ic04', data: encodeIcnsArgb(16, 16, c16) },
      { tag: 'ic05', data: encodeIcnsArgb(32, 32, c32) },
      { tag: 'ics4', data: ics4 },
      { tag: 'ics#', data: icsMask },
      { tag: 'icl8', data: icl8 },
      { tag: 'ICN#', data: icnMask },
    ], true, null),
  });

  // Frame stream as (kind: u8, len: u32_be, blob)
  const parts = [];
  let icoBytes = 0;
  let icnsBytes = 0;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const hdr = Buffer.alloc(5);
    hdr[0] = r.kind;
    hdr.writeUInt32BE(r.blob.length, 1);
    parts.push(hdr, r.blob);
    if (r.kind === 0) icoBytes += r.blob.length;
    else icnsBytes += r.blob.length;
    console.log(`  record #${i}: kind=${r.kind === 0 ? 'ICO/CUR' : 'ICNS   '} bytes=${r.blob.length}`);
  }
  const stream = Buffer.concat(parts);
  writeFileSync(OUT_PATH, stream);

  const sha256 = createHash('sha256').update(stream).digest('hex');
  const cs = oracleChecksum(stream);
  console.log(`\nWrote ${OUT_PATH}`);
  console.log(`  total_bytes : ${stream.length} (${(stream.length / 1024).toFixed(2)} KiB)`);
  console.log(`  ico_bytes   : ${icoBytes} (${(icoBytes / 1024).toFixed(2)} KiB)`);
  console.log(`  icns_bytes  : ${icnsBytes} (${(icnsBytes / 1024).toFixed(2)} KiB)`);
  console.log(`  sha256      : ${sha256}`);
  console.log(`  oracle_hex  : 0x${cs.toString(16).padStart(16, '0')}`);
  console.log(`  oracle_dec  : ${cs.toString(10)}`);
}

main();
