#!/usr/bin/env node
// Deterministic 7-Zip (`.7z`) benchmark fixture generator & independent wire-level JS oracle
// for Benchmark 199 (Blood `sevenz_archive` v0.1.0 vs Rust `sevenz-rust2` 0.30.0).
//
// Generates `_bench/199-sevenz-archive/fixture.bin` (~160-240 KiB compressed /
// ~450-600 KiB uncompressed) containing a real, 100% `7zFormat.txt`-compliant `.7z`
// archive with 3 solid folders and 48 entries:
//   - Folder 0 (LZMA2):            18 streamed files (source code, JSON/TOML/YAML configs,
//                                  markdown docs, Unicode UTF-16LE paths) + 1 interleaved directory
//   - Folder 1 (Delta(4) + LZMA2): 14 streamed 32-bit binary numerical telemetry tables
//                                  + 1 interleaved empty file (0 bytes)
//   - Folder 2 (Copy):             11 streamed pre-compressed / high-entropy asset blobs
//   - Trailing entries:             3 empty directories (including Unicode UTF-16LE path)
//
// Every entry carries Windows FILETIME `MTime` and `WinAttributes`, and all 43 streamed
// files carry per-stream IEEE CRC-32 checksums in `SubStreamsInfo`.
// Zero Math.random(), zero wall-clock timestamps — 100% reproducible SHA-256.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Parity Checksum (must match Blood & Rust kernels bit-for-bit)
// ---------------------------------------------------------------------------
const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function mixBytes(h, buf) {
  h = mix(h, buf.length);
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// ---------------------------------------------------------------------------
// IEEE CRC-32 (reflected polynomial 0xEDB88320)
// ---------------------------------------------------------------------------
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (c >>> 8) ^ CRC32_TABLE[(c ^ buf[i]) & 0xff];
  }
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// Deterministic PRNG (xorshift64*) & Realistic Content Generators
// ---------------------------------------------------------------------------
function makeRng(seed) {
  let s = BigInt(seed) & MASK64;
  return {
    nextU64() {
      s ^= (s >> 12n) & MASK64;
      s ^= (s << 25n) & MASK64;
      s ^= (s >> 27n) & MASK64;
      return (s * 0x2545f4914f6cdd1dn) & MASK64;
    },
    nextU32() {
      return Number(this.nextU64() & 0xffffffffn) >>> 0;
    },
  };
}

function genSourceFile(idx, targetBytes, rng) {
  const lines = [];
  lines.push(`/// Module mod_${String(idx).padStart(2, "0")} — deterministic benchmark source file`);
  lines.push(`namespace bench_pkg_${idx}`);
  lines.push("");
  let fnIdx = 0;
  let len = lines.join("\n").length;
  while (len < targetBytes) {
    const a = (rng.nextU32() % 97) + 3;
    const b = (rng.nextU32() % 251) + 7;
    const kind = fnIdx % 4;
    let block;
    if (kind === 0) {
      block = [
        `pub fn compute_metric_${idx}_${fnIdx}(acc: u64, step: u64) -> u64 {`,
        `    let x: u64 = (acc * ${a}u64 + step * ${b}u64) ^ 0x${((idx * 0x1021 + fnIdx * 0x9e37) >>> 0).toString(16)}u64`,
        `    if x > ${(a * b * 17)}u64 { x - ${a}u64 } else { x + ${b}u64 }`,
        `}`,
        "",
      ].join("\n");
    } else if (kind === 1) {
      block = [
        `priv struct Record_${idx}_${fnIdx} {`,
        `    pub id: u64`,
        `    pub region_code: u32`,
        `    pub checksum: u32`,
        `    pub payload_len: u64`,
        `}`,
        "",
      ].join("\n");
    } else if (kind === 2) {
      block = [
        `// Telemetry pipeline stage ${fnIdx}: delta=${a}, stride=${b}, shard=${idx % 8}`,
        `priv fn fold_window_${fnIdx}(src: [u8], limit: u64) -> u64 {`,
        `    let h: u64 = ${0x1000 + fnIdx * 13}u64`,
        `    let i: u64 = 0u64`,
        `    while i < limit && i < src.len() {`,
        `        h = (h * 31u64) ^ src[i].to_u64()`,
        `        i += 1u64`,
        `    }`,
        `    h`,
        `}`,
        "",
      ].join("\n");
    } else {
      block = [
        `// Config table entry #${fnIdx}: host=node-${(fnIdx % 16).toString().padStart(2, "0")}.internal port=${8000 + (fnIdx % 64)} weight=${a}`,
        `pub const CONST_${idx}_${fnIdx}: u64 = ${((BigInt(a) << 16n) | BigInt(b)).toString()}u64`,
        "",
      ].join("\n");
    }
    lines.push(block);
    len += block.length + 1;
    fnIdx++;
  }
  return Buffer.from(lines.join("\n").slice(0, targetBytes), "utf8");
}

