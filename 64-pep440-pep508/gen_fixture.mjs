#!/usr/bin/env node
// Deterministic fixture generator + independent pure-JS PEP 440 / PEP 503 / PEP 508 oracle
// for 64-pep440-pep508 benchmark.
//
// Binary container "P458" (16-byte LE header):
//   magic[4]  = "P458"
//   num_vers  : u32 LE (320)
//   num_specs : u32 LE (120)
//   num_reqs  : u32 LE (460)
//   vers      : num_vers  * (u16 LE len + UTF-8 bytes)
//   specs     : num_specs * (u16 LE len + UTF-8 bytes)
//   reqs      : num_reqs  * (u16 LE len + UTF-8 bytes)
//
// Zero Math.random(), zero wall-clock reads: 100% deterministic.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

function mix64(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes64(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr64(h0, s) {
  const buf = Buffer.from(s, "utf8");
  return foldBytes64(mix64(h0, BigInt(buf.length)), buf);
}

// ============================================================================
// 1. Independent Pure-JS PEP 440 + PEP 503 + PEP 508 Oracle
// ============================================================================

function normalizeName(s) {
  return s.toLowerCase().replace(/[-_.]+/g, "-");
}

const PRE_KIND_MAP = {
  a: "a",
  alpha: "a",
  b: "b",
  beta: "b",
  c: "rc",
  pre: "rc",
  preview: "rc",
  rc: "rc",
};
const PRE_ORDER = { a: 0, b: 1, rc: 2 };

function parseVersion(raw) {
  let s = raw.trim().toLowerCase();
  if (s.startsWith("v")) s = s.slice(1);
  const re =
    /^(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(alpha|beta|preview|pre|rc|a|b|c)[-_.]?(\d*))?(?:(?:-(\d+))|(?:[-_.]?(post|rev|r)[-_.]?(\d*)))?(?:[-_.]?dev[-_.]?(\d*))?(?:\+([a-z0-9]+(?:[-_.][a-z0-9]+)*))?$/;
  const m = s.match(re);
  if (!m) throw new Error(`oracle invalid PEP 440 version: ${raw}`);

  const epoch = m[1] ? BigInt(m[1]) : 0n;
  const release = m[2].split(".").map((x) => BigInt(x));
  const pre = m[3] ? { kind: PRE_KIND_MAP[m[3]], num: m[4] ? BigInt(m[4]) : 0n } : null;
  let post = null;
  if (m[5] !== undefined) post = BigInt(m[5]);
  else if (m[6] !== undefined) post = m[7] ? BigInt(m[7]) : 0n;
  const dev = m[8] !== undefined ? (m[8] ? BigInt(m[8]) : 0n) : null;
  const local = m[9]
    ? m[9].split(/[-_.]/).map((seg) => (/^\d+$/.test(seg) ? { isNum: true, num: BigInt(seg) } : { isNum: false, str: seg }))
    : [];

  return { epoch, release, pre, post, dev, local };
}

function versionCanonical(v) {
  let out = v.epoch !== 0n ? `${v.epoch}!` : "";
  out += v.release.map((x) => x.toString()).join(".");
  if (v.pre) out += `${v.pre.kind}${v.pre.num}`;
  if (v.post !== null) out += `.post${v.post}`;
  if (v.dev !== null) out += `.dev${v.dev}`;
  if (v.local.length > 0) {
    out += "+" + v.local.map((seg) => (seg.isNum ? seg.num.toString() : seg.str)).join(".");
  }
  return out;
}

function versionFlags(v) {
  let f = 0n;
  if (v.pre !== null || v.dev !== null) f |= 1n;
  if (v.post !== null) f |= 2n;
  if (v.dev !== null) f |= 4n;
  if (v.local.length > 0) f |= 8n;
  return f;
}

function withoutLocal(v) {
  return { epoch: v.epoch, release: v.release, pre: v.pre, post: v.post, dev: v.dev, local: [] };
}

function cmpBig(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpRelease(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = i < a.length ? a[i] : 0n;
    const bv = i < b.length ? b[i] : 0n;
    const c = cmpBig(av, bv);
    if (c !== 0) return c;
  }
  return 0;
}

// Official PEP 440 suffix ordering key:
//  pure dev (no pre, no post, dev!=null)        : phase 0, dev
//  pre + dev (pre!=null, no post, dev!=null)    : phase 1, pre, 0, dev
//  pre (pre!=null, no post, no dev)             : phase 1, pre, 1
//  pre + post + dev                             : phase 1, pre, 2, post, 0, dev
//  pre + post                                   : phase 1, pre, 2, post, 1
//  final (no pre, no post, no dev)              : phase 2
//  final + post + dev                           : phase 3, post, 0, dev
//  final + post                                 : phase 3, post, 1
function suffixKey(v) {
  if (v.pre === null && v.post === null && v.dev !== null) return [0, v.dev];
  if (v.pre !== null) {
    const pk = PRE_ORDER[v.pre.kind];
    if (v.post === null) {
      return v.dev !== null ? [1, pk, v.pre.num, 0, v.dev] : [1, pk, v.pre.num, 1];
    }
    return v.dev !== null ? [1, pk, v.pre.num, 2, v.post, 0, v.dev] : [1, pk, v.pre.num, 2, v.post, 1];
  }
  if (v.post === null) return [2];
  return v.dev !== null ? [3, v.post, 0, v.dev] : [3, v.post, 1];
}

function cmpTuple(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
}

function cmpLocal(a, b) {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return -1;
  if (b.length === 0) return 1;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i];
    const y = b[i];
    if (x.isNum && y.isNum) {
      const c = cmpBig(x.num, y.num);
      if (c !== 0) return c;
    } else if (x.isNum !== y.isNum) {
      return x.isNum ? 1 : -1; // numbers > strings in PEP 440 local
    } else {
      if (x.str < y.str) return -1;
      if (x.str > y.str) return 1;
    }
  }
  return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
}

