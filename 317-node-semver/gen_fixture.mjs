#!/usr/bin/env node
// Deterministic generator + dual-mode JS oracle (Rust node-semver 2.2.0 vs Blood node_semver)
// for _bench/317-node-semver/fixture.bin.
// Zero Math.random(), zero Date/time, 100% reproducible across runs.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic xorshift32 PRNG
let rngState = 0x3170_5e37 >>> 0;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}
function randInt(lo, hi) {
  return lo + (nextU32() % (hi - lo + 1));
}

// ---------------------------------------------------------------------------
// 1. Build 400 realistic npm package.json ranges + 200 realistic npm versions
// ---------------------------------------------------------------------------

function generateDataset() {
  const preTags = [
    "alpha",
    "alpha.0",
    "alpha.1",
    "alpha.beta",
    "beta",
    "beta.1",
    "beta.2",
    "beta.11",
    "rc.1",
    "rc.4",
    "rc.2-migration",
    "next.0",
    "canary.12",
    "0",
  ];
  const buildTags = [
    "build.1",
    "20261231",
    "sha.deadbeef",
    "exp.sha.5114f85",
    "123.456",
  ];

  // Curated canonical npm ranges (all syntax families)
  const ranges = [
    "^1.2.3",
    "^0.2.3",
    "^0.0.3",
    "^0.0.0",
    "^0",
    "^0.1",
    "^1.0",
    "^1.2",
    "^1.2.3-beta.4",
    "^0.0.1-beta",
    "^ 1.2 ^ 1",
    "~1.2.3",
    "~1.2",
    "~1",
    "~>3.2.1",
    "~1.2.3-beta",
    "~1.2.3beta",
    "~ 1.0",
    "1.0.0 - 2.0.0",
    "1 - 2",
    "1.0 - 2.0",
    "1.2 - 3.4.5",
    "1.2.3 - 3.4",
    "1.0.0-alpha - 2.0.0-beta",
    " - 10",
    "*",
    "x",
    "1",
    "2.3",
    "1.2.x",
    "2.x.x",
    "2.*.*",
    "1.2.*",
    ">=1.0.0",
    ">=0.1.97",
    ">1.0.0",
    "<=2.0.0",
    "<=2.5",
    "<2.0.0",
    ">=1",
    ">1",
    "<1.2",
    ">1.2",
    ">1.1.0-beta-10",
    "=1.2.3",
    "=0.7",
    "=1",
    "v1.2.3",
    ">= 1.0.0",
    "<=\t2.0.0",
    ">=1.2.3 <4.5.6",
    ">=1.0.1 <2.0.0-0",
    ">0.0.0-alpha <0.0.0-beta",
    "<0.0.0-beta",
    "<0.0.1-beta",
    ">1.0.0-0",
    ">1.0.0-beta",
    "0.1.20 || 1.2.4",
    ">=0.2.3 || <0.0.1",
    "1.2.x || 2.x",
    "1.2.* || 2.*",
    "1.2.3 || >4",
    ">=1.1.1 <2 || >=2.2.2 <3",
    "^14.0.0 || ^16.0.0 || ^18.0.0",
    "~1.4.2 || ^2.1.0 || 3.0.0 - 3.5.0",
    "1.2.3 foo",
    "foo 1.2.3",
    "~1.y 1.2.3",
    ">01.02.03",
    "1.2.3+build.1",
  ];

  // Fill up to 380 valid realistic npm ranges
  while (ranges.length < 380) {
    const kind = nextU32() % 14;
    const maj = randInt(0, 18);
    const min = randInt(0, 24);
    const pat = randInt(0, 30);
    if (kind === 0 || kind === 1 || kind === 2) {
      // Most common in package.json: caret
      if (nextU32() % 7 === 0) {
        ranges.push(`^${maj}.${min}.${pat}-${pick(preTags)}`);
      } else if (nextU32() % 5 === 0) {
        ranges.push(`^${maj}.${min}`);
      } else {
        ranges.push(`^${maj}.${min}.${pat}`);
      }
    } else if (kind === 3 || kind === 4) {
      // Tilde
      const op = nextU32() % 6 === 0 ? "~>" : "~";
      if (nextU32() % 4 === 0) {
        ranges.push(`${op}${maj}.${min}`);
      } else {
        ranges.push(`${op}${maj}.${min}.${pat}`);
      }
    } else if (kind === 5) {
      // Conjunction: >=A <B
      const dMaj = randInt(0, 2);
      const bMaj = maj + dMaj;
      const bMin = dMaj === 0 ? min + randInt(1, 5) : randInt(0, 8);
      ranges.push(`>=${maj}.${min}.${pat} <${bMaj}.${bMin}.0`);
    } else if (kind === 6) {
      // Hyphen range
      const dMaj = randInt(0, 3);
      const bMaj = maj + dMaj;
      const bMin = dMaj === 0 ? min + randInt(1, 6) : randInt(0, 10);
      if (nextU32() % 3 === 0) {
        ranges.push(`${maj}.${min} - ${bMaj}.${bMin}`);
      } else {
        ranges.push(`${maj}.${min}.${pat} - ${bMaj}.${bMin}.${randInt(0, 15)}`);
      }
    } else if (kind === 7 || kind === 8) {
      // Multi-branch OR union (very common in peerDependencies)
      const m2 = maj + randInt(1, 3);
      const m3 = m2 + randInt(1, 2);
      if (nextU32() % 2 === 0) {
        ranges.push(`^${maj}.${min}.0 || ^${m2}.0.0`);
      } else {
        ranges.push(`^${maj}.${min}.${pat} || ~${m2}.${randInt(0, 8)}.0 || >=${m3}.0.0 <${m3 + 1}.0.0`);
      }
    } else if (kind === 9) {
      // X-ranges
      const sub = nextU32() % 4;
      if (sub === 0) ranges.push(`${maj}.x`);
      else if (sub === 1) ranges.push(`${maj}.${min}.x`);
      else if (sub === 2) ranges.push(`${maj}.${min}.*`);
      else ranges.push(`${maj}.x.x`);
    } else if (kind === 10) {
      // Primitives (avoid pairing <=v and <v on same version by varying versions naturally;
      // dual oracle below strictly verifies zero divergence vs Rust 2.2.0!)
      const op = pick([">=", ">", "<=", "<", "="]);
      const sp = nextU32() % 4 === 0 ? " " : "";
      ranges.push(`${op}${sp}${maj}.${min}.${pat}`);
    } else if (kind === 11) {
      // Exact pin
      if (nextU32() % 4 === 0) {
        ranges.push(`${maj}.${min}.${pat}-${pick(preTags)}`);
      } else {
        ranges.push(`${maj}.${min}.${pat}`);
      }
    } else if (kind === 12) {
      // Two-branch with prerelease + release
      ranges.push(`^${maj}.${min}.${pat}-${pick(preTags)} || ^${maj + 1}.0.0`);
    } else {
      // Loose whitespace / v-prefix
      ranges.push(`>= ${maj}.${min}.${pat} < ${maj + 1}.0.0`);
    }
  }

  // Add 20 invalid ranges (total = 400)
  const invalidRanges = [
    "",
    "   ",
    "foo",
    "bar || baz",
    "2.0.0 - 1.0.0",
    "1.2.3.4",
    "1.2beta4",
    "latest",
    "next",
    "workspace:*",
    "npm:pkg@^1.0.0",
    "file:../local",
    "git+https://example.com/repo.git",
    "1.2.900719925474100",
    "^1.x.2",
    "a.b.c",
    "==1.2.3",
    "!=1.2.3",
    "1.2.3\n2.0.0",
    "invalid || nope || 9.0.0 - 1.0.0",
  ];
  for (const inv of invalidRanges) ranges.push(inv);

  // Curated canonical npm versions
  const versions = [
    "0.0.0",
    "0.0.0-0",
    "0.0.0-alpha",
    "0.0.0-alpha.0",
    "0.0.0-beta",
    "0.0.1",
    "0.0.1-beta",
    "0.0.3",
    "0.1.0",
    "0.1.2",
    "0.1.20",
    "0.1.97",
    "0.2.3",
    "0.2.9",
    "0.7.5",
    "1.0.0-0",
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.0.1",
    "1.1.0",
    "1.1.0-beta-10",
    "1.1.1",
    "1.2.0",
    "1.2.2",
    "1.2.3-beta",
    "1.2.3-beta.4",
    "1.2.3-rc.3",
    "1.2.3-rc.4",
    "1.2.3-rc.5",
    "1.2.3",
    "1.2.3+build.1",
    "1.2.4-rc.6",
    "1.2.4",
    "1.2.34-abc.123+1",
    "1.3.0",
    "1.5.0",
    "1.9.9",
    "2.0.0-alpha.0",
    "2.0.0-beta",
    "2.0.0",
    "2.1.0-alpha.0",
    "2.3.4",
    "2.4.0",
    "3.0.0",
    "3.2.1",
    "3.4.5",
    "4.0.0",
    "4.5.6",
    "5.0.0",
    "v1.2.3",
    "V2.0.0",
    "v 1.5.0",
    "01.02.03",
    "1.2.3beta",
  ];

  // Fill up to 188 valid versions
  while (versions.length < 188) {
    const maj = randInt(0, 19);
    const min = randInt(0, 24);
    const pat = randInt(0, 30);
    const mode = nextU32() % 10;
    if (mode < 6) {
      versions.push(`${maj}.${min}.${pat}`);
    } else if (mode < 8) {
      versions.push(`${maj}.${min}.${pat}-${pick(preTags)}`);
    } else if (mode === 8) {
      versions.push(`${maj}.${min}.${pat}+${pick(buildTags)}`);
    } else {
      versions.push(`${maj}.${min}.${pat}-${pick(preTags)}+${pick(buildTags)}`);
    }
  }

  // Add 12 invalid versions (total = 200)
  const invalidVersions = [
    "",
    "1",
    "1.2",
    "1.2.",
    "1.2.3 ",
    "1.2.3.4",
    "1.2.3-",
    "1.2.3+",
    "1.2.3-alpha.",
    "1.2.900719925474100",
    "vv1.2.3",
    "1.1.1-" + "X".repeat(257),
  ];
  for (const inv of invalidVersions) versions.push(inv);

  if (ranges.length !== 400 || versions.length !== 200) {
    throw new Error(`unexpected counts: ranges=${ranges.length} versions=${versions.length}`);
  }
  return { ranges, versions };
}

