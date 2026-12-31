#!/usr/bin/env node
// Deterministic DICOM PS3.10 benchmark fixture generator + independent Node.js FNV-1a oracle
// Generates _bench/119-dicom-wire/fixture.bin (~200 KiB, 20 complete PS3.10 DICOM files,
// length-prefixed with u32 LE) covering Explicit VR LE, Implicit VR LE, and Explicit VR BE.
// Zero Math.random(), zero Date/wall-clock reads — 100% reproducible byte-for-byte.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const LONG_VRS = new Set(["OB", "OD", "OF", "OL", "OV", "OW", "SQ", "SV", "UC", "UN", "UR", "UT", "UV"]);
const SPACE_PAD_VRS = new Set(["AE", "AS", "CS", "DA", "DS", "DT", "IS", "LO", "LT", "PN", "SH", "ST", "TM", "UC", "UR", "UT"]);
const TEXT_VRS = new Set(["AE", "AS", "CS", "DA", "DS", "DT", "IS", "LO", "LT", "PN", "SH", "ST", "TM", "UC", "UI", "UR", "UT"]);
const MULTI_TEXT_VRS = new Set(["AE", "AS", "CS", "DA", "DS", "DT", "IS", "LO", "PN", "SH", "TM", "UC", "UI"]);

const TS_EXPLICIT_LE = "1.2.840.10008.1.2.1";
const TS_IMPLICIT_LE = "1.2.840.10008.1.2";
const TS_EXPLICIT_BE = "1.2.840.10008.1.2.2";

const UNDEFINED_LEN = 0xffffffff;

function writeU16(buf, off, v, be) {
  if (be) buf.writeUInt16BE(v & 0xffff, off);
  else buf.writeUInt16LE(v & 0xffff, off);
}
function writeU32(buf, off, v, be) {
  if (be) buf.writeUInt32BE(v >>> 0, off);
  else buf.writeUInt32LE(v >>> 0, off);
}

function encodeHeader(group, elem, vr, length, explicit, be) {
  if (group === 0xfffe) {
    const b = Buffer.alloc(8);
    writeU16(b, 0, group, be);
    writeU16(b, 2, elem, be);
    writeU32(b, 4, length, be);
    return b;
  }
  if (!explicit) {
    const b = Buffer.alloc(8);
    writeU16(b, 0, group, false);
    writeU16(b, 2, elem, false);
    writeU32(b, 4, length, false);
    return b;
  }
  if (LONG_VRS.has(vr)) {
    const b = Buffer.alloc(12);
    writeU16(b, 0, group, be);
    writeU16(b, 2, elem, be);
    b.write(vr, 4, 2, "ascii");
    writeU16(b, 6, 0, be);
    writeU32(b, 8, length, be);
    return b;
  }
  const b = Buffer.alloc(8);
  writeU16(b, 0, group, be);
  writeU16(b, 2, elem, be);
  b.write(vr, 4, 2, "ascii");
  writeU16(b, 6, length, be);
  return b;
}

function encodeElemBytes(group, elem, vr, payload, explicit, be) {
  let body = payload;
  if ((body.length & 1) === 1) {
    const pad = SPACE_PAD_VRS.has(vr) ? 0x20 : 0x00;
    body = Buffer.concat([body, Buffer.from([pad])]);
  }
  return Buffer.concat([encodeHeader(group, elem, vr, body.length, explicit, be), body]);
}

function encodeStr(group, elem, vr, text, explicit, be) {
  return encodeElemBytes(group, elem, vr, Buffer.from(text, "ascii"), explicit, be);
}

function encodeU16s(group, elem, vr, vals, explicit, be) {
  const b = Buffer.alloc(vals.length * 2);
  for (let i = 0; i < vals.length; i++) {
    if (be) b.writeUInt16BE(vals[i] & 0xffff, i * 2);
    else b.writeUInt16LE(vals[i] & 0xffff, i * 2);
  }
  return encodeElemBytes(group, elem, vr, b, explicit, be);
}

function encodeI16s(group, elem, vr, vals, explicit, be) {
  const b = Buffer.alloc(vals.length * 2);
  for (let i = 0; i < vals.length; i++) {
    if (be) b.writeInt16BE(vals[i], i * 2);
    else b.writeInt16LE(vals[i], i * 2);
  }
  return encodeElemBytes(group, elem, vr, b, explicit, be);
}

