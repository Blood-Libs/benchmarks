#!/usr/bin/env node
// Deterministic RFC 7914 scrypt benchmark fixture generator & independent OpenSSL oracle.
// Generates compact "SCR1" binary bundle containing 16 scrypt KDF derivation jobs spanning:
//   - log_n = 7..10 (N = 128..1024, peaking at 1 MiB ROMix table)
//   - r = 1, 2, 4, 8 (128 B .. 1024 B block sizes)
//   - p = 1, 2 (single-lane & multi-lane parallelization)
//   - out_len = 16, 24, 32, 48, 64 bytes
//   - Empty, ASCII, long (>64 B HMAC key-hash path), and binary SplitMix64 passwords/salts
// Zero Math.random(), zero wall-clock timestamps -> 100% bit-identical across runs.

import { createHash, scryptSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

// Deterministic SplitMix64 PRNG (fixed seed, zero randomness)
let rngState = 0x3065c297c0ffee01n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}
function nextBytes(len) {
  const out = Buffer.alloc(len);
  let i = 0;
  while (i < len) {
    const w = nextU64();
    for (let k = 0; k < 8 && i < len; k++, i++) {
      out[i] = Number((w >> BigInt(k * 8)) & 0xffn);
    }
  }
  return out;
}

const JOB_SPECS = [
  // log_n = 7 (N = 128)
  { logN: 7, r: 1, p: 1, outLen: 32, pw: Buffer.alloc(0), salt: Buffer.alloc(0) },
  { logN: 7, r: 2, p: 1, outLen: 64, pw: Buffer.from('password', 'utf8'), salt: Buffer.from('NaCl', 'utf8') },
  { logN: 7, r: 4, p: 1, outLen: 32, pw: Buffer.from('pleaseletmein', 'utf8'), salt: Buffer.from('SodiumChloride', 'utf8') },
  { logN: 7, r: 8, p: 1, outLen: 48, pw: nextBytes(96), salt: nextBytes(32) },
  // log_n = 8 (N = 256)
  { logN: 8, r: 1, p: 2, outLen: 32, pw: nextBytes(16), salt: nextBytes(16) },
  { logN: 8, r: 2, p: 2, outLen: 16, pw: nextBytes(24), salt: nextBytes(12) },
  { logN: 8, r: 4, p: 1, outLen: 64, pw: nextBytes(40), salt: nextBytes(20) },
  { logN: 8, r: 8, p: 1, outLen: 32, pw: nextBytes(19), salt: nextBytes(16) },
  // log_n = 9 (N = 512)
  { logN: 9, r: 1, p: 2, outLen: 24, pw: nextBytes(72), salt: nextBytes(24) },
  { logN: 9, r: 2, p: 1, outLen: 32, pw: nextBytes(12), salt: nextBytes(16) },
  { logN: 9, r: 4, p: 1, outLen: 48, pw: nextBytes(32), salt: nextBytes(32) },
  { logN: 9, r: 8, p: 1, outLen: 32, pw: nextBytes(14), salt: nextBytes(16) },
  // log_n = 10 (N = 1024; job #15 hits full 1 MiB ROMix table)
  { logN: 10, r: 1, p: 1, outLen: 32, pw: nextBytes(20), salt: nextBytes(16) },
  { logN: 10, r: 2, p: 1, outLen: 64, pw: nextBytes(80), salt: nextBytes(48) },
  { logN: 10, r: 4, p: 1, outLen: 32, pw: nextBytes(16), salt: nextBytes(16) },
  { logN: 10, r: 8, p: 1, outLen: 32, pw: Buffer.from('hunter42-benchmark-key', 'utf8'), salt: nextBytes(16) },
];

function buildBundle(jobs) {
  const chunks = [];
  const hdr = Buffer.alloc(8);
  hdr.write('SCR1', 0, 'ascii');
  hdr.writeUInt32LE(jobs.length, 4);
  chunks.push(hdr);

  for (const job of jobs) {
    const rec = Buffer.alloc(8);
    rec[0] = job.logN;
    rec[1] = job.r;
    rec[2] = job.p;
    rec[3] = job.outLen;
    rec.writeUInt16LE(job.pw.length, 4);
    rec.writeUInt16LE(job.salt.length, 6);
    chunks.push(rec, job.pw, job.salt);
  }
  return Buffer.concat(chunks);
}

// Independent FNV-1a oracle matching blood/kernel.blood and rust/src/kernel.rs line-for-line
function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function oracleOneCall(data) {
  if (data.length < 8 || data.subarray(0, 4).toString('ascii') !== 'SCR1') {
    return REJECTED;
  }
  const jobCount = data.readUInt32LE(4);
  if (jobCount === 0) return REJECTED;
  let pos = 8;
  let h = FNV_OFFSET;

  for (let i = 0; i < jobCount; i++) {
    if (pos + 8 > data.length) return REJECTED;
    const logN = data[pos];
    const r = data[pos + 1];
    const p = data[pos + 2];
    const outLen = data[pos + 3];
    const pwLen = data.readUInt16LE(pos + 4);
    const saltLen = data.readUInt16LE(pos + 6);
    pos += 8;
    if (outLen === 0 || outLen > 64 || pos + pwLen + saltLen > data.length) {
      return REJECTED;
    }
    const pw = data.subarray(pos, pos + pwLen);
    pos += pwLen;
    const salt = data.subarray(pos, pos + saltLen);
    pos += saltLen;

    const dk = scryptSync(pw, salt, outLen, {
      N: 1 << logN,
      r,
      p,
      maxmem: 64 * 1024 * 1024,
    });

    h = mix(h, logN);
    h = mix(h, r);
    h = mix(h, p);
    h = mix(h, outLen);
    h = foldBytes(h, dk);
  }
  if (pos !== data.length) return REJECTED;
  h = mix(h, jobCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

const fixture = buildBundle(JOB_SPECS);
writeFileSync(OUT_PATH, fixture);
const sha = createHash('sha256').update(fixture).digest('hex');
const cs = oracleOneCall(fixture);

// Fast 2-job smoke bundle for Blood BIR VM bench_kernel test
const SMOKE_JOBS = [
  { logN: 4, r: 1, p: 1, outLen: 64, pw: Buffer.alloc(0), salt: Buffer.alloc(0) },
  { logN: 5, r: 2, p: 2, outLen: 32, pw: Buffer.from('password', 'utf8'), salt: Buffer.from('NaCl', 'utf8') },
];
const smoke = buildBundle(SMOKE_JOBS);
const smokeCs = oracleOneCall(smoke);

let totalSalsa = 0;
for (const j of JOB_SPECS) totalSalsa += 4 * (1 << j.logN) * j.r * j.p;

console.log(`fixture.bin: ${fixture.length} bytes, sha256=${sha}`);
console.log(`total Salsa20/8 calls per one_call: ${totalSalsa}`);
console.log(`oracle checksum (16 jobs): hex=0x${cs.toString(16).padStart(16, '0')} dec=${cs.toString(10)}`);
console.log(`smoke  checksum (2 jobs):  hex=0x${smokeCs.toString(16).padStart(16, '0')} dec=${smokeCs.toString(10)}`);