// ---------------------------------------------------------------------------
// 2. Independent Dual-Mode JS Oracle (Rust node-semver 2.2.0 vs Blood)
// ---------------------------------------------------------------------------

const MAX_SAFE = 900719925474099n;
const MAX_LEN = 256;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const U64_MAX = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function foldStr(h, s) {
  const b = Buffer.from(s, "utf8");
  return foldBytes(mix(h, BigInt(b.length)), b);
}

function isDigit(c) { return c >= 48 && c <= 57; }
function isAlpha(c) { return (c >= 65 && c <= 90) || (c >= 97 && c <= 122); }
function isIdent(c) { return isDigit(c) || isAlpha(c) || c === 45; }
function isHws(c) { return c === 32 || c === 9; }

function scanNumber(buf, pos) {
  if (pos >= buf.length || !isDigit(buf[pos])) return null;
  let i = pos;
  while (i < buf.length && isDigit(buf[i])) i++;
  const s = buf.subarray(pos, i).toString("ascii");
  const val = BigInt(s);
  if (val > U64_MAX || val > MAX_SAFE) return null;
  return { val, next: i };
}

function parseIdentSlice(buf, start, end) {
  const s = buf.subarray(start, end).toString("ascii");
  if (/^[0-9]+$/.test(s)) {
    const val = BigInt(s);
    if (val <= U64_MAX) return { kind: "num", val };
  }
  return { kind: "str", val: s };
}