function encodeU32s(group, elem, vr, vals, explicit, be) {
  const b = Buffer.alloc(vals.length * 4);
  for (let i = 0; i < vals.length; i++) {
    if (be) b.writeUInt32BE(vals[i] >>> 0, i * 4);
    else b.writeUInt32LE(vals[i] >>> 0, i * 4);
  }
  return encodeElemBytes(group, elem, vr, b, explicit, be);
}

function encodeI32s(group, elem, vr, vals, explicit, be) {
  const b = Buffer.alloc(vals.length * 4);
  for (let i = 0; i < vals.length; i++) {
    if (be) b.writeInt32BE(vals[i], i * 4);
    else b.writeInt32LE(vals[i], i * 4);
  }
  return encodeElemBytes(group, elem, vr, b, explicit, be);
}

function encodeF32s(group, elem, vr, vals, explicit, be) {
  const b = Buffer.alloc(vals.length * 4);
  for (let i = 0; i < vals.length; i++) {
    if (be) b.writeFloatBE(vals[i], i * 4);
    else b.writeFloatLE(vals[i], i * 4);
  }
  return encodeElemBytes(group, elem, vr, b, explicit, be);
}

function encodeF64s(group, elem, vr, vals, explicit, be) {
  const b = Buffer.alloc(vals.length * 8);
  for (let i = 0; i < vals.length; i++) {
    if (be) b.writeDoubleBE(vals[i], i * 8);
    else b.writeDoubleLE(vals[i], i * 8);
  }
  return encodeElemBytes(group, elem, vr, b, explicit, be);
}

function encodeATs(group, elem, tags, explicit, be) {
  const b = Buffer.alloc(tags.length * 4);
  for (let i = 0; i < tags.length; i++) {
    writeU16(b, i * 4, tags[i][0], be);
    writeU16(b, i * 4 + 2, tags[i][1], be);
  }
  return encodeElemBytes(group, elem, "AT", b, explicit, be);
}

function encodeSeq(group, elem, itemBufs, explicit, be, undefSeq, undefItems) {
  const parts = [];
  for (const itemBody of itemBufs) {
    if (undefItems) {
      parts.push(encodeHeader(0xfffe, 0xe000, "UN", UNDEFINED_LEN, explicit, be));
      parts.push(itemBody);
      parts.push(encodeHeader(0xfffe, 0xe00d, "UN", 0, explicit, be));
    } else {
      parts.push(encodeHeader(0xfffe, 0xe000, "UN", itemBody.length, explicit, be));
      parts.push(itemBody);
    }
  }
  if (undefSeq) {
    const hdr = encodeHeader(group, elem, "SQ", UNDEFINED_LEN, explicit, be);
    const delim = encodeHeader(0xfffe, 0xe0dd, "UN", 0, explicit, be);
    return Buffer.concat([hdr, ...parts, delim]);
  }
  const seqBody = Buffer.concat(parts);
  const hdr = encodeHeader(group, elem, "SQ", seqBody.length, explicit, be);
  return Buffer.concat([hdr, seqBody]);
}

