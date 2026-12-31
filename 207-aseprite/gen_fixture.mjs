#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 207-aseprite.
// Produces _bench/207-aseprite/fixture.bin (~180-260 KiB) containing 6 real,
// diverse `.aseprite` sprites framed as:
//   (len: u32_le, aseprite_bytes[len])
//
//   #0: RGBA 32-bit,      64x64 x 8 frames, 4 layers [Background, Body, Shadow(Multiply), Highlight(Screen)],
//       Tags (idle/run), Slices (hitbox 9-patch+pivot), LinkedCels, RawImage + CompressedImage ZLIB
//   #1: RGBA 32-bit,      64x64 x 8 frames, 4 layers [Background, Body, Shadow(Darken), Highlight(Addition)],
//       Tags (stand/dash/slash), Slices (hurtbox), LinkedCels, RawImage + CompressedImage ZLIB
//   #2: Indexed 8-bit,    96x96 x 6 frames, 3 layers [Background(bg), Body, FX(Screen)],
//       32-color palette + transparent_index=0, Tags, Slices, LinkedCels, RawImage + CompressedImage ZLIB
//   #3: Indexed 8-bit,    96x96 x 6 frames, 3 layers [Background(bg), Detail, Shade(Multiply)],
//       32-color palette + transparent_index=0, Tags, Slices, LinkedCels, RawImage + CompressedImage ZLIB
//   #4: Grayscale 16-bit, 64x64 x 4 frames, 2 layers [BaseMask, RimLight(Screen)],
//       Tags, LinkedCels, RawImage + CompressedImage ZLIB
//   #5: Grayscale 16-bit, 64x64 x 4 frames, 2 layers [HeightMap, Detail(Overlay)],
//       Tags, LinkedCels, RawImage + CompressedImage ZLIB

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG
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
// Binary Writer Helpers (Little-Endian Aseprite Wire Format)
// ---------------------------------------------------------------------------

class BufWriter {
  constructor() {
    this.parts = [];
    this.length = 0;
  }
  u8(v) {
    const b = Buffer.allocUnsafe(1);
    b[0] = v & 0xff;
    this.parts.push(b);
    this.length += 1;
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v & 0xffff, 0);
    this.parts.push(b);
    this.length += 2;
  }
  i16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeInt16LE(v, 0);
    this.parts.push(b);
    this.length += 2;
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.parts.push(b);
    this.length += 4;
  }
  i32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32LE(v | 0, 0);
    this.parts.push(b);
    this.length += 4;
  }
  zeros(n) {
    this.parts.push(Buffer.alloc(n));
    this.length += n;
  }
  bytes(buf) {
    this.parts.push(buf);
    this.length += buf.length;
  }
  str(s) {
    const b = Buffer.from(s, 'utf8');
    this.u16(b.length);
    this.bytes(b);
  }
  toBuffer() {
    return Buffer.concat(this.parts, this.length);
  }
}

function makeChunk(type, payloadBuf) {
  const w = new BufWriter();
  w.u32(6 + payloadBuf.length);
  w.u16(type);
  w.bytes(payloadBuf);
  return w.toBuffer();
}

function serializeColorProfileSrgb() {
  const w = new BufWriter();
  w.u16(1); // Srgb
  w.u16(0); // flags (no custom gamma for asefile 0.3.8 compatibility)
  w.u32(0); // fixed_gamma
  w.zeros(8);
  return w.toBuffer();
}

function serializePalette(entries) {
  const w = new BufWriter();
  w.u32(entries.length);
  w.u32(0);
  w.u32(entries.length - 1);
  w.zeros(8);
  for (const e of entries) {
    w.u16(e.name ? 1 : 0);
    w.u8(e.r);
    w.u8(e.g);
    w.u8(e.b);
    w.u8(e.a);
    if (e.name) w.str(e.name);
  }
  return w.toBuffer();
}

function serializeLayer(l) {
  const w = new BufWriter();
  w.u16(l.flags);
  w.u16(0); // Normal image layer
  w.u16(0); // child_level
  w.u16(0); // default_w
  w.u16(0); // default_h
  w.u16(l.blendMode);
  w.u8(l.opacity);
  w.zeros(3);
  w.str(l.name);
  return w.toBuffer();
}

function serializeTags(tags) {
  const w = new BufWriter();
  w.u16(tags.length);
  w.zeros(8);
  for (const t of tags) {
    w.u16(t.from);
    w.u16(t.to);
    w.u8(t.dir);
    w.u16(t.repeat);
    w.zeros(6);
    w.u8(t.color[0]);
    w.u8(t.color[1]);
    w.u8(t.color[2]);
    w.u8(0);
    w.str(t.name);
  }
  return w.toBuffer();
}

function serializeSlice(sl) {
  const w = new BufWriter();
  const has9 = sl.keys.some((k) => k.slice9 != null);
  const hasPv = sl.keys.some((k) => k.pivot != null);
  const flags = (has9 ? 1 : 0) | (hasPv ? 2 : 0);
  w.u32(sl.keys.length);
  w.u32(flags);
  w.u32(0);
  w.str(sl.name);
  for (const k of sl.keys) {
    w.u32(k.fromFrame);
    w.i32(k.ox);
    w.i32(k.oy);
    w.u32(k.w);
    w.u32(k.h);
    if (has9) {
      const s9 = k.slice9 || { cx: 0, cy: 0, cw: 0, ch: 0 };
      w.i32(s9.cx);
      w.i32(s9.cy);
      w.u32(s9.cw);
      w.u32(s9.ch);
    }
    if (hasPv) {
      const pv = k.pivot || { x: 0, y: 0 };
      w.i32(pv.x);
      w.i32(pv.y);
    }
  }
  return w.toBuffer();
}

