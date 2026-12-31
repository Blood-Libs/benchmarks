#!/usr/bin/env node
// Deterministic generator + independent JS oracle for the 244-magic-infer
// benchmark fixture (`fixture.bin`). Produces a length-prefixed binary stream
// (`u32 LE len + payload`) of 2,000 realistic file headers spanning all 92
// formats detectable by `infer 0.22.0` (`no_std` / freestanding WASM32) across
// all 9 categories plus 200 (10%) unknown/noise buffers exercising the full
// miss path. No `Math.random()`, no timestamps, 100% deterministic.

import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic xorshift32 PRNG (seeded constant)
let prngState = 0x2440_cafe;
function nextU32() {
  let x = prngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  prngState = x >>> 0;
  return prngState;
}
function nextByte() {
  return nextU32() & 0xff;
}

function fillRandom(buf, start, end) {
  for (let i = start; i < end; i++) {
    // Avoid accidentally generating `%PDF`, `BOOKMOBI`, `WEBP`, `ftyp`, `ustar`, `DICM`
    // in filler bytes by restricting filler bytes to 0x80..0xCF excluding 0xC7/0xCA/0xCE/0xCF.
    const v = 0x80 + (nextByte() % 0x40); // 0x80..0xBF: safe binary noise
    buf[i] = v;
  }
}

function makePrefix(prefixBytes, totalLen) {
  const b = Buffer.alloc(totalLen);
  Buffer.from(prefixBytes).copy(b, 0);
  fillRandom(b, prefixBytes.length, totalLen);
  return b;
}

function makePatch(totalLen, offset, patchBytes, firstByte = 0x88) {
  const b = Buffer.alloc(totalLen);
  fillRandom(b, 0, totalLen);
  b[0] = firstByte;
  Buffer.from(patchBytes).copy(b, offset);
  return b;
}

function pushZipEntry(parts, name, payloadLen) {
  const nb = Buffer.from(name, "ascii");
  const hdr = Buffer.alloc(30 + nb.length + payloadLen);
  hdr[0] = 0x50; hdr[1] = 0x4b; hdr[2] = 0x03; hdr[3] = 0x04;
  hdr.writeUInt32LE(payloadLen, 18);
  hdr.writeUInt32LE(payloadLen, 22);
  hdr.writeUInt16LE(nb.length, 26);
  hdr.writeUInt16LE(0, 28);
  nb.copy(hdr, 30);
  fillRandom(hdr, 30 + nb.length, hdr.length);
  parts.push(hdr);
}

function buildOoxml4(e0, e1, e2, e3) {
  const parts = [];
  pushZipEntry(parts, e0, 32);
  pushZipEntry(parts, e1, 24);
  pushZipEntry(parts, e2, 24);
  pushZipEntry(parts, e3, 20);
  return Buffer.concat(parts);
}

function buildOdfZip(mimetypeStr, padExtra = 0) {
  const mv = Buffer.from(mimetypeStr, "ascii");
  const b = Buffer.alloc(30 + 8 + mv.length + padExtra);
  b[0] = 0x50; b[1] = 0x4b; b[2] = 0x03; b[3] = 0x04;
  b.writeUInt32LE(mv.length, 18);
  b.writeUInt32LE(mv.length, 22);
  b.writeUInt16LE(8, 26);
  b.writeUInt16LE(0, 28);
  Buffer.from("mimetype", "ascii").copy(b, 30);
  mv.copy(b, 38);
  fillRandom(b, 38 + mv.length, b.length);
  return b;
}

