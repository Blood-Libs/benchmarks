#!/usr/bin/env node
// Deterministic generator & independent JS oracle for the 262-alpm-pkg benchmark.
// Produces `_bench/262-alpm-pkg/fixture.bin`: an `"ALP1"` binary bundle of 220
// realistic Arch Linux `.PKGINFO` v1/v2 files (~250 KiB) exercising both strict
// `.PKGINFO` parsing and official `alpm_pkg_vercmp` (`vercmp`) version ordering.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG (no Math.random(), no wall-clock time).
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x262a1901);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

// ---------------------------------------------------------------------------
// Realistic Arch Linux ALPM corpus tables (RFC 2606 example.org addresses only)
// ---------------------------------------------------------------------------

const PKG_PREFIXES = [
  "arch", "lib", "core", "net", "sys", "crypto", "media", "gfx", "audio",
  "dev", "db", "web", "term", "font", "fs", "sec", "tool", "vm", "comp", "doc",
];
const PKG_SUFFIXES = [
  "core", "utils", "libs", "cli", "daemon", "runtime", "common", "tools",
  "engine", "client", "server", "codec", "driver", "plugin", "kit", "base",
];
const ARCHS = [
  "x86_64", "x86_64", "x86_64", "aarch64", "aarch64",
  "any", "any", "x86_64_v3", "riscv64", "armv7h", "loong64",
];
const PACKAGERS = [
  ["Alex Mercer", "builder-01@example.org"],
  ["Clara Lindholm", "builder-02@example.org"],
  ["Kenji Takahashi", "builder-03@example.org"],
  ["Sofia Alvarez", "builder-04@example.org"],
  ["Lukas Weber", "builder-05@example.org"],
  ["Priya Nair", "builder-06@example.org"],
  ["Arch Release Bot", "builder@example.org"],
];
const LICENSES = [
  "MIT",
  "Apache-2.0",
  "GPL-3.0-or-later",
  "LGPL-3.0-or-later",
  "BSD-3-Clause",
  "BSD-2-Clause",
  "MPL-2.0",
  "ISC",
  "Zlib",
  "Apache-2.0 WITH LLVM-exception",
  "Custom-Example-License",
];
const GROUPS = [
  "base", "base-devel", "net-tools", "multimedia", "sys-admin",
  "dev-kits", "crypto-suite", "desktop-core", "graphics", "server-stack",
];
const BASE_DEPENDS = [
  "glibc>=2.39",
  "glibc>=2.40-1",
  "gcc-libs>=14.2.1",
  "zlib>=1:1.3.1",
  "openssl>=3.2.0",
  "zstd>=1.5.6",
  "xz",
  "bzip2",
  "libelf",
  "bash",
  "ca-certificates",
  "sqlite>=3.46.0",
  "curl>=8.8.0",
  "pcre2>=10.44",
  "icu>=75.1",
  "libssl.so=3-64",
  "libcrypto.so=3-64",
  "libz.so=1-64",
  "libzstd.so=1-64",
  "libcurl.so=4-64",
  "libarchive.so=13-64",
  "libunversioned.so=libunversioned.so-64",
  "lib:libssl.so.3",
  "lib:libz.so.1",
  "lib:libsqlite3.so.0",
];
const OPTDEPENDS = [
  "python>=3.12: scripting and automation extensions",
  "jq: structured JSON output inspection",
  "bash-completion: interactive shell tab completions",
  "zsh-completions: Zsh completion definitions",
  "graphviz: dependency graph rendering",
  "openssh: remote transport over SSH",
  "gnupg>=2.4: OpenPGP signature verification",
  "curl>=8.5.0: HTTP mirror synchronization",
  "man-db: offline manual page viewer",
  "sqlite: persistent local query cache",
  "systemd",
  "less",
];
const MAKEDEPENDS = [
  "cmake>=3.28",
  "meson>=1.4.0",
  "ninja",
  "pkgconf",
  "git",
  "python-sphinx",
  "autoconf",
  "automake",
  "gcc>=14.1",
  "clang>=18.0",
];
const CHECKDEPENDS = [
  "check",
  "python-pytest>=8.0",
  "cmocka",
  "shellcheck",
  "bats",
];
const PKGTYPES = ["pkg", "pkg", "pkg", "split", "split", "debug"];
const XDATA_EXTRAS = [
  "build_profile=release",
  "abi=elf64",
  "reproducible=true",
  "channel=stable",
  "tier=core",
];

