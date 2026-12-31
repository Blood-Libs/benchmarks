#!/usr/bin/env node
// Deterministic fixture generator for 294-mediatype benchmark (Blood vs Rust mediatype 0.23.0).
// Produces _bench/294-mediatype/fixture.bin with identical SHA-256 on every run and computes
// an independent JS BigInt FNV-1a 64-bit oracle checksum matching mediatype 0.23.0 semantics.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG (no Math.random(), no Date/time)
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x2940_cafe);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (n) => Math.floor(rng() * n);

// --- Curated RFC 6838 / RFC 9110 Corpus Pools ---

const SIMPLE_TYPES = [
  "text/plain",
  "TEXT/PLAIN",
  "text/html",
  "Text/Html",
  "text/css",
  "text/csv",
  "text/javascript",
  "text/markdown",
  "text/event-stream",
  "application/json",
  "APPLICATION/JSON",
  "application/xml",
  "application/octet-stream",
  "application/pdf",
  "application/wasm",
  "application/x-www-form-urlencoded",
  "application/graphql",
  "application/cbor",
  "application/gzip",
  "application/zstd",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "image/x-icon",
  "audio/mpeg",
  "audio/ogg",
  "video/mp4",
  "video/webm",
  "font/woff2",
  "multipart/form-data",
  "multipart/related",
  "*/*",
  "image/*",
  "text/*",
];

const SUFFIX_TYPES = [
  "image/svg+xml",
  "IMAGE/SVG+XML",
  "application/ld+json",
  "Application/LD+JSON",
  "application/problem+json",
  "application/problem+xml",
  "application/xhtml+xml",
  "application/atom+xml",
  "application/rss+xml",
  "application/hal+json",
  "application/geo+json",
  "application/manifest+json",
  "application/merge-patch+json",
  "application/json-patch+json",
  "application/vnd.api+json",
  "application/vnd.openstreetmap.data+xml",
  "application/vnd.github.v3+json",
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.siren+json",
  "application/a+b+json",
  "model/gltf+json",
];

const VENDOR_LONG_TYPES = [
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "APPLICATION/VND.OPENXMLFORMATS-OFFICEDOCUMENT.SPREADSHEETML.SHEET",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
  "application/vnd.ms-excel.sheet.macroEnabled.12",
  "application/vnd.google-earth.kml+xml",
  "application/vnd.mozilla.xul+xml",
  "application/vnd.apple.installer+xml",
];

const PARAM_NAMES = [
  "charset",
  "CHARSET",
  "Charset",
  "boundary",
  "BOUNDARY",
  "q",
  "Q",
  "version",
  "VERSION",
  "profile",
  "Profile",
  "format",
  "delsp",
  "codecs",
  "level",
  "ext-param",
  "X-Custom-Param",
];

const TOKEN_VALUES = [
  "UTF-8",
  "utf-8",
  "US-ASCII",
  "ISO-8859-1",
  "Shift_JIS",
  "flowed",
  "fixed",
  "yes",
  "no",
  "0.9",
  "0.85",
  "1.0",
  "2",
  "dyEV84n7XNJ",
  "--boundary13234",
  "v3.2-rc1",
];

const QUOTED_VALUES = [
  '"UTF-8"',
  '"ISO-8859-1"',
  '"----=_NextPart_000_0001_01C2A9A6.12345678"',
  '"https://example.org/profiles/json-ld#expanded"',
  '"Hello, world!"',
  '"UT\\"F-8"',
  '"a;b=c,d\\"e\\\\f"',
  '"foo\tbar baz"',
  '" \\"What\'s wrong\\?\\" "',
  '"avc1.42E01E, mp4a.40.2"',
  '"caf\\é \\"latte\\""',
  '""',
];