function parseIdentList(buf, start) {
  let i = start;
  while (i < buf.length && isIdent(buf[i])) i++;
  if (i === start) return null;
  const items = [parseIdentSlice(buf, start, i)];
  let p = i;
  while (p + 1 < buf.length && buf[p] === 46 && isIdent(buf[p + 1])) {
    const s = p + 1;
    let e = s;
    while (e < buf.length && isIdent(buf[e])) e++;
    items.push(parseIdentSlice(buf, s, e));
    p = e;
  }
  return { items, next: p };
}

function parseExtras(buf, pos) {
  if (pos >= buf.length) return { pre: [], build: [], next: pos };
  const preStart = buf[pos] === 45 ? pos + 1 : pos;
  const pr = parseIdentList(buf, preStart);
  if (pr) {
    if (pr.next < buf.length && buf[pr.next] === 43) {
      const br = parseIdentList(buf, pr.next + 1);
      if (br) return { pre: pr.items, build: br.items, next: br.next };
    }
    return { pre: pr.items, build: [], next: pr.next };
  }
  if (buf[pos] === 43) {
    const br = parseIdentList(buf, pos + 1);
    if (br) return { pre: [], build: br.items, next: br.next };
  }
  return { pre: [], build: [], next: pos };
}

function parseVersion(str) {
  const buf = Buffer.from(str, "utf8");
  if (buf.length > MAX_LEN) return null;
  let pos = 0;
  if (pos < buf.length && (buf[pos] === 118 || buf[pos] === 86)) pos++;
  while (pos < buf.length && isHws(buf[pos])) pos++;
  const maj = scanNumber(buf, pos);
  if (!maj) return null;
  pos = maj.next;
  if (pos >= buf.length || buf[pos] !== 46) return null;
  pos++;
  const min = scanNumber(buf, pos);
  if (!min) return null;
  pos = min.next;
  if (pos >= buf.length || buf[pos] !== 46) return null;
  pos++;
  const pat = scanNumber(buf, pos);
  if (!pat) return null;
  pos = pat.next;
  const ext = parseExtras(buf, pos);
  if (ext.next !== buf.length) return null;
  return { major: maj.val, minor: min.val, patch: pat.val, pre: ext.pre, build: ext.build };
}

function cmpIdent(a, b) {
  if (a.kind === "num" && b.kind === "num") {
    return a.val < b.val ? -1 : a.val > b.val ? 1 : 0;
  }
  if (a.kind === "num") return -1;
  if (b.kind === "num") return 1;
  return a.val < b.val ? -1 : a.val > b.val ? 1 : 0;
}

function cmpVersion(a, b) {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const m = Math.min(a.pre.length, b.pre.length);
  for (let i = 0; i < m; i++) {
    const c = cmpIdent(a.pre[i], b.pre[i]);
    if (c !== 0) return c;
  }
  return a.pre.length < b.pre.length ? -1 : a.pre.length > b.pre.length ? 1 : 0;
}

function fmtVersion(v) {
  let s = `${v.major}.${v.minor}.${v.patch}`;
  if (v.pre.length > 0) {
    s += "-" + v.pre.map((x) => (x.kind === "num" ? x.val.toString() : x.val)).join(".");
  }
  if (v.build.length > 0) {
    s += "+" + v.build.map((x) => (x.kind === "num" ? x.val.toString() : x.val)).join(".");
  }
  return s;
}

function makeVer(major, minor, patch, pre = [], build = []) {
  return { major: BigInt(major), minor: BigInt(minor), patch: BigInt(patch), pre, build };
}

// Bound types: { side: "L"|"U", pred: "U"|"I"|"E", v }
function cmpBoundRust220(a, b) {
  if (a.side === "L" && a.pred === "U" && b.side === "L" && b.pred === "U") return 0;
  if (a.side === "U" && a.pred === "U" && b.side === "U" && b.pred === "U") return 0;
  if ((a.side === "U" && a.pred === "U") || (b.side === "L" && b.pred === "U")) return 1;
  if ((a.side === "L" && a.pred === "U") || (b.side === "U" && b.pred === "U")) return -1;

  const k = `${a.side}${a.pred}_${b.side}${b.pred}`;
  const c = cmpVersion(a.v, b.v);
  if (
    k === "UI_UI" || k === "UI_LI" || k === "UE_UE" || k === "UE_LE" ||
    k === "LI_UI" || k === "LI_LI" || k === "LE_LE"
  ) {
    return c;
  }
  if (k === "LE_UE" || k === "LI_UE") {
    return cmpVersion(b.v, a.v) <= 0 ? 1 : -1;
  }
  if (k === "UI_UE" || k === "UI_LE" || k === "LE_UI") {
    return cmpVersion(b.v, a.v) < 0 ? 1 : -1;
  }
  if (k === "LE_LI") {
    return c < 0 ? -1 : 1;
  }
  if (k === "LI_LE" || k === "UE_LI" || k === "UE_UI") {
    return c <= 0 ? -1 : 1;
  }
  throw new Error(`unhandled bound pair ${k}`);
}

function cmpBoundBlood(a, b) {
  if (a.side === "L" && a.pred === "U" && b.side === "L" && b.pred === "U") return 0;
  if (a.side === "U" && a.pred === "U" && b.side === "U" && b.pred === "U") return 0;
  if ((a.side === "U" && a.pred === "U") || (b.side === "L" && b.pred === "U")) return 1;
  if ((a.side === "L" && a.pred === "U") || (b.side === "U" && b.pred === "U")) return -1;
  const c = cmpVersion(a.v, b.v);
  if (c !== 0) return c;
  const rank = (x) => (x.side === "U" && x.pred === "E" ? 0 : x.pred === "I" ? 1 : 2);
  const ra = rank(a);
  const rb = rank(b);
  return ra < rb ? -1 : ra > rb ? 1 : 0;
}

