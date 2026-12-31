#!/usr/bin/env node
// Deterministic Adobe SWF v19 ("FWS" uncompressed) benchmark fixture generator
// + independent wire-level parser & FNV-1a 64-bit parity oracle for 204-swf-flash.
//
// Produces ~220-250 KiB canonical SWF v19 movie containing:
// - FileAttributes, SetBackgroundColor, Metadata (XMP XML), ScriptLimits,
//   ExportAssets, SymbolClass, DefineSceneAndFrameLabelData
// - 48 DefineShape3 / DefineShape4 (solid RGBA, Linear/Radial/Focal gradients,
//   Bitmap fills, LineStyle1 & LineStyle2 with caps/joins/miter/stroke fills,
//   mid-shape NEW_STYLES, and dozens of StraightEdge H/V/diagonal + CurvedEdge records)
// - 12 DefineSprite (multi-frame sub-timelines with PlaceObject2, RemoveObject2,
//   FrameLabel, ShowFrame)
// - 60 main-timeline frames with PlaceObject2 & PlaceObject3 (Matrix, ColorTransform,
//   ratio, instance name, clip_depth, class_name, BlendMode, bitmap cache, visibility,
//   background color, DropShadow/Blur/Glow/Bevel filters), RemoveObject2, FrameLabel,
//   DoAction, DoABC2, ShowFrame, and End.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// ---------------------------------------------------------------------------
// Deterministic xorshift32 PRNG
// ---------------------------------------------------------------------------
let rngState = 0x2045_5746; // " SWF" + 204
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= (x >>> 17) >>> 0;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}
function nextRange(lo, hi) {
  return lo + (nextU32() % (hi - lo + 1));
}

// ---------------------------------------------------------------------------
// Minimal SWF BitWriter & ByteBuffer
// ---------------------------------------------------------------------------
function countUbits(v) {
  v = v >>> 0;
  if (v === 0) return 0;
  return 32 - Math.clz32(v);
}
function countSbits(v) {
  v = v | 0;
  if (v === 0) return 0;
  if (v === -1) return 1;
  if (v < 0) return countUbits((~v) >>> 0) + 1;
  return countUbits(v >>> 0) + 1;
}

class ByteWriter {
  constructor() {
    this.chunks = [];
    this.len = 0;
  }
  pushU8(v) {
    this.chunks.push(Buffer.from([v & 0xff]));
    this.len += 1;
  }
  pushU16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v & 0xffff, 0);
    this.chunks.push(b);
    this.len += 2;
  }
  pushI16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeInt16LE(v, 0);
    this.chunks.push(b);
    this.len += 2;
  }
  pushU32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.chunks.push(b);
    this.len += 4;
  }
  pushI32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32LE(v | 0, 0);
    this.chunks.push(b);
    this.len += 4;
  }
  pushBytes(buf) {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    this.chunks.push(b);
    this.len += b.length;
  }
  pushCstr(s) {
    const b = Buffer.from(s, 'utf8');
    this.pushBytes(b);
    this.pushU8(0);
  }
  pushEncodedU32(v) {
    v = v >>> 0;
    while (true) {
      let b = v & 0x7f;
      v >>>= 7;
      if (v !== 0) b |= 0x80;
      this.pushU8(b);
      if (v === 0) break;
    }
  }
  pushRgb(c) {
    this.pushU8(c.r);
    this.pushU8(c.g);
    this.pushU8(c.b);
  }
  pushRgba(c) {
    this.pushU8(c.r);
    this.pushU8(c.g);
    this.pushU8(c.b);
    this.pushU8(c.a);
  }
  pushTag(code, payloadBuf) {
    const len = payloadBuf.length;
    if (len < 63) {
      this.pushU16((code << 6) | len);
    } else {
      this.pushU16((code << 6) | 0x3f);
      this.pushU32(len);
    }
    if (len > 0) this.pushBytes(payloadBuf);
  }
  toBuffer() {
    return Buffer.concat(this.chunks, this.len);
  }
}

class BitWriter {
  constructor(byteWriter) {
    this.out = byteWriter;
    this.buf = 0n;
    this.bits = 0;
  }
  writeBool(b) {
    this.buf = (this.buf << 1n) | (b ? 1n : 0n);
    this.bits += 1;
    if (this.bits >= 8) {
      this.bits -= 8;
      this.out.pushU8(Number((this.buf >> BigInt(this.bits)) & 0xffn));
    }
  }
  writeUbits(n, val) {
    if (n === 0) return;
    const mask = (1n << BigInt(n)) - 1n;
    this.buf = (this.buf << BigInt(n)) | (BigInt(val >>> 0) & mask);
    this.bits += n;
    while (this.bits >= 8) {
      this.bits -= 8;
      this.out.pushU8(Number((this.buf >> BigInt(this.bits)) & 0xffn));
    }
  }
  writeSbits(n, val) {
    this.writeUbits(n, val >>> 0);
  }
  flush() {
    if (this.bits > 0) {
      const pad = 8 - this.bits;
      this.out.pushU8(Number((this.buf << BigInt(pad)) & 0xffn));
      this.buf = 0n;
      this.bits = 0;
    }
  }
}

function writeRect(w, r) {
  const nb = Math.max(countSbits(r.xMin), countSbits(r.xMax), countSbits(r.yMin), countSbits(r.yMax));
  const bw = new BitWriter(w);
  bw.writeUbits(5, nb);
  bw.writeSbits(nb, r.xMin);
  bw.writeSbits(nb, r.xMax);
  bw.writeSbits(nb, r.yMin);
  bw.writeSbits(nb, r.yMax);
  bw.flush();
}

function writeMatrix(w, m) {
  const bw = new BitWriter(w);
  const hasScale = m.a !== 65536 || m.d !== 65536;
  bw.writeBool(hasScale);
  if (hasScale) {
    const nb = Math.max(countSbits(m.a), countSbits(m.d));
    bw.writeUbits(5, nb);
    bw.writeSbits(nb, m.a);
    bw.writeSbits(nb, m.d);
  }
  const hasRot = m.b !== 0 || m.c !== 0;
  bw.writeBool(hasRot);
  if (hasRot) {
    const nb = Math.max(countSbits(m.b), countSbits(m.c));
    bw.writeUbits(5, nb);
    bw.writeSbits(nb, m.b);
    bw.writeSbits(nb, m.c);
  }
  const tb = Math.max(countSbits(m.tx), countSbits(m.ty));
  bw.writeUbits(5, tb);
  bw.writeSbits(tb, m.tx);
  bw.writeSbits(tb, m.ty);
  bw.flush();
}

function writeCxform(w, ct, hasAlpha) {
  const hasMult = ct.rm !== 256 || ct.gm !== 256 || ct.bm !== 256 || (hasAlpha && ct.am !== 256);
  const hasAdd = ct.ra !== 0 || ct.ga !== 0 || ct.ba !== 0 || (hasAlpha && ct.aa !== 0);
  let nb = 0;
  if (hasMult) {
    nb = Math.max(nb, countSbits(ct.rm), countSbits(ct.gm), countSbits(ct.bm));
    if (hasAlpha) nb = Math.max(nb, countSbits(ct.am));
  }
  if (hasAdd) {
    nb = Math.max(nb, countSbits(ct.ra), countSbits(ct.ga), countSbits(ct.ba));
    if (hasAlpha) nb = Math.max(nb, countSbits(ct.aa));
  }
  const bw = new BitWriter(w);
  bw.writeBool(hasAdd);
  bw.writeBool(hasMult);
  bw.writeUbits(4, nb);
  if (hasMult) {
    bw.writeSbits(nb, ct.rm);
    bw.writeSbits(nb, ct.gm);
    bw.writeSbits(nb, ct.bm);
    if (hasAlpha) bw.writeSbits(nb, ct.am);
  }
  if (hasAdd) {
    bw.writeSbits(nb, ct.ra);
    bw.writeSbits(nb, ct.ga);
    bw.writeSbits(nb, ct.ba);
    if (hasAlpha) bw.writeSbits(nb, ct.aa);
  }
  bw.flush();
}