function serializeCel(c) {
  const w = new BufWriter();
  w.u16(c.layer);
  w.i16(c.x);
  w.i16(c.y);
  w.u8(c.opacity);
  w.u16(c.celType);
  w.zeros(7); // z_index=0 + 5 reserved bytes
  if (c.celType === 0) {
    w.u16(c.w);
    w.u16(c.h);
    w.bytes(c.pixels);
  } else if (c.celType === 1) {
    w.u16(c.linkedFrame);
  } else if (c.celType === 2) {
    w.u16(c.w);
    w.u16(c.h);
    w.bytes(deflateSync(c.pixels, { level: 6 }));
  } else {
    throw new Error(`Unsupported celType ${c.celType}`);
  }
  return w.toBuffer();
}

function buildAseprite(spec) {
  const out = new BufWriter();
  // 128-byte header
  out.u32(0); // patched at end
  out.u16(0xa5e0);
  out.u16(spec.frames.length);
  out.u16(spec.width);
  out.u16(spec.height);
  out.u16(spec.depth);
  out.u32(1); // Layer opacity valid
  out.u16(100);
  out.u32(0);
  out.u32(0);
  out.u8(spec.transparentIndex || 0);
  out.zeros(3);
  out.u16(spec.palette ? spec.palette.length : 0);
  out.u8(1); // pixel_width = 1
  out.u8(1); // pixel_height = 1
  out.i16(0);
  out.i16(0);
  out.u16(16);
  out.u16(16);
  out.zeros(84);

  for (let fi = 0; fi < spec.frames.length; fi++) {
    const fr = spec.frames[fi];
    const chunks = [];
    if (fi === 0) {
      chunks.push(makeChunk(0x2007, serializeColorProfileSrgb()));
      if (spec.palette) {
        chunks.push(makeChunk(0x2019, serializePalette(spec.palette)));
      }
      for (const l of spec.layers) {
        chunks.push(makeChunk(0x2004, serializeLayer(l)));
      }
      if (spec.tags && spec.tags.length > 0) {
        chunks.push(makeChunk(0x2018, serializeTags(spec.tags)));
      }
      if (spec.slices) {
        for (const sl of spec.slices) {
          chunks.push(makeChunk(0x2022, serializeSlice(sl)));
        }
      }
    }
    for (const c of fr.cels) {
      chunks.push(makeChunk(0x2005, serializeCel(c)));
    }
    const fbody = Buffer.concat(chunks);
    const fhdr = new BufWriter();
    fhdr.u32(16 + fbody.length);
    fhdr.u16(0xf1fa);
    fhdr.u16(chunks.length < 0xffff ? chunks.length : 0xffff);
    fhdr.u16(fr.duration);
    fhdr.u16(0);
    fhdr.u32(chunks.length);
    out.bytes(fhdr.toBuffer());
    out.bytes(fbody);
  }

  const buf = out.toBuffer();
  buf.writeUInt32LE(buf.length >>> 0, 0);
  return buf;
}

// ---------------------------------------------------------------------------
// Realistic Pixel-Art Procedural Generators (sprites, characters, shading, dithering)
// ---------------------------------------------------------------------------

function makePalette32(seed) {
  const rng = makeRng(seed);
  const pal = [];
  for (let i = 0; i < 32; i++) {
    if (i === 0) {
      pal.push({ r: 18, g: 22, b: 34, a: 255, name: 'bg_key' });
    } else if (i < 8) {
      // Dark ramp
      pal.push({ r: 24 + i * 16, g: 30 + i * 14, b: 48 + i * 18, a: 255 });
    } else if (i < 16) {
      // Warm character ramp
      const k = i - 8;
      pal.push({ r: 120 + k * 17, g: 60 + k * 21, b: 40 + k * 14, a: 255 });
    } else if (i < 24) {
      // Accent ramp with varied alpha for soft overlays
      const k = i - 16;
      pal.push({
        r: (40 + k * 28 + (rng() & 15)) & 0xff,
        g: (140 + k * 12) & 0xff,
        b: (210 - k * 14) & 0xff,
        a: k >= 4 ? 190 : 255,
      });
    } else {
      const k = i - 24;
      pal.push({
        r: (200 + k * 7) & 0xff,
        g: (190 + k * 8) & 0xff,
        b: (150 + k * 13) & 0xff,
        a: 140 + k * 14,
      });
    }
  }
  return pal;
}

function genRgbaBg(w, h, seed) {
  const rng = makeRng(seed);
  const buf = Buffer.allocUnsafe(w * h * 4);
  for (let y = 0; y < h; y++) {
    const band = Math.floor(y / 6);
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      const dither = ((x ^ y) & 1) ? 5 : 0;
      const star = (rng() & 63) === 0 ? 45 : 0;
      buf[off] = Math.min(255, 22 + band * 11 + dither + star);
      buf[off + 1] = Math.min(255, 32 + band * 9 + dither + star);
      buf[off + 2] = Math.min(255, 62 + band * 14 + dither + star);
      buf[off + 3] = 255;
    }
  }
  return buf;
}

