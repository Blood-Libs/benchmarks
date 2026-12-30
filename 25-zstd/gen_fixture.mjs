#!/usr/bin/env node
// Deterministic fixture generator for 25-zstd benchmark (RFC 8878 Zstd roundtrip).
// Emits length-prefixed chunks: [u32_le count] followed by count * ([u32_le len] [raw bytes]).
// 100% self-contained, deterministic (xorshift32), zero external deps.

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

// Chunk 0: Structured JSON API response (~48 KiB) — Huffman + LZ77 + repeat offsets
function buildJsonChunk() {
  const rng = makeRng(0x5a53_5444);
  const statuses = ["active", "pending", "archived", "verified"];
  const regions = ["us-east-1", "eu-west-1", "sa-east-1", "ap-northeast-1"];
  const tagsPool = ["billing", "analytics", "edge", "realtime", "search", "cache", "wasm", "core"];
  const items = [];
  for (let i = 0; i < 240; i++) {
    const r1 = rng();
    const r2 = rng();
    const status = statuses[r1 % statuses.length];
    const region = regions[(r1 >>> 4) % regions.length];
    const t1 = tagsPool[r2 % tagsPool.length];
    const t2 = tagsPool[(r2 >>> 4) % tagsPool.length];
    const latency = ((r1 >>> 8) % 450) + 1;
    const score = (((r2 >>> 8) % 9900) / 100).toFixed(2);
    items.push(
      `{"id":"evt_${String(i).padStart(5, "0")}","tenant":"org_${String(i % 19).padStart(2, "0")}","status":"${status}","region":"${region}","latency_ms":${latency},"score":${score},"tags":["${t1}","${t2}"],"url":"https://api.example.org/v2/${region}/events/${i}?status=${status}"}`
    );
  }
  return Buffer.from(`{"schema":"v2.events","count":${items.length},"items":[${items.join(",")}]}\n`, "utf8");
}

// Chunk 1: Structured HTTP access logs (~40 KiB) — heavy prefix/substring repetition
function buildLogsChunk() {
  const rng = makeRng(0x1337_cafe);
  const methods = ["GET", "POST", "PUT", "DELETE"];
  const routes = [
    "/api/v1/catalog/items",
    "/api/v1/checkout/session",
    "/api/v1/search/query?q=widget&limit=25",
    "/api/v1/users/profile/settings",
    "/assets/bundle.v42.min.js",
    "/healthz",
  ];
  const codes = [200, 200, 200, 201, 204, 304, 400, 404, 503];
  const agents = [
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Safari/605.1.15",
    "blood-http-client/0.26 (+https://example.org/bot)",
  ];
  const lines = [];
  for (let i = 0; i < 240; i++) {
    const r = rng();
    const ip = `10.${(r >>> 0) & 31}.${(r >>> 5) & 63}.${((r >>> 11) % 250) + 1}`;
    const method = methods[(r >>> 19) % methods.length];
    const route = routes[(r >>> 21) % routes.length];
    const code = codes[(r >>> 24) % codes.length];
    const bytes = 128 + ((r >>> 10) % 65536);
    const ua = agents[(r >>> 28) % agents.length];
    const sec = String(i % 60).padStart(2, "0");
    const min = String(Math.floor(i / 60) % 60).padStart(2, "0");
    lines.push(`${ip} - - [30/Dec/2026:12:${min}:${sec} +0000] "${method} ${route} HTTP/2.0" ${code} ${bytes} "${ua}"`);
  }
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}

// Chunk 2: HTML5 document table (~28 KiB) — repetitive markup + prose
function buildHtmlChunk() {
  const rng = makeRng(0xabcd_1234);
  const rows = [];
  for (let i = 0; i < 140; i++) {
    const r = rng();
    const v1 = (r % 10000).toString(10);
    const v2 = (((r >>> 14) % 9999) / 100).toFixed(2);
    const cls = i % 2 === 0 ? "row-even" : "row-odd";
    rows.push(
      `<tr class="${cls}" data-idx="${i}"><td>pkg-${String(i).padStart(3, "0")}</td><td><code>0.2.${i % 9}</code></td><td class="num">${v1}</td><td class="num">${v2} ms</td><td><span class="badge ok">PASS</span></td></tr>`
    );
  }
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Benchmark Matrix</title></head><body><table><thead><tr><th>Package</th><th>Version</th><th>LOC</th><th>Time</th><th>Status</th></tr></thead><tbody>\n` +
    rows.join("\n") +
    `\n</tbody></table></body></html>\n`;
  return Buffer.from(html, "utf8");
}

// Chunk 3: Mixed RLE + overlapping periodic patterns + incompressible binary (~16 KiB)
function buildBinaryChunk() {
  const rng = makeRng(0x9e37_79b9);
  const out = Buffer.alloc(16384);
  // 0..4096: pure RLE zero + 0xAA runs
  out.fill(0x00, 0, 2048);
  out.fill(0xaa, 2048, 4096);
  // 4096..10240: short-period repeating pattern (exercises offset < match_len overlapping copy)
  const pat = Buffer.from([0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde]);
  for (let i = 4096; i < 10240; i++) {
    out[i] = pat[(i - 4096) % pat.length];
  }
  // 10240..14336: structured 16-byte telemetry frames with incrementing counters
  for (let i = 0; i < 256; i++) {
    const off = 10240 + i * 16;
    out.writeUInt32LE(0x5445_4c31, off);
    out.writeUInt32LE(i, off + 4);
    out.writeUInt32LE((i % 16) * 1000, off + 8);
    out.writeUInt32LE(0x0000_00ff, off + 12);
  }
  // 14336..16384: high-entropy pseudo-random tail
  for (let i = 14336; i < 16384; i += 4) {
    out.writeUInt32LE(rng(), i);
  }
  return out;
}

const chunks = [buildJsonChunk(), buildLogsChunk(), buildHtmlChunk(), buildBinaryChunk()];
let totalBytes = 4;
for (const c of chunks) totalBytes += 4 + c.length;

const buf = Buffer.alloc(totalBytes);
let off = 0;
buf.writeUInt32LE(chunks.length, off);
off += 4;
for (const c of chunks) {
  buf.writeUInt32LE(c.length, off);
  off += 4;
  c.copy(buf, off);
  off += c.length;
}

const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, buf);
console.log(
  `wrote ${outPath}: ${buf.length} bytes (${chunks.length} chunks: ${chunks.map((c) => c.length).join(", ")})`
);