// ---------------------------------------------------------------------------
// Shape & PlaceObject Generators
// ---------------------------------------------------------------------------
function makeColor(alpha = 255) {
  return {
    r: nextU32() & 0xff,
    g: nextU32() & 0xff,
    b: nextU32() & 0xff,
    a: alpha,
  };
}

function makeMatrix(i) {
  const scaled = (i % 3) !== 0;
  const rotated = (i % 4) === 1 || (i % 4) === 3;
  return {
    a: scaled ? nextRange(32768, 131072) : 65536,
    b: rotated ? nextRange(-24000, 24000) : 0,
    c: rotated ? nextRange(-24000, 24000) : 0,
    d: scaled ? nextRange(32768, 131072) : 65536,
    tx: nextRange(-8000, 24000),
    ty: nextRange(-6000, 18000),
  };
}

function writeFillStyle(w, fs, shapeVer) {
  if (fs.kind === 'color') {
    w.pushU8(0x00);
    if (shapeVer >= 3) w.pushRgba(fs.color); else w.pushRgb(fs.color);
  } else if (fs.kind === 'linear' || fs.kind === 'radial' || fs.kind === 'focal') {
    w.pushU8(fs.kind === 'linear' ? 0x10 : fs.kind === 'radial' ? 0x12 : 0x13);
    writeMatrix(w, fs.matrix);
    const flags = ((fs.spread & 3) << 6) | ((fs.interp & 3) << 4) | (fs.stops.length & 0x0f);
    w.pushU8(flags);
    for (const s of fs.stops) {
      w.pushU8(s.ratio);
      if (shapeVer >= 3) w.pushRgba(s.color); else w.pushRgb(s.color);
    }
    if (fs.kind === 'focal') {
      w.pushI16(fs.focalPoint);
    }
  } else if (fs.kind === 'bitmap') {
    const code = fs.smoothed ? (fs.repeating ? 0x40 : 0x41) : (fs.repeating ? 0x42 : 0x43);
    w.pushU8(code);
    w.pushU16(fs.id);
    writeMatrix(w, fs.matrix);
  }
}

function writeLineStyle(w, ls, shapeVer) {
  w.pushU16(ls.width);
  if (shapeVer < 4) {
    if (shapeVer >= 3) w.pushRgba(ls.fill.color); else w.pushRgb(ls.fill.color);
  } else {
    w.pushU16(ls.flags);
    if (((ls.flags >> 4) & 3) === 2) {
      w.pushI16(ls.miter);
    }
    if ((ls.flags & 0x08) !== 0) {
      writeFillStyle(w, ls.fill, shapeVer);
    } else {
      w.pushRgba(ls.fill.color);
    }
  }
}

function writeStyles(w, fills, lines, shapeVer) {
  w.pushU8(fills.length);
  for (const f of fills) writeFillStyle(w, f, shapeVer);
  w.pushU8(lines.length);
  for (const l of lines) writeLineStyle(w, l, shapeVer);
  const nf = countUbits(fills.length);
  const nl = countUbits(lines.length);
  w.pushU8((nf << 4) | (nl & 0x0f));
  return [nf, nl];
}

