#!/usr/bin/env node
// Deterministic Amazon Kindle .mobi (PalmDB + MOBI + EXTH + PalmDOC LZ77) benchmark fixture
// generator + independent JS wire oracle (including exact `mobi 0.8.0` quirk verification)
// for 216-mobi-ebook (Blood `mobi_ebook` v0.1.0 vs Rust `mobi` 0.8.0).
//
// Produces `fixture.bin` (~220-235 KiB compressed / ~440 KiB uncompressed UTF-8 HTML,
// bit-exact across runs):
// - 78-byte PalmDB header ("BOOK"/"MOBI", 112+ records)
// - Record 0: 16B PalmDOC header + 232B MOBI header + 16-entry EXTH block + full_name
// - Records 1..=N: N PalmDOC LZ77-compressed UTF-8 HTML text records (4096B each)
// - Record N+1: empty separator record (matching Calibre/Mobipocket layout so `mobi 0.8.0`'s
//   off-by-one `RawRecords::range(first_content..first_non_book)` reads all N text records!)
// - Records N+2..N+4: canonical FLIS (36B), FCIS (44B), EOF (4B)

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// 1. Deterministic PRNG & Realistic Multi-Chapter HTML E-Book Generator
// ---------------------------------------------------------------------------

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s ^ (s << 13)) >>> 0;
    s = (s ^ (s >>> 17)) >>> 0;
    s = (s ^ (s << 5)) >>> 0;
    return s;
  };
}

const CHAPTER_TITLES = [
  "The PalmDB Container Architecture",
  "Big-Endian Record Tables and Offsets",
  "Sliding-Window Compression in PalmDOC",
  "Extended Metadata Blocks and EXTH Tags",
  "Unicode Boundaries Across Fixed Records",
  "Canonical Serialization and Interoperability",
  "Zero-Allocation Streaming Iterators",
  "Huffman and CDIC Dictionary Streams",
  "Deterministic Binary Wire Oracles",
  "Freestanding WebAssembly Execution",
  "Memory Safety Without Garbage Collection",
  "Archive Longevity and Format Preservation",
  "Typography, Entities, and Markup Flow",
  "Cover Art, Thumbnails, and Media Records",
  "Trailing Data Flags and Backward Varints",
  "Performance Engineering on Modern CPUs",
];

const SENTENCE_TEMPLATES = [
  "In record {r}, the Mobipocket reader locates byte offset {off} inside the PalmDB container and validates monotonic ascending addresses before touching a single payload byte.",
  "Each 4096-byte uncompressed page preserves valid UTF-8 character boundaries, ensuring words like café, résumé, naïve, São Paulo, and Zürich never split across record borders.",
  "When the PalmDOC LZ77 encoder encounters a repeated phrase of three to ten bytes within the preceding 2047-byte window, it packs distance and length into a compact two-byte token.",
  "Space-prefixed ASCII characters from '@' through DEL collapse into a single high byte (0xC0..0xFF), cutting English and HTML prose size dramatically even before back-references fire.",
  "Extended metadata records inside the EXTH block store structured bibliographic fields including Author (100), Publisher (101), Description (103), ISBN (104), Subject (105), and Language (524).",
  "Streaming parsers avoid allocating intermediate heap vectors by returning borrowed slices directly over the caller's immutable input buffer under strict anti-zip-bomb output ceilings.",
  "Careful verification against real-world e-books prevents subtle cursor bugs such as off-by-one record ranges, truncated back-references, or unhandled multibyte trailing bytes.",
  "During chapter {ch}, section {sec}, telemetry measurement {val} confirms repeatable deterministic output across x86_64 native LLVM builds, BIR VM execution, and freestanding wasm32.",
];

const ASIDES = [
  "Note: big-endian 32-bit integers govern every offset in PalmDB, PalmDOC, MOBI, and EXTH.",
  "Historical context: PalmDOC originated on Palm OS devices with strict 4 KiB memory chunks.",
  "Implementation detail: FNV-1a 64-bit checksums verify bit-for-bit parity across independent codecs.",
  "Design invariant: zero unsafe blocks and zero external host imports guarantee sandbox portability.",
];

