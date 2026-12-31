#!/usr/bin/env node
// Deterministic fixture generator for 331-memchr benchmark.
// Produces _bench/331-memchr/fixture.bin (~1.5 MiB) containing 5 realistic
// scanning corpora (HTTP logs, JSON/HTML stream, source code, DNA/binary,
// and adversarial periodic Two-Way stress buffer). Zero Math.random(), zero timestamps.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic xorshift32 PRNG
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

function buildHttpLogs(targetBytes) {
  const rng = makeRng(0x3310_0001);
  const methods = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD"];
  const paths = [
    "/api/v2/orders?status=pending&region=us-east",
    "/api/v2/catalog/items/98421?expand=pricing",
    "/api/v2/users/profile/settings",
    "/healthz/live",
    "/static/assets/app-9a8b7c.css",
    "/v1/search?q=wireless+keyboard&sort=price",
    "/webhooks/stripe/invoice_paid",
    "/api/v2/metrics/ingest?batch=64",
  ];
  const statuses = ["200", "200", "200", "201", "204", "304", "400", "404", "500", "503"];
  const agents = [
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
    "curl/8.7.1",
    "Go-http-client/2.0",
    "EdgeProxy/4.12 (compatible; healthcheck)",
  ];
  const chunks = [];
  let total = 0;
  let lineNo = 0;
  while (total < targetBytes) {
    const m = methods[rng() % methods.length];
    const p = paths[rng() % paths.length];
    const st = statuses[rng() % statuses.length];
    const ua = agents[rng() % agents.length];
    const lat = 1 + (rng() % 950);
    const bytes = 128 + (rng() % 32000);
    const ip3 = 1 + (rng() % 250);
    const ip4 = 1 + (rng() % 250);
    let extra = "";
    if (lineNo % 97 === 41) {
      extra = " trace=X-Trace-Fail-991 retry=1";
    } else if (lineNo % 211 === 103) {
      extra = " alert=CRITICAL_TIMEOUT_EVENT";
    }
    const line = `10.42.${ip3}.${ip4} - - [2026-12-31T18:00:00Z] "${m} ${p} HTTP/1.1" ${st} ${bytes} ${lat}ms "${ua}"${extra}\n`;
    const buf = Buffer.from(line, "utf8");
    chunks.push(buf);
    total += buf.length;
    lineNo++;
  }
  return Buffer.concat(chunks, total).subarray(0, targetBytes);
}

function buildJsonHtml(targetBytes) {
  const rng = makeRng(0x3310_0002);
  const tags = ["div", "span", "section", "article", "li", "p"];
  const roles = ["card", "banner", "header", "item-row", "summary", "badge"];
  const chunks = [];
  let total = 0;
  let rec = 0;
  while (total < targetBytes) {
    const tag = tags[rng() % tags.length];
    const role = roles[rng() % roles.length];
    const id = 10000 + (rng() % 89999);
    const score = rng() % 10000;
    const urlPart =
      rec % 83 === 19
        ? "https://cdn.example.net/v4/assets/bundle-9f3a2c.js"
        : `https://static.example.org/img/item_${id}.webp`;
    const attrPart =
      rec % 67 === 11
        ? 'data-component-hydration="v3-ready"'
        : `data-slot="slot-${id % 37}"`;
    const line = `{"id":${id},"score":${score},"esc":"quote:\\"path\\\\v2\\"","html":"<${tag} class=\\"${role}\\" ${attrPart}>A &amp; B &lt; C &gt; D <a href=\\"${urlPart}\\">go</a></${tag}>"}\n`;
    const buf = Buffer.from(line, "utf8");
    chunks.push(buf);
    total += buf.length;
    rec++;
  }
  return Buffer.concat(chunks, total).subarray(0, targetBytes);
}