function buildDefineShapeTag(id, shapeVer, shapeIndex) {
  const w = new ByteWriter();
  w.pushU16(id);
  const bMinX = -nextRange(400, 4000);
  const bMaxX = nextRange(800, 8000);
  const bMinY = -nextRange(400, 3000);
  const bMaxY = nextRange(800, 6000);
  const shapeBounds = { xMin: bMinX, xMax: bMaxX, yMin: bMinY, yMax: bMaxY };
  writeRect(w, shapeBounds);
  if (shapeVer >= 4) {
    const edgeBounds = { xMin: bMinX + 40, xMax: bMaxX - 40, yMin: bMinY + 40, yMax: bMaxY - 40 };
    writeRect(w, edgeBounds);
    w.pushU8(1 | ((shapeIndex % 2) << 1) | ((shapeIndex % 3 === 0 ? 1 : 0) << 2));
  }

  // Build 4-6 diverse fill styles
  const fills = [
    { kind: 'color', color: makeColor(nextRange(180, 255)) },
    { kind: 'color', color: makeColor(nextRange(120, 255)) },
    {
      kind: 'linear',
      matrix: makeMatrix(shapeIndex + 1),
      spread: shapeIndex % 3,
      interp: shapeIndex % 2,
      stops: [
        { ratio: 0, color: makeColor(255) },
        { ratio: 128, color: makeColor(220) },
        { ratio: 255, color: makeColor(160) },
      ],
    },
    {
      kind: shapeVer >= 4 && (shapeIndex % 2 === 0) ? 'focal' : 'radial',
      matrix: makeMatrix(shapeIndex + 2),
      spread: (shapeIndex + 1) % 3,
      interp: (shapeIndex + 1) % 2,
      focalPoint: nextRange(-180, 180),
      stops: [
        { ratio: 0, color: makeColor(255) },
        { ratio: 90, color: makeColor(200) },
        { ratio: 180, color: makeColor(140) },
        { ratio: 255, color: makeColor(80) },
      ],
    },
    {
      kind: 'bitmap',
      id: 200 + (shapeIndex % 8),
      matrix: makeMatrix(shapeIndex + 3),
      smoothed: (shapeIndex % 2) === 0,
      repeating: (shapeIndex % 3) !== 0,
    },
  ];

  // Build 3-4 line styles
  const lines = [];
  for (let li = 0; li < 3; li++) {
    if (shapeVer < 4) {
      lines.push({
        width: nextRange(20, 200),
        flags: 0,
        miter: 0,
        fill: { kind: 'color', color: makeColor(nextRange(200, 255)) },
      });
    } else {
      const join = li % 3; // 0=Round, 1=Bevel, 2=Miter
      const startCap = (shapeIndex + li) % 3;
      const endCap = (shapeIndex + li + 1) % 3;
      const hasFill = li === 2;
      const flags =
        (li % 2) | // PIXEL_HINTING
        ((shapeIndex % 2) << 1) | // NO_V_SCALE
        (hasFill ? 0x08 : 0) |
        (join << 4) |
        (startCap << 6) |
        (endCap << 8) |
        ((li === 1 ? 1 : 0) << 10); // NO_CLOSE
      lines.push({
        width: nextRange(20, 240),
        flags,
        miter: join === 2 ? nextRange(256, 1024) : 0,
        fill: hasFill
          ? {
              kind: 'linear',
              matrix: makeMatrix(shapeIndex + 7),
              spread: 0,
              interp: 0,
              stops: [
                { ratio: 0, color: makeColor(255) },
                { ratio: 255, color: makeColor(180) },
              ],
            }
          : { kind: 'color', color: makeColor(255) },
      });
    }
  }

  let [nf, nl] = writeStyles(w, fills, lines, shapeVer);
  const bw = new BitWriter(w);

  // Emit 8 subpaths with ~19-21 edge records per shape -> ~7,600 rich vector edges across 48 shapes
  const numSubpaths = 8;
  for (let sp = 0; sp < numSubpaths; sp++) {
    const doNewStyles = (sp === 3 || sp === 6) && (shapeIndex % 2 === 0);
    const hasMove = true;
    const hasF0 = true;
    const hasF1 = (sp % 2) === 1;
    const hasLine = true;
    const flags =
      (hasMove ? 0x01 : 0) |
      (hasF0 ? 0x02 : 0) |
      (hasF1 ? 0x04 : 0) |
      (hasLine ? 0x08 : 0) |
      (doNewStyles ? 0x10 : 0);

    bw.writeBool(false); // StyleChange
    bw.writeUbits(5, flags);
    const mx = nextRange(-3000, 3000);
    const my = nextRange(-3000, 3000);
    const mb = Math.max(countSbits(mx), countSbits(my));
    bw.writeUbits(5, mb);
    bw.writeSbits(mb, mx);
    bw.writeSbits(mb, my);

    const curFillMax = sp === 0 ? fills.length : (nf === 0 ? 1 : (1 << nf) - 1);
    const curLineMax = sp === 0 ? lines.length : (nl === 0 ? 1 : (1 << nl) - 1);
    if (doNewStyles) {
      bw.writeUbits(nf, 1 + (sp % Math.min(fills.length, curFillMax)));
      if (hasF1) bw.writeUbits(nf, 1 + ((sp + 1) % Math.min(fills.length, curFillMax)));
      bw.writeUbits(nl, 1 + (sp % Math.min(lines.length, curLineMax)));
      bw.flush();
      const newFills = [
        { kind: 'color', color: makeColor(255) },
        {
          kind: 'radial',
          matrix: makeMatrix(shapeIndex + sp + 11),
          spread: 1,
          interp: 1,
          stops: [
            { ratio: 0, color: makeColor(255) },
            { ratio: 128, color: makeColor(180) },
            { ratio: 255, color: makeColor(90) },
          ],
        },
        { kind: 'color', color: makeColor(200) },
      ];
      const newLines = [
        {
          width: 40,
          flags: shapeVer >= 4 ? (1 << 4) : 0,
          miter: 0,
          fill: { kind: 'color', color: makeColor(255) },
        },
      ];
      [nf, nl] = writeStyles(w, newFills, newLines, shapeVer);
    } else {
      const fCap = Math.min(fills.length, Math.max(1, curFillMax));
      const lCap = Math.min(lines.length, Math.max(1, curLineMax));
      bw.writeUbits(nf, 1 + ((sp + shapeIndex) % fCap));
      if (hasF1) bw.writeUbits(nf, 1 + ((sp + shapeIndex + 1) % fCap));
      bw.writeUbits(nl, 1 + ((sp + shapeIndex) % lCap));
    }

    // 24-26 edges per subpath -> ~9,600 rich vector edges across 48 shapes
    const edgesInSubpath = 24 + ((shapeIndex + sp) % 3);
    for (let e = 0; e < edgesInSubpath; e++) {
      const kind = (shapeIndex + sp + e) % 5;
      if (kind < 3) {
        // StraightEdge: 0=horizontal, 1=vertical, 2=general diagonal
        let dx = 0;
        let dy = 0;
        if (kind === 0) {
          dx = nextRange(-2500, 2500) || 120;
        } else if (kind === 1) {
          dy = nextRange(-2500, 2500) || -120;
        } else {
          dx = nextRange(-2500, 2500) || 80;
          dy = nextRange(-2500, 2500) || -80;
        }
        const nb = Math.max(countSbits(dx), countSbits(dy), 2);
        bw.writeUbits(2, 3); // StraightEdge
        bw.writeUbits(4, nb - 2);
        const axisAligned = dx === 0 || dy === 0;
        bw.writeBool(!axisAligned);
        if (axisAligned) {
          const vert = dx === 0;
          bw.writeBool(vert);
          bw.writeSbits(nb, vert ? dy : dx);
        } else {
          bw.writeSbits(nb, dx);
          bw.writeSbits(nb, dy);
        }
      } else {
        // CurvedEdge (quadratic Bezier)
        const cdx = nextRange(-1800, 1800);
        const cdy = nextRange(-1800, 1800);
        const adx = nextRange(-1800, 1800);
        const ady = nextRange(-1800, 1800);
        const nb = Math.max(countSbits(cdx), countSbits(cdy), countSbits(adx), countSbits(ady), 2);
        bw.writeUbits(2, 2); // CurvedEdge
        bw.writeUbits(4, nb - 2);
        bw.writeSbits(nb, cdx);
        bw.writeSbits(nb, cdy);
        bw.writeSbits(nb, adx);
        bw.writeSbits(nb, ady);
      }
    }
  }

  // EndShapeRecord (6 zero bits)
  bw.writeUbits(6, 0);
  bw.flush();
  return w.toBuffer();
}

function buildPlaceObjectTag(version, opts) {
  const w = new ByteWriter();
  let flags = 0;
  if (opts.move) flags |= 0x0001;
  if (opts.characterId != null) flags |= 0x0002;
  if (opts.matrix) flags |= 0x0004;
  if (opts.cxform) flags |= 0x0008;
  if (opts.ratio != null) flags |= 0x0010;
  if (opts.name != null) flags |= 0x0020;
  if (opts.clipDepth != null) flags |= 0x0040;
  if (version >= 3) {
    if (opts.filters && opts.filters.length > 0) flags |= 0x0100;
    if (opts.blendMode != null) flags |= 0x0200;
    if (opts.bitmapCache != null) flags |= 0x0400;
    if (opts.className != null) flags |= 0x0800;
    if (opts.hasImage) flags |= 0x1000;
    if (opts.visible != null) flags |= 0x2000;
    if (opts.bgColor) flags |= 0x4000;
    w.pushU16(flags);
  } else {
    w.pushU8(flags & 0xff);
  }
  w.pushU16(opts.depth);
  if (version >= 3 && opts.className != null) {
    w.pushCstr(opts.className);
  }
  if (opts.characterId != null) {
    w.pushU16(opts.characterId);
  }
  if (opts.matrix) {
    writeMatrix(w, opts.matrix);
  }
  if (opts.cxform) {
    writeCxform(w, opts.cxform, true);
  }
  if (opts.ratio != null) {
    w.pushU16(opts.ratio);
  }
  if (opts.name != null) {
    w.pushCstr(opts.name);
  }
  if (opts.clipDepth != null) {
    w.pushU16(opts.clipDepth);
  }
  if (version >= 3) {
    if (opts.filters && opts.filters.length > 0) {
      w.pushU8(opts.filters.length);
      for (const f of opts.filters) {
        if (f.kind === 'dropshadow') {
          w.pushU8(0);
          w.pushRgba(f.color);
          w.pushI32(f.bx);
          w.pushI32(f.by);
          w.pushI32(f.angle);
          w.pushI32(f.dist);
          w.pushI16(f.strength);
          w.pushU8(f.flags);
        } else if (f.kind === 'blur') {
          w.pushU8(1);
          w.pushI32(f.bx);
          w.pushI32(f.by);
          w.pushU8(f.flags);
        } else if (f.kind === 'glow') {
          w.pushU8(2);
          w.pushRgba(f.color);
          w.pushI32(f.bx);
          w.pushI32(f.by);
          w.pushI16(f.strength);
          w.pushU8(f.flags);
        } else if (f.kind === 'bevel') {
          w.pushU8(3);
          w.pushRgba(f.highlight);
          w.pushRgba(f.shadow);
          w.pushI32(f.bx);
          w.pushI32(f.by);
          w.pushI32(f.angle);
          w.pushI32(f.dist);
          w.pushI16(f.strength);
          w.pushU8(f.flags);
        }
      }
    }
    if (opts.blendMode != null) w.pushU8(opts.blendMode);
    if (opts.bitmapCache != null) w.pushU8(opts.bitmapCache ? 1 : 0);
    if (opts.visible != null) w.pushU8(opts.visible ? 1 : 0);
    if (opts.bgColor) w.pushRgba(opts.bgColor);
  }
  return w.toBuffer();
}

