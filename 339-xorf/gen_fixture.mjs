#!/usr/bin/env node
// Deterministic binary fixture generator for `_bench/339-xorf` (Blood `xorf` vs Rust `xorf 0.13.0`).
// Zero Math.random(), zero timestamps — 100% reproducible SHA-256 across runs.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const MASK64 = (1n << 64n) - 1n;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;

function splitmix64(state) {
  state = (state + 0x9e3779b97f4a7c15n) & MASK64;
  let z = state;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return [state, z ^ (z >> 31n)];
}

const N_SMALL = 4096;
const N_MED = 16384;
const N_LARGE = 32768;
const N_ABSENT = 32768;
const PROBE_ROUNDS = 2;

function generateUniqueKeys(count, initState, excludeSet) {
  const keys = new BigUint64Array(count);
  const seen = new Set();
  let state = initState;
  let i = 0;
  while (i < count) {
    let val;
    [state, val] = splitmix64(state);
    if (seen.has(val) || (excludeSet && excludeSet.has(val))) {
      continue;
    }
    seen.add(val);
    keys[i++] = val;
  }
  return { keys, seen };
}

const { keys, seen: presentSet } = generateUniqueKeys(N_LARGE, 0x3390_0001_2026_0001n, null);
const { keys: absent } = generateUniqueKeys(N_ABSENT, 0x3390_0002_2026_9999n, presentSet);

// Sanity-check uniqueness and disjointness
if (presentSet.size !== N_LARGE) {
  throw new Error(`expected ${N_LARGE} unique present keys, got ${presentSet.size}`);
}
for (let i = 0; i < N_ABSENT; i++) {
  if (presentSet.has(absent[i])) {
    throw new Error(`absent key at ${i} collided with present keys`);
  }
}

const headerBytes = 24;
const totalBytes = headerBytes + (N_LARGE + N_ABSENT) * 8;
const buf = Buffer.alloc(totalBytes);

// Magic "XRFB"
buf[0] = 0x58; // 'X'
buf[1] = 0x52; // 'R'
buf[2] = 0x46; // 'F'
buf[3] = 0x42; // 'B'
buf.writeUInt32LE(N_SMALL, 4);
buf.writeUInt32LE(N_MED, 8);
buf.writeUInt32LE(N_LARGE, 12);
buf.writeUInt32LE(N_ABSENT, 16);
buf.writeUInt32LE(PROBE_ROUNDS, 20);

let off = headerBytes;
for (let i = 0; i < N_LARGE; i++) {
  buf.writeBigUInt64LE(keys[i], off);
  off += 8;
}
for (let i = 0; i < N_ABSENT; i++) {
  buf.writeBigUInt64LE(absent[i], off);
  off += 8;
}

fs.writeFileSync(OUT_PATH, buf);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");

// Quick deterministic smoke-vector FNV-1a verification for small in-memory test
function fnvMix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}
let keySummary = FNV_OFFSET;
for (let i = 0; i < N_LARGE; i++) keySummary = fnvMix(keySummary, keys[i]);
console.log(
  `generated ${OUT_PATH}: ${buf.length} bytes, sha256=${sha256}, keys_fnv=0x${keySummary.toString(16)}`
);
