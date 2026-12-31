#!/usr/bin/env node
// Deterministic benchmark fixture generator + independent upstream oracle for `316-html-escape`.
// Reads `_upstream/html-escape-0.3.1/src/decode/html_entity/tables.rs` directly, implements
// an independent JS reference oracle matching `html-escape 0.3.1` bit-for-bit, emits
// `_bench/316-html-escape/fixture.bin`, and prints exact fixture size, SHA-256, and FNV-1a checksum.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPSTREAM_TABLES = path.resolve(
  __dirname,
  "../../316-html-escape/_upstream/html-escape-0.3.1/src/decode/html_entity/tables.rs"
);
const OUT_BIN = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// 1. Deterministic PRNG (Mulberry32 — no Math.random, no clock/date)
// ---------------------------------------------------------------------------
let prngState = 0x3160_e5ca >>> 0;
function nextU32() {
  prngState = (prngState + 0x6d2b79f5) >>> 0;
  let t = Math.imul(prngState ^ (prngState >>> 15), 1 | prngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (t ^ (t >>> 14)) >>> 0;
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}

// ---------------------------------------------------------------------------
// 2. Parse official upstream `html-escape-0.3.1/src/decode/html_entity/tables.rs`
// ---------------------------------------------------------------------------
const tablesSrc = fs.readFileSync(UPSTREAM_TABLES, "utf8");
const entryRe = /\(b"([^"]+)",\s*"((?:\\u\{[0-9A-Fa-f]+\}|[^"\\])+)"\)/g;
const namedMap = new Map();
const namedNames = [];
const multiCpNames = [];
let m;
while ((m = entryRe.exec(tablesSrc)) !== null) {
  const name = m[1];
  const val = m[2].replace(/\\u\{([0-9A-Fa-f]+)\}/g, (_, hex) =>
    String.fromCodePoint(parseInt(hex, 16))
  );
  namedMap.set(name, val);
  namedNames.push(name);
  if ([...val].length > 1) multiCpNames.push(name);
}
if (namedNames.length !== 2125) {
  throw new Error(`Expected 2125 upstream named entities, got ${namedNames.length}`);
}

// ---------------------------------------------------------------------------
// 3. Independent `html-escape 0.3.1` Reference Oracle
// ---------------------------------------------------------------------------
function oracleEncodeText(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else out += ch;
  }
  return out;
}

function oracleEncodeDoubleQuoted(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else out += ch;
  }
  return out;
}

function oracleEncodeSafe(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (ch === "'") out += "&#x27;";
    else if (ch === "/") out += "&#x2F;";
    else out += ch;
  }
  return out;
}

function oracleDecodeChar(num) {
  if (!Number.isInteger(num) || num < 0 || num > 0x10ffff) return null;
  if (num >= 0xd800 && num <= 0xdfff) return null;
  if (num <= 0x1f) {
    if (num === 9 || num === 10 || num === 12 || num === 13) {
      return String.fromCodePoint(num);
    }
    return null;
  }
  return String.fromCodePoint(num);
}

function oracleDecodeHtmlEntities(s) {
  const bytes = Buffer.from(s, "utf8");
  const n = bytes.length;
  const outParts = [];
  let start = 0;
  let p = 0;

  while (p < n) {
    const amp = bytes.indexOf(0x26, p);
    if (amp === -1) break;
    const entityStart = amp;
    p = amp + 1;
    if (p >= n) break;
    const b1 = bytes[p];
    if (b1 === 0x26) continue;
    if (b1 === 0x3b) {
      p++;
      continue;
    }

    if (b1 === 0x23) {
      // '#'
      p++;
      if (p >= n) break;
      const b2 = bytes[p];
      if (b2 === 0x26) continue;
      if (b2 === 0x3b) {
        p++;
        continue;
      }
      const isHex = b2 === 0x78 || b2 === 0x58;
      if (isHex) {
        p++;
        if (p >= n) break;
        const b3 = bytes[p];
        if (b3 === 0x26) continue;
        if (b3 === 0x3b) {
          p++;
          continue;
        }
      }
      const digStart = p;
      let foundSemi = false;
      let hitAmp = false;
      while (++p < n) {
        if (bytes[p] === 0x26) {
          hitAmp = true;
          break;
        }
        if (bytes[p] === 0x3b) {
          foundSemi = true;
          break;
        }
      }
      if (hitAmp) continue;
      if (!foundSemi) break;
      const digits = bytes.subarray(digStart, p).toString("utf8");
      let decoded = null;
      if (isHex) {
        if (/^[0-9A-Fa-f]+$/.test(digits)) {
          const val = BigInt("0x" + digits);
          if (val <= 0xffffffffn) decoded = oracleDecodeChar(Number(val));
        }
      } else {
        if (/^[0-9]+$/.test(digits)) {
          const val = BigInt(digits);
          if (val <= 0xffffffffn) decoded = oracleDecodeChar(Number(val));
        }
      }
      if (decoded !== null) {
        if (start < entityStart) outParts.push(bytes.subarray(start, entityStart));
        outParts.push(Buffer.from(decoded, "utf8"));
        start = p + 1;
      }
      p++;
    } else {
      const nameStart = p;
      let foundSemi = false;
      let hitAmp = false;
      while (++p < n) {
        if (bytes[p] === 0x26) {
          hitAmp = true;
          break;
        }
        if (bytes[p] === 0x3b) {
          foundSemi = true;
          break;
        }
      }
      if (hitAmp) continue;
      if (!foundSemi) break;
      const name = bytes.subarray(nameStart, p).toString("latin1");
      const val = namedMap.get(name);
      if (val !== undefined) {
        if (start < entityStart) outParts.push(bytes.subarray(start, entityStart));
        outParts.push(Buffer.from(val, "utf8"));
        start = p + 1;
      }
      p++;
    }
  }
  if (start === 0) return s;
  if (start < n) outParts.push(bytes.subarray(start));
  return Buffer.concat(outParts).toString("utf8");
}

