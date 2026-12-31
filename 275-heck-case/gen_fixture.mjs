#!/usr/bin/env node
// Deterministic generator for 275-heck-case benchmark fixture ("HCK1")
// + independent JS parity oracle matching `heck 0.5.0` verbatim.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_COUNT = 8_000;
const UNICODE_TARGET = 1_200; // 15% Unicode, 85% pure ASCII

// Mulberry32 deterministic PRNG (no Math.random, no clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// ---------------------------------------------------------------------------
// Independent Oracle matching `heck 0.5.0` (`src/lib.rs` + all 8 modules)
// ---------------------------------------------------------------------------
const RE_ALNUM = /\p{Alphabetic}|\p{N}/u;
const RE_LOWER = /\p{Lowercase}/u;
const RE_UPPER = /\p{Uppercase}/u;

const isAlnum = (ch) => RE_ALNUM.test(ch);
const isLower = (ch) => RE_LOWER.test(ch);
const isUpper = (ch) => RE_UPPER.test(ch);

function wordLower(word) {
  let out = '';
  for (let i = 0; i < word.length; i++) {
    const c = word[i];
    if (c === 'Σ' && i === word.length - 1) {
      out += 'ς';
    } else {
      out += c.toLowerCase();
    }
  }
  return out;
}

function wordUpper(word) {
  let out = '';
  for (let i = 0; i < word.length; i++) {
    out += word[i].toUpperCase();
  }
  return out;
}

function wordCapitalize(word) {
  if (word.length === 0) return '';
  return word[0].toUpperCase() + wordLower(word.slice(1));
}

function heckTransform(s, withWord, sep) {
  const chars = [...s];
  let out = '';
  let firstWord = true;
  let idx = 0;
  const n = chars.length;

  while (idx <= n) {
    const runStart = idx;
    while (idx < n && isAlnum(chars[idx])) idx++;
    const word = chars.slice(runStart, idx);

    let init = 0;
    let mode = 0; // 0 = Boundary, 1 = Lowercase, 2 = Uppercase
    for (let i = 0; i < word.length; i++) {
      const c = word[i];
      if (i + 1 < word.length) {
        const next = word[i + 1];
        const nextMode = isLower(c) ? 1 : isUpper(c) ? 2 : mode;
        if (nextMode === 1 && isUpper(next)) {
          if (!firstWord) out += sep;
          out += withWord(word.slice(init, i + 1), firstWord);
          firstWord = false;
          init = i + 1;
          mode = 0;
        } else if (mode === 2 && isUpper(c) && isLower(next)) {
          if (!firstWord) out += sep;
          else firstWord = false;
          out += withWord(word.slice(init, i), firstWord);
          init = i;
          mode = 0;
        } else {
          mode = nextMode;
        }
      } else {
        if (!firstWord) out += sep;
        else firstWord = false;
        out += withWord(word.slice(init), firstWord);
      }
    }
    idx++;
  }
  return out;
}

function oracleConvertAll8(s) {
  let lcFirst = true;
  return [
    heckTransform(s, (w) => wordLower(w), '_'),
    heckTransform(s, (w) => wordUpper(w), '_'),
    heckTransform(s, (w) => wordLower(w), '-'),
    heckTransform(s, (w) => wordUpper(w), '-'),
    heckTransform(s, (w) => wordCapitalize(w), ''),
    heckTransform(s, (w) => {
      if (lcFirst) {
        lcFirst = false;
        return wordLower(w);
      }
      return wordCapitalize(w);
    }, ''),
    heckTransform(s, (w) => wordCapitalize(w), ' '),
    heckTransform(s, (w) => wordCapitalize(w), '-'),
  ];
}

// ---------------------------------------------------------------------------
// Fixture Construction (8,000 realistic code/API/CLI/SQL/GraphQL/Unicode IDs)
// ---------------------------------------------------------------------------
const rng = mulberry32(0x275c_a5e1);
const pick = (arr) => arr[rng() % arr.length];
const randInt = (lo, hi) => lo + (rng() % (hi - lo + 1));

const curatedAscii = [
  'CamelCase',
  'This is Human case.',
  'MixedUP CamelCase, with some Spaces',
  'mixed_up_ snake_case with some _spaces',
  'kebab-case',
  'SHOUTY_SNAKE_CASE',
  'SHOUTY-KEBAB-CASE',
  'snake_case',
  'this-contains_ ALLKinds OfWord_Boundaries',
  'XMLHttpRequest',
  'FIELD_NAME11',
  '99BOTTLES',
  'FieldNamE11',
  'abc123def456',
  'abc123DEF456',
  'abc123Def456',
  'abc123DEf456',
  'ABC123def456',
  'ABC123DEF456',
  'ABC123Def456',
  'ABC123DEf456',
  'ABC123dEEf456FOO',
  'abcDEF',
  'ABcDE',
  'HTTP2ServerConfig',
  'getOAuth2AccessToken',
  'xml_http_request_v2',
  'my-kebab-endpoint',
  'Title Case With Punctuation!',
  'sha256Hash128Bit',
  '2DArray',
  'v2Beta1',
  'IPv4Address',
  'IPv6PrefixLen',
  'UTF8DecoderState',
  'APIv2Endpoint',
  '__double__underscore__key__',
  '---leading-and-trailing---',
  '',
  '___',
  'a',
  'A',
  'aB',
  'ABc',
  'std::collections::BTreeMap',
  '/api/v2/orgs/{org_id}/webhooks',
  'X-Forwarded-Proto-Version',
  'Content-Security-Policy: default-src',
];

