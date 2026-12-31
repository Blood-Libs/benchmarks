#!/usr/bin/env node
// Deterministic binary fixture generator for 47-raft benchmark (3-node Raft cluster replication).
// Binary format:
//   [u32 LE count = 60]
//   repeat count times:
//     [u16 LE payload_len (24..=96)]
//     [payload_len bytes: realistic KV/WAL state-machine command payload]
//
// Zero Math.random(), zero wall-clock timestamps — 100% deterministic SHA-256.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const NUM_PROPOSALS = 60;

// Deterministic SplitMix64 PRNG (BigInt) for reproducible command payloads
let state = 0x52414654_5f42454en; // "RAFT_BEN"
function nextU64() {
  state = (state + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = state;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}

const OPS = ["PUT", "CAS", "DEL", "INC", "SET", "ADD"];
const NAMESPACES = ["accounts", "orders", "leases", "sessions", "locks", "shards"];

const proposals = [];
for (let i = 0; i < NUM_PROPOSALS; i++) {
  const op = OPS[i % OPS.length];
  const ns = NAMESPACES[(i * 5 + 1) % NAMESPACES.length];
  // Vary payload length deterministically across 24..=96 bytes
  const targetLen = 24 + ((i * 19 + Number(nextU64() & 0x1fn)) % 73);
  const header = `${op} /${ns}/k${String(i).padStart(4, "0")} v=`;
  const buf = Buffer.alloc(targetLen);
  const hdrBytes = Buffer.from(header, "utf8");
  const copyLen = Math.min(hdrBytes.length, targetLen);
  hdrBytes.copy(buf, 0, 0, copyLen);
  let pos = copyLen;
  while (pos < targetLen) {
    const r = nextU64();
    // Printable ASCII value bytes [0x30..0x7a] for clean realistic KV command frames
    buf[pos++] = 0x30 + Number(r % 74n);
  }
  proposals.push(buf);
}

const totalBytes = 4 + proposals.reduce((acc, p) => acc + 2 + p.length, 0);
const out = Buffer.alloc(totalBytes);
let off = 0;
out.writeUInt32LE(proposals.length, off);
off += 4;
for (const p of proposals) {
  out.writeUInt16LE(p.length, off);
  off += 2;
  p.copy(out, off);
  off += p.length;
}

const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, out);
const minLen = Math.min(...proposals.map((p) => p.length));
const maxLen = Math.max(...proposals.map((p) => p.length));
console.log(
  `wrote ${outPath}: ${out.length} bytes (${proposals.length} proposals, len ${minLen}..=${maxLen} B)`
);