// ---------------------------------------------------------------------------
// 4. Corpus Building Blocks (1,200 realistic snippets, ~250 KiB total)
// ---------------------------------------------------------------------------
const plainSentences = [
  "Systems programming languages benefit from predictable memory layout and zero-overhead abstractions.",
  "Modern web templates render thousands of product cards per second across edge worker nodes.",
  "Vectorized byte scanning accelerates clean prose where no HTML special characters appear at all.",
  "Static open-addressing tables avoid runtime initialization and keep cold-start latency minimal.",
  "Deterministic binary fixtures guarantee identical workloads across native and WebAssembly builds.",
  "Internationalized storefronts serve UTF-8 descriptions like café, résumé, naïve, München, and 東京.",
  "Caching pre-rendered fragments reduces CPU pressure while escaping user fields protects browsers.",
  "Compact freestanding WebAssembly modules run with zero host imports inside isolated sandboxes.",
];

const xssAndHtmlSnippets = [
  `<div class="card" data-url="/items/42?sort=asc&page=2" title='O'Reilly & Sons'>5 < 10 && 20 > 3</div>`,
  `<script>alert("XSS & 'injection' / </script>")</script><img src=x onerror="fetch('/steal?c='+document.cookie)">`,
  `<a href="https://example.com/search?q=a&b=c&tag=<new>" rel='noopener/noreferrer'>Click "here"</a>`,
  `if (x < y && y > z) { label = "A/B 'test' & <tag>"; }`,
  `<input name="q" value="a<b & c>d" placeholder='Enter "query" / filter'>`,
  `<!-- comment --><svg/onload="alert('1&2')"><span>price < $99 & tax > 0</span>`,
];

const commonEntities = ["&amp;", "&lt;", "&gt;", "&quot;", "&apos;", "&nbsp;"];
const richNamedEntities = [
  "&mdash;", "&ndash;", "&euro;", "&copy;", "&reg;", "&trade;", "&hellip;", "&laquo;", "&raquo;",
  "&times;", "&divide;", "&plusmn;", "&alpha;", "&beta;", "&gamma;", "&Delta;", "&Omega;",
  "&larr;", "&rarr;", "&harr;", "&infin;", "&ne;", "&le;", "&ge;", "&sum;", "&prod;",
  "&NotEqualTilde;", "&acE;", "&NotGreaterFullEqual;", "&NotSubset;", "&ThickSpace;", "&fjlig;",
  "&CounterClockwiseContourIntegral;", "&ClockwiseContourIntegral;", "&DifferentialD;",
  "&AMP;", "&COPY;", "&REG;", "&LT;", "&GT;", "&QUOT;",
];
const numericEntities = [
  "&#65;", "&#97;", "&#0000066;", "&#32;", "&#9;", "&#10;", "&#12;", "&#13;",
  "&#128;", "&#159;", "&#169;", "&#8364;", "&#8212;", "&#128512;", "&#128640;",
  "&#x20;", "&#x21;", "&#x3C;", "&#x3E;", "&#x2F;", "&#x000041;", "&#xA9;",
  "&#x20AC;", "&#X2014;", "&#x1F600;", "&#X1f680;", "&#x1F980;", "&#x10FFFF;",
];
const legacyAndMalformed = [
  "&copy", "&reg", "&amp", "&lt", "&gt", "&quot", "&nbsp",
  "&unknown;", "&not_an_entity;", "&a;", "&TooLongEntityNameExceedingThirtyOneBytes;",
  "&#;", "&#x;", "&#X;", "&;", "&#0;", "&#1;", "&#31;", "&#x00;", "&#x1F;",
  "&#55296;", "&#xD800;", "&#xDFFF;", "&#1114112;", "&#x110000;", "&#99999999;", "&#xFFFFFFFFF;",
  "&#+65;", "&#-65;", "&amp;lt;", "&amp;amp;", "&&amp;", "AT&T", "R&D", "trailing &",
];