const curatedUnicode = [
  'XΣXΣ baﬄe',
  'caféCrème',
  'überAlles',
  'ПриветМир',
  'straßeName',
  'GROẞE_STRAẞE',
  'İstanbulCity',
  'kırmızı_elma',
  'ΣΑΜΟΣ_ΝΗΣΟΣ',
  'ΟΔΥΣΣΕΥΣ_ΑΒΓ',
  'naïveApproach',
  'sãoPauloRegion',
  'résuméParser',
  'ÅngströmUnit',
  'ŁódźGateway',
  'ÆtherŒuvre',
  'baﬄeCase_ﬁle_ﬂag',
  'لِنَذْهَبْ إِلَى السِّيْنَمَا',
  'ファイルを読み込み',
  '祝你一天过得愉快',
  '한국어_handlerV2',
  'HTTPЗапросV2',
  '🚀launch_rocket🎉',
  '«alpha»—«beta»·«gamma»',
  'very_long_ascii_prefix_before_café_straße_Σ',
];

const ACRONYMS = [
  'HTTP', 'HTTP2', 'HTTPS', 'XML', 'JSON', 'SQL', 'OAuth2', 'TLS13', 'AES256',
  'SHA256', 'UTF8', 'UTF16', 'GRPC', 'UUID', 'HTML5', 'CSS3', 'DNS', 'TCP',
  'UDP', 'IPv4', 'IPv6', 'API', 'APIv2', 'SDK', 'CLI', 'URL', 'URI', 'JWT',
  'CPU', 'GPU', 'SIMD', 'WASM32', 'IO', 'EOF', 'RPC', 'AST', 'IR', 'VM',
];

const WORDS_LOW = [
  'user', 'account', 'order', 'payment', 'invoice', 'session', 'token', 'cache',
  'worker', 'queue', 'stream', 'buffer', 'socket', 'packet', 'header', 'footer',
  'config', 'option', 'parser', 'writer', 'reader', 'client', 'server', 'router',
  'handler', 'service', 'cluster', 'replica', 'shard', 'ledger', 'metric', 'trace',
  'schema', 'query', 'index', 'cursor', 'window', 'frame', 'policy', 'budget',
  'retry', 'timeout', 'backoff', 'limit', 'quota', 'health', 'status', 'event',
  'batch', 'chunk', 'digest', 'cipher', 'secret', 'nonce', 'scalar', 'vector',
];

const WORDS_CAP = WORDS_LOW.map((w) => w[0].toUpperCase() + w.slice(1));
const WORDS_UP = WORDS_LOW.map((w) => w.toUpperCase());

const VERBS = ['get', 'set', 'fetch', 'parse', 'build', 'encode', 'decode', 'verify', 'compute', 'resolve', 'flush', 'drain', 'sync', 'emit'];
const VERSIONS = ['v1', 'v2', 'V2', 'v3Beta1', '128Bit', '256Bit', '64', '32', '2026', '01', 'Alpha2'];
const SEPS = ['_', '__', '-', '--', ' ', '  ', '.', '::', '/', ':', ', ', ' - '];

const UNI_WORDS_MIXED = [
  'café', 'Crème', 'über', 'Alles', 'straße', 'Große', 'naïve', 'São', 'Paulo',
  'résumé', 'Ångström', 'Łódź', 'Æther', 'Œuvre', 'niño', 'piñata', 'façade',
  'coöperate', 'château', 'garçon', 'für', 'Österreich', 'München', 'Zürich',
];

const UNI_GREEK = ['XΣXΣ', 'ΣΑΜΟΣ', 'ΝΗΣΟΣ', 'άλφα', 'Βήτα', 'Γάμμα', 'Δέλτα', 'ΟΔΥΣΣΕΥΣ', 'κώδικας', 'Λόγος'];
const UNI_CYRILLIC = ['Привет', 'Мир', 'Сервер', 'Запрос', 'Ответ', 'База', 'Данных', 'Кэш', 'Токен', 'Пользователь', 'Событие', 'КИРИЛЛИЦА'];
const UNI_EXTRA = ['baﬄe', 'ﬁle', 'ﬂag', 'oﬃce', 'İstanbul', 'kırmızı', 'şehir', '日本語', 'テスト', '한국어', 'العربية'];