function buildDicomFile(idx, rng) {
  // 8 Explicit VR LE, 6 Implicit VR LE, 6 Explicit VR BE
  let tsUid, explicit, be;
  if (idx < 8) {
    tsUid = TS_EXPLICIT_LE;
    explicit = true;
    be = false;
  } else if (idx < 14) {
    tsUid = TS_IMPLICIT_LE;
    explicit = false;
    be = false;
  } else {
    tsUid = TS_EXPLICIT_BE;
    explicit = true;
    be = true;
  }

  const modalities = ["CT", "MR", "CR"];
  const sopClasses = [
    "1.2.840.10008.5.1.4.1.1.2", // CT Image Storage
    "1.2.840.10008.5.1.4.1.1.4", // MR Image Storage
    "1.2.840.10008.5.1.4.1.1.1", // CR Image Storage
  ];
  const bodyParts = ["CHEST", "HEAD", "ABDOMEN", "SPINE", "PELVIS"];
  const physicians = ["Alonso^Leonardo^MD", "Silva^Carlos^MD", "Santos^Ana^MD", "Lima^Beatriz^MD"];
  const hospitals = ["Central Imaging Hospital", "Metro Radiology Clinic", "University Medical Center"];

  const modIdx = idx % 3;
  const modality = modalities[modIdx];
  const sopClass = sopClasses[modIdx];
  const sopInstance = `1.2.826.0.1.3680043.10.119.${1000 + idx}.${100 + (rng() % 900)}`;
  const studyUid = `1.2.826.0.1.3680043.10.119.200.${10 + (idx >> 1)}`;
  const seriesUid = `1.2.826.0.1.3680043.10.119.300.${10 + idx}`;
  const frameUid = `1.2.826.0.1.3680043.10.119.400.${10 + (idx >> 1)}`;
  const day = String(1 + (idx % 28)).padStart(2, "0");
  const hour = String(8 + (idx % 12)).padStart(2, "0");
  const min = String((idx * 7) % 60).padStart(2, "0");
  const sec = String((idx * 13) % 60).padStart(2, "0");

  // 128-byte preamble + "DICM"
  const preamble = Buffer.alloc(128, 0);
  for (let i = 0; i < 16; i++) preamble[i] = (idx * 17 + i) & 0xff;
  const magic = Buffer.from("DICM", "ascii");

  // File Meta Group (always Explicit VR LE)
  const metaElems = [
    encodeElemBytes(0x0002, 0x0001, "OB", Buffer.from([0x00, 0x01]), true, false),
    encodeStr(0x0002, 0x0002, "UI", sopClass, true, false),
    encodeStr(0x0002, 0x0003, "UI", sopInstance, true, false),
    encodeStr(0x0002, 0x0010, "UI", tsUid, true, false),
    encodeStr(0x0002, 0x0012, "UI", "1.2.826.0.1.3680043.10.119", true, false),
    encodeStr(0x0002, 0x0013, "SH", `DICOM_BENCH_${String(idx).padStart(2, "0")}`, true, false),
  ];
  const metaBody = Buffer.concat(metaElems);
  const metaLenElem = encodeU32s(0x0002, 0x0000, "UL", [metaBody.length], true, false);

  // Nested SQ #1: (0008,1140) ReferencedImageSequence (2 items, alternating defined / undefined)
  const refItems = [0, 1].map((k) =>
    Buffer.concat([
      encodeStr(0x0008, 0x1150, "UI", sopClass, explicit, be),
      encodeStr(0x0008, 0x1155, "UI", `1.2.826.0.1.3680043.10.119.800.${idx}.${k}`, explicit, be),
    ]),
  );
  const sqRefImg = encodeSeq(0x0008, 0x1140, refItems, explicit, be, (idx & 1) === 1, (idx & 2) === 2);

  // Nested SQ #2 (2 levels deep!): (0008,2218) AnatomicRegionSequence -> (0008,2112) SourceImageSequence
  const srcImgItem = Buffer.concat([
    encodeStr(0x0008, 0x1150, "UI", sopClass, explicit, be),
    encodeStr(0x0008, 0x1155, "UI", `1.2.826.0.1.3680043.10.119.900.${idx}`, explicit, be),
  ]);
  const innerSrcSeq = encodeSeq(0x0008, 0x2112, [srcImgItem], explicit, be, false, false);
  const anatItem = Buffer.concat([
    encodeStr(0x0008, 0x0100, "SH", `T-D${3000 + idx}`, explicit, be),
    encodeStr(0x0008, 0x0102, "SH", "SRT", explicit, be),
    encodeStr(0x0008, 0x0104, "LO", bodyParts[idx % bodyParts.length], explicit, be),
    innerSrcSeq,
  ]);
  // Always undefined outer length with undefined item length to exercise FFFE,E00D + FFFE,E0DD in every TS!
  const sqAnat = encodeSeq(0x0008, 0x2218, [anatItem], explicit, be, true, true);

  // Nested SQ #3: (0040,0260) PerformedProtocolCodeSequence (2 items, alternating defined / undefined)
  const protoItems = [0, 1].map((k) =>
    Buffer.concat([
      encodeStr(0x0008, 0x0100, "SH", `P-${100 + idx * 2 + k}`, explicit, be),
      encodeStr(0x0008, 0x0102, "SH", "DCM", explicit, be),
      encodeStr(0x0008, 0x0104, "LO", k === 0 ? "Standard Acquisition" : "Soft Tissue Recon", explicit, be),
    ]),
  );
  const sqProto = encodeSeq(0x0040, 0x0260, protoItems, explicit, be, (idx % 3) === 0, false);

  // Pixel matrix: mix rectangular 64x48 (6144B) and square 64x64 (8192B) of 16-bit OW pixels -> ~192 KiB total across 20 files!
  const rows = 64;
  const cols = (idx % 3) === 0 ? 48 : 64;
  const pixelWords = new Array(rows * cols);
  for (let p = 0; p < pixelWords.length; p++) {
    pixelWords[p] = rng() & 0x0fff; // 12-bit stored inside 16-bit allocated
  }

  // Deterministic 32-byte ICCProfile OB payload
  const iccBuf = Buffer.alloc(32);
  for (let b = 0; b < 32; b++) iccBuf[b] = rng() & 0xff;

  const thicknessF32 = Math.fround(15.25 + idx * 0.75);
  const rFlags = ((0x00010000 + idx * 137) >>> 0);
  const refX0 = -4096 + idx * 123;
  const v0 = -1500 + idx * 45;
  const v1 = 1200 + idx * 33;
  const rwIntercept = -1024.0 + idx * 0.5;
  const rwSlope = 1.0 + idx * 0.0625;

  // All 45 top-level clinical elements in strictly ascending (group, element) order!
  const dsElems = [
    encodeStr(0x0008, 0x0005, "CS", "ISO_IR 100", explicit, be),
    encodeStr(0x0008, 0x0008, "CS", "ORIGINAL\\PRIMARY\\AXIAL", explicit, be),
    encodeStr(0x0008, 0x0016, "UI", sopClass, explicit, be),
    encodeStr(0x0008, 0x0018, "UI", sopInstance, explicit, be),
    encodeStr(0x0008, 0x0020, "DA", `202612${day}`, explicit, be),
    encodeStr(0x0008, 0x0021, "DA", `202612${day}`, explicit, be),
    encodeStr(0x0008, 0x0030, "TM", `${hour}${min}${sec}`, explicit, be),
    encodeStr(0x0008, 0x0031, "TM", `${hour}${min}${sec}`, explicit, be),
    encodeStr(0x0008, 0x0050, "SH", `ACC2026${String(idx + 1).padStart(4, "0")}`, explicit, be),
    encodeStr(0x0008, 0x0060, "CS", modality, explicit, be),
    encodeStr(0x0008, 0x0070, "LO", "BloodMed Imaging Corp", explicit, be),
    encodeStr(0x0008, 0x0080, "LO", hospitals[idx % hospitals.length], explicit, be),
    encodeStr(0x0008, 0x0090, "PN", physicians[idx % physicians.length], explicit, be),
    encodeStr(0x0008, 0x1030, "LO", `${modality} ${bodyParts[idx % bodyParts.length]} ROUTINE`, explicit, be),
    encodeStr(0x0008, 0x103e, "LO", `SERIES ${idx + 1} AXIAL 1.5MM`, explicit, be),
    encodeStr(0x0008, 0x1090, "LO", `ScannerModel-${100 + modIdx * 50}`, explicit, be),
    sqRefImg,
    sqAnat,
    encodeStr(0x0010, 0x0010, "PN", `Synthetic^Patient${String(idx + 1).padStart(2, "0")}^M`, explicit, be),
    encodeStr(0x0010, 0x0020, "LO", `PID-${100000 + idx * 7}`, explicit, be),
    encodeStr(0x0010, 0x0030, "DA", `${1955 + (idx % 40)}0${1 + (idx % 9)}${day}`, explicit, be),
    encodeStr(0x0010, 0x0040, "CS", (idx & 1) === 0 ? "M" : "F", explicit, be),
    encodeStr(0x0010, 0x1010, "AS", `${String(28 + idx).padStart(3, "0")}Y`, explicit, be),
    encodeStr(0x0010, 0x1030, "DS", `${55 + idx * 2}.5`, explicit, be),
    encodeF32s(0x0010, 0x9431, "FL", [thicknessF32], explicit, be),
    encodeStr(0x0018, 0x0015, "CS", bodyParts[idx % bodyParts.length], explicit, be),
    encodeStr(0x0018, 0x0050, "DS", "1.50", explicit, be),
    encodeStr(0x0018, 0x0060, "DS", modIdx === 0 ? "120" : "80", explicit, be),
    encodeStr(0x0018, 0x1030, "LO", `PROTO_${bodyParts[idx % bodyParts.length]}_V2`, explicit, be),
    encodeStr(0x0018, 0x5100, "CS", "HFS", explicit, be),
    encodeU32s(0x0018, 0x6016, "UL", [rFlags], explicit, be),
    encodeI32s(0x0018, 0x6020, "SL", [refX0], explicit, be),
    encodeStr(0x0020, 0x000d, "UI", studyUid, explicit, be),
    encodeStr(0x0020, 0x000e, "UI", seriesUid, explicit, be),
    encodeStr(0x0020, 0x0010, "SH", `ST${1000 + idx}`, explicit, be),
    encodeStr(0x0020, 0x0011, "IS", `${1 + (idx % 4)}`, explicit, be),
    encodeStr(0x0020, 0x0013, "IS", `${idx + 1}`, explicit, be),
    encodeStr(0x0020, 0x0032, "DS", `-140.25\\-135.50\\${(idx * 1.5).toFixed(2)}`, explicit, be),
    encodeStr(0x0020, 0x0037, "DS", "1\\0\\0\\0\\1\\0", explicit, be),
    encodeStr(0x0020, 0x0052, "UI", frameUid, explicit, be),
    encodeStr(0x0020, 0x1041, "DS", `${(idx * 1.5).toFixed(2)}`, explicit, be),
    encodeU16s(0x0028, 0x0002, "US", [1], explicit, be),
    encodeStr(0x0028, 0x0004, "CS", "MONOCHROME2", explicit, be),
    encodeU16s(0x0028, 0x0010, "US", [rows], explicit, be),
    encodeU16s(0x0028, 0x0011, "US", [cols], explicit, be),
    encodeStr(0x0028, 0x0030, "DS", "0.6836\\0.6836", explicit, be),
    encodeU16s(0x0028, 0x0100, "US", [16], explicit, be),
    encodeU16s(0x0028, 0x0101, "US", [12], explicit, be),
    encodeU16s(0x0028, 0x0102, "US", [11], explicit, be),
    encodeU16s(0x0028, 0x0103, "US", [0], explicit, be),
    encodeStr(0x0028, 0x1050, "DS", "40", explicit, be),
    encodeStr(0x0028, 0x1051, "DS", "400", explicit, be),
    encodeStr(0x0028, 0x1052, "DS", "-1024", explicit, be),
    encodeStr(0x0028, 0x1053, "DS", "1.0", explicit, be),
    encodeElemBytes(0x0028, 0x2000, "OB", iccBuf, explicit, be),
    encodeI16s(0x0028, 0x9503, "SS", [v0, v1], explicit, be),
    sqProto,
    encodeF64s(0x0040, 0x9224, "FD", [rwIntercept], explicit, be),
    encodeF64s(0x0040, 0x9225, "FD", [rwSlope], explicit, be),
    encodeATs(0x0072, 0x0026, [[0x7fe0, 0x0010]], explicit, be),
    encodeU16s(0x7fe0, 0x0010, "OW", pixelWords, explicit, be),
  ];

  return Buffer.concat([preamble, magic, metaLenElem, metaBody, ...dsElems]);
}