function buildSwfFixture() {
  const tags = new ByteWriter();

  // 1. FileAttributes (Tag 69): IS_ACTION_SCRIPT_3 | HAS_METADATA | USE_GPU | USE_NETWORK_SANDBOX
  {
    const p = new ByteWriter();
    p.pushU32(0x01 | 0x08 | 0x10 | 0x20);
    tags.pushTag(69, p.toBuffer());
  }

  // 2. Metadata (Tag 77)
  {
    const p = new ByteWriter();
    p.pushCstr(
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
        '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/">' +
        '<dc:title>Blood-Libs SWF19 Vector &amp; Timeline Benchmark Movie</dc:title>' +
        '<dc:creator>swf_flash benchmark generator</dc:creator>' +
        '<dc:format>application/x-shockwave-flash</dc:format>' +
        '</rdf:Description></rdf:RDF>'
    );
    tags.pushTag(77, p.toBuffer());
  }

  // 3. SetBackgroundColor (Tag 9)
  {
    const p = new ByteWriter();
    p.pushRgb({ r: 0x12, g: 0x1a, b: 0x28 });
    tags.pushTag(9, p.toBuffer());
  }

  // 4. ScriptLimits (Tag 65)
  {
    const p = new ByteWriter();
    p.pushU16(256);
    p.pushU16(15);
    tags.pushTag(65, p.toBuffer());
  }

  // 5. DefineSceneAndFrameLabelData (Tag 86)
  {
    const p = new ByteWriter();
    p.pushEncodedU32(3);
    p.pushEncodedU32(0); p.pushCstr('Scene_Intro');
    p.pushEncodedU32(20); p.pushCstr('Scene_Action');
    p.pushEncodedU32(45); p.pushCstr('Scene_Finale');
    p.pushEncodedU32(6);
    for (let i = 0; i < 6; i++) {
      p.pushEncodedU32(i * 10);
      p.pushCstr(`cue_frame_${i * 10}`);
    }
    tags.pushTag(86, p.toBuffer());
  }

  // 6. 48 DefineShape3 (Tag 32) / DefineShape4 (Tag 83), character IDs 1..48
  for (let i = 0; i < 48; i++) {
    const id = i + 1;
    const shapeVer = (i % 2 === 0) ? 3 : 4;
    const tagCode = shapeVer === 3 ? 32 : 83;
    const payload = buildDefineShapeTag(id, shapeVer, i);
    tags.pushTag(tagCode, payload);
  }

  // 7. 12 DefineSprite (Tag 39), character IDs 101..112, each 12 frames with animated sub-timelines
  for (let s = 0; s < 12; s++) {
    const spId = 101 + s;
    const spFrames = 12;
    const spBody = new ByteWriter();
    spBody.pushU16(spId);
    spBody.pushU16(spFrames);

    for (let f = 0; f < spFrames; f++) {
      if (f === 0 || f === 6) {
        const fl = new ByteWriter();
        fl.pushCstr(`sp${s}_f${f}`);
        if (f === 6) fl.pushU8(1);
        spBody.pushTag(43, fl.toBuffer());
      }
      // Place / Modify 10 shapes per sprite frame
      for (let d = 0; d < 10; d++) {
        const depth = d + 1;
        const charId = 1 + ((s * 4 + d) % 48);
        const isFirst = f === 0;
        const po = buildPlaceObjectTag(2, {
          move: !isFirst,
          characterId: isFirst ? charId : null,
          depth,
          matrix: makeMatrix(s * 31 + f * 7 + d),
          cxform: (d % 2 === 0)
            ? {
                rm: nextRange(160, 320),
                gm: nextRange(160, 320),
                bm: nextRange(160, 320),
                am: nextRange(180, 256),
                ra: nextRange(-30, 30),
                ga: nextRange(-30, 30),
                ba: nextRange(-30, 30),
                aa: 0,
              }
            : null,
          ratio: (d === 5) ? ((f * 8192) & 0xffff) : null,
          name: isFirst ? `sp${s}_child_${d}` : null,
          clipDepth: (isFirst && d === 0) ? 4 : null,
        });
        spBody.pushTag(26, po);
      }
      if (f === spFrames - 1) {
        const rm = new ByteWriter();
        rm.pushU16(6);
        spBody.pushTag(28, rm.toBuffer());
      }
      spBody.pushTag(1, Buffer.alloc(0)); // ShowFrame
    }
    spBody.pushTag(0, Buffer.alloc(0)); // End of Sprite
    tags.pushTag(39, spBody.toBuffer());
  }

  // 8. ExportAssets (Tag 56) & SymbolClass (Tag 76)
  {
    const exp = new ByteWriter();
    exp.pushU16(12);
    for (let s = 0; s < 12; s++) {
      exp.pushU16(101 + s);
      exp.pushCstr(`ExportSprite_${s}`);
    }
    tags.pushTag(56, exp.toBuffer());

    const sym = new ByteWriter();
    sym.pushU16(13);
    sym.pushU16(0);
    sym.pushCstr('com.bloodlibs.swf.BenchmarkMovie');
    for (let s = 0; s < 12; s++) {
      sym.pushU16(101 + s);
      sym.pushCstr(`com.bloodlibs.swf.ActorSprite${s}`);
    }
    tags.pushTag(76, sym.toBuffer());
  }

  // 9. DoABC2 (Tag 82) with deterministic realistic-size AVM2 payload
  {
    const abc = new ByteWriter();
    abc.pushU32(1); // LAZY_INITIALIZE
    abc.pushCstr('com/bloodlibs/swf/BenchmarkMovie');
    const code = Buffer.allocUnsafe(4096);
    // ABC minor=16, major=46 header
    code.writeUInt16LE(16, 0);
    code.writeUInt16LE(46, 2);
    for (let i = 4; i < code.length; i++) {
      code[i] = nextU32() & 0xff;
    }
    abc.pushBytes(code);
    tags.pushTag(82, abc.toBuffer());
  }

  // 10. 60 Main Timeline Frames with rich PlaceObject2 & PlaceObject3, RemoveObject2, FrameLabel, DoAction, ShowFrame
  const blendModes = [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13, 14];
  for (let frame = 0; frame < 60; frame++) {
    if (frame % 5 === 0) {
      const fl = new ByteWriter();
      fl.pushCstr(`timeline_frame_${frame}`);
      if (frame % 15 === 0) fl.pushU8(1); // anchor
      tags.pushTag(43, fl.toBuffer());
    }

    // 84 PlaceObject2/3 operations per frame -> 5,040 display-list commands!
    for (let slot = 0; slot < 84; slot++) {
      const depth = slot + 1;
      const isV3 = (slot % 3 === 0);
      const isPlace = frame === 0 || (frame % 12 === 0 && slot >= 28);
      const isReplace = !isPlace && (frame % 10 === 0 && slot % 7 === 0);
      const useSprite = slot < 12;
      const charId = useSprite ? (101 + (slot % 12)) : (1 + ((frame + slot) % 48));

      const filters = [];
      if (isV3 && (slot % 6 === 0)) {
        const fk = (frame + slot) % 4;
        if (fk === 0) {
          filters.push({
            kind: 'dropshadow',
            color: makeColor(180),
            bx: 4 << 16,
            by: 4 << 16,
            angle: 51472,
            dist: 3 << 16,
            strength: 256,
            flags: 0x22,
          });
        } else if (fk === 1) {
          filters.push({
            kind: 'blur',
            bx: nextRange(2, 12) << 16,
            by: nextRange(2, 12) << 16,
            flags: (2 << 3),
          });
        } else if (fk === 2) {
          filters.push({
            kind: 'glow',
            color: makeColor(255),
            bx: 6 << 16,
            by: 6 << 16,
            strength: 384,
            flags: 0x21,
          });
        } else {
          filters.push({
            kind: 'bevel',
            highlight: makeColor(255),
            shadow: makeColor(200),
            bx: 5 << 16,
            by: 5 << 16,
            angle: 51472,
            dist: 2 << 16,
            strength: 256,
            flags: 0x31,
          });
        }
      }

      const poPayload = buildPlaceObjectTag(isV3 ? 3 : 2, {
        move: !isPlace,
        characterId: (isPlace || isReplace) ? charId : null,
        depth,
        matrix: makeMatrix(frame * 97 + slot * 13),
        cxform: ((frame + slot) % 2 === 0)
          ? {
              rm: nextRange(128, 384),
              gm: nextRange(128, 384),
              bm: nextRange(128, 384),
              am: nextRange(160, 256),
              ra: nextRange(-40, 40),
              ga: nextRange(-40, 40),
              ba: nextRange(-40, 40),
              aa: nextRange(-20, 20),
            }
          : null,
        ratio: (!useSprite && slot % 8 === 0) ? ((frame * 1024) & 0xffff) : null,
        name: isPlace ? `inst_f${frame}_d${depth}` : null,
        clipDepth: (isPlace && slot === 12) ? 20 : null,
        className: (isV3 && isPlace && slot % 9 === 0) ? `com.fx.Node${slot}` : null,
        filters,
        blendMode: isV3 ? blendModes[(frame + slot) % blendModes.length] : null,
        bitmapCache: (isV3 && slot % 6 === 3) ? ((frame % 2) === 0) : null,
        visible: (isV3 && slot % 5 === 0) ? (frame % 7 !== 0) : null,
        bgColor: (isV3 && slot === 0 && frame % 10 === 0) ? makeColor(255) : null,
        hasImage: false,
      });
      tags.pushTag(isV3 ? 70 : 26, poPayload);
    }

    // Periodic RemoveObject2 + DoAction
    if (frame > 0 && frame % 6 === 0) {
      for (let r = 76; r < 84; r++) {
        const rm = new ByteWriter();
        rm.pushU16(r + 1);
        tags.pushTag(28, rm.toBuffer());
      }
    }
    if (frame % 10 === 0) {
      const act = Buffer.allocUnsafe(32);
      for (let k = 0; k < 31; k++) act[k] = 0x17 + ((frame + k) & 0x3f);
      act[31] = 0x00; // ActionEndFlag
      tags.pushTag(12, act);
    }

    tags.pushTag(1, Buffer.alloc(0)); // ShowFrame
  }

  // Trailing End tag (Tag 0)
  tags.pushTag(0, Buffer.alloc(0));

  // Assemble uncompressed SWF v19 ("FWS") body & header
  const body = new ByteWriter();
  writeRect(body, { xMin: 0, xMax: 1280 * 20, yMin: 0, yMax: 720 * 20 });
  body.pushI16(60 << 8); // 60.0 fps Fixed8
  body.pushU16(60); // 60 frames
  body.pushBytes(tags.toBuffer());
  const bodyBuf = body.toBuffer();

  const swf = new ByteWriter();
  swf.pushBytes(Buffer.from('FWS', 'ascii'));
  swf.pushU8(19);
  swf.pushU32(8 + bodyBuf.length);
  swf.pushBytes(bodyBuf);
  return swf.toBuffer();
}

