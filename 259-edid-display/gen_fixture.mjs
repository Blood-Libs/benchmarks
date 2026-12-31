#!/usr/bin/env node
// Deterministic generator + independent JS wire oracle for _bench/259-edid-display/fixture.bin
// Generates 1,800 valid 128-byte VESA E-EDID 1.3 / 1.4 Base Blocks (230,400 bytes = 225.00 KiB).

import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const BLOCK_COUNT = 1800;
const BLOCK_LEN = 128;

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

// Exact CP437 forward table matching VESA EDID & emersion/rust-edid
const CP437_FORWARD = [
  0x0000,0x263a,0x263b,0x2665,0x2666,0x2663,0x2660,0x2022,0x25d8,0x25cb,0x25d9,0x2642,0x2640,0x266a,0x266b,0x263c,
  0x25ba,0x25c4,0x2195,0x203c,0x00b6,0x00a7,0x25ac,0x21a8,0x2191,0x2193,0x2192,0x2190,0x221f,0x2194,0x25b2,0x25bc,
  0x0020,0x0021,0x0022,0x0023,0x0024,0x0025,0x0026,0x0027,0x0028,0x0029,0x002a,0x002b,0x002c,0x002d,0x002e,0x002f,
  0x0030,0x0031,0x0032,0x0033,0x0034,0x0035,0x0036,0x0037,0x0038,0x0039,0x003a,0x003b,0x003c,0x003d,0x003e,0x003f,
  0x0040,0x0041,0x0042,0x0043,0x0044,0x0045,0x0046,0x0047,0x0048,0x0049,0x004a,0x004b,0x004c,0x004d,0x004e,0x004f,
  0x0050,0x0051,0x0052,0x0053,0x0054,0x0055,0x0056,0x0057,0x0058,0x0059,0x005a,0x005b,0x005c,0x005d,0x005e,0x005f,
  0x0060,0x0061,0x0062,0x0063,0x0064,0x0065,0x0066,0x0067,0x0068,0x0069,0x006a,0x006b,0x006c,0x006d,0x006e,0x006f,
  0x0070,0x0071,0x0072,0x0073,0x0074,0x0075,0x0076,0x0077,0x0078,0x0079,0x007a,0x007b,0x007c,0x007d,0x007e,0x2302,
  0x00c7,0x00fc,0x00e9,0x00e2,0x00e4,0x00e0,0x00e5,0x00e7,0x00ea,0x00eb,0x00e8,0x00ef,0x00ee,0x00ec,0x00c4,0x00c5,
  0x00c9,0x00e6,0x00c6,0x00f4,0x00f6,0x00f2,0x00fb,0x00f9,0x00ff,0x00d6,0x00dc,0x00a2,0x00a3,0x00a5,0x20a7,0x0192,
  0x00e1,0x00ed,0x00f3,0x00fa,0x00f1,0x00d1,0x00aa,0x00ba,0x00bf,0x2310,0x00ac,0x00bd,0x00bc,0x00a1,0x00ab,0x00bb,
  0x2591,0x2592,0x2593,0x2502,0x2524,0x2561,0x2562,0x2556,0x2555,0x2563,0x2551,0x2557,0x255d,0x255c,0x255b,0x2510,
  0x2514,0x2534,0x252c,0x251c,0x2500,0x253c,0x255e,0x255f,0x255a,0x2554,0x2569,0x2566,0x2560,0x2550,0x256c,0x2567,
  0x2568,0x2564,0x2565,0x2559,0x2558,0x2552,0x2553,0x256b,0x256a,0x2518,0x250c,0x2588,0x2584,0x258c,0x2590,0x2580,
  0x03b1,0x00df,0x0393,0x03c0,0x03a3,0x03c3,0x00b5,0x03c4,0x03a6,0x0398,0x03a9,0x03b4,0x221e,0x03c6,0x03b5,0x2229,
  0x2261,0x00b1,0x2265,0x2264,0x2320,0x2321,0x00f7,0x2248,0x00b0,0x2219,0x00b7,0x221a,0x207f,0x00b2,0x25a0,0x00a0,
];

