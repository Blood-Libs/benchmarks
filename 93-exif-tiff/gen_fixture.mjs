#!/usr/bin/env node
// Deterministic EXIF 2.32 / TIFF 6.0 (JPEG APP1 + raw TIFF, LE II & BE MM) benchmark fixture generator for 93-exif-tiff.
// Format: Concatenated binary records framed as [u32 LE byte_len][image_bytes] (no trailing bytes).
// Generates 120 realistic synthetic JPEG (with optional JFIF APP0 + XMP APP1 before EXIF APP1 + SOS/EOI)
// and raw TIFF images spanning both Little-Endian (II) and Big-Endian (MM), each populated with
// IFD0, ExifIFD, and GPSIFD entries across BYTE, ASCII, SHORT, LONG, RATIONAL, UNDEFINED, and SRATIONAL types.
// Pure deterministic Mulberry32 PRNG — zero Math.random(), zero wall-clock reads.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x93e81f23);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const pad2 = (n) => String(n).padStart(2, '0');

const CAMERAS = [
  { make: 'Fujifilm', model: 'X-T5', lensMake: 'Fujifilm', lens: 'XF 23mm f/1.4 R LM WR', w: 7728, h: 5152 },
  { make: 'Sony', model: 'ILCE-7M4', lensMake: 'Sony', lens: 'FE 35mm F1.4 GM', w: 7008, h: 4672 },
  { make: 'Canon', model: 'EOS R5', lensMake: 'Canon', lens: 'RF 50mm F1.2L USM', w: 8192, h: 5464 },
  { make: 'Nikon', model: 'Z8', lensMake: 'NIKON', lens: 'NIKKOR Z 85mm f/1.2 S', w: 8256, h: 5504 },
  { make: 'Leica', model: 'Q3', lensMake: 'Leica', lens: 'Summilux 28mm f/1.7 ASPH', w: 9520, h: 6336 },
  { make: 'Ricoh', model: 'GR IIIx', lensMake: 'Ricoh', lens: 'GR Lens 26.1mm F2.8', w: 6000, h: 4000 },
];
const SOFTWARES = ['Firmware 4.10', 'Darktable 5.0', 'Capture One 16.4', 'Lightroom Classic 14.2'];
const ARTISTS = ['Leonardo Alonso', 'Clara Santos', 'Kenji Tanaka', 'Elena Novak', 'Marco Rossi'];
const LOCATIONS = [
  { name: 'Sao Paulo, BR', latRef: 'S', lat: [23, 33, 180], lonRef: 'W', lon: [46, 37, 5990], altRef: 0, alt: [7605, 10], tz: '-03:00' },
  { name: 'Tokyo, JP', latRef: 'N', lat: [35, 40, 3432], lonRef: 'E', lon: [139, 45, 130], altRef: 0, alt: [412, 10], tz: '+09:00' },
  { name: 'Zurich, CH', latRef: 'N', lat: [47, 22, 3684], lonRef: 'E', lon: [8, 32, 2976], altRef: 0, alt: [4080, 10], tz: '+01:00' },
  { name: 'Dead Sea, IL', latRef: 'N', lat: [31, 33, 3240], lonRef: 'E', lon: [35, 28, 2316], altRef: 1, alt: [4305, 10], tz: '+02:00' },
  { name: 'Seattle, US', latRef: 'N', lat: [47, 36, 2232], lonRef: 'W', lon: [122, 19, 5556], altRef: 0, alt: [560, 10], tz: '-08:00' },
  { name: 'Sydney, AU', latRef: 'S', lat: [33, 52, 768], lonRef: 'E', lon: [151, 12, 3348], altRef: 0, alt: [195, 10], tz: '+11:00' },
];
const EXPOSURES = [[1, 8000], [1, 2000], [1, 500], [1, 250], [1, 125], [1, 60], [1, 15]];
const APERTURES = [[14, 10], [18, 10], [20, 10], [28, 10], [40, 10], [56, 10], [80, 10]];
const ISOS = [100, 160, 200, 400, 800, 1600, 3200, 6400];
const FOCALS = [[230, 10, 35], [280, 10, 28], [350, 10, 35], [500, 10, 50], [850, 10, 85]];
const BIASES = [[-6, 3], [-2, 3], [-1, 3], [0, 1], [1, 3], [2, 3], [3, 3]];