function generateBookHtml(targetBytes) {
  const rng = makeRng(0x2160_cafe);
  const parts = [];
  parts.push(
    '<?xml version="1.0" encoding="utf-8"?>\n' +
      "<html><head><title>The Architecture of Binary E-Book Containers</title></head><body>\n" +
      "<mbp:pagebreak/>\n" +
      "<h1>The Architecture of Binary E-Book Containers</h1>\n" +
      "<p><em>A Comprehensive Technical Monograph on PalmDB, PalmDOC LZ77, MOBI, and EXTH.</em></p>\n"
  );

  let totalBytes = Buffer.byteLength(parts[0], "utf8");
  let ch = 0;

  while (totalBytes < targetBytes) {
    const title = CHAPTER_TITLES[ch % CHAPTER_TITLES.length];
    const chNum = ch + 1;
    let block = `\n<div class="chapter" id="ch-${chNum}">\n<h2>Chapter ${chNum}: ${title}</h2>\n`;

    const sections = 3 + (rng() % 3);
    for (let sec = 1; sec <= sections; sec++) {
      block += `<h3>${chNum}.${sec} Structural Analysis and Wire Invariants</h3>\n`;
      const paras = 2 + (rng() % 3);
      for (let p = 0; p < paras; p++) {
        let para = "<p>";
        const sents = 3 + (rng() % 3);
        for (let s = 0; s < sents; s++) {
          const tmpl = SENTENCE_TEMPLATES[rng() % SENTENCE_TEMPLATES.length];
          const r = 1 + (rng() % 120);
          const off = 4096 + (rng() % 240000);
          const val = (rng() % 99991).toString().padStart(5, "0");
          const rendered = tmpl
            .replace("{r}", String(r))
            .replace("{off}", String(off))
            .replace("{ch}", String(chNum))
            .replace("{sec}", String(sec))
            .replace("{val}", val);
          if (s > 0) para += " ";
          para += rendered;
        }
        para += "</p>\n";
        block += para;
      }
      if ((rng() & 1) === 0) {
        const aside = ASIDES[rng() % ASIDES.length];
        block += `<blockquote><p>${aside} [Ref #${chNum}.${sec}-${rng() % 997}]</p></blockquote>\n`;
      }
    }
    block += "</div>\n";
    parts.push(block);
    totalBytes += Buffer.byteLength(block, "utf8");
    ch++;
  }

  const tail = "\n</body></html>\n";
  parts.push(tail);
  return Buffer.from(parts.join(""), "utf8");
}

// ---------------------------------------------------------------------------
// 2. PalmDOC LZ77 Encoder (`mobi 0.8.0` + Spec Compatible)
// ---------------------------------------------------------------------------

function needsEscape(b) {
  return (b >= 0x01 && b <= 0x08) || b >= 0x80;
}

function hash3(src, pos) {
  const v = ((src[pos] << 16) | (src[pos + 1] << 8) | src[pos + 2]) >>> 0;
  return (Math.imul(v, 0x1e35a7bd) >>> 20) & 0xfff;
}

