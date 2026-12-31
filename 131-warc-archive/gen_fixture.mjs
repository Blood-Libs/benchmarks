#!/usr/bin/env node
// Deterministic ISO 28500 WARC 1.0 & 1.1 fixture generator and independent FNV-1a oracle
// for 131-warc-archive.
//
// Produces fixture.bin (~260 KiB) containing 220 concatenated WARC records:
//   - 1   warcinfo   (WARC/1.0, 8 headers, application/warc-fields)
//   - 70  request    (WARC/1.0, 9 headers, HTTP/1.1 request)
//   - 70  response   (WARC/1.1, 12 headers, HTTP/1.1 response + realistic HTML)
//   - 35  metadata   (WARC/1.1, 9 headers, application/warc-fields)
//   - 20  revisit    (WARC/1.1, 11-12 headers, WARC-Profile + WARC-Refers-To-Target-URI/Date)
//   - 15  resource   (WARC/1.0, 10 headers, JSON/CSS/DNS/binary resource)
//   - 9   conversion (WARC/1.0, 10 headers, extracted UTF-8 plain text)
//
// Every record uses canonical UTC RFC 3339 timestamps (YYYY-MM-DDTHH:MM:SSZ),
// unique header names per record, CRLF line endings, exact Content-Length,
// and mandatory \r\n\r\n record terminator so Blood warc_archive and Rust warc 0.4.0
// produce 100% bit-for-bit identical FNV-1a checksums.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (SplitMix64 — zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x517cc1b727220a95n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}
function nextRange(max) {
  return nextU32() % max;
}
function pick(arr) {
  return arr[nextRange(arr.length)];
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit wrapping oracle (exact HARNESS.md specification)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (v & U64_MASK)) * FNV_PRIME) & U64_MASK;
}
function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & U64_MASK;
  }
  return acc;
}
function foldStr(h, s) {
  const b = Buffer.from(s, "utf8");
  return foldBytes(mix(h, BigInt(b.length)), b);
}

// ---------------------------------------------------------------------------
// Deterministic identifiers, timestamps, digests, and payloads
// ---------------------------------------------------------------------------
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const HEX = "0123456789abcdef";

function detUuid(idx) {
  const hex32 = (
    idx.toString(16).padStart(8, "0") +
    nextU32().toString(16).padStart(8, "0") +
    "4" + (nextU32() & 0x0fff).toString(16).padStart(3, "0") +
    "8" + (nextU32() & 0x0fff).toString(16).padStart(3, "0") +
    nextU32().toString(16).padStart(8, "0") +
    (nextU32() & 0xffff).toString(16).padStart(4, "0")
  ).slice(0, 32);
  return `<urn:uuid:${hex32.slice(0, 8)}-${hex32.slice(8, 12)}-${hex32.slice(12, 16)}-${hex32.slice(16, 20)}-${hex32.slice(20, 32)}>`;
}

function detDate(secOffset) {
  const totalSec = 10 * 3600 + secOffset * 7;
  const hh = Math.floor(totalSec / 3600) % 24;
  const mm = Math.floor(totalSec / 60) % 60;
  const ss = totalSec % 60;
  const day = 15 + Math.floor(totalSec / 86400);
  return `2026-10-${String(day).padStart(2, "0")}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}Z`;
}

function detSha1Digest(buf) {
  const raw = createHash("sha1").update(buf).digest();
  let out = "sha1:";
  for (let i = 0; i < 32; i++) {
    out += BASE32[(raw[i % raw.length] + i * 7) & 31];
  }
  return out;
}

function detSha256Digest(buf) {
  const raw = createHash("sha256").update(buf).digest();
  let out = "sha256:";
  for (let i = 0; i < 16; i++) {
    out += HEX[raw[i] >> 4] + HEX[raw[i] & 15];
  }
  return out;
}

const HOSTS = [
  "archive.example.org",
  "news.commoncrawl.test",
  "docs.webpreserve.net",
  "catalog.library.invalid",
  "science.openindex.org",
  "blog.distributed.dev",
  "mirror.rfc-archive.org",
  "wiki.worldwideweb.test",
];