// ---------------------------------------------------------------------------
// Independent Node.js PS3.5/PS3.10 Parser + FNV-1a Oracle (matches kernel.blood & kernel.rs)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function foldStr(h, str) {
  const b = Buffer.from(str, "utf8");
  return foldBytes(mix(h, b.length), b);
}

const IMPLICIT_VR_MAP = new Map([
  [0x00080005, "CS"], [0x00080008, "CS"], [0x00080016, "UI"], [0x00080018, "UI"],
  [0x00080020, "DA"], [0x00080021, "DA"], [0x00080030, "TM"], [0x00080031, "TM"],
  [0x00080050, "SH"], [0x00080060, "CS"], [0x00080070, "LO"], [0x00080080, "LO"],
  [0x00080090, "PN"], [0x00080100, "SH"], [0x00080102, "SH"], [0x00080104, "LO"],
  [0x00081030, "LO"], [0x0008103e, "LO"], [0x00081090, "LO"], [0x00081140, "SQ"],
  [0x00081150, "UI"], [0x00081155, "UI"], [0x00082112, "SQ"], [0x00082218, "SQ"],
  [0x00100010, "PN"], [0x00100020, "LO"], [0x00100030, "DA"], [0x00100040, "CS"],
  [0x00101010, "AS"], [0x00101030, "DS"], [0x00109431, "FL"], [0x00180015, "CS"],
  [0x00180050, "DS"], [0x00180060, "DS"], [0x00181030, "LO"], [0x00185100, "CS"],
  [0x00186016, "UL"], [0x00186020, "SL"], [0x0020000d, "UI"], [0x0020000e, "UI"],
  [0x00200010, "SH"], [0x00200011, "IS"], [0x00200013, "IS"], [0x00200032, "DS"],
  [0x00200037, "DS"], [0x00200052, "UI"], [0x00201041, "DS"], [0x00280002, "US"],
  [0x00280004, "CS"], [0x00280010, "US"], [0x00280011, "US"], [0x00280030, "DS"],
  [0x00280100, "US"], [0x00280101, "US"], [0x00280102, "US"], [0x00280103, "US"],
  [0x00281050, "DS"], [0x00281051, "DS"], [0x00281052, "DS"], [0x00281053, "DS"],
  [0x00282000, "OB"], [0x00289503, "SS"], [0x00400260, "SQ"], [0x00409224, "FD"],
  [0x00409225, "FD"], [0x00720026, "AT"], [0x7fe00010, "OW"],
]);

