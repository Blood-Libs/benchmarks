#!/usr/bin/env node
// Deterministic binary event-trace fixture generator for 29-crdt benchmark
// (4-replica VClock, PNCounter, MVReg<u64>, and Orswot<u64> distributed gossip simulation).
// Format: 4-byte fixed records [op_tag: u8, replica_a: u8, arg_b: u8, arg_c: u8]
//   op 0: VClock inc(replica_a)
//   op 1: VClock merge(replica_a <- arg_b)
//   op 2: VClock partial_cmp(replica_a, arg_b)
//   op 3: PNCounter inc(replica_a, arg_b + 1)
//   op 4: PNCounter dec(replica_a, arg_b + 1)
//   op 5: PNCounter merge(replica_a <- arg_b)
//   op 6: MVReg write(replica_a, (arg_b << 8) | arg_c)
//   op 7: MVReg merge(replica_a <- arg_b)
//   op 8: Orswot add(replica_a, arg_b)
//   op 9: Orswot rm(replica_a, arg_b)
//   op 10: Orswot merge(replica_a <- arg_b)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

const rng = makeRng(0xc2d7_2901);
const recs = [];
function push(op, a, b, c) {
  recs.push(op & 0xff, a & 0xff, b & 0xff, c & 0xff);
}

// Phase 1: VClock — 400 ops (increments, partition merges, partial_cmp checks)
for (let i = 0; i < 400; i++) {
  const r = rng();
  const a = r & 3;
  const b = (r >>> 2) & 3;
  const mod = i % 8;
  if (mod < 4) {
    push(0, a, 0, 0);
  } else if (mod < 6) {
    push(2, a, (a + 1 + (b % 3)) & 3, 0);
  } else {
    push(1, a, (a + 1 + (b % 3)) & 3, 0);
  }
}

// Phase 2: PNCounter — 500 ops (inc/dec/gossip merges)
for (let i = 0; i < 500; i++) {
  const r = rng();
  const a = r & 3;
  const b = (r >>> 2) & 3;
  const step = (r >>> 8) & 31; // 1..32
  const mod = i % 10;
  if (mod < 5) {
    push(3, a, step, 0);
  } else if (mod < 8) {
    push(4, a, step, 0);
  } else {
    push(5, a, (a + 1 + (b % 3)) & 3, 0);
  }
}

// Phase 3: MVReg<u64> — 320 ops (concurrent writes creating siblings + causal overwrites + merges)
for (let i = 0; i < 320; i++) {
  const r = rng();
  const a = r & 3;
  const b = (r >>> 2) & 3;
  if (i % 5 === 4) {
    push(7, a, (a + 1 + (b % 3)) & 3, 0);
  } else {
    push(6, a, (r >>> 8) & 0xff, (r >>> 16) & 0xff);
  }
}

// Phase 4: Orswot<u64> — 1,000 ops (concurrent adds/removes on 96-key domain + partition merges)
for (let i = 0; i < 1000; i++) {
  const r = rng();
  const a = r & 3;
  const b = (r >>> 2) & 3;
  const key = (r >>> 8) % 96;
  const mod = i % 12;
  if (mod < 6) {
    push(8, a, key, 0);
  } else if (mod < 10) {
    push(9, a, key, 0);
  } else {
    push(10, a, (a + 1 + (b % 3)) & 3, 0);
  }
}

const buf = Buffer.from(recs);
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, buf);
console.log(`wrote ${outPath}: ${buf.length} bytes (${buf.length / 4} CRDT operations across 4 replicas)`);
