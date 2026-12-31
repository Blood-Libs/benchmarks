#!/usr/bin/env node
// Deterministic binary fixture generator for `_bench/326-typed-path/fixture.bin`.
// Zero `Math.random()`, zero timestamps: Mulberry32 seeded with `0x32679a74`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x32679a74);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

const UNIX_ROOTS = [
  "/workspace/monorepo/services",
  "/var/lib/containers/storage/overlay2",
  "/nix/store/0123456789abcdef0123456789abcdef-blood-toolchain",
  "/etc/kubernetes/manifests",
  "/home/developer/.config/nvim",
  "/opt/telemetry/pipelines/v2",
  "src/packages/core/modules",
  "./relative/workspace/assets",
];

const UNIX_DIRS = [
  "alpha", "beta-service", "core_runtime", "v2.4.1", "sub_module",
  "cache", "artifacts", "handlers", "middleware", "schemas",
  "long_component_name_exercising_simd_32byte_vector_scan",
  "telemetry-ingestor-worker", "blobs", "sha256", "manifests",
];

const UNIX_FILES = [
  "main.blood", "archive.tar.gz", ".bashrc", ".env.production",
  "index.min.js.map", "Makefile", "trailing.", "..double",
  "report_2026_final_snapshot_verification.parquet", "config.yaml",
  "Cargo.toml", "libcore.rlib", "schema.v2.json", ".gitignore",
];

const UNIX_JOIN_RELS = [
  "sub/leaf.txt",
  "a/b/../c/./output.bin",
  "./nested/deep/file.tar.gz",
  "../sibling/override.toml",
  "/abs/replacement/entry.rs",
  "config/.hidden.yaml",
];

const UNIX_UNTRUSTED_SAFE = [
  "uploads/2026/avatar.png",
  "nested/dir/../clean/report.pdf",
  "./assets/icons/logo.svg",
  "sub/a/b/../../c/file.tar.gz",
  "docs/readme.md",
];

const UNIX_UNTRUSTED_ERR = [
  "../../etc/passwd",             // PathTraversalAttack
  "a/../../escape.txt",           // PathTraversalAttack
  "/etc/shadow",                  // UnexpectedRoot
  "/usr/local/bin/sh",            // UnexpectedRoot
  "uploads/bad\0name.txt",        // InvalidFilename (NUL)
  "nested/inva\0lid/payload.bin", // InvalidFilename (NUL)
];

const WIN_DRIVES = ["C", "D", "E", "c", "d", "Z"];
const WIN_SERVERS = ["fileserver01", "corp-nas.internal", "buildcache", "storage04"];
const WIN_SHARES = ["releases", "engineering", "backups", "artifacts"];
const WIN_DEVICES = ["COM1", "COM42", "PhysicalDrive0", "BrainInterface", "Pipe\\agent_ipc"];
const WIN_DIRS = [
  "Users", "Program Files", "Workspaces", "Builds", "System32",
  "AppData", "Local", "Packages", "LongDirectorySegmentForSimdScanner32B",
  "Telemetry", "Modules", "Cache", "Temp",
];
const WIN_FILES = [
  "kernel32.dll", "app.exe", "archive.tar.gz", ".gitignore", ".npmrc.local",
  "settings.v2.json", "README", "notes.", "snapshot_2026_release_bundle.zip",
  "service_config.toml",
];

const WIN_JOIN_RELS = [
  "sub\\leaf.dll",
  "a\\b\\..\\c\\.\\out.bin",
  "mixed/slash/path.txt",
  "\\rooted\\override.cfg",
  "D:\\replaced\\target.exe",
  "..\\sibling\\data.ini",
];

const WIN_UNTRUSTED_SAFE = [
  "uploads\\2026\\avatar.png",
  "nested\\dir\\..\\clean\\report.pdf",
  ".\\assets\\icons\\logo.svg",
  "sub/a/b/../../c/file.tar.gz",
  "docs\\readme.md",
];

const WIN_UNTRUSTED_ERR = [
  "..\\..\\Windows\\win.ini",     // PathTraversalAttack
  "a\\..\\..\\escape.txt",        // PathTraversalAttack
  "\\Windows\\System32\\cmd.exe", // UnexpectedRoot
  "/root/escape.txt",             // UnexpectedRoot
  "C:evil\\drive.txt",            // UnexpectedPrefix
  "\\\\rogue\\share\\x.dll",      // UnexpectedPrefix
  "bad|pipe\\file.txt",           // InvalidFilename
  "wild*card\\file.txt",          // InvalidFilename
  "bad<angle>\\file.txt",         // InvalidFilename
  "query?mark.txt",               // InvalidFilename
];