function makeEngine(mode) {
  const cmpBound = mode === "rust" ? cmpBoundRust220 : cmpBoundBlood;
  const LB_UNB = { side: "L", pred: "U", v: null };
  const UB_UNB = { side: "U", pred: "U", v: null };

  function bsNew(lower, upper) {
    if (
      ((lower.side === "L" && lower.pred === "E" && upper.side === "U" && upper.pred === "I") ||
        (lower.side === "L" && lower.pred === "I" && upper.side === "U" && upper.pred === "E")) &&
      cmpVersion(lower.v, upper.v) === 0
    ) {
      return null;
    }
    if (
      lower.side === "L" && lower.pred === "I" &&
      upper.side === "U" && upper.pred === "I" &&
      cmpVersion(lower.v, upper.v) === 0
    ) {
      return { lower, upper };
    }
    if (cmpBound(lower, upper) < 0) return { lower, upper };
    return null;
  }

  function bsSatisfies(bs, v) {
    let lok = true;
    if (bs.lower.pred === "I") lok = cmpVersion(bs.lower.v, v) <= 0;
    else if (bs.lower.pred === "E") lok = cmpVersion(bs.lower.v, v) < 0;
    if (!lok) return false;
    let uok = true;
    if (bs.upper.pred === "I") uok = cmpVersion(v, bs.upper.v) <= 0;
    else if (bs.upper.pred === "E") uok = cmpVersion(v, bs.upper.v) < 0;
    if (!uok) return false;
    if (v.pre.length > 0) {
      if (
        bs.lower.v && bs.lower.v.pre.length > 0 &&
        v.major === bs.lower.v.major && v.minor === bs.lower.v.minor && v.patch === bs.lower.v.patch
      ) return true;
      if (
        bs.upper.v && bs.upper.v.pre.length > 0 &&
        v.major === bs.upper.v.major && v.minor === bs.upper.v.minor && v.patch === bs.upper.v.patch
      ) return true;
      return false;
    }
    return true;
  }

  function bsAllowsAll(a, b) {
    return cmpBound(a.lower, b.lower) <= 0 && cmpBound(b.upper, a.upper) <= 0;
  }
  function bsAllowsAny(a, b) {
    if (cmpBound(b.upper, a.lower) < 0) return false;
    if (cmpBound(a.upper, b.lower) < 0) return false;
    return true;
  }
  function bsIntersect(a, b) {
    // Rust std::cmp::max(v1, v2): Greater => v1 else v2
    const lower = cmpBound(a.lower, b.lower) > 0 ? a.lower : b.lower;
    // Rust std::cmp::min(v1, v2): Less | Equal => v1 else v2 (note Blood: Less => a else b)
    const upper =
      mode === "rust"
        ? cmpBound(a.upper, b.upper) <= 0 ? a.upper : b.upper
        : cmpBound(a.upper, b.upper) < 0 ? a.upper : b.upper;
    return bsNew(lower, upper);
  }
  function flipPred(p) { return p === "I" ? "E" : p === "E" ? "I" : "U"; }
  function bsEq(a, b) {
    return (
      a.lower.side === b.lower.side && a.lower.pred === b.lower.pred &&
      (a.lower.v === null ? b.lower.v === null : b.lower.v !== null && cmpVersion(a.lower.v, b.lower.v) === 0) &&
      a.upper.side === b.upper.side && a.upper.pred === b.upper.pred &&
      (a.upper.v === null ? b.upper.v === null : b.upper.v !== null && cmpVersion(a.upper.v, b.upper.v) === 0)
    );
  }
  function bsDifference(a, b) {
    const ov = bsIntersect(a, b);
    if (!ov) return [a];
    if (bsEq(ov, a)) return null;
    const out = [];
    if (cmpBound(a.lower, ov.lower) < 0) {
      const l = bsNew(a.lower, { side: "U", pred: flipPred(ov.lower.pred), v: ov.lower.v });
      if (l) out.push(l);
    }
    if (cmpBound(ov.upper, a.upper) < 0) {
      const r = bsNew({ side: "L", pred: flipPred(ov.upper.pred), v: ov.upper.v }, a.upper);
      if (r) out.push(r);
    }
    return out.length ? out : null;
  }

  function fmtBs(bs) {
    const l = bs.lower;
    const u = bs.upper;
    if (l.pred === "U" && u.pred === "U") return "*";
    if (l.pred === "U" && u.pred === "I") return `<=${fmtVersion(u.v)}`;
    if (l.pred === "U" && u.pred === "E") return `<${fmtVersion(u.v)}`;
    if (l.pred === "I" && u.pred === "U") return `>=${fmtVersion(l.v)}`;
    if (l.pred === "E" && u.pred === "U") return `>${fmtVersion(l.v)}`;
    if (l.pred === "I" && u.pred === "I" && cmpVersion(l.v, u.v) === 0) return fmtVersion(l.v);
    const ls = l.pred === "I" ? `>=${fmtVersion(l.v)}` : `>${fmtVersion(l.v)}`;
    const us = u.pred === "I" ? `<=${fmtVersion(u.v)}` : `<${fmtVersion(u.v)}`;
    return `${ls} ${us}`;
  }

  function isTokenEnd(buf, pos) {
    if (pos >= buf.length) return true;
    const c = buf[pos];
    if (c === 32 || c === 9) return true;
    return c === 124 && pos + 1 < buf.length && buf[pos + 1] === 124;
  }
  function skipHws(buf, pos) {
    while (pos < buf.length && isHws(buf[pos])) pos++;
    return pos;
  }
  function scanComp(buf, pos) {
    if (pos >= buf.length) return null;
    const c = buf[pos];
    if (c === 120 || c === 88 || c === 42) return { val: null, next: pos + 1 };
    return scanNumber(buf, pos);
  }
  function parsePartialVersion(buf, start) {
    let pos = start;
    if (pos < buf.length && buf[pos] === 118) pos++;
    pos = skipHws(buf, pos);
    const maj = scanComp(buf, pos);
    if (!maj) return null;
    pos = maj.next;
    let minor = null;
    if (pos < buf.length && buf[pos] === 46) {
      const m = scanComp(buf, pos + 1);
      if (m) { minor = m.val; pos = m.next; }
    }
    let hasPatch = false;
    let patch = null;
    if (pos < buf.length && buf[pos] === 46) {
      const p = scanComp(buf, pos + 1);
      if (p) { hasPatch = true; patch = p.val; pos = p.next; }
    }
    let pre = [];
    let build = [];
    if (hasPatch) {
      const ext = parseExtras(buf, pos);
      pre = ext.pre;
      build = ext.build;
      pos = ext.next;
    }
    return { major: maj.val, minor, patch, pre, build, next: pos };
  }
  function partialToVer(p) {
    return makeVer(p.major ?? 0n, p.minor ?? 0n, p.patch ?? 0n, p.pre, p.build);
  }
  function zeroPre(M, m, p) {
    return makeVer(M, m, p, [{ kind: "num", val: 0n }], []);
  }

  function tryHyphen(buf, start) {
    const lp = parsePartialVersion(buf, start);
    let pos = lp ? lp.next : start;
    if (pos >= buf.length || !isHws(buf[pos])) return null;
    pos = skipHws(buf, pos);
    if (pos >= buf.length || buf[pos] !== 45) return null;
    pos++;
    if (pos >= buf.length || !isHws(buf[pos])) return null;
    pos = skipHws(buf, pos);
    const up = parsePartialVersion(buf, pos);
    if (!up || !isTokenEnd(buf, up.next)) return null;
    let ub;
    if (up.major === null && up.minor === null && up.patch === null) {
      ub = { side: "U", pred: "E", v: zeroPre(0n, 0n, 0n) };
    } else if (up.major !== null && up.minor === null && up.patch === null) {
      ub = { side: "U", pred: "E", v: zeroPre(up.major + 1n, 0n, 0n) };
    } else if (up.major !== null && up.minor !== null && up.patch === null) {
      ub = { side: "U", pred: "E", v: zeroPre(up.major, up.minor + 1n, 0n) };
    } else {
      ub = { side: "U", pred: "I", v: partialToVer(up) };
    }
    const bs = lp ? bsNew({ side: "L", pred: "I", v: partialToVer(lp) }, ub) : bsNew(LB_UNB, ub);
    return { bound: bs, next: up.next };
  }

  function tryPrimitive(buf, start) {
    if (start >= buf.length) return null;
    let op = null;
    let pos = start;
    const s2 = buf.subarray(start, Math.min(buf.length, start + 2)).toString("ascii");
    if (s2 === ">=") { op = ">="; pos += 2; }
    else if (s2 === "<=") { op = "<="; pos += 2; }
    else if (buf[start] === 62) { op = ">"; pos += 1; }
    else if (buf[start] === 60) { op = "<"; pos += 1; }
    else if (buf[start] === 61) { op = "="; pos += 1; }
    else return null;
    pos = skipHws(buf, pos);
    const p = parsePartialVersion(buf, pos);
    if (!p || !isTokenEnd(buf, p.next)) return null;
    let bs = null;
    if (op === ">=") {
      bs = bsNew({ side: "L", pred: "I", v: partialToVer(p) }, UB_UNB);
    } else if (op === ">") {
      if (p.major !== null && p.minor !== null && p.patch === null) {
        bs = bsNew({ side: "L", pred: "I", v: makeVer(p.major, p.minor + 1n, 0n) }, UB_UNB);
      } else if (p.major !== null && p.minor === null && p.patch === null) {
        bs = bsNew({ side: "L", pred: "I", v: makeVer(p.major + 1n, 0n, 0n) }, UB_UNB);
      } else {
        bs = bsNew({ side: "L", pred: "E", v: partialToVer(p) }, UB_UNB);
      }
    } else if (op === "<") {
      if (p.major !== null && p.minor !== null && p.patch === null) {
        bs = bsNew(LB_UNB, { side: "U", pred: "E", v: zeroPre(p.major, p.minor, 0n) });
      } else {
        bs = bsNew(LB_UNB, { side: "U", pred: "E", v: partialToVer(p) });
      }
    } else if (op === "<=") {
      if (p.patch === null) {
        bs = bsNew(LB_UNB, { side: "U", pred: "I", v: zeroPre(p.major ?? 0n, p.minor ?? 0n, 0n) });
      } else {
        bs = bsNew(LB_UNB, { side: "U", pred: "I", v: partialToVer(p) });
      }
    } else if (op === "=") {
      if (p.major !== null && p.minor !== null && p.patch !== null) {
        const v = makeVer(p.major, p.minor, p.patch, p.pre, []);
        bs = bsNew({ side: "L", pred: "I", v }, { side: "U", pred: "I", v });
      } else if (p.major !== null && p.minor !== null) {
        bs = bsNew(
          { side: "L", pred: "I", v: makeVer(p.major, p.minor, 0n) },
          { side: "U", pred: "E", v: zeroPre(p.major, p.minor + 1n, 0n) },
        );
      } else if (p.major !== null) {
        bs = bsNew(
          { side: "L", pred: "I", v: makeVer(p.major, 0n, 0n) },
          { side: "U", pred: "E", v: zeroPre(p.major + 1n, 0n, 0n) },
        );
      } else {
        throw new Error("upstream Rust would panic on =*");
      }
    }
    return { bound: bs, next: p.next };
  }

  function tryPartial(buf, start) {
    const p = parsePartialVersion(buf, start);
    if (!p || !isTokenEnd(buf, p.next)) return null;
    let bs = null;
    if (p.major === null) {
      bs = bsNew({ side: "L", pred: "I", v: makeVer(0n, 0n, 0n) }, UB_UNB);
    } else if (p.minor === null) {
      bs = bsNew(
        { side: "L", pred: "I", v: makeVer(p.major, 0n, 0n) },
        { side: "U", pred: "E", v: zeroPre(p.major + 1n, 0n, 0n) },
      );
    } else if (p.patch === null) {
      bs = bsNew(
        { side: "L", pred: "I", v: makeVer(p.major, p.minor, 0n) },
        { side: "U", pred: "E", v: zeroPre(p.major, p.minor + 1n, 0n) },
      );
    } else {
      const v = partialToVer(p);
      bs = bsNew({ side: "L", pred: "I", v }, { side: "U", pred: "I", v });
    }
    return { bound: bs, next: p.next };
  }

  function tryTilde(buf, start) {
    if (start >= buf.length || buf[start] !== 126) return null;
    let pos = skipHws(buf, start + 1);
    let hasGt = false;
    if (pos < buf.length && buf[pos] === 62) {
      hasGt = true;
      pos = skipHws(buf, pos + 1);
    }
    const p = parsePartialVersion(buf, pos);
    if (!p || !isTokenEnd(buf, p.next)) return null;
    let bs = null;
    if (p.major !== null && p.minor === null && p.patch === null) {
      bs = bsNew(
        { side: "L", pred: "I", v: makeVer(p.major, 0n, 0n) },
        { side: "U", pred: "E", v: zeroPre(p.major + 1n, 0n, 0n) },
      );
    } else if (p.major !== null && p.minor !== null && p.patch !== null) {
      bs = bsNew(
        { side: "L", pred: "I", v: makeVer(p.major, p.minor, p.patch, p.pre, []) },
        { side: "U", pred: "E", v: zeroPre(p.major, p.minor + 1n, 0n) },
      );
    } else if (p.major !== null && p.minor !== null && p.patch === null) {
      bs = bsNew(
        { side: "L", pred: "I", v: makeVer(p.major, p.minor, 0n, hasGt ? p.pre : [], []) },
        { side: "U", pred: "E", v: zeroPre(p.major, p.minor + 1n, 0n) },
      );
    } else {
      throw new Error("upstream Rust would panic on tilde wildcard");
    }
    return { bound: bs, next: p.next };
  }

  function tryCaret(buf, start) {
    if (start >= buf.length || buf[start] !== 94) return null;
    const pos = skipHws(buf, start + 1);
    const p = parsePartialVersion(buf, pos);
    if (!p || !isTokenEnd(buf, p.next)) return null;
    let bs = null;
    if (p.major === 0n && p.minor === null && p.patch === null) {
      bs = bsNew(LB_UNB, { side: "U", pred: "E", v: zeroPre(1n, 0n, 0n) });
    } else if (p.major === 0n && p.minor !== null && p.patch === null) {
      bs = bsNew(
        { side: "L", pred: "I", v: makeVer(0n, p.minor, 0n) },
        { side: "U", pred: "E", v: zeroPre(0n, p.minor + 1n, 0n) },
      );
    } else if (p.major !== null && p.minor === null && p.patch === null) {
      bs = bsNew(
        { side: "L", pred: "I", v: makeVer(p.major, 0n, 0n) },
        { side: "U", pred: "E", v: zeroPre(p.major + 1n, 0n, 0n) },
      );
    } else if (p.major !== null && p.minor !== null && p.patch === null) {
      bs = bsNew(
        { side: "L", pred: "I", v: makeVer(p.major, p.minor, 0n) },
        { side: "U", pred: "E", v: zeroPre(p.major + 1n, 0n, 0n) },
      );
    } else if (p.major !== null && p.minor !== null && p.patch !== null) {
      let uv;
      if (p.major === 0n && p.minor === 0n) uv = zeroPre(0n, 0n, p.patch + 1n);
      else if (p.major === 0n) uv = zeroPre(0n, p.minor + 1n, 0n);
      else uv = zeroPre(p.major + 1n, 0n, 0n);
      bs = bsNew(
        { side: "L", pred: "I", v: makeVer(p.major, p.minor, p.patch, p.pre, []) },
        { side: "U", pred: "E", v: uv },
      );
    } else {
      bs = null;
    }
    return { bound: bs, next: p.next };
  }

  function parseSimple(buf, pos) {
    const r =
      tryHyphen(buf, pos) ||
      tryPrimitive(buf, pos) ||
      tryPartial(buf, pos) ||
      tryTilde(buf, pos) ||
      tryCaret(buf, pos);
    if (r) return r;
    let p = pos;
    while (!isTokenEnd(buf, p)) p++;
    return { bound: null, next: p };
  }

  function parseRange(str) {
    const buf = Buffer.from(str, "utf8");
    let pos = 0;
    const all = [];
    while (true) {
      const acc = [];
      const pushBs = (bs) => {
        if (!bs) return;
        if (acc.length > 0) {
          const last = acc.pop();
          const merged = bsIntersect(last, bs);
          if (merged) acc.push(merged);
          else { acc.push(last); acc.push(bs); }
        } else {
          acc.push(bs);
        }
      };
      const sp0 = parseSimple(buf, pos);
      pos = sp0.next;
      pushBs(sp0.bound);
      while (pos < buf.length && isHws(buf[pos])) {
        pos = skipHws(buf, pos);
        const sp = parseSimple(buf, pos);
        pos = sp.next;
        pushBs(sp.bound);
      }
      for (const b of acc) all.push(b);
      if (pos + 1 < buf.length && buf[pos] === 124 && buf[pos + 1] === 124) {
        pos = skipHws(buf, pos + 2);
      } else {
        break;
      }
    }
    return all.length ? all : null;
  }

  function rangeSatisfies(r, v) { return r.some((bs) => bsSatisfies(bs, v)); }
  function rangeAllowsAll(r, o) {
    for (const a of r) for (const b of o) if (bsAllowsAll(a, b)) return true;
    return false;
  }
  function rangeAllowsAny(r, o) {
    for (const a of r) for (const b of o) if (bsAllowsAny(a, b)) return true;
    return false;
  }
  function rangeIntersect(r, o) {
    const out = [];
    for (const a of r) for (const b of o) {
      const m = bsIntersect(a, b);
      if (m) out.push(m);
    }
    return out.length ? out : null;
  }
  function rangeDifference(r, o) {
    const out = [];
    for (const a of r) for (const b of o) {
      const d = bsDifference(a, b);
      if (d) out.push(...d);
    }
    return out.length ? out : null;
  }
  function rangeFmt(r) { return r.map(fmtBs).join("||"); }
  function rangeMinVersion(r) {
    if (mode === "rust") {
      let minB = r[0].lower;
      for (let i = 1; i < r.length; i++) {
        if (cmpBound(r[i].lower, minB) < 0) minB = r[i].lower;
      }
      if (minB.pred === "I") return minB.v;
      if (minB.pred === "E") {
        const v = {
          major: minB.v.major,
          minor: minB.v.minor,
          patch: minB.v.patch,
          pre: [...minB.v.pre],
          build: [...minB.v.build],
        };
        if (v.pre.length > 0) v.pre.push({ kind: "num", val: 0n });
        else v.patch += 1n;
        return v;
      }
      const z = makeVer(0n, 0n, 0n);
      if (rangeSatisfies(r, z)) return z;
      const z0 = makeVer(0n, 0n, 0n, [{ kind: "num", val: 0n }]);
      if (rangeSatisfies(r, z0)) return z0;
      return null;
    } else {
      let best = null;
      for (const bs of r) {
        let cand = null;
        if (bs.lower.pred === "I") {
          if (bsSatisfies(bs, bs.lower.v)) cand = bs.lower.v;
        } else if (bs.lower.pred === "E") {
          const v = {
            major: bs.lower.v.major,
            minor: bs.lower.v.minor,
            patch: bs.lower.v.patch,
            pre: [...bs.lower.v.pre],
            build: [...bs.lower.v.build],
          };
          if (v.pre.length > 0) v.pre.push({ kind: "num", val: 0n });
          else v.patch += 1n;
          if (bsSatisfies(bs, v)) cand = v;
        } else {
          const z = makeVer(0n, 0n, 0n);
          if (bsSatisfies(bs, z)) cand = z;
          else {
            const z0 = makeVer(0n, 0n, 0n, [{ kind: "num", val: 0n }]);
            if (bsSatisfies(bs, z0)) cand = z0;
          }
        }
        if (cand && (!best || cmpVersion(cand, best) < 0)) best = cand;
      }
      return best;
    }
  }

  return {
    parseRange,
    rangeSatisfies,
    rangeAllowsAll,
    rangeAllowsAny,
    rangeIntersect,
    rangeDifference,
    rangeFmt,
    rangeMinVersion,
  };
}