function cmpVersionPublic(a, b) {
  let c = cmpBig(a.epoch, b.epoch);
  if (c !== 0) return c;
  c = cmpRelease(a.release, b.release);
  if (c !== 0) return c;
  return cmpTuple(suffixKey(a), suffixKey(b));
}

function cmpVersion(a, b) {
  const c = cmpVersionPublic(a, b);
  if (c !== 0) return c;
  return cmpLocal(a.local, b.local);
}

function ordCode(c) {
  return c < 0 ? 0n : c === 0 ? 1n : 2n;
}

function parseSpecifier(raw) {
  const s = raw.trim();
  const m = s.match(/^(===|~=|==|!=|<=|>=|<|>)\s*(.+)$/);
  if (!m) throw new Error(`oracle invalid specifier: ${raw}`);
  let op = m[1];
  let verStr = m[2].trim();
  let star = false;
  if (verStr.endsWith(".*")) {
    star = true;
    verStr = verStr.slice(0, -2);
  }
  const version = parseVersion(verStr);
  return { op, star, version };
}

function parseSpecifiers(raw) {
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return parts.map(parseSpecifier);
}

function releasePrefixEq(specRel, prefixLen, candRel) {
  for (let i = 0; i < prefixLen; i++) {
    const cv = i < candRel.length ? candRel[i] : 0n;
    if (specRel[i] !== cv) return false;
  }
  return true;
}