function encodePnp(code) {
  const c0 = code.charCodeAt(0) - 0x40;
  const c1 = code.charCodeAt(1) - 0x40;
  const c2 = code.charCodeAt(2) - 0x40;
  return ((c0 & 0x1f) << 10) | ((c1 & 0x1f) << 5) | (c2 & 0x1f);
}

function writeChromaticity(buf, at, c) {
  buf[at] = ((c.rx & 3) << 6) | ((c.ry & 3) << 4) | ((c.gx & 3) << 2) | (c.gy & 3);
  buf[at + 1] = ((c.bx & 3) << 6) | ((c.by & 3) << 4) | ((c.wx & 3) << 2) | (c.wy & 3);
  buf[at + 2] = c.rx >> 2;
  buf[at + 3] = c.ry >> 2;
  buf[at + 4] = c.gx >> 2;
  buf[at + 5] = c.gy >> 2;
  buf[at + 6] = c.bx >> 2;
  buf[at + 7] = c.by >> 2;
  buf[at + 8] = c.wx >> 2;
  buf[at + 9] = c.wy >> 2;
}

function writeDtd(buf, at, d) {
  buf[at] = d.pclk10k & 0xff;
  buf[at + 1] = (d.pclk10k >> 8) & 0xff;
  buf[at + 2] = d.ha & 0xff;
  buf[at + 3] = d.hb & 0xff;
  buf[at + 4] = (((d.ha >> 8) & 0xf) << 4) | ((d.hb >> 8) & 0xf);
  buf[at + 5] = d.va & 0xff;
  buf[at + 6] = d.vb & 0xff;
  buf[at + 7] = (((d.va >> 8) & 0xf) << 4) | ((d.vb >> 8) & 0xf);
  buf[at + 8] = d.hfp & 0xff;
  buf[at + 9] = d.hsw & 0xff;
  buf[at + 10] = ((d.vfp & 0xf) << 4) | (d.vsw & 0xf);
  buf[at + 11] = (((d.hfp >> 8) & 3) << 6) | (((d.hsw >> 8) & 3) << 4) | (((d.vfp >> 4) & 3) << 2) | ((d.vsw >> 4) & 3);
  buf[at + 12] = d.hmm & 0xff;
  buf[at + 13] = d.vmm & 0xff;
  buf[at + 14] = (((d.hmm >> 8) & 0xf) << 4) | ((d.vmm >> 8) & 0xf);
  buf[at + 15] = d.hborder || 0;
  buf[at + 16] = d.vborder || 0;
  buf[at + 17] = d.flags;
}

function writeTextDesc(buf, at, tag, bytes) {
  buf[at] = 0; buf[at + 1] = 0; buf[at + 2] = 0; buf[at + 3] = tag; buf[at + 4] = 0;
  for (let i = 0; i < 13; i++) {
    if (i < bytes.length) buf[at + 5 + i] = bytes[i];
    else if (i === bytes.length) buf[at + 5 + i] = 0x0a;
    else buf[at + 5 + i] = 0x20;
  }
}

function asciiBytes(s) {
  return Array.from(s, (ch) => ch.charCodeAt(0) & 0xff);
}

function writeRangeLimits(buf, at, minV, maxV, minH, maxH, maxPclk10M) {
  buf[at] = 0; buf[at + 1] = 0; buf[at + 2] = 0; buf[at + 3] = 0xfd; buf[at + 4] = 0;
  buf[at + 5] = minV; buf[at + 6] = maxV; buf[at + 7] = minH; buf[at + 8] = maxH;
  buf[at + 9] = maxPclk10M; buf[at + 10] = 0x00; buf[at + 11] = 0x0a;
  for (let i = 12; i < 18; i++) buf[at + i] = 0x20;
}

