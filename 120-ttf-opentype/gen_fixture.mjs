#!/usr/bin/env node
// Deterministic fixture generator and independent FNV-1a oracle for 120-ttf-opentype.
// Produces _bench/120-ttf-opentype/fixture.bin with 20 rich, spec-compliant TrueType SFNT fonts
// plus codepoint, kerning, and outline query tables.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic xorshift64* PRNG (no Math.random, no wall clock)
let rngState = 0x9e3779b97f4a7c15n;
function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x &= 0xffff_ffff_ffff_ffffn;
  x ^= (x << 25n) & 0xffff_ffff_ffff_ffffn;
  x ^= x >> 27n;
  rngState = x;
  return (x * 0x2545f4914f6cdd1dn) & 0xffff_ffff_ffff_ffffn;
}
function nextU32() {
  return Number(nextU64() >> 32n);
}
function nextInt(lo, hiInclusive) {
  const span = hiInclusive - lo + 1;
  return lo + (nextU32() % span);
}

// Big-endian byte writer
class Writer {
  constructor() {
    this.chunks = [];
    this.length = 0;
  }
  pushU8(v) {
    const b = Buffer.allocUnsafe(1);
    b[0] = v & 0xff;
    this.chunks.push(b);
    this.length += 1;
  }
  pushI8(v) {
    const b = Buffer.allocUnsafe(1);
    b.writeInt8(v, 0);
    this.chunks.push(b);
    this.length += 1;
  }
  pushU16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(v & 0xffff, 0);
    this.chunks.push(b);
    this.length += 2;
  }
  pushI16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeInt16BE(v, 0);
    this.chunks.push(b);
    this.length += 2;
  }
  pushU32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.chunks.push(b);
    this.length += 4;
  }
  pushI32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32BE(v | 0, 0);
    this.chunks.push(b);
    this.length += 4;
  }
  pushU64Zero() {
    this.chunks.push(Buffer.alloc(8));
    this.length += 8;
  }
  pushBytes(buf) {
    this.chunks.push(buf);
    this.length += buf.length;
  }
  toBuffer() {
    return Buffer.concat(this.chunks, this.length);
  }
}

function tagU32(s) {
  return (
    ((s.charCodeAt(0) << 24) |
      (s.charCodeAt(1) << 16) |
      (s.charCodeAt(2) << 8) |
      s.charCodeAt(3)) >>>
    0
  );
}

function sfntChecksum(buf) {
  let sum = 0;
  const n = buf.length;
  let i = 0;
  while (i + 4 <= n) {
    sum = (sum + buf.readUInt32BE(i)) >>> 0;
    i += 4;
  }
  if (i < n) {
    const b0 = (buf[i] << 24) >>> 0;
    const b1 = i + 1 < n ? buf[i + 1] << 16 : 0;
    const b2 = i + 2 < n ? buf[i + 2] << 8 : 0;
    sum = (sum + ((b0 | b1 | b2) >>> 0)) >>> 0;
  }
  return sum >>> 0;
}

function encodeUtf16Be(str) {
  const w = new Writer();
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (cp <= 0xffff) {
      w.pushU16(cp);
    } else {
      const v = cp - 0x10000;
      w.pushU16(0xd800 + (v >> 10));
      w.pushU16(0xdc00 + (v & 0x3ff));
    }
  }
  return w.toBuffer();
}

// Standard 258 Macintosh names (subset needed for indices we pick in oracle)
const MAC_NAMES = [
  ".notdef", ".null", "nonmarkingreturn", "space", "exclam", "quotedbl", "numbersign", "dollar",
  "percent", "ampersand", "quotesingle", "parenleft", "parenright", "asterisk", "plus", "comma",
  "hyphen", "period", "slash", "zero", "one", "two", "three", "four",
  "five", "six", "seven", "eight", "nine", "colon", "semicolon", "less",
  "equal", "greater", "question", "at", "A", "B", "C", "D",
  "E", "F", "G", "H", "I", "J", "K", "L",
  "M", "N", "O", "P", "Q", "R", "S", "T",
  "U", "V", "W", "X", "Y", "Z", "bracketleft", "backslash",
  "bracketright", "asciicircum", "underscore", "grave", "a", "b", "c", "d",
  "e", "f", "g", "h", "i", "j", "k", "l",
  "m", "n", "o", "p", "q", "r", "s", "t",
  "u", "v", "w", "x", "y", "z", "braceleft", "bar",
  "braceright", "asciitilde", "Adieresis", "Aring", "Ccedilla", "Eacute", "Ntilde", "Odieresis",
];

function encodeSimpleGlyph(contours) {
  // contours: Array<Array<{x, y, onCurve}>>
  const points = [];
  const endPts = [];
  let xMin = 32767, yMin = 32767, xMax = -32768, yMax = -32768;
  for (const contour of contours) {
    for (const pt of contour) {
      points.push(pt);
      if (pt.x < xMin) xMin = pt.x;
      if (pt.y < yMin) yMin = pt.y;
      if (pt.x > xMax) xMax = pt.x;
      if (pt.y > yMax) yMax = pt.y;
    }
    endPts.push(points.length - 1);
  }
  const w = new Writer();
  w.pushI16(contours.length);
  w.pushI16(xMin);
  w.pushI16(yMin);
  w.pushI16(xMax);
  w.pushI16(yMax);
  for (const ep of endPts) w.pushU16(ep);
  w.pushU16(0); // instructionLength

  const flags = [];
  const xBuf = new Writer();
  const yBuf = new Writer();
  let px = 0, py = 0;
  for (const pt of points) {
    const dx = pt.x - px;
    const dy = pt.y - py;
    px = pt.x;
    py = pt.y;
    let f = pt.onCurve ? 0x01 : 0x00;
    if (dx === 0) {
      f |= 0x10;
    } else if (dx >= -255 && dx <= 255) {
      f |= 0x02;
      if (dx > 0) {
        f |= 0x10;
        xBuf.pushU8(dx);
      } else {
        xBuf.pushU8(-dx);
      }
    } else {
      xBuf.pushI16(dx);
    }
    if (dy === 0) {
      f |= 0x20;
    } else if (dy >= -255 && dy <= 255) {
      f |= 0x04;
      if (dy > 0) {
        f |= 0x20;
        yBuf.pushU8(dy);
      } else {
        yBuf.pushU8(-dy);
      }
    } else {
      yBuf.pushI16(dy);
    }
    flags.push(f);
  }

  // Run-length compress identical adjacent flags to exercise repeat flag decoding too!
  const compFlags = new Writer();
  for (let i = 0; i < flags.length; ) {
    const f = flags[i];
    let run = 1;
    while (i + run < flags.length && flags[i + run] === f && run < 200) {
      run++;
    }
    if (run >= 3) {
      compFlags.pushU8(f | 0x08);
      compFlags.pushU8(run - 1);
    } else {
      for (let k = 0; k < run; k++) compFlags.pushU8(f);
    }
    i += run;
  }

  w.pushBytes(compFlags.toBuffer());
  w.pushBytes(xBuf.toBuffer());
  w.pushBytes(yBuf.toBuffer());
  if ((w.length & 1) !== 0) w.pushU8(0);
  return w.toBuffer();
}