function writeU16(buf, off, val, le) {
  if (le) buf.writeUInt16LE(val, off);
  else buf.writeUInt16BE(val, off);
}
function writeU32(buf, off, val, le) {
  if (le) buf.writeUInt32LE(val >>> 0, off);
  else buf.writeUInt32BE(val >>> 0, off);
}
function writeI32(buf, off, val, le) {
  if (le) buf.writeInt32LE(val, off);
  else buf.writeInt32BE(val, off);
}

// Encode value bytes for a TIFF entry.
function encodeEntryValue(entry, le) {
  const { type, values } = entry;
  if (type === 1 || type === 7) {
    // BYTE / UNDEFINED
    const b = Buffer.from(values);
    return { count: b.length, raw: b };
  }
  if (type === 2) {
    // ASCII (single NUL-terminated string)
    const b = Buffer.from(values + '\0', 'ascii');
    return { count: b.length, raw: b };
  }
  if (type === 3) {
    // SHORT
    const b = Buffer.alloc(values.length * 2);
    for (let i = 0; i < values.length; i++) writeU16(b, i * 2, values[i], le);
    return { count: values.length, raw: b };
  }
  if (type === 4) {
    // LONG
    const b = Buffer.alloc(values.length * 4);
    for (let i = 0; i < values.length; i++) writeU32(b, i * 4, values[i], le);
    return { count: values.length, raw: b };
  }
  if (type === 5) {
    // RATIONAL ([num, den] pairs)
    const b = Buffer.alloc(values.length * 8);
    for (let i = 0; i < values.length; i++) {
      writeU32(b, i * 8, values[i][0], le);
      writeU32(b, i * 8 + 4, values[i][1], le);
    }
    return { count: values.length, raw: b };
  }
  if (type === 10) {
    // SRATIONAL ([num, den] signed pairs)
    const b = Buffer.alloc(values.length * 8);
    for (let i = 0; i < values.length; i++) {
      writeI32(b, i * 8, values[i][0], le);
      writeI32(b, i * 8 + 4, values[i][1], le);
    }
    return { count: values.length, raw: b };
  }
  throw new Error(`unsupported TIFF type ${type}`);
}

function layoutIfdSize(entries, le) {
  let tableSize = 2 + entries.length * 12 + 4;
  let dataSize = 0;
  const encoded = entries.map((e) => {
    const enc = encodeEntryValue(e, le);
    if (enc.raw.length > 4) {
      dataSize += enc.raw.length + (enc.raw.length & 1); // even-align
    }
    return { tag: e.tag, type: e.type, count: enc.count, raw: enc.raw };
  });
  return { tableSize, totalSize: tableSize + dataSize, encoded };
}

function writeIfd(buf, baseOff, encoded, le) {
  writeU16(buf, baseOff, encoded.length, le);
  let dataOff = baseOff + 2 + encoded.length * 12 + 4;
  for (let i = 0; i < encoded.length; i++) {
    const e = encoded[i];
    const eOff = baseOff + 2 + i * 12;
    writeU16(buf, eOff, e.tag, le);
    writeU16(buf, eOff + 2, e.type, le);
    writeU32(buf, eOff + 4, e.count, le);
    if (e.raw.length <= 4) {
      e.raw.copy(buf, eOff + 8);
    } else {
      writeU32(buf, eOff + 8, dataOff, le);
      e.raw.copy(buf, dataOff);
      dataOff += e.raw.length + (e.raw.length & 1);
    }
  }
  // next_ifd_offset = 0
  writeU32(buf, baseOff + 2 + encoded.length * 12, 0, le);
}