const records = [];
let expectedCheckedOk = 0;
let expectedCheckedErr = 0;

// 1. Generate 1,200 Unix path records
for (let i = 0; i < 1200; i++) {
  const root = pick(UNIX_ROOTS);
  const depth = randInt(2, 6);
  const parts = [root];
  for (let d = 0; d < depth; d++) {
    const r = rng();
    if (r < 0.14) {
      parts.push(".");
    } else if (r < 0.26) {
      parts.push("..");
    } else if (r < 0.34) {
      parts.push("/" + pick(UNIX_DIRS)); // creates `//` redundant slashes
    } else {
      parts.push(pick(UNIX_DIRS));
    }
  }
  let p = parts.join("/") + "/" + pick(UNIX_FILES);
  if (i % 7 === 0) p += "/";
  else if (i % 11 === 0) p += "/.";
  else if (i % 19 === 0) p += "///";

  const joinRel = pick(UNIX_JOIN_RELS);
  let untrusted;
  if (i % 10 < 6) {
    untrusted = pick(UNIX_UNTRUSTED_SAFE);
    expectedCheckedOk++;
  } else {
    untrusted = pick(UNIX_UNTRUSTED_ERR);
    expectedCheckedErr++;
  }

  // Strip prefix: ~65% matching prefix, ~35% non-matching prefix
  let stripBase;
  if (i % 3 !== 0) {
    const slashIdx = root.indexOf("/", 1);
    stripBase = slashIdx > 0 ? root.slice(0, slashIdx) : root;
  } else {
    stripBase = "/nonexistent/prefix";
  }

  records.push({
    kind: 0,
    path: Buffer.from(p, "utf8"),
    rel: Buffer.from(joinRel, "utf8"),
    untrusted: Buffer.from(untrusted, "utf8"),
    prefix: Buffer.from(stripBase, "utf8"),
  });
}