// Curated rich ALPM versions (all numeric runs <= 20261231 for 32-bit usize
// compatibility in `alpm-types` under wasm32; no `0:` epochs so `libalpm` and
// `alpm-types` agree 100%).
const CURATED_VERSIONS = [
  "1.0a-1",
  "1.0b-1",
  "1.0beta-1",
  "1.0p-1",
  "1.0pre-1",
  "1.0rc-1",
  "1.0-1",
  "01.0-1",
  "1.0-1.0",
  "1.0-1.1",
  "1.0-1.2",
  "1.0-1.10",
  "1.0-2",
  "1.0.a-1",
  "1.0.1-1",
  "1.00.2-1",
  "1.0.2-1",
  "1..0-1",
  "1.2-1",
  "1+0-1",
  "1.0_a-1",
  "1.alpha0-1",
  "1.alpha.0-1",
  "1.alpha0.0-1",
  "1:0.9.8-1",
  "1:1.0.0-1",
  "1:2.0.0-1.2",
  "1:2.0.0-1.10",
  "1:2.0.0-2",
  "2:0.1.0rc1-1",
  "2:5.14.0-1",
  "3:0.5.0beta2-1.1",
  "20250115-1",
  "20260301-2",
  "2.4.0.r42.g9a1b2c3-1",
  "6.12.4.arch1-1",
  "6.12.4.arch2-1",
  "0.01a-1",
  "0.1a-1",
  "10.0.0-11",
];

function makePkgVer(i) {
  if (i < CURATED_VERSIONS.length) {
    return CURATED_VERSIONS[i];
  }
  const r = rng();
  const epochPrefix = r < 0.22 ? `${randInt(1, 3)}:` : "";
  const maj = randInt(0, 14);
  const min = randInt(0, 28);
  const pat = randInt(0, 45);
  let pv;
  const style = randInt(0, 9);
  if (style === 0) pv = `${maj}.${min}a`;
  else if (style === 1) pv = `${maj}.${min}beta${randInt(1, 4)}`;
  else if (style === 2) pv = `${maj}.${min}.${pat}rc${randInt(1, 5)}`;
  else if (style === 3) pv = `0${maj}.0${min}.${pat}`;
  else if (style === 4) pv = `${maj}.${min}.${pat}.r${randInt(10, 999)}.g${randInt(100000, 999999)}`;
  else if (style === 5) pv = `${randInt(2023, 2026)}${String(randInt(1, 12)).padStart(2, "0")}${String(randInt(1, 28)).padStart(2, "0")}`;
  else if (style === 6) pv = `${maj}.${min}+git${randInt(2024, 2026)}0${randInt(1, 9)}`;
  else if (style === 7) pv = `${maj}.${min}_${pat}`;
  else if (style === 8) pv = `${maj}..${min}.${pat}`;
  else pv = `${maj}.${min}.${pat}`;

  const relStyle = randInt(0, 4);
  let rel;
  if (relStyle === 0) rel = `${randInt(1, 6)}.${randInt(0, 12)}`;
  else if (relStyle === 1) rel = `${randInt(1, 15)}`;
  else rel = `${randInt(1, 4)}`;

  return `${epochPrefix}${pv}-${rel}`;
}