function encodeCompositeGlyph(components) {
  // Each component: { gid, dx, dy, a, b, c, d } with a,b,c,d in F2DOT14 (16384 = 1.0)
  const w = new Writer();
  w.pushI16(-1);
  w.pushI16(0);
  w.pushI16(0);
  w.pushI16(800);
  w.pushI16(800);
  for (let i = 0; i < components.length; i++) {
    const comp = components[i];
    const hasMore = i + 1 < components.length;
    const isId = comp.a === 16384 && comp.b === 0 && comp.c === 0 && comp.d === 16384;
    const isScale = !isId && comp.b === 0 && comp.c === 0 && comp.a === comp.d;
    const isXY = !isId && !isScale && comp.b === 0 && comp.c === 0;
    const smallXY = comp.dx >= -128 && comp.dx <= 127 && comp.dy >= -128 && comp.dy <= 127;
    let flags = 0x0002; // ARGS_ARE_XY_VALUES
    if (!smallXY) flags |= 0x0001; // ARG_1_AND_2_ARE_WORDS
    if (hasMore) flags |= 0x0020;
    if (isScale) flags |= 0x0008;
    else if (isXY) flags |= 0x0040;
    else if (!isId) flags |= 0x0080;

    w.pushU16(flags);
    w.pushU16(comp.gid);
    if (smallXY) {
      w.pushI8(comp.dx);
      w.pushI8(comp.dy);
    } else {
      w.pushI16(comp.dx);
      w.pushI16(comp.dy);
    }
    if (isScale) {
      w.pushI16(comp.a);
    } else if (isXY) {
      w.pushI16(comp.a);
      w.pushI16(comp.d);
    } else if (!isId) {
      w.pushI16(comp.a);
      w.pushI16(comp.b);
      w.pushI16(comp.c);
      w.pushI16(comp.d);
    }
  }
  if ((w.length & 1) !== 0) w.pushU8(0);
  return w.toBuffer();
}

function buildSfnt(tablesMap) {
  const entries = Object.entries(tablesMap)
    .map(([tag, data]) => ({ tag, tagNum: tagU32(tag), data }))
    .sort((a, b) => a.tagNum - b.tagNum);

  const n = entries.length;
  let maxPow2 = 1, sel = 0;
  while (maxPow2 <= (n >> 1)) {
    maxPow2 <<= 1;
    sel += 1;
  }
  const searchRange = maxPow2 * 16;
  const rangeShift = n * 16 - searchRange;

  const w = new Writer();
  w.pushU32(0x00010000);
  w.pushU16(n);
  w.pushU16(searchRange);
  w.pushU16(sel);
  w.pushU16(rangeShift);

  let curOffset = 12 + n * 16;
  let headOffset = -1;
  for (const e of entries) {
    let dataForCsum = e.data;
    if (e.tag === "head") {
      headOffset = curOffset;
      dataForCsum = Buffer.from(e.data);
      dataForCsum.writeUInt32BE(0, 8);
    }
    w.pushU32(e.tagNum);
    w.pushU32(sfntChecksum(dataForCsum));
    w.pushU32(curOffset);
    w.pushU32(e.data.length);
    curOffset += (e.data.length + 3) & ~3;
  }
  for (const e of entries) {
    const buf = e.tag === "head" ? Buffer.from(e.data) : e.data;
    if (e.tag === "head") buf.writeUInt32BE(0, 8);
    w.pushBytes(buf);
    while ((w.length & 3) !== 0) w.pushU8(0);
  }
  const full = w.toBuffer();
  if (headOffset >= 0) {
    const adj = (0xb1b0afba - sfntChecksum(full)) >>> 0;
    full.writeUInt32BE(adj, headOffset + 8);
  }
  return full;
}

// Dyadic F2DOT14 values (exact binary fractions: 0, ±0.25, ±0.5, ±0.75, ±1.0)
const EXACT_F214 = [16384, 8192, 12288, 4096, -8192, -16384];

