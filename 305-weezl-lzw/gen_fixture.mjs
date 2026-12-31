#!/usr/bin/env node
// Deterministic fixture generator and independent LZW oracle for
// 305-weezl-lzw (Blood vs Rust benchmark).
// Zero Math.random(), zero Date/time — 100% bit-identical across runs.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function makeRng(seed) {
  let s = BigInt(seed) & MASK64;
  return () => {
    s = (s ^ (s >> 12n)) & MASK64;
    s = (s ^ ((s << 25n) & MASK64)) & MASK64;
    s = (s ^ (s >> 27n)) & MASK64;
    return Number(((s * 0x2545f4914f6cdd1dn) & MASK64) >> 32n) >>> 0;
  };
}

// ---------------------------------------------------------------------------
// Realistic 64 KiB payload generators
// ---------------------------------------------------------------------------

const BLOCK_LEN = 65536;

// 1. 64 KiB GIF 8-bit indexed sprite tile (256x256 tiled pixel-art sheet)
function genGif8Sprite(seed) {
  const rng = makeRng(seed);
  const buf = new Uint8Array(BLOCK_LEN);
  for (let y = 0; y < 256; y++) {
    const ty = y >> 4;
    const py = y & 15;
    for (let x = 0; x < 256; x++) {
      const tx = x >> 4;
      const px = x & 15;
      const idx = y * 256 + x;
      // Transparent border around each 16x16 sprite cell
      if (px === 0 || px === 15 || py === 0 || py === 15) {
        buf[idx] = 0;
      } else if (px === 1 || px === 14 || py === 1 || py === 14) {
        // Dark outline
        buf[idx] = 1 + ((tx + ty) & 3);
      } else {
        const dx = px - 7.5;
        const dy = py - 7.5;
        const r2 = dx * dx + dy * dy;
        const spriteKind = (tx * 3 + ty * 5) & 7;
        if (r2 > 38) {
          buf[idx] = 0; // transparent corner
        } else if (r2 > 24) {
          buf[idx] = 16 + spriteKind * 16 + ((px + py) & 7);
        } else {
          // Interior shading with mild Bayer-like dither + occasional sparkle
          const dither = ((x & 1) ^ (y & 1)) ? 1 : 0;
          const base = 32 + spriteKind * 24 + (py >> 1) + dither;
          buf[idx] = (rng() & 31) === 0 ? (base ^ 3) & 0xff : base & 0xff;
        }
      }
    }
  }
  return buf;
}

// 2. 64 KiB 4-bit (16-color) icon palette (all bytes in 0..15)
function genGif4Icons(seed) {
  const rng = makeRng(seed);
  const buf = new Uint8Array(BLOCK_LEN);
  for (let y = 0; y < 256; y++) {
    const iy = y >> 4;
    const py = y & 15;
    for (let x = 0; x < 256; x++) {
      const ix = x >> 4;
      const px = x & 15;
      const idx = y * 256 + x;
      const iconId = (iy * 16 + ix) & 31;
      if (px === 0 || py === 0 || px === 15 || py === 15) {
        buf[idx] = 0;
      } else if (px === py || px + py === 15) {
        buf[idx] = 1 + (iconId & 7);
      } else if (px >= 4 && px <= 11 && py >= 4 && py <= 11) {
        const shade = ((px + py + iconId) >> 2) & 3;
        buf[idx] = 8 + shade + ((rng() & 63) === 0 ? 1 : 0);
      } else {
        buf[idx] = (iconId & 1) ? 2 : 3;
      }
      buf[idx] &= 0x0f;
    }
  }
  return buf;
}

// 3. 64 KiB TIFF 8-bit grayscale scanline image (256x256 smooth bands + texture)
function genTiff8Grayscale(seed) {
  const rng = makeRng(seed);
  const buf = new Uint8Array(BLOCK_LEN);
  for (let y = 0; y < 256; y++) {
    const band = (y >> 3) * 7;
    let prev = (40 + ((y * 3) >> 2)) & 0xff;
    for (let x = 0; x < 256; x++) {
      const idx = y * 256 + x;
      // Smooth scanline with repeating horizontal contours and subtle noise
      const wave = ((x >> 2) + (y >> 3)) & 15;
      const target = (band + wave * 4 + (x < 128 ? (x >> 1) : (255 - x) >> 1)) & 0xff;
      const noise = (rng() & 7) === 0 ? ((rng() & 3) - 1) : 0;
      const v = Math.max(0, Math.min(255, ((prev * 3 + target) >> 2) + noise));
      buf[idx] = v;
      prev = v;
    }
  }
  return buf;
}