function buildTiffBlock(idx, le) {
  const cam = pick(CAMERAS);
  const loc = pick(LOCATIONS);
  const exp = pick(EXPOSURES);
  const ap = pick(APERTURES);
  const iso = pick(ISOS);
  const foc = pick(FOCALS);
  const bias = pick(BIASES);
  const orient = 1 + (idx % 8);
  const day = pad2(1 + (idx % 28));
  const month = pad2(1 + (idx % 12));
  const hh = pad2((idx * 3) % 24);
  const mm = pad2((idx * 7) % 60);
  const ss = pad2((idx * 11) % 60);
  const dt = `2026:${month}:${day} ${hh}:${mm}:${ss}`;
  const dateOnly = `2026:${month}:${day}`;
  const artist = pick(ARTISTS);

  const exifEntries = [
    { tag: 0x829a, type: 5, values: [exp] },
    { tag: 0x829d, type: 5, values: [ap] },
    { tag: 0x8822, type: 3, values: [1 + (idx % 4)] },
    { tag: 0x8827, type: 3, values: [iso] },
    { tag: 0x9000, type: 7, values: [0x30, 0x32, 0x33, 0x32] }, // "0232"
    { tag: 0x9003, type: 2, values: dt },
    { tag: 0x9011, type: 2, values: loc.tz },
    { tag: 0x9204, type: 10, values: [bias] },
    { tag: 0x9207, type: 3, values: [5] },
    { tag: 0x9209, type: 3, values: [idx % 2 === 0 ? 16 : 0] },
    { tag: 0x920a, type: 5, values: [[foc[0], foc[1]]] },
    { tag: 0xa001, type: 3, values: [1] },
    { tag: 0xa002, type: 4, values: [cam.w] },
    { tag: 0xa003, type: 4, values: [cam.h] },
    { tag: 0xa403, type: 3, values: [idx % 2] },
    { tag: 0xa405, type: 3, values: [foc[2]] },
    { tag: 0xa433, type: 2, values: cam.lensMake },
    { tag: 0xa434, type: 2, values: cam.lens },
  ];

  const gpsEntries = [
    { tag: 0x0000, type: 1, values: [2, 3, 0, 0] },
    { tag: 0x0001, type: 2, values: loc.latRef },
    { tag: 0x0002, type: 5, values: [[loc.lat[0], 1], [loc.lat[1], 1], [loc.lat[2], 100]] },
    { tag: 0x0003, type: 2, values: loc.lonRef },
    { tag: 0x0004, type: 5, values: [[loc.lon[0], 1], [loc.lon[1], 1], [loc.lon[2], 100]] },
    { tag: 0x0005, type: 1, values: [loc.altRef] },
    { tag: 0x0006, type: 5, values: [loc.alt] },
    { tag: 0x0007, type: 5, values: [[Number(hh), 1], [Number(mm), 1], [Number(ss), 1]] },
    { tag: 0x001d, type: 2, values: dateOnly },
  ];

  const ifd0BaseEntries = [
    { tag: 0x0100, type: 4, values: [cam.w] },
    { tag: 0x0101, type: 4, values: [cam.h] },
    { tag: 0x010e, type: 2, values: `Frame #${idx + 1} captured at ${loc.name}` },
    { tag: 0x010f, type: 2, values: cam.make },
    { tag: 0x0110, type: 2, values: cam.model },
    { tag: 0x0112, type: 3, values: [orient] },
    { tag: 0x011a, type: 5, values: [[300, 1]] },
    { tag: 0x011b, type: 5, values: [[300, 1]] },
    { tag: 0x0128, type: 3, values: [2] },
    { tag: 0x0131, type: 2, values: pick(SOFTWARES) },
    { tag: 0x0132, type: 2, values: dt },
    { tag: 0x013b, type: 2, values: artist },
    { tag: 0x8298, type: 2, values: `Copyright 2026 ${artist}` },
    { tag: 0x8769, type: 4, values: [0] }, // ExifIFD offset placeholder
    { tag: 0x8825, type: 4, values: [0] }, // GPSIFD offset placeholder
  ];

  const ifd0Layout = layoutIfdSize(ifd0BaseEntries, le);
  const exifOff = 8 + ifd0Layout.totalSize;
  const exifLayout = layoutIfdSize(exifEntries, le);
  const gpsOff = exifOff + exifLayout.totalSize;
  const gpsLayout = layoutIfdSize(gpsEntries, le);
  const totalLen = gpsOff + gpsLayout.totalSize;

  // Patch real sub-IFD offsets into IFD0 pointers
  ifd0BaseEntries[13].values = [exifOff];
  ifd0BaseEntries[14].values = [gpsOff];
  const ifd0Final = layoutIfdSize(ifd0BaseEntries, le);

  const buf = Buffer.alloc(totalLen);
  if (le) {
    buf[0] = 0x49; buf[1] = 0x49; // "II"
  } else {
    buf[0] = 0x4d; buf[1] = 0x4d; // "MM"
  }
  writeU16(buf, 2, 42, le);
  writeU32(buf, 4, 8, le);

  writeIfd(buf, 8, ifd0Final.encoded, le);
  writeIfd(buf, exifOff, exifLayout.encoded, le);
  writeIfd(buf, gpsOff, gpsLayout.encoded, le);

  return buf;
}

