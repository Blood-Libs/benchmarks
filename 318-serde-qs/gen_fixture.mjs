#!/usr/bin/env node
// Deterministic fixture generator for `_bench/318-serde-qs/fixture.bin`.
// Zero Math.random(), zero timestamps — strictly reproducible Mulberry32 PRNG.
//
// Binary layout:
//   Header (16 bytes):
//     0..4   ASCII magic "SQS1"
//     4..8   count: u32 LE (total records)
//     8..12  expected_valid: u32 LE
//     12..16 expected_errors: u32 LE
//   Records (repeated `count` times):
//     0      kind: u8 (0 = SearchQuery, 1 = FormPayload, 2 = NestedMap depth=1, 3 = StrictQuery)
//     1..3   rlen: u16 LE
//     3..3+rlen  raw query-string bytes

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic PRNG (Mulberry32)
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = makeRng(0x3180_5e1d);
const pick = (arr) => arr[rng() % arr.length];

const QUERIES = [
  "wireless+noise+cancelling+headphones",
  "caf%C3%A9+espresso+grinder+%26+filters",
  "mechanical+keyboard+65%25+hot-swap",
  "USB-C+dock+4K+60Hz+%2B+PD+100W",
  "running+shoes+S%C3%A3o+Paulo+edition",
  "OLED+monitor+%3C27in%3E+HDR400",
  "smart+watch+GPS+%E6%97%A5%E6%9C%AC+model",
  "camera+lens+35mm+f%2F1.4+%22pro%22",
];

const CATEGORIES = ["audio", "electronics", "home+kitchen", "wearables", "optics+%26+photo", "computing"];
const CURRENCIES = ["USD", "BRL", "EUR", "GBP", "JPY"];
const TAGS = ["sale", "featured", "new+arrival", "prime+eligible", "top+rated", "eco-friendly", "clearance+50%25", "bundle+%26+save"];
const SORT_FIELDS = ["created_at", "price", "rating", "popularity", "discount_pct", "relevance"];
const SORT_DIRS = ["asc", "desc"];
const META_KEYS = ["utm_source", "utm_campaign", "region", "locale", "ab_group", "channel", "client_ver", "device"];
const META_VALS = ["google_ads", "black+friday+2026", "br-sp", "pt-BR", "en-US", "variant_b", "web+mobile", "v4.12.0"];
const CURSORS = ["cur_a1b2c3%2B99", "eyJvZmZzZXQiOjUwfQ%3D%3D", "tok_009911_xyz", "next%2Fpage%2F7"];

const USER_NAMES = ["Ana%20Silva", "Jo%C3%A3o%20Pedro", "Maria%20Clara%20Souza", "Kenji%20Tanaka", "Elena%20Rostova", "Carlos%20Mendez"];
const EMAILS = ["ana.silva%40example.com", "joao%2Bdev%40acme.org", "maria%40corp.com.br", "kenji%40tokyo.jp", "elena%40nordic.io"];
const ROLES = ["admin", "editor", "billing%20ops", "viewer", "support%20lead", "auditor"];
const PREF_KEYS = ["theme", "lang", "tz", "digest", "layout", "currency"];
const PREF_VALS = ["dark%20mode", "pt-BR", "America%2FSao_Paulo", "weekly%21", "compact%3A2", "BRL"];

const NS_KEYS = ["billing", "catalog", "identity", "telemetry", "routing", "feature"];
const GRP_KEYS = ["prod", "staging", "canary", "edge", "fallback"];
const SUB_KEYS = ["host", "timeout", "retries", "weight", "region", "mode"];
const SUB_VALS = ["api.service.local", "3000", "retry+backoff", "100%25+strict", "us-east-1", "active+%26+healthy"];

const TOKENS = ["tok_live_88a9b", "sk_test_100%25ok", "jwt_hdr.pay.sig", "sess+id%2B42", "key_caf%C3%A9_01"];

const records = [];

