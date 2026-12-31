#!/usr/bin/env node
// Deterministic fixture generator for Blood vs Rust `332-sha3` benchmark.
// Also computes independent oracle checksums via `node:crypto` (OpenSSL SHA-3)
// + pure-JS reference Keccak for pre-FIPS-202 variants.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;

function splitmixFill(buf, seed0) {
  let st = seed0 & MASK64;
  let pos = 0;
  while (pos < buf.length) {
    st = (st + 0x9e37_79b9_7f4a_7c15n) & MASK64;
    let z = st;
    z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & MASK64;
    const w = (z ^ (z >> 31n)) & MASK64;
    for (let b = 0; b < 8 && pos < buf.length; b++) {
      buf[pos++] = Number((w >> BigInt(b * 8)) & 0xffn);
    }
  }
  return st;
}

// Record layout (16 bytes each):
//   [0]      alg: u8 (0=Sha3_256, 1=Sha3_512, 2=Keccak256, 3=Sha3_224,
//                     4=Sha3_384, 5=Keccak224, 6=Keccak384, 7=Keccak512, 8=Keccak256Full)
//   [1]      chunks: u8 (1, 2, 3, or 5)
//   [2..4]   pad: u16 (0)
//   [4..8]   msg_off: u32 LE
//   [8..12]  msg_len: u32 LE
//   [12..16] split_seed: u32 LE
function buildFixture(recordSpecs, poolLen, seed0) {
  const headerLen = 16;
  const recCount = recordSpecs.length;
  const recStart = headerLen;
  const poolStart = recStart + recCount * 16;
  const totalLen = poolStart + poolLen;
  const buf = Buffer.alloc(totalLen);

  // Magic "SH3B"
  buf[0] = 0x53;
  buf[1] = 0x48;
  buf[2] = 0x33;
  buf[3] = 0x42;
  buf.writeUInt32LE(recCount, 4);
  buf.writeUInt32LE(poolLen, 8);
  buf.writeUInt32LE(0, 12);

  splitmixFill(buf.subarray(poolStart, totalLen), seed0);

  for (let i = 0; i < recCount; i++) {
    const { alg, chunks, msgLen } = recordSpecs[i];
    const maxOff = poolLen - msgLen;
    const msgOff = maxOff > 0 ? (i * 4099 + alg * 733 + chunks * 131) % maxOff : 0;
    const splitSeed = ((i * 2654435761 + alg * 97 + chunks * 31) >>> 0);
    const off = recStart + i * 16;
    buf[off] = alg;
    buf[off + 1] = chunks;
    buf.writeUInt16LE(0, off + 2);
    buf.writeUInt32LE(msgOff, off + 4);
    buf.writeUInt32LE(msgLen, off + 8);
    buf.writeUInt32LE(splitSeed, off + 12);
  }
  return buf;
}

// Weighted algorithm cycle matching realistic SHA-3 / Ethereum workloads
const ALG_CYCLE = [
  0, 2, 1, 0, 2, 3, 4, 0, 2, 1,
  8, 0, 2, 5, 6, 7, 1, 2, 0, 8,
];
const CHUNK_CYCLE = [1, 2, 3, 5, 1, 3, 2, 5];

function makeMainSpecs() {
  const specs = [];
  const tiers = [
    [40, 32],
    [40, 64],
    [40, 136],
    [36, 256],
    [32, 1024],
    [24, 4096],
    [16, 16384],
    [12, 65536],
  ];
  let idx = 0;
  for (const [count, msgLen] of tiers) {
    for (let j = 0; j < count; j++) {
      specs.push({
        alg: ALG_CYCLE[idx % ALG_CYCLE.length],
        chunks: CHUNK_CYCLE[idx % CHUNK_CYCLE.length],
        msgLen,
      });
      idx++;
    }
  }
  return specs;
}

function makeSmokeSpecs() {
  // 18 records covering all 9 algorithms (0..8) and all 4 chunk modes (1, 2, 3, 5)
  const lens = [
    32, 64, 136, 256, 512, 32, 64, 136, 256,
    512, 136, 64, 32, 256, 136, 512, 64, 256,
  ];
  const chunks = [1, 2, 3, 5, 1, 2, 3, 5, 1, 2, 3, 5, 1, 2, 3, 5, 2, 3];
  return lens.map((msgLen, i) => ({
    alg: i % 9,
    chunks: chunks[i],
    msgLen,
  }));
}

