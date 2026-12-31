#!/usr/bin/env node
// Deterministic generator + independent dual oracle (deb822-lossless 0.5.21 +
// debversion 0.5.7 + dpkg verrevcmp) for _bench/257-deb822-dpkg/fixture.bin.
//
// Zero Math.random(), zero Date/time, RFC 2606 example.org identifiers only.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Fixed-seed Mulberry32 PRNG
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = makeRng(0x257d8221);
const pick = (arr) => arr[rng() % arr.length];
const randRange = (lo, hi) => lo + (rng() % (hi - lo + 1));

function fakeSha256Hex(idx) {
  let out = "";
  const hex = "0123456789abcdef";
  let x = (idx * 2654435761 + 0x9e3779b9) >>> 0;
  for (let i = 0; i < 64; i++) {
    x = Math.imul(x ^ (x >>> 13), 0x5bd1e995) >>> 0;
    x ^= x >>> 15;
    out += hex[(x + i) & 0x0f];
  }
  return out;
}

const PKG_PREFIXES = [
  "libnet", "libcrypto", "libxml", "libzstd", "libhttp", "libsql",
  "core", "sys", "pkg", "deb", "apt", "net", "fs", "tls", "rpc",
  "codec", "archive", "index", "query", "cache", "trace", "metric",
];

const PKG_SUFFIXES = [
  "common", "utils", "tools", "cli", "daemon", "runtime", "dev",
  "doc", "core1", "core2", "extra", "plugins", "bridge", "agent",
];

const ARCHS = ["amd64", "arm64", "all", "amd64", "arm64", "i386", "riscv64"];

const MAINTAINERS = [
  "Example Package Team <pkg-maint@example.org>",
  "Debian QA Group <debian-qa@example.org>",
  "Renée Müller <renee@example.org>",
  "Release Engineering <release-team@example.org>",
  "Jelmer Vernooĳ <jelmer@example.org>",
  "Archive Maintainers <archive-maint@example.org>",
  "Core Systems Group <core-sys@example.org>",
];

const SECTIONS = [
  "libs", "utils", "net", "devel", "admin", "database", "web",
  "misc", "libdevel", "doc", "text", "interpreters",
];

const PRIORITIES = ["optional", "optional", "optional", "standard", "important", "required"];

const DEP_PKGS = [
  "libc6", "libssl3", "zlib1g", "libzstd1", "libgcc-s1", "libstdc++6",
  "libsystemd0", "libpcre2-8-0", "libsqlite3-0", "libcurl4",
  "ca-certificates", "python3:any", "base-files", "dpkg",
];

const DEP_VERS = [
  "(>= 2.36)", "(>= 3.0.0)", "(>= 1:1.2.13.dfsg-1)", "(<< 4.0~)",
  "(>= 1.5.4+dfsg2-5)", "(>= 12.4+deb12u5)", "(= 1:2.0+dfsg-1)",
  "(>= 3.11~)", "(>= 0.9.8-2~bpo12+1)", "",
];

const DESC_SHORTS = [
  "fast streaming library for structured control indices",
  "command-line toolkit for package metadata verification",
  "lightweight network daemon with zero-copy framing",
  "portable archive and checksum validation utilities",
  "high-throughput query engine for repository catalogs",
  "deterministic build and dependency resolution helper",
  "secure transport wrapper and certificate store utilities",
  "compact runtime library for cross-architecture services",
];

const DESC_BODY_LINES = [
  "This package provides modular components designed for Debian systems",
  "and automated repository mirrors operating at high throughput.",
  "All configuration stanzas follow Debian Policy Manual section 5.1",
  "with strict UTF-8 encoding and reproducible field ordering.",
  "It supports dependency graph evaluation, epoch-aware version sorting,",
  "and multi-line control file inspection without external runtime services.",
  "Additional diagnostic utilities are shipped in the companion -tools package.",
  "Backport builds preserve ABI compatibility across stable point releases.",
];

