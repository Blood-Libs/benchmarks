#!/usr/bin/env node
// Deterministic generator + independent JS wire oracle for Project #196 (`196-vobsub-pgs`).
//
// Emits `fixture.bin`: a 100% ISO/IEC 13818-1 MPEG-2 Program Stream / DVD-Video SPU `.sub`
// file containing 48 realistic DVD subtitles (320x48..640x96, 1- and 2-line outlined +
// shadowed bitmap text, single- and multi-PES 2048-byte DVD sectors, normal & forced flags,
// varied palettes/alphas) that is 100% parseable by both Blood `vobsub_pgs` and Rust
// `vobsub 0.2.3`.
//
// Also runs an independent wire-level JS decoder over the generated `fixture.bin` and prints
// the exact FNV-1a 64-bit parity checksum, byte size, and SHA-256.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix64(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

// Deterministic xorshift32 PRNG
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

// Compact 5x7 uppercase/punctuation bitmap font (each char: 7 rows of 5-bit masks)
const FONT_5X7 = {
  " ": [0, 0, 0, 0, 0, 0, 0],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  "0": [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  "2": [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  "3": [0x1e, 0x01, 0x01, 0x0e, 0x01, 0x01, 0x1e],
  "4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  "5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  "6": [0x0e, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x0e],
  "7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  "8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  "9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x01, 0x0e],
  ".": [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  ",": [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
  "!": [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
  "?": [0x0e, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
  "-": [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  ":": [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
  "'": [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
};

const DIALOGUE_LINES = [
  "WE HAVE A SIGNAL ON SECTOR FOUR.",
  "CHECK THE TELEMETRY BEFORE DESCENT.",
  "HOLD POSITION UNTIL THE STORM CLEARS!",
  "ARE YOU CERTAIN ABOUT THIS ROUTE?",
  "YES, THE BRIDGE IS STILL INTACT.",
  "POWER LEVELS DROPPING BELOW FORTY.",
  "ENGAGE AUXILIARY THRUSTERS NOW!",
  "THE ARCHIVE CONTAINS TWELVE REELS.",
  "KEEP YOUR EYES ON THE HORIZON.",
  "EVERY SECOND COUNTS FROM HERE ON.",
  "RECALIBRATE THE OPTICAL SENSORS.",
  "DID YOU HEAR THAT ECHO DOWNSTAIRS?",
  "NO ONE HAS ENTERED SINCE 1998.",
  "DECODING THE LAST TRANSMISSION...",
  "COORDINATES LOCKED: 42 NORTH, 71 WEST.",
  "STAND BY FOR MANUAL OVERRIDE!",
];

// Render 1 or 2 lines of scaled bitmap text with 1px outline (color 2),
// 1px drop shadow (color 1), bright glyph fill (color 3), transparent bg (color 0).
function renderSubtitleBitmap(width, height, lines, scaleX, scaleY, rng) {
  const fill = new Uint8Array(width * height);
  const charAdvX = 6 * scaleX;
  const lineH = 7 * scaleY;
  const totalTextH = lines.length === 1 ? lineH : lineH * 2 + 6;
  const startY = Math.max(4, Math.floor((height - totalTextH) / 2));

  for (let li = 0; li < lines.length; li++) {
    const text = lines[li];
    const maxChars = Math.max(1, Math.floor((width - 16) / charAdvX));
    const clipped = text.slice(0, maxChars);
    const textW = clipped.length * charAdvX;
    const startX = Math.max(6, Math.floor((width - textW) / 2));
    const baseY = startY + li * (lineH + 6);

    for (let ci = 0; ci < clipped.length; ci++) {
      const glyph = FONT_5X7[clipped[ci]] || FONT_5X7[" "];
      for (let gy = 0; gy < 7; gy++) {
        const mask = glyph[gy];
        for (let gx = 0; gx < 5; gx++) {
          if ((mask & (1 << (4 - gx))) === 0) continue;
          for (let sy = 0; sy < scaleY; sy++) {
            const py = baseY + gy * scaleY + sy;
            if (py < 2 || py >= height - 2) continue;
            for (let sx = 0; sx < scaleX; sx++) {
              const px = startX + ci * charAdvX + gx * scaleX + sx;
              if (px < 2 || px >= width - 2) continue;
              fill[py * width + px] = 1;
            }
          }
        }
      }
    }
  }

  // Add a subtle decorative underline / speaker indicator on some subtitles for varied RLE density
  if ((rng() & 3) === 0 && height >= 64) {
    const uy = height - 6;
    const ux0 = Math.floor(width * 0.25);
    const ux1 = Math.floor(width * 0.75);
    for (let x = ux0; x < ux1; x++) {
      fill[uy * width + x] = 1;
    }
  }

  const out = new Uint8Array(width * height);
  // Drop shadow (+2, +2) -> color 1
  for (let y = 0; y < height - 2; y++) {
    for (let x = 0; x < width - 2; x++) {
      if (fill[y * width + x]) {
        out[(y + 2) * width + (x + 2)] = 1;
      }
    }
  }
  // 1px outline (8-neighborhood) -> color 2
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (!fill[y * width + x]) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          out[(y + dy) * width + (x + dx)] = 2;
        }
      }
    }
  }
  // Foreground text fill -> color 3
  for (let i = 0; i < out.length; i++) {
    if (fill[i]) out[i] = 3;
  }
  return out;
}

// DVD SPU 2-bit RLE field encoder (even or odd lines)
function encodeSpuRleField(pixels, width, height, oddField) {
  const bytes = [];
  let hasHi = false;
  let hi = 0;
  const pushNib = (n) => {
    n &= 0x0f;
    if (hasHi) {
      bytes.push((hi << 4) | n);
      hasHi = false;
    } else {
      hi = n;
      hasHi = true;
    }
  };
  const alignByte = () => {
    if (hasHi) {
      bytes.push(hi << 4);
      hasHi = false;
    }
  };
  const emitRun = (count, color, atEol) => {
    const c2 = color & 3;
    if (atEol && count >= 64) {
      pushNib(0);
      pushNib(0);
      pushNib(0);
      pushNib(c2);
      return;
    }
    let rem = count;
    while (rem > 0) {
      const chunk = rem > 255 ? 255 : rem;
      if (chunk <= 3) {
        pushNib((chunk << 2) | c2);
      } else if (chunk <= 15) {
        const v = (chunk << 2) | c2;
        pushNib(v >> 4);
        pushNib(v & 0x0f);
      } else if (chunk <= 63) {
        const v = (chunk << 2) | c2;
        pushNib(0);
        pushNib((v >> 4) & 0x0f);
        pushNib(v & 0x0f);
      } else {
        const v = (chunk << 2) | c2;
        pushNib(0);
        pushNib((v >> 8) & 0x0f);
        pushNib((v >> 4) & 0x0f);
        pushNib(v & 0x0f);
      }
      rem -= chunk;
    }
  };

  for (let y = oddField ? 1 : 0; y < height; y += 2) {
    const rowOff = y * width;
    let x = 0;
    while (x < width) {
      const color = pixels[rowOff + x];
      let run = 1;
      while (x + run < width && pixels[rowOff + x + run] === color) run++;
      emitRun(run, color, x + run === width);
      x += run;
    }
    alignByte();
  }
  return Buffer.from(bytes);
}

function encodeSpuPacket({ x1, y1, width, height, forced, stopDelayCs, palette, alpha, pixels }) {
  const x2 = x1 + width - 1;
  const y2 = y1 + height - 1;
  const topRle = encodeSpuRleField(pixels, width, height, false);
  const botRle = encodeSpuRleField(pixels, width, height, true);

  const topOff = 4;
  const botOff = topOff + topRle.length;
  const dcsq0Off = botOff + botRle.length;
  // DCSQ0: date(2) + next(2) + [FSTA(1)] + STA(1) + COLOR(3) + CONTR(3) + DAREA(7) + DSPXA(5) + END(1)
  const dcsq0Len = 4 + (forced ? 1 : 0) + 1 + 3 + 3 + 7 + 5 + 1;
  const dcsq1Off = dcsq0Off + dcsq0Len;
  const dcsq1Len = 6;
  const totalSize = dcsq1Off + dcsq1Len;
  if (totalSize > 16384) {
    throw new Error(`SPU packet ${totalSize} > 16384 scratch budget`);
  }

  const out = Buffer.alloc(totalSize);
  let p = 0;
  out.writeUInt16BE(totalSize, p); p += 2;
  out.writeUInt16BE(dcsq0Off, p); p += 2;
  topRle.copy(out, p); p += topRle.length;
  botRle.copy(out, p); p += botRle.length;

  // DCSQ 0
  out.writeUInt16BE(0, p); p += 2;
  out.writeUInt16BE(dcsq1Off, p); p += 2;
  if (forced) out[p++] = 0x00; // FSTA_DSP
  out[p++] = 0x01; // STA_DSP (always emitted for vobsub 0.2.3 compatibility)
  out[p++] = 0x03; // SET_COLOR
  out[p++] = ((palette[0] & 0xf) << 4) | (palette[1] & 0xf);
  out[p++] = ((palette[2] & 0xf) << 4) | (palette[3] & 0xf);
  out[p++] = 0x04; // SET_CONTR
  out[p++] = ((alpha[0] & 0xf) << 4) | (alpha[1] & 0xf);
  out[p++] = ((alpha[2] & 0xf) << 4) | (alpha[3] & 0xf);
  out[p++] = 0x05; // SET_DAREA
  out[p++] = (x1 >> 4) & 0xff;
  out[p++] = ((x1 & 0x0f) << 4) | ((x2 >> 8) & 0x0f);
  out[p++] = x2 & 0xff;
  out[p++] = (y1 >> 4) & 0xff;
  out[p++] = ((y1 & 0x0f) << 4) | ((y2 >> 8) & 0x0f);
  out[p++] = y2 & 0xff;
  out[p++] = 0x06; // SET_DSPXA
  out.writeUInt16BE(topOff, p); p += 2;
  out.writeUInt16BE(botOff, p); p += 2;
  out[p++] = 0xff; // CMD_END

  // DCSQ 1
  out.writeUInt16BE(stopDelayCs, p); p += 2;
  out.writeUInt16BE(dcsq1Off, p); p += 2;
  out[p++] = 0x02; // STP_DSP
  out[p++] = 0xff; // CMD_END
  if (p !== totalSize) throw new Error(`internal spu length mismatch ${p} != ${totalSize}`);
  return out;
}

function encodePesClock33(ticks90k, prefixNibble) {
  const t = BigInt(ticks90k) & 0x1ffffffffn;
  const hi = Number((t >> 30n) & 0x07n);
  const mid = Number((t >> 15n) & 0x7fffn);
  const lo = Number(t & 0x7fffn);
  return Buffer.from([
    ((prefixNibble & 0x0f) << 4) | (hi << 1) | 1,
    (mid >> 7) & 0xff,
    ((mid & 0x7f) << 1) | 1,
    (lo >> 7) & 0xff,
    ((lo & 0x7f) << 1) | 1,
  ]);
}

function encodePsPackHeader(scr90k, muxRate = 25200) {
  const t = BigInt(scr90k) & 0x1ffffffffn;
  const hi = Number((t >> 30n) & 0x07n);
  const mid = Number((t >> 15n) & 0x7fffn);
  const lo = Number(t & 0x7fffn);
  const ext = 0;
  return Buffer.from([
    0x00, 0x00, 0x01, 0xba,
    0x44 | (hi << 3) | ((mid >> 13) & 0x03),
    (mid >> 5) & 0xff,
    ((mid & 0x1f) << 3) | 0x04 | ((lo >> 13) & 0x03),
    (lo >> 5) & 0xff,
    ((lo & 0x1f) << 3) | 0x04 | ((ext >> 7) & 0x03),
    ((ext & 0x7f) << 1) | 0x01,
    (muxRate >> 14) & 0xff,
    (muxRate >> 6) & 0xff,
    ((muxRate & 0x3f) << 2) | 0x03,
    0xf8,
  ]);
}

function buildDvdSectorPack(scr90k, pts90kOrNull, substreamId, chunk) {
  const parts = [];
  parts.push(encodePsPackHeader(scr90k));
  const hdrDataLen = pts90kOrNull !== null ? 5 : 0;
  const pesLen = 3 + hdrDataLen + 1 + chunk.length;
  const pesHdr = Buffer.alloc(9);
  pesHdr[0] = 0x00; pesHdr[1] = 0x00; pesHdr[2] = 0x01; pesHdr[3] = 0xbd;
  pesHdr.writeUInt16BE(pesLen, 4);
  pesHdr[6] = 0x81;
  pesHdr[7] = pts90kOrNull !== null ? 0x80 : 0x00;
  pesHdr[8] = hdrDataLen;
  parts.push(pesHdr);
  if (pts90kOrNull !== null) {
    parts.push(encodePesClock33(pts90kOrNull, 0x02));
  }
  parts.push(Buffer.from([substreamId]));
  parts.push(chunk);

  const written = parts.reduce((a, b) => a + b.length, 0);
  if (written < 2048) {
    const rem = 2048 - written;
    if (rem >= 6) {
      const pad = Buffer.alloc(rem, 0xff);
      pad[0] = 0x00; pad[1] = 0x00; pad[2] = 0x01; pad[3] = 0xbe;
      pad.writeUInt16BE(rem - 6, 4);
      parts.push(pad);
    } else {
      parts.push(Buffer.alloc(rem, 0x00));
    }
  }
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// Generate 48 realistic DVD SPU subtitles (~210-240 KiB, 2048B DVD sectors)
// ---------------------------------------------------------------------------

function generateFixture() {
  const rng = makeRng(0x1960c0de);
  const packs = [];
  let curMs = 1200; // exact multiples of 10 ms -> exact integer 90kHz ticks & exact vobsub f64*1000!
  let multiPesCount = 0;
  let totalPixels = 0;
  let maxSpuBytes = 0;
  let maxPixels = 0;

  const boxProfiles = [
    { w: 320, h: 48, lines: 1, sx: 2, sy: 2 },
    { w: 400, h: 56, lines: 1, sx: 2, sy: 2 },
    { w: 480, h: 64, lines: 2, sx: 2, sy: 2 },
    { w: 544, h: 72, lines: 2, sx: 2, sy: 2 },
    { w: 600, h: 80, lines: 2, sx: 2, sy: 3 },
    { w: 640, h: 96, lines: 2, sx: 3, sy: 3 },
  ];

  const palettes = [
    [1, 2, 3, 0],
    [1, 4, 2, 0],
    [10, 2, 3, 0],
    [1, 6, 5, 0],
    [14, 2, 15, 0],
    [1, 8, 9, 0],
  ];
  const alphas = [
    [15, 15, 10, 0],
    [15, 14, 8, 0],
    [15, 15, 12, 0],
    [14, 12, 6, 0],
  ];

  const NUM_SUBS = 48;
  for (let i = 0; i < NUM_SUBS; i++) {
    const prof = boxProfiles[i % boxProfiles.length];
    const lineA = DIALOGUE_LINES[(i * 3 + (rng() & 3)) % DIALOGUE_LINES.length];
    const lineB = DIALOGUE_LINES[(i * 5 + 7 + (rng() & 3)) % DIALOGUE_LINES.length];
    const lines = prof.lines === 1 ? [lineA] : [lineA, lineB];
    const pixels = renderSubtitleBitmap(prof.w, prof.h, lines, prof.sx, prof.sy, rng);
    const x1 = Math.floor((720 - prof.w) / 2);
    const y1 = 480 - prof.h - 24 - (i % 4) * 4;
    const forced = i % 7 === 0;
    const stopDelayCs = 120 + (rng() % 280); // 1.20s .. 3.99s
    const pal = palettes[i % palettes.length];
    const alp = alphas[i % alphas.length];
    const pts90k = curMs * 90; // exact multiple of 900 -> exact integer ms!

    const spu = encodeSpuPacket({
      x1,
      y1,
      width: prof.w,
      height: prof.h,
      forced,
      stopDelayCs,
      palette: pal,
      alpha: alp,
      pixels,
    });
    if (spu.length > maxSpuBytes) maxSpuBytes = spu.length;
    if (pixels.length > maxPixels) maxPixels = pixels.length;
    totalPixels += pixels.length;

    // Split across 2048-byte DVD sectors: first PES holds up to 2016B, continuation holds up to 2021B.
    const maxFirst = 2016;
    const maxCont = 2021;
    let off = 0;
    let isFirst = true;
    let pesCount = 0;
    while (off < spu.length) {
      const cap = isFirst ? maxFirst : maxCont;
      const chunk = spu.subarray(off, Math.min(spu.length, off + cap));
      const scr90k = Math.max(0, pts90k - 900 + pesCount * 180);
      packs.push(buildDvdSectorPack(scr90k, isFirst ? pts90k : null, 0x20, chunk));
      off += chunk.length;
      isFirst = false;
      pesCount++;
    }
    if (pesCount > 1) multiPesCount++;

    // Advance clock cleanly past stop_time + gap (always exact multiple of 10 ms)
    curMs += stopDelayCs * 10 + 400 + (rng() % 25) * 10;
  }

  return {
    buf: Buffer.concat(packs),
    numSubs: NUM_SUBS,
    multiPesCount,
    totalPixels,
    maxSpuBytes,
    maxPixels,
    sectorCount: packs.length,
  };
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (Decodes `fixture.bin` from raw bytes & hashes)
// ---------------------------------------------------------------------------

function oracleDecodeAndHash(buf) {
  let pos = 0;
  const n = buf.length;

  function nextPes() {
    while (pos <= n - 4) {
      const idx = buf.indexOf(Buffer.from([0x00, 0x00, 0x01, 0xba]), pos);
      if (idx === -1) return null;
      pos = idx;
      if (pos + 14 > n) return { err: "trunc ps" };
      const b4 = buf[pos + 4], b6 = buf[pos + 6], b8 = buf[pos + 8], b9 = buf[pos + 9], b12 = buf[pos + 12];
      if ((b4 & 0xc4) !== 0x44 || (b6 & 0x04) !== 0x04 || (b8 & 0x04) !== 0x04 || (b9 & 0x01) !== 0x01 || (b12 & 0x03) !== 0x03) {
        pos += 4;
        continue;
      }
      const stuff = buf[pos + 13] & 7;
      let p = pos + 14 + stuff;
      if (p + 6 > n) return { err: "trunc pes" };
      if (buf[p] !== 0 || buf[p + 1] !== 0 || buf[p + 2] !== 1 || buf[p + 3] !== 0xbd) {
        pos += 4;
        continue;
      }
      const pesLen = buf.readUInt16BE(p + 4);
      const body = p + 6;
      const end = body + pesLen;
      if (end > n || pesLen < 4) return { err: "bad pes len" };
      const h1 = buf[body], h2 = buf[body + 1], hdl = buf[body + 2];
      if ((h1 & 0xc0) !== 0x80) { pos += 4; continue; }
      const flags = (h2 >> 6) & 3;
      let pts = null;
      if (flags === 2) {
        const q = body + 3;
        const hi = BigInt((buf[q] >> 1) & 7);
        const mid = BigInt((buf[q + 1] << 7) | (buf[q + 2] >> 1));
        const lo = BigInt((buf[q + 3] << 7) | (buf[q + 4] >> 1));
        pts = Number((hi << 30n) | (mid << 15n) | lo);
      }
      const subId = buf[body + 3 + hdl];
      const payload = buf.subarray(body + 4 + hdl, end);
      pos = end;
      return { pts, subId, payload };
    }
    return null;
  }

  let h = FNV_OFFSET;
  let subCount = 0;
  let totalPixels = 0;

  while (true) {
    const first = nextPes();
    if (first === null) break;
    if (first.err || first.pts === null || first.payload.length < 2) return REJECTED;
    const wanted = first.payload.readUInt16BE(0);
    const chunks = [first.payload];
    let len = first.payload.length;
    while (len < wanted) {
      const nxt = nextPes();
      if (!nxt || nxt.err) return REJECTED;
      if (nxt.subId !== first.subId) continue;
      chunks.push(nxt.payload);
      len += nxt.payload.length;
    }
    const spu = Buffer.concat(chunks).subarray(0, wanted);
    const dcsqStart = spu.readUInt16BE(2);

    let startDelay = null, stopDelay = null, forced = false;
    let x1 = 0, y1 = 0, x2 = 0, y2 = 0;
    let pal = null, alp = null, topOff = 0, botOff = 0;

    let ctrl = dcsqStart;
    while (true) {
      const date = spu.readUInt16BE(ctrl);
      const next = spu.readUInt16BE(ctrl + 2);
      let c = ctrl + 4;
      while (c < wanted) {
        const cmd = spu[c++];
        if (cmd === 0xff) break;
        if (cmd === 0x00) forced = true;
        else if (cmd === 0x01) { if (startDelay === null) startDelay = date; }
        else if (cmd === 0x02) { if (stopDelay === null) stopDelay = date; }
        else if (cmd === 0x03) {
          const a = spu[c++], b = spu[c++];
          if (!pal) pal = [a >> 4, a & 0xf, b >> 4, b & 0xf];
        } else if (cmd === 0x04) {
          const a = spu[c++], b = spu[c++];
          if (!alp) alp = [a >> 4, a & 0xf, b >> 4, b & 0xf];
        } else if (cmd === 0x05) {
          const b0 = spu[c++], b1 = spu[c++], b2 = spu[c++], b3 = spu[c++], b4 = spu[c++], b5 = spu[c++];
          x1 = (b0 << 4) | (b1 >> 4);
          x2 = ((b1 & 0xf) << 8) | b2;
          y1 = (b3 << 4) | (b4 >> 4);
          y2 = ((b4 & 0xf) << 8) | b5;
        } else if (cmd === 0x06) {
          topOff = spu.readUInt16BE(c);
          botOff = spu.readUInt16BE(c + 2);
          c += 4;
        } else {
          return REJECTED;
        }
      }
      if (next === ctrl) break;
      ctrl = next;
    }

    const width = x2 - x1 + 1;
    const height = y2 - y1 + 1;
    const startMs = Math.round((first.pts / 90000 + startDelay / 100) * 1000);
    const endMs = Math.round((first.pts / 90000 + stopDelay / 100) * 1000);

    // Decode RLE
    const rleEnd = Math.min(dcsqStart + 2, wanted);
    const fields = [spu.subarray(topOff, rleEnd), spu.subarray(botOff, rleEnd)];
    const fOff = [0, 0];
    const img = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      const odd = y & 1;
      const f = fields[odd];
      let nib = fOff[odd] * 2;
      const getNib = () => {
        const byte = f[nib >> 1];
        const v = (nib & 1) === 0 ? (byte >> 4) : (byte & 0x0f);
        nib++;
        return v;
      };
      let x = 0;
      while (x < width) {
        const n0 = getNib();
        let cnt, col;
        if (n0 >= 4) { cnt = n0 >> 2; col = n0 & 3; }
        else if (n0 !== 0) { const v = (n0 << 4) | getNib(); cnt = v >> 2; col = v & 3; }
        else {
          const n1 = getNib(), n2 = getNib();
          if (n1 >= 4) { const v = (n1 << 4) | n2; cnt = v >> 2; col = v & 3; }
          else {
            const n3 = getNib();
            const v = (n1 << 8) | (n2 << 4) | n3;
            const rc = v >> 2;
            col = v & 3;
            cnt = rc === 0 ? width - x : rc;
          }
        }
        img.fill(col, y * width + x, y * width + x + cnt);
        x += cnt;
      }
      if ((nib & 1) !== 0) nib++;
      fOff[odd] = nib >> 1;
    }

    h = mix64(h, subCount);
    h = mix64(h, startMs);
    h = mix64(h, endMs);
    h = mix64(h, x1);
    h = mix64(h, y1);
    h = mix64(h, x2);
    h = mix64(h, y2);
    h = mix64(h, forced ? 1 : 0);
    h = mix64(h, pal[0]); h = mix64(h, pal[1]); h = mix64(h, pal[2]); h = mix64(h, pal[3]);
    h = mix64(h, alp[0]); h = mix64(h, alp[1]); h = mix64(h, alp[2]); h = mix64(h, alp[3]);
    for (let k = 0; k < img.length; k++) {
      h = mix64(h, img[k]);
    }
    totalPixels += img.length;
    subCount++;
  }

  if (subCount === 0) return REJECTED;
  h = mix64(h, subCount);
  h = mix64(h, totalPixels);
  return h === REJECTED ? (h ^ 1n) : h;
}

const res = generateFixture();
fs.writeFileSync(OUT_PATH, res.buf);
const sha1 = crypto.createHash("sha256").update(res.buf).digest("hex");
const res2 = generateFixture();
const sha2 = crypto.createHash("sha256").update(res2.buf).digest("hex");
if (sha1 !== sha2) {
  throw new Error(`Non-deterministic fixture! ${sha1} != ${sha2}`);
}
const cs = oracleDecodeAndHash(res.buf);
if (cs === REJECTED) {
  throw new Error("Oracle rejected generated fixture!");
}

console.log(`fixture:       ${OUT_PATH}`);
console.log(`size:          ${res.buf.length} bytes (${(res.buf.length / 1024).toFixed(2)} KiB, ${res.sectorCount} x 2048B DVD sectors)`);
console.log(`sha256 (2x):   ${sha1}`);
console.log(`subtitles:     ${res.numSubs} (multi-PES: ${res.multiPesCount}, max SPU: ${res.maxSpuBytes} B, max pixels: ${res.maxPixels})`);
console.log(`total_pixels:  ${res.totalPixels}`);
console.log(`checksum_hex:  0x${cs.toString(16).padStart(16, "0")}`);
console.log(`checksum_dec:  ${cs.toString(10)}`);
