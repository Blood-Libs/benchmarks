#!/usr/bin/env node
// Deterministic NASA FITS 4.0 multi-HDU fixture generator + independent wire oracle
// for 171-fits-astro (`fits_astro` vs `fitsrs 0.4.1`).
//
// Produces _bench/171-fits-astro/fixture.bin (~242 KiB, exact multiple of 2,880 B):
//   HDU 0 (Primary Image):  2D BITPIX=-32 (f32 BE, 128x128 = 65,536 B) + WCS/observatory cards
//   HDU 1 (IMAGE Ext):      2D BITPIX=16  (i16 BE, 128x128 = 32,768 B) + BSCALE/BZERO
//   HDU 2 (BINTABLE Ext):   Gaia-like stellar catalog, 1,200 stars x 51 B/row = 61,200 B
//                           (ID:K, NAME:16A, RA:D, DEC:D, MAG:E, PARALLAX:E, FLAGS:I, VALID:L)
//   HDU 3 (IMAGE Ext):      2D BITPIX=8   (u8, 128x128 = 16,384 B)
//   HDU 4 (BINTABLE Ext):   Secondary multi-band catalog, 600 objects x 68 B/row = 40,800 B
//                           (OBJ_ID:J, LABEL:12A, GLON:D, GLAT:D, FLUX_AB:2E, VISIB:C,
//                            COV_Z:M, BAND:B, STATUS:I, DETECTED:L)

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const BLOCK = 2880;
const CARD = 80;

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

function alignUp2880(n) {
  const r = n % BLOCK;
  return r === 0 ? n : n + (BLOCK - r);
}

// ---------------------------------------------------------------------------
// FITS 4.0 Card & Block Builder
// ---------------------------------------------------------------------------

function padCard(text) {
  if (text.length > CARD) {
    throw new Error(`Card exceeds 80 chars: ${text}`);
  }
  return Buffer.from(text.padEnd(CARD, ' '), 'ascii');
}

function kwField(kw) {
  return kw.padEnd(8, ' ');
}

function cardLogical(kw, val, comment = null) {
  const v = (val ? 'T' : 'F').padStart(20, ' ');
  let line = `${kwField(kw)}= ${v}`;
  if (comment !== null) line += ` / ${comment}`;
  return padCard(line);
}

function cardInt(kw, val, comment = null) {
  const v = String(val).padStart(20, ' ');
  let line = `${kwField(kw)}= ${v}`;
  if (comment !== null) line += ` / ${comment}`;
  return padCard(line);
}

function cardFloatRaw(kw, lit, comment = null) {
  const v = lit.padStart(20, ' ');
  let line = `${kwField(kw)}= ${v}`;
  if (comment !== null) line += ` / ${comment}`;
  return padCard(line);
}

function cardString(kw, val, comment = null) {
  const inner = val.length > 0 && val.length < 8 ? val.padEnd(8, ' ') : val;
  let line = `${kwField(kw)}= '${inner}'`;
  if (comment !== null) {
    if (line.length < 30) line = line.padEnd(30, ' ');
    line += ` / ${comment}`;
  }
  return padCard(line);
}

function cardComment(text) {
  return padCard(`COMMENT ${text}`);
}

function cardHistory(text) {
  return padCard(`HISTORY ${text}`);
}

function cardEnd() {
  return padCard('END');
}

function fitsChecksumU32(buf) {
  let acc = 0n;
  const full = buf.length & ~3;
  for (let i = 0; i < full; i += 4) {
    acc += BigInt(buf.readUInt32BE(i));
  }
  if (full < buf.length) {
    const b0 = buf[full] << 24;
    const b1 = full + 1 < buf.length ? buf[full + 1] << 16 : 0;
    const b2 = full + 2 < buf.length ? buf[full + 2] << 8 : 0;
    acc += BigInt((b0 | b1 | b2) >>> 0);
  }
  acc = (acc & 0xffffffffn) + (acc >> 32n);
  acc = (acc & 0xffffffffn) + (acc >> 32n);
  return Number(acc & 0xffffffffn);
}