function writeDummy(buf, at) {
  buf.fill(0, at, at + 18);
  buf[at + 3] = 0x10;
}

function writeTagPayload(buf, at, tag, payload13) {
  buf[at] = 0; buf[at + 1] = 0; buf[at + 2] = 0; buf[at + 3] = tag; buf[at + 4] = 0;
  for (let i = 0; i < 13; i++) buf[at + 5 + i] = payload13[i] || 0;
}

function writeStdTiming(buf, at, hActive, aspectCode, hz) {
  if (!hActive) { buf[at] = 1; buf[at + 1] = 1; return; }
  buf[at] = ((hActive / 8) - 31) & 0xff;
  buf[at + 1] = ((aspectCode & 3) << 6) | ((hz - 60) & 0x3f);
}

// Reusable realistic display timings (all vfp/vsw < 16 -> exact bit parity with emersion/rust-edid)
const DTD_4K60     = { pclk10k: 53325, ha: 3840, hb: 160, va: 2160, vb: 62, hfp: 48, hsw: 32, vfp: 3, vsw: 5, hmm: 697, vmm: 392, flags: 0x1e };
const DTD_1440P144 = { pclk10k: 58600, ha: 2560, hb: 80,  va: 1440, vb: 73, hfp: 24, hsw: 32, vfp: 3, vsw: 5, hmm: 597, vmm: 336, flags: 0x1e };
const DTD_1440P60  = { pclk10k: 24150, ha: 2560, hb: 160, va: 1440, vb: 41, hfp: 48, hsw: 32, vfp: 3, vsw: 5, hmm: 597, vmm: 336, flags: 0x1e };
const DTD_1080P240 = { pclk10k: 57108, ha: 1920, hb: 160, va: 1080, vb: 64, hfp: 48, hsw: 32, vfp: 3, vsw: 5, hmm: 544, vmm: 303, flags: 0x1a };
const DTD_1080P120 = { pclk10k: 28550, ha: 1920, hb: 160, va: 1080, vb: 64, hfp: 48, hsw: 32, vfp: 3, vsw: 5, hmm: 544, vmm: 303, flags: 0x1e };
const DTD_1080P75  = { pclk10k: 17450, ha: 1920, hb: 160, va: 1080, vb: 39, hfp: 48, hsw: 32, vfp: 3, vsw: 5, hmm: 509, vmm: 286, flags: 0x1e };
const DTD_1080P60  = { pclk10k: 14850, ha: 1920, hb: 280, va: 1080, vb: 45, hfp: 88, hsw: 44, vfp: 4, vsw: 5, hmm: 527, vmm: 296, flags: 0x1e };
const DTD_5K2K_T   = { pclk10k: 36000, ha: 2560, hb: 160, va: 2160, vb: 62, hfp: 48, hsw: 32, vfp: 3, vsw: 5, hmm: 465, vmm: 392, flags: 0x1e };
const DTD_UW4K60   = { pclk10k: 39925, ha: 3840, hb: 160, va: 1600, vb: 64, hfp: 48, hsw: 32, vfp: 3, vsw: 10, hmm: 880, vmm: 367, flags: 0x1e };
const DTD_UWQHD120 = { pclk10k: 64584, ha: 3440, hb: 160, va: 1440, vb: 55, hfp: 48, hsw: 32, vfp: 3, vsw: 10, hmm: 797, vmm: 334, flags: 0x1e };
const DTD_UW1080   = { pclk10k: 18558, ha: 2560, hb: 160, va: 1080, vb: 57, hfp: 48, hsw: 32, vfp: 3, vsw: 10, hmm: 797, vmm: 334, flags: 0x1e };
const DTD_EDP1080  = { pclk10k: 13850, ha: 1920, hb: 160, va: 1080, vb: 31, hfp: 48, hsw: 32, vfp: 3, vsw: 5, hmm: 294, vmm: 165, flags: 0x18 };
const DTD_3K_RET   = { pclk10k: 33775, ha: 2880, hb: 160, va: 1800, vb: 52, hfp: 48, hsw: 32, vfp: 3, vsw: 6, hmm: 331, vmm: 207, flags: 0x1a };
const DTD_1440X900 = { pclk10k: 10650, ha: 1440, hb: 464, va: 900,  vb: 34, hfp: 80, hsw: 152, vfp: 3, vsw: 6, hmm: 331, vmm: 207, flags: 0x1c };
const DTD_VGA1680  = { pclk10k: 14625, ha: 1680, hb: 560, va: 1050, vb: 39, hfp: 104, hsw: 176, vfp: 3, vsw: 6, hmm: 474, vmm: 296, flags: 0x1c };
const DTD_2560X1600= { pclk10k: 26850, ha: 2560, hb: 160, va: 1600, vb: 46, hfp: 48, hsw: 32, vfp: 3, vsw: 6, hmm: 641, vmm: 401, flags: 0x1e };