function specContains(spec, cand) {
  const thisV = spec.version;
  const other = thisV.local.length === 0 ? withoutLocal(cand) : cand;
  const anyPreThis = thisV.pre !== null || thisV.dev !== null;
  const anyPreOther = other.pre !== null || other.dev !== null;

  if (spec.op === "==" && spec.star) {
    return thisV.epoch === other.epoch && releasePrefixEq(thisV.release, thisV.release.length, other.release);
  }
  if (spec.op === "!=" && spec.star) {
    return thisV.epoch !== other.epoch || !releasePrefixEq(thisV.release, thisV.release.length, other.release);
  }
  if (spec.op === "==") return cmpVersion(other, thisV) === 0;
  if (spec.op === "!=") return cmpVersion(other, thisV) !== 0;
  if (spec.op === "~=") {
    if (thisV.epoch !== other.epoch) return false;
    if (!releasePrefixEq(thisV.release, thisV.release.length - 1, other.release)) return false;
    return cmpVersion(other, thisV) >= 0;
  }
  if (spec.op === ">=") return cmpVersion(other, thisV) >= 0;
  if (spec.op === "<=") return cmpVersion(other, thisV) <= 0;
  if (spec.op === ">") {
    if (other.epoch > thisV.epoch) return true;
    if (other.epoch < thisV.epoch) return false;
    if (cmpRelease(thisV.release, other.release) === 0 && thisV.post === null && other.post !== null) {
      return false;
    }
    return cmpVersion(other, thisV) > 0;
  }
  if (spec.op === "<") {
    if (other.epoch < thisV.epoch) return true;
    if (other.epoch > thisV.epoch) return false;
    if (cmpRelease(thisV.release, other.release) === 0 && !anyPreThis && anyPreOther) {
      return false;
    }
    return cmpVersion(other, thisV) < 0;
  }
  throw new Error(`unsupported oracle op: ${spec.op}`);
}

function specsContains(specs, cand) {
  return specs.every((sp) => specContains(sp, cand));
}

// Marker evaluator oracle
const ENV_LINUX = {
  implementation_name: "cpython",
  implementation_version: "3.12.0",
  os_name: "posix",
  platform_machine: "x86_64",
  platform_python_implementation: "CPython",
  platform_release: "6.8.0",
  platform_system: "Linux",
  platform_version: "#1 SMP",
  python_full_version: "3.12.0",
  python_version: "3.12",
  sys_platform: "linux",
};
const ENV_WIN = {
  implementation_name: "cpython",
  implementation_version: "3.12.0",
  os_name: "nt",
  platform_machine: "AMD64",
  platform_python_implementation: "CPython",
  platform_release: "11",
  platform_system: "Windows",
  platform_version: "10.0.22631",
  python_full_version: "3.12.0",
  python_version: "3.12",
  sys_platform: "win32",
};

const VER_VARS = new Set(["python_version", "python_full_version", "implementation_version"]);
const STR_VAR_ALIASES = {
  os_name: "os_name",
  "os.name": "os_name",
  sys_platform: "sys_platform",
  "sys.platform": "sys_platform",
  platform_machine: "platform_machine",
  "platform.machine": "platform_machine",
  platform_python_implementation: "platform_python_implementation",
  "platform.python_implementation": "platform_python_implementation",
  python_implementation: "platform_python_implementation",
  platform_release: "platform_release",
  platform_system: "platform_system",
  platform_version: "platform_version",
  "platform.version": "platform_version",
  implementation_name: "implementation_name",
};

function tokenizeMarker(s) {
  const toks = [];
  let i = 0;
  while (i < s.length) {
    if (/\s/.test(s[i])) {
      i++;
      continue;
    }
    if (s[i] === "(" || s[i] === ")") {
      toks.push({ t: s[i] });
      i++;
      continue;
    }
    if (s[i] === "'" || s[i] === '"') {
      const q = s[i++];
      const st = i;
      while (i < s.length && s[i] !== q) i++;
      toks.push({ t: "str", v: s.slice(st, i) });
      i++;
      continue;
    }
    const opm = s.slice(i).match(/^(===|~=|==|!=|<=|>=|<|>)/);
    if (opm) {
      toks.push({ t: "op", v: opm[1] });
      i += opm[1].length;
      continue;
    }
    const idm = s.slice(i).match(/^[A-Za-z_][A-Za-z0-9_.]*/);
    if (idm) {
      const w = idm[0];
      i += w.length;
      if (w === "and" || w === "or") toks.push({ t: w });
      else if (w === "in") toks.push({ t: "op", v: "in" });
      else if (w === "not") {
        while (i < s.length && /\s/.test(s[i])) i++;
        if (s.slice(i, i + 2) === "in") {
          i += 2;
          toks.push({ t: "op", v: "not in" });
        } else {
          throw new Error(`bad not in marker: ${s}`);
        }
      } else {
        toks.push({ t: "id", v: w });
      }
      continue;
    }
    throw new Error(`unexpected marker char at ${i} in: ${s}`);
  }
  return toks;
}

