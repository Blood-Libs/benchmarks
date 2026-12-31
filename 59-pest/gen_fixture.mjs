#!/usr/bin/env node
// Deterministic fixture generator for 59-pest benchmark (RFC 8259 JSON PEG grammar + 20 JSON docs).
// Binary format: [grammar_src]\x00[doc_1]\x00[doc_2]\x00...\x00[doc_20] (~50 KB total).
// Zero Math.random(), zero timestamps: byte-for-byte deterministic.
// Includes an independent UTF-8 byte-offset PEG oracle matching our exact JSON `.pest` grammar
// so the Blood VM and Rust pest_vm checksums can be cross-checked bit-for-bit.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const NUM_DOCS = 20;

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

function mix64(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldStr(h0, s) {
  const b = Buffer.from(s, "utf8");
  let h = mix64(h0, BigInt(b.length));
  for (let i = 0; i < b.length; i++) {
    h = mix64(h, BigInt(b[i]));
  }
  return h;
}

// Complete RFC 8259 JSON grammar in `.pest` syntax.
// Exercises all core Pest features: silent rules (`_{}`), normal rules (`{}`),
// compound-atomic rules (`${}`), atomic rules (`@{}`), implicit `WHITESPACE`,
// negative lookahead (`!`), character ranges (`'\u{0000}'..'\u{001F}'`),
// case-insensitive literals (`^"e"`), bounded repetitions (`{4}`), and `SOI`/`EOI`.
const JSON_GRAMMAR = `// RFC 8259 JSON grammar for 59-pest Blood vs Rust (pest_vm) benchmark

WHITESPACE = _{ " " | "\\t" | "\\r" | "\\n" }

json = _{ SOI ~ value ~ EOI }

object = {
    "{" ~ "}" |
    "{" ~ pair ~ ("," ~ pair)* ~ "}"
}
pair = { string ~ ":" ~ value }

array = {
    "[" ~ "]" |
    "[" ~ value ~ ("," ~ value)* ~ "]"
}

value = { object | array | string | number | boolean | null }

string = \${ "\\"" ~ inner ~ "\\"" }
inner  = @{ char* }
char   = {
    !("\\"" | "\\\\" | '\\u{0000}'..'\\u{001F}') ~ ANY
    | "\\\\" ~ ("\\"" | "\\\\" | "/" | "b" | "f" | "n" | "r" | "t")
    | "\\\\" ~ ("u" ~ ASCII_HEX_DIGIT{4})
}

number = @{
    "-"?
    ~ ("0" | ASCII_NONZERO_DIGIT ~ ASCII_DIGIT*)
    ~ ("." ~ ASCII_DIGIT+)?
    ~ (^"e" ~ ("+" | "-")? ~ ASCII_DIGIT+)?
}

boolean = { "true" | "false" }
null    = { "null" }
`;

const SERVICES = [
  "edge-gateway",
  "checkout-core",
  "ledger-engine",
  "search-ranker",
  "dispatch-worker",
  "auth-signer",
  "billing-sync",
  "metrics-ingest",
];

const REGIONS = ["sa-east-1", "us-east-1", "eu-west-1", "ap-northeast-1", "us-west-2"];
const CITIES = ["São Paulo", "Curitiba", "Florianópolis", "Belém", "Maceió"];
const LABELS = [
  "produção",
  "latência",
  "ação",
  "canary",
  "edge-pop",
  "v2.4",
  "audit",
  "replay",
];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const STATUSES = ["ok", "degraded", "retrying", "queued", "settled"];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function pad3(n) {
  return String(n).padStart(3, "0");
}

// Raw JSON string literal builder with explicit escapes (including \u0041, \n, \", \\, \/, \t, \r, \b, \f).
function jStr(rawContent) {
  return `"${rawContent}"`;
}

function makeNumberLiteral(k) {
  switch (k % 12) {
    case 0:
      return "0";
    case 1:
      return "-0";
    case 2:
      return String(1000 + k * 73);
    case 3:
      return String(-(42 + k * 19));
    case 4:
      return `${12 + (k % 90)}.${pad3((k * 137 + 5) % 1000)}`;
    case 5:
      return `-${(k % 50) + 1}.${pad2((k * 29 + 11) % 100)}`;
    case 6:
      return `0.00${1 + (k % 99)}`;
    case 7:
      return `${1 + (k % 9)}.${25 + (k % 70)}e+${(k % 12) + 1}`;
    case 8:
      return `-${1 + (k % 8)}.${10 + (k % 85)}E-${(k % 9) + 1}`;
    case 9:
      return `${(k % 7) + 1}e${(k % 6) + 2}`;
    case 10:
      return `${(k % 9) + 1}.5E0`;
    default:
      return `-${100000 + k * 997}.125e-2`;
  }
}

function makeEscapedNote(docIdx, itemIdx) {
  const city = CITIES[(docIdx + itemIdx) % CITIES.length];
  const lbl = LABELS[(docIdx * 3 + itemIdx) % LABELS.length];
  switch ((docIdx + itemIdx) % 5) {
    case 0:
      return jStr(`line1\\nline2\\t\\"quoted\\"\\\\path\\/v1\\u0041 (${city})`);
    case 1:
      return jStr(`msg[${pad2(docIdx)}:${pad2(itemIdx)}]\\r\\n\\b\\f\\u00e9 ${lbl} ok`);
    case 2:
      return jStr(`prefix \\"alpha\\u0041beta\\" -> ${city} / ${lbl}\\nend`);
    case 3:
      return jStr(``); // empty string exercises 0-length `inner` span
    default:
      return jStr(`unicode=\\u00B5s \\u20AC10.50 \\"ok\\"\\\\${lbl}`);
  }
}

function makeEventObject(docIdx, j, ind) {
  const p1 = ind;
  const p2 = ind + ind;
  const p3 = ind + ind + ind;
  const svc = SERVICES[(docIdx + j) % SERVICES.length];
  const reg = REGIONS[(docIdx * 2 + j) % REGIONS.length];
  const method = METHODS[(docIdx + j * 3) % METHODS.length];
  const status = STATUSES[(docIdx * 5 + j) % STATUSES.length];
  const ok = (docIdx + j) % 3 !== 1;
  const hasErr = (docIdx + j) % 4 === 2;
  const seq = docIdx * 100 + j;

  const numArr = [
    makeNumberLiteral(seq),
    makeNumberLiteral(seq + 1),
    makeNumberLiteral(seq + 2),
    makeNumberLiteral(seq + 3),
    makeNumberLiteral(seq + 4),
  ].join(", ");

  const tag0 = LABELS[(docIdx + j) % LABELS.length];
  const tag1 = LABELS[(docIdx + j * 2 + 1) % LABELS.length];
  const tag2 = CITIES[(docIdx + j) % CITIES.length];

  const extra =
    j % 3 === 0
      ? "{}"
      : j % 3 === 1
        ? "[]"
        : `{ "retry": ${j % 2 === 0 ? "true" : "false"}, "backoff_ms": ${makeNumberLiteral(seq + 7)}, "prev": null }`;

  const errField = hasErr
    ? `{ "code": ${400 + ((seq * 7) % 105)}, "detail": ${makeEscapedNote(docIdx, j + 1)}, "fatal": false }`
    : "null";

  return [
    `${p1}{`,
    `${p2}"id": ${seq + 10000},`,
    `${p2}"trace": "tr-${pad2(docIdx)}-${pad3(j)}-\\u0041",`,
    `${p2}"service": "${svc}",`,
    `${p2}"region": "${reg}",`,
    `${p2}"http": {`,
    `${p3}"method": "${method}",`,
    `${p3}"path": "/v2/${svc}/items/${j}",`,
    `${p3}"ok": ${ok ? "true" : "false"},`,
    `${p3}"latency": [${numArr}]`,
    `${p2}},`,
    `${p2}"status": "${status}",`,
    `${p2}"note": ${makeEscapedNote(docIdx, j)},`,
    `${p2}"tags": ["${tag0}", "${tag1}", "${tag2}"],`,
    `${p2}"error": ${errField},`,
    `${p2}"extra": ${extra}`,
    `${p1}}`,
  ].join("\n");
}

function makeDoc(docIdx) {
  const isArrayRoot = docIdx % 5 === 4;
  const isCompact = docIdx % 4 === 3;
  const useTabs = docIdx % 4 === 1;
  const useCrlf = docIdx % 5 === 2;
  const ind = useTabs ? "\t" : "  ";

  const eventCount = 5 + (docIdx % 2); // 5 or 6 rich events -> ~2.3..2.9 KB per doc
  const events = [];
  for (let j = 0; j < eventCount; j++) {
    events.push(makeEventObject(docIdx, j, ind));
  }

  let raw;
  if (isArrayRoot) {
    // Top-level JSON array document with mixed primitives + nested event objects
    const head = [
      `${ind}"batch-${pad2(docIdx)}\\u0041"`,
      `${ind}${makeNumberLiteral(docIdx * 17 + 3)}`,
      `${ind}${docIdx % 2 === 0 ? "true" : "false"}`,
      `${ind}null`,
      `${ind}[]`,
      `${ind}{}`,
      `${ind}[${makeNumberLiteral(docIdx)}, ${makeNumberLiteral(docIdx + 5)}, ${makeEscapedNote(docIdx, 9)}]`,
    ];
    raw = `[\n${head.concat(events).join(",\n")}\n]`;
  } else {
    const city = CITIES[docIdx % CITIES.length];
    const svc = SERVICES[docIdx % SERVICES.length];
    const reg = REGIONS[docIdx % REGIONS.length];
    raw = [
      `{`,
      `${ind}"schema": "telemetry.v2",`,
      `${ind}"batch_id": ${docIdx + 1},`,
      `${ind}"origin": { "service": "${svc}", "region": "${reg}", "city": "${city}", "active": ${docIdx % 2 === 0 ? "true" : "false"}, "deprecated": ${docIdx % 3 === 0 ? "true" : "false"}, "parent": null },`,
      `${ind}"summary": ${makeEscapedNote(docIdx, 0)},`,
      `${ind}"thresholds": [${makeNumberLiteral(docIdx + 1)}, ${makeNumberLiteral(docIdx + 4)}, ${makeNumberLiteral(docIdx + 7)}, ${makeNumberLiteral(docIdx + 8)}, ${makeNumberLiteral(docIdx + 11)}],`,
      `${ind}"matrix": [[1, -2.5, 0], [3.25e+2, -0, null], [true, false, ""]],`,
      `${ind}"empty_obj": {},`,
      `${ind}"empty_arr": [],`,
      `${ind}"events": [`,
      events.join(",\n"),
      `${ind}]`,
      `}`,
    ].join("\n");
  }

  if (isCompact) {
    // Strip formatting indentation while preserving string contents by normalizing via exact re-check:
    // Use compact single-line spacing around tokens (rebuilt cleanly without changing escapes).
    // Simply remove newline + leading indent outside strings (our generator never emits raw newlines inside strings).
    raw = raw
      .split("\n")
      .map((line) => line.trim())
      .join(" ");
  } else if (useCrlf) {
    raw = `  \r\n` + raw.replace(/\n/g, "\r\n") + `\r\n\t `;
  } else if (docIdx % 3 === 0) {
    raw = `\n  ` + raw + `\n`;
  }

  // Verify every generated document is strictly valid RFC 8259 JSON and contains no NUL bytes.
  if (raw.includes("\0")) {
    throw new Error(`doc ${docIdx} contains raw NUL byte`);
  }
  JSON.parse(raw);
  return raw;
}

// ============================================================================
// Independent UTF-8 byte-offset PEG oracle matching JSON_GRAMMAR exactly
// ============================================================================
function parseJsonOracle(docStr) {
  const buf = Buffer.from(docStr, "utf8");
  const n = buf.length;
  let pos = 0;
  const pairs = []; // { rule: string, start: number, end: number }

  function skipWs() {
    while (pos < n) {
      const b = buf[pos];
      if (b === 0x20 || b === 0x09 || b === 0x0d || b === 0x0a) {
        pos++;
      } else {
        break;
      }
    }
  }

  function isHex(b) {
    return (
      (b >= 0x30 && b <= 0x39) ||
      (b >= 0x61 && b <= 0x66) ||
      (b >= 0x41 && b <= 0x46)
    );
  }

  function isDigit(b) {
    return b >= 0x30 && b <= 0x39;
  }

  function parseString() {
    if (pos >= n || buf[pos] !== 0x22) {
      throw new Error(`expected '"' at byte ${pos}`);
    }
    const strStart = pos;
    const strEntry = { rule: "string", start: strStart, end: 0 };
    pairs.push(strEntry);
    pos++; // opening '"'

    const innerStart = pos;
    const innerEntry = { rule: "inner", start: innerStart, end: 0 };
    pairs.push(innerEntry);

    while (pos < n) {
      const b = buf[pos];
      if (b === 0x22) {
        break;
      }
      if (b < 0x20) {
        throw new Error(`unescaped control char 0x${b.toString(16)} at byte ${pos}`);
      }
      if (b === 0x5c) {
        pos++;
        if (pos >= n) throw new Error(`unterminated escape at byte ${pos}`);
        const esc = buf[pos];
        if (
          esc === 0x22 ||
          esc === 0x5c ||
          esc === 0x2f ||
          esc === 0x62 ||
          esc === 0x66 ||
          esc === 0x6e ||
          esc === 0x72 ||
          esc === 0x74
        ) {
          pos++;
        } else if (esc === 0x75) {
          pos++;
          for (let k = 0; k < 4; k++) {
            if (pos >= n || !isHex(buf[pos])) {
              throw new Error(`invalid \\u escape at byte ${pos}`);
            }
            pos++;
          }
        } else {
          throw new Error(`invalid escape \\0x${esc.toString(16)} at byte ${pos}`);
        }
      } else {
        // Advance 1 UTF-8 scalar
        if (b < 0x80) pos += 1;
        else if ((b & 0xe0) === 0xc0) pos += 2;
        else if ((b & 0xf0) === 0xe0) pos += 3;
        else if ((b & 0xf8) === 0xf0) pos += 4;
        else throw new Error(`invalid UTF-8 lead byte at ${pos}`);
      }
    }

    innerEntry.end = pos;
    if (pos >= n || buf[pos] !== 0x22) {
      throw new Error(`unterminated string at byte ${pos}`);
    }
    pos++; // closing '"'
    strEntry.end = pos;
  }

  function parseNumber() {
    const start = pos;
    const entry = { rule: "number", start, end: 0 };
    pairs.push(entry);

    if (pos < n && buf[pos] === 0x2d) pos++; // '-'
    if (pos < n && buf[pos] === 0x30) {
      pos++;
    } else if (pos < n && buf[pos] >= 0x31 && buf[pos] <= 0x39) {
      pos++;
      while (pos < n && isDigit(buf[pos])) pos++;
    } else {
      throw new Error(`invalid number at byte ${pos}`);
    }
    if (pos < n && buf[pos] === 0x2e) {
      pos++;
      if (pos >= n || !isDigit(buf[pos])) throw new Error(`invalid fraction at byte ${pos}`);
      while (pos < n && isDigit(buf[pos])) pos++;
    }
    if (pos < n && (buf[pos] === 0x65 || buf[pos] === 0x45)) {
      pos++;
      if (pos < n && (buf[pos] === 0x2b || buf[pos] === 0x2d)) pos++;
      if (pos >= n || !isDigit(buf[pos])) throw new Error(`invalid exponent at byte ${pos}`);
      while (pos < n && isDigit(buf[pos])) pos++;
    }
    entry.end = pos;
  }

  function parsePair() {
    const entry = { rule: "pair", start: pos, end: 0 };
    pairs.push(entry);
    parseString();
    skipWs();
    if (pos >= n || buf[pos] !== 0x3a) throw new Error(`expected ':' at byte ${pos}`);
    pos++;
    skipWs();
    parseValue();
    entry.end = pos;
  }

  function parseObject() {
    const entry = { rule: "object", start: pos, end: 0 };
    pairs.push(entry);
    pos++; // '{'
    skipWs();
    if (pos < n && buf[pos] === 0x7d) {
      pos++;
      entry.end = pos;
      return;
    }
    parsePair();
    while (true) {
      skipWs();
      if (pos < n && buf[pos] === 0x2c) {
        pos++;
        skipWs();
        parsePair();
      } else {
        break;
      }
    }
    if (pos >= n || buf[pos] !== 0x7d) throw new Error(`expected '}' at byte ${pos}`);
    pos++;
    entry.end = pos;
  }

  function parseArray() {
    const entry = { rule: "array", start: pos, end: 0 };
    pairs.push(entry);
    pos++; // '['
    skipWs();
    if (pos < n && buf[pos] === 0x5d) {
      pos++;
      entry.end = pos;
      return;
    }
    parseValue();
    while (true) {
      skipWs();
      if (pos < n && buf[pos] === 0x2c) {
        pos++;
        skipWs();
        parseValue();
      } else {
        break;
      }
    }
    if (pos >= n || buf[pos] !== 0x5d) throw new Error(`expected ']' at byte ${pos}`);
    pos++;
    entry.end = pos;
  }

  function parseValue() {
    const entry = { rule: "value", start: pos, end: 0 };
    pairs.push(entry);
    if (pos >= n) throw new Error(`unexpected EOF at byte ${pos}`);
    const b = buf[pos];
    if (b === 0x7b) {
      parseObject();
    } else if (b === 0x5b) {
      parseArray();
    } else if (b === 0x22) {
      parseString();
    } else if (b === 0x2d || isDigit(b)) {
      parseNumber();
    } else if (buf.subarray(pos, pos + 4).toString("ascii") === "true") {
      pairs.push({ rule: "boolean", start: pos, end: pos + 4 });
      pos += 4;
    } else if (buf.subarray(pos, pos + 5).toString("ascii") === "false") {
      pairs.push({ rule: "boolean", start: pos, end: pos + 5 });
      pos += 5;
    } else if (buf.subarray(pos, pos + 4).toString("ascii") === "null") {
      pairs.push({ rule: "null", start: pos, end: pos + 4 });
      pos += 4;
    } else {
      throw new Error(`unexpected byte 0x${b.toString(16)} at ${pos}`);
    }
    entry.end = pos;
  }

  // `json = _{ SOI ~ value ~ EOI }`
  skipWs();
  parseValue();
  skipWs();
  if (pos !== n) {
    throw new Error(`trailing bytes at ${pos}/${n}`);
  }
  pairs.push({ rule: "EOI", start: n, end: n });
  return pairs;
}

const docs = [];
for (let i = 0; i < NUM_DOCS; i++) {
  docs.push(makeDoc(i));
}

if (JSON_GRAMMAR.includes("\0")) {
  throw new Error("grammar contains raw NUL byte");
}

// Compute independent oracle checksum
let oracleH = mix64(FNV_OFFSET, BigInt(docs.length));
let totalPairs = 0;
let minDocBytes = Infinity;
let maxDocBytes = 0;
for (let d = 0; d < docs.length; d++) {
  const docLen = Buffer.byteLength(docs[d], "utf8");
  if (docLen < minDocBytes) minDocBytes = docLen;
  if (docLen > maxDocBytes) maxDocBytes = docLen;
  const pairs = parseJsonOracle(docs[d]);
  for (const p of pairs) {
    oracleH = foldStr(oracleH, p.rule);
    oracleH = mix64(oracleH, BigInt(p.start));
    oracleH = mix64(oracleH, BigInt(p.end));
  }
  oracleH = mix64(oracleH, BigInt(pairs.length));
  totalPairs += pairs.length;
}
oracleH = mix64(oracleH, BigInt(totalPairs));

// Serialize `[grammar_src]\x00[doc_1]\x00...\x00[doc_20]`
const segments = [JSON_GRAMMAR, ...docs].map((s) => Buffer.from(s, "utf8"));
const sep = Buffer.from([0x00]);
const chunks = [];
for (let i = 0; i < segments.length; i++) {
  if (i > 0) chunks.push(sep);
  chunks.push(segments[i]);
}
const payload = Buffer.concat(chunks);
const sha = createHash("sha256").update(payload).digest("hex");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);

console.log(
  `wrote ${outPath}: ${payload.length} bytes (grammar=${segments[0].length}B, docs=${docs.length} [${minDocBytes}..${maxDocBytes}B], total_pairs=${totalPairs})`
);
console.log(`sha256=${sha}`);
console.log(`oracle_checksum=0x${oracleH.toString(16).padStart(16, "0")} (${oracleH.toString()})`);
