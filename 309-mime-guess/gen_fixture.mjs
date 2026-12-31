#!/usr/bin/env node
// Deterministic benchmark fixture generator + independent upstream oracle for `309-mime-guess`.
// Reads `_upstream/mime_guess-2.0.5/src/mime_types.rs` directly, builds an independent
// reference implementation of `mime_guess 2.0.5` (forward + POSIX Path::extension +
// build.rs reverse mappings), emits `_bench/309-mime-guess/fixture.bin`, and prints
// the exact 64-bit FNV-1a checksum + SHA-256.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPSTREAM_MIME_TYPES = path.resolve(
  __dirname,
  "../../309-mime-guess/_upstream/mime_guess-2.0.5/src/mime_types.rs"
);
const OUT_BIN = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// 1. Deterministic PRNG (Mulberry32 — no Math.random, no clock/date)
// ---------------------------------------------------------------------------
let prngState = 0x3090_cafe >>> 0;
function nextU32() {
  prngState = (prngState + 0x6d2b79f5) >>> 0;
  let t = Math.imul(prngState ^ (prngState >>> 15), 1 | prngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (t ^ (t >>> 14)) >>> 0;
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}
function randomCase(s) {
  const mode = nextU32() % 5;
  if (mode === 0) return s; // lowercase
  if (mode === 1) return s.toUpperCase(); // UPPERCASE
  if (mode === 2) return s[0].toUpperCase() + s.slice(1); // Title
  // Mixed case
  let out = "";
  for (let i = 0; i < s.length; i++) {
    out += (nextU32() & 1) ? s[i].toUpperCase() : s[i].toLowerCase();
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. Parse official upstream `mime_guess-2.0.5/src/mime_types.rs`
// ---------------------------------------------------------------------------
const src = fs.readFileSync(UPSTREAM_MIME_TYPES, "utf8");
const body = src.slice(src.indexOf("pub static MIME_TYPES")).replace(/\/\/[^\n]*/g, "");
const entryRe = /\(\s*"([^"]+)"\s*,\s*&\[([^\]]+)\]\s*,?\s*\)/gs;
const strRe = /"([^"]+)"/g;
const entries = [];
let m;
while ((m = entryRe.exec(body)) !== null) {
  const ext = m[1];
  const mimes = [];
  let sm;
  while ((sm = strRe.exec(m[2])) !== null) mimes.push(sm[1]);
  entries.push({ ext, mimes });
}
if (entries.length !== 1408) {
  throw new Error(`Expected 1408 upstream entries, got ${entries.length}`);
}

// Independent forward map & build.rs-order reverse map
const fwdMap = new Map();
const topMap = new Map();
for (const { ext, mimes } of entries) {
  fwdMap.set(ext.toLowerCase(), mimes);
  for (const mt of mimes) {
    const slash = mt.indexOf("/");
    const tl = mt.slice(0, slash).toLowerCase();
    const sl = mt.slice(slash + 1).toLowerCase();
    if (!topMap.has(tl)) topMap.set(tl, new Map());
    const sm = topMap.get(tl);
    if (!sm.has(sl)) sm.set(sl, []);
    sm.get(sl).push(ext);
  }
}

const sortedTops = [...topMap.keys()].sort();
const allRevExts = [];
const topRevSlices = new Map();
const exactRevSlices = new Map();

for (const top of sortedTops) {
  const sm = topMap.get(top);
  const topStart = allRevExts.length;
  for (const sub of [...sm.keys()].sort()) {
    const subStart = allRevExts.length;
    for (const ext of sm.get(sub)) allRevExts.push(ext);
    const subEnd = allRevExts.length;
    exactRevSlices.set(`${top}/${sub}`, allRevExts.slice(subStart, subEnd));
  }
  topRevSlices.set(top, allRevExts.slice(topStart, allRevExts.length));
}

const allExactMimeKeys = [...exactRevSlices.keys()];
const allExts = entries.map((e) => e.ext);
const singleSegExts = allExts.filter((e) => !e.includes(".") && !e.includes("_"));
const multiMimeExts = ["dcr", "erf", "gz", "md", "mp2", "parquet", "srf", "ttf"];
const hotWebExts = [
  "html", "htm", "css", "js", "mjs", "json", "xml", "svg", "png", "jpg", "jpeg",
  "webp", "avif", "gif", "ico", "woff", "woff2", "ttf", "otf", "pdf", "txt", "csv",
  "md", "wasm", "mp4", "webm", "mp3", "ogg", "wav", "zip", "gz", "tar", "7z",
  "docx", "xlsx", "pptx", "docm", "xlsm", "psc1", "mkv", "flac", "parquet",
];
const unknownExts = [
  "unknown", "foobar", "blood", "rs2", "zxc", "qwerty", "notamime", "xyz123",
  "custom-ext", "very_long_unknown_extension_name_2026", "bak", "tmp", "lock",
  "local", "orig", "swp", "old", "new", "test", "spec", "draft", "000", "999",
];

// Independent POSIX Path::extension() oracle (matches Rust std::path::Path::extension on Linux/WASM)
function oracleFromExt(ext) {
  if (ext.length === 0) return [];
  return fwdMap.get(ext.toLowerCase()) || [];
}

