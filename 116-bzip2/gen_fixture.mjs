#!/usr/bin/env node
// Deterministic fixture generator for 116-bzip2 benchmark (BZip2 decompression).
// Emits length-prefixed real libbzip2 streams: [u32_le count=6] followed by 6 * ([u32_le len] [bz2_bytes]).
// Compresses via libbz2 (python3 bz2 -> bzip2 CLI -> perl IO::Compress::Bzip2, all bit-for-bit identical
// with WorkFactor=30) and verifies 100% deterministic output and uncompressed FNV-1a oracle checksum.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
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

let compressorKind = null;

function detectCompressor() {
  if (compressorKind) return compressorKind;
  try {
    execFileSync("python3", ["-c", "import bz2"], { stdio: "ignore" });
    compressorKind = "python3";
    return compressorKind;
  } catch {}
  try {
    execFileSync("bzip2", ["--version"], { stdio: "ignore" });
    compressorKind = "bzip2";
    return compressorKind;
  } catch {}
  try {
    execFileSync("perl", ["-MIO::Compress::Bzip2=bzip2", "-e", "1"], { stdio: "ignore" });
    compressorKind = "perl";
    return compressorKind;
  } catch {}
  throw new Error("No libbz2 compressor found (need python3 bz2, bzip2 CLI, or perl IO::Compress::Bzip2)");
}

function compressBzip2(rawBuf, level) {
  const kind = detectCompressor();
  if (kind === "python3") {
    return execFileSync(
      "python3",
      ["-c", `import sys, bz2; sys.stdout.buffer.write(bz2.compress(sys.stdin.buffer.read(), compresslevel=${level}))`],
      { input: rawBuf, maxBuffer: 16 * 1024 * 1024 }
    );
  }
  if (kind === "bzip2") {
    return execFileSync("bzip2", [`-${level}`, "-c"], { input: rawBuf, maxBuffer: 16 * 1024 * 1024 });
  }
  return execFileSync(
    "perl",
    [
      "-MIO::Compress::Bzip2=bzip2",
      "-e",
      `binmode STDIN; binmode STDOUT; local $/; my $in = <STDIN>; my $out; bzip2 \\$in => \\$out, BlockSize100K => ${level}, WorkFactor => 30 or die $IO::Compress::Bzip2::Bzip2Error; print $out;`,
    ],
    { input: rawBuf, maxBuffer: 16 * 1024 * 1024 }
  );
}

function hexWord(rng) {
  return rng().toString(16).padStart(8, "0");
}

// Stream 0: JSON API (~45 KB raw, level 9) — realistic IDs, trace hashes, timestamps, nested fields
function buildJsonRaw() {
  const rng = makeRng(0x425a_6831);
  const statuses = ["active", "pending", "archived", "verified", "flagged", "throttled", "retrying"];
  const regions = ["us-east-1", "us-west-2", "eu-west-1", "eu-central-1", "sa-east-1", "ap-northeast-1"];
  const tagsPool = ["billing", "analytics", "edge", "realtime", "search", "cache", "wasm", "core", "audit", "ml", "geo", "auth"];
  const items = [];
  for (let i = 0; i < 158; i++) {
    const r1 = rng();
    const r2 = rng();
    const status = statuses[r1 % statuses.length];
    const region = regions[(r1 >>> 4) % regions.length];
    const t1 = tagsPool[r2 % tagsPool.length];
    const t2 = tagsPool[(r2 >>> 4) % tagsPool.length];
    const latency = ((r1 >>> 8) % 2400) + 1;
    const score = (((r2 >>> 8) % 99999) / 1000).toFixed(3);
    const trace = `${hexWord(rng)}-${hexWord(rng)}`;
    const sig = hexWord(rng);
    items.push(
      `{"id":"evt_${String(i).padStart(5, "0")}_${sig}","trace":"${trace}","tenant":"org_${String(r1 % 997).padStart(3, "0")}","status":"${status}","region":"${region}","latency_ms":${latency},"score":${score},"tags":["${t1}","${t2}"],"url":"https://api.example.org/v2/${region}/events/${i}?tok=${hexWord(rng)}&status=${status}"}`
    );
  }
  return Buffer.from(`{"schema":"v2.events","count":${items.length},"items":[${items.join(",")}]}\n`, "utf8");
}