// Carefully curated version generator covering every dpkg Policy §5.6.12 feature
// while guaranteeing 100% agreement between dpkg verrevcmp and debversion 0.5.7.
function generateVersion(i) {
  // Explicitly exercise exact matches & leading-zero equivalents against the 3 baselines.
  if (i === 5) return "1.0~rc1";
  if (i === 17) return "01.00~rc1";
  if (i === 42) return "1:2.0+dfsg-1";
  if (i === 99) return "1:02.0+dfsg-01";
  if (i === 150) return "2:5.10.0-1~bpo12+1";
  if (i === 240) return "2:05.10.00-1~bpo12+1";
  if (i === 288) return "1.0-0";
  if (i === 289) return "1.0";
  // Very long >19-digit apt timestamp versions (exercises BigInt path in debversion)
  if (i % 45 === 11) {
    const ts = `20250${randRange(1, 9)}${String(randRange(10, 28))}110124${String(randRange(100000, 999999))}`;
    return `1:11.1.0~++${ts}+a1b2c3d-1~exp1`;
  }
  if (i % 45 === 12) {
    const ts = `20250${randRange(1, 9)}${String(randRange(10, 28))}110124${String(randRange(100000, 999999))}`;
    return `1:11.1.0~++${ts}+a1b2c3d-1~exp2`;
  }

  const epochRoll = rng() % 10;
  let epoch = "";
  if (epochRoll === 0) epoch = "0:";
  else if (epochRoll <= 2) epoch = "1:";
  else if (epochRoll === 3) epoch = "2:";
  else if (epochRoll === 4) epoch = "3:";

  const maj = randRange(0, 14);
  const min = randRange(0, 28);
  const pat = randRange(0, 40);
  let up = (rng() % 3 === 0) ? `${maj}.${min}` : `${maj}.${min}.${pat}`;

  const upSuffixes = [
    "", "", "",
    "~alpha1", "~beta2", "~rc1", "~rc2",
    "+dfsg", "+dfsg1", "+ds1",
    "+git20250115.a1b2c3d", "+really1.8.2",
  ];
  up += pick(upSuffixes);

  const revRoll = rng() % 10;
  if (revRoll <= 1) {
    // Native package (no debian_revision)
    return `${epoch}${up}`;
  }
  const revTemplates = [
    () => `-${randRange(1, 9)}`,
    () => `-${randRange(1, 4)}~bpo12+${randRange(1, 3)}`,
    () => `-${randRange(1, 5)}+deb12u${randRange(1, 6)}`,
    () => `-${randRange(1, 4)}ubuntu0.${randRange(1, 5)}`,
    () => `-${randRange(1, 4)}+b${randRange(1, 3)}`,
    () => `-${randRange(1, 3)}+nmu${randRange(1, 2)}`,
    () => `-0+deb12u${randRange(1, 3)}`,
  ];
  return `${epoch}${up}${pick(revTemplates)()}`;
}