function buildHdu(cards, dataBuf) {
  const paddedDataLen = alignUp2880(dataBuf.length);
  const paddedData = Buffer.alloc(paddedDataLen, 0);
  dataBuf.copy(paddedData, 0);
  const datasum = fitsChecksumU32(paddedData);

  const allCards = [
    ...cards,
    cardString('DATASUM', String(datasum), 'data unit 32-bit checksum'),
    cardEnd(),
  ];
  const rawHdr = Buffer.concat(allCards);
  const paddedHdrLen = alignUp2880(rawHdr.length);
  const paddedHdr = Buffer.alloc(paddedHdrLen, 0x20);
  rawHdr.copy(paddedHdr, 0);
  return Buffer.concat([paddedHdr, paddedData]);
}

// ---------------------------------------------------------------------------
// Build Deterministic Multi-HDU Astronomical FITS File
// ---------------------------------------------------------------------------

function buildFixture() {
  const rng = makeRng(0x171f1754);

  // HDU 0: Primary 2D f32 science image (128x128 = 16,384 px = 65,536 B)
  const w0 = 128, h0 = 128;
  const img0 = Buffer.alloc(w0 * h0 * 4);
  for (let y = 0; y < h0; y++) {
    for (let x = 0; x < w0; x++) {
      const dx = x - 64;
      const dy = y - 64;
      const r2 = dx * dx + dy * dy;
      const noise = ((rng() & 0xffff) / 65536.0 - 0.5) * 4.0;
      const val = Math.fround(1000.0 * Math.exp(-r2 / 320.0) + 12.5 + noise);
      img0.writeFloatBE(val, (y * w0 + x) * 4);
    }
  }
  const hdu0 = buildHdu([
    cardLogical('SIMPLE', true, 'conforms to NASA FITS 4.0 standard'),
    cardInt('BITPIX', -32, 'IEEE 754 single-precision float'),
    cardInt('NAXIS', 2, '2D science image'),
    cardInt('NAXIS1', w0, 'image width in pixels'),
    cardInt('NAXIS2', h0, 'image height in pixels'),
    cardLogical('EXTEND', true, 'FITS extensions follow'),
    cardString('OBJECT', 'M51_WHIRLPOOL', 'astronomical target'),
    cardString('TELESCOP', 'JWST', 'space observatory'),
    cardString('INSTRUME', 'NIRCAM', 'imaging instrument'),
    cardFloatRaw('CRPIX1', '64.5', 'WCS reference pixel X'),
    cardFloatRaw('CRPIX2', '64.5', 'WCS reference pixel Y'),
    cardFloatRaw('CRVAL1', '202.469575', 'RA at reference pixel [deg]'),
    cardFloatRaw('CRVAL2', '47.195258', 'DEC at reference pixel [deg]'),
    cardFloatRaw('CDELT1', '-2.50000000000000D-04', 'plate scale X [deg/pix]'),
    cardFloatRaw('CDELT2', '2.50000000000000D-04', 'plate scale Y [deg/pix]'),
    cardString('CTYPE1', 'RA---TAN', 'gnomonic RA projection'),
    cardString('CTYPE2', 'DEC--TAN', 'gnomonic DEC projection'),
    cardFloatRaw('BSCALE', '1.0', 'linear flux scale'),
    cardFloatRaw('BZERO', '0.0', 'linear flux offset'),
    cardComment('Synthetic benchmark deep-field frame for fits_astro vs fitsrs 0.4.1'),
    cardHistory('Pipeline stage 1: bias subtraction and flat-fielding'),
    cardHistory('Pipeline stage 2: astrometric WCS solution locked to Gaia DR3'),
  ], img0);

  // HDU 1: Image Extension 2D i16 (128x128 = 32,768 B)
  const w1 = 128, h1 = 128;
  const img1 = Buffer.alloc(w1 * h1 * 2);
  for (let i = 0; i < w1 * h1; i++) {
    const raw = ((rng() & 0xffff) - 32768);
    img1.writeInt16BE(raw, i * 2);
  }
  const hdu1 = buildHdu([
    cardString('XTENSION', 'IMAGE   ', 'image extension'),
    cardInt('BITPIX', 16, 'signed 16-bit integer pixels'),
    cardInt('NAXIS', 2, '2D calibration frame'),
    cardInt('NAXIS1', w1, 'width'),
    cardInt('NAXIS2', h1, 'height'),
    cardInt('PCOUNT', 0, 'no random parameters'),
    cardInt('GCOUNT', 1, 'single group'),
    cardString('EXTNAME', 'CALIB_I16', 'extension name'),
    cardFloatRaw('BSCALE', '1.0', 'unsigned-16 linear scale'),
    cardFloatRaw('BZERO', '32768.0', 'unsigned-16 zero offset'),
    cardComment('Calibration exposure map in BITPIX=16'),
  ], img1);

  // HDU 2: BINTABLE Extension — Gaia-like stellar catalog (1,200 stars x 51 B = 61,200 B)
  // Columns: ID:K(8), NAME:16A(16), RA:D(8), DEC:D(8), MAG:E(4), PARALLAX:E(4), FLAGS:I(2), VALID:L(1)
  const nStars = 1200;
  const rowW2 = 51;
  const bt2 = Buffer.alloc(nStars * rowW2);
  for (let r = 0; r < nStars; r++) {
    const base = r * rowW2;
    const id = 4200000000000000000n + BigInt(r) * 104729n + BigInt(rng() & 0xfff);
    bt2.writeBigInt64BE(id, base + 0);

    const name = `GAIA_DR3_${String(r + 1).padStart(7, '0')}`; // exact 16 ASCII bytes
    bt2.write(name, base + 8, 16, 'ascii');

    const ra = (rng() / 4294967296.0) * 360.0;
    const dec = (rng() / 4294967296.0) * 180.0 - 90.0;
    bt2.writeDoubleBE(ra, base + 24);
    bt2.writeDoubleBE(dec, base + 32);

    const mag = Math.fround(6.0 + (rng() / 4294967296.0) * 15.0);
    const plx = Math.fround(0.05 + (rng() / 4294967296.0) * 50.0);
    bt2.writeFloatBE(mag, base + 40);
    bt2.writeFloatBE(plx, base + 44);

    const flags = ((rng() & 0x3fff) - 8192);
    bt2.writeInt16BE(flags, base + 48);

    // FITS 4.0 §7.3.3.1: 'T' (0x54) for true, 0x00 for null/unvalidated
    // (guarantees 100% parity with fitsrs 0.4.1's `byte != 0` Logical decode).
    bt2[base + 50] = (rng() % 5 !== 0) ? 0x54 : 0x00;
  }
  const hdu2 = buildHdu([
    cardString('XTENSION', 'BINTABLE', 'binary table extension'),
    cardInt('BITPIX', 8, '8-bit bytes'),
    cardInt('NAXIS', 2, '2D binary table'),
    cardInt('NAXIS1', rowW2, 'row width in bytes'),
    cardInt('NAXIS2', nStars, 'number of catalog rows'),
    cardInt('PCOUNT', 0, 'no heap'),
    cardInt('GCOUNT', 1, 'single group'),
    cardInt('TFIELDS', 8, 'number of columns'),
    cardString('EXTNAME', 'GAIA_CATALOG', 'stellar catalog'),
    cardString('TTYPE1', 'ID', 'Gaia source identifier'),
    cardString('TFORM1', 'K', '64-bit signed integer'),
    cardString('TTYPE2', 'NAME', 'catalog designation'),
    cardString('TFORM2', '16A', '16-byte ASCII string'),
    cardString('TTYPE3', 'RA', 'right ascension ICRS'),
    cardString('TFORM3', 'D', '64-bit float'),
    cardString('TUNIT3', 'deg', 'degrees'),
    cardString('TTYPE4', 'DEC', 'declination ICRS'),
    cardString('TFORM4', 'D', '64-bit float'),
    cardString('TUNIT4', 'deg', 'degrees'),
    cardString('TTYPE5', 'MAG', 'G-band apparent magnitude'),
    cardString('TFORM5', 'E', '32-bit float'),
    cardString('TUNIT5', 'mag', 'magnitudes'),
    cardString('TTYPE6', 'PARALLAX', 'trigonometric parallax'),
    cardString('TFORM6', 'E', '32-bit float'),
    cardString('TUNIT6', 'mas', 'milliarcseconds'),
    cardString('TTYPE7', 'FLAGS', 'astrometric quality bitmask'),
    cardString('TFORM7', 'I', '16-bit signed integer'),
    cardString('TTYPE8', 'VALID', 'astrometric solution valid'),
    cardString('TFORM8', 'L', 'logical'),
    cardComment('Gaia-like astrometric source table (1,200 stars)'),
  ], bt2);

  // HDU 3: Image Extension 2D u8 (128x128 = 16,384 B)
  const w3 = 128, h3 = 128;
  const img3 = Buffer.alloc(w3 * h3);
  for (let i = 0; i < w3 * h3; i++) {
    img3[i] = (rng() ^ (i * 37)) & 0xff;
  }
  const hdu3 = buildHdu([
    cardString('XTENSION', 'IMAGE   ', 'image extension'),
    cardInt('BITPIX', 8, 'unsigned 8-bit data quality mask'),
    cardInt('NAXIS', 2, '2D mask'),
    cardInt('NAXIS1', w3, 'width'),
    cardInt('NAXIS2', h3, 'height'),
    cardInt('PCOUNT', 0, 'no parameters'),
    cardInt('GCOUNT', 1, 'single group'),
    cardString('EXTNAME', 'DQ_MASK', 'data quality mask'),
    cardComment('Pixel-level cosmic-ray and saturation bitmask'),
  ], img3);

  // HDU 4: BINTABLE Extension — Secondary multi-band catalog (600 objects x 68 B = 40,800 B)
  // Columns: OBJ_ID:J(4), LABEL:12A(12), GLON:D(8), GLAT:D(8), FLUX_AB:2E(8),
  //          VISIB:C(8), COV_Z:M(16), BAND:B(1), STATUS:I(2), DETECTED:L(1)
  const nObjs = 600;
  const rowW4 = 68;
  const bt4 = Buffer.alloc(nObjs * rowW4);
  for (let r = 0; r < nObjs; r++) {
    const base = r * rowW4;
    const objId = ((r * 7919) ^ (rng() & 0xffff)) | 0;
    bt4.writeInt32BE(objId, base + 0);

    const label = `SRC_${String(r + 1).padStart(4, '0')}_X01`; // exact 12 ASCII bytes
    bt4.write(label, base + 4, 12, 'ascii');

    bt4.writeDoubleBE((rng() / 4294967296.0) * 360.0, base + 16);
    bt4.writeDoubleBE((rng() / 4294967296.0) * 180.0 - 90.0, base + 24);

    bt4.writeFloatBE(Math.fround(0.1 + (rng() / 4294967296.0) * 250.0), base + 32);
    bt4.writeFloatBE(Math.fround(0.1 + (rng() / 4294967296.0) * 250.0), base + 36);

    // Complex f32 (C)
    bt4.writeFloatBE(Math.fround((rng() / 4294967296.0) * 20.0 - 10.0), base + 40);
    bt4.writeFloatBE(Math.fround((rng() / 4294967296.0) * 20.0 - 10.0), base + 44);

    // Complex f64 (M)
    bt4.writeDoubleBE((rng() / 4294967296.0) * 100.0 - 50.0, base + 48);
    bt4.writeDoubleBE((rng() / 4294967296.0) * 100.0 - 50.0, base + 56);

    bt4[base + 64] = rng() & 0xff;
    bt4.writeInt16BE(((rng() & 0xfff) - 2048), base + 65);
    bt4[base + 67] = (rng() % 3 !== 0) ? 0x54 : 0x00;
  }
  const hdu4 = buildHdu([
    cardString('XTENSION', 'BINTABLE', 'binary table extension'),
    cardInt('BITPIX', 8, '8-bit bytes'),
    cardInt('NAXIS', 2, '2D binary table'),
    cardInt('NAXIS1', rowW4, 'row width in bytes'),
    cardInt('NAXIS2', nObjs, 'number of objects'),
    cardInt('PCOUNT', 0, 'no heap'),
    cardInt('GCOUNT', 1, 'single group'),
    cardInt('TFIELDS', 10, 'number of columns'),
    cardString('EXTNAME', 'RADIO_OPT_CAT', 'secondary multi-band catalog'),
    cardString('TTYPE1', 'OBJ_ID', '32-bit object id'),
    cardString('TFORM1', 'J', '32-bit signed integer'),
    cardString('TTYPE2', 'LABEL', 'source label'),
    cardString('TFORM2', '12A', '12-byte ASCII string'),
    cardString('TTYPE3', 'GLON', 'galactic longitude'),
    cardString('TFORM3', 'D', '64-bit float'),
    cardString('TTYPE4', 'GLAT', 'galactic latitude'),
    cardString('TFORM4', 'D', '64-bit float'),
    cardString('TTYPE5', 'FLUX_AB', 'dual-band flux pair'),
    cardString('TFORM5', '2E', '2 x 32-bit float'),
    cardString('TTYPE6', 'VISIB', 'interferometric visibility'),
    cardString('TFORM6', 'C', 'complex f32'),
    cardString('TTYPE7', 'COV_Z', 'complex covariance'),
    cardString('TFORM7', 'M', 'complex f64'),
    cardString('TTYPE8', 'BAND', 'filter band code'),
    cardString('TFORM8', 'B', 'unsigned byte'),
    cardString('TTYPE9', 'STATUS', 'pipeline status code'),
    cardString('TFORM9', 'I', '16-bit signed integer'),
    cardString('TTYPE10', 'DETECTED', 'detection flag'),
    cardString('TFORM10', 'L', 'logical'),
    cardComment('Secondary multi-band catalog exercising J/A/D/2E/C/M/B/I/L'),
  ], bt4);

  return Buffer.concat([hdu0, hdu1, hdu2, hdu3, hdu4]);
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (FNV-1a 64-bit parity specification)
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

const f64TmpBuf = Buffer.alloc(8);
function f64Bits(x) {
  f64TmpBuf.writeDoubleBE(x, 0);
  return f64TmpBuf.readBigUInt64BE(0);
}

function parseBinTformJs(str) {
  const s = str.trim();
  let p = 0;
  while (p < s.length && s[p] >= '0' && s[p] <= '9') p++;
  const repeat = p === 0 ? 1 : Number(s.slice(0, p));
  const code = s[p];
  return { code, repeat };
}

function oracleOneCall(buf) {
  let pos = 0;
  let h = FNV_OFFSET;
  let hduCount = 0;

  while (pos < buf.length) {
    const isPrimary = hduCount === 0;
    const cards = [];
    let foundEnd = false;

    while (pos + CARD <= buf.length) {
      const card = buf.subarray(pos, pos + CARD);
      pos += CARD;
      const kw = card.subarray(0, 8).toString('ascii').trim();
      if (kw === '') {
        const txt = card.subarray(8, 80).toString('ascii').trimEnd();
        if (txt.length === 0) cards.push({ kind: 'blank' });
        else cards.push({ kind: 'comment', text: txt });
      } else if (kw === 'END') {
        cards.push({ kind: 'end' });
        foundEnd = true;
        break;
      } else if (kw === 'COMMENT') {
        cards.push({ kind: 'comment', text: card.subarray(8, 80).toString('ascii').trimEnd() });
      } else if (kw === 'HISTORY') {
        cards.push({ kind: 'history', text: card.subarray(8, 80).toString('ascii').trimEnd() });
      } else if (card[8] === 0x3d && card[9] === 0x20) {
        const field = card.subarray(10, 80).toString('ascii');
        const trimmedStart = field.trimStart();
        if (trimmedStart.startsWith("'")) {
          let i = 1;
          let out = '';
          while (i < trimmedStart.length) {
            if (trimmedStart[i] === "'") {
              if (i + 1 < trimmedStart.length && trimmedStart[i + 1] === "'") {
                out += "'";
                i += 2;
              } else {
                break;
              }
            } else {
              out += trimmedStart[i++];
            }
          }
          const finalStr = out.length === 0 ? '' : (out.trimEnd().length === 0 ? ' ' : out.trimEnd());
          cards.push({ kind: 'value', name: kw, vtype: 'string', val: finalStr });
        } else {
          const slash = trimmedStart.indexOf('/');
          const rawVal = (slash >= 0 ? trimmedStart.slice(0, slash) : trimmedStart).trim();
          if (rawVal === '') {
            cards.push({ kind: 'value', name: kw, vtype: 'undef' });
          } else if (rawVal === 'T' || rawVal === 'F') {
            cards.push({ kind: 'value', name: kw, vtype: 'logical', val: rawVal === 'T' });
          } else if (/^[+-]?\d+$/.test(rawVal)) {
            cards.push({ kind: 'value', name: kw, vtype: 'int', val: BigInt(rawVal) });
          } else {
            const norm = rawVal.replace(/[Dd]/g, 'E');
            const fv = Number(norm);
            cards.push({ kind: 'value', name: kw, vtype: 'float', val: fv });
          }
        }
      } else {
        return REJECTED;
      }
    }
    if (!foundEnd) return REJECTED;

    // Advance to 2,880-byte boundary
    const remHdr = pos % BLOCK;
    if (remHdr !== 0) pos += BLOCK - remHdr;
    const dataOffset = pos;

    // Structural map
    const map = new Map();
    for (const c of cards) {
      if (c.kind === 'value') map.set(c.name, c);
    }

    let kindTag;
    if (isPrimary) {
      if (!map.get('SIMPLE') || map.get('SIMPLE').val !== true) return REJECTED;
      kindTag = 0;
    } else {
      const xt = map.get('XTENSION')?.val;
      if (xt === 'IMAGE' || xt === 'IUEIMAGE') kindTag = 1;
      else if (xt === 'BINTABLE') kindTag = 2;
      else if (xt === 'TABLE') kindTag = 3;
      else return REJECTED;
    }

    const bitpix = Number(map.get('BITPIX').val);
    const naxis = Number(map.get('NAXIS').val);
    const axes = [];
    for (let a = 1; a <= naxis; a++) {
      axes.push(Number(map.get(`NAXIS${a}`).val));
    }
    const pcount = map.has('PCOUNT') ? Number(map.get('PCOUNT').val) : 0;
    const gcount = map.has('GCOUNT') ? Number(map.get('GCOUNT').val) : 1;

    let dataByteLen = 0;
    if (kindTag === 0 || kindTag === 1) {
      const nPix = axes.length === 0 ? 0 : axes.reduce((a, b) => a * b, 1);
      dataByteLen = (Math.abs(bitpix) / 8) * gcount * (pcount + nPix);
    } else if (kindTag === 2) {
      dataByteLen = axes[0] * axes[1] + pcount;
    } else {
      dataByteLen = axes[0] * axes[1];
    }

    // 1. Fold HDU metadata
    h = mix(h, kindTag);
    h = mix(h, dataOffset);
    h = mix(h, dataByteLen);

    // 2. Fold all cards in exact order
    for (const c of cards) {
      if (c.kind === 'value') {
        h = mix(h, 1);
        const nb = Buffer.from(c.name, 'ascii');
        h = mix(h, nb.length);
        h = foldBytes(h, nb);
        if (c.vtype === 'logical') {
          h = mix(h, 10);
          h = mix(h, c.val ? 1 : 0);
        } else if (c.vtype === 'int') {
          h = mix(h, 11);
          h = mix(h, c.val & MASK64);
        } else if (c.vtype === 'float') {
          h = mix(h, 12);
          h = mix(h, f64Bits(c.val));
        } else if (c.vtype === 'string') {
          const vb = Buffer.from(c.val, 'ascii');
          h = mix(h, 13);
          h = mix(h, vb.length);
          h = foldBytes(h, vb);
        } else {
          h = mix(h, 14);
        }
      } else if (c.kind === 'comment') {
        const tb = Buffer.from(c.text, 'ascii');
        h = mix(h, 2);
        h = mix(h, tb.length);
        h = foldBytes(h, tb);
      } else if (c.kind === 'history') {
        const tb = Buffer.from(c.text, 'ascii');
        h = mix(h, 3);
        h = mix(h, tb.length);
        h = foldBytes(h, tb);
      } else if (c.kind === 'blank') {
        h = mix(h, 4);
      } else if (c.kind === 'end') {
        h = mix(h, 5);
      }
    }
    h = mix(h, cards.length);

    // 3. Fold all pixels or all binary table cells
    const dataSlice = buf.subarray(dataOffset, dataOffset + dataByteLen);
    if (kindTag === 0 || kindTag === 1) {
      h = mix(h, BigInt(bitpix) & MASK64);
      h = mix(h, axes.length);
      for (const ax of axes) h = mix(h, ax);
      const nPix = axes.length === 0 ? 0 : axes.reduce((a, b) => a * b, 1);
      h = mix(h, nPix);

      let pxCount = 0;
      if (bitpix === 8) {
        for (let i = 0; i < nPix; i++) {
          h = mix(h, dataSlice[i]);
          pxCount++;
        }
      } else if (bitpix === 16) {
        for (let i = 0; i < nPix; i++) {
          h = mix(h, dataSlice.readUInt16BE(i * 2));
          pxCount++;
        }
      } else if (bitpix === 32) {
        for (let i = 0; i < nPix; i++) {
          h = mix(h, dataSlice.readUInt32BE(i * 4));
          pxCount++;
        }
      } else if (bitpix === 64) {
        for (let i = 0; i < nPix; i++) {
          h = mix(h, dataSlice.readBigUInt64BE(i * 8));
          pxCount++;
        }
      } else if (bitpix === -32) {
        for (let i = 0; i < nPix; i++) {
          h = mix(h, dataSlice.readUInt32BE(i * 4));
          pxCount++;
        }
      } else if (bitpix === -64) {
        for (let i = 0; i < nPix; i++) {
          h = mix(h, dataSlice.readBigUInt64BE(i * 8));
          pxCount++;
        }
      }
      h = mix(h, pxCount);
    } else if (kindTag === 2) {
      const tfields = Number(map.get('TFIELDS').val);
      const rowWidth = axes[0];
      const numRows = axes[1];
      h = mix(h, tfields);
      h = mix(h, numRows);

      const cols = [];
      let off = 0;
      for (let c = 1; c <= tfields; c++) {
        const tf = parseBinTformJs(map.get(`TFORM${c}`).val);
        cols.push({ ...tf, off });
        const elemBytes = { L: 1, B: 1, I: 2, J: 4, K: 8, A: 1, E: 4, D: 8, C: 8, M: 16 }[tf.code];
        off += tf.repeat * elemBytes;
      }
      if (off !== rowWidth) return REJECTED;

      let cellCount = 0;
      for (let r = 0; r < numRows; r++) {
        const rBase = r * rowWidth;
        for (const col of cols) {
          const cBase = rBase + col.off;
          for (let k = 0; k < col.repeat; k++) {
            switch (col.code) {
              case 'L':
                h = mix(h, 101);
                h = mix(h, dataSlice[cBase + k] !== 0 ? 1 : 0);
                break;
              case 'B':
                h = mix(h, 102);
                h = mix(h, dataSlice[cBase + k]);
                break;
              case 'I':
                h = mix(h, 103);
                h = mix(h, dataSlice.readUInt16BE(cBase + k * 2));
                break;
              case 'J':
                h = mix(h, 104);
                h = mix(h, dataSlice.readUInt32BE(cBase + k * 4));
                break;
              case 'K':
                h = mix(h, 105);
                h = mix(h, dataSlice.readBigUInt64BE(cBase + k * 8));
                break;
              case 'A':
                h = mix(h, 106);
                h = mix(h, dataSlice[cBase + k]);
                break;
              case 'E':
                h = mix(h, 107);
                h = mix(h, dataSlice.readUInt32BE(cBase + k * 4));
                break;
              case 'D':
                h = mix(h, 108);
                h = mix(h, dataSlice.readBigUInt64BE(cBase + k * 8));
                break;
              case 'C':
                h = mix(h, 109);
                h = mix(h, dataSlice.readUInt32BE(cBase + k * 8));
                h = mix(h, dataSlice.readUInt32BE(cBase + k * 8 + 4));
                break;
              case 'M':
                h = mix(h, 110);
                h = mix(h, dataSlice.readBigUInt64BE(cBase + k * 16));
                h = mix(h, dataSlice.readBigUInt64BE(cBase + k * 16 + 8));
                break;
              default:
                return REJECTED;
            }
            cellCount++;
          }
        }
      }
      h = mix(h, cellCount);
    }

    pos = dataOffset + alignUp2880(dataByteLen);
    hduCount++;
  }

  if (hduCount === 0) return REJECTED;
  h = mix(h, hduCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

const fixture1 = buildFixture();
const fixture2 = buildFixture();
const sha1 = createHash('sha256').update(fixture1).digest('hex');
const sha2 = createHash('sha256').update(fixture2).digest('hex');
if (sha1 !== sha2) {
  throw new Error(`Non-deterministic fixture: ${sha1} vs ${sha2}`);
}

writeFileSync(OUT_PATH, fixture1);
const cs = oracleOneCall(fixture1);
console.log(JSON.stringify({
  path: OUT_PATH,
  bytes: fixture1.length,
  kib: Number((fixture1.length / 1024).toFixed(2)),
  blocks_2880: fixture1.length / BLOCK,
  sha256: sha1,
  checksum_hex: '0x' + cs.toString(16).padStart(16, '0'),
  checksum_dec: cs.toString(10),
}, null, 2));