function runOracle(buf, mode) {
  const eng = makeEngine(mode);
  if (buf.length < 12 || buf.subarray(0, 4).toString("ascii") !== "NSVR") {
    throw new Error("bad magic");
  }
  const numRanges = buf.readUInt32LE(4);
  const numVers = buf.readUInt32LE(8);
  let pos = 12;
  let h = mix(mix(FNV_OFFSET, BigInt(numRanges)), BigInt(numVers));

  // Phase 1: Versions
  const versions = [];
  for (let i = 0; i < numVers; i++) {
    const len = buf.readUInt16LE(pos); pos += 2;
    const raw = buf.subarray(pos, pos + len).toString("utf8"); pos += len;
    const v = parseVersion(raw);
    if (v) {
      h = mix(h, 1n);
      h = mix(h, v.major);
      h = mix(h, v.minor);
      h = mix(h, v.patch);
      h = mix(h, v.pre.length > 0 ? 1n : 0n);
      h = foldStr(h, fmtVersion(v));
      versions.push(v);
    } else {
      h = mix(h, 0n);
    }
  }
  const V = versions.length;
  for (let i = 0; i < V; i++) {
    const c1 = cmpVersion(versions[i], versions[(i + 1) % V]) + 1;
    const c2 = cmpVersion(versions[i], versions[(i * 7 + 13) % V]) + 1;
    h = mix(h, BigInt(c1));
    h = mix(h, BigInt(c2));
  }

  // Phase 2: Ranges + min_version
  const ranges = [];
  for (let i = 0; i < numRanges; i++) {
    const len = buf.readUInt16LE(pos); pos += 2;
    const raw = buf.subarray(pos, pos + len).toString("utf8"); pos += len;
    const r = eng.parseRange(raw);
    if (r) {
      h = mix(h, 1n);
      h = foldStr(h, eng.rangeFmt(r));
      const mv = eng.rangeMinVersion(r);
      if (mv) {
        h = mix(h, 1n);
        h = mix(h, mv.major);
        h = mix(h, mv.minor);
        h = mix(h, mv.patch);
        h = foldStr(h, fmtVersion(mv));
      } else {
        h = mix(h, 0n);
      }
      ranges.push(r);
    } else {
      h = mix(h, 0n);
    }
  }
  if (pos !== buf.length) throw new Error(`trailing bytes: ${pos} != ${buf.length}`);

  const R = ranges.length;

  // Phase 3: satisfies matrix + max_satisfying
  let totalSat = 0n;
  for (let ri = 0; ri < R; ri++) {
    let count = 0n;
    let mask = FNV_OFFSET;
    let bestIdx = -1;
    for (let vi = 0; vi < V; vi++) {
      if (eng.rangeSatisfies(ranges[ri], versions[vi])) {
        count += 1n;
        mask = mix(mask, BigInt(vi));
        if (bestIdx === -1 || cmpVersion(versions[vi], versions[bestIdx]) > 0) {
          bestIdx = vi;
        }
      }
    }
    h = mix(h, count);
    h = mix(h, mask);
    if (bestIdx >= 0) {
      h = mix(h, 1n);
      h = mix(h, versions[bestIdx].major);
      h = mix(h, versions[bestIdx].minor);
      h = mix(h, versions[bestIdx].patch);
      h = foldStr(h, fmtVersion(versions[bestIdx]));
    } else {
      h = mix(h, 0n);
    }
    totalSat += count;
  }
  h = mix(h, totalSat);

  // Phase 4: Range algebra (allows_any, allows_all, intersect, difference)
  let anyHits = 0n;
  let allHits = 0n;
  let interHits = 0n;
  let diffHits = 0n;
  for (let ri = 0; ri < R; ri++) {
    for (let k = 0; k < 8; k++) {
      const rj = (ri * 13 + k * 37 + 1) % R;
      const any = eng.rangeAllowsAny(ranges[ri], ranges[rj]);
      const all = eng.rangeAllowsAll(ranges[ri], ranges[rj]);
      if (any) anyHits += 1n;
      if (all) allHits += 1n;
      h = mix(h, any ? 1n : 0n);
      h = mix(h, all ? 1n : 0n);

      const inter = eng.rangeIntersect(ranges[ri], ranges[rj]);
      if (inter) {
        interHits += 1n;
        h = mix(h, 1n);
        h = foldStr(h, eng.rangeFmt(inter));
        const probe = versions[(ri + rj) % V];
        h = mix(h, eng.rangeSatisfies(inter, probe) ? 1n : 0n);
      } else {
        h = mix(h, 0n);
      }

      if (k === 0) {
        const diff = eng.rangeDifference(ranges[ri], ranges[rj]);
        if (diff) {
          diffHits += 1n;
          h = mix(h, 1n);
          h = foldStr(h, eng.rangeFmt(diff));
        } else {
          h = mix(h, 0n);
        }
      }
    }
  }
  h = mix(h, anyHits);
  h = mix(h, allHits);
  h = mix(h, interHits);
  h = mix(h, diffHits);

  // Phase 5: Sort valid versions & verify monotonicity
  const sorted = [...versions].sort(cmpVersion);
  for (let i = 0; i < sorted.length; i++) {
    h = mix(h, sorted[i].major);
    h = mix(h, sorted[i].minor);
    h = mix(h, sorted[i].patch);
    h = mix(h, sorted[i].pre.length > 0 ? 1n : 0n);
    if (i > 0) {
      const c = cmpVersion(sorted[i - 1], sorted[i]);
      if (c > 0) throw new Error("sort not monotonic");
      h = mix(h, BigInt(c + 1));
    }
  }

  return {
    checksum: h,
    validVersions: V,
    validRanges: R,
    totalSat: Number(totalSat),
    anyHits: Number(anyHits),
    allHits: Number(allHits),
    interHits: Number(interHits),
    diffHits: Number(diffHits),
  };
}