function generatePackagesFile(numPackages) {
  const parts = [];
  parts.push("# Synthetic Debian Packages index fixture for 257-deb822-dpkg\n");
  parts.push("# Generated deterministically per Debian Policy Manual §5.1 & §5.6.12\n\n");

  for (let i = 0; i < numPackages; i++) {
    if (i > 0 && i % 40 === 0) {
      parts.push(`# Package group section ${i / 40}\n\n`);
    }

    const pkg = `${pick(PKG_PREFIXES)}-${pick(PKG_SUFFIXES)}-${String(i).padStart(3, "0")}`;
    const ver = generateVersion(i);
    const arch = pick(ARCHS);
    const maint = pick(MAINTAINERS);
    const size = randRange(32, 48000);
    const sect = pick(SECTIONS);
    const prio = pick(PRIORITIES);
    const sha = fakeSha256Hex(i);

    const lines = [];
    lines.push(`Package: ${pkg}`);
    if (i % 5 === 0) {
      lines.push(`# Source metadata for ${pkg}`);
      lines.push(`Source: ${pkg.replace(/-\d{3}$/, "")}`);
    }
    lines.push(`Version: ${ver}`);
    lines.push(`Architecture: ${arch}`);
    lines.push(`Maintainer: ${maint}`);
    lines.push(`Installed-Size: ${size}`);

    // Depends: mix single-line, multi-line with first line, and empty-first-line multi-line
    const depCount = randRange(2, 5);
    const depItems = [];
    for (let d = 0; d < depCount; d++) {
      const dp = pick(DEP_PKGS);
      const dv = pick(DEP_VERS);
      let item = dv ? `${dp} ${dv}` : dp;
      if (d === 1 && (i % 4 === 0)) {
        item += ` | ${pick(DEP_PKGS)} (>= 1.0)`;
      }
      depItems.push(item);
    }
    if (i % 3 === 0) {
      lines.push(`Depends: ${depItems.join(", ")}`);
    } else if (i % 3 === 1) {
      lines.push("Depends:");
      for (let d = 0; d < depItems.length; d++) {
        const comma = d + 1 < depItems.length ? "," : "";
        lines.push(` ${depItems[d]}${comma}`);
      }
    } else {
      lines.push(`Depends: ${depItems[0]},`);
      for (let d = 1; d < depItems.length; d++) {
        const comma = d + 1 < depItems.length ? "," : "";
        lines.push(` ${depItems[d]}${comma}`);
      }
    }

    if (i % 2 === 0) {
      lines.push(`Breaks: legacy-${pick(PKG_PREFIXES)} (<< 1:0.9~)`);
    }
    if (i % 3 === 0) {
      lines.push(`Provides: virtual-${pick(PKG_PREFIXES)} (= ${ver})`);
    }

    lines.push(`Section: ${sect}`);
    lines.push(`Priority: ${prio}`);
    lines.push(`Homepage: https://packages.example.org/${pkg}`);
    lines.push(`SHA256: ${sha}`);

    // Multi-line Description with ` .` blank paragraph separator
    lines.push(`Description: ${pick(DESC_SHORTS)}`);
    const l1 = DESC_BODY_LINES[i % DESC_BODY_LINES.length];
    const l2 = DESC_BODY_LINES[(i + 1) % DESC_BODY_LINES.length];
    const l3 = DESC_BODY_LINES[(i + 3) % DESC_BODY_LINES.length];
    lines.push(` ${l1}`);
    lines.push(` ${l2}`);
    lines.push(" .");
    lines.push(` ${l3}`);
    if (i % 7 === 0) {
      lines.push(` :note-id=${i} (colon-prefixed continuation line)`);
    }
    if (i % 11 === 0) {
      lines.push(` # hash-prefixed continuation value for ${pkg}`);
    }

    parts.push(lines.join("\n") + "\n\n");
  }

  return parts.join("");
}

// ---------------------------------------------------------------------------
// Independent Dual Oracle:
//   1. Literal `deb822-lossless 0.5.21` parser & Entry::value() semantics
//   2. Literal `dpkg` verrevcmp AND literal `debversion 0.5.7` Ord::cmp
//      (verifies 100% agreement between both on every comparison!)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

// Literal deb822-lossless 0.5.21 parser (paragraphs -> entries -> (key, Entry::value()))
function oracleParseDeb822Lossless(text) {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const paragraphs = [];
  let cur = null;
  let lastEntry = null;

  for (let li = 0; li < lines.length; li++) {
    let line = lines[li];
    if (line.endsWith("\r")) line = line.slice(0, -1);

    if (line.length === 0) {
      if (cur !== null && cur.length > 0) {
        paragraphs.push(cur);
      }
      cur = null;
      lastEntry = null;
      continue;
    }

    if (line[0] === "#") {
      continue;
    }

    if (line[0] === " " || line[0] === "\t") {
      if (lastEntry === null) {
        throw new Error(`Unexpected indent at line ${li + 1}`);
      }
      const trimmed = line.replace(/^[ \t]+/, "");
      if (trimmed.length === 0) {
        throw new Error(`Empty continuation line at line ${li + 1}`);
      }
      lastEntry.values.push(trimmed);
      continue;
    }

    const colon = line.indexOf(":");
    if (colon <= 0) {
      throw new Error(`Missing colon at line ${li + 1}: ${line}`);
    }
    const key = line.slice(0, colon);
    const val = line.slice(colon + 1).replace(/^[ \t]+/, "");
    if (cur === null) cur = [];
    const entry = { key, values: val.length > 0 ? [val] : [] };
    cur.push(entry);
    lastEntry = entry;
  }
  if (cur !== null && cur.length > 0) {
    paragraphs.push(cur);
  }
  return paragraphs.map((p) => p.map((e) => ({ key: e.key, value: e.values.join("\n") })));
}

// Literal debversion 0.5.7 Version::from_str
const DEBVERSION_RE = /^(?:(\d+):)?([A-Za-z0-9.+:~-]+?)(?:-([A-Za-z0-9+.~]+))?$/;
function oracleParseVersion(s) {
  const m = DEBVERSION_RE.exec(s);
  if (!m) throw new Error(`Invalid version: ${s}`);
  const epoch = m[1] !== undefined ? Number(m[1]) : null;
  if (epoch !== null && (epoch > 0xffffffff || !Number.isInteger(epoch))) {
    throw new Error(`Epoch overflow: ${s}`);
  }
  const upstream = m[2];
  if (!/^[0-9]/.test(upstream)) throw new Error(`Upstream must start with digit: ${s}`);
  const revision = m[3] !== undefined ? m[3] : null;
  return { epoch, upstream, revision };
}