function trimDicomEnd(s) {
  let e = s.length;
  while (e > 0 && (s.charCodeAt(e - 1) === 0x20 || s.charCodeAt(e - 1) === 0x00)) e--;
  return s.slice(0, e);
}

function oracleParseDataset(buf, start, end, explicit, be, stopOnItemDelim) {
  let pos = start;
  const elems = [];
  const readU16 = (p) => (be ? buf.readUInt16BE(p) : buf.readUInt16LE(p));
  const readU32 = (p) => (be ? buf.readUInt32BE(p) : buf.readUInt32LE(p));

  while (pos < end) {
    const g = readU16(pos);
    const e = readU16(pos + 2);
    if (g === 0xfffe) {
      const len = readU32(pos + 4);
      pos += 8;
      if (e === 0xe00d && stopOnItemDelim) return { elems, pos };
      throw new Error(`unexpected delimiter (${g.toString(16)},${e.toString(16)}) len=${len}`);
    }
    let vr, len;
    if (explicit) {
      vr = buf.subarray(pos + 4, pos + 6).toString("ascii");
      if (LONG_VRS.has(vr)) {
        len = readU32(pos + 8);
        pos += 12;
      } else {
        len = readU16(pos + 6);
        pos += 8;
      }
    } else {
      len = buf.readUInt32LE(pos + 4);
      pos += 8;
      vr = IMPLICIT_VR_MAP.get(((g << 16) | e) >>> 0) || "UN";
    }

    if (vr === "SQ") {
      const items = [];
      if (len === UNDEFINED_LEN) {
        while (true) {
          const ig = readU16(pos);
          const ie = readU16(pos + 2);
          const ilen = readU32(pos + 4);
          pos += 8;
          if (ig === 0xfffe && ie === 0xe0dd) break;
          if (ig !== 0xfffe || ie !== 0xe000) throw new Error("bad item");
          if (ilen === UNDEFINED_LEN) {
            const sub = oracleParseDataset(buf, pos, end, explicit, be, true);
            items.push(sub.elems);
            pos = sub.pos;
          } else {
            const sub = oracleParseDataset(buf, pos, pos + ilen, explicit, be, false);
            items.push(sub.elems);
            pos += ilen;
          }
        }
      } else {
        const seqEnd = pos + len;
        while (pos < seqEnd) {
          const ig = readU16(pos);
          const ie = readU16(pos + 2);
          const ilen = readU32(pos + 4);
          pos += 8;
          if (ig !== 0xfffe || ie !== 0xe000) throw new Error("bad item in def sq");
          if (ilen === UNDEFINED_LEN) {
            const sub = oracleParseDataset(buf, pos, seqEnd, explicit, be, true);
            items.push(sub.elems);
            pos = sub.pos;
          } else {
            const sub = oracleParseDataset(buf, pos, pos + ilen, explicit, be, false);
            items.push(sub.elems);
            pos += ilen;
          }
        }
      }
      elems.push({ g, e, vr, items, be });
    } else {
      const body = buf.subarray(pos, pos + len);
      pos += len;
      elems.push({ g, e, vr, body, be });
    }
  }
  return { elems, pos };
}