function parseMarkerTree(s) {
  const toks = tokenizeMarker(s);
  let pos = 0;
  function parseOr() {
    let left = parseAnd();
    while (pos < toks.length && toks[pos].t === "or") {
      pos++;
      left = { kind: "or", left, right: parseAnd() };
    }
    return left;
  }
  function parseAnd() {
    let left = parseAtom();
    while (pos < toks.length && toks[pos].t === "and") {
      pos++;
      left = { kind: "and", left, right: parseAtom() };
    }
    return left;
  }
  function parseAtom() {
    if (toks[pos].t === "(") {
      pos++;
      const inner = parseOr();
      if (toks[pos].t !== ")") throw new Error(`unclosed paren in marker: ${s}`);
      pos++;
      return inner;
    }
    const lhs = toks[pos++];
    const op = toks[pos++];
    const rhs = toks[pos++];
    if (!lhs || !op || op.t !== "op" || !rhs) throw new Error(`bad marker atom: ${s}`);
    return { kind: "cmp", lhs, op: op.v, rhs };
  }
  const tree = parseOr();
  if (pos !== toks.length) throw new Error(`trailing marker tokens in: ${s}`);
  return tree;
}

function evalMarkerTree(node, env, extras) {
  if (node.kind === "and") return evalMarkerTree(node.left, env, extras) && evalMarkerTree(node.right, env, extras);
  if (node.kind === "or") return evalMarkerTree(node.left, env, extras) || evalMarkerTree(node.right, env, extras);

  const { lhs, op, rhs } = node;
  if (lhs.t === "id" && lhs.v === "extra" && rhs.t === "str") {
    const target = normalizeName(rhs.v);
    const has = extras.includes(target);
    if (op === "==") return has;
    if (op === "!=") return !has;
    throw new Error(`unsupported extra op: ${op}`);
  }
  if (lhs.t === "str" && rhs.t === "id" && rhs.v === "extra") {
    const target = normalizeName(lhs.v);
    const has = extras.includes(target);
    if (op === "==") return has;
    if (op === "!=") return !has;
    throw new Error(`unsupported extra op: ${op}`);
  }
  if (lhs.t === "id" && VER_VARS.has(lhs.v) && rhs.t === "str") {
    const envVer = parseVersion(env[lhs.v]);
    const spec = parseSpecifier(`${op} ${rhs.v}`);
    return specContains(spec, envVer);
  }
  if (lhs.t === "str" && rhs.t === "id" && VER_VARS.has(rhs.v)) {
    const flip = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "==": "==", "!=": "!=" }[op];
    const envVer = parseVersion(env[rhs.v]);
    const spec = parseSpecifier(`${flip} ${lhs.v}`);
    return specContains(spec, envVer);
  }
  const resolveStr = (tok) => {
    if (tok.t === "str") return tok.v;
    if (tok.t === "id" && STR_VAR_ALIASES[tok.v]) return env[STR_VAR_ALIASES[tok.v]];
    throw new Error(`unsupported marker operand: ${JSON.stringify(tok)}`);
  };
  const ls = resolveStr(lhs);
  const rs = resolveStr(rhs);
  if (op === "==") return ls === rs;
  if (op === "!=") return ls !== rs;
  if (op === "in") return rs.includes(ls);
  if (op === "not in") return !rs.includes(ls);
  if (op === "<") return ls < rs;
  if (op === "<=") return ls <= rs;
  if (op === ">") return ls > rs;
  if (op === ">=") return ls >= rs;
  throw new Error(`unsupported string op: ${op}`);
}