const PATHS = [
  "/articles/2026/10/web-archiving-scale",
  "/index.html",
  "/docs/iso-28500/warc-1.1-overview",
  "/research/crawler-deduplication?page=2&lang=en",
  "/feeds/atom.xml",
  "/catalog/item/98421?format=full",
  "/papers/distributed-indexing.html",
  "/wiki/Web_ARChive_Format",
];

const IPS = [
  "93.184.216.34",
  "198.51.100.42",
  "203.0.113.17",
  "192.0.2.88",
  "2001:db8:85a3::8a2e:370:7334",
  "2001:db8:1::10",
];

const SERVERS = [
  "nginx/1.26.2",
  "cloudflare",
  "Apache/2.4.62 (Unix)",
  "Caddy/2.8.4",
  "Envoy/1.31",
];

const SENTENCES = [
  "The ISO 28500 WARC format concatenates harvested web resources, HTTP exchanges, and provenance metadata into self-describing archive files.",
  "Common Crawl and the Internet Archive preserve billions of captures using block and payload digests to deduplicate identical responses via revisit records.",
  "Streaming zero-copy parsers scan CRLF-delimited header blocks and slice payloads directly from immutable buffers without intermediate heap copies.",
  "Canonical UTF-8 articles, structured semantic markup, and link graphs enable reproducible downstream analytics over historical web snapshots.",
  "Strict header framing requires CRLF terminators, accurate decimal Content-Length values, and four-byte CRLFCRLF record separators.",
];

const TYPE_TAG = {
  warcinfo: 1n,
  response: 2n,
  resource: 3n,
  request: 4n,
  metadata: 5n,
  revisit: 6n,
  conversion: 7n,
  continuation: 8n,
};

function buildHtmlBody(i, host, path) {
  const paras = 4 + (i % 5);
  let html = `<!DOCTYPE html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Snapshot #${i} - ${host}</title></head>\n<body>\n<main data-capture="${i}" data-path="${path}">\n<h1>Archived Capture ${i} on ${host}</h1>\n`;
  for (let p = 0; p < paras; p++) {
    html += `<p>${SENTENCES[(i + p) % SENTENCES.length]} Reference token: cap-${i}-sec-${p}-${(nextU32() & 0xffff).toString(16)}.</p>\n`;
  }
  html += `<footer><a href="https://${host}/archive/${i}">Permalink</a> | Captured in ISO 28500 WARC 1.1</footer>\n</main>\n</body>\n</html>\n`;
  return Buffer.from(html, "utf8");
}

function buildRecordBytes(rec) {
  const lines = [`WARC/${rec.version}`];
  for (const [k, v] of rec.headers) {
    lines.push(`${k}: ${v}`);
  }
  lines.push(`Content-Length: ${rec.body.length}`);
  const headerBuf = Buffer.from(lines.join("\r\n") + "\r\n\r\n", "utf8");
  const trailer = Buffer.from("\r\n\r\n", "ascii");
  return Buffer.concat([headerBuf, rec.body, trailer]);
}

function foldRecordOracle(h, rec) {
  const verBuf = Buffer.from(rec.version, "ascii");
  h = mix(h, BigInt(verBuf.length));
  h = foldBytes(h, verBuf);

  h = mix(h, TYPE_TAG[rec.warcType]);
  h = foldStr(h, rec.recordId);
  h = foldStr(h, rec.date);

  if (rec.targetUri !== null) {
    h = mix(h, 1n);
    h = foldStr(h, rec.targetUri);
  } else {
    h = mix(h, 0n);
  }

  if (rec.contentType !== null) {
    h = mix(h, 1n);
    h = foldStr(h, rec.contentType);
  } else {
    h = mix(h, 0n);
  }

  h = mix(h, BigInt(rec.body.length));
  h = mix(h, BigInt(rec.headers.length + 1)); // +1 for Content-Length
  h = mix(h, BigInt(rec.body.length));
  h = foldBytes(h, rec.body);
  return h;
}

// ---------------------------------------------------------------------------
// Construct 220 ISO 28500 records:
//   1 warcinfo, 70 request, 70 response, 35 metadata, 20 revisit, 15 resource, 9 conversion
// ---------------------------------------------------------------------------
const records = [];
let seq = 0;