// Compresses a single <=4096B record with canonical PalmDOC LZ77 while obeying:
//   (a) dist >= match_len (avoids `mobi 0.8.0` palmdoc.rs overlap truncation bug)
//   (b) pos > out.length + 2 (avoids `mobi 0.8.0` palmdoc.rs `if pos >= text.len() { return text; }` bug)
function palmdocCompressCompat(src) {
  const n = src.length;
  const out = [];
  const head = new Int32Array(4096).fill(-1);
  const prev = new Int32Array(2048).fill(-1);

  let pos = 0;
  while (pos < n) {
    let bestLen = 0;
    let bestDist = 0;

    if (n - pos >= 3) {
      const h = hash3(src, pos);
      let cand = head[h];
      // Guarantee `encoded_pos < uncompressed_pos` strictly when emitting 0x80..0xBF
      const allowMatch = pos > out.length + 2;

      if (allowMatch) {
        const maxMlen = Math.min(10, n - pos);
        let steps = 0;
        while (cand !== -1 && steps < 24) {
          const dist = pos - cand;
          if (dist <= 0 || dist > 2047) break;
          const limitLen = Math.min(maxMlen, dist);
          if (
            limitLen >= 3 &&
            src[cand] === src[pos] &&
            src[cand + 1] === src[pos + 1] &&
            src[cand + 2] === src[pos + 2]
          ) {
            let ml = 3;
            while (ml < limitLen && src[cand + ml] === src[pos + ml]) {
              ml++;
            }
            if (ml > bestLen) {
              bestLen = ml;
              bestDist = dist;
              if (bestLen === maxMlen) break;
            }
          }
          cand = prev[cand & 2047];
          steps++;
        }
      }

      prev[pos & 2047] = head[h];
      head[h] = pos;
    }

    if (bestLen >= 3) {
      const code = 0x8000 | (bestDist << 3) | (bestLen - 3);
      out.push((code >> 8) & 0xff, code & 0xff);
      for (let k = 1; k < bestLen; k++) {
        const ip = pos + k;
        if (n - ip >= 3) {
          const ih = hash3(src, ip);
          prev[ip & 2047] = head[ih];
          head[ih] = ip;
        }
      }
      pos += bestLen;
    } else {
      const b = src[pos];
      if (b === 0x20 && pos + 1 < n && src[pos + 1] >= 0x40 && src[pos + 1] <= 0x7f) {
        out.push(src[pos + 1] ^ 0x80);
        const ip = pos + 1;
        if (n - ip >= 3) {
          const ih = hash3(src, ip);
          prev[ip & 2047] = head[ih];
          head[ih] = ip;
        }
        pos += 2;
      } else if (needsEscape(b)) {
        let run = 1;
        while (run < 8 && pos + run < n && needsEscape(src[pos + run])) {
          run++;
        }
        out.push(run);
        for (let j = 0; j < run; j++) {
          out.push(src[pos + j]);
          if (j > 0 && n - (pos + j) >= 3) {
            const ip = pos + j;
            const ih = hash3(src, ip);
            prev[ip & 2047] = head[ih];
            head[ih] = ip;
          }
        }
        pos += run;
      } else {
        out.push(b);
        pos++;
      }
    }
  }
  return Buffer.from(out);
}

// Rewind `end` inside `buf` so we never split a multi-byte UTF-8 sequence across records.
function utf8SafeSplitEnd(buf, start, proposedEnd) {
  let end = proposedEnd;
  while (end > start && (buf[end] & 0xc0) === 0x80) {
    end--;
  }
  return end > start ? end : proposedEnd;
}

// ---------------------------------------------------------------------------
// 3. Build Complete Canonical `.mobi` Container
// ---------------------------------------------------------------------------

function u16be(v) {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v >>> 0, 0);
  return b;
}

function u32be(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}

function buildFlisRecord() {
  return Buffer.concat([
    Buffer.from("FLIS", "ascii"),
    u32be(8),
    u16be(65),
    u16be(0),
    u32be(0),
    u32be(0xffffffff),
    u16be(1),
    u16be(3),
    u32be(3),
    u32be(1),
    u32be(0xffffffff),
  ]);
}

function buildFcisRecord(textLength) {
  return Buffer.concat([
    Buffer.from("FCIS", "ascii"),
    u32be(20),
    u32be(16),
    u32be(1),
    u32be(0),
    u32be(textLength),
    u32be(0),
    u32be(32),
    u32be(8),
    u16be(1),
    u16be(1),
    u32be(0),
  ]);
}

function buildEofRecord() {
  return Buffer.from([0xe9, 0x8e, 0x0d, 0x0a]);
}