const INVALID_CASES = [
  // InvalidTypeName
  "",
  "textplain",
  " text/plain",
  "-text/plain",
  "текст/plain",
  "a".repeat(128) + "/plain",
  // InvalidSubtypeName
  "text//plain",
  "text/",
  "text/-plain",
  "image/+xml",
  "text/" + "b".repeat(128),
  // InvalidSuffix
  "image/svg+-xml",
  "image/svg+.xml",
  "image/svg+" + "c".repeat(128),
  // InvalidParams
  "text/plain; charsetUTF-8",
  "text/plain;;",
  "text/plain;;;",
  "text/plain; charset==UTF-8",
  "image/svg+",
  "image/svg+; charset=UTF-8",
  "text/plain; a=\"ok\"junk",
  "text/plain; a= b",
  // InvalidParamName
  "text/plain; \r\n charset=UTF-8;",
  "text/plain; кодування=UTF-8",
  "text/plain; -bad=1",
  "text/plain; =value",
  "text/plain; ; a=b",
  "text/plain; a =b",
  // InvalidParamValue
  'text/plain; charset="UTF-8',
  'text/plain; x="foo\rbar"',
  'text/plain; x="foo\nbar"',
  'text/plain; x="foo\r\nbar"',
  'text/plain; x="unterminated\\"',
];

const ACCEPT_TEMPLATES = [
  "text/html, application/xhtml+xml, application/xml;q=0.9, image/avif, image/webp, */*;q=0.8",
  "application/json, application/problem+json; q=0.9, text/plain; charset=UTF-8; q=0.5, */*; q=0.1",
  'text/html; message="Hello, world!", application/xhtml+xml; message="Hello, world?"',
  'application/vnd.api+json; profile="https://api.example.com/v1,v2"; q=1.0, application/ld+json; q=0.8, */*; q=0.1',
  "IMAGE/AVIF, IMAGE/WEBP, image/svg+xml; q=0.9, image/png; q=0.8, image/*; q=0.5",
  'text/plain; charset="UT\\"F-8"; q=0.9, text/markdown; charset=UTF-8; q=0.8, text/*; q=0.4',
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document, application/pdf; q=0.9, application/octet-stream; q=0.2",
  "text/html, bad_entry, application/json; q=0.9, , */*; q=0.1",
  "  \tapplication/cbor; q=1.0 , application/json; charset=UTF-8; q=0.9 , text/plain; q=0.2  ",
  ",,,",
];

function makeSingleRecord(idx) {
  const roll = randInt(100);
  // 10% invalid records covering all 6 MediaTypeError variants
  if (roll < 10) {
    return INVALID_CASES[idx % INVALID_CASES.length];
  }
  let base;
  if (roll < 42) {
    base = pick(SIMPLE_TYPES);
  } else if (roll < 74) {
    base = pick(SUFFIX_TYPES);
  } else {
    base = pick(VENDOR_LONG_TYPES);
  }

  const pCount = roll < 24 ? 0 : 1 + randInt(3);
  let s = base;
  for (let p = 0; p < pCount; p++) {
    const sep = randInt(5) === 0 ? "  ;  " : randInt(3) === 0 ? ";" : "; ";
    const pname =
      p === 0 && randInt(3) === 0
        ? pick(["charset", "CHARSET", "boundary", "q"])
        : pick(PARAM_NAMES);
    const pval = randInt(2) === 0 ? pick(TOKEN_VALUES) : pick(QUOTED_VALUES);
    s += `${sep}${pname}=${pval}`;
  }
  // Occasionally add duplicate parameter name (last-value-wins)
  if (pCount > 0 && randInt(6) === 0) {
    s += `; charset=${pick(TOKEN_VALUES)}`;
  }
  // Occasionally add trailing semicolon / OWS
  const tail = randInt(8);
  if (tail === 0) s += ";";
  else if (tail === 1) s += ";   ";
  else if (tail === 2) s += "  ";
  return s;
}