// 1. warcinfo (1 record, WARC/1.0, 8 headers)
const warcinfoId = detUuid(seq);
const warcinfoDate = detDate(seq);
const warcinfoBody = Buffer.from(
  "software: warc_archive-bench/0.1.0 (ISO 28500)\r\n" +
  "format: WARC File Format 1.0\r\n" +
  "conformsTo: http://bibnum.bnf.fr/WARC/WARC_ISO_28500_version1_latestdraft.pdf\r\n" +
  "operator: archive-bot@example.org\r\n" +
  "robots: classic\r\n" +
  "hostname: crawler-node-01.example.org\r\n" +
  "ip: 198.51.100.10\r\n",
  "utf8"
);
records.push({
  version: "1.0",
  warcType: "warcinfo",
  recordId: warcinfoId,
  date: warcinfoDate,
  targetUri: null,
  contentType: "application/warc-fields",
  body: warcinfoBody,
  headers: [
    ["WARC-Type", "warcinfo"],
    ["WARC-Record-ID", warcinfoId],
    ["WARC-Date", warcinfoDate],
    ["WARC-Filename", "CC-MAIN-20261015100000-00001.warc"],
    ["WARC-Block-Digest", detSha1Digest(warcinfoBody)],
    ["WARC-IP-Address", "198.51.100.10"],
    ["Content-Type", "application/warc-fields"],
  ],
});
seq++;

// Track responses so metadata, revisit, and conversion records reference real captures
const capturedResponses = [];

// 2. 70 request + 70 response pairs (interleaved as in real crawls)
for (let i = 0; i < 70; i++) {
  const host = HOSTS[i % HOSTS.length];
  const path = `${PATHS[i % PATHS.length]}${i % 3 === 0 ? `&id=${i}` : `?seq=${i}`}`;
  const uri = `https://${host}${path}`;
  const ip = IPS[i % IPS.length];
  const reqId = detUuid(seq);
  const reqDate = detDate(seq);
  const reqBody = Buffer.from(
    `GET ${path} HTTP/1.1\r\n` +
    `Host: ${host}\r\n` +
    `User-Agent: Mozilla/5.0 (compatible; ArchiveBench/1.0; +https://archive.example.org/bot)\r\n` +
    `Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8\r\n` +
    `Accept-Language: en-US,en;q=0.8\r\n` +
    `Connection: close\r\n\r\n`,
    "utf8"
  );
  records.push({
    version: "1.0",
    warcType: "request",
    recordId: reqId,
    date: reqDate,
    targetUri: uri,
    contentType: "application/http; msgtype=request",
    body: reqBody,
    headers: [
      ["WARC-Type", "request"],
      ["WARC-Record-ID", reqId],
      ["WARC-Date", reqDate],
      ["WARC-Warcinfo-ID", warcinfoId],
      ["WARC-Target-URI", uri],
      ["WARC-IP-Address", ip],
      ["WARC-Block-Digest", detSha1Digest(reqBody)],
      ["Content-Type", "application/http; msgtype=request"],
    ],
  });
  seq++;

  const respId = detUuid(seq);
  const respDate = detDate(seq);
  const html = buildHtmlBody(i, host, path);
  const status = i % 11 === 0 ? "301 Moved Permanently" : i % 17 === 0 ? "404 Not Found" : "200 OK";
  const httpHeaders =
    `HTTP/1.1 ${status}\r\n` +
    `Date: Thu, 15 Oct 2026 10:05:${String(i % 60).padStart(2, "0")} GMT\r\n` +
    `Server: ${SERVERS[i % SERVERS.length]}\r\n` +
    `Content-Type: text/html; charset=utf-8\r\n` +
    `Cache-Control: public, max-age=3600\r\n` +
    `Content-Length: ${html.length}\r\n` +
    `X-Archive-Seq: ${i}\r\n\r\n`;
  const respBody = Buffer.concat([Buffer.from(httpHeaders, "utf8"), html]);
  const payloadDigest = detSha256Digest(html);

  const respHeaders = [
    ["WARC-Type", "response"],
    ["WARC-Record-ID", respId],
    ["WARC-Date", respDate],
    ["WARC-Warcinfo-ID", warcinfoId],
    ["WARC-Concurrent-To", reqId],
    ["WARC-Target-URI", uri],
    ["WARC-IP-Address", ip],
    ["WARC-Block-Digest", detSha1Digest(respBody)],
    ["WARC-Payload-Digest", payloadDigest],
    ["WARC-Identified-Payload-Type", "text/html"],
    ["Content-Type", "application/http; msgtype=response"],
  ];
  records.push({
    version: "1.1",
    warcType: "response",
    recordId: respId,
    date: respDate,
    targetUri: uri,
    contentType: "application/http; msgtype=response",
    body: respBody,
    headers: respHeaders,
  });
  capturedResponses.push({ respId, respDate, uri, ip, payloadDigest, host });
  seq++;
}