const entries = [];
for (const s of curatedAscii) entries.push(s);
for (const s of curatedUnicode) entries.push(s);

const asciiTarget = TOTAL_COUNT - UNICODE_TARGET;
let asciiCount = curatedAscii.length;
let unicodeCount = curatedUnicode.length;

while (asciiCount < asciiTarget) {
  const kind = rng() % 10;
  let s;
  if (kind <= 1) {
    // CamelCase / PascalCase with acronyms & versions (e.g. getOAuth2AccessTokenV2)
    const parts = [];
    if ((rng() & 1) === 0) parts.push(pick(VERBS));
    const nParts = randInt(2, 5);
    for (let i = 0; i < nParts; i++) {
      const r = rng() % 5;
      if (r === 0) parts.push(pick(ACRONYMS));
      else if (r === 1 && i === nParts - 1) parts.push(pick(VERSIONS));
      else parts.push(pick(WORDS_CAP));
    }
    s = parts.join('');
  } else if (kind <= 3) {
    // snake_case / SHOUTY_SNAKE_CASE (SQL columns, env vars, Rust consts)
    const shouty = (rng() & 1) === 0;
    const nParts = randInt(2, 6);
    const parts = [];
    for (let i = 0; i < nParts; i++) {
      parts.push(shouty ? pick(WORDS_UP) : pick(WORDS_LOW));
    }
    if ((rng() % 3) === 0) parts.push(pick(VERSIONS));
    const sep = (rng() % 6) === 0 ? '__' : '_';
    const lead = (rng() % 10) === 0 ? '__' : '';
    const trail = (rng() % 10) === 0 ? '_' : '';
    s = lead + parts.join(sep) + trail;
  } else if (kind <= 5) {
    // kebab-case / Train-Case / HTTP headers / CLI flags
    const mode = rng() % 3;
    const nParts = randInt(2, 5);
    const parts = [];
    for (let i = 0; i < nParts; i++) {
      if (mode === 0) parts.push(pick(WORDS_LOW));
      else if (mode === 1) parts.push(pick(WORDS_CAP));
      else parts.push(pick(WORDS_UP));
    }
    const prefix = mode === 0 && (rng() % 3) === 0 ? '--' : mode === 1 && (rng() % 3) === 0 ? 'X-' : '';
    s = prefix + parts.join('-');
  } else if (kind <= 7) {
    // Title / sentence with punctuation & mixed separators
    const nParts = randInt(3, 6);
    const parts = [];
    for (let i = 0; i < nParts; i++) {
      const r = rng() % 4;
      if (r === 0) parts.push(pick(ACRONYMS));
      else if (r === 1) parts.push(pick(WORDS_CAP));
      else if (r === 2) parts.push(pick(WORDS_LOW));
      else parts.push(pick(WORDS_UP));
    }
    let out = parts[0];
    for (let i = 1; i < parts.length; i++) {
      out += pick(SEPS) + parts[i];
    }
    if ((rng() & 1) === 0) out += pick(['!', '?', '.', ' (v2)', ': ok']);
    s = out;
  } else if (kind === 8) {
    // Namespaced / URL paths / GraphQL & package paths
    const sep = pick(['::', '/', '.', '->', ':']);
    const nParts = randInt(2, 5);
    const parts = [];
    for (let i = 0; i < nParts; i++) {
      parts.push((rng() & 1) === 0 ? pick(WORDS_LOW) + pick(WORDS_CAP) : pick(WORDS_CAP) + pick(ACRONYMS));
    }
    s = (sep === '/' ? '/' : '') + parts.join(sep);
  } else {
    // Digit-heavy & acronym edge cases (sha256Hash128Bit, abc123DEf456, 2DArray)
    const p1 = pick(['abc', 'ABC', 'v2', 'sha256', 'aes128', 'http2', '99', '2D', 'r2d2', 'Field']);
    const p2 = pick(['123', '456', '', '00', 'V3', 'Beta1']);
    const p3 = pick(['Def', 'DEF', 'DEf', 'def', 'Hash', 'Config', 'Endpoint', 'NamE11']);
    const p4 = pick(['', '456', 'FOO', 'Bar', '128Bit', '_v2']);
    s = p1 + p2 + p3 + p4;
  }

  if (Buffer.byteLength(s, 'utf8') <= 140) {
    entries.push(s);
    asciiCount++;
  }
}