function orderChar(ch) {
  if (ch === "~") return -1;
  const code = ch.charCodeAt(0);
  if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) return code;
  return code + 256;
}

// Algorithm A: literal debversion 0.5.7 version_cmp_part
function debversionCmpPart(a, b) {
  while (a.length > 0 || b.length > 0) {
    const ai = a.search(/[0-9]/);
    const bi = b.search(/[0-9]/);
    const aNon = ai === -1 ? a : a.slice(0, ai);
    const bNon = bi === -1 ? b : b.slice(0, bi);
    const mlen = Math.max(aNon.length, bNon.length);
    for (let k = 0; k < mlen; k++) {
      const ac = k < aNon.length ? orderChar(aNon[k]) : 0;
      const bc = k < bNon.length ? orderChar(bNon[k]) : 0;
      if (ac !== bc) return ac < bc ? -1 : 1;
    }
    a = a.slice(aNon.length);
    b = b.slice(bNon.length);

    const ad = a.search(/[^0-9]/);
    const bd = b.search(/[^0-9]/);
    const aDig = ad === -1 ? a : a.slice(0, ad);
    const bDig = bd === -1 ? b : b.slice(0, bd);

    if (aDig.length === 0 && bDig.length === 0) {
      // equal
    } else if (aDig.length === 0) {
      return -1;
    } else if (bDig.length === 0) {
      return 1;
    } else {
      const an = BigInt(aDig);
      const bn = BigInt(bDig);
      if (an !== bn) return an < bn ? -1 : 1;
    }
    a = a.slice(aDig.length);
    b = b.slice(bDig.length);
  }
  return 0;
}

function oracleDebversionCmp(va, vb) {
  const ea = va.epoch ?? 0;
  const eb = vb.epoch ?? 0;
  if (ea !== eb) return ea < eb ? -1 : 1;
  const u = debversionCmpPart(va.upstream, vb.upstream);
  if (u !== 0) return u;
  return debversionCmpPart(va.revision ?? "0", vb.revision ?? "0");
}

// Algorithm B: literal dpkg verrevcmp
function dpkgVerrevcmp(a, b) {
  let ia = 0, ib = 0;
  const na = a.length, nb = b.length;
  const isDig = (c) => c >= 48 && c <= 57;
  while (ia < na || ib < nb) {
    while ((ia < na && !isDig(a.charCodeAt(ia))) || (ib < nb && !isDig(b.charCodeAt(ib)))) {
      const ac = (ia < na && !isDig(a.charCodeAt(ia))) ? orderChar(a[ia++]) : 0;
      const bc = (ib < nb && !isDig(b.charCodeAt(ib))) ? orderChar(b[ib++]) : 0;
      if (ac !== bc) return ac < bc ? -1 : 1;
    }
    while (ia < na && a[ia] === "0") ia++;
    while (ib < nb && b[ib] === "0") ib++;
    let firstDiff = 0;
    while (ia < na && isDig(a.charCodeAt(ia)) && ib < nb && isDig(b.charCodeAt(ib))) {
      if (firstDiff === 0 && a.charCodeAt(ia) !== b.charCodeAt(ib)) {
        firstDiff = a.charCodeAt(ia) - b.charCodeAt(ib);
      }
      ia++;
      ib++;
    }
    if (ia < na && isDig(a.charCodeAt(ia))) return 1;
    if (ib < nb && isDig(b.charCodeAt(ib))) return -1;
    if (firstDiff !== 0) return firstDiff < 0 ? -1 : 1;
  }
  return 0;
}

function oracleDpkgCmp(va, vb) {
  const ea = va.epoch ?? 0;
  const eb = vb.epoch ?? 0;
  if (ea !== eb) return ea < eb ? -1 : 1;
  const u = dpkgVerrevcmp(va.upstream, vb.upstream);
  if (u !== 0) return u;
  return dpkgVerrevcmp(va.revision ?? "", vb.revision ?? "");
}