function oraclePathExtensionPosix(p) {
  // Strip trailing '/' and trailing '/.' components (exact Rust Path::components behavior)
  let end = p.length;
  while (end > 0) {
    if (p[end - 1] === "/") {
      end--;
    } else if (p[end - 1] === ".") {
      if (end === 1) return null;
      if (p[end - 2] === "/") end -= 2;
      else break;
    } else {
      break;
    }
  }
  if (end === 0) return null;
  const slash = p.lastIndexOf("/", end - 1);
  const fname = p.slice(slash + 1, end);
  if (fname === "..") return null;
  const dot = fname.lastIndexOf(".");
  if (dot <= 0) return null;
  return fname.slice(dot + 1);
}

function oracleFromPath(p) {
  const ext = oraclePathExtensionPosix(p);
  if (ext === null || ext.length === 0) return [];
  return oracleFromExt(ext);
}

function oracleRevStr(s) {
  let t = s.trim();
  const semi = t.indexOf(";");
  if (semi >= 0) t = t.slice(0, semi);
  const slash = t.indexOf("/");
  if (slash < 0) return null;
  const top = t.slice(0, slash).toLowerCase();
  const sub = t.slice(slash + 1).toLowerCase();
  if (top === "*") return allRevExts;
  if (!topRevSlices.has(top)) return null;
  if (sub === "*") return topRevSlices.get(top);
  return exactRevSlices.get(`${top}/${sub}`) || null;
}

// ---------------------------------------------------------------------------
// 3. Build 8,400 deterministic records:
//    - 4,000 kind=0 (`from_path`)
//    - 4,000 kind=1 (`from_ext`)
//    -   400 kind=2 (`get_mime_extensions_str`)
// ---------------------------------------------------------------------------
const dirs = [
  "",
  "/",
  "/var/www/static/",
  "/srv/assets/v2/bundles/",
  "/home/alice/projects/web/src/",
  "/opt/data/lake/2026/12/31/",
  "/usr/share/fonts/truetype/roboto/",
  "./public/media/",
  "../shared/uploads/",
  "/dados/relatórios/2026/",
  "/日本語/メディア/",
  "/dir.with.dots/sub.v1/",
];
const stems = [
  "index", "app.bundle", "archive.tar", "photo_2026", "report.final", "styles.min",
  "schema.v2", "README", "video_4k", "track01", "font-regular", "dataset.part0",
  ".config", "..hidden", "café-menu", "ドキュメント", "file-with-long-name-001",
];
const dotfiles = [
  ".bashrc", "/home/alice/.gitignore", "/etc/app/.env", ".DS_Store",
  "/srv/.htaccess", "/var/www/.well-known", ".", "..", "/", "/var/www/index.html/..",
  "file.", "/tmp/trailing_dot.", "/opt/bin/worker", "/dir.with.dots/Makefile",
];

const records = []; // { kind, str }

// 4,000 `from_path` records
for (let i = 0; i < 4000; i++) {
  const r = nextU32() % 100;
  let p;
  if (r < 42) {
    // Hot web / real-world extensions with mixed case and realistic deep paths
    const ext = randomCase(pick(hotWebExts));
    const tail = (nextU32() % 16 === 0) ? "/" : ((nextU32() % 20 === 0) ? "/." : "");
    p = `${pick(dirs)}${pick(stems)}.${ext}${tail}`;
  } else if (r < 72) {
    // Full-table coverage across all 1,405 single-segment extensions
    const ext = randomCase(singleSegExts[(i * 7 + nextU32()) % singleSegExts.length]);
    p = `${pick(dirs)}${pick(stems)}.${ext}`;
  } else if (r < 80) {
    // All 8 multi-MIME extensions
    const ext = randomCase(pick(multiMimeExts));
    p = `${pick(dirs)}${pick(stems)}.${ext}`;
  } else if (r < 92) {
    // Unknown extensions
    const ext = randomCase(pick(unknownExts));
    p = `${pick(dirs)}${pick(stems)}.${ext}`;
  } else {
    // Dotfiles, extensionless, trailing dots, `..`, `/`
    p = pick(dotfiles);
  }
  records.push({ kind: 0, str: p });
}

// 4,000 `from_ext` records
for (let i = 0; i < 4000; i++) {
  const r = nextU32() % 100;
  let ext;
  if (r < 40) {
    ext = randomCase(pick(hotWebExts));
  } else if (r < 74) {
    ext = randomCase(singleSegExts[(i * 13 + nextU32()) % singleSegExts.length]);
  } else if (r < 82) {
    ext = randomCase(pick(multiMimeExts));
  } else if (r < 85) {
    // Dotted extensions (`dll.config`, `exe.config`) and empty string
    ext = pick(["dll.config", "DLL.CONFIG", "exe.config", "EXE.CONFIG", ""]);
  } else {
    ext = randomCase(pick(unknownExts));
  }
  records.push({ kind: 1, str: ext });
}