function wrapJpegSegment(markerByte, payload) {
  const seg = Buffer.alloc(4 + payload.length);
  seg[0] = 0xff;
  seg[1] = markerByte;
  seg.writeUInt16BE(payload.length + 2, 2);
  payload.copy(seg, 4);
  return seg;
}

function wrapSyntheticJpeg(tiffBuf, idx) {
  const parts = [Buffer.from([0xff, 0xd8])]; // SOI

  // Optional JFIF APP0
  if (idx % 2 === 0) {
    const jfif = Buffer.from([
      0x4a, 0x46, 0x49, 0x46, 0x00, // "JFIF\0"
      0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00,
    ]);
    parts.push(wrapJpegSegment(0xe0, jfif));
  }

  // Optional XMP APP1 before EXIF APP1 (exercises non-EXIF APP1 skipping)
  if (idx % 3 === 0) {
    const xmp = Buffer.from(
      `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><rdf:RDF id="img-${idx}"/></x:xmpmeta>`,
      'ascii'
    );
    parts.push(wrapJpegSegment(0xe1, xmp));
  }

  // EXIF APP1
  const exifPayload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiffBuf]);
  parts.push(wrapJpegSegment(0xe1, exifPayload));

  // Minimal SOS header + dummy scan bytes + EOI
  const sosHdr = Buffer.from([0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  parts.push(wrapJpegSegment(0xda, sosHdr));
  parts.push(Buffer.from([0x12, 0x34, 0x56, 0x78, 0xff, 0xd9])); // scan + EOI

  return Buffer.concat(parts);
}

const N_IMAGES = 120;
const records = [];
let jpegCount = 0;
let tiffCount = 0;

for (let i = 0; i < N_IMAGES; i++) {
  const le = i % 2 === 0;
  const isJpeg = i % 3 !== 2; // 80 JPEG, 40 raw TIFF
  const tiffBuf = buildTiffBlock(i, le);
  const imgBuf = isJpeg ? wrapSyntheticJpeg(tiffBuf, i) : tiffBuf;
  if (isJpeg) jpegCount++;
  else tiffCount++;

  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(imgBuf.length, 0);
  records.push(hdr, imgBuf);
}

const out = Buffer.concat(records);
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `93-exif-tiff fixture.bin: ${out.length} bytes (${N_IMAGES} images: ${jpegCount} JPEG + ${tiffCount} TIFF, LE+BE), sha256=${sha}`
);