function makeUniqueItems(pool, count) {
  const out = [];
  const seen = new Set();
  let guard = 0;
  while (out.length < count && guard < 40) {
    guard++;
    const item = pick(pool);
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function generatePkgInfo(i) {
  const prefix = PKG_PREFIXES[i % PKG_PREFIXES.length];
  const suffix = PKG_SUFFIXES[Math.floor(i / PKG_PREFIXES.length) % PKG_SUFFIXES.length];
  const idxTag = String(i + 1).padStart(3, "0");
  const isSplit = i % 3 === 1;
  const pkgbase = `${prefix}-${suffix}-${idxTag}`;
  const pkgname = isSplit ? `${pkgbase}-lib` : pkgbase;
  const isV2 = i % 10 >= 3; // 70% v2, 30% v1
  const pkgver = makePkgVer(i);
  const arch = ARCHS[i % ARCHS.length];
  const [pkName, pkEmail] = PACKAGERS[i % PACKAGERS.length];
  const builddate = 1704067200 + i * 86400 + randInt(0, 43200);
  const size = randInt(16384, 240000000);
  const desc = `Arch Linux ${prefix} ${suffix} package ${idxTag} providing ${arch} libraries, runtime tools, and system integration`;
  const url = `https://archlinux.example.org/packages/${pkgname}`;

  const lines = [];
  lines.push(`# Generated by makepkg 7.0.0`);
  lines.push(`# using fakeroot version 1.36`);
  lines.push(`pkgname = ${pkgname}`);
  lines.push(`pkgbase = ${pkgbase}`);
  if (isV2) {
    const pt = isSplit ? "split" : PKGTYPES[i % PKGTYPES.length];
    lines.push(`xdata = pkgtype=${pt}`);
  }
  lines.push(`pkgver = ${pkgver}`);
  lines.push(`pkgdesc = ${desc}`);
  lines.push(`url = ${url}`);
  lines.push(`builddate = ${builddate}`);
  lines.push(`packager = ${pkName} <${pkEmail}>`);
  lines.push(`size = ${size}`);
  lines.push(`arch = ${arch}`);

  // Licenses (1..3)
  for (const lic of makeUniqueItems(LICENSES, randInt(1, 3))) {
    lines.push(`license = ${lic}`);
  }
  // Replaces (0..2)
  if (i % 3 === 0) {
    lines.push(`replaces = legacy-${prefix}-${idxTag}<1.0.0`);
    if (i % 6 === 0) {
      lines.push(`replaces = old-${prefix}-${suffix}-${idxTag}<=0.8.2-1`);
    }
  }
  // Groups (1..2)
  for (const grp of makeUniqueItems(GROUPS, randInt(1, 2))) {
    lines.push(`group = ${grp}`);
  }
  // Conflicts (0..2)
  if (i % 2 === 0) {
    lines.push(`conflict = ${pkgbase}-git`);
    if (i % 4 === 0) {
      lines.push(`conflict = ${pkgbase}-legacy<=0.9.5-1`);
    }
  }
  // Provides (2..4: relations + SonameV1 + SonameV2)
  lines.push(`provides = ${pkgbase}-api=${randInt(1, 4)}.${randInt(0, 9)}`);
  lines.push(`provides = ${prefix}-${suffix}-provider=${randInt(1, 3)}.0`);
  if (arch !== "any") {
    lines.push(`provides = lib${prefix}${idxTag}.so=${randInt(1, 9)}-64`);
    lines.push(`provides = lib:lib${prefix}${idxTag}.so.${randInt(1, 5)}`);
  }
  // Backup (1..3)
  const bkpCount = 1 + (i % 3);
  lines.push(`backup = etc/${pkgbase}/config.toml`);
  if (bkpCount >= 2) lines.push(`backup = etc/${pkgbase}/policy.conf`);
  if (bkpCount >= 3) lines.push(`backup = etc/${pkgbase}/environment.d/10-default.conf`);

  lines.push(`# Runtime and optional dependencies`);
  // Depends (6..10)
  for (const dep of makeUniqueItems(BASE_DEPENDS, randInt(6, 10))) {
    lines.push(`depend = ${dep}`);
  }
  // Optdepends (2..5)
  for (const opt of makeUniqueItems(OPTDEPENDS, randInt(2, 5))) {
    lines.push(`optdepend = ${opt}`);
  }
  // Makedepends (2..4)
  for (const mk of makeUniqueItems(MAKEDEPENDS, randInt(2, 4))) {
    lines.push(`makedepend = ${mk}`);
  }
  // Checkdepends (1..3)
  for (const ck of makeUniqueItems(CHECKDEPENDS, randInt(1, 3))) {
    lines.push(`checkdepend = ${ck}`);
  }
  // Extra xdata in ~50% of v2 packages
  if (isV2 && i % 2 === 0) {
    lines.push(`xdata = ${XDATA_EXTRAS[i % XDATA_EXTRAS.length]}`);
    if (i % 4 === 0) {
      lines.push(`xdata = ${XDATA_EXTRAS[(i + 2) % XDATA_EXTRAS.length]}`);
    }
  }
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Independent JS Oracle — exact FNV-1a 64-bit & ALPM `vercmp`
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt.asUintN(64, BigInt(v))) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, s) {
  const buf = Buffer.from(s, "utf8");
  return foldBytes(mix(h, buf.length), buf);
}

const isDigit = (c) => c >= 48 && c <= 57;
const isAlpha = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isAlnum = (c) => isDigit(c) || isAlpha(c);

function tokenizePkgver(s) {
  const out = [];
  let pos = 0;
  let inSeg = false;
  const n = s.length;
  while (pos < n) {
    let delims = 0;
    while (pos < n && !isAlnum(s.charCodeAt(pos))) {
      pos++;
      delims++;
      inSeg = false;
    }
    if (pos >= n) {
      if (delims > 0) out.push({ kind: "trailing", text: "", delims, isNum: false });
      break;
    }
    const start = pos;
    const num = isDigit(s.charCodeAt(start));
    pos++;
    if (num) {
      while (pos < n && isDigit(s.charCodeAt(pos))) pos++;
    } else {
      while (pos < n && isAlpha(s.charCodeAt(pos))) pos++;
    }
    const text = s.slice(start, pos);
    if (!inSeg) {
      inSeg = true;
      out.push({ kind: "seg", text, delims, isNum: num });
    } else {
      out.push({ kind: "sub", text, delims: 0, isNum: num });
    }
  }
  return out;
}

function cmpPkgver(a, b) {
  if (a === b) return 0;
  const sa = tokenizePkgver(a);
  const sb = tokenizePkgver(b);
  const maxLen = Math.max(sa.length, sb.length);
  for (let i = 0; i < maxLen; i++) {
    const ta = sa[i];
    const tb = sb[i];
    if (!ta && !tb) return 0;
    if (!tb) return ta.kind === "sub" && !ta.isNum ? -1 : 1;
    if (!ta) return tb.kind === "sub" && !tb.isNum ? 1 : -1;
    if (ta.kind === "trailing" && tb.kind === "trailing") return 0;
    if (ta.kind === "trailing") return !tb.isNum ? 1 : -1;
    if (tb.kind === "trailing") return !ta.isNum ? -1 : 1;
    if (ta.kind === "seg" && tb.kind === "seg") {
      if (ta.delims !== tb.delims) return ta.delims < tb.delims ? -1 : 1;
    } else if (ta.kind === "seg" && tb.kind === "sub") {
      return 1;
    } else if (ta.kind === "sub" && tb.kind === "seg") {
      return -1;
    }
    if (ta.isNum !== tb.isNum) return ta.isNum ? 1 : -1;
    if (ta.isNum) {
      const na = BigInt(ta.text);
      const nb = BigInt(tb.text);
      if (na !== nb) return na < nb ? -1 : 1;
    } else if (ta.text !== tb.text) {
      return ta.text < tb.text ? -1 : 1;
    }
  }
  return 0;
}

function parseFullVersion(s) {
  let rest = s;
  let epoch = null;
  const ci = rest.indexOf(":");
  if (ci !== -1) {
    epoch = BigInt(rest.slice(0, ci));
    rest = rest.slice(ci + 1);
  }
  const di = rest.indexOf("-");
  if (di === -1) throw new Error(`missing pkgrel in ${s}`);
  const pkgver = rest.slice(0, di);
  const relStr = rest.slice(di + 1);
  const dot = relStr.indexOf(".");
  let major, minor;
  if (dot === -1) {
    major = BigInt(relStr);
    minor = null;
  } else {
    major = BigInt(relStr.slice(0, dot));
    minor = BigInt(relStr.slice(dot + 1));
  }
  return { epoch, pkgver, major, minor };
}

function cmpFullVersion(a, b) {
  const ea = a.epoch ?? 0n;
  const eb = b.epoch ?? 0n;
  if (ea !== eb) return ea < eb ? -1 : 1;
  const pv = cmpPkgver(a.pkgver, b.pkgver);
  if (pv !== 0) return pv;
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor === null && b.minor === null) return 0;
  if (a.minor === null) return -1;
  if (b.minor === null) return 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  return 0;
}