// 2. Generate 1,200 Windows path records covering all 6 prefix types + rooted/relative
for (let i = 0; i < 1200; i++) {
  const mode = i % 10;
  let lead = "";
  let stripBase = "";
  let useMixedSep = true;

  if (mode === 0 || mode === 1 || mode === 2) {
    // Disk absolute (`C:\...` or `d:/...`)
    const drv = pick(WIN_DRIVES);
    const sep = mode === 2 ? "/" : "\\";
    const d0 = pick(WIN_DIRS);
    lead = `${drv}:${sep}${d0}`;
    stripBase = i % 3 !== 0 ? `${drv}:${sep}${d0}` : "Q:\\missing";
  } else if (mode === 3) {
    // Disk relative (`C:foo\bar`)
    const drv = pick(WIN_DRIVES);
    const d0 = pick(WIN_DIRS);
    lead = `${drv}:${d0}`;
    stripBase = i % 2 === 0 ? `${drv}:` : "Z:\\other";
  } else if (mode === 4) {
    // UNC share (`\\server\share\...` or server-only `\\server`)
    const srv = pick(WIN_SERVERS);
    const shr = pick(WIN_SHARES);
    if (i % 20 === 4) {
      lead = `\\\\${srv}`;
      stripBase = `\\\\${srv}`;
    } else {
      const sep = i % 4 === 0 ? "/" : "\\";
      lead = `${sep}${sep}${srv}${sep}${shr}`;
      stripBase = i % 3 !== 0 ? lead : "\\\\other\\share";
    }
  } else if (mode === 5) {
    // VerbatimDisk (`\\?\C:\...` — exact backslash, preserves `.` in components!)
    const drv = pick(WIN_DRIVES);
    const d0 = pick(WIN_DIRS);
    lead = `\\\\?\\${drv}:\\${d0}`;
    stripBase = i % 3 !== 0 ? `\\\\?\\${drv}:\\` : "\\\\?\\Z:\\";
    useMixedSep = false;
  } else if (mode === 6) {
    // VerbatimUNC (`\\?\UNC\server\share\...`)
    const srv = pick(WIN_SERVERS);
    const shr = pick(WIN_SHARES);
    lead = `\\\\?\\UNC\\${srv}\\${shr}`;
    stripBase = i % 3 !== 0 ? lead : "\\\\?\\UNC\\other\\share";
    useMixedSep = false;
  } else if (mode === 7) {
    // Verbatim non-disk (`\\?\Volume{...}\...` or `\\?\pictures\some/slash\...`)
    if (i % 2 === 0) {
      lead = "\\\\?\\Volume{01234567-89ab-cdef-0123-456789abcdef}";
    } else {
      lead = "\\\\?\\pictures";
    }
    stripBase = i % 3 !== 0 ? lead : "\\\\?\\other";
    useMixedSep = false;
  } else if (mode === 8) {
    // DeviceNS (`\\.\COM42\...` or `\\.\PhysicalDrive0`)
    const dev = pick(WIN_DEVICES);
    lead = `\\\\.\\${dev}`;
    stripBase = i % 2 === 0 ? lead : "\\\\.\\NUL";
  } else {
    // Rooted or relative mixed separators (`\Windows\...` or `.\src/...`)
    if (i % 2 === 0) {
      lead = "\\" + pick(WIN_DIRS);
      stripBase = "\\";
    } else {
      lead = ".\\" + pick(WIN_DIRS);
      stripBase = ".";
    }
  }

  let p = lead;
  const isServerOnlyUnc = mode === 4 && i % 20 === 4;
  if (!isServerOnlyUnc) {
    const depth = randInt(2, 5);
    for (let d = 0; d < depth; d++) {
      const sep = useMixedSep && rng() < 0.3 ? "/" : "\\";
      const r = rng();
      if (r < 0.14) {
        p += sep + ".";
      } else if (r < 0.26) {
        p += sep + "..";
      } else if (r < 0.34) {
        p += sep + sep + pick(WIN_DIRS);
      } else if (!useMixedSep && mode === 7 && r < 0.48) {
        // Verbatim segment containing literal `/`!
        p += "\\" + pick(WIN_DIRS) + "/literal";
      } else {
        p += sep + pick(WIN_DIRS);
      }
    }
    const endSep = useMixedSep && rng() < 0.25 ? "/" : "\\";
    p += endSep + pick(WIN_FILES);
    if (i % 9 === 0) p += "\\";
    else if (i % 13 === 0) p += "\\.";
  }

  const joinRel = pick(WIN_JOIN_RELS);
  let untrusted;
  if (i % 10 < 5) {
    untrusted = pick(WIN_UNTRUSTED_SAFE);
    expectedCheckedOk++;
  } else {
    untrusted = pick(WIN_UNTRUSTED_ERR);
    expectedCheckedErr++;
  }

  records.push({
    kind: 1,
    path: Buffer.from(p, "utf8"),
    rel: Buffer.from(joinRel, "utf8"),
    untrusted: Buffer.from(untrusted, "utf8"),
    prefix: Buffer.from(stripBase, "utf8"),
  });
}

// Compute exact byte size
let totalBytes = 16;
for (const r of records) {
  totalBytes += 1 + 2 + r.path.length + 2 + r.rel.length + 2 + r.untrusted.length + 2 + r.prefix.length;
}

const out = Buffer.alloc(totalBytes);
out.write("PTH1", 0, "ascii");
out.writeUInt32LE(records.length, 4);
out.writeUInt32LE(expectedCheckedOk, 8);
out.writeUInt32LE(expectedCheckedErr, 12);

let off = 16;
for (const r of records) {
  out.writeUInt8(r.kind, off); off += 1;
  out.writeUInt16LE(r.path.length, off); off += 2;
  r.path.copy(out, off); off += r.path.length;
  out.writeUInt16LE(r.rel.length, off); off += 2;
  r.rel.copy(out, off); off += r.rel.length;
  out.writeUInt16LE(r.untrusted.length, off); off += 2;
  r.untrusted.copy(out, off); off += r.untrusted.length;
  out.writeUInt16LE(r.prefix.length, off); off += 2;
  r.prefix.copy(out, off); off += r.prefix.length;
}

if (off !== totalBytes) {
  throw new Error(`internal size mismatch: ${off} != ${totalBytes}`);
}

fs.writeFileSync(OUT_PATH, out);
console.log(
  `wrote ${OUT_PATH}: ${out.length} bytes, records=${records.length}, checked_ok=${expectedCheckedOk}, checked_err=${expectedCheckedErr}`
);