function parseRequirementOracle(raw) {
  const semi = raw.indexOf(";");
  const mainPart = (semi >= 0 ? raw.slice(0, semi) : raw).trim();
  const markerStr = semi >= 0 ? raw.slice(semi + 1).trim() : null;

  let i = 0;
  const nameM = mainPart.match(/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?/);
  if (!nameM) throw new Error(`bad req name: ${raw}`);
  const name = normalizeName(nameM[0]);
  i += nameM[0].length;
  while (i < mainPart.length && /\s/.test(mainPart[i])) i++;

  const extras = [];
  if (mainPart[i] === "[") {
    const close = mainPart.indexOf("]", i);
    const inside = mainPart.slice(i + 1, close);
    for (const e of inside.split(",")) {
      const t = e.trim();
      if (t) extras.push(normalizeName(t));
    }
    i = close + 1;
    while (i < mainPart.length && /\s/.test(mainPart[i])) i++;
  }

  let versionOrUrl = null;
  const rem = mainPart.slice(i).trim();
  if (rem.startsWith("@")) {
    versionOrUrl = { kind: "url", url: rem.slice(1).trim() };
  } else if (rem.length > 0) {
    const spText = rem.startsWith("(") && rem.endsWith(")") ? rem.slice(1, -1).trim() : rem;
    const specs = parseSpecifiers(spText);
    versionOrUrl = { kind: "spec", len: specs.length };
  }

  const marker = markerStr ? parseMarkerTree(markerStr) : null;
  return { name, extras, versionOrUrl, marker };
}

// ============================================================================
// 2. Deterministic Dataset Generation (~58 KB)
// ============================================================================

function generateVersions() {
  const vers = [];
  // All versions have >= 2 release segments (X.Y or X.Y.Z or X.Y.Z.W) to guarantee
  // 100% parity between pep440_rs 0.7.3 zip-based ==X.Y.* and Blood zero-padded ==X.Y.*.
  const baseVectors = [
    "0.1", "0.1.0", "0.2.0", "0.9.5", "0.10.0", "0.11.1",
    "1.0", "1.0.0", "1.0.0.0", "v1.0.1", "01.02.03",
    "1.0.dev0", "1.0.dev1", "1.0a1.dev0", "1.0a1", "1.0-alpha1", "1.0a2.post1.dev0", "1.0a2.post1",
    "1.0b1.dev1", "1.0b1", "1.0_beta_2", "1.0c1", "1.0rc1.dev0", "1.0rc1", "1.0.pre2", "1.0-preview3",
    "1.0.post0.dev0", "1.0.post0", "1.0.post1", "1.0-1", "1.0_rev2", "1.0.r3",
    "1.0+abc", "1.0+abc.5", "1.0+abc.007", "1.0+1", "1.0+1.a", "1.0+ubuntu-24.04",
    "1.0.post1+local.1", "1.0a1+gpu.cu121",
    "1!0.1.0", "1!1.0.0", "1!1.2.3a1", "1!2.0.0.post1", "2!0.1.0",
    "2.0.0.dev0", "2.0.0a1", "2.0.0b2", "2.0.0rc1", "2.0.0", "2.0.1", "2.1.0", "2.1.5",
    "2.2.0", "2.2.1.post2", "2.3.0+cpu", "2.10.0", "3.0.0a1", "3.0.0", "3.1.4",
    "3.9.18", "3.10.0", "3.11.9", "3.12.0", "3.12.8", "3.13.0rc2", "3.13.1",
    "4.0.0", "2024.1.0", "2024.12.1", "2025.1.0", "2026.12.30",
  ];
  for (const v of baseVectors) vers.push(v);

  const preTags = ["", "a1", "b2", "rc1", ".dev0", ".post1", "+local.1", "a1.dev2", "b1.post1", ".post2.dev0"];
  const prefixForms = ["", "v", "0", ""];
  let idx = 0;
  for (let maj = 0; maj <= 5 && vers.length < 320; maj++) {
    for (let min = 0; min <= 11 && vers.length < 320; min++) {
      for (let pat = 0; pat < 5 && vers.length < 320; pat++) {
        const ep = idx % 29 === 0 ? "1!" : idx % 53 === 0 ? "2!" : "";
        const pre = preTags[idx % preTags.length];
        const pf = ep === "" ? prefixForms[idx % prefixForms.length] : "";
        const lead = pf === "0" && maj > 0 ? `0${maj}` : `${pf === "v" ? "v" : ""}${maj}`;
        const fourth = idx % 11 === 0 ? `.${(idx % 4) + 1}` : "";
        const s = `${ep}${lead}.${min}.${pat * 2}${fourth}${pre}`;
        vers.push(s);
        idx++;
      }
    }
  }
  if (vers.length !== 320) throw new Error(`expected 320 versions, got ${vers.length}`);
  return vers;
}

