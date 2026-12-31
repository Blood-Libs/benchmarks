#!/usr/bin/env node
// Deterministic fixture generator for 36-base58-bech32 benchmark.
// Binary layout (little-endian):
//   Header (12 bytes): [u32 n_b58=400][u32 n_b58c=150][u32 n_segwit=300]
//   Section A (n_b58):    [u16 len][len bytes payload]   (lengths: 20, 32, 33, 64, 100; leading zeros included)
//   Section B (n_b58c):   [u16 len][len bytes payload]   (lengths: 20..=32; Bitcoin-style version bytes & leading 0x00)
//   Section C (n_segwit): [u8 hrp_id][u8 ver][u8 len][len bytes program]
//                         (hrp_id: 0=bc, 1=tb; ver 0 -> 20B/32B Bech32, ver 1 -> 32B Bech32m Taproot)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Deterministic xorshift32 PRNG
let rngState = 0x5e36_b581;
function nextByte() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState & 0xff;
}

function makeBytes(len, leadingZeros) {
  const buf = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    if (i < leadingZeros) {
      buf[i] = 0;
    } else {
      buf[i] = nextByte();
    }
  }
  return buf;
}

const chunks = [];
const N_B58 = 400;
const N_B58C = 150;
const N_SEGWIT = 300;

const header = Buffer.alloc(12);
header.writeUInt32LE(N_B58, 0);
header.writeUInt32LE(N_B58C, 4);
header.writeUInt32LE(N_SEGWIT, 8);
chunks.push(header);

// Section A: 400 Base58 payloads (20B, 32B, 33B, 64B, 100B with leading zeros)
const b58Lens = [20, 32, 33, 64, 100];
for (let i = 0; i < N_B58; i++) {
  const len = b58Lens[i % b58Lens.length];
  let leadingZeros = 0;
  if (i === 0) {
    leadingZeros = len; // all-zero edge case
  } else if (i % 3 === 0) {
    leadingZeros = (i % 4) + 1;
  }
  const payload = makeBytes(len, leadingZeros);
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16LE(len, 0);
  chunks.push(lenBuf, payload);
}

// Section B: 150 Base58Check payloads (20B..32B, double-SHA256 checksum)
const b58cLens = [20, 21, 24, 28, 32];
const versionBytes = [0x00, 0x05, 0x6f, 0x80, 0xc4, 0x00];
for (let i = 0; i < N_B58C; i++) {
  const len = b58cLens[i % b58cLens.length];
  const leadingZeros = i % 5 === 0 ? 2 : 0;
  const payload = makeBytes(len, leadingZeros);
  if (leadingZeros === 0) {
    payload[0] = versionBytes[i % versionBytes.length];
  }
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16LE(len, 0);
  chunks.push(lenBuf, payload);
}

// Section C: 300 SegWit v0 (20B/32B, Bech32) and v1 Taproot (32B, Bech32m) with bc/tb
for (let i = 0; i < N_SEGWIT; i++) {
  const hrpId = i % 2; // 0 = bc, 1 = tb
  const mode = i % 3;
  const ver = mode === 2 ? 1 : 0;
  const progLen = mode === 0 ? 20 : 32;
  const leadingZeros = i % 7 === 0 ? 2 : 0;
  const prog = makeBytes(progLen, leadingZeros);
  const meta = Buffer.from([hrpId, ver, progLen]);
  chunks.push(meta, prog);
}

const out = Buffer.concat(chunks);
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, out);
console.log(
  `wrote ${outPath}: ${out.length} bytes (b58=${N_B58}, b58check=${N_B58C}, segwit=${N_SEGWIT})`
);