function buildMobiFixture() {
  const RECORD_SIZE = 4096;
  // Target ~480 KiB uncompressed UTF-8 HTML -> compresses to ~212-220 KiB .mobi
  const fullHtml = generateBookHtml(480 * 1024);

  // Split into UTF-8-safe 4096B chunks and compress with PalmDOC LZ77
  const rawChunks = [];
  const compChunks = [];
  let pos = 0;
  while (pos < fullHtml.length) {
    let end = Math.min(pos + RECORD_SIZE, fullHtml.length);
    if (end < fullHtml.length) {
      end = utf8SafeSplitEnd(fullHtml, pos, end);
    }
    const chunk = fullHtml.subarray(pos, end);
    rawChunks.push(chunk);
    compChunks.push(palmdocCompressCompat(chunk));
    pos = end;
  }

  const textRecordCount = compChunks.length;
  // Layout:
  //   [0]               Record 0 (PalmDOC + MOBI + EXTH + full_name)
  //   [1..textCount]    Text records (PalmDOC LZ77)
  //   [textCount + 1]   Empty separator record (0 bytes; matches Calibre/Kindlegen layout so
  //                     `mobi 0.8.0` RawRecords::range(1..first_non_book) reads ALL text records!)
  //   [textCount + 2]   FLIS (36 bytes)
  //   [textCount + 3]   FCIS (44 bytes)
  //   [textCount + 4]   EOF  (4 bytes)
  const firstNonBookIndex = textRecordCount + 2; // points at FLIS; mobi 0.8.0 reads [1..textCount+1) = 1..=textCount!
  const flisIdx = textRecordCount + 2;
  const fcisIdx = textRecordCount + 3;
  const totalRecords = textRecordCount + 5;

  // Distinct EXTH records (16 unique types so IndexMap iteration in mobi 0.8.0 matches wire order!)
  const exthEntries = [
    [100, Buffer.from("Dr. Elena Vance & Prof. Marcus Thorne", "utf8")],
    [101, Buffer.from("Blood-Libs Technical Press", "utf8")],
    [102, Buffer.from("Systems Architecture Series", "utf8")],
    [
      103,
      Buffer.from(
        "A deterministic binary e-book benchmark monograph exercising PalmDB record tables, PalmDOC LZ77 sliding-window compression, MOBI headers, and EXTH bibliographic metadata.",
        "utf8"
      ),
    ],
    [104, Buffer.from("978-1-960216-01-4", "utf8")],
    [105, Buffer.from("Computer Science / File Formats", "utf8")],
    [106, Buffer.from("2026-12-31T00:00:00Z", "utf8")],
    [107, Buffer.from("Rigorous specification-first analysis of Mobipocket binary containers.", "utf8")],
    [108, Buffer.from("Blood-Libs Benchmark Suite (gen_fixture.mjs)", "utf8")],
    [109, Buffer.from("MIT License - Public Benchmark Fixture", "utf8")],
    [110, Buffer.from("COM051000", "utf8")],
    [111, Buffer.from("Monograph", "utf8")],
    [112, Buffer.from("Blood-Libs/mobi-ebook", "utf8")],
    [113, Buffer.from("B00MOBI216", "utf8")],
    [503, Buffer.from("The Architecture of Binary E-Book Containers (Bench Edition)", "utf8")],
    [524, Buffer.from("en-US", "utf8")],
  ];

  const exthParts = [Buffer.from("EXTH", "ascii"), u32be(0), u32be(exthEntries.length)];
  for (const [typeId, payload] of exthEntries) {
    exthParts.push(u32be(typeId), u32be(payload.length + 8), payload);
  }
  let exthBuf = Buffer.concat(exthParts);
  const exthPad = (4 - (exthBuf.length & 3)) & 3;
  if (exthPad > 0) exthBuf = Buffer.concat([exthBuf, Buffer.alloc(exthPad)]);
  exthBuf.writeUInt32BE(exthBuf.length, 4);

  const fullName = Buffer.from("The Architecture of Binary E-Book Containers", "utf8");
  const mobiHeaderLen = 232;
  const fullNameOffset = 16 + mobiHeaderLen + exthBuf.length;

  // PalmDOC header (16B)
  const palmdocHdr = Buffer.concat([
    u16be(2), // Compression = PalmDoc
    u16be(0),
    u32be(fullHtml.length),
    u16be(textRecordCount),
    u16be(RECORD_SIZE),
    u16be(0), // Encryption = None
    u16be(0),
  ]);

  // MOBI header (232B)
  const mobiHdr = Buffer.alloc(232, 0);
  mobiHdr.write("MOBI", 0, "ascii");
  mobiHdr.writeUInt32BE(mobiHeaderLen, 4);
  mobiHdr.writeUInt32BE(2, 8); // MobipocketBook
  mobiHdr.writeUInt32BE(65001, 12); // UTF-8
  mobiHdr.writeUInt32BE(0x216b0001, 16); // unique ID
  mobiHdr.writeUInt32BE(6, 20); // gen_version
  for (let i = 0; i < 10; i++) mobiHdr.writeUInt32BE(0xffffffff, 24 + i * 4);
  mobiHdr.writeUInt32BE(firstNonBookIndex, 64);
  mobiHdr.writeUInt32BE(fullNameOffset, 68);
  mobiHdr.writeUInt32BE(fullName.length, 72);
  mobiHdr.writeUInt32BE(0x00000409, 76); // en-US (sub=4, lang=9)
  mobiHdr.writeUInt32BE(0, 80);
  mobiHdr.writeUInt32BE(0, 84);
  mobiHdr.writeUInt32BE(6, 88); // min_version
  mobiHdr.writeUInt32BE(0xffffffff, 92); // first_image_index
  mobiHdr.writeUInt32BE(0, 96);
  mobiHdr.writeUInt32BE(0, 100);
  mobiHdr.writeUInt32BE(0, 104);
  mobiHdr.writeUInt32BE(0, 108);
  mobiHdr.writeUInt32BE(0x50, 112); // exth_flags (bit 0x40 set)
  mobiHdr.writeUInt32BE(0xffffffff, 148);
  mobiHdr.writeUInt32BE(0xffffffff, 152); // drm_offset = no DRM
  mobiHdr.writeUInt16BE(1, 176); // first_content_record
  mobiHdr.writeUInt16BE(textRecordCount, 178); // last_content_record
  mobiHdr.writeUInt32BE(1, 180);
  mobiHdr.writeUInt32BE(fcisIdx, 184);
  mobiHdr.writeUInt32BE(1, 188);
  mobiHdr.writeUInt32BE(flisIdx, 192);
  mobiHdr.writeUInt32BE(1, 196);
  mobiHdr.writeUInt32BE(0xffffffff, 208);
  mobiHdr.writeUInt32BE(0, 212);
  mobiHdr.writeUInt32BE(0xffffffff, 216);
  mobiHdr.writeUInt32BE(0xffffffff, 220);
  mobiHdr.writeUInt32BE(0, 224); // extra_record_data_flags = 0
  mobiHdr.writeUInt32BE(0xffffffff, 228);

  let rec0 = Buffer.concat([palmdocHdr, mobiHdr, exthBuf, fullName, Buffer.from([0, 0])]);
  const r0Pad = (4 - (rec0.length & 3)) & 3;
  if (r0Pad > 0) rec0 = Buffer.concat([rec0, Buffer.alloc(r0Pad)]);

  const allRecords = [
    rec0,
    ...compChunks,
    Buffer.alloc(0), // empty separator record [textRecordCount + 1]
    buildFlisRecord(),
    buildFcisRecord(fullHtml.length),
    buildEofRecord(),
  ];
  if (allRecords.length !== totalRecords) {
    throw new Error(`record count mismatch: ${allRecords.length} vs ${totalRecords}`);
  }

  // 78-byte PalmDB header
  const pdbHdr = Buffer.alloc(78, 0);
  pdbHdr.write("Binary_EBook_Containers_Bench", 0, "ascii");
  pdbHdr.writeUInt16BE(0, 32); // attributes
  pdbHdr.writeUInt16BE(0, 34); // version
  pdbHdr.writeUInt32BE(1735603200, 36); // creation_date
  pdbHdr.writeUInt32BE(1735603200, 40); // modification_date
  pdbHdr.writeUInt32BE(0, 44);
  pdbHdr.writeUInt32BE(0, 48);
  pdbHdr.writeUInt32BE(0, 52);
  pdbHdr.writeUInt32BE(0, 56);
  pdbHdr.write("BOOK", 60, "ascii");
  pdbHdr.write("MOBI", 64, "ascii");
  pdbHdr.writeUInt32BE(totalRecords, 68);
  pdbHdr.writeUInt32BE(0, 72);
  pdbHdr.writeUInt16BE(totalRecords, 76);

  const dataStart = 78 + totalRecords * 8 + 2;
  const table = Buffer.alloc(totalRecords * 8 + 2, 0);
  let curOff = dataStart;
  for (let i = 0; i < totalRecords; i++) {
    table.writeUInt32BE(curOff, i * 8);
    table[i * 8 + 4] = 0;
    table[i * 8 + 5] = (i >> 16) & 0xff;
    table[i * 8 + 6] = (i >> 8) & 0xff;
    table[i * 8 + 7] = i & 0xff;
    curOff += allRecords[i].length;
  }

  const mobiFile = Buffer.concat([pdbHdr, table, ...allRecords]);
  return { mobiFile, fullHtml, rawChunks, textRecordCount, exthEntries };
}