while (unicodeCount < UNICODE_TARGET) {
  const kind = rng() % 5;
  let s;
  if (kind === 0) {
    // Latin accented camelCase / snake_case / kebab-case
    const nParts = randInt(2, 4);
    const sep = pick(['', '_', '-', ' ']);
    const parts = [];
    for (let i = 0; i < nParts; i++) {
      parts.push((rng() % 3) === 0 ? pick(WORDS_CAP) : pick(UNI_WORDS_MIXED));
    }
    s = parts.join(sep);
  } else if (kind === 1) {
    // Cyrillic identifiers (mixed with acronyms/digits)
    const nParts = randInt(2, 4);
    const sep = pick(['', '_', '-', ' ']);
    const parts = [];
    for (let i = 0; i < nParts; i++) {
      parts.push((rng() % 4) === 0 ? pick(ACRONYMS) : pick(UNI_CYRILLIC));
    }
    if ((rng() % 3) === 0) parts.push(pick(VERSIONS));
    s = parts.join(sep);
  } else if (kind === 2) {
    // Greek with final sigma & mixed Latin
    const nParts = randInt(2, 4);
    const sep = pick(['_', ' ', '-', '']);
    const parts = [];
    for (let i = 0; i < nParts; i++) {
      parts.push((rng() % 3) === 0 ? pick(WORDS_CAP) : pick(UNI_GREEK));
    }
    s = parts.join(sep);
  } else if (kind === 3) {
    // SpecialCasing (ß, ligatures, İstanbul) + CJK/Arabic/Hangul
    const nParts = randInt(2, 4);
    const sep = pick(['_', '-', ' ', '']);
    const parts = [];
    for (let i = 0; i < nParts; i++) {
      parts.push((rng() & 1) === 0 ? pick(UNI_EXTRA) : pick(UNI_WORDS_MIXED));
    }
    s = parts.join(sep);
  } else {
    // ASCII prefix transitioning into Unicode (exercises fast-path bailout + Unicode resume)
    s = `${pick(WORDS_LOW)}_${pick(WORDS_CAP)}_${pick(UNI_WORDS_MIXED)}_${pick(UNI_GREEK)}`;
  }

  if (Buffer.byteLength(s, 'utf8') <= 140) {
    entries.push(s);
    unicodeCount++;
  }
}

if (entries.length !== TOTAL_COUNT) {
  throw new Error(`Expected ${TOTAL_COUNT} entries, got ${entries.length}`);
}

// Deterministic Fisher-Yates shuffle
for (let i = entries.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  const tmp = entries[i];
  entries[i] = entries[j];
  entries[j] = tmp;
}

// Encode binary bundle "HCK1"
let maxRecLen = 0;
const chunks = [];
const header = Buffer.alloc(16);
chunks.push(header);

for (const entry of entries) {
  const raw = Buffer.from(entry, 'utf8');
  if (raw.length > 255) throw new Error(`Record too long (${raw.length}): ${entry}`);
  if (raw.length > maxRecLen) maxRecLen = raw.length;
  const lenBuf = Buffer.alloc(1);
  lenBuf[0] = raw.length;
  chunks.push(lenBuf, raw);
}

header.write('HCK1', 0, 4, 'ascii');
header.writeUInt32LE(TOTAL_COUNT, 4);
header.writeUInt32LE(maxRecLen, 8);
header.writeUInt32LE(0, 12);

const bundle = Buffer.concat(chunks);
writeFileSync(OUT_PATH, bundle);

// Compute independent FNV-1a 64-bit checksum matching kernel.blood & kernel.rs
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = (1n << 64n) - 1n;

const mix = (h, v) => ((h ^ v) * FNV_PRIME) & MASK64;
const foldBytes = (h, buf) => {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
};

let h = FNV_OFFSET;
let totalBytesOut = 0n;
let maxOutLen = 0;

for (const entry of entries) {
  const results = oracleConvertAll8(entry);
  for (const res of results) {
    const buf = Buffer.from(res, 'utf8');
    if (buf.length > maxOutLen) maxOutLen = buf.length;
    if (buf.length > 512) throw new Error(`Output exceeded 512 B (${buf.length}): ${entry}`);
    totalBytesOut += BigInt(buf.length);
    h = mix(h, BigInt(buf.length));
    h = foldBytes(h, buf);
  }
}

h = mix(h, BigInt(TOTAL_COUNT));
h = mix(h, totalBytesOut);
if (h === REJECTED) h ^= 1n;

const sha256 = createHash('sha256').update(bundle).digest('hex');
console.log(
  JSON.stringify(
    {
      fixture: OUT_PATH,
      bytes: bundle.length,
      kib: Number((bundle.length / 1024).toFixed(2)),
      sha256,
      entries: TOTAL_COUNT,
      ascii: asciiCount,
      unicode: unicodeCount,
      max_rec_len: maxRecLen,
      max_out_len: maxOutLen,
      total_bytes_out: totalBytesOut.toString(10),
      checksum_hex: '0x' + h.toString(16).padStart(16, '0'),
      checksum_dec: h.toString(10),
    },
    null,
    2,
  ),
);