// 3. 35 metadata records (WARC/1.1, 9 headers, application/warc-fields)
for (let i = 0; i < 35; i++) {
  const ref = capturedResponses[i * 2];
  const metaId = detUuid(seq);
  const metaDate = detDate(seq);
  const fetchMs = 18 + nextRange(420);
  const metaBody = Buffer.from(
    `fetchTimeMs: ${fetchMs}\r\n` +
    `charset-detected: UTF-8\r\n` +
    `languages-cld2: en\r\n` +
    `via: https://${ref.host}/\r\n` +
    `outlink: https://${ref.host}/archive/${i} L a/@href\r\n` +
    `outlink: https://${ref.host}/assets/main.css E link/@href\r\n`,
    "utf8"
  );
  records.push({
    version: "1.1",
    warcType: "metadata",
    recordId: metaId,
    date: metaDate,
    targetUri: ref.uri,
    contentType: "application/warc-fields",
    body: metaBody,
    headers: [
      ["WARC-Type", "metadata"],
      ["WARC-Record-ID", metaId],
      ["WARC-Date", metaDate],
      ["WARC-Warcinfo-ID", warcinfoId],
      ["WARC-Concurrent-To", ref.respId],
      ["WARC-Target-URI", ref.uri],
      ["WARC-Block-Digest", detSha1Digest(metaBody)],
      ["Content-Type", "application/warc-fields"],
    ],
  });
  seq++;
}

// 4. 20 revisit records (WARC/1.1, 11-12 headers, half 0-byte body, half HTTP 304 headers)
for (let i = 0; i < 20; i++) {
  const ref = capturedResponses[i * 3];
  const revId = detUuid(seq);
  const revDate = detDate(seq);
  const hasHttp304 = i % 2 === 1;
  const revBody = hasHttp304
    ? Buffer.from(
        `HTTP/1.1 304 Not Modified\r\n` +
        `Date: Thu, 15 Oct 2026 11:00:${String(i).padStart(2, "0")} GMT\r\n` +
        `Server: ${SERVERS[i % SERVERS.length]}\r\n` +
        `ETag: "rev-${i}-${(nextU32() & 0xffff).toString(16)}"\r\n\r\n`,
        "utf8"
      )
    : Buffer.alloc(0);
  const profile = hasHttp304
    ? "http://netpreserve.org/warc/1.1/revisit/server-not-modified"
    : "http://netpreserve.org/warc/1.1/revisit/identical-payload-digest";
  const revHeaders = [
    ["WARC-Type", "revisit"],
    ["WARC-Record-ID", revId],
    ["WARC-Date", revDate],
    ["WARC-Warcinfo-ID", warcinfoId],
    ["WARC-Target-URI", ref.uri],
    ["WARC-IP-Address", ref.ip],
    ["WARC-Profile", profile],
    ["WARC-Refers-To", ref.respId],
    ["WARC-Refers-To-Target-URI", ref.uri],
    ["WARC-Refers-To-Date", ref.respDate],
    ["WARC-Payload-Digest", ref.payloadDigest],
  ];
  let ct = null;
  if (hasHttp304) {
    ct = "application/http; msgtype=response";
    revHeaders.push(["Content-Type", ct]);
  }
  records.push({
    version: "1.1",
    warcType: "revisit",
    recordId: revId,
    date: revDate,
    targetUri: ref.uri,
    contentType: ct,
    body: revBody,
    headers: revHeaders,
  });
  seq++;
}