// ---------------------------------------------------------------------------
// 4. Independent JS Wire Oracle + Exact `mobi 0.8.0` Simulator
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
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

function foldStr(h, buf) {
  return foldBytes(mix(h, buf.length), buf);
}

function foldOptStr(h, bufOrNull) {
  if (bufOrNull !== null && bufOrNull !== undefined) {
    return foldStr(mix(h, 1n), bufOrNull);
  }
  return mix(h, 0n);
}

// Exact line-by-line port of `mobi 0.8.0`'s `src/compression/palmdoc.rs` to guarantee
// our fixture triggers ZERO quirks in upstream `mobi 0.8.0`!
function decompressMobi080(data) {
  const out = [];
  let pos = 0;
  let prev = null;
  while (pos < data.length) {
    const byte = data[pos++];
    if (prev !== null) {
      const old = prev;
      prev = null;
      const distLen = ((old << 8) | byte) & 0x3fff;
      const offset = distLen >> 3;
      const len = (distLen & 7) + 3;
      const start = offset > out.length ? offset % out.length : out.length - offset;
      const end = start + len >= out.length ? out.length : start + len;
      for (let i = start; i < end; i++) {
        out.push(out[i]);
      }
    } else if (byte === 0x00 || (byte >= 0x09 && byte <= 0x7f)) {
      out.push(byte);
    } else if (byte >= 0x01 && byte <= 0x08) {
      if (pos + byte <= data.length) {
        for (let k = 0; k < byte; k++) out.push(data[pos + k]);
        pos += byte;
      }
    } else if (byte >= 0x80 && byte <= 0xbf) {
      if (pos >= out.length) {
        throw new Error(`mobi 0.8.0 palmdoc bug triggered: pos=${pos} >= out.length=${out.length}`);
      }
      prev = byte;
    } else {
      out.push(0x20, byte ^ 0x80);
    }
  }
  return Buffer.from(out);
}