// Generate 1,200 records across 4 kinds:
//   kind 0 (300): text / article snippets (mix of 50% clean ASCII/UTF-8 prose + 50% text with <>&)
//   kind 1 (300): attribute & XSS payloads (mix of clean attr values + dense <>&"'/ payloads)
//   kind 2 (450): HTML5 entity-rich snippets (common, rare, multi-cp, numeric, legacy, malformed, clean)
//   kind 3 (150): combined mixed HTML/entity snippets (runs all 4 functions)
const records = [];

// kind 0: 300 text snippets (~65 KiB)
for (let i = 0; i < 300; i++) {
  let s;
  if (i % 2 === 0) {
    // Pure clean prose (exercises SIMD unchanged fast path!)
    s = `${pick(plainSentences)} ${pick(plainSentences)} [id=${i}]`;
  } else {
    s = `${pick(plainSentences)} Note: ${i} < ${i + 10} && score > 0 — ${pick(xssAndHtmlSnippets)}`;
  }
  records.push({ kind: 0, text: s });
}

// kind 1: 300 attribute / XSS snippets (~65 KiB)
for (let i = 0; i < 300; i++) {
  let s;
  if (i % 3 === 0) {
    // Clean attribute value (no escapes)
    s = `article_card_v2_${i}_${pick(plainSentences).slice(0, 120)}`;
  } else {
    s = `${pick(xssAndHtmlSnippets)} | ${pick(xssAndHtmlSnippets)}`;
  }
  records.push({ kind: 1, text: s });
}

// kind 2: 450 HTML5 entity decoding snippets (~95 KiB)
for (let i = 0; i < 450; i++) {
  let s;
  if (i % 6 === 0) {
    // Plain prose with zero '&' (exercises SIMD '&' scan unchanged fast path!)
    s = `${pick(plainSentences)} ${pick(plainSentences)}`;
  } else if (i % 6 === 1) {
    // Dense common + rich HTML5 named entities + full-table random entities
    const r1 = namedNames[(i * 17 + nextU32()) % namedNames.length];
    const r2 = namedNames[(i * 31 + nextU32()) % namedNames.length];
    const mc = multiCpNames[i % multiCpNames.length];
    s = `Article #${i}: ${pick(commonEntities)} ${pick(richNamedEntities)} &${r1}; &${r2}; &${mc}; ${pick(plainSentences).slice(0, 90)} ${pick(commonEntities)}`;
  } else if (i % 6 === 2) {
    // Numeric decimal + hex + emoji entities
    s = `Codepoints ${i}: ${pick(numericEntities)} ${pick(numericEntities)} ${pick(numericEntities)} ${pick(numericEntities)} — ${pick(plainSentences).slice(0, 80)} ${pick(numericEntities)}`;
  } else if (i % 6 === 3) {
    // Legacy semicolon-less & malformed & double-encoded entities (strict 0.3.1 leaves legacy/malformed intact!)
    s = `Edge ${i}: ${pick(legacyAndMalformed)} | ${pick(legacyAndMalformed)} | ${pick(commonEntities)} | ${pick(legacyAndMalformed)} | ${pick(richNamedEntities)} | ${pick(plainSentences).slice(0, 70)}`;
  } else if (i % 6 === 4) {
    // Full-table entity sweep batches (5 random entities from all 2,125)
    const ents = [];
    for (let k = 0; k < 5; k++) {
      ents.push(`&${namedNames[(i * 7 + k * 421 + nextU32()) % namedNames.length]};`);
    }
    s = `Catalog ${i}: ${ents.join(" / ")} — ${pick(plainSentences).slice(0, 100)} ${pick(numericEntities)}`;
  } else {
    // Realistic escaped HTML paragraph combining everything
    s = `${pick(plainSentences).slice(0, 60)} &lt;a href=&quot;/doc/${i}?a=1&amp;b=2&quot;&gt;${pick(richNamedEntities)} ${pick(numericEntities)}&lt;/a&gt; ${pick(legacyAndMalformed)} &nbsp; ${pick(commonEntities)}`;
  }
  records.push({ kind: 2, text: s });
}