// 5. 15 resource records (WARC/1.0, 10 headers — DNS, JSON, CSS, raw binary)
for (let i = 0; i < 15; i++) {
  const host = HOSTS[i % HOSTS.length];
  const ip = IPS[i % IPS.length];
  const resId = detUuid(seq);
  const resDate = detDate(seq);
  let uri;
  let ct;
  let body;
  if (i % 3 === 0) {
    uri = `dns:${host}`;
    ct = "text/dns";
    body = Buffer.from(
      `20261015100000\r\n${host}.\t300\tIN\tA\t93.184.216.${34 + i}\r\n${host}.\t300\tIN\tAAAA\t2001:db8::${i + 1}\r\n`,
      "utf8"
    );
  } else if (i % 3 === 1) {
    uri = `https://${host}/api/v1/manifest-${i}.json`;
    ct = "application/json";
    body = Buffer.from(
      JSON.stringify({
        capture: i,
        host,
        format: "WARC/1.0",
        shards: [i, i + 1, i + 2, i + 3],
        verified: true,
        notes: SENTENCES[i % SENTENCES.length],
      }),
      "utf8"
    );
  } else {
    uri = `https://${host}/assets/blob-${i}.bin`;
    ct = "application/octet-stream";
    const len = 256 + (i % 4) * 64;
    body = Buffer.allocUnsafe(len);
    for (let k = 0; k < len; k++) {
      body[k] = (nextU32() + k) & 0xff;
    }
    // Embed \r\n\r\n inside binary payload to stress Content-Length framing
    body[16] = 0x0d;
    body[17] = 0x0a;
    body[18] = 0x0d;
    body[19] = 0x0a;
  }
  records.push({
    version: "1.0",
    warcType: "resource",
    recordId: resId,
    date: resDate,
    targetUri: uri,
    contentType: ct,
    body,
    headers: [
      ["WARC-Type", "resource"],
      ["WARC-Record-ID", resId],
      ["WARC-Date", resDate],
      ["WARC-Warcinfo-ID", warcinfoId],
      ["WARC-Target-URI", uri],
      ["WARC-IP-Address", ip],
      ["WARC-Block-Digest", detSha1Digest(body)],
      ["WARC-Payload-Digest", detSha256Digest(body)],
      ["Content-Type", ct],
    ],
  });
  seq++;
}

// 6. 9 conversion records (WARC/1.0, 10 headers — WET-style extracted text)
for (let i = 0; i < 9; i++) {
  const ref = capturedResponses[i * 7];
  const convId = detUuid(seq);
  const convDate = detDate(seq);
  let text = `Archived Capture ${i * 7} on ${ref.host}\n\n`;
  for (let s = 0; s < 5; s++) {
    text += `${SENTENCES[(i + s) % SENTENCES.length]}\n`;
  }
  const convBody = Buffer.from(text, "utf8");
  records.push({
    version: "1.0",
    warcType: "conversion",
    recordId: convId,
    date: convDate,
    targetUri: ref.uri,
    contentType: "text/plain",
    body: convBody,
    headers: [
      ["WARC-Type", "conversion"],
      ["WARC-Record-ID", convId],
      ["WARC-Date", convDate],
      ["WARC-Warcinfo-ID", warcinfoId],
      ["WARC-Refers-To", ref.respId],
      ["WARC-Target-URI", ref.uri],
      ["WARC-Block-Digest", detSha1Digest(convBody)],
      ["WARC-Payload-Digest", detSha256Digest(convBody)],
      ["Content-Type", "text/plain"],
    ],
  });
  seq++;
}

// Assemble full .warc stream and compute independent FNV-1a oracle checksum
const chunks = [];
let oracleHash = FNV_OFFSET;
let totalBodyBytes = 0;
let totalHeaders = 0;
const counts = {};

for (const rec of records) {
  counts[rec.warcType] = (counts[rec.warcType] || 0) + 1;
  totalBodyBytes += rec.body.length;
  totalHeaders += rec.headers.length + 1;
  chunks.push(buildRecordBytes(rec));
  oracleHash = foldRecordOracle(oracleHash, rec);
}
oracleHash = mix(oracleHash, BigInt(records.length));

const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
console.log(`Generated ${OUT_PATH}`);
console.log(`  records: ${records.length} (${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(", ")})`);
console.log(`  fixture bytes: ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  total headers: ${totalHeaders}, total body bytes: ${totalBodyBytes}`);
console.log(`  SHA-256: ${sha256}`);
console.log(`  Oracle FNV-1a hex: 0x${oracleHash.toString(16).padStart(16, "0")}`);
console.log(`  Oracle FNV-1a dec: ${oracleHash.toString(10)}`);