function generateFont(fontIdx) {
  const NUM_GLYPHS = 96;
  const LONG_METRICS = 72;
  const upems = [512, 1000, 1024, 2048];
  const upem = upems[fontIdx % upems.length];
  const longLoca = (fontIdx & 1) === 1;
  const asc = Math.floor(upem * 0.8);
  const desc = -Math.floor(upem * 0.2);
  const lineGap = (fontIdx % 4) * 40;
  const useTypo = (fontIdx % 3) === 0;
  const weights = [100, 200, 300, 400, 500, 600, 700, 800, 900];
  const weight = weights[fontIdx % weights.length];
  const width = 1 + (fontIdx % 9);
  const isBold = weight >= 700;
  const isItalic = (fontIdx % 4) === 1;
  const isOblique = !isItalic && (fontIdx % 5) === 0;
  const isMono = (fontIdx % 3) === 2;
  let fsSelection = 0;
  if (isItalic) fsSelection |= 0x0001;
  if (isBold) fsSelection |= 0x0020;
  if (!isBold && !isItalic && !isOblique) fsSelection |= 0x0040;
  if (useTypo) fsSelection |= 0x0080;
  if (isOblique) fsSelection |= 0x0200;
  const macStyle = (isBold ? 1 : 0) | (isItalic ? 2 : 0);

  // Build 96 glyphs (0=.notdef, 1=space/empty, 2..63=simple multi-contour, 64..95=composite)
  const glyphModels = [];
  const glyphBins = [];

  // gid 0: 2-contour hollow box
  const g0Contours = [
    [
      { x: 40, y: 0, onCurve: true },
      { x: 440, y: 0, onCurve: true },
      { x: 440, y: 680, onCurve: true },
      { x: 40, y: 680, onCurve: true },
    ],
    [
      { x: 100, y: 60, onCurve: true },
      { x: 100, y: 620, onCurve: true },
      { x: 380, y: 620, onCurve: true },
      { x: 380, y: 60, onCurve: true },
    ],
  ];
  glyphModels.push({ kind: "simple", contours: g0Contours });
  glyphBins.push(encodeSimpleGlyph(g0Contours));

  // gid 1: empty glyph (space)
  glyphModels.push({ kind: "empty" });
  glyphBins.push(Buffer.alloc(0));

  // gid 2..63: rich simple glyphs (1..3 contours, straight + quadratic curves + implicit midpoints + all-off-curve)
  for (let gid = 2; gid < 64; gid++) {
    const numContours = 1 + (gid % 3);
    const contours = [];
    for (let c = 0; c < numContours; c++) {
      const nPts = 5 + ((gid + c + fontIdx) % 6); // 5..10 points
      const mode = (gid + c) % 4;
      const pts = [];
      const ox = nextInt(-60, 120) * 2;
      const oy = nextInt(-40, 160) * 2;
      const radX = nextInt(40, 180) * 2;
      const radY = nextInt(60, 220) * 2;
      for (let p = 0; p < nPts; p++) {
        // Use exact integer coordinates in grid
        const x = ox + ((p * 73 + gid * 19 + c * 31 + nextInt(0, 40)) % radX) * 2;
        const y = oy + ((p * 97 + gid * 29 + c * 17 + nextInt(0, 40)) % radY) * 2;
        let onCurve;
        if (mode === 0) onCurve = true; // polygon
        else if (mode === 1) onCurve = (p & 1) === 0; // alternating on/off
        else if (mode === 2) onCurve = false; // all off-curve (implicit midpoints everywhere!)
        else onCurve = (p % 3) === 1; // starts off-curve, consecutive off-curve pairs
        pts.push({ x, y, onCurve });
      }
      contours.push(pts);
    }
    glyphModels.push({ kind: "simple", contours });
    glyphBins.push(encodeSimpleGlyph(contours));
  }

  // gid 64..95: composite glyphs (2..3 components with exact dyadic F2DOT14 transforms, including 2-level nesting!)
  for (let gid = 64; gid < NUM_GLYPHS; gid++) {
    const numComps = 2 + (gid % 2);
    const comps = [];
    for (let k = 0; k < numComps; k++) {
      // Allow gid >= 88 to nest composites from 64..79 for multi-level transform combination
      const childGid =
        gid >= 88 && k === 0
          ? 64 + ((gid + fontIdx) % 16)
          : 2 + ((gid * 5 + k * 13 + fontIdx * 7) % 62);
      const dx = nextInt(-160, 240);
      const dy = nextInt(-100, 200);
      const tKind = (gid + k + fontIdx) % 4;
      let a = 16384, b = 0, c = 0, d = 16384;
      if (tKind === 1) {
        a = EXACT_F214[(gid + k) % 4];
        d = a;
      } else if (tKind === 2) {
        a = EXACT_F214[(gid + k) % 4];
        d = EXACT_F214[(gid + k + 1) % 4];
      } else if (tKind === 3) {
        a = EXACT_F214[(gid + k) % 4];
        b = (k & 1) === 0 ? 4096 : -4096;
        c = (gid & 1) === 0 ? 4096 : 0;
        d = EXACT_F214[(gid + k + 2) % 4];
      }
      comps.push({ gid: childGid, dx, dy, a, b, c, d });
    }
    glyphModels.push({ kind: "composite", components: comps });
    glyphBins.push(encodeCompositeGlyph(comps));
  }

  // Build loca + glyf
  const locaW = new Writer();
  const glyfW = new Writer();
  for (let gid = 0; gid < NUM_GLYPHS; gid++) {
    const off = glyfW.length;
    if (longLoca) locaW.pushU32(off);
    else locaW.pushU16(off >>> 1);
    glyfW.pushBytes(glyphBins[gid]);
    if ((glyfW.length & 1) !== 0) glyfW.pushU8(0);
  }
  if (longLoca) locaW.pushU32(glyfW.length);
  else locaW.pushU16(glyfW.length >>> 1);

  // head (54 bytes)
  const globalBbox = {
    xMin: -120 - (fontIdx % 5) * 10,
    yMin: desc - 20,
    xMax: upem + 120,
    yMax: asc + 40,
  };
  const headW = new Writer();
  headW.pushU32(0x00010000);
  headW.pushU32(0x00010000 + fontIdx * 0x100);
  headW.pushU32(0);
  headW.pushU32(0x5f0f3cf5);
  headW.pushU16(0x000b);
  headW.pushU16(upem);
  headW.pushU64Zero();
  headW.pushU64Zero();
  headW.pushI16(globalBbox.xMin);
  headW.pushI16(globalBbox.yMin);
  headW.pushI16(globalBbox.xMax);
  headW.pushI16(globalBbox.yMax);
  headW.pushU16(macStyle);
  headW.pushU16(8);
  headW.pushI16(2);
  headW.pushI16(longLoca ? 1 : 0);
  headW.pushI16(0);

  // hhea (36 bytes)
  const hheaW = new Writer();
  hheaW.pushU32(0x00010000);
  hheaW.pushI16(asc);
  hheaW.pushI16(desc);
  hheaW.pushI16(lineGap);
  hheaW.pushU16(upem);
  hheaW.pushBytes(Buffer.alloc(22));
  hheaW.pushU16(LONG_METRICS);

  // maxp v1.0 (32 bytes)
  const maxpW = new Writer();
  maxpW.pushU32(0x00010000);
  maxpW.pushU16(NUM_GLYPHS);
  maxpW.pushBytes(Buffer.alloc(26));

  // hmtx (72 long metrics + 24 trailing lsb)
  const hmtxAdv = [];
  const hmtxLsb = [];
  const hmtxW = new Writer();
  for (let gid = 0; gid < LONG_METRICS; gid++) {
    const adv = isMono ? Math.floor(upem * 0.6) : 280 + ((gid * 37 + fontIdx * 53) % 620);
    const lsb = -40 + ((gid * 17 + fontIdx * 23) % 140);
    hmtxAdv.push(adv);
    hmtxLsb.push(lsb);
    hmtxW.pushU16(adv);
    hmtxW.pushI16(lsb);
  }
  const lastAdv = hmtxAdv[LONG_METRICS - 1];
  for (let gid = LONG_METRICS; gid < NUM_GLYPHS; gid++) {
    const lsb = -30 + ((gid * 19 + fontIdx * 11) % 120);
    hmtxAdv.push(lastAdv);
    hmtxLsb.push(lsb);
    hmtxW.pushI16(lsb);
  }

  // OS/2 v4 (96 bytes)
  const typoAsc = asc + 40;
  const typoDesc = desc - 30;
  const typoGap = lineGap + 20;
  const xHeight = Math.floor(upem * 0.52);
  const capHeight = Math.floor(upem * 0.72);
  const os2W = new Writer();
  os2W.pushU16(4);
  os2W.pushI16(540);
  os2W.pushU16(weight);
  os2W.pushU16(width);
  os2W.pushU16(0);
  os2W.pushI16(650); os2W.pushI16(600); os2W.pushI16(0); os2W.pushI16(75);
  os2W.pushI16(650); os2W.pushI16(600); os2W.pushI16(0); os2W.pushI16(350);
  os2W.pushI16(50); os2W.pushI16(300);
  os2W.pushI16(0);
  os2W.pushBytes(Buffer.from([2, 11, isBold ? 8 : 5, isMono ? 9 : 3, 2, 2, 2, isItalic ? 9 : 2, 2, 4]));
  os2W.pushU32(0x80000007);
  os2W.pushU32(0x08000001);
  os2W.pushU32(0x00000001);
  os2W.pushU32(0x00000000);
  os2W.pushBytes(Buffer.from("OTFB"));
  os2W.pushU16(fsSelection);
  os2W.pushU16(0x0020);
  os2W.pushU16(0xffff);
  os2W.pushI16(typoAsc);
  os2W.pushI16(typoDesc);
  os2W.pushI16(typoGap);
  os2W.pushU16(asc);
  os2W.pushU16(Math.abs(desc));
  os2W.pushU32(1);
  os2W.pushU32(0);
  os2W.pushI16(xHeight);
  os2W.pushI16(capHeight);
  os2W.pushU16(0);
  os2W.pushU16(0x0020);
  os2W.pushU16(2);

  // name v0 (6 Windows UTF-16BE records with multilingual characters)
  const families = [
    "NerdSans", "AetherMono", "ZürichSerif", "SãoPauloPro", "東京Gothic",
  ];
  const fam = `${families[fontIdx % families.length]}-${fontIdx}`;
  const subfam = isBold ? (isItalic ? "Bold Italic" : "Bold") : isItalic ? "Italic" : "Regular";
  const nameRecords = [
    { nameId: 0, text: `Copyright (c) 2026 FontBench #${fontIdx}` },
    { nameId: 1, text: fam },
    { nameId: 2, text: subfam },
    { nameId: 4, text: `${fam} ${subfam}` },
    { nameId: 5, text: `Version 1.${fontIdx}` },
    { nameId: 6, text: `FontBench${fontIdx}-${subfam.replace(" ", "")}` },
  ];
  const nameW = new Writer();
  nameW.pushU16(0);
  nameW.pushU16(nameRecords.length);
  nameW.pushU16(6 + nameRecords.length * 12);
  const nameStorage = new Writer();
  for (const nr of nameRecords) {
    const encoded = encodeUtf16Be(nr.text);
    const off = nameStorage.length;
    nameStorage.pushBytes(encoded);
    nameW.pushU16(3); // Windows
    nameW.pushU16(1); // Unicode BMP
    nameW.pushU16(0x0409);
    nameW.pushU16(nr.nameId);
    nameW.pushU16(encoded.length);
    nameW.pushU16(off);
  }
  nameW.pushBytes(nameStorage.toBuffer());

  // post v2.0 (96 glyph names mixing Macintosh standard <96 and custom Pascal strings)
  const postW = new Writer();
  postW.pushU32(0x00020000);
  postW.pushI32(isItalic ? -786432 : 0);
  postW.pushI16(-100);
  postW.pushI16(50);
  postW.pushU32(isMono ? 1 : 0);
  postW.pushU32(0); postW.pushU32(0); postW.pushU32(0); postW.pushU32(0);
  postW.pushU16(NUM_GLYPHS);
  const extraNames = [];
  const glyphNamesModel = [];
  for (let gid = 0; gid < NUM_GLYPHS; gid++) {
    if (gid < 48) {
      const macIdx = gid === 0 ? 0 : gid === 1 ? 3 : 34 + gid;
      postW.pushU16(macIdx);
      glyphNamesModel.push(MAC_NAMES[macIdx]);
    } else {
      const custom = `g_${fontIdx}_${gid}`;
      const extraIdx = extraNames.length;
      extraNames.push(custom);
      postW.pushU16(258 + extraIdx);
      glyphNamesModel.push(custom);
    }
  }
  for (const en of extraNames) {
    const b = Buffer.from(en, "utf8");
    postW.pushU8(b.length);
    postW.pushBytes(b);
  }

  // cmap: Subtable 0 = Windows BMP Format 4 (22 segments, mixing delta & glyphIdArray),
  //       Subtable 1 = Windows Full Repertoire Format 12 (16 groups including supplementary emoji/CJK)
  const bmpMap = new Map();
  const f4Segs = [];
  const addDeltaSeg = (start, end, startGid) => {
    const delta = ((startGid - start) & 0xffff);
    const deltaSigned = delta >= 0x8000 ? delta - 0x10000 : delta;
    f4Segs.push({ start, end, delta: deltaSigned, arrayGids: null });
    for (let cp = start; cp <= end; cp++) {
      bmpMap.set(cp, (cp + deltaSigned) & 0xffff);
    }
  };
  const addArraySeg = (start, gids) => {
    const end = start + gids.length - 1;
    f4Segs.push({ start, end, delta: 0, arrayGids: gids });
    for (let i = 0; i < gids.length; i++) {
      if (gids[i] !== 0) bmpMap.set(start + i, gids[i]);
    }
  };

  addDeltaSeg(0x0020, 0x0020, 1); // space -> gid 1
  addDeltaSeg(0x0030, 0x0039, 2); // '0'..'9' -> 2..11
  addDeltaSeg(0x0041, 0x005a, 12); // 'A'..'Z' -> 12..37
  addDeltaSeg(0x0061, 0x007a, 38); // 'a'..'z' -> 38..63
  // Array-indexed Latin-1 accented range
  addArraySeg(0x00c0, [64, 65, 66, 0, 67, 68, 69, 70]);
  addDeltaSeg(0x00e0, 0x00ef, 64);
  addDeltaSeg(0x0100, 0x010f, 72);
  addDeltaSeg(0x0370, 0x037f, 20);
  addDeltaSeg(0x0391, 0x03a9, 24);
  addDeltaSeg(0x0410, 0x042f, 32);
  addDeltaSeg(0x0430, 0x044f, 48);
  addDeltaSeg(0x2010, 0x201f, 52);
  addArraySeg(0x20a0, [75, 76, 77, 78, 79, 80, 0, 81, 82, 83, 84, 85, 86]); // includes U+20AC Euro!
  addDeltaSeg(0x2190, 0x219f, 68);
  addDeltaSeg(0x2200, 0x220f, 70);
  addDeltaSeg(0x2500, 0x250f, 74);
  addDeltaSeg(0x3041, 0x3050, 76);
  addDeltaSeg(0x30a1, 0x30b0, 78);
  addDeltaSeg(0x4e00, 0x4e1f, 64);
  addDeltaSeg(0x6771, 0x6778, 80); // 東...
  addDeltaSeg(0xfe00, 0xfe07, 84);
  f4Segs.push({ start: 0xffff, end: 0xffff, delta: 1, arrayGids: null });

  const segCount = f4Segs.length;
  let maxPow2 = 1, sel = 0;
  while (maxPow2 <= (segCount >> 1)) { maxPow2 <<= 1; sel++; }
  const glyphIdArray = [];
  const idRangeOffsets = new Array(segCount).fill(0);
  for (let i = 0; i < segCount; i++) {
    if (f4Segs[i].arrayGids !== null) {
      // offset from idRangeOffset[i] to glyphIdArray start + current offset in glyphIdArray
      idRangeOffsets[i] = (segCount - i) * 2 + glyphIdArray.length * 2;
      for (const g of f4Segs[i].arrayGids) glyphIdArray.push(g);
    }
  }
  const f4Len = 16 + segCount * 8 + glyphIdArray.length * 2;
  const f4W = new Writer();
  f4W.pushU16(4);
  f4W.pushU16(f4Len);
  f4W.pushU16(0);
  f4W.pushU16(segCount * 2);
  f4W.pushU16(maxPow2 * 2);
  f4W.pushU16(sel);
  f4W.pushU16(segCount * 2 - maxPow2 * 2);
  for (const s of f4Segs) f4W.pushU16(s.end);
  f4W.pushU16(0);
  for (const s of f4Segs) f4W.pushU16(s.start);
  for (const s of f4Segs) f4W.pushI16(s.delta);
  for (const ro of idRangeOffsets) f4W.pushU16(ro);
  for (const g of glyphIdArray) f4W.pushU16(g);
  const f4Buf = f4W.toBuffer();

  // Format 12 groups (non-overlapping ascending; includes supplementary planes!)
  const f12Groups = [
    { s: 0x0020, e: 0x0020, g: 1 },
    { s: 0x0030, e: 0x0039, g: 2 },
    { s: 0x0041, e: 0x005a, g: 12 },
    { s: 0x0061, e: 0x007a, g: 38 },
    { s: 0x0500, e: 0x050f, g: 66 }, // BMP extra only in Format 12 -> exercises fallback from Format 4 -> Format 12!
    { s: 0x10000, e: 0x1001f, g: 10 },
    { s: 0x10400, e: 0x1041f, g: 22 },
    { s: 0x1d400, e: 0x1d41f, g: 34 },
    { s: 0x1f300, e: 0x1f31f, g: 46 },
    { s: 0x1f400, e: 0x1f41f, g: 58 },
    { s: 0x1f600, e: 0x1f62f, g: 48 },
    { s: 0x1f680, e: 0x1f69f, g: 64 },
    { s: 0x1f900, e: 0x1f91f, g: 60 },
    { s: 0x20000, e: 0x2001f, g: 50 },
    { s: 0x2a700, e: 0x2a71f, g: 62 },
    { s: 0x2f800, e: 0x2f80f, g: 70 },
  ];
  const f12W = new Writer();
  f12W.pushU16(12);
  f12W.pushU16(0);
  f12W.pushU32(16 + f12Groups.length * 12);
  f12W.pushU32(0);
  f12W.pushU32(f12Groups.length);
  for (const gr of f12Groups) {
    f12W.pushU32(gr.s);
    f12W.pushU32(gr.e);
    f12W.pushU32(gr.g);
  }
  const f12Buf = f12W.toBuffer();

  const cmapW = new Writer();
  cmapW.pushU16(0);
  cmapW.pushU16(2);
  cmapW.pushU16(3); cmapW.pushU16(1); cmapW.pushU32(20);
  cmapW.pushU16(3); cmapW.pushU16(10); cmapW.pushU32(20 + f4Buf.length);
  cmapW.pushBytes(f4Buf);
  cmapW.pushBytes(f12Buf);

  // kern v0 Format 0 (180 unique sorted pairs)
  const kernMap = new Map();
  const kernPairs = [];
  for (let p = 0; p < 180; p++) {
    const l = 1 + ((p * 7 + fontIdx * 3) % (NUM_GLYPHS - 1));
    const r = 1 + ((p * 13 + fontIdx * 5 + Math.floor(p / 30)) % (NUM_GLYPHS - 1));
    const key = ((l << 16) | r) >>> 0;
    if (!kernMap.has(key)) {
      const val = -120 + ((p * 29 + fontIdx * 11) % 200);
      kernMap.set(key, val);
      kernPairs.push({ key, l, r, val });
    }
  }
  kernPairs.sort((a, b) => a.key - b.key);
  let kPow2 = 1, kSel = 0;
  while (kPow2 <= (kernPairs.length >> 1)) { kPow2 <<= 1; kSel++; }
  const kSearchRange = kPow2 * 6;
  const kRangeShift = kernPairs.length * 6 - kSearchRange;
  const kSubLen = 14 + kernPairs.length * 6;
  const kernW = new Writer();
  kernW.pushU16(0); // version
  kernW.pushU16(1); // nTables
  kernW.pushU16(0); // subtable version
  kernW.pushU16(kSubLen);
  kernW.pushU8(0);  // format 0
  kernW.pushU8(1);  // horizontal coverage
  kernW.pushU16(kernPairs.length);
  kernW.pushU16(kSearchRange);
  kernW.pushU16(kSel);
  kernW.pushU16(kRangeShift);
  for (const kp of kernPairs) {
    kernW.pushU16(kp.l);
    kernW.pushU16(kp.r);
    kernW.pushI16(kp.val);
  }

  const fontBuf = buildSfnt({
    head: headW.toBuffer(),
    hhea: hheaW.toBuffer(),
    maxp: maxpW.toBuffer(),
    hmtx: hmtxW.toBuffer(),
    "OS/2": os2W.toBuffer(),
    name: nameW.toBuffer(),
    post: postW.toBuffer(),
    cmap: cmapW.toBuffer(),
    loca: locaW.toBuffer(),
    glyf: glyfW.toBuffer(),
    kern: kernW.toBuffer(),
  });

  // Return both binary and model for independent JS oracle verification
  return {
    fontBuf,
    model: {
      upem,
      asc: useTypo ? typoAsc : asc,
      desc: useTypo ? typoDesc : desc,
      lineGap: useTypo ? typoGap : lineGap,
      numGlyphs: NUM_GLYPHS,
      globalBbox,
      weight,
      width,
      isBold,
      isItalic,
      isOblique,
      isMono,
      xHeight,
      capHeight,
      hmtxAdv,
      hmtxLsb,
      bmpMap,
      f12Groups,
      kernMap,
      nameRecords,
      glyphNamesModel,
      glyphModels,
    },
  };
}

