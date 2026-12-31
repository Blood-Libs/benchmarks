#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 166-psd-image.
// Produces _bench/166-psd-image/fixture.bin (~190-230 KiB) containing 6 real
// Adobe Photoshop `.psd` (v1) RGB 8-bit multi-layer documents framed as:
//   (len: u32_be, psd_bytes[len])
//
//   #0:  64x64  (4ch RGBA, RLE composite, 4 layers: Raw + RLE, hidden watermark, 1005+1039 resources)
//   #1:  96x64  (3ch RGB,  Raw composite, 4 layers: RLE, luni Unicode name, 1005 resource)
//   #2: 128x96  (4ch RGBA, RLE composite, 5 layers: RLE + Raw, hidden guide, luni, 1005+1039 resources)
//   #3:  80x80  (3ch RGB,  RLE composite, 3 layers: Raw + RLE, 1005 resource)
//   #4: 112x64  (4ch RGBA, RLE composite, 5 layers: RLE, luni, 1005+1039 resources)
//   #5:  96x96  (4ch RGBA, Raw composite, 4 layers: RLE + Raw, hidden draft, luni, 1005 resource)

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

// ---------------------------------------------------------------------------
// PackBits RLE Encoder & Independent Decoder
// ---------------------------------------------------------------------------

function packbitsEncodeRow(row) {
  const out = [];
  const n = row.length;
  let i = 0;
  while (i < n) {
    const v = row[i];
    let run = 1;
    while (run < 128 && i + run < n && row[i + run] === v) {
      run++;
    }
    if (run >= 3) {
      out.push((257 - run) & 0xff);
      out.push(v);
      i += run;
    } else {
      const start = i;
      let lit = 0;
      while (lit < 128 && i < n) {
        if (lit >= 1 && i + 2 < n && row[i] === row[i + 1] && row[i] === row[i + 2]) {
          break;
        }
        i++;
        lit++;
      }
      out.push(lit - 1);
      for (let k = 0; k < lit; k++) out.push(row[start + k]);
    }
  }
  return Buffer.from(out);
}