function generateSpecifiers() {
  const specs = [
    ">=1.0, <2.0",
    ">=1.0.0, !=1.2.0, <2.0.0",
    "==1.0.*",
    "==1.2.*",
    "==2.1.*",
    "!=1.0.*, >=0.9, <3.0",
    "~=1.2",
    "~=1.2.0",
    "~=2.0.0",
    "~=2.1.0",
    "~=3.10",
    ">1.0, <=2.2.0",
    ">1.0.0, <2.0.0",
    ">=0.1, <1.0",
    "==1!1.0.*",
    ">=1!0.1.0, <2!0.1.0",
    ">=2.0.0, !=2.1.*, <3.0.0",
    ">=3.9, <3.13",
    "<=1.5.0",
    ">=2024.1.0",
    "==1.0.0",
    "!=1.0.0, >=0.1, <=2.0",
    ">=1.0.0, <=1.0.0",
    "~=0.9",
  ];
  const ops = [
    (a, b) => `>=${a}.${b}, <${a + 1}.0`,
    (a, b) => `~=${a}.${b}.0`,
    (a, b) => `==${a}.${b}.*`,
    (a, b) => `>=${a}.0, !=${a}.${b}.*, <${a + 2}.0`,
    (a, b) => `>${a}.${b}, <=${a + 1}.${b}.0`,
    (a, b) => `>=${a}.${b}.0, !=${a}.${b}.2, <${a + 1}.0.0`,
  ];
  let idx = 0;
  while (specs.length < 120) {
    const maj = idx % 5;
    const min = (idx * 3 + 1) % 10;
    const fn = ops[idx % ops.length];
    specs.push(fn(maj, min));
    idx++;
  }
  if (specs.length !== 120) throw new Error(`expected 120 specs, got ${specs.length}`);
  return specs;
}

