#!/usr/bin/env node
// Deterministic benchmark fixture generator + independent pure-JS Eksblowfish/FNV-1a oracle
// for Project #307 (`307-bcrypt`). Zero Math.random(), zero wall-clock timestamps.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// 1. Deterministic SplitMix64 PRNG (for non-vector salts)
// ---------------------------------------------------------------------------
const MASK64 = 0xffff_ffff_ffff_ffffn;
let rngState = 0x307b_c123_5a9e_f001n;

function nextU64() {
  rngState = (rngState + 0x9e37_79b9_7f4a_7c15n) & MASK64;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function nextSalt16() {
  const out = new Uint8Array(16);
  const a = nextU64();
  const b = nextU64();
  for (let i = 0; i < 8; i++) {
    out[i] = Number((a >> BigInt(i * 8)) & 0xffn);
    out[8 + i] = Number((b >> BigInt(i * 8)) & 0xffn);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. Build Deterministic Jobs & Malformed MCF Corpus
// ---------------------------------------------------------------------------
const VER_2A = 0;
const VER_2B = 1;
const VER_2X = 2;
const VER_2Y = 3;
const VER_STR = ["2a", "2b", "2x", "2y"];

const JOBS = [
  // Job 0 (cost 4, $2b$): standard ASCII password
  {
    cost: 4,
    ver: VER_2B,
    salt: nextSalt16(),
    pw: Buffer.from("correctbatteryhorsestapler", "utf8"),
    wrong: Buffer.from("correctbatteryhorsestaples", "utf8"),
  },
  // Job 1 (cost 4, $2a$): empty password (NUL-only edge case)
  {
    cost: 4,
    ver: VER_2A,
    salt: nextSalt16(),
    pw: Buffer.from("", "utf8"),
    wrong: Buffer.from("a", "utf8"),
  },
  // Job 2 (cost 4, $2y$): UTF-8 multi-byte password ("ππππππππ")
  {
    cost: 4,
    ver: VER_2Y,
    salt: nextSalt16(),
    pw: Buffer.from("ππππππππ", "utf8"),
    wrong: Buffer.from("πππππππρ", "utf8"),
  },
  // Job 3 (cost 4, $2x$): >72-byte password truncation (wrong flips byte 71!)
  {
    cost: 4,
    ver: VER_2X,
    salt: nextSalt16(),
    pw: Buffer.from(
      "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_tail888",
      "utf8",
    ),
    wrong: Buffer.from(
      "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456788_tail888",
      "utf8",
    ),
  },
  // Job 4 (cost 5, $2b$): exact upstream bcrypt 0.19.3 fixed-salt vector
  {
    cost: 5,
    ver: VER_2B,
    salt: Uint8Array.from([
      38, 113, 212, 141, 108, 213, 195, 166, 201, 38, 20, 13, 47, 40, 104, 18,
    ]),
    pw: Buffer.from("My S3cre7 P@55w0rd!", "utf8"),
    wrong: Buffer.from("My S3cre7 P@55w0rd?", "utf8"),
  },
  // Job 5 (cost 6, $2a$): official OpenBSD / jBCrypt vector ("abcdefghijklmnopqrstuvwxyz")
  {
    cost: 6,
    ver: VER_2A,
    salt: Uint8Array.from([
      0x14, 0x4b, 0x3d, 0x69, 0x1a, 0x7b, 0x4e, 0xcf, 0x39, 0xcf, 0x73, 0x5c,
      0x7f, 0xa7, 0xa7, 0x9c,
    ]),
    pw: Buffer.from("abcdefghijklmnopqrstuvwxyz", "utf8"),
    wrong: Buffer.from("abcdefghijklmnopqrstuvwxyy", "utf8"),
  },
];

// All 8 malformed MCF hashes are valid UTF-8 and guaranteed Err in both bcrypt 0.19.3 and Blood
const BAD_HASHES = [
  "$2y$12$L6Bc/AlTQHyd9lGEZyOFLPHNgyxeEPfgYfBCVxJ7JIlwxyVU3u", // 58 bytes (too short)
  "!2y$12$L6Bc/AlTQHyd9liGgGEZyOFLPHNgyxeEPfgYfBCVxJ7JIlwxyVU3u", // bad delimiter
  "$2c$04$......................21jzCB1r6pN6rp5O2Ev0ejjTAboskKm", // unknown prefix
  "$2a$ab$L6Bc/AlTQHyd9liGgGEZyOFLPHNgyxeEPfgYfBCVxJ7JIlwxyVU3u", // non-numeric cost
  "$2b$03$......................21jzCB1r6pN6rp5O2Ev0ejjTAboskKm", // cost < MIN_COST
  "$2b$32$......................21jzCB1r6pN6rp5O2Ev0ejjTAboskKm", // cost > MAX_COST
  "$2b$04$aaaaaaaaaaaaaaaaaaaaa£aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", // 60 B UTF-8 non-ASCII (#62)
  "$2b$04$.....................A21jzCB1r6pN6rp5O2Ev0ejjTAboskKm", // non-canonical salt tail bits
].map((s) => Buffer.from(s, "utf8"));

function encodeBundle(jobs, badHashes) {
  const parts = [];
  const hdr = Buffer.alloc(8);
  hdr.write("BCR1", 0, "ascii");
  hdr.writeUInt16LE(jobs.length, 4);
  hdr.writeUInt16LE(badHashes.length, 6);
  parts.push(hdr);

  for (const job of jobs) {
    const recHdr = Buffer.from([job.cost, job.ver, job.pw.length, job.wrong.length]);
    parts.push(recHdr, Buffer.from(job.salt), job.pw, job.wrong);
  }
  for (const bad of badHashes) {
    const lenBuf = Buffer.alloc(2);
    lenBuf.writeUInt16LE(bad.length, 0);
    parts.push(lenBuf, bad);
  }
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// 3. Independent Pure-JS Eksblowfish + Bcrypt Base64 + FNV-1a Oracle
// ---------------------------------------------------------------------------
const PREC = 36000n;
const ONE = 1n << PREC;
function atanInv(n) {
  const n2 = n * n;
  let term = ONE / n;
  let sum = term;
  let k = 1n;
  while (term > 0n) {
    term = term / n2;
    const d = 2n * k + 1n;
    sum = k % 2n === 1n ? sum - term / d : sum + term / d;
    k++;
  }
  return sum;
}
const piFrac = 4n * (4n * atanInv(5n) - atanInv(239n)) - (3n << PREC);
const P_INIT = new Uint32Array(18);
const S_INIT = new Uint32Array(1024);
let sh = PREC - 32n;
for (let i = 0; i < 18; i++) {
  P_INIT[i] = Number((piFrac >> sh) & 0xffffffffn);
  sh -= 32n;
}
for (let i = 0; i < 1024; i++) {
  S_INIT[i] = Number((piFrac >> sh) & 0xffffffffn);
  sh -= 32n;
}

const B64 = "./ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
function b64Encode(bytes) {
  let out = "";
  let i = 0;
  while (i + 3 <= bytes.length) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[(v >>> 18) & 63] + B64[(v >>> 12) & 63] + B64[(v >>> 6) & 63] + B64[v & 63];
    i += 3;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const v = bytes[i];
    out += B64[(v >>> 2) & 63] + B64[(v << 4) & 63];
  } else if (rem === 2) {
    const v = (bytes[i] << 8) | bytes[i + 1];
    out += B64[(v >>> 10) & 63] + B64[(v >>> 4) & 63] + B64[(v << 2) & 63];
  }
  return out;
}

function oracleHashMcf(pwBytes, cost, salt, verStr) {
  const copyLen = Math.min(pwBytes.length, 72);
  const used = Math.min(copyLen + 1, 72);
  const key = new Uint8Array(used);
  key.set(pwBytes.subarray(0, copyLen));

  const p = new Uint32Array(P_INIT);
  const s = new Uint32Array(S_INIT);
  const F = (x) =>
    ((((s[(x >>> 24) & 255] + s[256 + ((x >>> 16) & 255)]) >>> 0) ^
      s[512 + ((x >>> 8) & 255)]) +
      s[768 + (x & 255)]) >>>
    0;
  const enc = (l, r) => {
    l = (l ^ p[0]) >>> 0;
    for (let i = 1; i <= 15; i += 2) {
      r = ((r ^ p[i]) ^ F(l)) >>> 0;
      l = ((l ^ p[i + 1]) ^ F(r)) >>> 0;
    }
    r = (r ^ p[17]) >>> 0;
    return [r, l];
  };

  const kw = new Uint32Array(18);
  let k = 0;
  for (let i = 0; i < 18; i++) {
    let w = 0;
    for (let j = 0; j < 4; j++) {
      w = ((w << 8) | key[k]) >>> 0;
      k = k + 1 === key.length ? 0 : k + 1;
    }
    kw[i] = w;
  }
  const sw = [
    ((salt[0] << 24) | (salt[1] << 16) | (salt[2] << 8) | salt[3]) >>> 0,
    ((salt[4] << 24) | (salt[5] << 16) | (salt[6] << 8) | salt[7]) >>> 0,
    ((salt[8] << 24) | (salt[9] << 16) | (salt[10] << 8) | salt[11]) >>> 0,
    ((salt[12] << 24) | (salt[13] << 16) | (salt[14] << 8) | salt[15]) >>> 0,
  ];

  for (let i = 0; i < 18; i++) p[i] = (p[i] ^ kw[i]) >>> 0;
  let l = 0,
    r = 0,
    si = 0;
  for (let i = 0; i < 18; i += 2) {
    l = (l ^ sw[si]) >>> 0;
    r = (r ^ sw[si + 1]) >>> 0;
    si = (si + 2) & 3;
    [l, r] = enc(l, r);
    p[i] = l;
    p[i + 1] = r;
  }
  for (let i = 0; i < 1024; i += 4) {
    l = (l ^ sw[2]) >>> 0;
    r = (r ^ sw[3]) >>> 0;
    [l, r] = enc(l, r);
    s[i] = l;
    s[i + 1] = r;
    l = (l ^ sw[0]) >>> 0;
    r = (r ^ sw[1]) >>> 0;
    [l, r] = enc(l, r);
    s[i + 2] = l;
    s[i + 3] = r;
  }
  for (let round = 0; round < 1 << cost; round++) {
    for (let i = 0; i < 18; i++) p[i] = (p[i] ^ kw[i]) >>> 0;
    l = 0;
    r = 0;
    for (let i = 0; i < 18; i += 2) {
      [l, r] = enc(l, r);
      p[i] = l;
      p[i + 1] = r;
    }
    for (let i = 0; i < 1024; i += 2) {
      [l, r] = enc(l, r);
      s[i] = l;
      s[i + 1] = r;
    }
    for (let i = 0; i < 18; i++) p[i] = (p[i] ^ sw[i & 3]) >>> 0;
    l = 0;
    r = 0;
    for (let i = 0; i < 18; i += 2) {
      [l, r] = enc(l, r);
      p[i] = l;
      p[i + 1] = r;
    }
    for (let i = 0; i < 1024; i += 2) {
      [l, r] = enc(l, r);
      s[i] = l;
      s[i + 1] = r;
    }
  }

  const ct = [0x4f727068, 0x65616e42, 0x65686f6c, 0x64657253, 0x63727944, 0x6f756274];
  const raw = new Uint8Array(24);
  for (let i = 0; i < 6; i += 2) {
    let cl = ct[i],
      cr = ct[i + 1];
    for (let j = 0; j < 64; j++) [cl, cr] = enc(cl, cr);
    raw[i * 4] = (cl >>> 24) & 255;
    raw[i * 4 + 1] = (cl >>> 16) & 255;
    raw[i * 4 + 2] = (cl >>> 8) & 255;
    raw[i * 4 + 3] = cl & 255;
    raw[(i + 1) * 4] = (cr >>> 24) & 255;
    raw[(i + 1) * 4 + 1] = (cr >>> 16) & 255;
    raw[(i + 1) * 4 + 2] = (cr >>> 8) & 255;
    raw[(i + 1) * 4 + 3] = cr & 255;
  }
  return `$${verStr}$${String(cost).padStart(2, "0")}$${b64Encode(salt)}${b64Encode(raw.subarray(0, 23))}`;
}

const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function oracleOneCall(jobs, badHashes) {
  let h = FNV_OFFSET;
  let verifiedOk = 0;
  let verifiedBad = 0;
  let invalidRejected = 0;

  for (const job of jobs) {
    const mcf = oracleHashMcf(job.pw, job.cost, job.salt, VER_STR[job.ver]);
    const mcfBuf = Buffer.from(mcf, "ascii");
    h = mix(h, job.cost);
    h = mix(h, job.ver);
    h = foldBytes(h, mcfBuf);

    // Parsed HashParts check
    h = mix(h, job.cost);
    h = foldBytes(h, job.salt);

    // Matching password verify -> true
    const mcfMatch = oracleHashMcf(job.pw, job.cost, job.salt, VER_STR[job.ver]);
    if (mcfMatch !== mcf) throw new Error("oracle match mismatch");
    verifiedOk += 1;
    h = mix(h, 1);

    // 1-byte-mismatched password verify -> false
    const mcfWrong = oracleHashMcf(job.wrong, job.cost, job.salt, VER_STR[job.ver]);
    if (mcfWrong === mcf) throw new Error("oracle wrong collided!");
    verifiedBad += 1;
    h = mix(h, 0);
  }

  for (const bad of badHashes) {
    invalidRejected += 1;
    h = mix(h, 0xbad1);
    h = mix(h, bad.length);
  }

  h = mix(h, jobs.length);
  h = mix(h, verifiedOk);
  h = mix(h, verifiedBad);
  h = mix(h, invalidRejected);
  return h === REJECTED ? h ^ 1n : h;
}

// ---------------------------------------------------------------------------
// 4. Write fixture.bin & Print Oracle Checksums
// ---------------------------------------------------------------------------
const bundle = encodeBundle(JOBS, BAD_HASHES);
fs.writeFileSync(OUT_PATH, bundle);
const sha256 = crypto.createHash("sha256").update(bundle).digest("hex");

const fullChecksum = oracleOneCall(JOBS, BAD_HASHES);

// Smoke bundle (1 job: Job 0 + 2 invalid hashes, for fast BIR VM smoke test)
const smokeChecksum = oracleOneCall([JOBS[0]], BAD_HASHES.slice(0, 2));

console.log(`fixture.bin written: ${bundle.length} bytes`);
console.log(`SHA-256: ${sha256}`);
console.log(`Oracle full one_call checksum:  0x${fullChecksum.toString(16).padStart(16, "0")} (${fullChecksum.toString(10)})`);
console.log(`Oracle smoke one_call checksum: 0x${smokeChecksum.toString(16).padStart(16, "0")} (${smokeChecksum.toString(10)})`);
console.log("Job 0 salt:", Array.from(JOBS[0].salt).map((b) => "0x" + b.toString(16).padStart(2, "0") + "u8").join(", "));
console.log("Job 4 expected MCF:", oracleHashMcf(JOBS[4].pw, JOBS[4].cost, JOBS[4].salt, VER_STR[JOBS[4].ver]));