function oracleFoldDataset(h, elems, depth, state) {
  h = mix(h, depth);
  h = mix(h, elems.length);
  for (const el of elems) {
    state.totalElements += 1n;
    h = mix(h, el.g);
    h = mix(h, el.e);
    const vcode = (el.vr.charCodeAt(0) << 8) | el.vr.charCodeAt(1);
    h = mix(h, vcode);
    if (el.vr === "SQ") {
      h = mix(h, 100);
      h = mix(h, el.items.length);
      for (const item of el.items) {
        h = oracleFoldDataset(h, item, depth + 1, state);
      }
    } else if (TEXT_VRS.has(el.vr)) {
      h = mix(h, 1);
      const rawStr = el.body.toString("utf8");
      let norm;
      if (rawStr.length === 0) norm = "";
      else if (MULTI_TEXT_VRS.has(el.vr)) norm = rawStr.split("\\").map(trimDicomEnd).join("\\");
      else norm = trimDicomEnd(rawStr);
      h = foldStr(h, norm);
    } else if (el.vr === "OB" || el.vr === "UN") {
      h = mix(h, 2);
      h = foldBytes(mix(h, el.body.length), el.body);
    } else if (el.vr === "US" || el.vr === "OW") {
      h = mix(h, 3);
      const cnt = el.body.length >> 1;
      h = mix(h, cnt);
      for (let i = 0; i < cnt; i++) {
        const w = el.be ? el.body.readUInt16BE(i * 2) : el.body.readUInt16LE(i * 2);
        h = mix(h, w);
      }
    } else if (el.vr === "SS") {
      h = mix(h, 4);
      const cnt = el.body.length >> 1;
      h = mix(h, cnt);
      for (let i = 0; i < cnt; i++) {
        const w = el.be ? el.body.readUInt16BE(i * 2) : el.body.readUInt16LE(i * 2);
        h = mix(h, w);
      }
    } else if (el.vr === "UL" || el.vr === "OL") {
      h = mix(h, 5);
      const cnt = el.body.length >> 2;
      h = mix(h, cnt);
      for (let i = 0; i < cnt; i++) {
        const w = el.be ? el.body.readUInt32BE(i * 4) : el.body.readUInt32LE(i * 4);
        h = mix(h, w);
      }
    } else if (el.vr === "SL") {
      h = mix(h, 6);
      const cnt = el.body.length >> 2;
      h = mix(h, cnt);
      for (let i = 0; i < cnt; i++) {
        const w = el.be ? el.body.readUInt32BE(i * 4) : el.body.readUInt32LE(i * 4);
        h = mix(h, w);
      }
    } else if (el.vr === "UV" || el.vr === "OV") {
      h = mix(h, 7);
      const cnt = el.body.length >> 3;
      h = mix(h, cnt);
      for (let i = 0; i < cnt; i++) {
        const w = el.be ? el.body.readBigUInt64BE(i * 8) : el.body.readBigUInt64LE(i * 8);
        h = mix(h, w);
      }
    } else if (el.vr === "SV") {
      h = mix(h, 8);
      const cnt = el.body.length >> 3;
      h = mix(h, cnt);
      for (let i = 0; i < cnt; i++) {
        const w = el.be ? el.body.readBigUInt64BE(i * 8) : el.body.readBigUInt64LE(i * 8);
        h = mix(h, w);
      }
    } else if (el.vr === "FL" || el.vr === "OF") {
      h = mix(h, 9);
      const cnt = el.body.length >> 2;
      h = mix(h, cnt);
      for (let i = 0; i < cnt; i++) {
        const bits = el.be ? el.body.readUInt32BE(i * 4) : el.body.readUInt32LE(i * 4);
        h = mix(h, bits);
      }
    } else if (el.vr === "FD" || el.vr === "OD") {
      h = mix(h, 10);
      const cnt = el.body.length >> 3;
      h = mix(h, cnt);
      for (let i = 0; i < cnt; i++) {
        const bits = el.be ? el.body.readBigUInt64BE(i * 8) : el.body.readBigUInt64LE(i * 8);
        h = mix(h, bits);
      }
    } else if (el.vr === "AT") {
      h = mix(h, 11);
      const cnt = el.body.length >> 2;
      h = mix(h, cnt);
      for (let i = 0; i < cnt; i++) {
        const g = el.be ? el.body.readUInt16BE(i * 4) : el.body.readUInt16LE(i * 4);
        const e = el.be ? el.body.readUInt16BE(i * 4 + 2) : el.body.readUInt16LE(i * 4 + 2);
        h = mix(h, ((g << 16) | e) >>> 0);
      }
    }
  }
  return h;
}