function ordCode(o) {
  return o < 0 ? 1n : o === 0 ? 2n : 3n;
}

function oracleOneCall(bundleBuf) {
  if (bundleBuf.length < 8 || bundleBuf.subarray(0, 4).toString("ascii") !== "ALP1") {
    return REJECTED;
  }
  const count = bundleBuf.readUInt32LE(4);
  let pos = 8;
  const ref0 = parseFullVersion("1.0a-1");
  const ref1 = parseFullVersion("1.0-1");
  const ref2 = parseFullVersion("1:2.0.0-1.2");

  let h = FNV_OFFSET;
  let v2Count = 0;
  let totalFields = 0;
  let verLt = 0;
  let verEq = 0;
  let verGt = 0;
  let prevVer = null;

  for (let i = 0; i < count; i++) {
    const recLen = bundleBuf.readUInt32LE(pos);
    pos += 4;
    const text = bundleBuf.subarray(pos, pos + recLen).toString("utf8");
    pos += recLen;

    const scalars = {};
    const lists = {
      license: [], replaces: [], group: [], conflict: [], provides: [],
      backup: [], depend: [], optdepend: [], makedepend: [], checkdepend: [], xdata: [],
    };
    for (const rawLine of text.split("\n")) {
      const line = rawLine.replace(/\r$/, "");
      const trimmedLead = line.replace(/^[ \t]+/, "");
      if (trimmedLead.length === 0 || trimmedLead.startsWith("#")) continue;
      const idx = trimmedLead.indexOf(" = ");
      if (idx === -1) throw new Error(`bad line: ${line}`);
      const k = trimmedLead.slice(0, idx);
      const v = trimmedLead.slice(idx + 3);
      if (k in lists) {
        lists[k].push(v);
      } else {
        if (k in scalars) throw new Error(`duplicate scalar ${k}`);
        scalars[k] = v;
      }
    }

    const isV2 = lists.xdata.length > 0 ? 1n : 0n;
    if (isV2 === 1n) v2Count++;

    const pv = parseFullVersion(scalars.pkgver);
    const pkMatch = scalars.packager.match(/^\s*([^<]+?)\s*<([^<>]+)>$/);
    if (!pkMatch) throw new Error(`bad packager: ${scalars.packager}`);
    const pkName = pkMatch[1].trim();
    const pkEmail = pkMatch[2];

    let hp = FNV_OFFSET;
    hp = mix(hp, isV2);
    hp = foldStr(hp, scalars.pkgname);
    hp = foldStr(hp, scalars.pkgbase);
    hp = mix(hp, pv.epoch !== null ? 1n : 0n);
    hp = mix(hp, pv.epoch ?? 0n);
    hp = foldStr(hp, pv.pkgver);
    hp = mix(hp, pv.major);
    hp = mix(hp, pv.minor !== null ? 1n : 0n);
    hp = mix(hp, pv.minor ?? 0n);

    const recordCmp = (o) => {
      hp = mix(hp, ordCode(o));
      if (o < 0) verLt++;
      else if (o === 0) verEq++;
      else verGt++;
    };
    if (prevVer !== null) recordCmp(cmpFullVersion(pv, prevVer));
    recordCmp(cmpFullVersion(pv, ref0));
    recordCmp(cmpFullVersion(pv, ref1));
    recordCmp(cmpFullVersion(pv, ref2));
    prevVer = pv;

    const normDesc = scalars.pkgdesc.trim().replace(/[\n\r\t]/g, " ").replace(/ +/g, " ");
    hp = foldStr(hp, normDesc);
    hp = foldStr(hp, scalars.url);
    hp = mix(hp, BigInt.asUintN(64, BigInt(scalars.builddate)));
    hp = foldStr(hp, pkName);
    hp = foldStr(hp, pkEmail);
    hp = mix(hp, BigInt(scalars.size));
    hp = foldStr(hp, scalars.arch);

    const order = [
      "license", "replaces", "group", "conflict", "provides",
      "backup", "depend", "optdepend", "makedepend", "checkdepend", "xdata",
    ];
    let listFields = 0;
    for (const k of order) {
      let hl = FNV_OFFSET;
      for (const item of lists[k]) {
        if (k === "xdata") {
          const eq = item.indexOf("=");
          hl = foldStr(foldStr(hl, item.slice(0, eq).trim()), item.slice(eq + 1).trim());
        } else {
          hl = foldStr(hl, item);
        }
      }
      hp = mix(hp, lists[k].length);
      hp = mix(hp, hl);
      listFields += lists[k].length;
    }

    totalFields += 9 + listFields;
    h = mix(h, hp);
  }

  if (pos !== bundleBuf.length) throw new Error("trailing bundle bytes");
  h = mix(h, count);
  h = mix(h, v2Count);
  h = mix(h, totalFields);
  h = mix(h, verLt);
  h = mix(h, verEq);
  h = mix(h, verGt);
  const finalH = h === REJECTED ? (h ^ 1n) : h;
  return { checksum: finalH, count, v2Count, totalFields, verLt, verEq, verGt };
}