// ---------------------------------------------------------------------------
// Independent Wire-Level SWF Parser & FNV-1a 64-bit Parity Oracle
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function mixI32(h, v) {
  return mix(h, BigInt(v >>> 0));
}
function mixI16(h, v) {
  return mix(h, BigInt(v & 0xffff));
}
function mixBytes(h, buf, start, len) {
  h = mix(h, BigInt(len));
  for (let i = 0; i < len; i++) {
    h = mix(h, BigInt(buf[start + i]));
  }
  return h;
}
function mixColor(h, c) {
  const packed = ((c.r << 24) >>> 0) | (c.g << 16) | (c.b << 8) | c.a;
  return mix(h, BigInt(packed >>> 0));
}
function mixRect(h, r) {
  h = mixI32(h, r.xMin);
  h = mixI32(h, r.xMax);
  h = mixI32(h, r.yMin);
  h = mixI32(h, r.yMax);
  return h;
}
function mixMatrix(h, m) {
  h = mixI32(h, m.a);
  h = mixI32(h, m.b);
  h = mixI32(h, m.c);
  h = mixI32(h, m.d);
  h = mixI32(h, m.tx);
  h = mixI32(h, m.ty);
  return h;
}
function mixCxform(h, ct) {
  h = mixI16(h, ct.rm);
  h = mixI16(h, ct.gm);
  h = mixI16(h, ct.bm);
  h = mixI16(h, ct.am);
  h = mixI16(h, ct.ra);
  h = mixI16(h, ct.ga);
  h = mixI16(h, ct.ba);
  h = mixI16(h, ct.aa);
  return h;
}

class BitReader {
  constructor(buf, pos, end) {
    this.buf = buf;
    this.pos = pos;
    this.end = end;
    this.bitBuf = 0n;
    this.bitCount = 0;
  }
  ensure(n) {
    while (this.bitCount < n) {
      if (this.pos >= this.end) throw new Error('truncated bits');
      this.bitBuf = (this.bitBuf << 8n) | BigInt(this.buf[this.pos++]);
      this.bitCount += 8;
    }
  }
  readBool() {
    this.ensure(1);
    this.bitCount -= 1;
    return ((this.bitBuf >> BigInt(this.bitCount)) & 1n) !== 0n;
  }
  readUbits(n) {
    if (n === 0) return 0;
    this.ensure(n);
    this.bitCount -= n;
    const mask = (1n << BigInt(n)) - 1n;
    return Number((this.bitBuf >> BigInt(this.bitCount)) & mask) >>> 0;
  }
  readSbits(n) {
    if (n === 0) return 0;
    const u = this.readUbits(n);
    if (n === 32) return u | 0;
    const signBit = 1 << (n - 1);
    if ((u & signBit) !== 0) {
      return (u | (~((1 << n) - 1))) | 0;
    }
    return u | 0;
  }
  alignByte() {
    const unread = Math.floor(this.bitCount / 8);
    this.pos -= unread;
    this.bitCount = 0;
    this.bitBuf = 0n;
  }
}

function readRect(buf, pos, end) {
  const br = new BitReader(buf, pos, end);
  const nb = br.readUbits(5);
  const r = {
    xMin: br.readSbits(nb),
    xMax: br.readSbits(nb),
    yMin: br.readSbits(nb),
    yMax: br.readSbits(nb),
  };
  br.alignByte();
  return [r, br.pos];
}