function genRgbaCharacter(w, h, frame, seed) {
  const rng = makeRng(seed + frame * 7919);
  const buf = Buffer.alloc(w * h * 4);
  const cx = Math.floor(w / 2) + ((frame % 4) - 1) * 2;
  const cy = Math.floor(h / 2) + ((frame & 1) ? -1 : 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist2 = dx * dx + dy * dy;
      const off = (y * w + x) * 4;
      if (dist2 < 160) {
        const edge = dist2 >= 120;
        const n = rng() & 15;
        buf[off] = edge ? 30 : Math.min(255, 195 + n - Math.abs(dx) * 3);
        buf[off + 1] = edge ? 24 : Math.min(255, 110 + n + ((y + frame * 3) & 31));
        buf[off + 2] = edge ? 42 : Math.min(255, 72 + n + ((x * 5) & 31));
        buf[off + 3] = edge ? 255 : (dist2 > 105 ? 210 : 255);
      } else if (Math.abs(dx) < 18 && dy >= 10 && dy < 22) {
        // Legs / base
        const stride = ((x + frame * 3) & 7) < 4 ? 1 : 0;
        buf[off] = 65 + stride * 30;
        buf[off + 1] = 85 + stride * 25;
        buf[off + 2] = 140 + stride * 20;
        buf[off + 3] = 240;
      }
    }
  }
  return buf;
}

function genRgbaShadow(w, h, frame, seed) {
  const rng = makeRng(seed + frame * 1009);
  const buf = Buffer.alloc(w * h * 4);
  const cx = Math.floor(w / 2) + ((frame % 4) - 1) * 2;
  const cy = Math.floor(h * 0.78);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x - cx) * 0.8;
      const dy = (y - cy) * 2.2;
      const d = dx * dx + dy * dy;
      if (d < 150) {
        const off = (y * w + x) * 4;
        const grain = rng() & 7;
        buf[off] = 42 + grain;
        buf[off + 1] = 36 + grain;
        buf[off + 2] = 68 + grain;
        buf[off + 3] = d < 65 ? 220 : 128;
      }
    }
  }
  return buf;
}

function genRgbaHighlight(w, h, frame, seed) {
  const rng = makeRng(seed + frame * 3571);
  const buf = Buffer.alloc(w * h * 4);
  const shift = frame * 3;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const diag = (x + y + shift) & 31;
      if (diag < 6 && x >= 6 && x < w - 6 && y >= 6 && y < h - 6) {
        const off = (y * w + x) * 4;
        const spark = rng() & 31;
        buf[off] = Math.min(255, 190 + spark);
        buf[off + 1] = Math.min(255, 210 + spark);
        buf[off + 2] = Math.min(255, 240 + (spark >> 1));
        buf[off + 3] = diag < 3 ? 210 : 110;
      }
    }
  }
  return buf;
}

function genIndexedLayer(w, h, frame, kind, seed) {
  const rng = makeRng(seed + frame * 4093);
  const buf = Buffer.alloc(w * h);
  const cx = Math.floor(w / 2) + ((frame % 3) - 1) * 4;
  const cy = Math.floor(h / 2) + ((frame & 1) ? 2 : -2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (kind === 'bg') {
        const tile = ((x >> 3) + (y >> 3)) & 3;
        const noise = (rng() & 15) === 0 ? 1 : 0;
        buf[idx] = (tile === 0 ? 0 : 1 + tile + noise) & 31;
      } else if (kind === 'body') {
        const dx = x - cx;
        const dy = y - cy;
        const r2 = dx * dx + dy * dy;
        if (r2 < 520) {
          const ring = Math.floor(Math.sqrt(r2) / 3);
          const dither = ((x + y + frame) & 1);
          buf[idx] = 8 + ((ring + dither + (rng() & 1)) % 8);
        } else {
          buf[idx] = 0; // transparent index!
        }
      } else {
        // FX / lighting layer
        const wave = Math.abs(((x * 3 + y * 2 + frame * 7) % 36) - 18);
        if (wave < 5) {
          buf[idx] = 16 + ((wave + (rng() & 3)) % 15);
        } else {
          buf[idx] = 0; // transparent index!
        }
      }
    }
  }
  return buf;
}