function makeAcceptRecord(idx) {
  if (idx % 4 === 0) {
    return ACCEPT_TEMPLATES[idx % ACCEPT_TEMPLATES.length];
  }
  const items = 2 + randInt(5);
  const parts = [];
  for (let i = 0; i < items; i++) {
    if (randInt(16) === 0) {
      parts.push(pick(INVALID_CASES.slice(0, 12)));
      continue;
    }
    const base =
      i === items - 1 && randInt(2) === 0
        ? "*/*"
        : randInt(2) === 0
          ? pick(SUFFIX_TYPES)
          : pick(SIMPLE_TYPES);
    let item = base;
    if (randInt(2) === 0) {
      item += `; ${pick(["charset", "profile", "version"])}=${randInt(2) === 0 ? pick(TOKEN_VALUES) : pick(QUOTED_VALUES)}`;
    }
    if (randInt(3) !== 0) {
      item += `; ${randInt(5) === 0 ? "Q" : "q"}=${pick(["1.0", "0.9", "0.8", "0.75", "0.5", "0.1"])}`;
    }
    parts.push(item);
  }
  return parts.join(randInt(3) === 0 ? ", " : ",");
}

// --- Independent JS Reference Oracle matching mediatype 0.23.0 line-for-line ---

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;
const enc = new TextEncoder();

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, u8) {
  for (let i = 0; i < u8.length; i++) {
    h = ((h ^ BigInt(u8[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, s) {
  const b = enc.encode(s);
  h = mix(h, b.length);
  return foldBytes(h, b);
}

function isRestrictedChar(code) {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x21 ||
    code === 0x23 ||
    code === 0x24 ||
    code === 0x25 ||
    code === 0x26 ||
    code === 0x27 ||
    code === 0x2a ||
    code === 0x2b ||
    code === 0x2d ||
    code === 0x2e ||
    code === 0x5e ||
    code === 0x5f
  );
}

function isRestrictedFirst(code) {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x2a
  );
}

function isRestrictedName(s) {
  const b = enc.encode(s);
  if (b.length === 0 || b.length > 127) return false;
  if (!isRestrictedFirst(b[0])) return false;
  for (let i = 1; i < b.length; i++) {
    if (!isRestrictedChar(b[i])) return false;
  }
  return true;
}

function isOws(ch) {
  return ch === " " || ch === "\t";
}

function allOws(s) {
  for (let i = 0; i < s.length; i++) {
    if (!isOws(s[i])) return false;
  }
  return true;
}

function parseQuotedValueJs(s) {
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (escaped) {
      escaped = false;
    } else if (ch === "\\") {
      escaped = true;
    } else if (ch === '"') {
      return { ok: true, len: i + 1 };
    } else if (ch === "\n" || ch === "\r") {
      return { ok: false, err: 6 };
    }
  }
  return { ok: false, err: 6 };
}

function unquoteJs(raw) {
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    const inner = raw.slice(1, -1);
    if (!inner.includes("\\")) return inner;
    let out = "";
    let esc = false;
    for (const ch of inner) {
      if (esc) {
        esc = false;
        out += ch;
      } else if (ch === "\\") {
        esc = true;
      } else {
        out += ch;
      }
    }
    return out;
  }
  return raw;
}

function parseMediaTypeJs(s) {
  const bytes = enc.encode(s);
  let slashByte = -1;
  const lim = Math.min(bytes.length, 128);
  for (let i = 0; i < lim; i++) {
    if (bytes[i] === 0x2f) {
      slashByte = i;
      break;
    }
  }
  if (slashByte < 0) return { ok: false, err: 1 };
  const slashIdx = s.indexOf("/");
  const ty = s.slice(0, slashIdx);
  const right = s.slice(slashIdx + 1);
  if (!isRestrictedName(ty)) return { ok: false, err: 1 };

  let suffixEnd = right.length;
  for (let i = 0; i < right.length; i++) {
    const c = right.charCodeAt(i);
    if (c > 0x7f || !isRestrictedChar(c)) {
      suffixEnd = i;
      break;
    }
  }
  const plusIdx = right.slice(0, suffixEnd).lastIndexOf("+");
  const subty = plusIdx >= 0 ? right.slice(0, plusIdx) : right.slice(0, suffixEnd);
  const suffix = plusIdx >= 0 ? right.slice(plusIdx + 1, suffixEnd) : "";
  if (!isRestrictedName(subty)) return { ok: false, err: 2 };
  if (suffix.length > 0 && !isRestrictedName(suffix)) return { ok: false, err: 3 };

  const paramsStart = ty.length + 1 + subty.length + (suffix.length === 0 ? 0 : suffix.length + 1);
  let rest = s.slice(paramsStart);
  const params = [];
  while (true) {
    const semi = rest.indexOf(";");
    if (semi < 0) {
      if (allOws(rest)) break;
      return { ok: false, err: 4 };
    }
    const ows = rest.slice(0, semi);
    const after = rest.slice(semi + 1);
    if (!allOws(ows)) return { ok: false, err: 4 };
    if (allOws(after)) break;

    const eq = after.indexOf("=");
    if (eq < 0) return { ok: false, err: 4 };
    const rawName = after.slice(0, eq);
    const rawAfterEq = after.slice(eq + 1);
    let kTrim = 0;
    while (kTrim < rawName.length && isOws(rawName[kTrim])) kTrim++;
    const key = rawName.slice(kTrim);
    if (!isRestrictedName(key)) return { ok: false, err: 5 };

    let val;
    let consumedInAfterEq;
    if (rawAfterEq.startsWith('"')) {
      const q = parseQuotedValueJs(rawAfterEq.slice(1));
      if (!q.ok) return { ok: false, err: q.err };
      consumedInAfterEq = 1 + q.len;
      val = rawAfterEq.slice(0, consumedInAfterEq);
    } else {
      let ve = 0;
      while (ve < rawAfterEq.length) {
        const c = rawAfterEq.charCodeAt(ve);
        if (c > 0x7f || !isRestrictedChar(c)) break;
        ve++;
      }
      consumedInAfterEq = ve;
      val = rawAfterEq.slice(0, ve);
    }
    params.push([key, val]);
    rest = rawAfterEq.slice(consumedInAfterEq);
  }

  let canon = `${ty.toLowerCase()}/${subty.toLowerCase()}`;
  if (suffix.length > 0) canon += `+${suffix.toLowerCase()}`;
  for (const [k, v] of params) {
    canon += `; ${k.toLowerCase()}=${v}`;
  }
  return { ok: true, ty, subty, suffix: suffix.length > 0 ? suffix : null, params, canon };
}

function splitListJs(s) {
  const out = [];
  let rest = s;
  while (true) {
    let idx = 0;
    while (idx < rest.length && isOws(rest[idx])) idx++;
    rest = rest.slice(idx);
    if (rest.length === 0) break;

    let end = 0;
    let quoted = false;
    let escaped = false;
    while (end < rest.length) {
      const ch = rest[end];
      if (escaped) {
        escaped = false;
      } else if (ch === '"') {
        quoted = !quoted;
      } else if (ch === "\\" && quoted) {
        escaped = true;
      } else if (ch === "," && !quoted) {
        break;
      }
      end++;
    }
    out.push(rest.slice(0, end));
    rest = rest.slice(Math.min(rest.length, end + 1));
  }
  return out;
}

// --- Generate 4,000 Records (3,200 single + 800 Accept lists) ---

const SINGLE_COUNT = 3200;
const LIST_COUNT = 800;
const TOTAL_RECORDS = SINGLE_COUNT + LIST_COUNT;
const records = [];

for (let i = 0; i < SINGLE_COUNT; i++) {
  records.push({ kind: 0, text: makeSingleRecord(i) });
}
for (let i = 0; i < LIST_COUNT; i++) {
  records.push({ kind: 1, text: makeAcceptRecord(i) });
}

// Interleave deterministically so single & list records alternate throughout the stream
for (let i = records.length - 1; i > 0; i--) {
  const j = randInt(i + 1);
  const tmp = records[i];
  records[i] = records[j];
  records[j] = tmp;
}

// Compute oracle checksum + exact valid/error totals
let h = FNV_OFFSET;
let validCount = 0;
let errCount = 0;
let maxRecBytes = 0;

for (const rec of records) {
  const rawBytes = enc.encode(rec.text);
  if (rawBytes.length > maxRecBytes) maxRecBytes = rawBytes.length;
  if (rawBytes.length > 400) {
    throw new Error(`record unexpectedly long (${rawBytes.length} bytes): ${rec.text}`);
  }
  if (rec.kind === 0) {
    const r = parseMediaTypeJs(rec.text);
    if (r.ok) {
      validCount++;
      h = mix(h, 1);
      h = foldStr(h, r.ty);
      h = foldStr(h, r.subty);
      if (r.suffix !== null) {
        h = mix(h, 1);
        h = foldStr(h, r.suffix);
      } else {
        h = mix(h, 0);
      }
      h = foldStr(h, r.canon);
      for (const [k, v] of r.params) {
        h = foldStr(h, k);
        h = foldStr(h, unquoteJs(v));
      }
      h = mix(h, r.params.length);
    } else {
      errCount++;
      h = mix(h, 0);
      h = mix(h, r.err);
    }
  } else {
    const segs = splitListJs(rec.text);
    for (const seg of segs) {
      const r = parseMediaTypeJs(seg);
      if (r.ok) {
        validCount++;
        h = mix(h, 2);
        h = foldStr(h, r.ty);
        h = foldStr(h, r.subty);
        if (r.suffix !== null) {
          h = mix(h, 1);
          h = foldStr(h, r.suffix);
        } else {
          h = mix(h, 0);
        }
        let qVal = null;
        for (const [k, v] of r.params) {
          if (k.toLowerCase() === "q") qVal = v;
        }
        if (qVal !== null) {
          h = mix(h, 1);
          h = foldStr(h, unquoteJs(qVal));
        } else {
          h = mix(h, 0);
        }
        for (const [k, v] of r.params) {
          h = foldStr(h, k);
          h = foldStr(h, unquoteJs(v));
        }
        h = mix(h, r.params.length);
      } else {
        errCount++;
        h = mix(h, 3);
        h = mix(h, r.err);
      }
    }
    h = mix(h, segs.length);
  }
}

h = mix(h, validCount);
h = mix(h, errCount);
if (h === REJECTED) h = h ^ 1n;

// Serialize binary "MTYP" bundle
const chunks = [];
const hdr = Buffer.alloc(16);
hdr.write("MTYP", 0, "ascii");
hdr.writeUInt32LE(TOTAL_RECORDS, 4);
hdr.writeUInt32LE(validCount, 8);
hdr.writeUInt32LE(errCount, 12);
chunks.push(hdr);

for (const rec of records) {
  const payload = Buffer.from(rec.text, "utf8");
  const prefix = Buffer.alloc(3);
  prefix.writeUInt8(rec.kind, 0);
  prefix.writeUInt16LE(payload.length, 1);
  chunks.push(prefix, payload);
}

const bin = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, bin);

const sha256 = crypto.createHash("sha256").update(bin).digest("hex");
console.log(
  JSON.stringify(
    {
      file: OUT_PATH,
      bytes: bin.length,
      sha256,
      records: TOTAL_RECORDS,
      single: SINGLE_COUNT,
      lists: LIST_COUNT,
      valid_count: validCount,
      err_count: errCount,
      max_rec_bytes: maxRecBytes,
      oracle_hex: "0x" + h.toString(16).padStart(16, "0"),
      oracle_dec: h.toString(10),
    },
    null,
    2,
  ),
);