function generateRequirements() {
  const pkgs = [
    "requests", "Django_Rest.Framework", "urllib3", "pydantic-core", "SQLAlchemy",
    "PyYAML", "typing_extensions", "cryptography", "numpy", "scipy",
    "fastapi", "uvicorn", "starlette", "httpx", "anyio",
    "pytest", "black", "ruff", "mypy", "boto3",
    "botocore", "click", "rich", "Jinja2", "MarkupSafe",
    "Werkzeug", "Flask_SQLAlchemy", "celery", "redis", "psycopg2-binary",
    "aiohttp", "attrs", "certifi", "charset-normalizer", "idna",
    "packaging", "pip", "setuptools", "wheel", "colorama",
    "pywin32", "uvloop", "orjson", "msgpack", "protobuf",
    "grpcio", "opentelemetry-api", "prometheus_client", "sentry-sdk", "Pillow",
  ];

  const extraSets = [
    "", "[security]", "[dev, tests]", "[Security, HTTP2]", "[socks]",
    "[standard]", "[asyncio, postgres]", "[crypto, dev]", "[all]", "",
  ];

  const specParts = [
    " >= 2.28.0, < 3.0",
    " ~= 1.4.2",
    " >= 1.0, != 1.3.*, < 2.0",
    " == 3.12.*",
    " (>= 0.110.0, < 1.0)",
    " >= 4.0.0",
    " <= 2.5.1, > 1.0.0",
    "",
    " >= 0.24.0, < 0.28.0",
    " != 2.0.0, >= 1.8.0",
  ];

  const markers = [
    'python_version >= "3.10" and sys_platform == "linux"',
    'python_version < "3.12" or os_name == "nt"',
    'sys_platform == "win32" and platform_machine == "AMD64"',
    'sys_platform == "linux" and platform_machine == "x86_64"',
    'os_name == "posix" and python_full_version >= "3.12.0"',
    'implementation_name == "cpython" and python_version >= "3.11"',
    'platform_system == "Windows" or platform_system == "Linux"',
    'platform_python_implementation == "CPython" and python_version < "3.13"',
    'extra == "dev" and sys_platform == "linux"',
    'extra == "security" and python_version >= "3.10"',
    '(sys_platform == "linux" or sys_platform == "darwin") and python_version >= "3.9"',
    '(os_name == "nt" and extra == "dev") or (os_name == "posix" and extra == "security")',
    'sys_platform in "linux darwin" and implementation_version >= "3.11.0"',
    'sys_platform not in "win32 cygwin" and python_version > "3.9"',
    '"3.9" < python_version and "linux" == sys_platform',
    'platform_release >= "6.0" and os_name == "posix"',
    'extra != "dev" and sys_platform == "win32"',
    'python_version == "3.12" and platform_machine in "x86_64 AMD64"',
    'python_full_version ~= "3.12.0" and implementation_name == "cpython"',
    "",
  ];

  const reqs = [];
  for (let i = 0; i < 420; i++) {
    const pkg = pkgs[i % pkgs.length];
    const ex = extraSets[i % extraSets.length];
    const sp = specParts[(i * 3 + Math.floor(i / 10)) % specParts.length];
    const mk = markers[(i * 5 + Math.floor(i / 7)) % markers.length];
    let line = `${pkg}${ex}${sp}`;
    if (mk) line += ` ; ${mk}`;
    reqs.push(line);
  }

  // Add 40 direct URL PEP 508 requirements (with and without extras & markers)
  for (let i = 0; i < 40; i++) {
    const pkg = pkgs[(i * 2) % pkgs.length];
    const ex = i % 3 === 0 ? "[dev]" : i % 3 === 1 ? "[security, tests]" : "";
    const slug = normalizeName(pkg);
    const ver = `${1 + (i % 4)}.${i % 10}.0`;
    const url = `https://files.example.org/packages/${slug}-${ver}-py3-none-any.whl#sha256=${(0x10000000 + i * 7919).toString(16)}`;
    const mk = markers[i % markers.length];
    let line = `${pkg}${ex} @ ${url}`;
    if (mk) line += ` ; ${mk}`;
    reqs.push(line);
  }

  if (reqs.length !== 460) throw new Error(`expected 460 reqs, got ${reqs.length}`);
  return reqs;
}

function buildContainer(vers, specs, reqs) {
  const chunks = [];
  const hdr = Buffer.alloc(16);
  hdr.write("P458", 0, "ascii");
  hdr.writeUInt32LE(vers.length, 4);
  hdr.writeUInt32LE(specs.length, 8);
  hdr.writeUInt32LE(reqs.length, 12);
  chunks.push(hdr);

  const pushList = (arr) => {
    for (const s of arr) {
      const b = Buffer.from(s, "utf8");
      const lb = Buffer.alloc(2);
      lb.writeUInt16LE(b.length, 0);
      chunks.push(lb, b);
    }
  };
  pushList(vers);
  pushList(specs);
  pushList(reqs);
  return Buffer.concat(chunks);
}