// ===========================================================================
// Independent JS Oracle (exact IEEE-754 f32 & FNV-1a parity check)
// ===========================================================================

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffff_ffff_ffff_ffffn;
const f32Buf = new ArrayBuffer(4);
const f32View = new Float32Array(f32Buf);
const u32View = new Uint32Array(f32Buf);

function mix(h, v) {
  return ((h ^ (BigInt(v) & U64_MASK)) * FNV_PRIME) & U64_MASK;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & U64_MASK;
  }
  return h;
}
function f32Bits(v) {
  const f = Math.fround(v);
  if (f === 0) return 0n;
  f32View[0] = f;
  return BigInt(u32View[0]);
}
function f32Mul(a, b) { return Math.fround(Math.fround(a) * Math.fround(b)); }
function f32Add(a, b) { return Math.fround(Math.fround(a) + Math.fround(b)); }
function f32Sub(a, b) { return Math.fround(Math.fround(a) - Math.fround(b)); }
function lerpHalf(a, b) { return f32Add(a, f32Mul(0.5, f32Sub(b, a))); }

function tsIsDefault(ts) {
  return ts.a === 1 && ts.b === 0 && ts.c === 0 && ts.d === 1 && ts.e === 0 && ts.f === 0;
}
function tsCombine(t1, t2) {
  return {
    a: f32Add(f32Mul(t1.a, t2.a), f32Mul(t1.c, t2.b)),
    b: f32Add(f32Mul(t1.b, t2.a), f32Mul(t1.d, t2.b)),
    c: f32Add(f32Mul(t1.a, t2.c), f32Mul(t1.c, t2.d)),
    d: f32Add(f32Mul(t1.b, t2.c), f32Mul(t1.d, t2.d)),
    e: f32Add(f32Add(f32Mul(t1.a, t2.e), f32Mul(t1.c, t2.f)), t1.e),
    f: f32Add(f32Add(f32Mul(t1.b, t2.e), f32Mul(t1.d, t2.f)), t1.f),
  };
}
function tsApply(ts, x, y) {
  return [
    f32Add(f32Add(f32Mul(ts.a, x), f32Mul(ts.c, y)), ts.e),
    f32Add(f32Add(f32Mul(ts.b, x), f32Mul(ts.d, y)), ts.f),
  ];
}