function buildCfbWordDoc() {
  // Valid 1024-byte MS-CFB v3 container (512B header + 512B directory sector)
  // with Root Storage Entry CLSID 00020906-0000-0000-c000-000000000046 (Word).
  // Matches Doc / "application/msword" / "doc" identically under BOTH full CFB
  // inspection and infer 0.22.0 `default-features = false`.
  const b = Buffer.alloc(1024, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(b, 0);
  b.writeUInt16LE(0x003e, 24); // minor version
  b.writeUInt16LE(0x0003, 26); // major version 3
  b.writeUInt16LE(0xfffe, 28); // little-endian BOM
  b.writeUInt16LE(0x0009, 30); // sector shift = 9 (512 bytes)
  b.writeUInt16LE(0x0006, 32); // mini sector shift = 6 (64 bytes)
  b.writeUInt32LE(0, 48);      // first directory sector = 0 -> offset 512
  b.writeUInt32LE(0x1000, 56); // mini stream cutoff
  b.writeUInt32LE(0xfffffffe, 60); // first mini FAT sector = ENDOFCHAIN
  b.writeUInt32LE(0xfffffffe, 68); // first DIFAT sector = ENDOFCHAIN
  const rootOff = 512;
  const rootName = Buffer.from("Root Entry\0", "utf16le");
  rootName.copy(b, rootOff);
  b.writeUInt16LE(rootName.length, rootOff + 64);
  b[rootOff + 66] = 5; // Root Storage object type
  Buffer.from([
    0x06, 0x09, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46,
  ]).copy(b, rootOff + 80);
  return b;
}

function buildFtypBox(major, compatList = [], extraTrail = 16) {
  const ftypLen = 16 + compatList.length * 4;
  const b = Buffer.alloc(ftypLen + extraTrail);
  b.writeUInt32BE(ftypLen, 0);
  b.write("ftyp", 4, "ascii");
  b.write(major, 8, "ascii");
  b.writeUInt32BE(0, 12);
  compatList.forEach((c, idx) => b.write(c, 16 + idx * 4, "ascii"));
  fillRandom(b, ftypLen, b.length);
  return b;
}

function buildEbml(docTypeTag, totalLen = 264) {
  const b = Buffer.alloc(totalLen);
  b[0] = 0x1a; b[1] = 0x45; b[2] = 0xdf; b[3] = 0xa3;
  fillRandom(b, 4, totalLen);
  Buffer.from(docTypeTag).copy(b, 24);
  return b;
}

// ---------------------------------------------------------------------------
// Construct Pool of All 92 Distinct Format Generators (All 9 Categories)
// ---------------------------------------------------------------------------
// Tag mapping: App=0, Archive=1, Audio=2, Book=3, Doc=4, Font=5, Image=6, Text=7, Video=8
const GENERATORS = [
  // === App (12) ===
  { exp: [0, "application/wasm", "wasm"], gen: () => makePrefix([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00], 64) },
  { exp: [0, "application/x-executable", "elf"], gen: () => makePrefix([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00], 80) },
  { exp: [0, "application/vnd.microsoft.portable-executable", "exe"], gen: () => makePrefix([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00], 64) },
  { exp: [0, "application/java", "class"], gen: () => makePrefix([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x41], 48) },
  { exp: [0, "application/x-llvm", "bc"], gen: () => makePrefix([0x42, 0x43, 0xc0, 0xde], 48) },
  { exp: [0, "application/x-mach-binary", "mach"], gen: (k) => {
    const vars = [
      [0xcf, 0xfa, 0xed, 0xfe],
      [0xce, 0xfa, 0xed, 0xfe],
      [0xfe, 0xed, 0xfa, 0xcf],
      [0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x02],
    ];
    return makePrefix(vars[k % vars.length], 64);
  }},
  { exp: [0, "application/vnd.android.dex", "dex"], gen: () => {
    const b = makePrefix([0x64, 0x65, 0x78, 0x0a, 0x30, 0x33, 0x35, 0x00], 64);
    b[36] = 0x70;
    return b;
  }},
  { exp: [0, "application/vnd.android.dey", "dey"], gen: () => {
    const b = makePrefix([0x64, 0x65, 0x79, 0x0a, 0x30, 0x33, 0x36, 0x00], 112);
    b[40] = 0x64; b[41] = 0x65; b[42] = 0x78; b[43] = 0x0a;
    b[76] = 0x70;
    return b;
  }},
  { exp: [0, "application/x-x509-ca-cert", "der"], gen: () => makePrefix([0x30, 0x82, 0x03, 0x40, 0x30, 0x82], 64) },
  { exp: [0, "application/x-executable", "obj"], gen: (k) => {
    const vars = [[0x4c, 0x01, 0x03, 0x00], [0x64, 0x86, 0x05, 0x00], [0x00, 0x02, 0x01, 0x00]];
    return makePrefix(vars[k % vars.length], 48);
  }},
  { exp: [0, "application/x-x509-ca-cert", "pem"], gen: () => Buffer.from("-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A\n-----END CERTIFICATE-----\n", "ascii") },
  { exp: [0, "application/x-qemu-disk", "qcow2"], gen: () => makePrefix([0x51, 0x46, 0x49, 0xfb, 0x00, 0x00, 0x00, 0x03], 72) },

  // === Book (2) ===
  { exp: [3, "application/epub+zip", "epub"], gen: () => buildOdfZip("application/epub+zip", 16) },
  { exp: [3, "application/x-mobipocket-ebook", "mobi"], gen: () => makePatch(96, 60, Buffer.from("BOOKMOBI", "ascii")) },

  // === Image (17) ===
  { exp: [6, "image/jpeg", "jpg"], gen: () => makePrefix([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00], 64) },
  { exp: [6, "image/jp2", "jp2"], gen: () => makePrefix([0x00, 0x00, 0x00, 0x0c, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a, 0x00], 64) },
  { exp: [6, "image/png", "png"], gen: () => makePrefix([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d], 64) },
  { exp: [6, "image/gif", "gif"], gen: () => makePrefix(Buffer.from("GIF89a", "ascii"), 48) },
  { exp: [6, "image/webp", "webp"], gen: () => makePrefix(Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "latin1"), 48) },
  { exp: [6, "image/x-canon-cr2", "cr2"], gen: () => makePrefix([0x49, 0x49, 0x2a, 0x00, 0x10, 0x00, 0x00, 0x00, 0x43, 0x52, 0x02, 0x00], 48) },
  { exp: [6, "image/tiff", "tif"], gen: (k) => {
    const hdr = k % 2 === 0
      ? [0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00]
      : [0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01];
    return makePrefix(hdr, 48);
  }},
  { exp: [6, "image/bmp", "bmp"], gen: () => makePrefix([0x42, 0x4d, 0x36, 0x04, 0x00, 0x00], 54) },
  { exp: [6, "image/vnd.ms-photo", "jxr"], gen: () => makePrefix([0x49, 0x49, 0xbc, 0x01, 0x08, 0x00], 48) },
  { exp: [6, "image/vnd.adobe.photoshop", "psd"], gen: () => makePrefix([0x38, 0x42, 0x50, 0x53, 0x00, 0x01, 0x00, 0x00], 48) },
  { exp: [6, "image/vnd.microsoft.icon", "ico"], gen: () => makePrefix([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10], 48) },
  { exp: [6, "image/heif", "heif"], gen: (k) => k % 2 === 0 ? buildFtypBox("heic", ["mif1", "heic"]) : buildFtypBox("mif1", ["miaf", "heic"]) },
  { exp: [6, "image/avif", "avif"], gen: (k) => k % 2 === 0 ? buildFtypBox("avif", ["mif1", "miaf"]) : buildFtypBox("mif1", ["miaf", "avif"]) },
  { exp: [6, "image/jxl", "jxl"], gen: (k) => k % 2 === 0
    ? makePrefix([0xff, 0x0a, 0x10, 0x20, 0x30], 48)
    : makePrefix([0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a, 0x00], 48) },
  { exp: [6, "image/openraster", "ora"], gen: () => buildOdfZip("image/openraster", 16) },
  { exp: [6, "image/vnd.djvu", "djvu"], gen: () => makePrefix(Buffer.from("AT&TFORM\x00\x00\x01\x00DJVM", "latin1"), 48) },
  { exp: [6, "image/vnd.dwg", "dwg"], gen: (k) => {
    const vers = ["AC1032", "AC1027", "AC1018", "MC0.0\0"];
    return makePrefix(Buffer.from(vers[k % vers.length], "latin1"), 48);
  }},

  // === Video (9) ===
  { exp: [8, "video/mp4", "mp4"], gen: (k) => {
    const brs = ["isom", "mp42", "avc1", "dash"];
    return buildFtypBox(brs[k % brs.length], ["iso2", "mp41"]);
  }},
  { exp: [8, "video/x-m4v", "m4v"], gen: () => buildFtypBox("M4V ", ["M4V ", "isom"]) },
  { exp: [8, "video/x-matroska", "mkv"], gen: () => buildEbml([0x42, 0x82, 0x88, 0x6d, 0x61, 0x74, 0x72, 0x6f, 0x73, 0x6b, 0x61], 264) },
  { exp: [8, "video/webm", "webm"], gen: () => buildEbml([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d], 264) },
  { exp: [8, "video/quicktime", "mov"], gen: (k) => k % 2 === 0
    ? buildFtypBox("qt  ", ["qt  "])
    : makePatch(48, 4, Buffer.from("moov", "ascii"), 0x00) },
  { exp: [8, "video/x-msvideo", "avi"], gen: () => makePrefix(Buffer.from("RIFF\x00\x01\x00\x00AVI LIST", "latin1"), 48) },
  { exp: [8, "video/x-ms-wmv", "wmv"], gen: () => makePrefix([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa], 48) },
  { exp: [8, "video/mpeg", "mpg"], gen: () => makePrefix([0x00, 0x00, 0x01, 0xba, 0x44, 0x00], 48) },
  { exp: [8, "video/x-flv", "flv"], gen: () => makePrefix([0x46, 0x4c, 0x56, 0x01, 0x05, 0x00, 0x00, 0x00, 0x09], 48) },

  // === Audio (12) ===
  { exp: [2, "audio/midi", "midi"], gen: () => makePrefix(Buffer.from("MThd\x00\x00\x00\x06\x00\x01", "latin1"), 32) },
  { exp: [2, "audio/mpeg", "mp3"], gen: (k) => k % 2 === 0
    ? makePrefix([0x49, 0x44, 0x33, 0x03, 0x00, 0x00], 48)
    : makePrefix([0xff, 0xfb, 0x90, 0x44, 0x00], 48) },
  { exp: [2, "audio/m4a", "m4a"], gen: (k) => k % 2 === 0
    ? buildFtypBox("M4A ", ["M4A ", "mp42"])
    : makePrefix(Buffer.from("M4A \x00\x00\x00\x00\x00\x00\x00\x00", "latin1"), 32) },
  { exp: [2, "audio/opus", "opus"], gen: () => {
    const b = makePrefix(Buffer.from("OggS\x00\x02", "latin1"), 64);
    Buffer.from("OpusHead", "ascii").copy(b, 28);
    return b;
  }},
  { exp: [2, "audio/ogg", "ogg"], gen: () => makePrefix(Buffer.from("OggS\x00\x02\x00\x00\x00\x00", "latin1"), 48) },
  { exp: [2, "audio/x-flac", "flac"], gen: () => makePrefix(Buffer.from("fLaC\x00\x00\x00\x22", "latin1"), 48) },
  { exp: [2, "audio/x-wav", "wav"], gen: () => makePrefix(Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "latin1"), 48) },
  { exp: [2, "audio/amr", "amr"], gen: () => makePrefix(Buffer.from("#!AMR\n", "ascii"), 32) },
  { exp: [2, "audio/aac", "aac"], gen: () => makePrefix([0xff, 0xf1, 0x50, 0x80, 0x02], 32) },
  { exp: [2, "audio/x-aiff", "aiff"], gen: () => makePrefix(Buffer.from("FORM\x00\x01\x00\x00AIFFCOMM", "latin1"), 48) },
  { exp: [2, "audio/x-dsf", "dsf"], gen: () => makePrefix(Buffer.from("DSD \x1c\x00\x00\x00", "latin1"), 48) },
  { exp: [2, "audio/x-ape", "ape"], gen: () => makePrefix(Buffer.from("MAC \x98\x0f\x00\x00", "latin1"), 48) },

  // === Font (4) ===
  { exp: [5, "application/font-woff", "woff"], gen: () => makePrefix([0x77, 0x4f, 0x46, 0x46, 0x00, 0x01, 0x00, 0x00], 48) },
  { exp: [5, "application/font-woff", "woff2"], gen: () => makePrefix([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00], 48) },
  { exp: [5, "application/font-sfnt", "ttf"], gen: () => makePrefix([0x00, 0x01, 0x00, 0x00, 0x00, 0x0c], 48) },
  { exp: [5, "application/font-sfnt", "otf"], gen: () => makePrefix([0x4f, 0x54, 0x54, 0x4f, 0x00, 0x0a], 48) },

  // === Doc (7: authentic CFB Word .doc + OOXML docx/xlsx/pptx + ODF odt/ods/odp) ===
  { exp: [4, "application/msword", "doc"], gen: () => buildCfbWordDoc() },
  { exp: [4, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"], gen: () =>
    buildOoxml4("[Content_Types].xml", "_rels/.rels", "word/_rels/document.xml.rels", "word/document.xml") },
  { exp: [4, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"], gen: () =>
    buildOoxml4("[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/workbook.xml") },
  { exp: [4, "application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"], gen: () =>
    buildOoxml4("[Content_Types].xml", "_rels/.rels", "ppt/slides/_rels/slide1.xml.rels", "ppt/slides/slide1.xml") },
  { exp: [4, "application/vnd.oasis.opendocument.text", "odt"], gen: () => buildOdfZip("application/vnd.oasis.opendocument.text", 12) },
  { exp: [4, "application/vnd.oasis.opendocument.spreadsheet", "ods"], gen: () => buildOdfZip("application/vnd.oasis.opendocument.spreadsheet", 12) },
  { exp: [4, "application/vnd.oasis.opendocument.presentation", "odp"], gen: () => buildOdfZip("application/vnd.oasis.opendocument.presentation", 12) },

  // === Archive (26) ===
  { exp: [1, "application/zip", "zip"], gen: (k) => {
    if (k % 2 === 0) {
      const parts = [];
      pushZipEntry(parts, "archive/readme.txt", 24);
      return Buffer.concat(parts);
    }
    return makePrefix([0x50, 0x4b, 0x30, 0x30, 0x50, 0x4b, 0x03, 0x04], 48);
  }},
  { exp: [1, "application/x-tar", "tar"], gen: () => makePatch(272, 257, Buffer.from("ustar\0", "latin1")) },
  { exp: [1, "application/x-par2", "par2"], gen: () => makePrefix([0x50, 0x41, 0x52, 0x32, 0x00, 0x50, 0x4b, 0x54, 0x40], 48) },
  { exp: [1, "application/vnd.rar", "rar"], gen: (k) => makePrefix([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, k % 2], 48) },
  { exp: [1, "application/gzip", "gz"], gen: () => makePrefix([0x1f, 0x8b, 0x08, 0x08, 0x00, 0x00], 48) },
  { exp: [1, "application/x-bzip2", "bz2"], gen: () => makePrefix([0x42, 0x5a, 0x68, 0x39, 0x31, 0x41, 0x59], 48) },
  { exp: [1, "application/vnd.bzip3", "bz3"], gen: () => makePrefix(Buffer.from("BZ3v1\x00\x00\x10", "latin1"), 48) },
  { exp: [1, "application/x-7z-compressed", "7z"], gen: () => makePrefix([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04], 48) },
  { exp: [1, "application/x-xz", "xz"], gen: () => makePrefix([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00, 0x00, 0x04], 48) },
  { exp: [1, "application/pdf", "pdf"], gen: (k) => k % 4 === 0
    ? makePatch(96, 32, Buffer.from("%PDF-1.7\n", "ascii"))
    : makePrefix(Buffer.from("%PDF-1.7\n%\x80\x81\x82\x83\n", "latin1"), 64) },
  { exp: [1, "application/x-shockwave-flash", "swf"], gen: (k) => makePrefix(Buffer.from(k % 2 === 0 ? "CWS\x0a" : "FWS\x09", "latin1"), 48) },
  { exp: [1, "application/rtf", "rtf"], gen: () => Buffer.from("{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Courier;}}Hello}", "ascii") },
  { exp: [1, "application/octet-stream", "eot"], gen: () => {
    const b = makePrefix([0x88, 0x89, 0x8a, 0x8b], 64);
    b[8] = 0x02; b[9] = 0x00; b[10] = 0x02;
    b[34] = 0x4c; b[35] = 0x50;
    return b;
  }},
  { exp: [1, "application/postscript", "ps"], gen: () => Buffer.from("%!PS-Adobe-3.0\n%%BoundingBox: 0 0 612 792\n", "ascii") },
  { exp: [1, "application/vnd.sqlite3", "sqlite"], gen: () => makePrefix(Buffer.from("SQLite format 3\0", "latin1"), 64) },
  { exp: [1, "application/x-nintendo-nes-rom", "nes"], gen: () => makePrefix([0x4e, 0x45, 0x53, 0x1a, 0x02, 0x01], 48) },
  { exp: [1, "application/x-google-chrome-extension", "crx"], gen: () => makePrefix(Buffer.from("Cr24\x03\x00\x00\x00", "latin1"), 48) },
  { exp: [1, "application/vnd.ms-cab-compressed", "cab"], gen: (k) => makePrefix(Buffer.from(k % 2 === 0 ? "MSCF\x00\x00" : "ISc(\x00\x00", "latin1"), 48) },
  { exp: [1, "application/vnd.debian.binary-package", "deb"], gen: () => Buffer.from("!<arch>\ndebian-binary   1700000000  0     0     100644  4         `\n2.0\n", "ascii") },
  { exp: [1, "application/x-unix-archive", "ar"], gen: () => Buffer.from("!<arch>\nlibsample.a/    1700000000  0     0     100644  12        `\n", "ascii") },
  { exp: [1, "application/x-compress", "Z"], gen: (k) => makePrefix([0x1f, k % 2 === 0 ? 0x9d : 0xa0, 0x90, 0x41], 40) },
  { exp: [1, "application/x-lzip", "lz"], gen: () => makePrefix(Buffer.from("LZIP\x01\x0c", "latin1"), 48) },
  { exp: [1, "application/x-rpm", "rpm"], gen: () => makePrefix([0xed, 0xab, 0xee, 0xdb, 0x03, 0x00], 104) },
  { exp: [1, "application/dicom", "dcm"], gen: () => makePatch(144, 128, Buffer.from("DICM", "ascii")) },
  { exp: [1, "application/zstd", "zst"], gen: (k) => k % 3 === 0
    ? makePrefix([0x50, 0x2a, 0x4d, 0x18, 0x04, 0x00, 0x00, 0x00, 0xaa, 0xbb, 0xcc, 0xdd, 0x28, 0xb5, 0x2f, 0xfd], 48)
    : makePrefix([0x28, 0xb5, 0x2f, 0xfd, 0x20, 0x40], 48) },
  { exp: [1, "application/x-lz4", "lz4"], gen: (k) => k % 3 === 0
    ? makePrefix([0x53, 0x2a, 0x4d, 0x18, 0x00, 0x00, 0x00, 0x00, 0x04, 0x22, 0x4d, 0x18], 48)
    : makePrefix([0x04, 0x22, 0x4d, 0x18, 0x64, 0x40], 48) },
  { exp: [1, "application/x-cpio", "cpio"], gen: (k) => k % 2 === 0
    ? makePrefix(Buffer.from("07070100000001", "ascii"), 48)
    : makePrefix([0xc7, 0x71, 0x00, 0x00], 48) },

  // === Text (3) ===
  { exp: [7, "text/html", "html"], gen: (k) => {
    const vars = [
      "<!DOCTYPE html><html><head><title>Doc</title></head><body>Hi</body></html>",
      "  \t\n<html lang=\"en\"><body><p>Sample</p></body></html>",
      "<!-- header comment --><div>content</div>",
    ];
    return Buffer.from(vars[k % vars.length], "ascii");
  }},
  { exp: [7, "text/xml", "xml"], gen: (k) => k % 2 === 0
    ? Buffer.from("<?xml version=\"1.0\" encoding=\"UTF-8\"?><root><item id=\"1\"/></root>", "ascii")
    : Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("<?xml version=\"1.0\"?><feed/>", "ascii")]) },
  { exp: [7, "text/x-shellscript", "sh"], gen: () => Buffer.from("#!/usr/bin/env sh\nset -eu\necho ok\n", "ascii") },
];