// ---------------------------------------------------------------------------
// Kind 0: 300 SearchQuery records (275 valid + 25 malformed)
// ---------------------------------------------------------------------------
for (let i = 0; i < 275; i++) {
  const parts = [];
  parts.push(`q=${pick(QUERIES)}`);
  parts.push(`filter[category]=${pick(CATEGORIES)}`);
  if (i % 7 === 0) {
    parts.push("filter[in_stock]"); // bare flag -> true
  } else if (i % 7 === 1) {
    parts.push("filter[in_stock]="); // Null -> true
  } else {
    parts.push(`filter[in_stock]=${i % 2 === 0 ? "true" : "false"}`);
  }
  // Optional price bounds
  if (i % 5 !== 0) {
    parts.push(`filter[price][gte]=${(rng() % 500) * 10}`);
  } else if (i % 10 === 0) {
    parts.push("filter[price][gte]"); // NoValue -> None
  }
  if (i % 4 !== 0) {
    parts.push(`filter[price][lte]=${1000 + (rng() % 9000)}`);
  }
  parts.push(`filter[price][currency]=${pick(CURRENCIES)}`);

  // Tags: mix of unindexed [], indexed [0].., empty, and repeated unindexed
  const tagCount = rng() % 5;
  if (tagCount === 0) {
    parts.push("filter[tags]=");
  } else if (i % 3 === 0) {
    // Out-of-order indexed tags
    for (let t = tagCount - 1; t >= 0; t--) {
      parts.push(`filter[tags][${t}]=${pick(TAGS)}`);
    }
  } else {
    for (let t = 0; t < tagCount; t++) {
      parts.push(`filter[tags][]=${pick(TAGS)}`);
    }
  }

  // Sort: out-of-order indexed array of structs
  const sortCount = rng() % 4;
  for (let s = sortCount - 1; s >= 0; s--) {
    parts.push(`sort[${s}][field]=${pick(SORT_FIELDS)}`);
    parts.push(`sort[${s}][dir]=${pick(SORT_DIRS)}`);
  }

  // Page: limit, offset (occasionally duplicated to exercise TakeLast), optional cursor
  if (i % 9 === 0) {
    parts.push(`page[limit]=10`);
  }
  parts.push(`page[limit]=${10 + (rng() % 90)}`);
  parts.push(`page[offset]=${(rng() % 20) * 25}`);
  const cmode = i % 4;
  if (cmode === 0) {
    parts.push(`page[cursor]=${pick(CURSORS)}`);
  } else if (cmode === 1) {
    parts.push("page[cursor]="); // Some("")
  } else if (cmode === 2) {
    parts.push("page[cursor]"); // None
  }

  // Dynamic meta map (distinct non-numeric keys)
  const metaCount = rng() % 5;
  const usedMeta = new Set();
  for (let m = 0; m < metaCount; m++) {
    const mk = META_KEYS[(rng() + m) % META_KEYS.length];
    if (!usedMeta.has(mk)) {
      usedMeta.add(mk);
      parts.push(`meta[${mk}]=${pick(META_VALS)}`);
    }
  }

  // Occasionally inject an ignored unknown field (including invalid UTF-8 on ignored field!)
  if (i % 13 === 0) {
    parts.push("ignored_extra=unused+%E9");
  }

  records.push({ kind: 0, payload: Buffer.from(parts.join("&"), "ascii") });
}

// 25 malformed Kind 0 queries
const MALFORMED_K0 = [
  "q=ok&filter[category=unclosed&page[limit]=10&page[offset]=0",
  "q=ok&filter[category]extra=1&page[limit]=10&page[offset]=0",
  "q=ok&filter[tags][]=a&filter[tags][b]=c&page[limit]=10&page[offset]=0",
  "q=ok&filter[tags]=a&filter[tags][]=b&page[limit]=10&page[offset]=0",
  "q=ok&filter=scalar&filter[category]=a&page[limit]=10&page[offset]=0",
  "q=ok&sort[][field]=price&sort[][dir]=asc&page[limit]=10&page[offset]=0",
  "q=ok&filter[tags][]x=1&page[limit]=10&page[offset]=0",
  "q=ok&sort[0][field]=price&sort[0][dir]=asc&sort[2][field]=rating&sort[2][dir]=desc&page[limit]=10&page[offset]=0",
  "q=bad%E9utf8&page[limit]=10&page[offset]=0",
  "q=ok&page[limit]=not_a_num&page[offset]=0",
  "q=ok&filter[in_stock]=maybe&page[limit]=10&page[offset]=0",
  "q=ok&filter[price][gte]=&page[limit]=10&page[offset]=0",
  "page[limit]=10&page[offset]=0", // missing required `q`
  "q=missing_page", // missing required `page`
  "q=ok&sort[0][field]=price&page[limit]=10&page[offset]=0", // missing `dir` in sort[0]
];
for (let i = 0; i < 25; i++) {
  records.push({ kind: 0, payload: Buffer.from(MALFORMED_K0[i % MALFORMED_K0.length], "ascii") });
}

// ---------------------------------------------------------------------------
// Kind 1: 140 FormPayload records (130 valid + 10 malformed), use_form_encoding = true
// ---------------------------------------------------------------------------
for (let i = 0; i < 130; i++) {
  const parts = [];
  parts.push(`user%5Bname%5D=${pick(USER_NAMES)}`);
  parts.push(`user%5Bemail%5D=${pick(EMAILS)}`);
  parts.push(`user%5Bage%5D=${18 + (rng() % 60)}`);
  parts.push(`user%5Bactive%5D=${i % 3 === 0 ? "false" : "true"}`);

  const rc = rng() % 4;
  if (rc === 0) {
    parts.push("roles=");
  } else {
    for (let r = 0; r < rc; r++) {
      if (i % 2 === 0) {
        parts.push(`roles%5B%5D=${pick(ROLES)}`);
      } else {
        parts.push(`roles%5B${r}%5D=${pick(ROLES)}`);
      }
    }
  }

  const pc = rng() % 5;
  const usedP = new Set();
  for (let p = 0; p < pc; p++) {
    const pk = PREF_KEYS[(rng() + p) % PREF_KEYS.length];
    if (!usedP.has(pk)) {
      usedP.add(pk);
      parts.push(`prefs%5B${pk}%5D=${pick(PREF_VALS)}`);
    }
  }

  records.push({ kind: 1, payload: Buffer.from(parts.join("&"), "ascii") });
}