function oracleOutline(glyphModels, gid, ts, state) {
  const gm = glyphModels[gid];
  if (!gm || gm.kind === "empty") return;
  if (gm.kind === "simple") {
    const isDef = tsIsDefault(ts);
    const emitMove = (x0, y0) => {
      const [x, y] = isDef ? [Math.fround(x0), Math.fround(y0)] : tsApply(ts, x0, y0);
      state.extend(x, y);
      state.h = mix(mix(mix(state.h, 1n), f32Bits(x)), f32Bits(y));
    };
    const emitLine = (x0, y0) => {
      const [x, y] = isDef ? [Math.fround(x0), Math.fround(y0)] : tsApply(ts, x0, y0);
      state.extend(x, y);
      state.h = mix(mix(mix(state.h, 2n), f32Bits(x)), f32Bits(y));
    };
    const emitQuad = (x1_0, y1_0, x0, y0) => {
      const [x1, y1] = isDef ? [Math.fround(x1_0), Math.fround(y1_0)] : tsApply(ts, x1_0, y1_0);
      const [x, y] = isDef ? [Math.fround(x0), Math.fround(y0)] : tsApply(ts, x0, y0);
      state.extend(x1, y1);
      state.extend(x, y);
      state.h = mix(mix(mix(mix(mix(state.h, 3n), f32Bits(x1)), f32Bits(y1)), f32Bits(x)), f32Bits(y));
    };
    for (const contour of gm.contours) {
      let firstOn = null, firstOff = null, lastOff = null;
      for (let i = 0; i < contour.length; i++) {
        const p = { x: Math.fround(contour[i].x), y: Math.fround(contour[i].y) };
        const on = contour[i].onCurve;
        if (firstOn === null) {
          if (on) {
            firstOn = p;
            emitMove(p.x, p.y);
          } else if (firstOff !== null) {
            const mid = { x: lerpHalf(firstOff.x, p.x), y: lerpHalf(firstOff.y, p.y) };
            firstOn = mid;
            lastOff = p;
            emitMove(mid.x, mid.y);
          } else {
            firstOff = p;
          }
        } else {
          if (lastOff !== null && on) {
            const c = lastOff;
            lastOff = null;
            emitQuad(c.x, c.y, p.x, p.y);
          } else if (lastOff !== null && !on) {
            const c = lastOff;
            lastOff = p;
            const mid = { x: lerpHalf(c.x, p.x), y: lerpHalf(c.y, p.y) };
            emitQuad(c.x, c.y, mid.x, mid.y);
          } else if (on) {
            emitLine(p.x, p.y);
          } else {
            lastOff = p;
          }
        }
      }
      if (firstOff !== null && lastOff !== null) {
        const c = lastOff;
        lastOff = null;
        const mid = { x: lerpHalf(c.x, firstOff.x), y: lerpHalf(c.y, firstOff.y) };
        emitQuad(c.x, c.y, mid.x, mid.y);
      }
      if (firstOn !== null && firstOff !== null) {
        emitQuad(firstOff.x, firstOff.y, firstOn.x, firstOn.y);
      } else if (firstOn !== null && lastOff !== null) {
        emitQuad(lastOff.x, lastOff.y, firstOn.x, firstOn.y);
      } else if (firstOn !== null) {
        emitLine(firstOn.x, firstOn.y);
      }
      state.h = mix(state.h, 5n);
    }
  } else if (gm.kind === "composite") {
    for (const comp of gm.components) {
      const cts = {
        a: Math.fround(comp.a / 16384),
        b: Math.fround(comp.b / 16384),
        c: Math.fround(comp.c / 16384),
        d: Math.fround(comp.d / 16384),
        e: Math.fround(comp.dx),
        f: Math.fround(comp.dy),
      };
      oracleOutline(glyphModels, comp.gid, tsCombine(ts, cts), state);
    }
  }
}