// ---------------------------------------------------------------------------
// Generate 220-package ALP1 bundle & write fixture.bin
// ---------------------------------------------------------------------------

const PKG_COUNT = 220;
const parts = [];
const hdr = Buffer.alloc(8);
hdr.write("ALP1", 0, 4, "ascii");
hdr.writeUInt32LE(PKG_COUNT, 4);
parts.push(hdr);

for (let i = 0; i < PKG_COUNT; i++) {
  const txt = generatePkgInfo(i);
  const rec = Buffer.from(txt, "utf8");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(rec.length, 0);
  parts.push(lenBuf, rec);
}

const bundle = Buffer.concat(parts);
writeFileSync(OUT_PATH, bundle);

const sha256 = createHash("sha256").update(bundle).digest("hex");
const stats = oracleOneCall(bundle);
console.log(
  JSON.stringify(
    {
      path: OUT_PATH,
      bytes: bundle.length,
      kib: Number((bundle.length / 1024).toFixed(2)),
      sha256,
      packages: stats.count,
      v1_packages: stats.count - stats.v2Count,
      v2_packages: stats.v2Count,
      total_fields: stats.totalFields,
      vercmp_total: stats.verLt + stats.verEq + stats.verGt,
      ver_lt: stats.verLt,
      ver_eq: stats.verEq,
      ver_gt: stats.verGt,
      checksum_hex: "0x" + stats.checksum.toString(16).padStart(16, "0"),
      checksum_dec: stats.checksum.toString(10),
    },
    null,
    2
  )
);