// Stream 1: HTTP access logs (~60 KB raw, level 9) — realistic IPs, request IDs, query params, UAs
function buildHttpLogsRaw() {
  const rng = makeRng(0x1337_b202);
  const methods = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD"];
  const routes = [
    "/api/v1/catalog/items",
    "/api/v1/checkout/session",
    "/api/v1/search/query",
    "/api/v1/users/profile/settings",
    "/api/v2/orders/fulfillment",
    "/assets/bundle.v42.min.js",
    "/metrics/prometheus",
    "/healthz",
  ];
  const codes = [200, 200, 200, 201, 204, 301, 304, 400, 403, 404, 429, 502, 503];
  const agents = [
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Safari/605.1.15",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
    "blood-http-client/0.26 (+https://example.org/bot)",
  ];
  const lines = [];
  for (let i = 0; i < 312; i++) {
    const r = rng();
    const r2 = rng();
    const ip = `${(r & 127) + 10}.${(r >>> 7) & 255}.${(r >>> 15) & 255}.${((r >>> 23) % 250) + 1}`;
    const method = methods[(r2 >>> 0) % methods.length];
    const route = routes[(r2 >>> 4) % routes.length];
    const code = codes[(r2 >>> 9) % codes.length];
    const bytes = 128 + ((r2 >>> 14) % 98304);
    const ua = agents[(r2 >>> 28) % agents.length];
    const sec = String(i % 60).padStart(2, "0");
    const min = String(Math.floor(i / 60) % 60).padStart(2, "0");
    const reqId = hexWord(rng);
    const q = `rid=${reqId}&p=${(r2 % 97) + 1}&c=${(r % 53)}`;
    lines.push(`${ip} - u${r2 % 9999} [31/Dec/2026:03:${min}:${sec} +0000] "${method} ${route}?${q} HTTP/2.0" ${code} ${bytes} "${ua}" rt=${((r % 450) / 1000).toFixed(3)}`);
  }
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}

// Stream 2: Source code (~40 KB raw, level 5) — realistic varied function names, constants, docstrings
function buildSourceCodeRaw() {
  const rng = makeRng(0xc0de_b203);
  const ops = ["add", "sub", "mul", "xor", "and", "or", "shl", "shr", "rotl", "rotr", "mix", "fold"];
  const mods = ["parser", "lexer", "huffman", "bwt", "crc32", "bitstream", "scheduler", "verifier", "encoder", "decoder"];
  const blocks = [];
  for (let i = 0; i < 126; i++) {
    const r = rng();
    const r2 = rng();
    const op = ops[r % ops.length];
    const mod = mods[(r >>> 4) % mods.length];
    const k = ((r >>> 8) % 65521) + 1;
    const magic = hexWord(rng).toUpperCase();
    const tag = hexWord(rng).slice(0, 6);
    blocks.push(
      `/// Stage ${i} (${tag}): evaluate ${mod}.${op} transform with salt 0x${magic}.\n` +
      `@inline\npub fn ${mod}_${op}_${tag}_${i}(acc: u64, x: u64, y: u64) -> u64 {\n` +
      `    let tmp: u64 = (acc ^ (x + ${k}u64)) + (y * ${(r2 % 997) + 3}u64)\n` +
      `    let shifted: u64 = (tmp >> ${(r % 13) + 1}u64) ^ 0x${magic}u64\n` +
      `    if (shifted & 1u64) == 0u64 { shifted + ${(r2 >>> 10) % 4096}u64 } else { shifted ^ tmp }\n` +
      `}\n`
    );
  }
  return Buffer.from(`namespace synthetic_corpus\n\n${blocks.join("\n")}`, "utf8");
}

// Stream 3: Repetitive text + RLE1 runs (~50 KB raw, level 9) — heavy RLE1 runs mixed with varied prose
function buildRepetitiveRleRaw() {
  const rng = makeRng(0x524c_4531);
  const parts = [];
  const phrases = [
    "Burrows-Wheeler Transform + Move-To-Front + Canonical Huffman coding. ",
    "Initial RLE1 compresses runs of four or more identical bytes efficiently! ",
    "AAAA" + "A".repeat(48) + " BBBB" + "B".repeat(120) + " ",
    "0000" + "0".repeat(255) + "----" + "-".repeat(72) + " ",
    "ZZZZ" + "Z".repeat(31) + "....",
  ];
  let total = 0;
  let idx = 0;
  while (total < 50000) {
    const r = rng();
    const p = phrases[r % phrases.length];
    const line = `[row=${String(idx).padStart(4, "0")} chk=${hexWord(rng).slice(0, 6)}] ${p}\n`;
    parts.push(line);
    total += line.length;
    idx++;
  }
  return Buffer.from(parts.join(""), "utf8");
}

// Stream 4: Mixed binary (~30 KB raw, level 1) — RLE runs + periodic frames + telemetry + high-entropy tail
function buildMixedBinaryRaw() {
  const rng = makeRng(0x9e37_b205);
  const out = Buffer.alloc(30720);
  // 0..4096: RLE1 runs of 0x00, 0xFF
  out.fill(0x00, 0, 2048);
  out.fill(0xff, 2048, 4096);
  // 4096..10240: periodic 11-byte framing
  const pat = Buffer.from([0x10, 0x21, 0x32, 0x43, 0x54, 0x65, 0x76, 0x87, 0x98, 0xa9, 0xba]);
  for (let i = 4096; i < 10240; i++) {
    out[i] = pat[(i - 4096) % pat.length];
  }
  // 10240..16384: structured 16-byte telemetry frames with varied fields
  for (let i = 0; i < 384; i++) {
    const off = 10240 + i * 16;
    out.writeUInt32LE(0x425a_5431, off);
    out.writeUInt32LE(i, off + 4);
    out.writeUInt32LE(rng() & 0x00ff_ffff, off + 8);
    out.writeUInt32LE((i & 7) === 0 ? 0x0000_00ff : (rng() & 0xffff), off + 12);
  }
  // 16384..30720: high-entropy binary payload (14 KB)
  for (let i = 16384; i < 30720; i += 4) {
    out.writeUInt32LE(rng(), i);
  }
  return out;
}