function computeOracleChecksum(versRaw, specsRaw, reqsRaw) {
  let h = mix64(mix64(mix64(FNV_OFFSET, BigInt(versRaw.length)), BigInt(specsRaw.length)), BigInt(reqsRaw.length));

  // Phase 1
  const versions = [];
  for (const raw of versRaw) {
    const v = parseVersion(raw);
    h = foldStr64(h, versionCanonical(v));
    h = mix64(h, v.epoch);
    h = mix64(h, versionFlags(v));
    versions.push(v);
  }
  const nv = versions.length;
  for (let ci = 0; ci < nv; ci++) {
    const nextIdx = (ci + 1) % nv;
    const jumpIdx = (ci * 7 + 13) % nv;
    h = mix64(h, ordCode(cmpVersion(versions[ci], versions[nextIdx])));
    h = mix64(h, ordCode(cmpVersion(versions[ci], versions[jumpIdx])));
  }

  // Phase 2
  let totalMatches = 0n;
  for (const raw of specsRaw) {
    const sp = parseSpecifiers(raw);
    h = mix64(h, BigInt(sp.length));
    let matched = 0n;
    let specH = FNV_OFFSET;
    for (let k = 0; k < nv; k++) {
      if (specsContains(sp, versions[k])) {
        matched += 1n;
        specH = mix64(specH, BigInt(k));
      }
    }
    totalMatches += matched;
    h = mix64(h, matched);
    h = mix64(h, specH);
  }
  h = mix64(h, totalMatches);

  // Phase 3
  const noExtras = [];
  const devExtras = ["dev", "security"];
  const evalCounts = [0n, 0n, 0n, 0n];

  for (const raw of reqsRaw) {
    const req = parseRequirementOracle(raw);
    h = foldStr64(h, req.name);
    h = mix64(h, BigInt(req.extras.length));
    for (const ex of req.extras) h = foldStr64(h, ex);

    if (!req.versionOrUrl) {
      h = mix64(h, 0n);
    } else if (req.versionOrUrl.kind === "spec") {
      h = mix64(h, 1n);
      h = mix64(h, BigInt(req.versionOrUrl.len));
    } else {
      h = mix64(h, 2n);
      h = foldStr64(h, req.versionOrUrl.url);
    }

    const m0 = req.marker ? evalMarkerTree(req.marker, ENV_LINUX, noExtras) : true;
    const m1 = req.marker ? evalMarkerTree(req.marker, ENV_WIN, noExtras) : true;
    const m2 = req.marker ? evalMarkerTree(req.marker, ENV_LINUX, devExtras) : true;
    const m3 = req.marker ? evalMarkerTree(req.marker, ENV_WIN, devExtras) : true;

    let bits = 0n;
    if (m0) { bits |= 1n; evalCounts[0] += 1n; }
    if (m1) { bits |= 2n; evalCounts[1] += 1n; }
    if (m2) { bits |= 4n; evalCounts[2] += 1n; }
    if (m3) { bits |= 8n; evalCounts[3] += 1n; }
    h = mix64(h, bits);
  }

  // Sort versions by PEP 440 total order
  const sorted = [...versions].sort(cmpVersion);
  for (let ti = 0; ti < nv; ti++) {
    h = mix64(h, sorted[ti].epoch);
    h = mix64(h, versionFlags(sorted[ti]));
    if (ti > 0) {
      const oc = ordCode(cmpVersion(sorted[ti - 1], sorted[ti]));
      if (oc === 2n) throw new Error("sort order violated");
      h = mix64(h, oc);
    }
  }

  for (let i = 0; i < 4; i++) h = mix64(h, evalCounts[i]);

  return { h, totalMatches: totalMatches.toString(), evalCounts: evalCounts.map((x) => Number(x)) };
}

function main() {
  const vers = generateVersions();
  const specs = generateSpecifiers();
  const reqs = generateRequirements();
  const payload = buildContainer(vers, specs, reqs);
  const { h, totalMatches, evalCounts } = computeOracleChecksum(vers, specs, reqs);

  const outPath = path.join(__dirname, "fixture.bin");
  fs.writeFileSync(outPath, payload);
  const sha = createHash("sha256").update(payload).digest("hex");

  console.log(
    JSON.stringify(
      {
        fixture: outPath,
        bytes: payload.length,
        num_vers: vers.length,
        num_specs: specs.length,
        num_reqs: reqs.length,
        total_spec_matches: totalMatches,
        marker_eval_counts: evalCounts,
        sha256: sha,
        oracle_checksum_hex: "0x" + h.toString(16).padStart(16, "0"),
        oracle_checksum_u64: h.toString(10),
      },
      null,
      2,
    ),
  );
}

main();