function packbitsDecodeRow(src, expectedLen) {
  const out = Buffer.alloc(expectedLen);
  let si = 0;
  let di = 0;
  while (si < src.length && di < expectedLen) {
    const hdr = src[si++];
    if (hdr === 128) continue;
    if (hdr < 128) {
      const count = hdr + 1;
      if (si + count > src.length || di + count > expectedLen) {
        throw new Error(`packbits literal overrun at si=${si} di=${di}`);
      }
      src.copy(out, di, si, si + count);
      si += count;
      di += count;
    } else {
      const count = 257 - hdr;
      if (si >= src.length || di + count > expectedLen) {
        throw new Error(`packbits repeat overrun at si=${si} di=${di}`);
      }
      const val = src[si++];
      out.fill(val, di, di + count);
      di += count;
    }
  }
  if (di !== expectedLen) {
    throw new Error(`packbits short row: got ${di}, expected ${expectedLen}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Realistic Synthetic Layer Pixel Generators (runs + gradients + noise)
// ---------------------------------------------------------------------------

function genLayerRgba(w, h, style, seed) {
  const rng = makeRng(seed);
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      let r = 0, g = 0, b = 0, a = 255;
      if (style === 'bands') {
        // Horizontal color bands with subtle noise (good RLE runs)
        const band = Math.floor(y / 8);
        r = (40 + band * 27) & 0xff;
        g = (80 + band * 19 + (x >= w / 2 ? 24 : 0)) & 0xff;
        b = (160 - band * 13) & 0xff;
        a = 255;
      } else if (style === 'card') {
        // Rounded-border UI card with transparent corners & flat interior
        const border = x < 2 || y < 2 || x >= w - 2 || y >= h - 2;
        const corner = (x < 3 && y < 3) || (x >= w - 3 && y < 3) || (x < 3 && y >= h - 3) || (x >= w - 3 && y >= h - 3);
        if (corner) {
          r = 0; g = 0; b = 0; a = 0;
        } else if (border) {
          r = 220; g = 230; b = 245; a = 255;
        } else {
          r = 36; g = 42; b = 58; a = 240;
        }
      } else if (style === 'glow') {
        // Radial alpha falloff
        const cx = (w - 1) * 0.5;
        const cy = (h - 1) * 0.5;
        const dx = (x - cx) / Math.max(1, cx);
        const dy = (y - cy) / Math.max(1, cy);
        const d2 = dx * dx + dy * dy;
        const falloff = Math.max(0, 1 - d2);
        r = 255;
        g = Math.round(180 + 60 * falloff) & 0xff;
        b = Math.round(40 + 80 * falloff) & 0xff;
        a = Math.round(255 * falloff) & 0xff;
      } else if (style === 'grid') {
        // Sparse 8px grid lines over transparent background (high RLE compression)
        if ((x % 8) === 0 || (y % 8) === 0) {
          r = 200; g = 210; b = 225; a = 140;
        } else {
          r = 0; g = 0; b = 0; a = 0;
        }
      } else if (style === 'checker') {
        const blk = ((x >> 3) + (y >> 3)) & 1;
        const jit = (rng() & 3);
        r = blk ? (230 - jit) : (52 + jit);
        g = blk ? (228 - jit) : (58 + jit);
        b = blk ? (224 - jit) : (70 + jit);
        a = blk ? 255 : 210;
      } else if (style === 'sprite') {
        // Pixel-art sprite with quantized regions and edge alpha
        const qx = x >> 2;
        const qy = y >> 2;
        const hit = ((qx * 7 + qy * 13 + (seed & 7)) % 5) !== 0;
        if (hit) {
          r = (60 + qx * 24) & 0xff;
          g = (190 - qy * 16) & 0xff;
          b = (110 + ((qx ^ qy) * 19)) & 0xff;
          a = 255;
        } else {
          r = 0; g = 0; b = 0; a = 0;
        }
      } else if (style === 'ring') {
        const cx = (w - 1) * 0.5;
        const cy = (h - 1) * 0.5;
        const dist = Math.hypot((x - cx) / Math.max(1, cx), (y - cy) / Math.max(1, cy));
        if (dist >= 0.45 && dist <= 0.88) {
          r = (70 + ((x * 2) & 0x7f)) & 0xff;
          g = (140 + ((y * 2) & 0x3f)) & 0xff;
          b = 240;
          a = 255;
        } else {
          r = 0; g = 0; b = 0; a = 0;
        }
      } else {
        // Gradient + subtle deterministic texture
        const n = rng() & 7;
        r = ((x * 3 + y + n) & 0xff);
        g = ((y * 4 + (seed & 63) + n) & 0xff);
        b = (((x ^ y) * 2 + 90) & 0xff);
        a = (x >= 2 && x < w - 2 && y >= 2 && y < h - 2) ? 220 : 96;
      }
      buf[off] = r;
      buf[off + 1] = g;
      buf[off + 2] = b;
      buf[off + 3] = a;
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Canonical PSD v1 Builder (100% Adobe Spec & psd 0.3.5 compatible)
// ---------------------------------------------------------------------------

const BLEND_KEYS = {
  pass: 0, norm: 1, diss: 2, dark: 3, 'mul ': 4, idiv: 5, lbrn: 6, dkCl: 7,
  lite: 8, scrn: 9, 'div ': 10, lddg: 11, lgCl: 12, over: 13, sLit: 14, hLit: 15,
  vLit: 16, lLit: 17, pLit: 18, hMix: 19, diff: 20, smud: 21, fsub: 22, fdiv: 23,
  'hue ': 24, 'sat ': 25, colr: 26, 'lum ': 27,
};

function makeResourceBlock(id, nameAscii, data) {
  const nameBytes = Buffer.from(nameAscii, 'ascii');
  const namePad = ((1 + nameBytes.length) % 2 === 1) ? 1 : 0;
  const dataPad = (data.length % 2 === 1) ? 1 : 0;
  const out = Buffer.alloc(4 + 2 + 1 + nameBytes.length + namePad + 4 + data.length + dataPad);
  let p = 0;
  out.write('8BIM', p, 'ascii'); p += 4;
  out.writeUInt16BE(id, p); p += 2;
  out[p++] = nameBytes.length;
  nameBytes.copy(out, p); p += nameBytes.length + namePad;
  out.writeUInt32BE(data.length, p); p += 4;
  data.copy(out, p);
  return out;
}

function makeResolutionResource(dpiX, dpiY) {
  const d = Buffer.alloc(16);
  d.writeUInt32BE((dpiX << 16) >>> 0, 0);
  d.writeUInt16BE(1, 4);
  d.writeUInt16BE(1, 6);
  d.writeUInt32BE((dpiY << 16) >>> 0, 8);
  d.writeUInt16BE(1, 12);
  d.writeUInt16BE(1, 14);
  return makeResourceBlock(1005, '', d);
}

function makeDummyIccResource(seed) {
  // Deterministic 64-byte ICC-like header payload (resource ID 1039)
  const rng = makeRng(seed);
  const d = Buffer.alloc(64);
  d.writeUInt32BE(64, 0);
  d.write('ADBE', 4, 'ascii');
  d.write('RGB ', 16, 'ascii');
  d.write('XYZ ', 20, 'ascii');
  d.write('acsp', 36, 'ascii');
  for (let i = 40; i < 64; i++) d[i] = rng() & 0xff;
  return makeResourceBlock(1039, '', d);
}

function encodeChannelPlane(plane, w, h, compression) {
  const compHdr = Buffer.alloc(2);
  compHdr.writeUInt16BE(compression, 0);
  if (compression === 0) {
    return Buffer.concat([compHdr, plane]);
  }
  const counts = Buffer.alloc(h * 2);
  const rows = [];
  for (let y = 0; y < h; y++) {
    const enc = packbitsEncodeRow(plane.subarray(y * w, (y + 1) * w));
    counts.writeUInt16BE(enc.length, y * 2);
    rows.push(enc);
  }
  return Buffer.concat([compHdr, counts, ...rows]);
}

function makeLuniBlock(nameStr) {
  const units = [];
  for (let i = 0; i < nameStr.length; i++) {
    units.push(nameStr.charCodeAt(i));
  }
  let payloadLen = 4 + units.length * 2;
  const pad = (4 - (payloadLen % 4)) % 4;
  payloadLen += pad;
  const out = Buffer.alloc(12 + payloadLen);
  out.write('8BIM', 0, 'ascii');
  out.write('luni', 4, 'ascii');
  out.writeUInt32BE(payloadLen, 8);
  out.writeUInt32BE(units.length, 12);
  for (let i = 0; i < units.length; i++) {
    out.writeUInt16BE(units[i], 16 + i * 2);
  }
  return out;
}

function buildPsd(spec) {
  const { width, height, channels, compositeCompression, resources, layers, compositeRgba } = spec;

  // 1. File Header (26 bytes)
  const header = Buffer.alloc(26);
  header.write('8BPS', 0, 'ascii');
  header.writeUInt16BE(1, 4); // PSD v1
  // 6..12 reserved zeros
  header.writeUInt16BE(channels, 12);
  header.writeUInt32BE(height, 14);
  header.writeUInt32BE(width, 18);
  header.writeUInt16BE(8, 22); // 8-bit
  header.writeUInt16BE(3, 24); // RGB

  // 2. Color Mode Data (empty)
  const cmLen = Buffer.alloc(4);

  // 3. Image Resources
  const resBody = Buffer.concat(resources);
  const resLen = Buffer.alloc(4);
  resLen.writeUInt32BE(resBody.length, 0);

  // 4. Layer and Mask Information
  const layerRecords = [];
  const channelBlobs = [];
  for (const l of layers) {
    const lw = l.right - l.left;
    const lh = l.bottom - l.top;
    const px = lw * lh;
    const rPlane = Buffer.alloc(px);
    const gPlane = Buffer.alloc(px);
    const bPlane = Buffer.alloc(px);
    const aPlane = Buffer.alloc(px);
    for (let i = 0; i < px; i++) {
      rPlane[i] = l.rgba[i * 4];
      gPlane[i] = l.rgba[i * 4 + 1];
      bPlane[i] = l.rgba[i * 4 + 2];
      aPlane[i] = l.rgba[i * 4 + 3];
    }

    const chList = [];
    if (l.hasAlpha) {
      chList.push([-1, encodeChannelPlane(aPlane, lw, lh, l.compression)]);
    }
    chList.push([0, encodeChannelPlane(rPlane, lw, lh, l.compression)]);
    chList.push([1, encodeChannelPlane(gPlane, lw, lh, l.compression)]);
    chList.push([2, encodeChannelPlane(bPlane, lw, lh, l.compression)]);

    // Build extra data: mask(4) + blendRanges(4) + 4B-padded Pascal name + optional luni
    const nameBytes = Buffer.from(l.name, 'utf8');
    const pPad = (4 - ((1 + nameBytes.length) % 4)) % 4;
    const pascalBuf = Buffer.alloc(1 + nameBytes.length + pPad);
    pascalBuf[0] = nameBytes.length;
    nameBytes.copy(pascalBuf, 1);

    const extraParts = [Buffer.alloc(8), pascalBuf];
    if (l.includeLuni) {
      extraParts.push(makeLuniBlock(l.name));
    }
    const extraBuf = Buffer.concat(extraParts);

    const rec = Buffer.alloc(18 + chList.length * 6 + 16);
    let p = 0;
    rec.writeInt32BE(l.top, p); p += 4;
    rec.writeInt32BE(l.left, p); p += 4;
    rec.writeInt32BE(l.bottom, p); p += 4;
    rec.writeInt32BE(l.right, p); p += 4;
    rec.writeUInt16BE(chList.length, p); p += 2;
    for (const [cid, blob] of chList) {
      rec.writeInt16BE(cid, p); p += 2;
      rec.writeUInt32BE(blob.length, p); p += 4;
      channelBlobs.push(blob);
    }
    rec.write('8BIM', p, 'ascii'); p += 4;
    rec.write(l.blendKey, p, 'ascii'); p += 4;
    rec[p++] = l.opacity;
    rec[p++] = 0; // clipping = base
    rec[p++] = l.visible ? 0x00 : 0x02; // Adobe spec: bit 1 clear=visible, set=hidden
    rec[p++] = 0; // filler
    rec.writeUInt32BE(extraBuf.length, p);
    layerRecords.push(Buffer.concat([rec, extraBuf]));
  }

  const lcBuf = Buffer.alloc(2);
  lcBuf.writeInt16BE(channels === 4 ? -layers.length : layers.length, 0);
  let liBody = Buffer.concat([lcBuf, ...layerRecords, ...channelBlobs]);
  if (liBody.length % 2 === 1) {
    liBody = Buffer.concat([liBody, Buffer.alloc(1)]);
  }
  const liLen = Buffer.alloc(4);
  liLen.writeUInt32BE(liBody.length, 0);
  const gmLen = Buffer.alloc(4); // 0
  const lmBody = Buffer.concat([liLen, liBody, gmLen]);
  const lmLen = Buffer.alloc(4);
  lmLen.writeUInt32BE(lmBody.length, 0);

  // 5. Image Data Section (Composite)
  const totalPx = width * height;
  const cPlanes = [];
  for (let c = 0; c < channels; c++) {
    const pl = Buffer.alloc(totalPx);
    for (let i = 0; i < totalPx; i++) {
      pl[i] = compositeRgba[i * 4 + c];
    }
    cPlanes.push(pl);
  }
  let imgData;
  const compHdr = Buffer.alloc(2);
  compHdr.writeUInt16BE(compositeCompression, 0);
  if (compositeCompression === 0) {
    imgData = Buffer.concat([compHdr, ...cPlanes]);
  } else {
    const counts = Buffer.alloc(channels * height * 2);
    const rows = [];
    let rowIdx = 0;
    for (let c = 0; c < channels; c++) {
      for (let y = 0; y < height; y++) {
        const enc = packbitsEncodeRow(cPlanes[c].subarray(y * width, (y + 1) * width));
        counts.writeUInt16BE(enc.length, rowIdx * 2);
        rows.push(enc);
        rowIdx++;
      }
    }
    imgData = Buffer.concat([compHdr, counts, ...rows]);
  }

  return Buffer.concat([header, cmLen, resLen, resBody, lmLen, lmBody, imgData]);
}

// ---------------------------------------------------------------------------
// Build the 6 Benchmark PSD Documents
// ---------------------------------------------------------------------------

function makeSpec(width, height, channels, compositeCompression, resources, layerDefs, seed) {
  const layers = layerDefs.map((ld, idx) => {
    const lw = ld.right - ld.left;
    const lh = ld.bottom - ld.top;
    const rgba = genLayerRgba(lw, lh, ld.style, seed + idx * 97 + 13);
    if (!ld.hasAlpha) {
      for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    }
    return { ...ld, rgba };
  });
  // Composite image generated cleanly (if 3ch, opaque alpha=255)
  const compositeRgba = genLayerRgba(width, height, 'bands', seed + 777);
  if (channels === 4) {
    // Give composite realistic varying alpha
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const off = (y * width + x) * 4;
        compositeRgba[off + 3] = (x === 0 || y === 0) ? 180 : 255;
      }
    }
  }
  return { width, height, channels, compositeCompression, resources, layers, compositeRgba };
}

const psdSpecs = [
  // #0: 64x64 4ch RGBA, RLE composite, 4 layers (Raw + RLE, hidden watermark)
  makeSpec(64, 64, 4, 1, [makeResolutionResource(72, 72), makeDummyIccResource(101)], [
    { name: 'Background', top: 0, left: 0, bottom: 64, right: 64, hasAlpha: false, compression: 0, opacity: 255, visible: true, blendKey: 'norm', style: 'bands', includeLuni: false },
    { name: 'SkyGradient', top: 0, left: 0, bottom: 40, right: 64, hasAlpha: true, compression: 1, opacity: 255, visible: true, blendKey: 'norm', style: 'glow', includeLuni: true },
    { name: 'SunGlow', top: 8, left: 20, bottom: 32, right: 44, hasAlpha: true, compression: 1, opacity: 200, visible: true, blendKey: 'scrn', style: 'glow', includeLuni: false },
    { name: 'Watermark', top: 48, left: 8, bottom: 60, right: 56, hasAlpha: true, compression: 0, opacity: 128, visible: false, blendKey: 'mul ', style: 'grid', includeLuni: false },
  ], 1000),

  // #1: 96x64 3ch RGB, Raw composite, 4 RLE layers
  makeSpec(96, 64, 3, 0, [makeResolutionResource(150, 150)], [
    { name: 'BaseCanvas', top: 0, left: 0, bottom: 64, right: 96, hasAlpha: false, compression: 1, opacity: 255, visible: true, blendKey: 'norm', style: 'bands', includeLuni: false },
    { name: 'HeroCard', top: 8, left: 16, bottom: 56, right: 80, hasAlpha: true, compression: 1, opacity: 255, visible: true, blendKey: 'norm', style: 'card', includeLuni: true },
    { name: 'DropShadow', top: 48, left: 16, bottom: 64, right: 80, hasAlpha: true, compression: 1, opacity: 110, visible: true, blendKey: 'mul ', style: 'glow', includeLuni: false },
    { name: 'BadgeOverlay', top: 4, left: 70, bottom: 24, right: 90, hasAlpha: true, compression: 1, opacity: 230, visible: true, blendKey: 'over', style: 'sprite', includeLuni: false },
  ], 2000),

  // #2: 128x96 4ch RGBA, RLE composite, 5 layers (RLE + Raw, hidden guide)
  makeSpec(128, 96, 4, 1, [makeResolutionResource(300, 300), makeDummyIccResource(202)], [
    { name: 'Canvas', top: 0, left: 0, bottom: 96, right: 128, hasAlpha: true, compression: 1, opacity: 255, visible: true, blendKey: 'norm', style: 'bands', includeLuni: false },
    { name: 'GridLines', top: 0, left: 0, bottom: 96, right: 128, hasAlpha: true, compression: 1, opacity: 180, visible: true, blendKey: 'norm', style: 'grid', includeLuni: false },
    { name: 'AccentBand', top: 36, left: 0, bottom: 60, right: 128, hasAlpha: true, compression: 0, opacity: 220, visible: true, blendKey: 'scrn', style: 'card', includeLuni: false },
    { name: 'SpriteIcon', top: 16, left: 48, bottom: 48, right: 80, hasAlpha: true, compression: 1, opacity: 255, visible: true, blendKey: 'norm', style: 'sprite', includeLuni: true },
    { name: 'HiddenGuide', top: 60, left: 32, bottom: 92, right: 96, hasAlpha: true, compression: 1, opacity: 90, visible: false, blendKey: 'over', style: 'grid', includeLuni: false },
  ], 3000),

  // #3: 80x80 3ch RGB, RLE composite, 3 layers (Raw + RLE)
  makeSpec(80, 80, 3, 1, [makeResolutionResource(96, 96)], [
    { name: 'SolidBack', top: 0, left: 0, bottom: 80, right: 80, hasAlpha: false, compression: 0, opacity: 255, visible: true, blendKey: 'norm', style: 'bands', includeLuni: false },
    { name: 'CheckerTile', top: 8, left: 8, bottom: 72, right: 72, hasAlpha: true, compression: 0, opacity: 240, visible: true, blendKey: 'norm', style: 'checker', includeLuni: false },
    { name: 'TintWash', top: 0, left: 0, bottom: 80, right: 80, hasAlpha: true, compression: 1, opacity: 64, visible: true, blendKey: 'mul ', style: 'glow', includeLuni: false },
  ], 4000),

  // #4: 112x64 4ch RGBA, RLE composite, 5 RLE layers
  makeSpec(112, 64, 4, 1, [makeResolutionResource(72, 72), makeDummyIccResource(404)], [
    { name: 'Backdrop', top: 0, left: 0, bottom: 64, right: 112, hasAlpha: true, compression: 1, opacity: 255, visible: true, blendKey: 'norm', style: 'bands', includeLuni: false },
    { name: 'LeftPanel', top: 4, left: 4, bottom: 60, right: 52, hasAlpha: true, compression: 1, opacity: 255, visible: true, blendKey: 'norm', style: 'card', includeLuni: true },
    { name: 'RightPanel', top: 4, left: 56, bottom: 60, right: 108, hasAlpha: true, compression: 1, opacity: 245, visible: true, blendKey: 'norm', style: 'card', includeLuni: false },
    { name: 'Divider', top: 4, left: 52, bottom: 60, right: 56, hasAlpha: true, compression: 1, opacity: 180, visible: true, blendKey: 'over', style: 'bands', includeLuni: false },
    { name: 'StatusPill', top: 46, left: 68, bottom: 60, right: 104, hasAlpha: true, compression: 1, opacity: 255, visible: true, blendKey: 'scrn', style: 'sprite', includeLuni: false },
  ], 5000),

  // #5: 96x96 4ch RGBA, Raw composite, 4 layers (RLE + Raw, hidden draft)
  makeSpec(96, 96, 4, 0, [makeResolutionResource(144, 144)], [
    { name: 'Plate', top: 0, left: 0, bottom: 96, right: 96, hasAlpha: true, compression: 1, opacity: 255, visible: true, blendKey: 'norm', style: 'bands', includeLuni: false },
    { name: 'RingGraphic', top: 12, left: 12, bottom: 84, right: 84, hasAlpha: true, compression: 1, opacity: 255, visible: true, blendKey: 'norm', style: 'ring', includeLuni: false },
    { name: 'Highlight', top: 20, left: 28, bottom: 44, right: 68, hasAlpha: true, compression: 0, opacity: 160, visible: true, blendKey: 'scrn', style: 'glow', includeLuni: false },
    { name: 'DraftNotes', top: 70, left: 16, bottom: 90, right: 80, hasAlpha: true, compression: 1, opacity: 200, visible: false, blendKey: 'norm', style: 'grid', includeLuni: true },
  ], 6000),
];

const records = [];
const psdBlobs = [];
for (let i = 0; i < psdSpecs.length; i++) {
  const blob = buildPsd(psdSpecs[i]);
  psdBlobs.push(blob);
  const frame = Buffer.alloc(4);
  frame.writeUInt32BE(blob.length, 0);
  records.push(frame, blob);
}
const fixture = Buffer.concat(records);
writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// Independent Wire Oracle (re-parses fixture.bin strictly from raw bytes)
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

function oracleDecodeChannel(chSlice, w, h) {
  const comp = chSlice.readUInt16BE(0);
  if (comp === 0) {
    return chSlice.subarray(2, 2 + w * h);
  }
  if (comp === 1) {
    const out = Buffer.alloc(w * h);
    let cur = 2 + h * 2;
    for (let y = 0; y < h; y++) {
      const rlen = chSlice.readUInt16BE(2 + y * 2);
      const row = packbitsDecodeRow(chSlice.subarray(cur, cur + rlen), w);
      row.copy(out, y * w);
      cur += rlen;
    }
    return out;
  }
  throw new Error(`unsupported compression ${comp}`);
}

function oracleOneCall(buf) {
  let pos = 0;
  let h = FNV_OFFSET;
  let fileCount = 0;
  while (pos < buf.length) {
    if (buf.length - pos < 4) return REJECTED;
    const blen = buf.readUInt32BE(pos); pos += 4;
    if (blen === 0 || blen > buf.length - pos) return REJECTED;
    const psd = buf.subarray(pos, pos + blen); pos += blen;

    h = mix(h, blen);

    // Header
    if (psd.slice(0, 4).toString('ascii') !== '8BPS') return REJECTED;
    const ver = psd.readUInt16BE(4);
    if (ver !== 1) return REJECTED;
    const chCnt = psd.readUInt16BE(12);
    const height = psd.readUInt32BE(14);
    const width = psd.readUInt32BE(18);
    const depth = psd.readUInt16BE(22);
    const cm = psd.readUInt16BE(24);

    let p = 26;
    const cmLen = psd.readUInt32BE(p); p += 4 + cmLen;
    const resLen = psd.readUInt32BE(p); p += 4 + resLen;
    const lmLen = psd.readUInt32BE(p); p += 4;
    const lmSlice = psd.subarray(p, p + lmLen); p += lmLen;
    const imgSlice = psd.subarray(p);

    const compMethod = imgSlice.readUInt16BE(0);
    h = mix(h, width);
    h = mix(h, height);
    h = mix(h, depth);
    h = mix(h, cm);
    h = mix(h, compMethod);

    // Decode composite RGBA
    const totalPx = width * height;
    const compPlanes = [];
    if (compMethod === 0) {
      for (let c = 0; c < chCnt; c++) {
        compPlanes.push(imgSlice.subarray(2 + c * totalPx, 2 + (c + 1) * totalPx));
      }
    } else if (compMethod === 1) {
      let cur = 2 + chCnt * height * 2;
      let rIdx = 0;
      for (let c = 0; c < chCnt; c++) {
        const pl = Buffer.alloc(totalPx);
        for (let y = 0; y < height; y++) {
          const rlen = imgSlice.readUInt16BE(2 + rIdx * 2);
          const row = packbitsDecodeRow(imgSlice.subarray(cur, cur + rlen), width);
          row.copy(pl, y * width);
          cur += rlen;
          rIdx++;
        }
        compPlanes.push(pl);
      }
    } else {
      return REJECTED;
    }

    const compRgba = Buffer.alloc(totalPx * 4);
    for (let i = 0; i < totalPx; i++) {
      compRgba[i * 4] = compPlanes[0][i];
      compRgba[i * 4 + 1] = compPlanes[1][i];
      compRgba[i * 4 + 2] = compPlanes[2][i];
      compRgba[i * 4 + 3] = chCnt === 4 ? compPlanes[3][i] : 255;
    }
    h = mix(h, compRgba.length);
    h = foldBytes(h, compRgba);

    // Parse layers in file order (bottom-to-top)
    let layerCountSeen = 0;
    if (lmSlice.length > 0) {
      const liLen = lmSlice.readUInt32BE(0);
      const li = lmSlice.subarray(4, 4 + liLen);
      const rawLc = li.readInt16BE(0);
      const lc = Math.abs(rawLc);
      let lp = 2;
      const recs = [];
      for (let i = 0; i < lc; i++) {
        const top = li.readInt32BE(lp);
        const left = li.readInt32BE(lp + 4);
        const bottom = li.readInt32BE(lp + 8);
        const right = li.readInt32BE(lp + 12);
        const lch = li.readUInt16BE(lp + 16);
        lp += 18;
        const chMeta = [];
        for (let c = 0; c < lch; c++) {
          const cid = li.readInt16BE(lp);
          const clen = li.readUInt32BE(lp + 2);
          chMeta.push([cid, clen]);
          lp += 6;
        }
        const bsig = li.subarray(lp, lp + 4).toString('ascii');
        if (bsig !== '8BIM') return REJECTED;
        const bkey = li.subarray(lp + 4, lp + 8).toString('ascii');
        const blendIdx = BLEND_KEYS[bkey];
        const opacity = li[lp + 8];
        const flags = li[lp + 10];
        const visible = (flags & 0x02) === 0;
        const extraLen = li.readUInt32BE(lp + 12);
        lp += 16;
        const extra = li.subarray(lp, lp + extraLen);
        lp += extraLen;

        let ep = 0;
        const mlen = extra.readUInt32BE(ep); ep += 4 + mlen;
        const blen2 = extra.readUInt32BE(ep); ep += 4 + blen2;
        const nlen = extra[ep];
        let nameBytes = extra.subarray(ep + 1, ep + 1 + nlen);
        const npad = (4 - ((1 + nlen) % 4)) % 4;
        ep += 1 + nlen + npad;
        while (ep + 12 <= extra.length) {
          const asig = extra.subarray(ep, ep + 4).toString('ascii');
          if (asig !== '8BIM' && asig !== '8B64') break;
          const akey = extra.subarray(ep + 4, ep + 8).toString('ascii');
          const alen = extra.readUInt32BE(ep + 8);
          const adata = extra.subarray(ep + 12, ep + 12 + alen);
          ep += 12 + alen;
          if (akey === 'luni' && adata.length >= 4) {
            const ulen = adata.readUInt32BE(0);
            let s = '';
            for (let u = 0; u < ulen; u++) {
              s += String.fromCharCode(adata.readUInt16BE(4 + u * 2));
            }
            nameBytes = Buffer.from(s, 'utf8');
          }
        }
        recs.push({ top, left, bottom, right, chMeta, blendIdx, opacity, visible, nameBytes });
      }

      // Now lp points to channel image data
      for (const r of recs) {
        const lw = r.right - r.left;
        const lh = r.bottom - r.top;
        const chMap = new Map();
        for (const [cid, clen] of r.chMeta) {
          chMap.set(cid, li.subarray(lp, lp + clen));
          lp += clen;
        }
        const rPl = oracleDecodeChannel(chMap.get(0), lw, lh);
        const gPl = oracleDecodeChannel(chMap.get(1), lw, lh);
        const bPl = oracleDecodeChannel(chMap.get(2), lw, lh);
        const aPl = chMap.has(-1) ? oracleDecodeChannel(chMap.get(-1), lw, lh) : null;

        const lrgba = Buffer.alloc(totalPx * 4);
        for (let y = 0; y < lh; y++) {
          for (let x = 0; x < lw; x++) {
            const si = y * lw + x;
            const di = ((r.top + y) * width + (r.left + x)) * 4;
            lrgba[di] = rPl[si];
            lrgba[di + 1] = gPl[si];
            lrgba[di + 2] = bPl[si];
            lrgba[di + 3] = aPl ? aPl[si] : 255;
          }
        }

        h = mix(h, r.nameBytes.length);
        h = foldBytes(h, r.nameBytes);
        h = mix(h, r.top >>> 0);
        h = mix(h, r.left >>> 0);
        h = mix(h, lw);
        h = mix(h, lh);
        h = mix(h, r.opacity);
        h = mix(h, r.visible ? 1 : 0);
        h = mix(h, r.blendIdx);
        h = mix(h, lrgba.length);
        h = foldBytes(h, lrgba);
        layerCountSeen++;
      }
    }
    h = mix(h, layerCountSeen);
    fileCount++;
  }
  if (fileCount === 0) return REJECTED;
  h = mix(h, fileCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

const sha256 = createHash('sha256').update(fixture).digest('hex');
const checksum = oracleOneCall(fixture);
console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:     ${sha256}`);
console.log(`Files:       ${psdBlobs.length}`);
psdBlobs.forEach((b, i) => {
  const s = psdSpecs[i];
  console.log(`  #${i}: ${s.width}x${s.height} ${s.channels}ch comp=${s.compositeCompression === 0 ? 'Raw' : 'RLE'} layers=${s.layers.length} bytes=${b.length}`);
});
console.log(`Oracle FNV-1a 64-bit: 0x${checksum.toString(16).padStart(16, '0')} (${checksum.toString(10)})`);
if (checksum === REJECTED) {
  process.exit(1);
}