function oracleLookupGlyph(m, cp) {
  if (cp <= 0xffff && m.bmpMap.has(cp)) return m.bmpMap.get(cp);
  for (const gr of m.f12Groups) {
    if (cp >= gr.s && cp <= gr.e) return gr.g + (cp - gr.s);
  }
  return null;
}

// Generate 20 fonts + query tables
const FONT_COUNT = 20;
const cpQueries = [
  // ASCII hits + misses
  0x20, 0x21, 0x30, 0x35, 0x39, 0x40, 0x41, 0x45, 0x4d, 0x54, 0x5a, 0x5b,
  0x61, 0x65, 0x69, 0x6f, 0x75, 0x7a, 0x7e,
  // Latin-1 array + delta + miss
  0xc0, 0xc1, 0xc2, 0xc3, 0xc4, 0xc7, 0xe0, 0xe5, 0xe9, 0xef, 0xf0,
  // Latin-Ext, Greek, Cyrillic
  0x100, 0x108, 0x10f, 0x110, 0x370, 0x37a, 0x391, 0x39b, 0x3a9, 0x410, 0x41f, 0x42f, 0x430, 0x440, 0x44f, 0x450,
  // Format 12 BMP fallback
  0x500, 0x507, 0x50f, 0x510,
  // Punctuation, Currency (array w/ 0 gap), Arrows, Math, Box, Kana, CJK
  0x2010, 0x2014, 0x201f, 0x20a0, 0x20a6, 0x20ac, 0x20ad, 0x2190, 0x2199, 0x2200, 0x220f,
  0x2500, 0x250c, 0x3041, 0x304a, 0x30a1, 0x30aa, 0x4e00, 0x4e10, 0x4e1f, 0x4e20, 0x6771, 0x6775, 0xfe00, 0xfe07,
  // Supplementary planes (Format 12) + misses
  0x10000, 0x1000f, 0x1001f, 0x10020, 0x10400, 0x10412, 0x1d400, 0x1d415,
  0x1f300, 0x1f310, 0x1f400, 0x1f41a, 0x1f600, 0x1f60a, 0x1f618, 0x1f62f, 0x1f630,
  0x1f680, 0x1f695, 0x1f900, 0x1f918, 0x20000, 0x20015, 0x2a700, 0x2a710, 0x2f800, 0x2f80a, 0x2f810,
];
while (cpQueries.length < 160) {
  const pick = nextInt(0, 4);
  if (pick === 0) cpQueries.push(nextInt(0x0020, 0x007f));
  else if (pick === 1) cpQueries.push(nextInt(0x00c0, 0x045f));
  else if (pick === 2) cpQueries.push(nextInt(0x2000, 0x4e30));
  else if (pick === 3) cpQueries.push(nextInt(0x1f300, 0x1f920));
  else cpQueries.push(nextInt(0x10000, 0x2f820));
}

