#!/usr/bin/env node
// Deterministic fixture generator for 338-linkify benchmark (Blood vs Rust).
// Produces _bench/338-linkify/fixture.bin (~256 KiB realistic plain-text corpus).

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG (fixed seed, zero Math.random / Date usage).
let state = 0x3380_cafe;
function nextU32() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (t ^ (t >>> 14)) >>> 0;
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}

const PROSE_PARAGRAPHS = [
  "The transport layer buffers incoming frames until a full header arrives, then dispatches work across worker queues without allocating temporary scratch space on the critical path.",
  "During quarterly capacity planning we reviewed latency percentiles across all regional clusters and confirmed that tail spikes correlated with background compaction rather than request fanout.",
  "Documentation writers should keep sentences concise, avoid nested parenthetical remarks where a separate bullet works better, and check every code example before tagging a release candidate.",
  "Benchmarks run in isolated containers with fixed seeds, deterministic binary fixtures, and strict checksum verification so every byte of output matches across native and WebAssembly targets.",
];

const CHAT_LINES = [
  "[09:14:22] alice: check out (https://en.wikipedia.org/wiki/Rust_(programming_language)) and [linkify docs](https://docs.rs/linkify/0.12.0/linkify/), then ping bob@corp.example.org!",
  "[09:15:07] bob: saw that, also comparing http://example.org/a(b)/c[d]/e{f} with 'https://example.org/it's' and \"https://example.org/quoted\".",
  "[09:16:41] carol: reminder that 12:34:56 and foo:bar and std::io::Error are NOT links, while file:///var/log/service.log and upi://pay?pa=shop&pn=demo are valid schemes.",
  "[09:18:03] dave: can someone check https://user:pass@example.com:8080/hi?ref=chat&mode=fast#section-2? Thanks! Also test@example.com.",
  "[09:20:19] erin: weird punctuation check: ((https://example.org/foo_(bar))). and https://example.org/!/test and https://example.org/test!/a;",
];

const MARKDOWN_BLOCKS = [
  "## Release v2.4.1\n- Mirror: https://cdn.example.net/releases/v2.4.1/archive.tar.gz.\n- Checksums: github.com/acme/project/releases/tag/v2.4.1 (see notes).\n- HTML snippet: <a href=\"https://example.org/download?v=2.4.1\">Download</a>\n",
  "### Networking & IPv6 Notes\n- Local probe: http://127.0.0.1:8080/health and 1.0.0.0/status\n- Loopback v6: https://[::1]:8443/v2/status and http://[2001:db8::1]/index.html\n- Link-local zone: http://[fe80::1%eth0]:443/api/data?query=1 and http://[fe80::1%25eth0]/api/data\n- IPv4-mapped: http://[::ffff:192.0.2.128]:80/index.html\n",
  "### Internationalization (IRI & Unicode)\n- Domain: https://üñîçøðé.com/ä/café and http://xn--c1h.example.com/\n- Emoji path: https://example.org/\u{1F600}/overview and example.org/\u{A2}/\n- NBSP boundary: see https://example.com\u{00A0}now and mail:\u{00A0}üñîçøðé@example.org\u{00A0}today.\n",
  "### Issue Tracker & False Positives\nVersion v1.2.3 failed on 1.0.0 and 1.0.0.0.0 with error 1abc://bad.example.com.\nIgnore foo.not_a_tld~ and a.b-.com and -a.com and www.example..com.\nMentions: @alice @bob @me@a.com info@v1.1.1 a@b foo.@example.com http://[]/ http://[this-is-not-hex]/.\n",
];

const EMAIL_THREADS = [
  "From: alice.smith+ops@sub.example.co.uk\nTo: ops-team@example.org, sec_alerts@corp.example.net\nCc: root@localhost, admin@internal, build-bot@ci.example.dev.\nSubject: Re: Deployment status (example.com/status)\n\nHi team,\nPlease review docs.example.org/runbook/incident-42 and 9292.nl/reizen before 14:30:00 UTC.\n",
  "From: support@example.io\nReply-To: billing+eu@example.io\nBody: Contact (help@example.org) or \"legal@example.org\"; escalate urgent issues to oncall@pager.example.com,backup@pager.example.com.\nNo-scheme refs: www.foobar.co/path?x=1&y=2 and a12.b-c.com/items/99.\n",
];

const parts = [];
let totalBytes = 0;
const TARGET_BYTES = 256 * 1024;

// Always include every template at least once up front so coverage is deterministic.
for (const arr of [CHAT_LINES, MARKDOWN_BLOCKS, EMAIL_THREADS, PROSE_PARAGRAPHS]) {
  for (const s of arr) {
    const line = s + "\n";
    parts.push(line);
    totalBytes += Buffer.byteLength(line, "utf8");
  }
}

let blockIdx = 0;
while (totalBytes < TARGET_BYTES) {
  let chunk;
  const r = nextU32() % 10;
  if (r < 4) {
    // 40% plain prose (exercises SIMD u8x32 trigger skipping)
    chunk = `[section-${blockIdx}] ${pick(PROSE_PARAGRAPHS)} ${pick(PROSE_PARAGRAPHS)}\n`;
  } else if (r < 6) {
    chunk = `${pick(CHAT_LINES)}\n`;
  } else if (r < 8) {
    chunk = `${pick(MARKDOWN_BLOCKS)}\n`;
  } else {
    chunk = `${pick(EMAIL_THREADS)}\n`;
  }
  parts.push(chunk);
  totalBytes += Buffer.byteLength(chunk, "utf8");
  blockIdx += 1;
}

const textBuf = Buffer.from(parts.join(""), "utf8");
const header = Buffer.alloc(8);
header.write("LKFY", 0, 4, "ascii");
header.writeUInt32LE(textBuf.length, 4);

const out = Buffer.concat([header, textBuf]);
writeFileSync(OUT_PATH, out);

const sha256 = createHash("sha256").update(out).digest("hex");
console.log(`wrote ${OUT_PATH} (${out.length} bytes, payload=${textBuf.length} bytes, sha256=${sha256})`);
