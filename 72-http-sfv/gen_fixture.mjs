#!/usr/bin/env node
// Deterministic fixture generator + independent RFC 9651 oracle for 72-http-sfv.
// Zero Math.random(), zero wall-clock reads.
// Binary framing: repeated [kind: u8][len: u16 LE][header_bytes: len]
//   kind 0 = Dictionary, kind 1 = List, kind 2 = Item

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

function mix(h, v) {
  return ((h ^ (BigInt.asUintN(64, BigInt(v)))) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// --- RFC 9651 Canonical Serializer (Independent Oracle) ---

function serDecimalScaled(scaled) {
  const v = BigInt(scaled);
  if (v === 0n) return '0.0';
  const sign = v < 0n ? '-' : '';
  const abs = v < 0n ? -v : v;
  const ip = abs / 1000n;
  const fp = Number(abs % 1000n);
  if (fp % 100 === 0) return `${sign}${ip}.${Math.floor(fp / 100)}`;
  if (fp % 10 === 0) return `${sign}${ip}.${String(Math.floor(fp / 10)).padStart(2, '0')}`;
  return `${sign}${ip}.${String(fp).padStart(3, '0')}`;
}

function serString(s) {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function serDisplayString(s) {
  const bytes = Buffer.from(s, 'utf8');
  let out = '%"';
  for (const b of bytes) {
    if (b === 0x25 || b === 0x22 || b <= 0x1f || b >= 0x7f) {
      out += '%' + b.toString(16).padStart(2, '0');
    } else {
      out += String.fromCharCode(b);
    }
  }
  return out + '"';
}

function serBare(bare) {
  switch (bare.t) {
    case 'int': return BigInt(bare.v).toString(10);
    case 'dec': return serDecimalScaled(bare.v);
    case 'str': return serString(bare.v);
    case 'tok': return bare.v;
    case 'bin': return ':' + Buffer.from(bare.v).toString('base64') + ':';
    case 'bool': return bare.v ? '?1' : '?0';
    case 'date': return '@' + BigInt(bare.v).toString(10);
    case 'disp': return serDisplayString(bare.v);
    default: throw new Error(`unknown bare type ${bare.t}`);
  }
}

// Non-canonical input rendering for bare items (valid RFC 9651 input)
function rawBare(bare, rng) {
  if (bare.t === 'dec') {
    const v = BigInt(bare.v);
    if (v === 0n && (rng() % 2 === 0)) return '-0.000';
    const sign = v < 0n ? '-' : '';
    const abs = v < 0n ? -v : v;
    const ip = abs / 1000n;
    const fp = String(Number(abs % 1000n)).padStart(3, '0');
    return `${sign}${ip}.${fp}`; // extra trailing zeros
  }
  return serBare(bare);
}

// Params with first-occurrence order, last-write-wins
function canonicalizeParams(pairs) {
  const map = new Map();
  for (const [k, v] of pairs) {
    map.set(k, v);
  }
  let out = '';
  for (const [k, v] of map.entries()) {
    out += ';' + k;
    if (!(v.t === 'bool' && v.v === true)) {
      out += '=' + serBare(v);
    }
  }
  return out;
}

function rawParams(pairs, rng) {
  let out = '';
  for (const [k, v] of pairs) {
    const sp = (rng() % 3 === 0) ? ' ' : '';
    out += ';' + sp + k;
    if (v.t === 'bool' && v.v === true) {
      if (rng() % 2 === 0) out += '=?1'; // redundant =?1 canonicalizes away
    } else {
      out += '=' + rawBare(v, rng);
    }
  }
  return out;
}

function serItem(item) {
  return serBare(item.bare) + canonicalizeParams(item.params);
}

function rawItem(item, rng) {
  return rawBare(item.bare, rng) + rawParams(item.params, rng);
}

function serInnerList(il) {
  return '(' + il.items.map(serItem).join(' ') + ')' + canonicalizeParams(il.params);
}

function rawInnerList(il, rng) {
  const sep = (rng() % 2 === 0) ? '  ' : ' ';
  const pad = (rng() % 3 === 0) ? ' ' : '';
  return '(' + pad + il.items.map((it) => rawItem(it, rng)).join(sep) + pad + ')' + rawParams(il.params, rng);
}

function serEntry(e) {
  return e.kind === 'item' ? serItem(e) : serInnerList(e);
}

function rawEntry(e, rng) {
  return e.kind === 'item' ? rawItem(e, rng) : rawInnerList(e, rng);
}

function buildDict(entries, rng) {
  // Raw input with OWS variations and duplicate keys
  const rawParts = [];
  const canonMap = new Map();
  for (const [k, e] of entries) {
    canonMap.set(k, e);
    if (e.kind === 'item' && e.bare.t === 'bool' && e.bare.v === true && (rng() % 2 === 0)) {
      rawParts.push(k + rawParams(e.params, rng));
    } else {
      rawParts.push(k + '=' + rawEntry(e, rng));
    }
  }
  const sep = (rng() % 2 === 0) ? ' ,  ' : ', ';
  const raw = ((rng() % 3 === 0) ? '  ' : '') + rawParts.join(sep) + ((rng() % 4 === 0) ? ' ' : '');
  if (canonMap.size === 0) return { raw, canonical: null };
  const canonParts = [];
  for (const [k, e] of canonMap.entries()) {
    if (e.kind === 'item' && e.bare.t === 'bool' && e.bare.v === true) {
      canonParts.push(k + canonicalizeParams(e.params));
    } else {
      canonParts.push(k + '=' + serEntry(e));
    }
  }
  return { raw, canonical: canonParts.join(', ') };
}

function buildList(entries, rng) {
  if (entries.length === 0) return { raw: '   ', canonical: null };
  const sep = (rng() % 2 === 0) ? ' , ' : ',  ';
  const raw = ((rng() % 3 === 0) ? ' ' : '') + entries.map((e) => rawEntry(e, rng)).join(sep);
  const canonical = entries.map(serEntry).join(', ');
  return { raw, canonical };
}

function buildItem(item, rng) {
  const raw = ((rng() % 2 === 0) ? '  ' : '') + rawItem(item, rng) + ((rng() % 2 === 0) ? ' ' : '');
  const canonical = serItem(item);
  return { raw, canonical };
}

// --- Deterministic Corpus Pools ---

const TOKENS = [
  'text/html', 'application/json', 'ed25519', 'rsa-pss-sha512', 'uri-miss',
  'gzip', 'br', 'zstd', '*/*:v2', 'edge-nyc-01', 'h3-29', 'priority/1',
  'cache_hit', 'revalidate', 'sec-fetch-site', 'same-origin',
];
const STRINGS = [
  'EdgeCache/4.2', 'Mozilla "Gecko" \\v1', 'sig-key-2026', 'public, max-age=60',
  'hello\\world', 'quoted "token" here', 'us-east-1a', 'origin-shield-09',
  'application/octet-stream', 'strict-origin-when-cross-origin',
];
const DISPLAY_STRINGS = [
  'café', 'olá mundo 100%', 'naïve "quote"', 'São Paulo — BR',
  '日本語テスト', 'résumé: 50% off', 'über-fast\tline', 'München/Berlin',
];
const KEYS = [
  'u', 'i', 'ttl', 'fwd', 'hit', 'key', 'alg', 'created', 'expires', 'nonce',
  'tag', 'sig1', 'sig2', 'rate', 'label', 'region', 'shard', 'v', 'q', 'depth',
  '*ext', 'max-age', 'x_trace', 'p.1', 'cost', 'weight', 'token', 'mode',
];

function randBare(rng) {
  const pick = rng() % 8;
  switch (pick) {
    case 0: {
      const sign = (rng() % 3 === 0) ? -1n : 1n;
      const mag = BigInt(rng()) * BigInt((rng() % 1000) + 1);
      return { t: 'int', v: sign * (mag % 999999999999999n) };
    }
    case 1: {
      if (rng() % 12 === 0) return { t: 'dec', v: 0n };
      const sign = (rng() % 3 === 0) ? -1n : 1n;
      const scaled = BigInt(rng() % 50000000) * ((rng() % 3 === 0) ? 100n : (rng() % 2 === 0) ? 10n : 1n);
      return { t: 'dec', v: sign * (scaled % 999999999999999n) };
    }
    case 2: return { t: 'str', v: STRINGS[rng() % STRINGS.length] };
    case 3: return { t: 'tok', v: TOKENS[rng() % TOKENS.length] };
    case 4: {
      const len = (rng() % 24);
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = rng() & 0xff;
      return { t: 'bin', v: bytes };
    }
    case 5: return { t: 'bool', v: (rng() % 2) === 0 };
    case 6: {
      const base = 1700000000n;
      const delta = BigInt((rng() % 200000000) - 50000000);
      return { t: 'date', v: (rng() % 10 === 0) ? -62135596800n : base + delta };
    }
    case 7: return { t: 'disp', v: DISPLAY_STRINGS[rng() % DISPLAY_STRINGS.length] };
  }
}

function randParams(rng, maxCount) {
  const count = rng() % (maxCount + 1);
  const out = [];
  for (let i = 0; i < count; i++) {
    const k = KEYS[rng() % KEYS.length];
    out.push([k, randBare(rng)]);
  }
  // Occasionally duplicate an existing param key to exercise last-write-wins order preservation
  if (out.length > 0 && (rng() % 3 === 0)) {
    out.push([out[0][0], randBare(rng)]);
  }
  return out;
}

function randItem(rng, maxParams) {
  return { kind: 'item', bare: randBare(rng), params: randParams(rng, maxParams) };
}

function randInnerList(rng) {
  const len = rng() % 5; // 0..4 items (includes empty inner lists `()`)
  const items = [];
  for (let i = 0; i < len; i++) {
    items.push(randItem(rng, 2));
  }
  return { kind: 'inner', items, params: randParams(rng, 3) };
}

function randEntry(rng) {
  return (rng() % 3 === 0) ? randInnerList(rng) : randItem(rng, 3);
}

const rng = mulberry32(0x725f5f56);
const records = [];

// 1. Realistic RFC 9218 / 9211 / 9421 / 9651 Dictionary headers (130 headers)
for (let i = 0; i < 130; i++) {
  const entries = [];
  if (i % 32 === 0) {
    // Empty dictionary
    records.push({ kind: 0, ...buildDict([], rng) });
    continue;
  }
  const n = 4 + (rng() % 8);
  for (let j = 0; j < n; j++) {
    const k = KEYS[(i + j * 3 + (rng() % 7)) % KEYS.length];
    entries.push([k, randEntry(rng)]);
  }
  // Force duplicate key overwrite in 50% of dicts to test first-occurrence order
  if (i % 2 === 0 && entries.length >= 2) {
    entries.push([entries[0][0], randEntry(rng)]);
  }
  records.push({ kind: 0, ...buildDict(entries, rng) });
}

// 2. Realistic RFC 9211 Cache-Status / Accept-CH / Sec-CH-UA List headers (120 headers)
for (let i = 0; i < 120; i++) {
  if (i % 30 === 0) {
    records.push({ kind: 1, ...buildList([], rng) });
    continue;
  }
  const n = 3 + (rng() % 7);
  const entries = [];
  for (let j = 0; j < n; j++) {
    entries.push(randEntry(rng));
  }
  records.push({ kind: 1, ...buildList(entries, rng) });
}

// 3. Single Item headers across all 8 RFC 9651 BareItem types with rich params (90 headers)
for (let i = 0; i < 90; i++) {
  const it = randItem(rng, 5);
  records.push({ kind: 2, ...buildItem(it, rng) });
}

// Encode binary fixture + compute independent oracle FNV-1a checksum
const chunks = [];
let oracleHash = FNV_OFFSET;

for (const rec of records) {
  const rawBuf = Buffer.from(rec.raw, 'utf8');
  if (rawBuf.length > 0xffff) throw new Error('header too large');
  const hdr = Buffer.alloc(3);
  hdr.writeUInt8(rec.kind, 0);
  hdr.writeUInt16LE(rawBuf.length, 1);
  chunks.push(hdr, rawBuf);

  oracleHash = mix(oracleHash, rec.kind);
  if (rec.canonical !== null) {
    const canonBuf = Buffer.from(rec.canonical, 'utf8');
    oracleHash = mix(oracleHash, 1);
    oracleHash = mix(oracleHash, canonBuf.length);
    oracleHash = foldBytes(oracleHash, canonBuf);
  } else {
    oracleHash = mix(oracleHash, 0);
  }
}
oracleHash = mix(oracleHash, records.length);

const payload = Buffer.concat(chunks);
const outPath = join(__dirname, 'fixture.bin');
writeFileSync(outPath, payload);

const sha = createHash('sha256').update(payload).digest('hex');
console.log(
  JSON.stringify(
    {
      slug: '72-http-sfv',
      headers: records.length,
      bytes: payload.length,
      sha256: sha,
      oracle_fnv1a_hex: '0x' + oracleHash.toString(16).padStart(16, '0'),
      oracle_fnv1a_dec: oracleHash.toString(10),
    },
    null,
    2,
  ),
);