const kernQueries = [];
for (let i = 0; i < 120; i++) {
  const l = 1 + ((i * 7 + (i % 5) * 3) % 95);
  const r = 1 + ((i * 13 + (i % 7) * 5) % 95);
  kernQueries.push([l, r]);
}

const outlineQueries = [0, 1];
for (let i = 0; i < 26; i++) {
  outlineQueries.push(2 + ((i * 5) % 62));
}
for (let i = 0; i < 12; i++) {
  outlineQueries.push(64 + ((i * 2) % 24));
}
for (let i = 0; i < 8; i++) {
  outlineQueries.push(88 + i);
}

const fonts = [];
for (let fi = 0; fi < FONT_COUNT; fi++) {
  fonts.push(generateFont(fi));
}

// Assemble fixture.bin
const out = new Writer();
out.pushU32(0x54544642); // "TTFB"
out.pushU32(FONT_COUNT);
out.pushU32(cpQueries.length);
out.pushU32(kernQueries.length);
out.pushU32(outlineQueries.length);
for (const cp of cpQueries) out.pushU32(cp);
for (const [l, r] of kernQueries) { out.pushU16(l); out.pushU16(r); }
for (const gid of outlineQueries) out.pushU16(gid);
for (const f of fonts) {
  out.pushU32(f.fontBuf.length);
  out.pushBytes(f.fontBuf);
}

