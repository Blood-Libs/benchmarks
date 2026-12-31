#!/usr/bin/env node
// Deterministic fixture generator for 54-phf benchmark (Minimal Perfect Hash CHD build + O(1) lookups).
// Emits binary container "PHFB" with:
//   - 1,200 strictly distinct ASCII keys (6..32 bytes: REST endpoints, HTTP headers, compiler/VM
//     symbols, and telemetry/config keys), each paired with a deterministic non-trivial u64 value_id.
//   - 4,000 interleaved lookup queries (2,800 exact hits covering all 1,200 keys + hot-key repeats,
//     and 1,200 near-miss / case-flipped / unknown misses).
//
// Zero Math.random(), zero timestamps: byte-for-byte deterministic.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const NUM_KEYS = 1200;
const NUM_HITS = 2800;
const NUM_MISSES = 1200;
const NUM_QUERIES = NUM_HITS + NUM_MISSES;

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;
const MISS_SENTINEL = 0x00000000ffffffffn;

function mix64(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

// Deterministic 32-bit PRNG (Mulberry32).
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function pad3(n) {
  return String(n).padStart(3, "0");
}

function generateKeys() {
  const keys = [];
  const seen = new Set();
  const add = (k) => {
    if (k.length < 6 || k.length > 32) {
      throw new Error(`key length out of [6..32]: ${JSON.stringify(k)} (${k.length})`);
    }
    if (seen.has(k)) {
      throw new Error(`duplicate key generated: ${JSON.stringify(k)}`);
    }
    seen.add(k);
    keys.push(k);
  };

  // 1. 300 REST/HTTP API endpoints (10..32 bytes)
  const versions = ["v1", "v2", "v3", "api", "edge"];
  const resources = [
    "orders", "users", "tokens", "ledger", "shards", "events",
    "queues", "alerts", "metrics", "caches", "routes", "builds",
  ];
  const actions = ["list", "get", "create", "update", "purge"];
  for (const v of versions) {
    for (const r of resources) {
      for (const a of actions) {
        add(`/${v}/${r}/${a}`);
      }
    }
  }
  // 5 * 12 * 5 = 300

  // 2. 300 HTTP headers & protocol tokens (6..32 bytes)
  const hdrBase = [
    "Accept", "Accept-Charset", "Accept-Encoding", "Accept-Language",
    "Accept-Ranges", "Authorization", "Cache-Control", "Connection",
    "Content-Disposition", "Content-Encoding", "Content-Language",
    "Content-Length", "Content-Location", "Content-Range",
    "Content-Security-Policy", "Content-Type", "Cookie", "Expect",
    "Forwarded", "If-Match", "If-Modified-Since", "If-None-Match",
    "If-Range", "If-Unmodified-Since", "Keep-Alive", "Last-Modified",
    "Location", "Max-Forwards", "Origin", "Pragma", "Prefer",
    "Proxy-Authenticate", "Proxy-Authorization", "Referer",
    "Retry-After", "Server", "Set-Cookie", "Strict-Transport-Security",
    "Trailer", "Transfer-Encoding", "Upgrade", "User-Agent",
    "Warning", "WWW-Authenticate", "X-Content-Type-Options",
    "X-Correlation-Id", "X-Forwarded-For", "X-Forwarded-Host",
    "X-Forwarded-Proto", "X-Frame-Options", "X-RateLimit-Limit",
    "X-RateLimit-Remaining", "X-RateLimit-Reset", "X-Request-Id",
    "X-Trace-Parent", "X-Trace-State", "X-Edge-Pop", "X-Edge-Region",
    "X-Edge-Cache", "X-Edge-Origin",
  ]; // 60 headers
  for (const h of hdrBase) add(h);
  const hdrPrefixes = ["X-Svc", "X-App", "X-Node", "X-Pool", "X-Auth", "X-Mesh"];
  const hdrFields = ["Shard", "Quota", "Lease", "Retry", "Scope", "Nonce", "Epoch", "Stage"];
  for (const p of hdrPrefixes) {
    for (const f of hdrFields) {
      for (let idx = 1; idx <= 5; idx++) {
        add(`${p}-${f}-${pad2(idx)}`);
      }
    }
  }
  // 60 + 6 * 8 * 5 = 300 (total 600)

  // 3. 300 compiler / runtime symbols & opcodes (6..32 bytes)
  const symMods = ["lex", "ast", "hir", "mir", "bir", "vm", "jit", "gc", "rt", "abi"];
  const symVerbs = ["parse", "lower", "check", "emit", "fold", "opt"];
  const symNouns = ["expr", "stmt", "type", "block", "call"];
  for (const m of symMods) {
    for (const v of symVerbs) {
      for (const n of symNouns) {
        add(`${m}_${v}_${n}`);
      }
    }
  }
  // 10 * 6 * 5 = 300 (total 900)

  // 4. 300 telemetry & configuration keys (6..32 bytes)
  const cfgSubsys = ["net", "cpu", "mem", "disk", "db", "rpc", "tls", "dns", "log", "bus"];
  const cfgGroups = ["rx", "tx", "pool", "wait", "err", "lat"];
  const cfgUnits = ["count", "bytes", "ms", "p99", "rate"];
  for (const s of cfgSubsys) {
    for (const g of cfgGroups) {
      for (const u of cfgUnits) {
        add(`${s}.${g}.${u}`);
      }
    }
  }
  // 10 * 6 * 5 = 300 (total 1200)

  if (keys.length !== NUM_KEYS) {
    throw new Error(`expected ${NUM_KEYS} keys, got ${keys.length}`);
  }
  return keys;
}

function makeValueId(index) {
  const i = BigInt(index);
  const tag = BigInt((index ^ 0x5a) & 0xff);
  const v = (0x10000000n + i * 7919n + (tag << 16n)) & MASK64;
  if (v === MISS_SENTINEL) {
    throw new Error(`value_id collided with MISS_SENTINEL at index ${index}`);
  }
  return v;
}

function generateMisses(keys, keySet, rng) {
  const misses = [];
  const pushMiss = (candidate) => {
    if (keySet.has(candidate)) {
      throw new Error(`miss candidate accidentally exists in keySet: ${candidate}`);
    }
    misses.push(candidate);
  };

  // 300 near-miss 1-char suffix mutations of existing keys
  for (let i = 0; i < 300; i++) {
    const base = keys[(i * 4) % keys.length];
    const last = base.charCodeAt(base.length - 1);
    const flipped = String.fromCharCode(last === 0x7a ? 0x79 : last + 1);
    const cand = base.slice(0, -1) + flipped;
    pushMiss(keySet.has(cand) ? `${base}_x` : cand);
  }

  // 300 case-flipped or length-shifted variants
  for (let i = 0; i < 300; i++) {
    const base = keys[(i * 4 + 1) % keys.length];
    const upper = base.toUpperCase();
    const cand = !keySet.has(upper) && upper !== base ? upper : `${base}-miss`;
    pushMiss(cand);
  }

  // 300 unknown REST endpoints / headers
  for (let i = 0; i < 300; i++) {
    const cand = i % 2 === 0
      ? `/v9/unknown_${pad3(i)}/noop`
      : `X-Missing-Header-${pad3(i)}`;
    pushMiss(cand);
  }

  // 300 unknown symbols / telemetry keys (same length distribution 8..28 bytes)
  for (let i = 0; i < 300; i++) {
    const r = Math.floor(rng() * 1000);
    const cand = i % 2 === 0
      ? `unk_op_${pad3(i)}_${pad3(r)}`
      : `ghost.metric_${pad3(i)}.p95`;
    pushMiss(cand);
  }

  if (misses.length !== NUM_MISSES) {
    throw new Error(`expected ${NUM_MISSES} misses, got ${misses.length}`);
  }
  return misses;
}

const rng = makeRng(0x54504846);
const keys = generateKeys();
const keyMap = new Map();
const values = [];
for (let i = 0; i < keys.length; i++) {
  const val = makeValueId(i);
  values.push(val);
  keyMap.set(keys[i], val);
}

// 2,800 hits: all 1,200 keys once + 1,600 skewed hot-key repeats
const queries = [];
for (let i = 0; i < keys.length; i++) {
  queries.push(keys[i]);
}
for (let i = 0; i < NUM_HITS - keys.length; i++) {
  const u = rng();
  const idx = Math.floor(u * u * keys.length);
  queries.push(keys[idx]);
}

// 1,200 misses
const misses = generateMisses(keys, keyMap, rng);
for (const m of misses) {
  queries.push(m);
}

if (queries.length !== NUM_QUERIES) {
  throw new Error(`expected ${NUM_QUERIES} queries, got ${queries.length}`);
}

// Deterministic Fisher-Yates shuffle to interleave hits & misses
for (let i = queries.length - 1; i > 0; i--) {
  const j = Math.floor(rng() * (i + 1));
  const tmp = queries[i];
  queries[i] = queries[j];
  queries[j] = tmp;
}

// Compute independent FNV-1a 64-bit oracle checksum + verify hit/miss counts
let oracleH = mix64(mix64(FNV_OFFSET, BigInt(NUM_KEYS)), BigInt(NUM_QUERIES));
let hitCount = 0;
let missCount = 0;
for (const q of queries) {
  const found = keyMap.get(q);
  if (found !== undefined) {
    hitCount++;
    oracleH = mix64(oracleH, found);
  } else {
    missCount++;
    oracleH = mix64(oracleH, MISS_SENTINEL);
  }
}
oracleH = mix64(oracleH, BigInt(hitCount));

if (hitCount !== NUM_HITS || missCount !== NUM_MISSES) {
  throw new Error(`query split mismatch: hits=${hitCount} misses=${missCount}`);
}

// Serialize binary container "PHFB"
const chunks = [];
const hdr = Buffer.alloc(12);
hdr.write("PHFB", 0, "ascii");
hdr.writeUInt32LE(NUM_KEYS, 4);
hdr.writeUInt32LE(NUM_QUERIES, 8);
chunks.push(hdr);

for (let i = 0; i < keys.length; i++) {
  const kb = Buffer.from(keys[i], "utf8");
  const rec = Buffer.alloc(2 + kb.length + 8);
  rec.writeUInt16LE(kb.length, 0);
  kb.copy(rec, 2);
  rec.writeBigUInt64LE(values[i], 2 + kb.length);
  chunks.push(rec);
}

for (let i = 0; i < queries.length; i++) {
  const qb = Buffer.from(queries[i], "utf8");
  const rec = Buffer.alloc(2 + qb.length);
  rec.writeUInt16LE(qb.length, 0);
  qb.copy(rec, 2);
  chunks.push(rec);
}

const payload = Buffer.concat(chunks);
const sha = createHash("sha256").update(payload).digest("hex");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);

console.log(
  `wrote ${outPath}: ${payload.length} bytes (keys=${NUM_KEYS}, queries=${NUM_QUERIES} [hits=${hitCount}, misses=${missCount}])`
);
console.log(`sha256=${sha}`);
console.log(`oracle_checksum=0x${oracleH.toString(16).padStart(16, "0")} (${oracleH.toString()})`);