function genJsonConfig(idx, targetBytes, rng) {
  const regions = ["sa-east-1", "us-east-1", "eu-central-1", "ap-northeast-1", "us-west-2"];
  const services = ["ingestor", "compactor", "querier", "gateway", "scheduler", "archiver"];
  const items = [];
  let len = 32;
  let k = 0;
  while (len < targetBytes) {
    const entry = JSON.stringify({
      id: `svc-${idx}-${String(k).padStart(4, "0")}`,
      region: regions[(idx + k) % regions.length],
      service: services[(k * 3 + idx) % services.length],
      replicas: (rng.nextU32() % 12) + 1,
      budget_ms: 50 + (rng.nextU32() % 450),
      enabled: (k + idx) % 5 !== 0,
      tags: ["prod", `tier-${k % 3}`, `shard-${(idx + k) % 16}`],
    });
    items.push(entry);
    len += entry.length + 3;
    k++;
  }
  const text = `{\n  "version": "2026.12",\n  "shard": ${idx},\n  "nodes": [\n    ${items.join(",\n    ")}\n  ]\n}\n`;
  return Buffer.from(text, "utf8");
}

function genNumericTable32(idx, numRows, rng) {
  // 32-bit LE structured numerical telemetry (4-byte stride ideal for Delta(4) + LZMA2):
  // Smooth monotonic counters + periodic wave + bounded jitter -> realistic ratio!
  const buf = Buffer.allocUnsafe(numRows * 4);
  let base = ((idx + 1) * 100000) >>> 0;
  for (let i = 0; i < numRows; i++) {
    const step = 16 + ((i * 7 + idx * 3) & 0x3f);
    const noise = (rng.nextU32() & 0xff) - 128;
    const val = (base + i * step + ((i & 7) * 512) + noise) >>> 0;
    buf.writeUInt32LE(val, i * 4);
  }
  return buf;
}