const fixtureBuf = out.toBuffer();
fs.writeFileSync(OUT_PATH, fixtureBuf);

// Compute independent JS oracle checksum
let h = FNV_OFFSET;
h = mix(h, FONT_COUNT);
h = mix(h, cpQueries.length);
h = mix(h, kernQueries.length);
h = mix(h, outlineQueries.length);

for (const { model: m } of fonts) {
  h = mix(h, m.upem);
  h = mix(h, m.asc & 0xffff);
  h = mix(h, m.desc & 0xffff);
  h = mix(h, m.lineGap & 0xffff);
  h = mix(h, m.numGlyphs);
  h = mix(h, m.globalBbox.xMin & 0xffff);
  h = mix(h, m.globalBbox.yMin & 0xffff);
  h = mix(h, m.globalBbox.xMax & 0xffff);
  h = mix(h, m.globalBbox.yMax & 0xffff);
  h = mix(h, m.weight);
  h = mix(h, m.width);
  const fbits = (m.isBold ? 1 : 0) | (m.isItalic ? 2 : 0) | (m.isOblique ? 4 : 0) | (m.isMono ? 8 : 0);
  h = mix(h, fbits);
  h = mix(h, m.xHeight & 0xffff);
  h = mix(h, m.capHeight & 0xffff);

  for (const cp of cpQueries) {
    const gid = oracleLookupGlyph(m, cp);
    if (gid !== null) {
      h = mix(h, gid);
      h = mix(h, m.hmtxAdv[gid]);
      h = mix(h, m.hmtxLsb[gid] & 0xffff);
    } else {
      h = mix(h, 0xdead0001);
    }
  }

  for (const [l, r] of kernQueries) {
    const key = ((l << 16) | r) >>> 0;
    if (m.kernMap.has(key)) {
      h = mix(h, m.kernMap.get(key) & 0xffff);
    } else {
      h = mix(h, 0xdead0002);
    }
  }

  for (const nr of m.nameRecords) {
    h = mix(h, nr.nameId);
    const utf8 = Buffer.from(nr.text, "utf8");
    h = mix(h, utf8.length);
    h = foldBytes(h, utf8);
  }

  for (let s = 0; s < 16; s++) {
    const gid = s * 6;
    const gname = Buffer.from(m.glyphNamesModel[gid], "utf8");
    h = mix(h, gname.length);
    h = foldBytes(h, gname);
  }

  for (const gid of outlineQueries) {
    const st = {
      h,
      hasPt: false,
      xMin: 3.40282347e38,
      yMin: 3.40282347e38,
      xMax: -3.40282347e38,
      yMax: -3.40282347e38,
      extend(x, y) {
        this.hasPt = true;
        if (x < this.xMin) this.xMin = x;
        if (y < this.yMin) this.yMin = y;
        if (x > this.xMax) this.xMax = x;
        if (y > this.yMax) this.yMax = y;
      },
    };
    oracleOutline(m.glyphModels, gid, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, st);
    h = st.h;
    if (st.hasPt) {
      h = mix(h, Math.trunc(st.xMin) & 0xffff);
      h = mix(h, Math.trunc(st.yMin) & 0xffff);
      h = mix(h, Math.trunc(st.xMax) & 0xffff);
      h = mix(h, Math.trunc(st.yMax) & 0xffff);
    } else {
      h = mix(h, 0xdead0005);
    }
  }
}

h = mix(h, FONT_COUNT);

const sha = crypto.createHash("sha256").update(fixtureBuf).digest("hex");
console.log(`Generated ${OUT_PATH}`);
console.log(`Bytes: ${fixtureBuf.length}`);
console.log(`SHA-256: ${sha}`);
console.log(`Oracle FNV-1a hex: 0x${h.toString(16).padStart(16, "0")}`);
console.log(`Oracle FNV-1a dec: ${h.toString(10)}`);