function readMatrix(buf, pos, end) {
  const br = new BitReader(buf, pos, end);
  const m = { a: 65536, b: 0, c: 0, d: 65536, tx: 0, ty: 0 };
  if (br.readBool()) {
    const nb = br.readUbits(5);
    m.a = br.readSbits(nb);
    m.d = br.readSbits(nb);
  }
  if (br.readBool()) {
    const nb = br.readUbits(5);
    m.b = br.readSbits(nb);
    m.c = br.readSbits(nb);
  }
  const tb = br.readUbits(5);
  m.tx = br.readSbits(tb);
  m.ty = br.readSbits(tb);
  br.alignByte();
  return [m, br.pos];
}

function readCxform(buf, pos, end, hasAlpha) {
  const br = new BitReader(buf, pos, end);
  const hasAdd = br.readBool();
  const hasMult = br.readBool();
  const nb = br.readUbits(4);
  const ct = { rm: 256, gm: 256, bm: 256, am: 256, ra: 0, ga: 0, ba: 0, aa: 0 };
  if (hasMult) {
    ct.rm = (br.readSbits(nb) << 16) >> 16;
    ct.gm = (br.readSbits(nb) << 16) >> 16;
    ct.bm = (br.readSbits(nb) << 16) >> 16;
    if (hasAlpha) ct.am = (br.readSbits(nb) << 16) >> 16;
  }
  if (hasAdd) {
    ct.ra = (br.readSbits(nb) << 16) >> 16;
    ct.ga = (br.readSbits(nb) << 16) >> 16;
    ct.ba = (br.readSbits(nb) << 16) >> 16;
    if (hasAlpha) ct.aa = (br.readSbits(nb) << 16) >> 16;
  }
  br.alignByte();
  return [ct, br.pos];
}

function readCstr(buf, pos, end) {
  let p = pos;
  while (p < end && buf[p] !== 0) p++;
  if (p >= end) throw new Error('unterminated string');
  return [pos, p - pos, p + 1];
}