function genGrayscaleLayer(w, h, frame, kind, seed) {
  const rng = makeRng(seed + frame * 6131);
  const buf = Buffer.allocUnsafe(w * h * 2);
  const cx = Math.floor(w / 2) + (frame - 1) * 3;
  const cy = Math.floor(h / 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 2;
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.floor(Math.sqrt(dx * dx + dy * dy));
      if (kind === 'base') {
        const v = Math.max(16, Math.min(245, 220 - d * 5 + (rng() & 15)));
        buf[off] = v;
        buf[off + 1] = d < 28 ? 255 : Math.max(0, 255 - (d - 28) * 24);
      } else {
        const rim = Math.abs(d - 22);
        if (rim < 7) {
          buf[off] = Math.min(255, 240 - rim * 22 + (rng() & 15));
          buf[off + 1] = 220 - rim * 25;
        } else {
          buf[off] = 0;
          buf[off + 1] = 0;
        }
      }
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Construct 6 Diverse Sprites
// ---------------------------------------------------------------------------

const spriteSpecs = [];

// Sprite #0: RGBA 64x64 x 8 frames, 4 layers (Background + Body + Shadow Multiply + Highlight Screen)
{
  const w = 64, h = 64;
  const frames = [];
  for (let f = 0; f < 8; f++) {
    const cels = [];
    // Layer 0 (Background): Raw on frame 0, Linked on frames 1..7
    if (f === 0) {
      cels.push({ layer: 0, x: 0, y: 0, opacity: 255, celType: 0, w, h, pixels: genRgbaBg(w, h, 1001) });
    } else {
      cels.push({ layer: 0, x: 0, y: 0, opacity: 255, celType: 1, linkedFrame: 0 });
    }
    // Layer 1 (Body): mix of Raw (f=0,4) and Compressed ZLIB (other frames)
    const bodyPx = genRgbaCharacter(w, h, f, 2001);
    cels.push({
      layer: 1, x: (f % 3) - 1, y: (f & 1) ? -1 : 1, opacity: 255,
      celType: (f === 0 || f === 4) ? 0 : 2, w, h, pixels: bodyPx,
    });
    // Layer 2 (Shadow, Multiply): Compressed on even frames, Linked to f-1 on odd frames
    if ((f & 1) === 0) {
      cels.push({
        layer: 2, x: 4, y: 4, opacity: 220, celType: 2, w: 56, h: 56,
        pixels: genRgbaShadow(56, 56, f, 3001),
      });
    } else {
      cels.push({ layer: 2, x: 4, y: 4, opacity: 220, celType: 1, linkedFrame: f - 1 });
    }
    // Layer 3 (Highlight, Screen): Compressed ZLIB cropped 48x48
    cels.push({
      layer: 3, x: 8, y: 8, opacity: 200, celType: 2, w: 48, h: 48,
      pixels: genRgbaHighlight(48, 48, f, 4001),
    });
    frames.push({ duration: 80 + (f % 3) * 20, cels });
  }
  spriteSpecs.push({
    label: 'hero_rgba_64x64_8f',
    width: w, height: h, depth: 32, transparentIndex: 0,
    layers: [
      { name: 'background', flags: 0x09, blendMode: 0, opacity: 255 },
      { name: 'body', flags: 0x03, blendMode: 0, opacity: 255 },
      { name: 'shadow', flags: 0x03, blendMode: 1, opacity: 145 },     // Multiply
      { name: 'highlight', flags: 0x03, blendMode: 2, opacity: 180 },  // Screen
    ],
    tags: [
      { name: 'idle', from: 0, to: 3, dir: 0, repeat: 0, color: [80, 200, 120] },
      { name: 'run', from: 4, to: 7, dir: 2, repeat: 2, color: [240, 140, 40] },
    ],
    slices: [
      {
        name: 'hitbox',
        keys: [
          { fromFrame: 0, ox: 14, oy: 12, w: 36, h: 44, slice9: { cx: 4, cy: 4, cw: 28, ch: 36 }, pivot: { x: 18, y: 40 } },
          { fromFrame: 4, ox: 12, oy: 10, w: 40, h: 46, slice9: { cx: 5, cy: 5, cw: 30, ch: 36 }, pivot: { x: 20, y: 42 } },
        ],
      },
    ],
    frames,
  });
}

// Sprite #1: RGBA 64x64 x 8 frames, 4 layers (Background + Body + Shadow Darken + Highlight Addition)
{
  const w = 64, h = 64;
  const frames = [];
  for (let f = 0; f < 8; f++) {
    const cels = [];
    if (f === 0) {
      cels.push({ layer: 0, x: 0, y: 0, opacity: 255, celType: 2, w, h, pixels: genRgbaBg(w, h, 5001) });
    } else {
      cels.push({ layer: 0, x: 0, y: 0, opacity: 255, celType: 1, linkedFrame: 0 });
    }
    cels.push({
      layer: 1, x: 0, y: 0, opacity: 255,
      celType: (f === 2) ? 0 : 2, w, h, pixels: genRgbaCharacter(w, h, f + 3, 6001),
    });
    if (f === 0 || f === 4) {
      cels.push({
        layer: 2, x: 0, y: 0, opacity: 230, celType: 2, w, h,
        pixels: genRgbaShadow(w, h, f + 1, 7001),
      });
    } else {
      cels.push({ layer: 2, x: 0, y: 0, opacity: 230, celType: 1, linkedFrame: f < 4 ? 0 : 4 });
    }
    cels.push({
      layer: 3, x: 4, y: 4, opacity: 190, celType: 2, w: 56, h: 56,
      pixels: genRgbaHighlight(56, 56, f + 2, 8001),
    });
    frames.push({ duration: 60 + f * 10, cels });
  }
  spriteSpecs.push({
    label: 'boss_rgba_64x64_8f',
    width: w, height: h, depth: 32, transparentIndex: 0,
    layers: [
      { name: 'background', flags: 0x09, blendMode: 0, opacity: 255 },
      { name: 'body', flags: 0x03, blendMode: 0, opacity: 245 },
      { name: 'shadow', flags: 0x03, blendMode: 4, opacity: 160 },     // Darken
      { name: 'highlight', flags: 0x03, blendMode: 16, opacity: 130 }, // Addition
    ],
    tags: [
      { name: 'charge', from: 0, to: 2, dir: 0, repeat: 1, color: [220, 60, 60] },
      { name: 'recoil', from: 3, to: 7, dir: 1, repeat: 0, color: [60, 120, 240] },
    ],
    slices: [
      {
        name: 'hurtbox',
        keys: [
          { fromFrame: 0, ox: 8, oy: 8, w: 48, h: 48, slice9: null, pivot: { x: 24, y: 24 } },
        ],
      },
    ],
    frames,
  });
}

// Sprite #2: Indexed 8-bit 96x96 x 6 frames, 3 layers, 32 colors, transparent_index=0
{
  const w = 96, h = 96;
  const pal = makePalette32(9001);
  const frames = [];
  for (let f = 0; f < 6; f++) {
    const cels = [];
    if (f === 0) {
      cels.push({ layer: 0, x: 0, y: 0, opacity: 255, celType: 0, w, h, pixels: genIndexedLayer(w, h, 0, 'bg', 9101) });
    } else {
      cels.push({ layer: 0, x: 0, y: 0, opacity: 255, celType: 1, linkedFrame: 0 });
    }
    cels.push({
      layer: 1, x: 0, y: 0, opacity: 255,
      celType: (f === 0) ? 0 : 2, w, h, pixels: genIndexedLayer(w, h, f, 'body', 9201),
    });
    cels.push({
      layer: 2, x: 0, y: 0, opacity: 210, celType: 2, w, h,
      pixels: genIndexedLayer(w, h, f, 'fx', 9301),
    });
    frames.push({ duration: 90, cels });
  }
  spriteSpecs.push({
    label: 'mage_indexed_96x96_6f',
    width: w, height: h, depth: 8, transparentIndex: 0,
    palette: pal,
    layers: [
      { name: 'background', flags: 0x09, blendMode: 0, opacity: 255 }, // Background flag -> idx 0 opaque!
      { name: 'character', flags: 0x03, blendMode: 0, opacity: 255 },  // Normal -> idx 0 transparent!
      { name: 'spell_fx', flags: 0x03, blendMode: 2, opacity: 175 },   // Screen
    ],
    tags: [
      { name: 'cast', from: 0, to: 5, dir: 2, repeat: 0, color: [160, 80, 240] },
    ],
    slices: [
      {
        name: 'staff_tip',
        keys: [
          { fromFrame: 0, ox: 40, oy: 16, w: 16, h: 16, slice9: null, pivot: { x: 8, y: 8 } },
        ],
      },
    ],
    frames,
  });
}

// Sprite #3: Indexed 8-bit 96x96 x 6 frames, 3 layers, 32 colors, transparent_index=0
{
  const w = 96, h = 96;
  const pal = makePalette32(10001);
  const frames = [];
  for (let f = 0; f < 6; f++) {
    const cels = [];
    if (f === 0) {
      cels.push({ layer: 0, x: 0, y: 0, opacity: 255, celType: 2, w, h, pixels: genIndexedLayer(w, h, 0, 'bg', 10101) });
    } else {
      cels.push({ layer: 0, x: 0, y: 0, opacity: 255, celType: 1, linkedFrame: 0 });
    }
    cels.push({
      layer: 1, x: 0, y: 0, opacity: 255,
      celType: (f === 3) ? 0 : 2, w, h, pixels: genIndexedLayer(w, h, f + 2, 'body', 10201),
    });
    if ((f & 1) === 0) {
      cels.push({
        layer: 2, x: 0, y: 0, opacity: 200, celType: 2, w, h,
        pixels: genIndexedLayer(w, h, f, 'fx', 10301),
      });
    } else {
      cels.push({ layer: 2, x: 0, y: 0, opacity: 200, celType: 1, linkedFrame: f - 1 });
    }
    frames.push({ duration: 110, cels });
  }
  spriteSpecs.push({
    label: 'dungeon_indexed_96x96_6f',
    width: w, height: h, depth: 8, transparentIndex: 0,
    palette: pal,
    layers: [
      { name: 'background', flags: 0x09, blendMode: 0, opacity: 255 },
      { name: 'tile_detail', flags: 0x03, blendMode: 0, opacity: 255 },
      { name: 'lighting', flags: 0x03, blendMode: 1, opacity: 150 }, // Multiply
    ],
    tags: [
      { name: 'flicker', from: 0, to: 5, dir: 0, repeat: 0, color: [240, 180, 60] },
    ],
    slices: [
      {
        name: 'panel_9slice',
        keys: [
          { fromFrame: 0, ox: 0, oy: 0, w: 96, h: 96, slice9: { cx: 12, cy: 12, cw: 72, ch: 72 }, pivot: null },
        ],
      },
    ],
    frames,
  });
}

// Sprite #4: Grayscale 16-bit 64x64 x 4 frames, 2 layers
{
  const w = 64, h = 64;
  const frames = [];
  for (let f = 0; f < 4; f++) {
    const cels = [
      {
        layer: 0, x: 0, y: 0, opacity: 255,
        celType: (f === 0) ? 0 : 2, w, h, pixels: genGrayscaleLayer(w, h, f, 'base', 11001),
      },
      {
        layer: 1, x: 0, y: 0, opacity: 220,
        celType: 2, w, h, pixels: genGrayscaleLayer(w, h, f, 'rim', 11101),
      },
    ];
    frames.push({ duration: 100, cels });
  }
  spriteSpecs.push({
    label: 'mask_gray16_64x64_4f',
    width: w, height: h, depth: 16, transparentIndex: 0,
    layers: [
      { name: 'base_mask', flags: 0x03, blendMode: 0, opacity: 255 },
      { name: 'rim_light', flags: 0x03, blendMode: 2, opacity: 190 }, // Screen
    ],
    tags: [
      { name: 'pulse', from: 0, to: 3, dir: 2, repeat: 0, color: [200, 200, 200] },
    ],
    slices: [],
    frames,
  });
}

// Sprite #5: Grayscale 16-bit 64x64 x 4 frames, 2 layers
{
  const w = 64, h = 64;
  const frames = [];
  for (let f = 0; f < 4; f++) {
    const cels = [];
    if (f === 0) {
      cels.push({ layer: 0, x: 0, y: 0, opacity: 255, celType: 0, w, h, pixels: genGrayscaleLayer(w, h, 0, 'base', 12001) });
    } else {
      cels.push({ layer: 0, x: 0, y: 0, opacity: 255, celType: 1, linkedFrame: 0 });
    }
    cels.push({
      layer: 1, x: 0, y: 0, opacity: 210,
      celType: 2, w, h, pixels: genGrayscaleLayer(w, h, f + 1, 'rim', 12101),
    });
    frames.push({ duration: 120, cels });
  }
  spriteSpecs.push({
    label: 'height_gray16_64x64_4f',
    width: w, height: h, depth: 16, transparentIndex: 0,
    layers: [
      { name: 'height_map', flags: 0x03, blendMode: 0, opacity: 255 },
      { name: 'detail_pass', flags: 0x03, blendMode: 3, opacity: 165 }, // Overlay
    ],
    tags: [
      { name: 'shift', from: 0, to: 3, dir: 1, repeat: 4, color: [150, 150, 180] },
    ],
    slices: [],
    frames,
  });
}

// Emit length-prefixed (u32 LE) binary stream
const aseBlobs = spriteSpecs.map(buildAseprite);
const streamParts = [];
for (const blob of aseBlobs) {
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32LE(blob.length >>> 0, 0);
  streamParts.push(lenBuf, blob);
}
const fixture = Buffer.concat(streamParts);
writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (Exact Aseprite / asefile 0.3.8 Parser + Compositor)
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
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

function mulUn8(a, b) {
  const t = a * b + 0x80;
  return (((t >> 8) + t) >> 8) & 0xff;
}

function blend8(back, src, opacity) {
  const a = src - back;
  const t = a * opacity + 0x80;
  const r = ((t >> 8) + t) >> 8;
  return (back + r) & 0xff;
}

function blendMerge(back, src, opacity) {
  const [br, bg, bb, ba] = back;
  const [sr, sg, sb, sa] = src;
  let rr, rg, rb;
  if (ba === 0) {
    rr = sr; rg = sg; rb = sb;
  } else if (sa === 0) {
    rr = br; rg = bg; rb = bb;
  } else {
    rr = blend8(br, sr, opacity);
    rg = blend8(bg, sg, opacity);
    rb = blend8(bb, sb, opacity);
  }
  const ra = blend8(ba, sa, opacity);
  return ra === 0 ? [0, 0, 0, 0] : [rr, rg, rb, ra];
}

function blendNormal(back, src, opacity) {
  const [br, bg, bb, ba] = back;
  const [sr, sg, sb, sa0] = src;
  if (ba === 0) {
    return [sr, sg, sb, mulUn8(sa0, opacity)];
  }
  if (sa0 === 0) {
    return back;
  }
  const sa = mulUn8(sa0, opacity);
  const ra = sa + ba - mulUn8(ba, sa);
  const rr = br + Math.trunc(((sr - br) * sa) / ra);
  const rg = bg + Math.trunc(((sg - bg) * sa) / ra);
  const rb = bb + Math.trunc(((sb - bb) * sa) / ra);
  return [rr & 0xff, rg & 0xff, rb & 0xff, ra & 0xff];
}

function chHardLight(b, s) {
  if (s < 128) return mulUn8(b, s << 1);
  const s2 = (s << 1) - 255;
  return (b + s2 - mulUn8(b, s2)) & 0xff;
}

function blendPixel(back, src, opacity, mode) {
  if (mode === 0 || back[3] === 0) {
    return blendNormal(back, src, opacity);
  }
  const norm = blendNormal(back, src, opacity);
  const [br, bg, bb] = back;
  const [sr, sg, sb, sa] = src;
  let cr, cg, cb;
  if (mode === 1) { // Multiply
    cr = mulUn8(br, sr); cg = mulUn8(bg, sg); cb = mulUn8(bb, sb);
  } else if (mode === 2) { // Screen
    cr = (br + sr - mulUn8(br, sr)) & 0xff;
    cg = (bg + sg - mulUn8(bg, sg)) & 0xff;
    cb = (bb + sb - mulUn8(bb, sb)) & 0xff;
  } else if (mode === 3) { // Overlay
    cr = chHardLight(sr, br); cg = chHardLight(sg, bg); cb = chHardLight(sb, bb);
  } else if (mode === 4) { // Darken
    cr = Math.min(br, sr); cg = Math.min(bg, sg); cb = Math.min(bb, sb);
  } else if (mode === 16) { // Addition
    cr = Math.min(255, br + sr); cg = Math.min(255, bg + sg); cb = Math.min(255, bb + sb);
  } else {
    throw new Error(`Oracle missing blend mode ${mode}`);
  }
  const bl = blendNormal(back, [cr, cg, cb, sa], opacity);
  const ba = back[3];
  const n2b = blendMerge(norm, bl, ba);
  const srcTotA = mulUn8(sa, opacity);
  const compA = mulUn8(ba, srcTotA);
  return blendMerge(n2b, bl, compA);
}

function oracleParseAndFold(h, blob) {
  if (blob.length < 128) throw new Error('short hdr');
  if (blob.readUInt16LE(4) !== 0xa5e0) throw new Error('bad magic');
  const numFrames = blob.readUInt16LE(6);
  const width = blob.readUInt16LE(8);
  const height = blob.readUInt16LE(10);
  const depth = blob.readUInt16LE(12);
  const transpIdx = blob[28];
  const bpp = depth === 32 ? 4 : depth === 16 ? 2 : 1;

  let palette = null;
  const layers = [];
  const tags = [];
  const slices = [];
  const frameDurs = [];
  const celsByFrame = Array.from({ length: numFrames }, () => new Map());

  let pos = 128;
  for (let fi = 0; fi < numFrames; fi++) {
    const fbytes = blob.readUInt32LE(pos);
    if (blob.readUInt16LE(pos + 4) !== 0xf1fa) throw new Error('bad frame magic');
    const oldC = blob.readUInt16LE(pos + 6);
    const dur = blob.readUInt16LE(pos + 8);
    const newC = blob.readUInt32LE(pos + 12);
    const nChunks = newC === 0 ? oldC : newC;
    frameDurs.push(dur);

    let cp = pos + 16;
    const fend = pos + fbytes;
    for (let ci = 0; ci < nChunks; ci++) {
      const csize = blob.readUInt32LE(cp);
      const ctype = blob.readUInt16LE(cp + 4);
      const body = blob.subarray(cp + 6, cp + csize);
      cp += csize;

      if (ctype === 0x2019) {
        const first = body.readUInt32LE(4);
        const last = body.readUInt32LE(8);
        palette = new Map();
        let p = 20;
        for (let idx = first; idx <= last; idx++) {
          const fl = body.readUInt16LE(p); p += 2;
          const rgba = [body[p], body[p + 1], body[p + 2], body[p + 3]]; p += 4;
          if (fl & 1) { const sl = body.readUInt16LE(p); p += 2 + sl; }
          palette.set(idx, rgba);
        }
      } else if (ctype === 0x2004) {
        const flags = body.readUInt16LE(0);
        const blendMode = body.readUInt16LE(10);
        const opacity = body[12];
        const nlen = body.readUInt16LE(16);
        const nameBytes = body.subarray(18, 18 + nlen);
        layers.push({ flags, blendMode, opacity, nameBytes, visible: (flags & 1) !== 0, isBg: (flags & 8) !== 0 });
      } else if (ctype === 0x2018 && fi === 0) {
        const nTags = body.readUInt16LE(0);
        let p = 10;
        for (let ti = 0; ti < nTags; ti++) {
          const from = body.readUInt16LE(p);
          const to = body.readUInt16LE(p + 2);
          const dir = body[p + 4];
          const repeat = body.readUInt16LE(p + 5);
          p += 17;
          const nlen = body.readUInt16LE(p); p += 2;
          const nameBytes = body.subarray(p, p + nlen); p += nlen;
          tags.push({ from, to, dir, repeat, nameBytes });
        }
      } else if (ctype === 0x2022) {
        const nKeys = body.readUInt32LE(0);
        const flags = body.readUInt32LE(4);
        let p = 12;
        const nlen = body.readUInt16LE(p); p += 2;
        const nameBytes = body.subarray(p, p + nlen); p += nlen;
        const keys = [];
        for (let ki = 0; ki < nKeys; ki++) {
          const fromFrame = body.readUInt32LE(p);
          const ox = body.readInt32LE(p + 4);
          const oy = body.readInt32LE(p + 8);
          const kw = body.readUInt32LE(p + 12);
          const kh = body.readUInt32LE(p + 16);
          p += 20;
          let slice9 = null;
          if (flags & 1) {
            slice9 = {
              cx: body.readInt32LE(p), cy: body.readInt32LE(p + 4),
              cw: body.readUInt32LE(p + 8), ch: body.readUInt32LE(p + 12),
            };
            p += 16;
          }
          let pivot = null;
          if (flags & 2) {
            pivot = { x: body.readInt32LE(p), y: body.readInt32LE(p + 4) };
            p += 8;
          }
          keys.push({ fromFrame, ox, oy, kw, kh, slice9, pivot });
        }
        slices.push({ nameBytes, keys });
      } else if (ctype === 0x2005) {
        const layerIdx = body.readUInt16LE(0);
        const x = body.readInt16LE(2);
        const y = body.readInt16LE(4);
        const opacity = body[6];
        const celType = body.readUInt16LE(7);
        const rest = body.subarray(16);
        if (celType === 0) {
          const cw = rest.readUInt16LE(0);
          const ch = rest.readUInt16LE(2);
          celsByFrame[fi].set(layerIdx, { kind: 'img', x, y, opacity, w: cw, h: ch, pixels: rest.subarray(4, 4 + cw * ch * bpp) });
        } else if (celType === 1) {
          celsByFrame[fi].set(layerIdx, { kind: 'link', targetFrame: rest.readUInt16LE(0), layerIdx });
        } else if (celType === 2) {
          const cw = rest.readUInt16LE(0);
          const ch = rest.readUInt16LE(2);
          const pixels = inflateSync(rest.subarray(4));
          celsByFrame[fi].set(layerIdx, { kind: 'img', x, y, opacity, w: cw, h: ch, pixels });
        }
      }
    }
    pos = fend;
  }

  // Fold sprite metadata
  h = mix(h, width);
  h = mix(h, height);
  h = mix(h, numFrames);
  h = mix(h, layers.length);
  h = mix(h, bpp);
  h = mix(h, palette ? palette.size : 0);

  // Fold layers
  for (const l of layers) {
    h = mix(h, l.nameBytes.length);
    h = foldBytes(h, l.nameBytes);
    h = mix(h, l.opacity);
    h = mix(h, l.visible ? 1 : 0);
    h = mix(h, l.blendMode);
  }

  // Fold tags
  h = mix(h, tags.length);
  for (const t of tags) {
    h = mix(h, t.nameBytes.length);
    h = foldBytes(h, t.nameBytes);
    h = mix(h, t.from);
    h = mix(h, t.to);
    h = mix(h, t.dir);
    h = mix(h, t.repeat);
  }

  // Fold slices
  h = mix(h, slices.length);
  for (const sl of slices) {
    h = mix(h, sl.nameBytes.length);
    h = foldBytes(h, sl.nameBytes);
    h = mix(h, sl.keys.length);
    for (const k of sl.keys) {
      h = mix(h, k.fromFrame);
      h = mix(h, k.ox >>> 0);
      h = mix(h, k.oy >>> 0);
      h = mix(h, k.kw);
      h = mix(h, k.kh);
      if (k.slice9) {
        h = mix(h, 1);
        h = mix(h, k.slice9.cx >>> 0);
        h = mix(h, k.slice9.cy >>> 0);
        h = mix(h, k.slice9.cw);
        h = mix(h, k.slice9.ch);
      } else {
        h = mix(h, 0);
      }
      if (k.pivot) {
        h = mix(h, 1);
        h = mix(h, k.pivot.x >>> 0);
        h = mix(h, k.pivot.y >>> 0);
      } else {
        h = mix(h, 0);
      }
    }
  }

  // Render every frame and fold duration + RGBA32 pixels
  const rgba = Buffer.alloc(width * height * 4);
  for (let fi = 0; fi < numFrames; fi++) {
    h = mix(h, frameDurs[fi]);
    rgba.fill(0);
    for (let li = 0; li < layers.length; li++) {
      const layer = layers[li];
      if (!layer.visible) continue;
      let cel = celsByFrame[fi].get(li);
      if (!cel) continue;
      if (cel.kind === 'link') {
        cel = celsByFrame[cel.targetFrame].get(li);
        if (!cel) continue;
      }
      const effOp = mulUn8(layer.opacity, cel.opacity);
      for (let py = 0; py < cel.h; py++) {
        const dy = cel.y + py;
        if (dy < 0 || dy >= height) continue;
        for (let px = 0; px < cel.w; px++) {
          const dx = cel.x + px;
          if (dx < 0 || dx >= width) continue;
          const si = py * cel.w + px;
          let src;
          if (depth === 32) {
            src = [cel.pixels[si * 4], cel.pixels[si * 4 + 1], cel.pixels[si * 4 + 2], cel.pixels[si * 4 + 3]];
          } else if (depth === 16) {
            const v = cel.pixels[si * 2];
            src = [v, v, v, cel.pixels[si * 2 + 1]];
          } else {
            const idx = cel.pixels[si];
            const c = palette.get(idx);
            const a = (idx === transpIdx && !layer.isBg) ? 0 : c[3];
            src = [c[0], c[1], c[2], a];
          }
          const dp = (dy * width + dx) * 4;
          const back = [rgba[dp], rgba[dp + 1], rgba[dp + 2], rgba[dp + 3]];
          const outPx = blendPixel(back, src, effOp, layer.blendMode);
          rgba[dp] = outPx[0];
          rgba[dp + 1] = outPx[1];
          rgba[dp + 2] = outPx[2];
          rgba[dp + 3] = outPx[3];
        }
      }
    }
    h = mix(h, rgba.length);
    h = foldBytes(h, rgba);
  }
  return h;
}

function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let count = 0;
  while (pos < data.length) {
    const blen = data.readUInt32LE(pos);
    pos += 4;
    const blob = data.subarray(pos, pos + blen);
    pos += blen;
    h = mix(h, blen);
    h = oracleParseAndFold(h, blob);
    count++;
  }
  if (count === 0) return REJECTED;
  h = mix(h, count);
  return h === REJECTED ? (h ^ 1n) : h;
}

const sha256 = createHash('sha256').update(fixture).digest('hex');
const checksum = oracleOneCall(fixture);
console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:     ${sha256}`);
console.log(`Sprites:     ${aseBlobs.length}`);
aseBlobs.forEach((b, i) => {
  const s = spriteSpecs[i];
  console.log(`  #${i} ${s.label}: ${s.width}x${s.height} ${s.depth}bpp frames=${s.frames.length} layers=${s.layers.length} bytes=${b.length}`);
});
console.log(`Oracle FNV-1a 64-bit: 0x${checksum.toString(16).padStart(16, '0')} (${checksum.toString(10)})`);
if (checksum === REJECTED) process.exit(1);