function oracleComputeChecksum(mobiBuf, expectedHtml) {
  // Parse PDB header
  let nul = mobiBuf.indexOf(0, 0);
  if (nul < 0 || nul > 32) nul = 32;
  const pdbName = mobiBuf.subarray(0, nul);
  const created = mobiBuf.readUInt32BE(36);
  const modified = mobiBuf.readUInt32BE(40);
  const numRecords = mobiBuf.readUInt16BE(76);

  const offsets = [];
  for (let i = 0; i < numRecords; i++) {
    offsets.push(mobiBuf.readUInt32BE(78 + i * 8));
  }
  const recSlice = (idx) =>
    mobiBuf.subarray(offsets[idx], idx + 1 < numRecords ? offsets[idx + 1] : mobiBuf.length);

  const rec0 = recSlice(0);
  const compression = rec0.readUInt16BE(0);
  const textLength = rec0.readUInt32BE(4);
  const recordCount = rec0.readUInt16BE(8);
  const recordSize = rec0.readUInt16BE(10);
  const encryption = rec0.readUInt16BE(12);

  if (rec0.subarray(16, 20).toString("ascii") !== "MOBI") throw new Error("missing MOBI");
  const mobiHdrLen = rec0.readUInt32BE(20);
  const mobiType = rec0.readUInt32BE(24);
  const encoding = rec0.readUInt32BE(28);
  const genVersion = rec0.readUInt32BE(36);
  const firstNonBook = rec0.readUInt32BE(80);
  const fullNameOff = rec0.readUInt32BE(84);
  const fullNameLen = rec0.readUInt32BE(88);
  const langCode = rec0[95];
  const exthFlags = rec0.readUInt32BE(128);
  const firstContent = rec0.readUInt16BE(192);

  // Verify `mobi 0.8.0` RawRecords::range(firstContent..firstNonBook) yields exact text records!
  const mobi080Start = Math.min(firstContent, numRecords - 1);
  const mobi080End = Math.min(firstNonBook - 1, numRecords - 1);
  if (mobi080Start !== 1 || mobi080End !== 1 + recordCount) {
    throw new Error(
      `mobi 0.8.0 range mismatch: [${mobi080Start}..${mobi080End}) vs expected [1..${1 + recordCount})`
    );
  }

  // Parse EXTH
  const exthRecs = [];
  const exthMap = new Map();
  if ((exthFlags & 0x40) !== 0) {
    let ep = 16 + mobiHdrLen;
    if (rec0.subarray(ep, ep + 4).toString("ascii") !== "EXTH") throw new Error("missing EXTH");
    const exthCount = rec0.readUInt32BE(ep + 8);
    ep += 12;
    for (let i = 0; i < exthCount; i++) {
      const rt = rec0.readUInt32BE(ep);
      const rl = rec0.readUInt32BE(ep + 4);
      const val = rec0.subarray(ep + 8, ep + rl);
      exthRecs.push([rt, val]);
      if (!exthMap.has(rt)) exthMap.set(rt, val);
      ep += rl;
    }
  }

  const fullName = rec0.subarray(fullNameOff, fullNameOff + fullNameLen);
  const title = exthMap.get(503) ?? fullName;

  // Fold exactly matching Blood & Rust kernels
  let h = FNV_OFFSET;
  h = foldStr(h, pdbName);
  h = foldStr(h, title);
  h = mix(h, created);
  h = mix(h, modified);

  h = mix(h, compression);
  h = mix(h, encryption);
  h = mix(h, textLength);
  h = mix(h, recordCount);
  h = mix(h, recordSize);
  h = mix(h, encoding);
  h = mix(h, mobiType);
  h = mix(h, langCode);
  h = mix(h, genVersion);

  h = foldOptStr(h, exthMap.get(100) ?? null); // Author
  h = foldOptStr(h, exthMap.get(101) ?? null); // Publisher
  h = foldOptStr(h, exthMap.get(103) ?? null); // Description
  h = foldOptStr(h, exthMap.get(104) ?? null); // Isbn
  h = foldOptStr(h, exthMap.get(106) ?? null); // PublishDate
  h = foldOptStr(h, exthMap.get(108) ?? null); // Contributor

  h = mix(h, exthRecs.length);
  for (const [rt, val] of exthRecs) {
    h = mix(h, rt);
    h = foldStr(h, val);
  }

  // Decompress every text record using the exact `mobi 0.8.0` algorithm & verify UTF-8 + bit parity!
  const decParts = [];
  let totalDecompressed = 0;
  const td = new TextDecoder("utf-8", { fatal: true });
  for (let i = mobi080Start; i < mobi080End; i++) {
    const dec = decompressMobi080(recSlice(i));
    td.decode(dec); // strict UTF-8 per record, matching `mobi 0.8.0` content_as_string()
    decParts.push(dec);
    h = foldBytes(h, dec);
    totalDecompressed += dec.length;
  }
  const reconstructed = Buffer.concat(decParts);
  if (!reconstructed.equals(expectedHtml)) {
    throw new Error(
      `Decompressed text mismatch: got ${reconstructed.length}, expected ${expectedHtml.length}`
    );
  }
  h = mix(h, totalDecompressed);
  if (h === REJECTED) h = h ^ 1n;
  return { checksum: h, totalDecompressed, recordCount, exthCount: exthRecs.length };
}