function readEncodedU32(buf, pos, end) {
  let val = 0;
  let shift = 0;
  let p = pos;
  while (shift < 35) {
    const b = buf[p++];
    const low = b & 0x7f;
    if (shift < 28) val = (val | (low << shift)) >>> 0;
    else val = (val | ((low & 0x0f) << 28)) >>> 0;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return [val >>> 0, p];
}

function oracleFold(buf) {
  const stats = { shapes: 0, sprites: 0, frames: 0, places: 0, edges: 0, filters: 0, tags: 0 };
  if (buf.length < 8 || buf.toString('ascii', 0, 3) !== 'FWS') throw new Error('bad FWS');
  const version = buf[3];
  const uncompLen = buf.readUInt32LE(4);
  const bodyEnd = Math.min(buf.length, uncompLen);
  const [stageSize, p1] = readRect(buf, 8, bodyEnd);
  const frameRate = buf.readInt16LE(p1);
  const numFrames = buf.readUInt16LE(p1 + 2);
  const tagsStart = p1 + 4;

  // Peek FileAttributes & SetBackgroundColor
  let faRaw = 0;
  let hasBg = false;
  let bg = { r: 0, g: 0, b: 0, a: 255 };
  {
    let pp = tagsStart;
    const readRaw = () => {
      if (pp >= bodyEnd) return null;
      const h16 = buf.readUInt16LE(pp);
      pp += 2;
      const code = h16 >> 6;
      let len = h16 & 0x3f;
      if (len === 0x3f) { len = buf.readUInt32LE(pp); pp += 4; }
      const start = pp;
      pp += len;
      if (code === 0) return null;
      return { code, start, len };
    };
    let cur = readRaw();
    if (cur && cur.code === 69) {
      faRaw = buf.readUInt32LE(cur.start) & 0x79;
      cur = readRaw();
    }
    for (let k = 0; k < 2 && cur; k++) {
      if (cur.code === 9) {
        hasBg = true;
        bg = { r: buf[cur.start], g: buf[cur.start + 1], b: buf[cur.start + 2], a: 255 };
        break;
      }
      cur = readRaw();
    }
  }

  let h = FNV_OFFSET;
  h = mix(h, version);
  h = mix(h, uncompLen);
  h = mixRect(h, stageSize);
  h = mixI16(h, frameRate);
  h = mix(h, numFrames);
  h = mix(h, faRaw);
  if (hasBg) {
    h = mix(h, 1);
    h = mixColor(h, bg);
  } else {
    h = mix(h, 0);
  }

  function foldFillStyle(data, p, end, sv, swfVer) {
    const ft = data[p++];
    if (ft === 0x00) {
      const c = sv >= 3
        ? { r: data[p], g: data[p + 1], b: data[p + 2], a: data[p + 3] }
        : { r: data[p], g: data[p + 1], b: data[p + 2], a: 255 };
      p += sv >= 3 ? 4 : 3;
      h = mix(h, 0);
      h = mixColor(h, c);
      return p;
    }
    if (ft === 0x10 || ft === 0x12 || ft === 0x13) {
      const [mat, p2] = readMatrix(data, p, end);
      p = p2;
      const gf = data[p++];
      const spreadRaw = (gf >> 6) & 3;
      const spread = spreadRaw === 3 ? 0 : spreadRaw;
      const interpRaw = (gf >> 4) & 3;
      const interp = interpRaw === 1 ? 1 : 0;
      const nstops = gf & 0x0f;
      const stops = [];
      for (let i = 0; i < nstops; i++) {
        const ratio = data[p++];
        const c = sv >= 3
          ? { r: data[p], g: data[p + 1], b: data[p + 2], a: data[p + 3] }
          : { r: data[p], g: data[p + 1], b: data[p + 2], a: 255 };
        p += sv >= 3 ? 4 : 3;
        stops.push({ ratio, c });
      }
      let fp = 0;
      if (ft === 0x13) {
        fp = data.readInt16LE(p);
        p += 2;
      }
      h = mix(h, ft === 0x10 ? 1 : ft === 0x12 ? 2 : 3);
      h = mixMatrix(h, mat);
      h = mix(h, spread);
      h = mix(h, interp);
      h = mix(h, nstops);
      for (const s of stops) {
        h = mix(h, s.ratio);
        h = mixColor(h, s.c);
      }
      if (ft === 0x13) h = mixI16(h, fp);
      return p;
    }
    if (ft >= 0x40 && ft <= 0x43) {
      const id = data.readUInt16LE(p); p += 2;
      const [mat, p2] = readMatrix(data, p, end); p = p2;
      const smoothed = swfVer >= 8 && (ft & 2) === 0;
      const repeating = (ft & 1) === 0;
      h = mix(h, 4);
      h = mix(h, id);
      h = mixMatrix(h, mat);
      h = mix(h, (smoothed ? 2 : 0) | (repeating ? 1 : 0));
      return p;
    }
    throw new Error('bad fill style ' + ft);
  }

  function foldStyles(data, p, end, sv, swfVer) {
    let fcount = data[p++];
    if (fcount === 0xff) { fcount = data.readUInt16LE(p); p += 2; }
    h = mix(h, fcount);
    for (let i = 0; i < fcount; i++) {
      p = foldFillStyle(data, p, end, sv, swfVer);
    }
    let lcount = data[p++];
    if (lcount === 0xff) { lcount = data.readUInt16LE(p); p += 2; }
    h = mix(h, lcount);
    for (let i = 0; i < lcount; i++) {
      const width = data.readUInt16LE(p); p += 2;
      h = mix(h, width);
      if (sv < 4) {
        const c = sv >= 3
          ? { r: data[p], g: data[p + 1], b: data[p + 2], a: data[p + 3] }
          : { r: data[p], g: data[p + 1], b: data[p + 2], a: 255 };
        p += sv >= 3 ? 4 : 3;
        h = mix(h, 0); // start_cap Round
        h = mix(h, 0); // end_cap Round
        h = mix(h, 0); // join Round
        h = mixI16(h, 0);
        h = mix(h, 7); // allow_close|scale_x|scale_y
        h = mix(h, 0); // FillStyle::Color
        h = mixColor(h, c);
      } else {
        let fl = data.readUInt16LE(p); p += 2;
        if ((fl & 0x30) === 0x30) fl &= ~0x30;
        if ((fl & 0xc0) === 0xc0) fl &= ~0xc0;
        if ((fl & 0x300) === 0x300) fl &= ~0x300;
        const startCap = (fl >> 6) & 3;
        const endCap = (fl >> 8) & 3;
        const join = (fl >> 4) & 3;
        let miter = 0;
        if (join === 2) { miter = data.readInt16LE(p); p += 2; }
        const allowClose = (fl & (1 << 10)) === 0 ? 1 : 0;
        const allowScaleX = (fl & (1 << 2)) === 0 ? 2 : 0;
        const allowScaleY = (fl & (1 << 1)) === 0 ? 4 : 0;
        const pixelHint = (fl & 1) !== 0 ? 8 : 0;
        h = mix(h, startCap);
        h = mix(h, endCap);
        h = mix(h, join);
        h = mixI16(h, miter);
        h = mix(h, allowClose | allowScaleX | allowScaleY | pixelHint);
        if ((fl & 0x08) !== 0) {
          p = foldFillStyle(data, p, end, sv, swfVer);
        } else {
          const c = { r: data[p], g: data[p + 1], b: data[p + 2], a: data[p + 3] };
          p += 4;
          h = mix(h, 0);
          h = mixColor(h, c);
        }
      }
    }
    const nbits = data[p++];
    return [p, (nbits >> 4) & 0x0f, nbits & 0x0f];
  }

  function foldTagList(data, start, end, depth) {
    let pos = start;
    let tagCount = 0;
    while (pos < end) {
      const h16 = data.readUInt16LE(pos); pos += 2;
      const code = h16 >> 6;
      let len = h16 & 0x3f;
      if (len === 0x3f) { len = data.readUInt32LE(pos); pos += 4; }
      const pStart = pos;
      const pEnd = pos + len;
      pos = pEnd;
      if (code === 0) break;
      tagCount++;
      stats.tags++;

      if (code === 1) {
        if (depth === 0) stats.frames++;
        h = mix(h, 1);
      } else if (code === 9) {
        h = mix(h, 9);
        h = mixColor(h, { r: data[pStart], g: data[pStart + 1], b: data[pStart + 2], a: 255 });
      } else if (code === 69) {
        h = mix(h, 69);
        h = mix(h, data.readUInt32LE(pStart) & 0x79);
      } else if (code === 77) {
        const [s, sl] = readCstr(data, pStart, pEnd);
        h = mix(h, 77);
        h = mixBytes(h, data, s, sl);
      } else if (code === 65) {
        h = mix(h, 65);
        h = mix(h, data.readUInt16LE(pStart));
        h = mix(h, data.readUInt16LE(pStart + 2));
      } else if (code === 43) {
        const [s, sl, pNext] = readCstr(data, pStart, pEnd);
        const isAnchor = pNext < pEnd ? data[pNext] !== 0 : false;
        h = mix(h, 43);
        h = mixBytes(h, data, s, sl);
        h = mix(h, isAnchor ? 1 : 0);
      } else if (code === 56 || code === 76) {
        const cnt = data.readUInt16LE(pStart);
        let p = pStart + 2;
        h = mix(h, code);
        h = mix(h, cnt);
        for (let i = 0; i < cnt; i++) {
          const id = data.readUInt16LE(p); p += 2;
          const [s, sl, pn] = readCstr(data, p, pEnd); p = pn;
          h = mix(h, id);
          h = mixBytes(h, data, s, sl);
        }
      } else if (code === 86) {
        let [sc, p] = readEncodedU32(data, pStart, pEnd);
        h = mix(h, 86);
        h = mix(h, sc);
        for (let i = 0; i < sc; i++) {
          let fnum; [fnum, p] = readEncodedU32(data, p, pEnd);
          const [s, sl, pn] = readCstr(data, p, pEnd); p = pn;
          h = mix(h, fnum);
          h = mixBytes(h, data, s, sl);
        }
        let lc; [lc, p] = readEncodedU32(data, p, pEnd);
        h = mix(h, lc);
        for (let i = 0; i < lc; i++) {
          let fnum; [fnum, p] = readEncodedU32(data, p, pEnd);
          const [s, sl, pn] = readCstr(data, p, pEnd); p = pn;
          h = mix(h, fnum);
          h = mixBytes(h, data, s, sl);
        }
      } else if (code === 12) {
        h = mix(h, 12);
        h = mixBytes(h, data, pStart, pEnd - pStart);
      } else if (code === 82) {
        const flags = data.readUInt32LE(pStart) & 1;
        const [ns, nl, pn] = readCstr(data, pStart + 4, pEnd);
        h = mix(h, 82);
        h = mix(h, flags);
        h = mixBytes(h, data, ns, nl);
        h = mixBytes(h, data, pn, pEnd - pn);
      } else if (code === 28) {
        h = mix(h, 28);
        h = mix(h, data.readUInt16LE(pStart));
        h = mix(h, 0);
      } else if (code === 26 || code === 70) {
        stats.places++;
        const pv = code === 26 ? 2 : 3;
        let p = pStart;
        const flags = pv >= 3 ? (data.readUInt16LE(p) & 0x7fff) : data[p];
        p += pv >= 3 ? 2 : 1;
        const dpt = data.readUInt16LE(p); p += 2;
        const hasImage = (flags & 0x1000) !== 0;
        const hasChar = (flags & 0x0002) !== 0;
        const isMove = (flags & 0x0001) !== 0;
        const hasClass = (flags & 0x0800) !== 0 || (hasImage && !hasChar);
        let classS = null;
        if (hasClass) {
          const [s, sl, pn] = readCstr(data, p, pEnd); p = pn;
          classS = [s, sl];
        }
        let actKind = 0; let actId = 0;
        if (isMove && !hasChar) actKind = 1;
        else if (!isMove && hasChar) { actKind = 2; actId = data.readUInt16LE(p); p += 2; }
        else if (isMove && hasChar) { actKind = 3; actId = data.readUInt16LE(p); p += 2; }
        let mat = null;
        if (flags & 0x0004) { [mat, p] = readMatrix(data, p, pEnd); }
        let ct = null;
        if (flags & 0x0008) { [ct, p] = readCxform(data, p, pEnd, true); }
        let ratio = null;
        if (flags & 0x0010) { ratio = data.readUInt16LE(p); p += 2; }
        let nameS = null;
        if (flags & 0x0020) { const [s, sl, pn] = readCstr(data, p, pEnd); p = pn; nameS = [s, sl]; }
        let clipDepth = null;
        if (flags & 0x0040) { clipDepth = data.readUInt16LE(p); p += 2; }

        h = mix(h, 26);
        h = mix(h, pv);
        h = mix(h, dpt);
        h = mix(h, actKind);
        h = mix(h, actId);
        if (mat) { h = mix(h, 1); h = mixMatrix(h, mat); } else { h = mix(h, 0); }
        if (ct) { h = mix(h, 1); h = mixCxform(h, ct); } else { h = mix(h, 0); }
        if (ratio !== null) { h = mix(h, 1); h = mix(h, ratio); } else { h = mix(h, 0); }
        if (nameS) { h = mix(h, 1); h = mixBytes(h, data, nameS[0], nameS[1]); } else { h = mix(h, 0); }
        if (clipDepth !== null) { h = mix(h, 1); h = mix(h, clipDepth); } else { h = mix(h, 0); }
        if (classS) { h = mix(h, 1); h = mixBytes(h, data, classS[0], classS[1]); } else { h = mix(h, 0); }

        let filtersStart = null;
        let filterCount = 0;
        if (flags & 0x0100) {
          filterCount = data[p++];
          filtersStart = p;
          // Skip filters first to read blend/cache/vis/bg in canonical order, then fold filters at end
          for (let fi = 0; fi < filterCount; fi++) {
            const fid = data[p++];
            if (fid === 0) p += 23;
            else if (fid === 1) p += 9;
            else if (fid === 2) p += 15;
            else if (fid === 3) p += 27;
            else throw new Error('unexpected filter ' + fid);
          }
        }
        if (flags & 0x0200) {
          let bm = data[p++];
          if (bm === 1) bm = 0;
          h = mix(h, 1); h = mix(h, bm);
        } else { h = mix(h, 0); }
        if (flags & 0x0400) {
          const cb = p < pEnd ? (data[p++] !== 0) : true;
          h = mix(h, 1); h = mix(h, cb ? 1 : 0);
        } else { h = mix(h, 0); }
        if (flags & 0x2000) {
          const vis = data[p++] !== 0;
          h = mix(h, 1); h = mix(h, vis ? 1 : 0);
        } else { h = mix(h, 0); }
        if (flags & 0x4000) {
          const c = { r: data[p], g: data[p + 1], b: data[p + 2], a: data[p + 3] }; p += 4;
          h = mix(h, 1); h = mixColor(h, c);
        } else { h = mix(h, 0); }

        h = mix(h, filterCount);
        if (filterCount > 0) {
          let fp = filtersStart;
          for (let fi = 0; fi < filterCount; fi++) {
            stats.filters++;
            const fid = data[fp++];
            h = mix(h, fid);
            if (fid === 0) {
              h = mixColor(h, { r: data[fp], g: data[fp + 1], b: data[fp + 2], a: data[fp + 3] }); fp += 4;
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mixI16(h, data.readInt16LE(fp)); fp += 2;
              h = mix(h, data[fp++]);
            } else if (fid === 1) {
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mix(h, data[fp++]);
            } else if (fid === 2) {
              h = mixColor(h, { r: data[fp], g: data[fp + 1], b: data[fp + 2], a: data[fp + 3] }); fp += 4;
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mixI16(h, data.readInt16LE(fp)); fp += 2;
              h = mix(h, data[fp++]);
            } else if (fid === 3) {
              h = mixColor(h, { r: data[fp], g: data[fp + 1], b: data[fp + 2], a: data[fp + 3] }); fp += 4;
              h = mixColor(h, { r: data[fp], g: data[fp + 1], b: data[fp + 2], a: data[fp + 3] }); fp += 4;
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mixI32(h, data.readInt32LE(fp)); fp += 4;
              h = mixI16(h, data.readInt16LE(fp)); fp += 2;
              h = mix(h, data[fp++]);
            }
          }
        }
      } else if (code === 32 || code === 83) {
        stats.shapes++;
        const sv = code === 32 ? 3 : 4;
        let p = pStart;
        const id = data.readUInt16LE(p); p += 2;
        let sb; [sb, p] = readRect(data, p, pEnd);
        let eb = sb;
        let sflags = 2; // HAS_NON_SCALING_STROKES
        if (sv >= 4) {
          [eb, p] = readRect(data, p, pEnd);
          sflags = data[p++] & 0x07;
        }
        h = mix(h, 32);
        h = mix(h, sv);
        h = mix(h, id);
        h = mixRect(h, sb);
        h = mixRect(h, eb);
        h = mix(h, sflags);

        let nf, nl;
        [p, nf, nl] = foldStyles(data, p, pEnd, sv, version);
        const br = new BitReader(data, p, pEnd);
        let recCount = 0;
        while (true) {
          const isEdge = br.readBool();
          if (isEdge) {
            const isStraight = br.readBool();
            const nb = br.readUbits(4) + 2;
            stats.edges++;
            recCount++;
            if (isStraight) {
              const general = br.readBool();
              let dx = 0; let dy = 0;
              if (general) {
                dx = br.readSbits(nb);
                dy = br.readSbits(nb);
              } else {
                const vert = br.readBool();
                if (vert) dy = br.readSbits(nb); else dx = br.readSbits(nb);
              }
              h = mix(h, 1);
              h = mixI32(h, dx);
              h = mixI32(h, dy);
            } else {
              const cdx = br.readSbits(nb);
              const cdy = br.readSbits(nb);
              const adx = br.readSbits(nb);
              const ady = br.readSbits(nb);
              h = mix(h, 2);
              h = mixI32(h, cdx);
              h = mixI32(h, cdy);
              h = mixI32(h, adx);
              h = mixI32(h, ady);
            }
          } else {
            const fl = br.readUbits(5);
            if (fl === 0) break;
            recCount++;
            h = mix(h, 3);
            if (fl & 1) {
              const mb = br.readUbits(5);
              const mx = br.readSbits(mb);
              const my = br.readSbits(mb);
              h = mix(h, 1); h = mixI32(h, mx); h = mixI32(h, my);
            } else { h = mix(h, 0); }
            if (fl & 2) { h = mix(h, 1); h = mix(h, br.readUbits(nf)); } else { h = mix(h, 0); }
            if (fl & 4) { h = mix(h, 1); h = mix(h, br.readUbits(nf)); } else { h = mix(h, 0); }
            if (fl & 8) { h = mix(h, 1); h = mix(h, br.readUbits(nl)); } else { h = mix(h, 0); }
            if (fl & 16) {
              h = mix(h, 1);
              br.alignByte();
              let np;
              [np, nf, nl] = foldStyles(data, br.pos, pEnd, sv, version);
              br.pos = np;
              br.bitCount = 0;
              br.bitBuf = 0n;
            } else { h = mix(h, 0); }
          }
        }
        h = mix(h, recCount);
      } else if (code === 39) {
        stats.sprites++;
        const spId = data.readUInt16LE(pStart);
        const spFrames = data.readUInt16LE(pStart + 2);
        h = mix(h, 39);
        h = mix(h, spId);
        h = mix(h, spFrames);
        foldTagList(data, pStart + 4, pEnd, depth + 1);
      } else {
        throw new Error('unexpected tag code ' + code);
      }
    }
    h = mix(h, tagCount);
  }

  foldTagList(buf, tagsStart, bodyEnd, 0);
  if (stats.tags === 0 || stats.shapes === 0 || stats.sprites === 0 || stats.frames === 0) {
    return { checksum: REJECTED, stats };
  }
  h = mix(h, stats.shapes);
  h = mix(h, stats.sprites);
  h = mix(h, stats.frames);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, stats };
}

const fixture = buildSwfFixture();
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash('sha256').update(fixture).digest('hex');
const { checksum, stats } = oracleFold(fixture);

console.log(`Generated ${OUT_PATH}`);
console.log(`Size:     ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:  ${sha256}`);
console.log(`Stats:    ${JSON.stringify(stats)}`);
console.log(`Oracle:   0x${checksum.toString(16).padStart(16, '0')} (${checksum.toString(10)})`);