// ---------------------------------------------------------------------------
// 3. Serialize fixture.bin & verify bit-exact parity across BOTH oracles
// ---------------------------------------------------------------------------

const { ranges, versions } = generateDataset();

const chunks = [];
const hdr = Buffer.alloc(12);
hdr.write("NSVR", 0, "ascii");
hdr.writeUInt32LE(ranges.length, 4);
hdr.writeUInt32LE(versions.length, 8);
chunks.push(hdr);

for (const v of versions) {
  const b = Buffer.from(v, "utf8");
  const l = Buffer.alloc(2);
  l.writeUInt16LE(b.length, 0);
  chunks.push(l, b);
}
for (const r of ranges) {
  const b = Buffer.from(r, "utf8");
  const l = Buffer.alloc(2);
  l.writeUInt16LE(b.length, 0);
  chunks.push(l, b);
}

const fixture = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, fixture);

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const resRust = runOracle(fixture, "rust");
const resBlood = runOracle(fixture, "blood");

if (resRust.checksum !== resBlood.checksum) {
  throw new Error(
    `ORACLE DIVERGENCE! rust=${resRust.checksum.toString(16)} blood=${resBlood.checksum.toString(16)}`
  );
}

console.log(`fixture.bin written: ${fixture.length} bytes`);
console.log(`SHA-256:             ${sha256}`);
console.log(`Ranges:              ${ranges.length} (${resRust.validRanges} valid, ${ranges.length - resRust.validRanges} invalid)`);
console.log(`Versions:            ${versions.length} (${resRust.validVersions} valid, ${versions.length - resRust.validVersions} invalid)`);
console.log(`Satisfies matrix:    ${resRust.validRanges * resRust.validVersions} checks, ${resRust.totalSat} matches`);
console.log(`Range algebra:       any=${resRust.anyHits}, all=${resRust.allHits}, intersect=${resRust.interHits}, diff=${resRust.diffHits}`);
console.log(`Oracle Rust  2.2.0:  0x${resRust.checksum.toString(16).padStart(16, "0")} (${resRust.checksum})`);
console.log(`Oracle Blood 0.1.0:  0x${resBlood.checksum.toString(16).padStart(16, "0")} (${resBlood.checksum})`);
console.log(`ORACLE PARITY:       100% BIT-IDENTICAL`);