// ---------------------------------------------------------------------------
// 5. Main: Generate, Verify Determinism, Verify Oracle, Write fixture.bin
// ---------------------------------------------------------------------------

const run1 = buildMobiFixture();
const run2 = buildMobiFixture();
const sha1 = crypto.createHash("sha256").update(run1.mobiFile).digest("hex");
const sha2 = crypto.createHash("sha256").update(run2.mobiFile).digest("hex");
if (sha1 !== sha2) {
  throw new Error(`Non-deterministic fixture! ${sha1} !== ${sha2}`);
}

const oracle = oracleComputeChecksum(run1.mobiFile, run1.fullHtml);
fs.writeFileSync(OUT_PATH, run1.mobiFile);

console.log(`fixture.bin written: ${OUT_PATH}`);
console.log(`  compressed_bytes  = ${run1.mobiFile.length} (${(run1.mobiFile.length / 1024).toFixed(2)} KiB)`);
console.log(`  text_bytes        = ${oracle.totalDecompressed} (${(oracle.totalDecompressed / 1024).toFixed(2)} KiB)`);
console.log(`  compression_ratio = ${((run1.mobiFile.length / oracle.totalDecompressed) * 100).toFixed(2)}%`);
console.log(`  text_records      = ${oracle.recordCount}`);
console.log(`  exth_records      = ${oracle.exthCount}`);
console.log(`  sha256 (2x exact) = ${sha1}`);
console.log(`  oracle_fnv1a_dec  = ${oracle.checksum.toString(10)}`);
console.log(`  oracle_fnv1a_hex  = 0x${oracle.checksum.toString(16).padStart(16, "0")}`);