// kind 3: 150 mixed snippets running all 4 functions (~30 KiB)
for (let i = 0; i < 150; i++) {
  const r1 = namedNames[(i * 19 + nextU32()) % namedNames.length];
  const s = `${pick(xssAndHtmlSnippets)} &${r1}; ${pick(richNamedEntities)} ${pick(numericEntities)} ${pick(legacyAndMalformed)}`;
  records.push({ kind: 3, text: s });
}

// ---------------------------------------------------------------------------
// 5. Serialize `"HTE1"` Binary Fixture & Compute Exact FNV-1a Oracle Checksum
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function foldLenBytes(h, buf) {
  return foldBytes(mix(h, buf.length), buf);
}

const chunks = [];
let totalPayloadBytes = 0;
let h = FNV_OFFSET;
let opsCount = 0;
let totalOutBytes = 0;

for (const rec of records) {
  const raw = Buffer.from(rec.text, "utf8");
  if (raw.length > 65535) throw new Error("Record too large for u16 length");
  totalPayloadBytes += raw.length;
  const hdr = Buffer.alloc(3);
  hdr.writeUInt8(rec.kind, 0);
  hdr.writeUInt16LE(raw.length, 1);
  chunks.push(hdr, raw);

  if (rec.kind === 0) {
    const o1 = Buffer.from(oracleEncodeText(rec.text), "utf8");
    const o2 = Buffer.from(oracleEncodeSafe(rec.text), "utf8");
    h = foldLenBytes(h, o1);
    h = foldLenBytes(h, o2);
    opsCount += 2;
    totalOutBytes += o1.length + o2.length;
  } else if (rec.kind === 1) {
    const o1 = Buffer.from(oracleEncodeDoubleQuoted(rec.text), "utf8");
    const o2 = Buffer.from(oracleEncodeSafe(rec.text), "utf8");
    h = foldLenBytes(h, o1);
    h = foldLenBytes(h, o2);
    opsCount += 2;
    totalOutBytes += o1.length + o2.length;
  } else if (rec.kind === 2) {
    const o1 = Buffer.from(oracleDecodeHtmlEntities(rec.text), "utf8");
    h = foldLenBytes(h, o1);
    opsCount += 1;
    totalOutBytes += o1.length;
  } else if (rec.kind === 3) {
    const o1 = Buffer.from(oracleEncodeText(rec.text), "utf8");
    const o2 = Buffer.from(oracleEncodeDoubleQuoted(rec.text), "utf8");
    const o3 = Buffer.from(oracleEncodeSafe(rec.text), "utf8");
    const o4 = Buffer.from(oracleDecodeHtmlEntities(rec.text), "utf8");
    h = foldLenBytes(h, o1);
    h = foldLenBytes(h, o2);
    h = foldLenBytes(h, o3);
    h = foldLenBytes(h, o4);
    opsCount += 4;
    totalOutBytes += o1.length + o2.length + o3.length + o4.length;
  }
}

h = mix(h, records.length);
h = mix(h, totalPayloadBytes);
if (h === REJECTED) h ^= 1n;

const fileHeader = Buffer.alloc(16);
fileHeader.write("HTE1", 0, 4, "ascii");
fileHeader.writeUInt32LE(records.length, 4);
fileHeader.writeUInt32LE(totalPayloadBytes, 8);
fileHeader.writeUInt32LE(opsCount, 12);

const bin = Buffer.concat([fileHeader, ...chunks]);
fs.writeFileSync(OUT_BIN, bin);
const sha256 = crypto.createHash("sha256").update(bin).digest("hex");

console.log(`Wrote ${OUT_BIN}`);
console.log(`  bytes:          ${bin.length} (${(bin.length / 1024).toFixed(2)} KiB)`);
console.log(`  records:        ${records.length} (payload=${totalPayloadBytes} B, ops=${opsCount}, out=${totalOutBytes} B)`);
console.log(`  sha256:         ${sha256}`);
console.log(`  oracle_hex:     0x${h.toString(16).padStart(16, "0")}`);
console.log(`  oracle_dec:     ${h.toString(10)}`);
