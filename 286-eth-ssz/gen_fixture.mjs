#!/usr/bin/env node
// Deterministic fixture generator and independent Ethereum Consensus SSZ + SHA-256
// Merkleization oracle for the 286-eth-ssz benchmark pair (Blood eth_ssz vs Rust ssz_rs 0.9.0).
//
// Produces `fixture.bin` (~180-240 KiB, 400 complete mixed fixed+variable SSZ
// `ConsensusBundle` containers) and verifies deterministic generation + prints
// the exact FNV-1a 64-bit parity checksum.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG (fixed seed, zero external entropy)
// ---------------------------------------------------------------------------

function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function nextU64(rng) {
  const lo = BigInt(rng());
  const hi = BigInt(rng());
  return (hi << 32n) | lo;
}

function nextBytes(rng, len) {
  const out = Buffer.alloc(len);
  let i = 0;
  while (i + 4 <= len) {
    out.writeUInt32LE(rng(), i);
    i += 4;
  }
  while (i < len) {
    out[i] = rng() & 0xff;
    i += 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Independent Ethereum Consensus SSZ Encoder & SHA-256 Merkleization Oracle
// ---------------------------------------------------------------------------

function sha256Pair(left, right) {
  const h = createHash("sha256");
  h.update(left);
  h.update(right);
  return h.digest();
}

const ZERO_HASHES = [Buffer.alloc(32, 0)];
for (let d = 1; d < 64; d++) {
  ZERO_HASHES.push(sha256Pair(ZERO_HASHES[d - 1], ZERO_HASHES[d - 1]));
}

function u64Chunk(v) {
  const b = Buffer.alloc(32, 0);
  b.writeBigUInt64LE(BigInt(v), 0);
  return b;
}

function boolChunk(v) {
  const b = Buffer.alloc(32, 0);
  b[0] = v ? 1 : 0;
  return b;
}

function nextPow2(n) {
  if (n <= 1) return 1;
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

function merkleize(chunks, limit = null) {
  const count = chunks.length;
  const lim = limit === null ? count : limit;
  if (count > lim) throw new Error(`chunk count ${count} exceeds limit ${lim}`);
  const leaves = nextPow2(lim);
  const depth = leaves <= 1 ? 0 : Math.round(Math.log2(leaves));
  if (count === 0) return ZERO_HASHES[depth];
  let layer = chunks.slice();
  while (layer.length < leaves) layer.push(ZERO_HASHES[0]);
  while (layer.length > 1) {
    const next = [];
    for (let i = 0; i < layer.length; i += 2) {
      next.push(sha256Pair(layer[i], layer[i + 1]));
    }
    layer = next;
  }
  return layer[0];
}

function packBytes(buf) {
  const chunks = [];
  for (let i = 0; i < buf.length; i += 32) {
    const c = Buffer.alloc(32, 0);
    buf.copy(c, 0, i, Math.min(buf.length, i + 32));
    chunks.push(c);
  }
  return chunks;
}

function mixInLength(root, length) {
  return sha256Pair(root, u64Chunk(length));
}

// --- SSZ Type Encoders & HashTreeRoot ---

function encodeCheckpoint(cp) {
  const b = Buffer.alloc(40);
  b.writeBigUInt64LE(cp.epoch, 0);
  cp.root.copy(b, 8);
  return b;
}

function htrCheckpoint(cp) {
  return merkleize([u64Chunk(cp.epoch), cp.root]);
}

function encodeBeaconBlockHeader(h) {
  const b = Buffer.alloc(112);
  b.writeBigUInt64LE(h.slot, 0);
  b.writeBigUInt64LE(h.proposer_index, 8);
  h.parent_root.copy(b, 16);
  h.state_root.copy(b, 48);
  h.body_root.copy(b, 80);
  return b;
}

function htrBeaconBlockHeader(h) {
  return merkleize([
    u64Chunk(h.slot),
    u64Chunk(h.proposer_index),
    h.parent_root,
    h.state_root,
    h.body_root,
  ]);
}

function encodeAttestationData(ad) {
  const b = Buffer.alloc(128);
  b.writeBigUInt64LE(ad.slot, 0);
  b.writeBigUInt64LE(ad.index, 8);
  ad.beacon_block_root.copy(b, 16);
  encodeCheckpoint(ad.source).copy(b, 48);
  encodeCheckpoint(ad.target).copy(b, 88);
  return b;
}

function htrAttestationData(ad) {
  return merkleize([
    u64Chunk(ad.slot),
    u64Chunk(ad.index),
    ad.beacon_block_root,
    htrCheckpoint(ad.source),
    htrCheckpoint(ad.target),
  ]);
}

function encodeBitlist(bits) {
  const bitLen = bits.length;
  const byteLen = (bitLen >> 3) + 1;
  const out = Buffer.alloc(byteLen, 0);
  for (let i = 0; i < bitLen; i++) {
    if (bits[i]) out[i >> 3] |= 1 << (i & 7);
  }
  // Sentinel terminating bit at position `bitLen`
  out[bitLen >> 3] |= 1 << (bitLen & 7);
  return out;
}

function htrBitlist(bits, maxBits) {
  const bitLen = bits.length;
  const dataBytes = Buffer.alloc(Math.ceil(bitLen / 8), 0);
  for (let i = 0; i < bitLen; i++) {
    if (bits[i]) dataBytes[i >> 3] |= 1 << (i & 7);
  }
  const chunkLimit = Math.ceil(maxBits / 256);
  return mixInLength(merkleize(packBytes(dataBytes), chunkLimit), bitLen);
}

function encodeAttestation(att) {
  const bitsWire = encodeBitlist(att.aggregation_bits);
  const fixedSize = 4 + 128 + 96; // 228
  const out = Buffer.alloc(fixedSize + bitsWire.length);
  out.writeUInt32LE(fixedSize, 0);
  encodeAttestationData(att.data).copy(out, 4);
  att.signature.copy(out, 132);
  bitsWire.copy(out, fixedSize);
  return out;
}

function htrAttestation(att) {
  const bitsRoot = htrBitlist(att.aggregation_bits, 2048);
  const dataRoot = htrAttestationData(att.data);
  const sigRoot = merkleize(packBytes(att.signature));
  return merkleize([bitsRoot, dataRoot, sigRoot]);
}

function encodeDepositChunk(dc) {
  const b = Buffer.alloc(81);
  b.writeBigUInt64LE(dc.index, 0);
  b.writeBigUInt64LE(dc.amount, 8);
  dc.pubkey_root.copy(b, 16);
  dc.withdrawal_credentials.copy(b, 48);
  b[80] = dc.valid ? 1 : 0;
  return b;
}

function htrDepositChunk(dc) {
  return merkleize([
    u64Chunk(dc.index),
    u64Chunk(dc.amount),
    dc.pubkey_root,
    dc.withdrawal_credentials,
    boolChunk(dc.valid),
  ]);
}

function encodeU64List(vals) {
  const b = Buffer.alloc(vals.length * 8);
  for (let i = 0; i < vals.length; i++) {
    b.writeBigUInt64LE(vals[i], i * 8);
  }
  return b;
}

function htrU64List(vals, maxLen) {
  const wire = encodeU64List(vals);
  const chunkLimit = Math.ceil((maxLen * 8) / 32);
  return mixInLength(merkleize(packBytes(wire), chunkLimit), vals.length);
}

function encodeDepositList(deps) {
  return Buffer.concat(deps.map(encodeDepositChunk));
}

function htrDepositList(deps, maxLen) {
  const elemRoots = deps.map(htrDepositChunk);
  return mixInLength(merkleize(elemRoots, maxLen), deps.length);
}

function encodeConsensusBundle(bundle) {
  // Fixed part: header(112) + finalized(40) + off_att(4) + off_vals(4) + off_deps(4) + slashed(1) = 165
  const fixedSize = 165;
  const attWire = encodeAttestation(bundle.attestation);
  const valsWire = encodeU64List(bundle.validator_indices);
  const depsWire = encodeDepositList(bundle.deposits);

  const offAtt = fixedSize;
  const offVals = offAtt + attWire.length;
  const offDeps = offVals + valsWire.length;
  const total = offDeps + depsWire.length;

  const out = Buffer.alloc(total);
  encodeBeaconBlockHeader(bundle.header).copy(out, 0);
  encodeCheckpoint(bundle.finalized).copy(out, 112);
  out.writeUInt32LE(offAtt, 152);
  out.writeUInt32LE(offVals, 156);
  out.writeUInt32LE(offDeps, 160);
  out[164] = bundle.slashed ? 1 : 0;
  attWire.copy(out, offAtt);
  valsWire.copy(out, offVals);
  depsWire.copy(out, offDeps);
  return out;
}

function htrConsensusBundle(bundle) {
  return merkleize([
    htrBeaconBlockHeader(bundle.header),
    htrCheckpoint(bundle.finalized),
    htrAttestation(bundle.attestation),
    htrU64List(bundle.validator_indices, 64),
    htrDepositList(bundle.deposits, 16),
    boolChunk(bundle.slashed),
  ]);
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Parity Fold (identical across Blood, Rust, and JS oracle)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// ---------------------------------------------------------------------------
// Generate 400 Realistic + Edge-Case Consensus Bundles (~180-240 KiB)
// ---------------------------------------------------------------------------

const COUNT = 400;
const rng = makeRng(0x53535a31);

function genBits(len) {
  const bits = new Array(len);
  for (let i = 0; i < len; i++) {
    bits[i] = (rng() & 3) !== 0; // ~75% participation like mainnet Ethereum committees
  }
  return bits;
}

function genDeposit(idxBase) {
  return {
    index: BigInt(idxBase),
    amount: 32_000_000_000n + BigInt(rng() % 1_000_000),
    pubkey_root: nextBytes(rng, 32),
    withdrawal_credentials: nextBytes(rng, 32),
    valid: (rng() & 7) !== 0,
  };
}

function genBundle(i) {
  let bitLen;
  let valCount;
  let depCount;
  if (i === 0) {
    // All empty variable fields
    bitLen = 0;
    valCount = 0;
    depCount = 0;
  } else if (i === 1) {
    // Exact byte boundary (8 bits) + single elements
    bitLen = 8;
    valCount = 1;
    depCount = 1;
  } else if (i === 2) {
    // Exact 1-chunk Bitlist (256 bits) + max validator list (64)
    bitLen = 256;
    valCount = 64;
    depCount = 2;
  } else if (i === 3) {
    // Max Bitlist (2048 bits)
    bitLen = 2048;
    valCount = 16;
    depCount = 0;
  } else if (i === 4) {
    // Max DepositChunk list (16 deposits) + 1-bit Bitlist
    bitLen = 1;
    valCount = 4;
    depCount = 16;
  } else if (i === 5) {
    // 257 bits (crosses into chunk 2 by 1 bit) + 5 validators + 5 deposits
    bitLen = 257;
    valCount = 5;
    depCount = 5;
  } else {
    // Realistic distribution calibrated to ~540 bytes/bundle (~215 KiB total)
    const bucket = rng() % 10;
    if (bucket === 0) {
      bitLen = rng() % 16;
    } else if (bucket < 7) {
      bitLen = 32 + (rng() % 160);
    } else {
      bitLen = 192 + (rng() % 192);
    }
    valCount = rng() % 13; // 0..=12 u64s (avg 6 -> 48B)
    const depRoll = rng() % 10;
    depCount = depRoll < 4 ? 0 : depRoll < 8 ? 1 : depRoll < 9 ? 2 : 3;
  }

  const slot = 9_500_000n + BigInt(i * 32 + (rng() % 32));
  const epoch = slot / 32n;

  const validator_indices = [];
  for (let v = 0; v < valCount; v++) {
    validator_indices.push(BigInt((i * 131 + v * 977 + (rng() % 500_000)) >>> 0));
  }

  const deposits = [];
  for (let d = 0; d < depCount; d++) {
    deposits.push(genDeposit(i * 16 + d));
  }

  return {
    header: {
      slot,
      proposer_index: BigInt(rng() % 1_000_000),
      parent_root: nextBytes(rng, 32),
      state_root: nextBytes(rng, 32),
      body_root: nextBytes(rng, 32),
    },
    finalized: {
      epoch: epoch > 2n ? epoch - 2n : 0n,
      root: nextBytes(rng, 32),
    },
    attestation: {
      aggregation_bits: genBits(bitLen),
      data: {
        slot,
        index: BigInt(rng() % 64),
        beacon_block_root: nextBytes(rng, 32),
        source: {
          epoch: epoch > 1n ? epoch - 1n : 0n,
          root: nextBytes(rng, 32),
        },
        target: {
          epoch,
          root: nextBytes(rng, 32),
        },
      },
      signature: nextBytes(rng, 96),
    },
    validator_indices,
    deposits,
    slashed: (rng() % 7) === 0,
  };
}

const header = Buffer.alloc(16, 0);
header.write("SSZ1", 0, 4, "ascii");
header.writeUInt32LE(COUNT, 4);
header.writeUInt32LE(0, 8);
header.writeUInt32LE(0, 12);

const parts = [header];
let h = FNV_OFFSET;
let minRec = Infinity;
let maxRec = 0;

for (let i = 0; i < COUNT; i++) {
  const bundle = genBundle(i);
  const wire = encodeConsensusBundle(bundle);
  const root = htrConsensusBundle(bundle);
  if (wire.length < minRec) minRec = wire.length;
  if (wire.length > maxRec) maxRec = wire.length;

  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(wire.length, 0);
  parts.push(lenBuf, wire);

  h = foldBytes(h, root);
  h = mix(h, wire.length);
}

h = mix(h, COUNT);
if (h === REJECTED) h = h ^ 1n;

const fixture = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixture);

const sha = createHash("sha256").update(fixture).digest("hex");
console.log(`fixture_bytes=${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`records=${COUNT} min_rec=${minRec} max_rec=${maxRec}`);
console.log(`fixture_sha256=${sha}`);
console.log(`oracle_fnv1a_hex=0x${h.toString(16).padStart(16, "0")}`);
console.log(`oracle_fnv1a_dec=${h.toString(10)}`);