function buildSourceCode(targetBytes) {
  const rng = makeRng(0x3310_0003);
  const names = [
    "scan_window", "decode_frame", "verify_header", "parse_record",
    "advance_cursor", "merge_bucket", "flush_buffer", "check_bounds",
  ];
  const chunks = [];
  let total = 0;
  let idx = 0;
  while (total < targetBytes) {
    const fnName = idx % 71 === 23 ? "search_chunk" : names[rng() % names.length];
    const k = 16 + (rng() % 240);
    const m = rng() % 65536;
    const body =
      `// block ${idx}: deterministic parser routine\n` +
      `pub fn ${fnName}(buf: [u8], at: u64) -> u64 {\n` +
      `    let acc: u64 = ${k}u64 + ${m}u64\n` +
      `    if at < buf.len() { acc ^ buf[at].to_u64() } else { acc }\n` +
      `}\n`;
    const buf = Buffer.from(body, "utf8");
    chunks.push(buf);
    total += buf.length;
    idx++;
  }
  return Buffer.concat(chunks, total).subarray(0, targetBytes);
}

function buildDnaBinary(targetBytes) {
  const rng = makeRng(0x3310_0004);
  const out = Buffer.allocUnsafe(targetBytes);
  const dna = [65, 67, 71, 84]; // A, C, G, T
  // First half: DNA bases with embedded GATTACAGATTACA motifs
  const half = targetBytes >> 1;
  for (let i = 0; i < half; i++) {
    out[i] = dna[rng() & 3];
  }
  const motif = Buffer.from("GATTACAGATTACA", "ascii");
  for (let pos = 1024; pos + motif.length < half; pos += 4093) {
    motif.copy(out, pos);
  }
  // Second half: binary bytes 0x00..0xff (excluding rare 0x51 'Q' so 'Q' is absent in full seg!)
  for (let i = half; i < targetBytes; i++) {
    let b = rng() & 0xff;
    if (b === 0x51) b = 0x52;
    out[i] = b;
  }
  return out;
}

function buildAdversarial(targetBytes) {
  // Periodic torture buffer designed to trigger false-positive storms in packed-pair
  // prefilters and exercise Crochemore-Perrin Two-Way guaranteed O(n+m) fallback!
  const out = Buffer.allocUnsafe(targetBytes);
  const split = targetBytes >> 1;
  // First half: repeating "ab" with a single 48-byte periodic match at end of half
  for (let i = 0; i < split; i++) {
    out[i] = (i & 1) === 0 ? 97 : 98; // 'a', 'b'
  }
  // Place needle48 = "ab"*23 + "aa" near end of first half (offset split - 64)
  const n48Pos = split - 64;
  out[n48Pos + 46] = 97;
  out[n48Pos + 47] = 97;

  // Second half: repeating "ab" alternating with "aaa...a" runs + 30-byte periodic needle at end
  for (let i = split; i < targetBytes; i++) {
    out[i] = ((i - split) % 3 === 2) ? 98 : 97; // "aab" repeats
  }
  // Place needle30 = "a"*28 + "ba" near end of second half (offset targetBytes - 48)
  const n30Pos = targetBytes - 48;
  for (let j = 0; j < 28; j++) out[n30Pos + j] = 97;
  out[n30Pos + 28] = 98;
  out[n30Pos + 29] = 97;
  return out;
}

const segs = [
  buildHttpLogs(512 * 1024),
  buildJsonHtml(384 * 1024),
  buildSourceCode(256 * 1024),
  buildDnaBinary(256 * 1024),
  buildAdversarial(128 * 1024),
];

// Header: 4B magic "MCHR" + 4B n_segs + n_segs * (4B offset + 4B len) = 48 bytes
const headerLen = 8 + segs.length * 8;
const header = Buffer.alloc(headerLen);
header.write("MCHR", 0, 4, "ascii");
header.writeUInt32LE(segs.length, 4);

let curOffset = headerLen;
for (let i = 0; i < segs.length; i++) {
  header.writeUInt32LE(curOffset, 8 + i * 8);
  header.writeUInt32LE(segs[i].length, 8 + i * 8 + 4);
  curOffset += segs[i].length;
}

const full = Buffer.concat([header, ...segs], curOffset);
fs.writeFileSync(OUT_PATH, full);

const sha = crypto.createHash("sha256").update(full).digest("hex");
console.log(`wrote ${OUT_PATH} (${full.length} bytes) sha256=${sha}`);