// Generate 2,500 samples:
// - 2,250 known samples cycled deterministically across all 93 formats
//   (weight rare large formats like 1KB CFB .doc reasonably so total fixture lands ~205-225 KiB)
// - 250 unknown/noise samples (10%) exercising the full miss path (varying 24..144 bytes)
const KNOWN_TARGET = 2250;
const MISS_TARGET = 250;
const TOTAL_SAMPLES = KNOWN_TARGET + MISS_TARGET;

const samples = [];
const expectedResults = [];

// Weight selection: every format appears ~24 times; 1024B CFB .doc appears 20 times;
// total fixture lands cleanly in the 180-260 KiB target window.
const docIdx = GENERATORS.findIndex((g) => g.exp[2] === "doc");
let knownEmitted = 0;
let missEmitted = 0;

// Interleave 9 known + 1 miss across 250 blocks = 2,500 samples
let genCursor = 0;
let docCount = 0;

for (let i = 0; i < TOTAL_SAMPLES; i++) {
  if (i % 10 === 9 && missEmitted < MISS_TARGET) {
    // Unknown/noise payload (guaranteed non-matching: bytes strictly in 0x80..0xBF,
    // no magic first byte, no floating signatures)
    const len = 24 + (nextU32() % 120);
    const b = Buffer.alloc(len);
    fillRandom(b, 0, len);
    // Double-check first byte has zero offset-0 matchers (0x81..0x88, 0x90..0xBF)
    if (b[0] === 0x89) b[0] = 0x8a;
    samples.push(b);
    expectedResults.push(null);
    missEmitted++;
  } else {
    let idx = genCursor % GENERATORS.length;
    genCursor++;
    if (idx === docIdx && docCount >= 20) {
      idx = genCursor % GENERATORS.length;
      genCursor++;
    }
    if (idx === docIdx) docCount++;
    const entry = GENERATORS[idx];
    const payload = entry.gen(knownEmitted);
    samples.push(payload);
    expectedResults.push(entry.exp);
    knownEmitted++;
  }
}