const CHROM_SRGB = { rx: 655, ry: 338, gx: 307, gy: 614, bx: 154, by: 61, wx: 320, wy: 337 };
const CHROM_P3   = { rx: 696, ry: 328, gx: 271, gy: 707, bx: 154, by: 61, wx: 320, wy: 337 };
const CHROM_VGA  = { rx: 659, ry: 341, gx: 293, gy: 617, bx: 156, by: 81, wx: 320, wy: 336 };

function buildEdidBlock(idx) {
  const b = Buffer.alloc(BLOCK_LEN, 0);
  // Fixed header
  b[0] = 0x00; b[1] = 0xff; b[2] = 0xff; b[3] = 0xff;
  b[4] = 0xff; b[5] = 0xff; b[6] = 0xff; b[7] = 0x00;

  const profile = idx % 12;
  const tagNum = String(idx).padStart(4, '0');
  const serial = (0x10000000 + idx * 7919) >>> 0;
  const week = (idx % 52) + 1;
  const yearOff = 24 + (idx % 13); // 2014..2026

  let vendor = 'DEL';
  let prod = (0x1000 + idx) & 0xffff;
  let ver = 1;
  let rev = 4;
  let vin = 0xa5; // Digital 8-bit DP
  let wCm = 60, hCm = 34, gamma = 120, feat = 0x0e;
  let chrom = CHROM_SRGB;
  let est = [0xbf, 0xef, 0x80];
  let stds = [
    [1920, 3, 60], [1680, 0, 60], [1600, 1, 60], [1280, 2, 60],
    [1280, 0, 60], [1152, 1, 75], [0, 0, 0], [0, 0, 0],
  ];

  switch (profile) {
    case 0: // 4K 60Hz Dell Pro
      vendor = 'DEL'; vin = 0xb5; wCm = 70; hCm = 39; feat = 0xee; chrom = CHROM_P3;
      writeDtd(b, 54, DTD_4K60);
      writeDtd(b, 72, DTD_1080P60);
      writeTextDesc(b, 90, 0xfc, asciiBytes(`U2723QE-${tagNum}`));
      writeTextDesc(b, 108, 0xff, asciiBytes(`DL4K${tagNum}A9`));
      break;
    case 1: // 1440p 144Hz ASUS Gaming
      vendor = 'AUS'; vin = 0xa5; wCm = 60; hCm = 34; feat = 0x2e; chrom = CHROM_P3;
      writeDtd(b, 54, DTD_1440P144);
      writeRangeLimits(b, 72, 48, 144, 30, 250, 60);
      writeTextDesc(b, 90, 0xfc, asciiBytes(`PG279QM-${tagNum}`));
      writeTextDesc(b, 108, 0xff, asciiBytes(`ASQG${tagNum}B1`));
      break;
    case 2: // 1080p 240Hz BenQ Esports
      vendor = 'BNQ'; vin = 0xa5; wCm = 54; hCm = 30; feat = 0x0e;
      writeDtd(b, 54, DTD_1080P240);
      writeDtd(b, 72, DTD_1080P120);
      writeRangeLimits(b, 90, 48, 240, 30, 255, 62);
      writeTextDesc(b, 108, 0xfc, asciiBytes(`XL2546K-${tagNum}`));
      break;
    case 3: // 5K2K Dual-Tile Ultrawide LG
      vendor = 'LGD'; vin = 0xb5; wCm = 93; hCm = 39; feat = 0xee; chrom = CHROM_P3;
      writeDtd(b, 54, DTD_5K2K_T);
      writeDtd(b, 72, DTD_UW4K60);
      writeTextDesc(b, 90, 0xfc, asciiBytes(`40WP95C-${tagNum}`));
      writeTextDesc(b, 108, 0xfe, asciiBytes(`5K2K-TILE${tagNum.slice(2)}`));
      break;
    case 4: // UWQHD 120Hz Samsung Odyssey
      vendor = 'SAM'; vin = 0xb2; wCm = 80; hCm = 33; feat = 0xaa; chrom = CHROM_P3;
      writeDtd(b, 54, DTD_UWQHD120);
      writeDtd(b, 72, DTD_UW1080);
      writeTextDesc(b, 90, 0xfc, asciiBytes(`ODYSSEY-${tagNum}`));
      writeTextDesc(b, 108, 0xff, asciiBytes(`SMUW${tagNum}C3`));
      break;
    case 5: // Laptop eDP 1080p Sharp (exercises CP437 0x80 -> 'Ç', Dummy, ManufacturerDefined)
      vendor = 'SHP'; vin = 0xa5; wCm = 29; hCm = 17; feat = 0x0e; est = [0, 0, 0]; stds = [[0,0,0],[0,0,0],[0,0,0],[0,0,0],[0,0,0],[0,0,0],[0,0,0],[0,0,0]];
      writeDtd(b, 54, DTD_EDP1080);
      writeDummy(b, 72);
      writeTextDesc(b, 90, 0xfe, [0x4c, 0x51, 0x31, 0x33, 0x33, 0x80, 0x4d, 0x31, 0x2d, ...asciiBytes(tagNum)]);
      writeTagPayload(b, 108, 0x00, [2, 65, 3, 40, idx & 0xff, 18, 0, 0, 11, 1, 10, 32, 32]);
      break;
    case 6: // Laptop eDP 3K Retina Apple
      vendor = 'APP'; vin = 0xb5; wCm = 33; hCm = 21; feat = 0x02; chrom = CHROM_P3; est = [0, 0, 0];
      writeDtd(b, 54, DTD_3K_RET);
      writeDtd(b, 72, DTD_1440X900);
      writeTextDesc(b, 90, 0xfc, asciiBytes(`ColorLCD-${tagNum}`));
      writeDummy(b, 108);
      break;
    case 7: // HDMI 4K OLED TV (EDID 1.3)
      vendor = 'LGD'; rev = 3; vin = 0x80; wCm = 107; hCm = 60; feat = 0xea; chrom = CHROM_P3;
      writeDtd(b, 54, DTD_4K60);
      writeDtd(b, 72, DTD_1080P60);
      writeRangeLimits(b, 90, 40, 120, 30, 135, 60);
      writeTextDesc(b, 108, 0xfc, asciiBytes(`OLED48C4-${tagNum}`));
      break;
    case 8: // Analog VGA Workstation (EDID 1.3)
      vendor = 'SAM'; rev = 3; vin = 0x0e; wCm = 47; hCm = 30; feat = 0x2a; chrom = CHROM_VGA;
      writeDtd(b, 54, DTD_VGA1680);
      writeRangeLimits(b, 72, 56, 75, 30, 81, 17);
      writeTextDesc(b, 90, 0xfc, asciiBytes(`SyncMst-${tagNum}`));
      writeTextDesc(b, 108, 0xff, asciiBytes(`HS3P${tagNum}V8`));
      break;
    case 9: // Enterprise Lenovo QHD
      vendor = 'LEN'; vin = 0xa2; wCm = 60; hCm = 34; feat = 0xea;
      writeDtd(b, 54, DTD_1440P60);
      writeRangeLimits(b, 72, 48, 75, 30, 114, 30);
      writeTextDesc(b, 90, 0xfc, asciiBytes(`P27h-30-${tagNum}`));
      writeTextDesc(b, 108, 0xfe, asciiBytes(`THINKVIS-${tagNum}`));
      break;
    case 10: // Acer HDMI 1080p75 (EDID 1.3)
      vendor = 'ACR'; rev = 3; vin = 0x80; wCm = 51; hCm = 29; feat = 0xea;
      writeDtd(b, 54, DTD_1080P75);
      writeRangeLimits(b, 72, 55, 75, 30, 85, 18);
      writeTextDesc(b, 90, 0xfc, asciiBytes(`G236HL-${tagNum}`));
      writeTextDesc(b, 108, 0xff, asciiBytes(`LVNE${tagNum}A0`));
      break;
    case 11: // EIZO Studio Reference (WhitePoint + ColorManagement + ProductName)
      vendor = 'EIZ'; vin = 0xb5; wCm = 64; hCm = 40; feat = 0xee; chrom = CHROM_P3;
      writeDtd(b, 54, DTD_2560X1600);
      writeTagPayload(b, 72, 0xfb, [1, 0x05, 0x50, 0x54, 120, 2, 0x0a, 0x48, 0x4c, 100, 0x0a, 0x20, 0x20]);
      writeTagPayload(b, 90, 0xf9, [3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      writeTextDesc(b, 108, 0xfc, asciiBytes(`CG2700X-${tagNum}`));
      break;
  }

  const pnp = encodePnp(vendor);
  b[8] = (pnp >> 8) & 0xff;
  b[9] = pnp & 0xff;
  b.writeUInt16LE(prod, 10);
  b.writeUInt32LE(serial, 12);
  b[16] = week;
  b[17] = yearOff;
  b[18] = ver;
  b[19] = rev;
  b[20] = vin;
  b[21] = wCm;
  b[22] = hCm;
  b[23] = gamma;
  b[24] = feat;
  writeChromaticity(b, 25, chrom);
  b[35] = est[0]; b[36] = est[1]; b[37] = est[2];
  for (let s = 0; s < 8; s++) {
    const entry = stds[s] || [0, 0, 0];
    writeStdTiming(b, 38 + s * 2, entry[0], entry[1], entry[2]);
  }
  b[126] = 0; // extension_count = 0 (concatenated base blocks)
  let sum = 0;
  for (let i = 0; i < 127; i++) sum = (sum + b[i]) & 0xff;
  b[127] = (256 - sum) & 0xff;
  return b;
}

// Independent JS Wire Oracle matching Blood `kernel.blood` & Rust `kernel.rs` bit-for-bit
function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, arr) {
  for (let i = 0; i < arr.length; i++) {
    h = ((h ^ BigInt(arr[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function foldStr(h, utf8Buf) {
  return foldBytes(mix(h, utf8Buf.length), utf8Buf);
}
function decodeDescriptorTextUtf8(slice13) {
  let s = '';
  for (let i = 0; i < 13; i++) {
    if (slice13[i] !== 0x0a) s += String.fromCharCode(CP437_FORWARD[slice13[i]]);
  }
  return Buffer.from(s.trim(), 'utf8');
}

function oracleOneCall(data) {
  if (data.length < 128 || (data.length % 128) !== 0) return REJECTED;
  const blocks = data.length / 128;
  let h = FNV_OFFSET;
  h = mix(h, blocks);

  for (let bi = 0; bi < blocks; bi++) {
    const off = bi * 128;
    const blk = data.subarray(off, off + 128);
    // Validate header + checksum
    if (blk[0] !== 0 || blk[1] !== 0xff || blk[2] !== 0xff || blk[3] !== 0xff ||
        blk[4] !== 0xff || blk[5] !== 0xff || blk[6] !== 0xff || blk[7] !== 0) return REJECTED;
    let sum = 0;
    for (let i = 0; i < 128; i++) sum = (sum + blk[i]) & 0xff;
    if (sum !== 0) return REJECTED;

    // Header
    const mBe = blk.readUInt16BE(8);
    const v0 = ((mBe >> 10) & 0x1f) + 0x40;
    const v1 = ((mBe >> 5) & 0x1f) + 0x40;
    const v2 = (mBe & 0x1f) + 0x40;
    h = mix(h, v0);
    h = mix(h, v1);
    h = mix(h, v2);
    h = mix(h, blk.readUInt16LE(10));
    h = mix(h, blk.readUInt32LE(12));
    h = mix(h, blk[16]);
    h = mix(h, blk[17]);
    h = mix(h, blk[18]);
    h = mix(h, blk[19]);

    // Display
    h = mix(h, blk[20]);
    h = mix(h, blk[21]);
    h = mix(h, blk[22]);
    h = mix(h, blk[23]);
    h = mix(h, blk[24]);

    // 4 Descriptors
    for (let d = 0; d < 4; d++) {
      const s = blk.subarray(54 + d * 18, 54 + (d + 1) * 18);
      const pclk10k = s.readUInt16LE(0);
      if (pclk10k !== 0) {
        h = mix(h, 1);
        h = mix(h, pclk10k * 10);
        h = mix(h, s[2] | (((s[4] >> 4) & 0xf) << 8));
        h = mix(h, s[3] | ((s[4] & 0xf) << 8));
        h = mix(h, s[5] | (((s[7] >> 4) & 0xf) << 8));
        h = mix(h, s[6] | ((s[7] & 0xf) << 8));
        h = mix(h, s[8] | (((s[11] >> 6) & 3) << 8));
        h = mix(h, s[9] | (((s[11] >> 4) & 3) << 8));
        h = mix(h, ((s[10] >> 4) & 0xf) | (((s[11] >> 2) & 3) << 4));
        h = mix(h, (s[10] & 0xf) | ((s[11] & 3) << 4));
        h = mix(h, s[12] | (((s[14] >> 4) & 0xf) << 8));
        h = mix(h, s[13] | ((s[14] & 0xf) << 8));
        h = mix(h, s[15]);
        h = mix(h, s[16]);
        h = mix(h, s[17]);
      } else {
        const tag = s[3];
        const payload = s.subarray(5, 18);
        switch (tag) {
          case 0xff: h = foldStr(mix(h, 2), decodeDescriptorTextUtf8(payload)); break;
          case 0xfe: h = foldStr(mix(h, 3), decodeDescriptorTextUtf8(payload)); break;
          case 0xfd: h = mix(h, 4); break;
          case 0xfc: h = foldStr(mix(h, 5), decodeDescriptorTextUtf8(payload)); break;
          case 0xfb: h = mix(h, 6); break;
          case 0xfa: h = mix(h, 7); break;
          case 0xf9: h = mix(h, 8); break;
          case 0xf8: h = mix(h, 9); break;
          case 0xf7: h = mix(h, 10); break;
          case 0x10: h = mix(h, 11); break;
          default:   h = foldBytes(mix(h, 12), payload); break;
        }
      }
    }
  }
  h = mix(h, blocks);
  return h === REJECTED ? (h ^ 1n) : h;
}

const chunks = [];
for (let i = 0; i < BLOCK_COUNT; i++) {
  chunks.push(buildEdidBlock(i));
}
const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash('sha256').update(fixture).digest('hex');
const cs = oracleOneCall(fixture);
console.log(`Generated ${OUT_PATH}`);
console.log(`  blocks:  ${BLOCK_COUNT}`);
console.log(`  bytes:   ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  sha256:  ${sha256}`);
console.log(`  fnv1a:   0x${cs.toString(16).padStart(16, '0')} (${cs.toString(10)})`);