// 4. 64 KiB structured ASCII HTTP/telemetry log stream
function genStructuredLogs(seed) {
  const rng = makeRng(seed);
  const paths = [
    '/api/v2/catalog/items',
    '/api/v2/checkout/session',
    '/api/v2/images/render/tile',
    '/api/v2/search/suggest',
    '/api/v2/auth/token/refresh',
    '/api/v2/metrics/ingest',
    '/healthz',
    '/assets/sprites/sheet-01.gif',
  ];
  const methods = ['GET', 'POST', 'PUT', 'HEAD'];
  const statuses = ['200', '200', '200', '201', '204', '304', '400', '404'];
  const regions = ['us-east-1', 'eu-west-1', 'sa-east-1', 'ap-northeast-1'];

  const buf = new Uint8Array(BLOCK_LEN);
  let pos = 0;
  let seq = 100000;
  while (pos < BLOCK_LEN) {
    const r = rng();
    const sec = seq % 60;
    const min = Math.floor(seq / 60) % 60;
    const hr = Math.floor(seq / 3600) % 24;
    const hh = String(hr).padStart(2, '0');
    const mm = String(min).padStart(2, '0');
    const ss = String(sec).padStart(2, '0');
    const method = methods[r & 3];
    const path = paths[(r >>> 2) & 7];
    const status = statuses[(r >>> 5) & 7];
    const region = regions[(r >>> 8) & 3];
    const latUs = 120 + ((r >>> 10) % 4800);
    const bytes = 256 + ((r >>> 16) % 16384);
    const line = `2026-12-31T${hh}:${mm}:${ss}Z region=${region} req=${seq} ${method} ${path}?p=${(r >>> 12) & 15} status=${status} bytes=${bytes} lat_us=${latUs}\n`;
    for (let i = 0; i < line.length && pos < BLOCK_LEN; i++) {
      buf[pos++] = line.charCodeAt(i) & 0x7f;
    }
    seq++;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Independent canonical JS LZW Encoder & Decoder (GIF LSB + TIFF MSB/Early)
// ---------------------------------------------------------------------------

function jsLzwEncode(input, order, minSize, isTiff) {
  const MAX_CODESIZE = 12;
  const MAX_ENTRIES = 4096;
  const clearCode = 1 << minSize;
  const endCode = clearCode + 1;
  const tiffAdj = isTiff ? 1 : 0;

  let codeSize = minSize + 1;
  let maxCode = (1 << codeSize) - 1;
  const out = [];
  let bitBuf = 0n;
  let bits = 0;

  function emitCode(code) {
    const c = BigInt(code);
    if (order === 0) {
      // LSB
      bitBuf |= c << BigInt(bits);
      bits += codeSize;
      while (bits >= 8) {
        out.push(Number(bitBuf & 0xffn));
        bitBuf >>= 8n;
        bits -= 8;
      }
    } else {
      // MSB
      bitBuf = (bitBuf << BigInt(codeSize)) | c;
      bits += codeSize;
      while (bits >= 8) {
        bits -= 8;
        out.push(Number((bitBuf >> BigInt(bits)) & 0xffn));
        bitBuf &= (1n << BigInt(bits)) - 1n;
      }
    }
  }

  function flushPad() {
    if (bits > 0) {
      if (order === 0) {
        out.push(Number(bitBuf & 0xffn));
      } else {
        out.push(Number((bitBuf << BigInt(8 - bits)) & 0xffn));
      }
      bitBuf = 0n;
      bits = 0;
    }
  }

  let dict = new Map();
  let dictLen = clearCode + 2;

  emitCode(clearCode);
  let cur = clearCode;

  for (let i = 0; i < input.length; i++) {
    const b = input[i];
    if (minSize < 8 && b >= (1 << minSize)) {
      throw new Error(`byte ${b} out of range for minSize=${minSize}`);
    }
    if (cur === clearCode) {
      cur = b;
      continue;
    }
    const key = (cur << 8) | b;
    const hit = dict.get(key);
    if (hit !== undefined) {
      cur = hit;
    } else {
      emitCode(cur);
      if (dictLen < MAX_ENTRIES) {
        dict.set(key, dictLen);
      }
      dictLen++;
      cur = b;

      if (dictLen + tiffAdj > maxCode + 1 && codeSize < MAX_CODESIZE) {
        codeSize++;
        maxCode = (1 << codeSize) - 1;
      }

      if (dictLen > MAX_ENTRIES) {
        emitCode(clearCode);
        dict = new Map();
        dictLen = clearCode + 2;
        codeSize = minSize + 1;
        maxCode = (1 << codeSize) - 1;
      }
    }
  }

  if (cur !== clearCode) {
    emitCode(cur);
    if (dictLen + tiffAdj > maxCode && codeSize < MAX_CODESIZE) {
      codeSize++;
      maxCode = (1 << codeSize) - 1;
    }
  }
  emitCode(endCode);
  flushPad();
  return new Uint8Array(out);
}

function jsLzwDecode(stream, order, minSize, isTiff) {
  const MAX_CODESIZE = 12;
  const MAX_ENTRIES = 4096;
  const clearCode = 1 << minSize;
  const endCode = clearCode + 1;
  const tiffAdj = isTiff ? 1 : 0;

  let codeSize = minSize + 1;
  let codeMask = (1 << codeSize) - 1;
  let bitBuf = 0n;
  let bits = 0;
  let pos = 0;

  function readCode() {
    while (bits < codeSize && pos < stream.length) {
      const byte = BigInt(stream[pos++]);
      if (order === 0) {
        bitBuf |= byte << BigInt(bits);
      } else {
        bitBuf = (bitBuf << 8n) | byte;
      }
      bits += 8;
    }
    if (bits < codeSize) return -1;
    if (order === 0) {
      const c = Number(bitBuf & BigInt(codeMask));
      bitBuf >>= BigInt(codeSize);
      bits -= codeSize;
      return c;
    } else {
      bits -= codeSize;
      const c = Number((bitBuf >> BigInt(bits)) & BigInt(codeMask));
      bitBuf &= (1n << BigInt(bits)) - 1n;
      return c;
    }
  }

  const prevs = new Uint16Array(MAX_ENTRIES);
  const chars = new Uint8Array(MAX_ENTRIES);
  const firsts = new Uint8Array(MAX_ENTRIES);
  const lengths = new Uint16Array(MAX_ENTRIES);
  for (let i = 0; i < clearCode; i++) {
    chars[i] = i;
    firsts[i] = i;
    lengths[i] = 1;
  }

  let nextCode = clearCode + 2;
  let prevCode = -1;
  const out = [];
  const stack = new Uint8Array(MAX_ENTRIES);

  function emitWord(code) {
    let len = lengths[code];
    let c = code;
    for (let k = len - 1; k >= 0; k--) {
      stack[k] = chars[c];
      c = prevs[c];
    }
    for (let k = 0; k < len; k++) out.push(stack[k]);
  }

  while (true) {
    const code = readCode();
    if (code < 0) throw new Error('truncated LZW stream');
    if (code === clearCode) {
      codeSize = minSize + 1;
      codeMask = (1 << codeSize) - 1;
      nextCode = clearCode + 2;
      prevCode = -1;
      continue;
    }
    if (code === endCode) break;
    if (prevCode === -1) {
      if (code >= clearCode) throw new Error(`bad initial code ${code}`);
      out.push(code);
      prevCode = code;
      continue;
    }
    if (code > nextCode) throw new Error(`invalid code ${code} > ${nextCode}`);
    let firstByte;
    if (code === nextCode) {
      // KwKwK
      firstByte = firsts[prevCode];
      emitWord(prevCode);
      out.push(firstByte);
    } else {
      firstByte = firsts[code];
      emitWord(code);
    }
    if (nextCode < MAX_ENTRIES) {
      prevs[nextCode] = prevCode;
      chars[nextCode] = firstByte;
      firsts[nextCode] = firsts[prevCode];
      lengths[nextCode] = lengths[prevCode] + 1;
      if (nextCode >= codeMask - tiffAdj && codeSize < MAX_CODESIZE) {
        codeSize++;
        codeMask = (1 << codeSize) - 1;
      }
      nextCode++;
    }
    prevCode = code;
  }
  return new Uint8Array(out);
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit parity helpers
// ---------------------------------------------------------------------------

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function u32le(v) {
  const b = new Uint8Array(4);
  b[0] = v & 0xff;
  b[1] = (v >>> 8) & 0xff;
  b[2] = (v >>> 16) & 0xff;
  b[3] = (v >>> 24) & 0xff;
  return b;
}

// ---------------------------------------------------------------------------
// Build all 8 benchmark workloads & verify with independent JS oracle
// ---------------------------------------------------------------------------

const rtItems = [
  { name: 'rt-0-gif8-sprite', order: 0, minSize: 8, tiff: 0, raw: genGif8Sprite(0x30500001) },
  { name: 'rt-1-gif4-icons', order: 0, minSize: 4, tiff: 0, raw: genGif4Icons(0x30500002) },
  { name: 'rt-2-tiff8-gray', order: 1, minSize: 8, tiff: 1, raw: genTiff8Grayscale(0x30500003) },
  { name: 'rt-3-msb8-logs', order: 1, minSize: 8, tiff: 0, raw: genStructuredLogs(0x30500004) },
];

const decSpecs = [
  { name: 'dec-0-gif8-tile', order: 0, minSize: 8, tiff: 0, raw: genGif8Sprite(0x30500101) },
  { name: 'dec-1-gif4-ui', order: 0, minSize: 4, tiff: 0, raw: genGif4Icons(0x30500102) },
  { name: 'dec-2-msb8-logs', order: 1, minSize: 8, tiff: 0, raw: genStructuredLogs(0x30500103) },
  { name: 'dec-3-tiff8-early', order: 1, minSize: 8, tiff: 1, raw: genTiff8Grayscale(0x30500104) },
];

const decItems = decSpecs.map((spec) => {
  const comp = jsLzwEncode(spec.raw, spec.order, spec.minSize, spec.tiff === 1);
  const check = jsLzwDecode(comp, spec.order, spec.minSize, spec.tiff === 1);
  if (check.length !== spec.raw.length) {
    throw new Error(`oracle len mismatch on ${spec.name}`);
  }
  for (let i = 0; i < check.length; i++) {
    if (check[i] !== spec.raw[i]) {
      throw new Error(`oracle byte mismatch on ${spec.name} at ${i}`);
    }
  }
  return { ...spec, comp };
});

// Assemble binary fixture
const parts = [
  new Uint8Array([0x57, 0x4c, 0x5a, 0x57]), // "WLZW"
  u32le(rtItems.length),
  u32le(decItems.length),
];

for (const item of rtItems) {
  parts.push(new Uint8Array([item.order, item.minSize, item.tiff, 0]));
  parts.push(u32le(item.raw.length));
  parts.push(item.raw);
}

for (const item of decItems) {
  parts.push(new Uint8Array([item.order, item.minSize, item.tiff, 0]));
  parts.push(u32le(item.raw.length));
  parts.push(u32le(item.comp.length));
  parts.push(item.comp);
}

const totalLen = parts.reduce((acc, p) => acc + p.length, 0);
const fixture = new Uint8Array(totalLen);
let off = 0;
for (const p of parts) {
  fixture.set(p, off);
  off += p.length;
}

writeFileSync(OUT_PATH, fixture);

// Independent JS oracle checksum over fixture.bin
let h = FNV_OFFSET;
for (const item of rtItems) {
  // Also verify JS encode->decode roundtrip on RT items
  const comp = jsLzwEncode(item.raw, item.order, item.minSize, item.tiff === 1);
  const back = jsLzwDecode(comp, item.order, item.minSize, item.tiff === 1);
  if (back.length !== item.raw.length) throw new Error(`rt mismatch ${item.name}`);
  for (let i = 0; i < back.length; i++) {
    if (back[i] !== item.raw[i]) throw new Error(`rt byte mismatch ${item.name}`);
  }
  h = mix(h, back.length);
  h = foldBytes(h, back);
  console.log(`RT  ${item.name}: raw=${item.raw.length} B, js_lzw=${comp.length} B (${((comp.length * 100) / item.raw.length).toFixed(1)}%)`);
}
for (const item of decItems) {
  const back = jsLzwDecode(item.comp, item.order, item.minSize, item.tiff === 1);
  if (back.length !== item.raw.length) throw new Error(`dec mismatch ${item.name}`);
  h = mix(h, back.length);
  h = foldBytes(h, back);
  console.log(`DEC ${item.name}: raw=${item.raw.length} B, comp=${item.comp.length} B (${((item.comp.length * 100) / item.raw.length).toFixed(1)}%)`);
}
h = mix(h, rtItems.length);
h = mix(h, decItems.length);
if (h === REJECTED) h ^= 1n;

const sha256 = createHash('sha256').update(fixture).digest('hex');
console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:     ${sha256}`);
console.log(`Oracle FNV:  0x${h.toString(16).padStart(16, '0')} (${h.toString(10)})`);