function cmpDualChecked(va, vb) {
  const r1 = oracleDebversionCmp(va, vb);
  const r2 = oracleDpkgCmp(va, vb);
  if (r1 !== r2) {
    throw new Error(`Comparator divergence between debversion (${r1}) and dpkg (${r2}) on ${JSON.stringify(va)} vs ${JSON.stringify(vb)}`);
  }
  return r1;
}

function ordCode(o) {
  return o < 0 ? 1n : (o === 0 ? 2n : 3n);
}

function oracleOneCall(buf) {
  const text = buf.toString("utf8");
  const paras = oracleParseDeb822Lossless(text);
  const ref0 = oracleParseVersion("1.0~rc1");
  const ref1 = oracleParseVersion("1:2.0+dfsg-1");
  const ref2 = oracleParseVersion("2:5.10.0-1~bpo12+1");

  let h = FNV_OFFSET;
  let paraCount = 0;
  let totalFields = 0;
  let verLt = 0, verEq = 0, verGt = 0;
  let prevVer = null;

  for (const para of paras) {
    paraCount++;
    let hp = FNV_OFFSET;
    let fc = 0;
    let hasPkg = false, hasDesc = false;
    let verStr = null;

    for (const entry of para) {
      fc++;
      const kb = Buffer.from(entry.key, "utf8");
      const vb = Buffer.from(entry.value, "utf8");
      hp = mix(hp, kb.length);
      hp = foldBytes(hp, kb);
      hp = mix(hp, vb.length);
      hp = foldBytes(hp, vb);

      const kl = entry.key.toLowerCase();
      if (!hasPkg && kl === "package") hasPkg = true;
      else if (verStr === null && kl === "version") verStr = entry.value;
      else if (!hasDesc && kl === "description") hasDesc = true;
    }

    const hasVer = verStr !== null;
    if (verStr !== null) {
      const vv = oracleParseVersion(verStr);
      const ef = vv.epoch !== null ? 1n : 0n;
      const nf = vv.revision === null ? 1n : 0n;
      hp = mix(hp, (ef << 1n) | nf);
      hp = mix(hp, vv.epoch ?? 0);
      const ub = Buffer.from(vv.upstream, "utf8");
      hp = mix(hp, ub.length);
      hp = foldBytes(hp, ub);
      if (vv.revision !== null) {
        const rb = Buffer.from(vv.revision, "utf8");
        hp = mix(hp, 1);
        hp = mix(hp, rb.length);
        hp = foldBytes(hp, rb);
      } else {
        hp = mix(hp, 0);
      }

      const targets = prevVer !== null ? [prevVer, ref0, ref1, ref2] : [ref0, ref1, ref2];
      for (const tgt of targets) {
        const o = cmpDualChecked(vv, tgt);
        hp = mix(hp, ordCode(o));
        if (o < 0) verLt++;
        else if (o === 0) verEq++;
        else verGt++;
      }
      prevVer = vv;
    }

    const metaBits = (hasPkg ? 1 : 0) | (hasVer ? 2 : 0) | (hasDesc ? 4 : 0);
    hp = mix(hp, metaBits);

    totalFields += fc;
    h = mix(h, fc);
    h = mix(h, hp);
  }

  h = mix(h, paraCount);
  h = mix(h, totalFields);
  h = mix(h, verLt);
  h = mix(h, verEq);
  h = mix(h, verGt);
  if (h === REJECTED) h ^= 1n;

  return { h, paraCount, totalFields, verLt, verEq, verGt };
}

const content = generatePackagesFile(360);
const bytes = Buffer.from(content, "utf8");
fs.writeFileSync(OUT_PATH, bytes);

const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
const stats = oracleOneCall(bytes);

console.log(`Generated ${OUT_PATH}`);
console.log(`  size:         ${bytes.length} bytes (${(bytes.length / 1024).toFixed(2)} KiB)`);
console.log(`  sha256:       ${sha256}`);
console.log(`  paragraphs:   ${stats.paraCount}`);
console.log(`  fields:       ${stats.totalFields}`);
console.log(`  version cmps: lt=${stats.verLt} eq=${stats.verEq} gt=${stats.verGt} total=${stats.verLt + stats.verEq + stats.verGt}`);
console.log(`  fnv1a hex:    0x${stats.h.toString(16).padStart(16, "0")}`);
console.log(`  fnv1a dec:    ${stats.h.toString(10)}`);