function oracleChecksum(streamBuf) {
  let pos = 0;
  let h = FNV_OFFSET;
  let fileCount = 0n;
  const state = { totalElements: 0n };

  while (pos < streamBuf.length) {
    const flen = streamBuf.readUInt32LE(pos);
    pos += 4;
    const fbuf = streamBuf.subarray(pos, pos + flen);
    pos += flen;
    if (fbuf.subarray(128, 132).toString("ascii") !== "DICM") throw new Error("bad magic");
    // (0002,0000) UL 4
    const gl = fbuf.readUInt32LE(132 + 8);
    const metaEnd = 132 + 12 + gl;
    const metaParsed = oracleParseDataset(fbuf, 132 + 12, metaEnd, true, false, false).elems;
    const metaMap = new Map(metaParsed.map((x) => [x.e, x.body]));

    const ver = metaMap.get(0x0001);
    const sopClass = trimDicomEnd(metaMap.get(0x0002).toString("utf8"));
    const sopInst = trimDicomEnd(metaMap.get(0x0003).toString("utf8"));
    const tsUid = trimDicomEnd(metaMap.get(0x0010).toString("utf8"));
    const implClass = trimDicomEnd(metaMap.get(0x0012).toString("utf8"));
    const implVer = metaMap.has(0x0013) ? trimDicomEnd(metaMap.get(0x0013).toString("utf8")) : null;

    h = mix(h, gl);
    h = mix(h, ver[0]);
    h = mix(h, ver[1]);
    h = foldStr(h, sopClass);
    h = foldStr(h, sopInst);
    h = foldStr(h, tsUid);
    h = foldStr(h, implClass);
    if (implVer !== null) {
      h = foldStr(mix(h, 1), implVer);
    } else {
      h = mix(h, 0);
    }

    const explicit = tsUid !== TS_IMPLICIT_LE;
    const be = tsUid === TS_EXPLICIT_BE;
    const ds = oracleParseDataset(fbuf, metaEnd, fbuf.length, explicit, be, false).elems;
    h = oracleFoldDataset(h, ds, 0, state);
    fileCount += 1n;
  }
  return {
    checksum: mix(mix(h, fileCount), state.totalElements),
    fileCount: Number(fileCount),
    totalElements: Number(state.totalElements),
  };
}

function main() {
  const rng = mulberry32(0x119d1c0e);
  const chunks = [];
  for (let i = 0; i < 20; i++) {
    const fileBuf = buildDicomFile(i, rng);
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(fileBuf.length, 0);
    chunks.push(lenBuf, fileBuf);
  }
  const out = Buffer.concat(chunks);
  fs.writeFileSync(OUT_PATH, out);
  const sha = crypto.createHash("sha256").update(out).digest("hex");
  const oracle = oracleChecksum(out);
  console.log(
    JSON.stringify({
      file: OUT_PATH,
      bytes: out.length,
      sha256: sha,
      files: oracle.fileCount,
      total_elements: oracle.totalElements,
      oracle_fnv1a_dec: oracle.checksum.toString(10),
      oracle_fnv1a_hex: "0x" + oracle.checksum.toString(16).padStart(16, "0"),
    }, null, 2),
  );
}

main();