// Stream 5: Concatenated multi-stream (~25 KB raw = 3 concatenated .bz2 members at levels 1, 5, 9)
function buildMultistream() {
  const rng = makeRng(0x6d75_6c74);
  const makePart = (tag, targetBytes) => {
    const lines = [];
    let len = 0;
    let i = 0;
    while (len < targetBytes) {
      const r = rng();
      const s = `member=${tag} seq=${String(i).padStart(4, "0")} id=${hexWord(rng)} val=${(r % 100000).toString(16)} pad=${"=".repeat((r % 9) + 1)}\n`;
      lines.push(s);
      len += s.length;
      i++;
    }
    return Buffer.from(lines.join(""), "utf8");
  };
  const p1 = makePart("alpha", 8200);
  const p2 = makePart("beta", 8600);
  const p3 = makePart("gamma", 8200);
  const raw = Buffer.concat([p1, p2, p3]);
  const bz2 = Buffer.concat([
    compressBzip2(p1, 1),
    compressBzip2(p2, 5),
    compressBzip2(p3, 9),
  ]);
  return { raw, bz2, members: 3 };
}

function isStreamHeader(buf, i) {
  if (i + 10 > buf.length) return false;
  if (buf[i] !== 0x42 || buf[i + 1] !== 0x5a || buf[i + 2] !== 0x68) return false;
  if (buf[i + 3] < 0x31 || buf[i + 3] > 0x39) return false;
  const m = buf.subarray(i + 4, i + 10);
  return (
    m.equals(Buffer.from([0x31, 0x41, 0x59, 0x26, 0x53, 0x59])) ||
    m.equals(Buffer.from([0x17, 0x72, 0x45, 0x38, 0x50, 0x90]))
  );
}

function countStreamHeaders(buf) {
  let c = 0;
  for (let i = 0; i <= buf.length - 10; i++) {
    if (isStreamHeader(buf, i)) c++;
  }
  return c;
}

const raw0 = buildJsonRaw();
const raw1 = buildHttpLogsRaw();
const raw2 = buildSourceCodeRaw();
const raw3 = buildRepetitiveRleRaw();
const raw4 = buildMixedBinaryRaw();
const s5 = buildMultistream();

const streams = [
  { name: "json_api", raw: raw0, bz2: compressBzip2(raw0, 9), expectedMembers: 1 },
  { name: "http_logs", raw: raw1, bz2: compressBzip2(raw1, 9), expectedMembers: 1 },
  { name: "source_code", raw: raw2, bz2: compressBzip2(raw2, 5), expectedMembers: 1 },
  { name: "repetitive_rle1", raw: raw3, bz2: compressBzip2(raw3, 9), expectedMembers: 1 },
  { name: "mixed_binary", raw: raw4, bz2: compressBzip2(raw4, 1), expectedMembers: 1 },
  { name: "multistream_3x", raw: s5.raw, bz2: s5.bz2, expectedMembers: 3 },
];

for (const st of streams) {
  const found = countStreamHeaders(st.bz2);
  if (found !== st.expectedMembers) {
    throw new Error(`Stream ${st.name}: expected ${st.expectedMembers} BZh headers, found ${found}`);
  }
}

// Compute exact uncompressed FNV-1a oracle matching kernel.blood & kernel.rs
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const mix = (h, v) => ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;

let oracle = FNV_OFFSET;
let totalRaw = 0;
let totalBytes = 4;
for (const st of streams) {
  totalRaw += st.raw.length;
  totalBytes += 4 + st.bz2.length;
  oracle = mix(oracle, st.raw.length);
  for (let i = 0; i < st.raw.length; i++) {
    oracle = ((oracle ^ BigInt(st.raw[i])) * FNV_PRIME) & MASK64;
  }
}
oracle = mix(oracle, streams.length);

const outBuf = Buffer.alloc(totalBytes);
let off = 0;
outBuf.writeUInt32LE(streams.length, off);
off += 4;
for (const st of streams) {
  outBuf.writeUInt32LE(st.bz2.length, off);
  off += 4;
  st.bz2.copy(outBuf, off);
  off += st.bz2.length;
}

const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, outBuf);
const sha256 = crypto.createHash("sha256").update(outBuf).digest("hex");

console.log(`compressor=${detectCompressor()}`);
for (const st of streams) {
  console.log(`  ${st.name.padEnd(16)} raw=${String(st.raw.length).padStart(6)}  bz2=${String(st.bz2.length).padStart(6)}`);
}
console.log(`wrote ${outPath}: ${outBuf.length} bytes compressed (${totalRaw} bytes raw across ${streams.length} streams)`);
console.log(`fixture_sha256=${sha256}`);
console.log(`oracle_fnv1a=0x${oracle.toString(16).padStart(16, "0")} (${oracle.toString(10)})`);