// --- Independent Oracle: OpenSSL node:crypto (SHA-3) + standard reference Keccak ---
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const RHO = [0,1,62,28,27,36,44,6,55,20,3,10,43,25,39,41,45,15,21,8,18,2,61,56,14];
const PI  = [0,6,12,18,24, 3,9,10,16,22, 1,7,13,19,20, 4,5,11,17,23, 2,8,14,15,21];
const rotl = (x, n) => ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK64;

function keccakRef(st) {
  let a = st.slice();
  for (let r = 0; r < 24; r++) {
    const c = [0,1,2,3,4].map((x) => a[x] ^ a[x+5] ^ a[x+10] ^ a[x+15] ^ a[x+20]);
    const d = [0,1,2,3,4].map((x) => c[(x+4)%5] ^ rotl(c[(x+1)%5], 1));
    const b = PI.map((s) => rotl(a[s] ^ d[s % 5], RHO[s]));
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x++) {
        a[y + x] = b[y + x] ^ (((~b[y + ((x + 1) % 5)]) & MASK64) & b[y + ((x + 2) % 5)]);
      }
    }
    a[0] ^= RC[r];
  }
  return a;
}

function keccakOracle(data, rate, outLen) {
  let st = new Array(25).fill(0n);
  let pos = 0;
  for (let i = 0; i < data.length; i++) {
    st[pos >> 3] ^= BigInt(data[i]) << BigInt((pos & 7) * 8);
    pos++;
    if (pos === rate) {
      st = keccakRef(st);
      pos = 0;
    }
  }
  st[pos >> 3] ^= 0x01n << BigInt((pos & 7) * 8);
  st[(rate >> 3) - 1] ^= 0x8000_0000_0000_0000n;
  st = keccakRef(st);
  const out = Buffer.alloc(outLen);
  for (let i = 0; i < outLen; i++) {
    out[i] = Number((st[i >> 3] >> BigInt((i & 7) * 8)) & 0xffn);
  }
  return out;
}

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = mix(h, BigInt(buf[i]));
  }
  return h;
}

function oracleOneCall(data) {
  const recCount = data.readUInt32LE(4);
  const poolLen = data.readUInt32LE(8);
  const recStart = 16;
  const poolStart = recStart + recCount * 16;
  const pool = data.subarray(poolStart, poolStart + poolLen);
  let h = FNV_OFFSET;
  for (let r = 0; r < recCount; r++) {
    const off = recStart + r * 16;
    const alg = data[off];
    const msgOff = data.readUInt32LE(off + 4);
    const msgLen = data.readUInt32LE(off + 8);
    const msg = pool.subarray(msgOff, msgOff + msgLen);
    let digest;
    if (alg === 0) digest = crypto.createHash("sha3-256").update(msg).digest();
    else if (alg === 1) digest = crypto.createHash("sha3-512").update(msg).digest();
    else if (alg === 2) digest = keccakOracle(msg, 136, 32);
    else if (alg === 3) digest = crypto.createHash("sha3-224").update(msg).digest();
    else if (alg === 4) digest = crypto.createHash("sha3-384").update(msg).digest();
    else if (alg === 5) digest = keccakOracle(msg, 144, 28);
    else if (alg === 6) digest = keccakOracle(msg, 104, 48);
    else if (alg === 7) digest = keccakOracle(msg, 72, 64);
    else digest = keccakOracle(msg, 136, 200);
    h = foldBytes(h, digest);
    h = mix(h, BigInt(alg));
    h = mix(h, BigInt(msgLen));
  }
  h = mix(h, BigInt(recCount));
  h = mix(h, BigInt(poolLen));
  return h === REJECTED ? (h ^ 1n) : h;
}

const mainBuf = buildFixture(makeMainSpecs(), 65536, 0x534e_4950_4552_0332n);
fs.writeFileSync(OUT_PATH, mainBuf);
const sha = crypto.createHash("sha256").update(mainBuf).digest("hex");

const totalHashed = makeMainSpecs().reduce((a, s) => a + s.msgLen, 0);
console.log(`wrote ${OUT_PATH} (${mainBuf.length} bytes, sha256=${sha})`);
console.log(`records=${makeMainSpecs().length}, total_hashed_bytes=${totalHashed} (${(totalHashed / 1048576).toFixed(2)} MiB)`);

if (process.argv.includes("--oracle")) {
  const smokeBuf = buildFixture(makeSmokeSpecs(), 1024, 0x534e_4950_4552_0332n);
  const smokeCs = oracleOneCall(smokeBuf);
  console.log(`smoke_oracle_checksum=0x${smokeCs.toString(16).padStart(16, "0")}`);
  const mainCs = oracleOneCall(mainBuf);
  console.log(`main_oracle_checksum=0x${mainCs.toString(16).padStart(16, "0")}`);
}