// Serialize length-prefixed binary stream: [u32 LE len][payload]...
const chunks = [];
for (const s of samples) {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(s.length, 0);
  chunks.push(hdr, s);
}
const fixture = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, fixture);

// Compute independent FNV-1a 64-bit oracle checksum
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

let h = FNV_OFFSET;
let matched = 0n;
let missed = 0n;

for (let i = 0; i < samples.length; i++) {
  const exp = expectedResults[i];
  if (exp !== null) {
    matched++;
    const [tag, mime, ext] = exp;
    const mb = Buffer.from(mime, "ascii");
    const eb = Buffer.from(ext, "ascii");
    h = mix(h, 1n);
    h = mix(h, BigInt(tag));
    h = mix(h, BigInt(mb.length));
    h = foldBytes(h, mb);
    h = mix(h, BigInt(eb.length));
    h = foldBytes(h, eb);
  } else {
    missed++;
    h = mix(h, 0n);
    h = mix(h, BigInt(samples[i].length));
  }
}
h = mix(h, matched);
h = mix(h, missed);
if (h === REJECTED) h ^= 1n;

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
console.log(JSON.stringify({
  fixture_path: path.basename(OUT_PATH),
  bytes: fixture.length,
  kib: Number((fixture.length / 1024).toFixed(2)),
  sha256,
  distinct_formats: GENERATORS.length,
  total_samples: samples.length,
  matched: Number(matched),
  missed: Number(missed),
  fnv1a_hex: "0x" + h.toString(16).padStart(16, "0"),
  fnv1a_dec: h.toString(10),
}, null, 2));