const MALFORMED_K1 = [
  "user%5Bname=unclosed&user%5Bemail%5D=a@b&user%5Bage%5D=20&user%5Bactive%5D=true",
  "user%5Bname%5D=ok&user%5Bemail%5D=a@b&user%5Bage%5D=xyz&user%5Bactive%5D=true",
  "user%5Bname%5D=%FF&user%5Bemail%5D=a@b&user%5Bage%5D=20&user%5Bactive%5D=true",
  "user%5Bname%5D=ok&user%5Bage%5D=20&user%5Bactive%5D=true", // missing email
  "user%5Bname%5D=ok&user%5Bemail%5D=a@b&user%5Bage%5D=20&user%5Bactive%5D=true&roles%5B0%5D=a&roles%5B2%5D=b",
];
for (let i = 0; i < 10; i++) {
  records.push({ kind: 1, payload: Buffer.from(MALFORMED_K1[i % MALFORMED_K1.length], "ascii") });
}

// ---------------------------------------------------------------------------
// Kind 2: 80 Nested 3-level Map records with max_depth=1 parse capping (75 valid + 5 malformed)
// ---------------------------------------------------------------------------
for (let i = 0; i < 75; i++) {
  const parts = [];
  const entries = 2 + (rng() % 5);
  const used = new Set();
  for (let e = 0; e < entries; e++) {
    const ns = pick(NS_KEYS);
    const grp = pick(GRP_KEYS);
    const sub1 = pick(SUB_KEYS);
    const sub2 = pick(SUB_KEYS);
    const tail = (e % 2 === 0) ? `[${sub1}][${sub2}]` : `[${sub1}]`;
    const fullKey = `${ns}|${grp}|${tail}`;
    if (!used.has(fullKey)) {
      used.add(fullKey);
      parts.push(`${ns}[${grp}]${tail}=${pick(SUB_VALS)}`);
    }
  }
  records.push({ kind: 2, payload: Buffer.from(parts.join("&"), "ascii") });
}

const MALFORMED_K2 = [
  "ns[grp=unclosed",
  "ns=scalar&ns[grp][k]=1",
  "ns[grp][k]=%E9",
  "ns[grp]=scalar&ns[grp][k]=1",
  "ns[]=1&ns[grp][k]=2",
];
for (let i = 0; i < 5; i++) {
  records.push({ kind: 2, payload: Buffer.from(MALFORMED_K2[i], "ascii") });
}

// ---------------------------------------------------------------------------
// Kind 3: 80 StrictQuery records (DuplicateKeyBehavior::Error, 60 valid + 20 duplicate errors)
// ---------------------------------------------------------------------------
for (let i = 0; i < 60; i++) {
  const parts = [];
  parts.push(`id=${1000 + i * 37}`);
  parts.push(`token=${pick(TOKENS)}`);
  const fc = rng() % 4;
  for (let f = 0; f < fc; f++) {
    parts.push(`flags=${pick(TAGS)}`);
  }
  records.push({ kind: 3, payload: Buffer.from(parts.join("&"), "ascii") });
}
for (let i = 0; i < 20; i++) {
  const q =
    i % 2 === 0
      ? `id=${i}&id=${i + 1}&token=${pick(TOKENS)}&flags=a&flags=b`
      : `id=${i + 10}&token=first&token=second&flags=a`;
  records.push({ kind: 3, payload: Buffer.from(q, "ascii") });
}

// Total: 300 + 140 + 80 + 80 = 600 records (540 valid, 60 errors)
const expectedValid = 275 + 130 + 75 + 60;
const expectedErrors = 25 + 10 + 5 + 20;

const chunks = [];
const hdr = Buffer.alloc(16);
hdr.write("SQS1", 0, 4, "ascii");
hdr.writeUInt32LE(records.length, 4);
hdr.writeUInt32LE(expectedValid, 8);
hdr.writeUInt32LE(expectedErrors, 12);
chunks.push(hdr);

for (const rec of records) {
  const rh = Buffer.alloc(3);
  rh.writeUInt8(rec.kind, 0);
  rh.writeUInt16LE(rec.payload.length, 1);
  chunks.push(rh, rec.payload);
}

const out = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, out);
const sha = crypto.createHash("sha256").update(out).digest("hex");
console.log(
  `Wrote ${OUT_PATH}: ${out.length} bytes, ${records.length} records (valid=${expectedValid}, errors=${expectedErrors}), sha256=${sha}`
);