// 400 `get_mime_extensions_str` records (exact, parameters, mixed-case, wildcards, misses)
const hotExactMimes = [
  "text/plain", "text/html", "text/css", "text/javascript", "text/markdown",
  "text/x-markdown", "text/xml", "text/csv", "application/json", "application/pdf",
  "application/wasm", "application/gzip", "application/x-gzip", "application/zip",
  "application/octet-stream", "application/PowerShell",
  "application/vnd.ms-excel.sheet.macroEnabled.12",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "image/avif",
  "audio/mpeg", "audio/ogg", "audio/aac", "video/mp4", "video/webm", "video/x-matroska",
  "font/ttf", "font/woff2", "model/gltf+json", "message/rfc822",
];
const wildcardTops = [
  "image/*", "audio/*", "text/*", "video/*", "font/*", "model/*",
  "message/*", "chemical/*", "drawing/*", "x-world/*", "x-conference/*",
];
const badRevQueries = [
  "", "   ", "noslash", "unknown/type", "text/nonexistent", "text/",
  "/plain", "text/plain ; charset=utf-8", "application/does-not-exist-2026",
  "unknown/*", "image/png/extra", ";text/plain",
];

for (let i = 0; i < 400; i++) {
  let q;
  if (i < 160) {
    const base = pick(hotExactMimes);
    const cased = randomCase(base);
    if (i % 4 === 0) q = `  ${cased}; charset=utf-8  `;
    else if (i % 5 === 0) q = `${cased}; version=1`;
    else q = cased;
  } else if (i < 290) {
    // Broad coverage across all 954 unique MIME types
    const base = allExactMimeKeys[(i * 7 + nextU32()) % allExactMimeKeys.length];
    q = randomCase(base);
  } else if (i < 350) {
    // Wildcards (`image/*`, `audio/*`, `text/*`, `video/*`, etc.)
    const w = pick(wildcardTops);
    q = (i % 3 === 0) ? ` ${randomCase(w)}; q=0.9 ` : randomCase(w);
  } else if (i < 358) {
    // Heavy wildcards (`application/*` and `*/*`)
    q = i < 355 ? "application/*" : "*/*";
  } else {
    // Unknown / malformed reverse queries
    q = pick(badRevQueries);
  }
  records.push({ kind: 2, str: q });
}

// ---------------------------------------------------------------------------
// 4. Compute exact oracle checksum & stats, then write `fixture.bin` ("MGS1")
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;
const MASK64 = 0xffff_ffff_ffff_ffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function foldLenStr(h, s) {
  const b = Buffer.from(s, "utf8");
  return foldBytes(mix(h, b.length), b);
}

let h = FNV_OFFSET;
let hits = 0;
let misses = 0;
let totalMimesFolded = 0;
let totalRevExtsFolded = 0;

for (const rec of records) {
  if (rec.kind === 0) {
    const mimes = oracleFromPath(rec.str);
    if (mimes.length > 0) hits++;
    else misses++;
    h = mix(h, mimes.length);
    for (const mt of mimes) {
      h = foldLenStr(h, mt);
      totalMimesFolded++;
    }
  } else if (rec.kind === 1) {
    const mimes = oracleFromExt(rec.str);
    if (mimes.length > 0) hits++;
    else misses++;
    h = mix(h, mimes.length);
    for (const mt of mimes) {
      h = foldLenStr(h, mt);
      totalMimesFolded++;
    }
  } else {
    const exts = oracleRevStr(rec.str);
    if (exts !== null) {
      hits++;
      h = mix(h, 1);
      h = mix(h, exts.length);
      for (const e of exts) {
        h = foldLenStr(h, e);
        totalRevExtsFolded++;
      }
    } else {
      misses++;
      h = mix(h, 0);
    }
  }
}
h = mix(h, hits);
h = mix(h, misses);
if (h === REJECTED) h ^= 1n;

// Serialize binary fixture
const chunks = [];
const hdr = Buffer.alloc(16);
hdr.write("MGS1", 0, 4, "ascii");
hdr.writeUInt32LE(records.length, 4);
hdr.writeUInt32LE(hits, 8);
hdr.writeUInt32LE(misses, 12);
chunks.push(hdr);

for (const rec of records) {
  const payload = Buffer.from(rec.str, "utf8");
  if (payload.length > 65535) throw new Error("Record too long");
  const recHdr = Buffer.alloc(3);
  recHdr.writeUInt8(rec.kind, 0);
  recHdr.writeUInt16LE(payload.length, 1);
  chunks.push(recHdr, payload);
}

const bin = Buffer.concat(chunks);
fs.writeFileSync(OUT_BIN, bin);
const sha256 = crypto.createHash("sha256").update(bin).digest("hex");

console.log(`Wrote ${OUT_BIN}`);
console.log(`Size:     ${bin.length} bytes (${(bin.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:  ${sha256}`);
console.log(`Records:  ${records.length} (hits=${hits}, misses=${misses})`);
console.log(`Folded:   ${totalMimesFolded} forward MIMEs, ${totalRevExtsFolded} reverse extensions`);
console.log(`Oracle Checksum:`);
console.log(`  Hex: 0x${h.toString(16).padStart(16, "0")}`);
console.log(`  Dec: ${h.toString(10)}`);