function genHighEntropyAsset(idx, size, rng) {
  // Pre-compressed / high-entropy binary asset stored in Copy folder (realistic media/crypto blob)
  const buf = Buffer.allocUnsafe(size);
  let i = 0;
  while (i + 4 <= size) {
    const w = (rng.nextU32() ^ ((idx * 0x9e3779b1 + i * 0x85ebca6b) >>> 0)) >>> 0;
    buf.writeUInt32LE(w, i);
    i += 4;
  }
  while (i < size) {
    buf[i] = rng.nextU32() & 0xff;
    i++;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// 7z Encoding Helpers (7zFormat.txt)
// ---------------------------------------------------------------------------
const SEVENZ_SIG = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);

const K_END = 0x00;
const K_HEADER = 0x01;
const K_MAIN_STREAMS_INFO = 0x04;
const K_FILES_INFO = 0x05;
const K_PACK_INFO = 0x06;
const K_UNPACK_INFO = 0x07;
const K_SUB_STREAMS_INFO = 0x08;
const K_SIZE = 0x09;
const K_CRC = 0x0a;
const K_FOLDER = 0x0b;
const K_CODERS_UNPACK_SIZE = 0x0c;
const K_NUM_UNPACK_STREAM = 0x0d;
const K_EMPTY_STREAM = 0x0e;
const K_EMPTY_FILE = 0x0f;
const K_NAME = 0x11;
const K_M_TIME = 0x14;
const K_WIN_ATTRIBUTES = 0x15;

function write7zU64(out, valBig) {
  let value = BigInt(valBig);
  let first = 0;
  let mask = 0x80;
  let i = 0;
  while (i < 8) {
    if (value < 1n << BigInt(7 * (i + 1))) {
      first |= Number(value >> BigInt(8 * i));
      break;
    }
    first |= mask;
    mask >>= 1;
    i++;
  }
  out.push(first & 0xff);
  for (let j = 0; j < i; j++) {
    out.push(Number(value & 0xffn));
    value >>= 8n;
  }
}

function writeU32LE(out, v) {
  out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
}

function writeU64LE(out, vBig) {
  let v = BigInt(vBig);
  for (let i = 0; i < 8; i++) {
    out.push(Number(v & 0xffn));
    v >>= 8n;
  }
}

function writeBitSet(out, bools) {
  let acc = 0;
  let shift = 7;
  for (let i = 0; i < bools.length; i++) {
    if (bools[i]) acc |= 1 << shift;
    if (shift === 0) {
      out.push(acc);
      acc = 0;
      shift = 7;
    } else {
      shift--;
    }
  }
  if (shift !== 7) out.push(acc);
}

function deltaEncode(buf, distance) {
  const out = Buffer.from(buf);
  for (let i = out.length - 1; i >= distance; i--) {
    out[i] = (out[i] - out[i - distance]) & 0xff;
  }
  return out;
}

function deltaDecode(buf, distance) {
  const out = Buffer.from(buf);
  for (let i = distance; i < out.length; i++) {
    out[i] = (out[i] + out[i - distance]) & 0xff;
  }
  return out;
}

function lzma2CompressRaw(buf, dictSize) {
  // Deterministic single-threaded raw LZMA2 stream via official liblzma (`xz`).
  return execFileSync(
    "xz",
    [
      "--format=raw",
      "--threads=1",
      `--lzma2=dict=${dictSize},lc=3,lp=0,pb=2,mode=fast,nice=64,mf=hc4`,
      "-c",
    ],
    { input: buf, maxBuffer: 64 * 1024 * 1024 }
  );
}

function lzma2DecompressRaw(buf, dictSize) {
  return execFileSync(
    "xz",
    ["--format=raw", "--threads=1", `--lzma2=dict=${dictSize}`, "-d", "-c"],
    { input: buf, maxBuffer: 64 * 1024 * 1024 }
  );
}

function lzma2DictProp(dictSize) {
  for (let p = 0; p <= 40; p++) {
    const sz = p === 40 ? 0xffffffff : (2 | (p & 1)) * 2 ** ((p >>> 1) + 11);
    if (sz >= dictSize) return p;
  }
  return 40;
}

function unixSecsToFiletime(secs) {
  return (BigInt(secs) + 11644473600n) * 10000000n;
}

// ---------------------------------------------------------------------------
// Build the 48-Entry, 3-Solid-Folder Fixture
// ---------------------------------------------------------------------------
function buildFixture() {
  const rng = makeRng(0x5e7e_2026_1990_0001n);
  const BASE_MTIME = 1767225600; // 2026-01-01T00:00:00Z
  const DICT_SIZE = 262144; // 256 KiB (LZMA2 prop = 0x0c)
  const DICT_PROP = lzma2DictProp(DICT_SIZE);

  // Entries list in exact FilesInfo order.
  // Placement rule ensuring identical order between FilesInfo and sevenz-rust2::for_each_entries:
  //   - Folder 0 (LZMA2): 18 streamed files + 1 interleaved directory strictly inside -> 19 entries
  //   - Folder 1 (Delta(4) + LZMA2): 14 streamed tables + 1 interleaved empty file strictly inside -> 15 entries
  //   - Folder 2 (Copy): 11 streamed high-entropy assets -> 11 entries
  //   - Trailing empty directories: 3 directories -> 3 entries
  // Total = 48 entries!
  const entries = [];
  const folderSpecs = [];

  // ---- Folder 0: LZMA2 solid block (18 streamed files + 1 interleaved dir) ----
  const f0Names = [
    "src/engine.blood",
    "src/coders/lzma2_fast.blood",
    "src/coders/delta_bcj.blood",
    "src/metadata/parser.blood",
    "src/reader/solid_stream.blood",
    "src/writer/canonical.blood",
    "config/cluster_prod.json",
    "config/routing_rules.json",
    "docs/relatório_técnico.md",
    // index 9 will be interleaved directory!
    "i18n/日本語_config.json",
    "src/telemetry/metrics.blood",
    "src/telemetry/traces.blood",
    "src/storage/wal_index.blood",
    "src/storage/compaction.blood",
    "config/limits_security.json",
    "config/alerts_são_paulo.json",
    "docs/architecture_v2.md",
    "docs/changelog_2026.md",
  ];
  const f0Payloads = [];
  const f0SubSizes = [];
  const f0SubCrcs = [];
  for (let i = 0; i < f0Names.length; i++) {
    if (i === 9) {
      entries.push({
        name: "src/internal",
        hasStream: false,
        isDir: true,
        mtime: unixSecsToFiletime(BASE_MTIME + entries.length * 60),
        winAttrs: 0x10,
        data: Buffer.alloc(0),
        crc: 0,
      });
    }
    const name = f0Names[i];
    const target = 9500 + ((i * 1913) % 7000); // ~9.5..16.5 KiB each -> ~235 KiB total
    const data = name.endsWith(".json")
      ? genJsonConfig(i, target, rng)
      : genSourceFile(i, target, rng);
    const c = crc32(data);
    f0Payloads.push(data);
    f0SubSizes.push(data.length);
    f0SubCrcs.push(c);
    entries.push({
      name,
      hasStream: true,
      isDir: false,
      mtime: unixSecsToFiletime(BASE_MTIME + entries.length * 60),
      winAttrs: 0x20,
      data,
      crc: c,
    });
  }
  const f0Raw = Buffer.concat(f0Payloads);
  const f0Packed = lzma2CompressRaw(f0Raw, DICT_SIZE);
  folderSpecs.push({
    label: "LZMA2",
    rawLen: f0Raw.length,
    packed: f0Packed,
    coders: [{ id: [0x21], props: [DICT_PROP], unpackSize: f0Raw.length }],
    subSizes: f0SubSizes,
    subCrcs: f0SubCrcs,
  });

  // ---- Folder 1: Delta(distance=4) + LZMA2 solid block (14 tables + 1 interleaved empty file) ----
  const f1Payloads = [];
  const f1SubSizes = [];
  const f1SubCrcs = [];
  for (let i = 0; i < 14; i++) {
    if (i === 7) {
      entries.push({
        name: "data/marker_empty.dat",
        hasStream: false,
        isDir: false, // empty file!
        mtime: unixSecsToFiletime(BASE_MTIME + entries.length * 60),
        winAttrs: 0x20,
        data: Buffer.alloc(0),
        crc: 0,
      });
    }
    const rows = 2600 + ((i * 317) % 1200); // ~10.4..15.2 KiB each -> ~180 KiB total
    const data = genNumericTable32(i, rows, rng);
    const c = crc32(data);
    f1Payloads.push(data);
    f1SubSizes.push(data.length);
    f1SubCrcs.push(c);
    entries.push({
      name: `data/telemetry_${String(i).padStart(2, "0")}.bin`,
      hasStream: true,
      isDir: false,
      mtime: unixSecsToFiletime(BASE_MTIME + entries.length * 60),
      winAttrs: 0x20,
      data,
      crc: c,
    });
  }
  const f1Raw = Buffer.concat(f1Payloads);
  const f1Delta = deltaEncode(f1Raw, 4);
  const f1Packed = lzma2CompressRaw(f1Delta, DICT_SIZE);
  folderSpecs.push({
    label: "Delta(4)+LZMA2",
    rawLen: f1Raw.length,
    packed: f1Packed,
    // Coder 0: LZMA2 (packed -> delta stream), Coder 1: Delta(4) (delta stream -> raw), BindPair (in=1, out=0)
    coders: [
      { id: [0x21], props: [DICT_PROP], unpackSize: f1Raw.length },
      { id: [0x03], props: [0x03], unpackSize: f1Raw.length },
    ],
    subSizes: f1SubSizes,
    subCrcs: f1SubCrcs,
  });

  // ---- Folder 2: Copy solid block (11 streamed high-entropy assets) ----
  const f2Names = [
    "assets/chunk_00.bin",
    "assets/chunk_01.bin",
    "assets/chunk_02.bin",
    "assets/chunk_03.bin",
    "assets/chunk_04.bin",
    "assets/mídia_áudio.bin",
    "assets/chunk_06.bin",
    "assets/chunk_07.bin",
    "assets/chunk_08.bin",
    "assets/chunk_09.bin",
    "assets/chunk_10.bin",
  ];
  const f2Payloads = [];
  const f2SubSizes = [];
  const f2SubCrcs = [];
  for (let i = 0; i < f2Names.length; i++) {
    const sz = 9200 + ((i * 677) % 3400); // ~9.2..12.6 KiB each -> ~120 KiB stored
    const data = genHighEntropyAsset(i, sz, rng);
    const c = crc32(data);
    f2Payloads.push(data);
    f2SubSizes.push(data.length);
    f2SubCrcs.push(c);
    entries.push({
      name: f2Names[i],
      hasStream: true,
      isDir: false,
      mtime: unixSecsToFiletime(BASE_MTIME + entries.length * 60),
      winAttrs: 0x20,
      data,
      crc: c,
    });
  }
  const f2Raw = Buffer.concat(f2Payloads);
  folderSpecs.push({
    label: "Copy",
    rawLen: f2Raw.length,
    packed: f2Raw,
    coders: [{ id: [0x00], props: [], unpackSize: f2Raw.length }],
    subSizes: f2SubSizes,
    subCrcs: f2SubCrcs,
  });

  // ---- Trailing empty directories (3 entries -> total 48!) ----
  for (const dname of ["empty_logs", "docs/arquivos_antigos", "cache/tmp"]) {
    entries.push({
      name: dname,
      hasStream: false,
      isDir: true,
      mtime: unixSecsToFiletime(BASE_MTIME + entries.length * 60),
      winAttrs: 0x10,
      data: Buffer.alloc(0),
      crc: 0,
    });
  }

  if (entries.length !== 48) {
    throw new Error(`Expected 48 entries, got ${entries.length}`);
  }

  // ---- Serialize Packed Streams + Canonical kHeader (0x01) ----
  const packedAll = Buffer.concat(folderSpecs.map((f) => f.packed));
  const hdr = [];
  hdr.push(K_HEADER);
  hdr.push(K_MAIN_STREAMS_INFO);

  // PackInfo (0x06)
  hdr.push(K_PACK_INFO);
  write7zU64(hdr, 0);
  write7zU64(hdr, folderSpecs.length);
  hdr.push(K_SIZE);
  for (const f of folderSpecs) write7zU64(hdr, f.packed.length);
  hdr.push(K_CRC);
  hdr.push(1); // all pack CRCs defined
  for (const f of folderSpecs) writeU32LE(hdr, crc32(f.packed));
  hdr.push(K_END);

  // UnpackInfo (0x07)
  hdr.push(K_UNPACK_INFO);
  hdr.push(K_FOLDER);
  write7zU64(hdr, folderSpecs.length);
  hdr.push(0); // external = 0
  for (const f of folderSpecs) {
    write7zU64(hdr, f.coders.length);
    for (const c of f.coders) {
      const flags = c.id.length | (c.props.length > 0 ? 0x20 : 0);
      hdr.push(flags);
      for (const b of c.id) hdr.push(b);
      if (c.props.length > 0) {
        write7zU64(hdr, c.props.length);
        for (const b of c.props) hdr.push(b);
      }
    }
    for (let bi = 0; bi + 1 < f.coders.length; bi++) {
      write7zU64(hdr, bi + 1); // in_index
      write7zU64(hdr, bi); // out_index
    }
  }
  hdr.push(K_CODERS_UNPACK_SIZE);
  for (const f of folderSpecs) {
    for (const c of f.coders) write7zU64(hdr, c.unpackSize);
  }
  hdr.push(K_END);

  // SubStreamsInfo (0x08)
  hdr.push(K_SUB_STREAMS_INFO);
  hdr.push(K_NUM_UNPACK_STREAM);
  for (const f of folderSpecs) write7zU64(hdr, f.subSizes.length);
  hdr.push(K_SIZE);
  for (const f of folderSpecs) {
    for (let s = 0; s + 1 < f.subSizes.length; s++) write7zU64(hdr, f.subSizes[s]);
  }
  hdr.push(K_CRC);
  hdr.push(1); // all substream CRCs defined
  for (const f of folderSpecs) {
    for (const c of f.subCrcs) writeU32LE(hdr, c);
  }
  hdr.push(K_END);
  hdr.push(K_END); // end MainStreamsInfo

  // FilesInfo (0x05)
  hdr.push(K_FILES_INFO);
  write7zU64(hdr, entries.length);

  // kEmptyStream (0x0E)
  const esBits = entries.map((e) => !e.hasStream);
  const esBytes = [];
  writeBitSet(esBytes, esBits);
  hdr.push(K_EMPTY_STREAM);
  write7zU64(hdr, esBytes.length);
  hdr.push(...esBytes);

  // kEmptyFile (0x0F)
  const efBits = entries.filter((e) => !e.hasStream).map((e) => !e.isDir);
  const efBytes = [];
  writeBitSet(efBytes, efBits);
  hdr.push(K_EMPTY_FILE);
  write7zU64(hdr, efBytes.length);
  hdr.push(...efBytes);

  // kName (0x11) UTF-16LE null-terminated
  const nameBytes = [0]; // external = 0
  for (const e of entries) {
    const u16 = Buffer.from(e.name, "utf16le");
    for (let k = 0; k < u16.length; k++) nameBytes.push(u16[k]);
    nameBytes.push(0, 0);
  }
  hdr.push(K_NAME);
  write7zU64(hdr, nameBytes.length);
  hdr.push(...nameBytes);

  // kMTime (0x14) all defined
  const mtimeBytes = [1, 0]; // all_defined=1, external=0
  for (const e of entries) writeU64LE(mtimeBytes, e.mtime);
  hdr.push(K_M_TIME);
  write7zU64(hdr, mtimeBytes.length);
  hdr.push(...mtimeBytes);

  // kWinAttributes (0x15) all defined
  const attrBytes = [1, 0]; // all_defined=1, external=0
  for (const e of entries) writeU32LE(attrBytes, e.winAttrs);
  hdr.push(K_WIN_ATTRIBUTES);
  write7zU64(hdr, attrBytes.length);
  hdr.push(...attrBytes);

  hdr.push(K_END); // end FilesInfo
  hdr.push(K_END); // end Header

  const hdrBuf = Buffer.from(hdr);
  const nextOff = BigInt(packedAll.length);
  const nextSize = BigInt(hdrBuf.length);
  const nextCrc = crc32(hdrBuf);

  const sigHdr = Buffer.alloc(32);
  SEVENZ_SIG.copy(sigHdr, 0);
  sigHdr[6] = 0;
  sigHdr[7] = 4;
  sigHdr.writeBigUInt64LE(nextOff, 12);
  sigHdr.writeBigUInt64LE(nextSize, 20);
  sigHdr.writeUInt32LE(nextCrc, 28);
  sigHdr.writeUInt32LE(crc32(sigHdr.subarray(12, 32)), 8);

  const archive = Buffer.concat([sigHdr, packedAll, hdrBuf]);
  return { archive, folderSpecs, entries };
}

// ---------------------------------------------------------------------------
// Independent Wire-Level JS Oracle (Parses raw `.7z` bytes from scratch!)
// ---------------------------------------------------------------------------
function oracleParseAndChecksum(data) {
  if (data.length < 32) return REJECTED;
  if (!data.subarray(0, 6).equals(SEVENZ_SIG)) return REJECTED;
  if (data[6] !== 0) return REJECTED;
  const startCrc = data.readUInt32LE(8);
  if (crc32(data.subarray(12, 32)) !== startCrc) return REJECTED;
  const nextOff = Number(data.readBigUInt64LE(12));
  const nextSize = Number(data.readBigUInt64LE(20));
  const nextCrc = data.readUInt32LE(28);
  const hdr = data.subarray(32 + nextOff, 32 + nextOff + nextSize);
  if (hdr.length !== nextSize || crc32(hdr) !== nextCrc) return REJECTED;

  let pos = 0;
  const readU8 = () => hdr[pos++];
  const readU32 = () => {
    const v = hdr.readUInt32LE(pos);
    pos += 4;
    return v;
  };
  const read7zU64 = () => {
    const first = readU8();
    let mask = 0x80;
    let val = 0n;
    for (let i = 0; i < 8; i++) {
      if ((first & mask) === 0) {
        return Number(val | (BigInt(first & (mask - 1)) << BigInt(8 * i)));
      }
      val |= BigInt(readU8()) << BigInt(8 * i);
      mask >>= 1;
    }
    return Number(val);
  };
  const readBits = (count) => {
    const out = [];
    let mask = 0;
    let cache = 0;
    for (let i = 0; i < count; i++) {
      if (mask === 0) {
        mask = 0x80;
        cache = readU8();
      }
      out.push((cache & mask) !== 0);
      mask >>= 1;
    }
    return out;
  };
  const readAllOrBits = (count) => (readU8() !== 0 ? Array(count).fill(true) : readBits(count));

  if (readU8() !== K_HEADER) throw new Error("expected kHeader");
  if (readU8() !== K_MAIN_STREAMS_INFO) throw new Error("expected kMainStreamsInfo");

  // PackInfo
  if (readU8() !== K_PACK_INFO) throw new Error("expected kPackInfo");
  const packPos = read7zU64();
  const numPacks = read7zU64();
  let nid = readU8();
  const packSizes = [];
  if (nid === K_SIZE) {
    for (let i = 0; i < numPacks; i++) packSizes.push(read7zU64());
    nid = readU8();
  }
  if (nid === K_CRC) {
    const def = readAllOrBits(numPacks);
    for (let i = 0; i < numPacks; i++) if (def[i]) readU32();
    nid = readU8();
  }
  if (nid !== K_END) throw new Error("bad PackInfo end");

  // UnpackInfo
  if (readU8() !== K_UNPACK_INFO) throw new Error("expected kUnpackInfo");
  if (readU8() !== K_FOLDER) throw new Error("expected kFolder");
  const numFolders = read7zU64();
  if (readU8() !== 0) throw new Error("external unsupported");
  const folders = [];
  for (let fi = 0; fi < numFolders; fi++) {
    const nc = read7zU64();
    const coders = [];
    for (let ci = 0; ci < nc; ci++) {
      const fl = readU8();
      const idSz = fl & 0x0f;
      const id = Array.from(hdr.subarray(pos, pos + idSz));
      pos += idSz;
      let props = [];
      if ((fl & 0x20) !== 0) {
        const psz = read7zU64();
        props = Array.from(hdr.subarray(pos, pos + psz));
        pos += psz;
      }
      coders.push({ id, props });
    }
    const bps = [];
    for (let bi = 0; bi + 1 < nc; bi++) {
      bps.push({ inIdx: read7zU64(), outIdx: read7zU64() });
    }
    folders.push({ coders, bps, unpackSizes: [], numSubs: 1 });
  }
  if (readU8() !== K_CODERS_UNPACK_SIZE) throw new Error("expected kCodersUnpackSize");
  for (const f of folders) {
    for (let ci = 0; ci < f.coders.length; ci++) f.unpackSizes.push(read7zU64());
  }
  if (readU8() !== K_END) throw new Error("bad UnpackInfo end");

  // SubStreamsInfo
  if (readU8() !== K_SUB_STREAMS_INFO) throw new Error("expected kSubStreamsInfo");
  nid = readU8();
  let totalSubs = numFolders;
  if (nid === K_NUM_UNPACK_STREAM) {
    totalSubs = 0;
    for (const f of folders) {
      f.numSubs = read7zU64();
      totalSubs += f.numSubs;
    }
    nid = readU8();
  }
  const subSizes = [];
  if (nid === K_SIZE) {
    for (const f of folders) {
      let sum = 0;
      for (let s = 0; s + 1 < f.numSubs; s++) {
        const sz = read7zU64();
        subSizes.push(sz);
        sum += sz;
      }
      subSizes.push(f.unpackSizes[f.unpackSizes.length - 1] - sum);
    }
    nid = readU8();
  }
  const subCrcs = Array(totalSubs).fill(0);
  if (nid === K_CRC) {
    const def = readAllOrBits(totalSubs);
    for (let i = 0; i < totalSubs; i++) if (def[i]) subCrcs[i] = readU32();
    nid = readU8();
  }
  if (nid !== K_END) throw new Error("bad SubStreamsInfo end");
  if (readU8() !== K_END) throw new Error("bad MainStreamsInfo end");

  // FilesInfo
  if (readU8() !== K_FILES_INFO) throw new Error("expected kFilesInfo");
  const numFiles = read7zU64();
  let emptyStreamBits = Array(numFiles).fill(false);
  let emptyFileBits = [];
  let names = [];
  while (true) {
    const pt = readU8();
    if (pt === K_END) break;
    const psz = read7zU64();
    const pend = pos + psz;
    if (pt === K_EMPTY_STREAM) {
      emptyStreamBits = readBits(numFiles);
    } else if (pt === K_EMPTY_FILE) {
      const cnt = emptyStreamBits.filter(Boolean).length;
      emptyFileBits = readBits(cnt);
    } else if (pt === K_NAME) {
      if (readU8() !== 0) throw new Error("external names unsupported");
      const raw = hdr.subarray(pos, pend);
      let s = 0;
      for (let k = 0; k < raw.length; k += 2) {
        if (raw[k] === 0 && raw[k + 1] === 0) {
          names.push(raw.subarray(s, k).toString("utf16le"));
          s = k + 2;
        }
      }
    }
    pos = pend;
  }
  if (readU8() !== K_END) throw new Error("bad Header end");

  // Decode all folders via independent liblzma (`xz -d`) + Delta decode
  const decodedFolders = [];
  let pOff = 32 + packPos;
  for (let fi = 0; fi < folders.length; fi++) {
    const f = folders[fi];
    let cur = data.subarray(pOff, pOff + packSizes[fi]);
    pOff += packSizes[fi];
    for (let ci = 0; ci < f.coders.length; ci++) {
      const c = f.coders[ci];
      if (c.id.length === 1 && c.id[0] === 0x00) {
        // Copy
      } else if (c.id.length === 1 && c.id[0] === 0x21) {
        const p = c.props[0];
        const dictSz = p === 40 ? 0xffffffff : (2 | (p & 1)) * 2 ** ((p >>> 1) + 11);
        cur = lzma2DecompressRaw(cur, dictSz);
      } else if (c.id.length === 1 && c.id[0] === 0x03) {
        cur = deltaDecode(cur, c.props[0] + 1);
      } else {
        throw new Error(`unexpected coder ${c.id}`);
      }
      if (cur.length !== f.unpackSizes[ci]) {
        throw new Error(`size mismatch folder ${fi} coder ${ci}`);
      }
    }
    decodedFolders.push(cur);
  }

  // Fold all 48 entries in archive order into FNV-1a 64-bit
  let h = FNV_OFFSET;
  let subIdx = 0;
  let emptyIdx = 0;
  let fIdx = 0;
  let fSubDone = 0;
  let fOff = 0;
  let totalUnpacked = 0;

  for (let i = 0; i < numFiles; i++) {
    const nameBuf = Buffer.from(names[i], "utf8");
    const hasStream = !emptyStreamBits[i];
    let isDir = false;
    let size = 0;
    let expectedCrc = 0;
    let body = Buffer.alloc(0);

    if (hasStream) {
      size = subSizes[subIdx];
      expectedCrc = subCrcs[subIdx];
      body = decodedFolders[fIdx].subarray(fOff, fOff + size);
      if (crc32(body) !== expectedCrc) {
        throw new Error(`CRC mismatch on ${names[i]}`);
      }
      totalUnpacked += size;
      fOff += size;
      fSubDone++;
      subIdx++;
      if (fSubDone >= folders[fIdx].numSubs) {
        fIdx++;
        fSubDone = 0;
        fOff = 0;
      }
    } else {
      isDir = !emptyFileBits[emptyIdx];
      emptyIdx++;
    }

    h = mixBytes(h, nameBuf);
    h = mix(h, isDir ? 1 : 0);
    h = mix(h, size);
    h = mix(h, expectedCrc);
    h = mixBytes(h, body);
  }

  h = mix(h, numFiles);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, numFiles, totalUnpacked };
}

const { archive, folderSpecs } = buildFixture();
fs.writeFileSync(OUT_PATH, archive);

const sha256 = crypto.createHash("sha256").update(archive).digest("hex");
const { checksum, numFiles, totalUnpacked } = oracleParseAndChecksum(archive);

console.log(`Wrote ${OUT_PATH}`);
console.log(`Compressed size : ${archive.length} bytes (${(archive.length / 1024).toFixed(2)} KiB)`);
console.log(`Unpacked total  : ${totalUnpacked} bytes (${(totalUnpacked / 1024).toFixed(2)} KiB)`);
console.log(`Entries         : ${numFiles} (3 solid folders: ${folderSpecs.map((f) => `${f.label} ${f.packed.length}B/${f.rawLen}B`).join(", ")})`);
console.log(`SHA-256         : ${sha256}`);
console.log(`FNV-1a 64-bit   : 0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);
