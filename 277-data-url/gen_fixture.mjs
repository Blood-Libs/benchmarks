#!/usr/bin/env node
// Deterministic generator for 277-data-url benchmark fixture ("DURL")
// + independent JS parity oracle matching WHATWG Fetch / `data-url 0.3.2`.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_COUNT = 500;
const VALID_TARGET = 450;
const INVALID_TARGET = 50;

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
// Independent Oracle matching `data-url 0.3.2` (src/lib.rs, mime.rs, forgiving_base64.rs)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, bytes) {
  let h = h0;
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

const IS_HTTP_TOKEN = new Uint8Array(256);
for (let c = 0; c < 128; c++) {
  const ch = String.fromCharCode(c);
  if (/^[!#$%&'*+\-.^_`|~0-9A-Za-z]$/.test(ch)) IS_HTTP_TOKEN[c] = 1;
}

const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_DEC = new Int8Array(256).fill(-1);
for (let i = 0; i < 64; i++) B64_DEC[B64_ALPHA.charCodeAt(i)] = i;

const HEX_UPPER = '0123456789ABCDEF';
function pctEncodeByte(b) {
  return '%' + HEX_UPPER[(b >> 4) & 15] + HEX_UPPER[b & 15];
}

function hexVal(b) {
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  if (b >= 0x41 && b <= 0x46) return b - 0x41 + 10;
  if (b >= 0x61 && b <= 0x66) return b - 0x61 + 10;
  return -1;
}

function isHttpWs(b) {
  return b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;
}

function onlyHttpTokens(s) {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 256 || !IS_HTTP_TOKEN[c]) return false;
  }
  return true;
}

function validParamValue(s) {
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (!(cp === 0x09 || (cp >= 0x20 && cp <= 0x7e) || (cp >= 0x80 && cp <= 0xff))) {
      return false;
    }
  }
  return true;
}

function parseMimeOracle(s) {
  let start = 0;
  let end = s.length;
  while (start < end && isHttpWs(s.charCodeAt(start))) start++;
  while (end > start && isHttpWs(s.charCodeAt(end - 1))) end--;
  const trimmed = s.slice(start, end);
  const slash = trimmed.indexOf('/');
  if (slash < 0) return null;
  const typeRaw = trimmed.slice(0, slash);
  if (!onlyHttpTokens(typeRaw)) return null;
  const afterSlash = trimmed.slice(slash + 1);
  const semi = afterSlash.indexOf(';');
  let subRaw = semi < 0 ? afterSlash : afterSlash.slice(0, semi);
  while (subRaw.length > 0 && isHttpWs(subRaw.charCodeAt(subRaw.length - 1))) {
    subRaw = subRaw.slice(0, -1);
  }
  if (!onlyHttpTokens(subRaw)) return null;

  const params = [];
  if (semi >= 0) {
    const pieces = afterSlash.slice(semi + 1).split(';');
    let idx = 0;
    while (idx < pieces.length) {
      let piece = pieces[idx++];
      let ps = 0;
      while (ps < piece.length && isHttpWs(piece.charCodeAt(ps))) ps++;
      piece = piece.slice(ps);
      const eq = piece.indexOf('=');
      if (eq < 0) continue;
      const name = piece.slice(0, eq);
      const rawVal = piece.slice(eq + 1);
      const lowerName = name.toLowerCase();
      const nameValid = onlyHttpTokens(name) && !params.some(([n]) => n === lowerName);
      if (rawVal.startsWith('"')) {
        let cur = rawVal.slice(1);
        let ci = 0;
        let out = '';
        let closed = false;
        while (!closed) {
          while (ci < cur.length) {
            const c = cur[ci++];
            if (c === '"') {
              closed = true;
              break;
            } else if (c === '\\') {
              if (ci < cur.length) {
                out += cur[ci++];
              } else if (idx < pieces.length) {
                cur = pieces[idx++];
                ci = 0;
                out += ';';
              } else {
                out += '\\';
              }
            } else {
              out += c;
            }
          }
          if (!closed) {
            if (idx < pieces.length) {
              out += ';';
              cur = pieces[idx++];
              ci = 0;
            } else {
              break;
            }
          }
        }
        if (!nameValid || !validParamValue(out)) continue;
        params.push([lowerName, out]);
      } else {
        let ve = rawVal.length;
        while (ve > 0 && isHttpWs(rawVal.charCodeAt(ve - 1))) ve--;
        const v = rawVal.slice(0, ve);
        if (v.length === 0 || !nameValid || !validParamValue(v)) continue;
        params.push([lowerName, v]);
      }
    }
  }
  return {
    type: typeRaw.toLowerCase(),
    subtype: subRaw.toLowerCase(),
    params,
  };
}

function removeBase64SuffixOracle(bytes) {
  const filtered = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b !== 0x09 && b !== 0x0a && b !== 0x0d) filtered.push({ b, i });
  }
  let k = filtered.length - 1;
  const want = [0x34, 0x36, 0x65, 0x73, 0x61, 0x62]; // "46esab"
  for (let w = 0; w < 6; w++) {
    if (k < 0) return null;
    let b = filtered[k--].b;
    if (w >= 2 && b >= 0x41 && b <= 0x5a) b += 0x20;
    if (b !== want[w]) return null;
  }
  while (k >= 0 && filtered[k].b === 0x20) k--;
  if (k < 0 || filtered[k].b !== 0x3b) return null;
  return bytes.subarray(0, filtered[k].i);
}

function encodeFragmentOracle(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x09 || b === 0x0a || b === 0x0d) continue;
    if (b <= 0x20 || b === 0x22 || b === 0x3c || b === 0x3e || b === 0x60 || b >= 0x7f) {
      out += pctEncodeByte(b);
    } else {
      out += String.fromCharCode(b);
    }
  }
  return Buffer.from(out, 'ascii');
}

function processAndDecodeOracle(buf) {
  let start = 0;
  let end = buf.length;
  while (start < end && buf[start] <= 0x20) start++;
  const scheme = [0x64, 0x61, 0x74, 0x61, 0x3a];
  let matched = 0;
  let p = start;
  while (p < end && matched < 5) {
    const b = buf[p++];
    if (b === 0x09 || b === 0x0a || b === 0x0d) continue;
    const got = matched < 4 && b >= 0x41 && b <= 0x5a ? b + 0x20 : b;
    if (got !== scheme[matched]) return { err: 0xe1 };
    matched++;
  }
  if (matched < 5) return { err: 0xe1 };
  while (end > p && buf[end - 1] <= 0x20) end--;

  let comma = -1;
  for (let i = p; i < end; i++) {
    if (buf[i] === 0x2c) { comma = i; break; }
    if (buf[i] === 0x23) break;
  }
  if (comma < 0) return { err: 0xe2 };

  let hs = p;
  let he = comma;
  while (hs < he && isHttpWs(buf[hs])) hs++;
  while (he > hs && isHttpWs(buf[he - 1])) he--;
  const trimmedHdr = buf.subarray(hs, he);
  const withoutB64 = removeBase64SuffixOracle(trimmedHdr);
  const isBase64 = withoutB64 !== null;
  const mimeBytes = withoutB64 ?? trimmedHdr;

  let norm = mimeBytes.length > 0 && mimeBytes[0] === 0x3b ? 'text/plain' : '';
  let inQuery = false;
  for (let i = 0; i < mimeBytes.length; i++) {
    const b = mimeBytes[i];
    if (b === 0x09 || b === 0x0a || b === 0x0d) continue;
    if (b <= 0x1f || b >= 0x7f) {
      norm += pctEncodeByte(b);
    } else if (inQuery && (b === 0x20 || b === 0x22 || b === 0x3c || b === 0x3e)) {
      norm += pctEncodeByte(b);
    } else if (b === 0x3f) {
      inQuery = true;
      norm += '?';
    } else {
      norm += String.fromCharCode(b);
    }
  }
  const mime = parseMimeOracle(norm) ?? {
    type: 'text',
    subtype: 'plain',
    params: [['charset', 'US-ASCII']],
  };

  // Decode body (percent decode first, stop at '#')
  const rawBody = buf.subarray(comma + 1, end);
  const pctOut = [];
  let frag = null;
  for (let i = 0; i < rawBody.length; ) {
    const b = rawBody[i];
    if (b === 0x23) {
      frag = rawBody.subarray(i + 1);
      break;
    }
    if (b === 0x09 || b === 0x0a || b === 0x0d) {
      i++;
      continue;
    }
    if (b === 0x25 && i + 2 < rawBody.length) {
      const hi = hexVal(rawBody[i + 1]);
      const lo = hexVal(rawBody[i + 2]);
      if (hi >= 0 && lo >= 0) {
        pctOut.push((hi << 4) | lo);
        i += 3;
        continue;
      }
    }
    pctOut.push(b);
    i++;
  }

  let bodyBytes;
  if (!isBase64) {
    bodyBytes = Uint8Array.from(pctOut);
  } else {
    const dec = [];
    let bitBuf = 0;
    let bitLen = 0;
    let pad = 0;
    for (let i = 0; i < pctOut.length; i++) {
      const b = pctOut[i];
      const v = B64_DEC[b];
      if (v < 0) {
        if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d) continue;
        if (b === 0x3d) { pad = Math.min(255, pad + 1); continue; }
        return { err: 0xe3 };
      }
      if (pad > 0) return { err: 0xe3 };
      bitBuf = ((bitBuf << 6) | v) >>> 0;
      if (bitLen < 18) {
        bitLen += 6;
      } else {
        dec.push((bitBuf >>> 16) & 0xff, (bitBuf >>> 8) & 0xff, bitBuf & 0xff);
        bitLen = 0;
      }
    }
    if (bitLen === 0 && pad === 0) {
      // ok
    } else if (bitLen === 12 && (pad === 2 || pad === 0)) {
      dec.push((bitBuf >>> 4) & 0xff);
    } else if (bitLen === 18 && (pad === 1 || pad === 0)) {
      dec.push((bitBuf >>> 10) & 0xff, (bitBuf >>> 2) & 0xff);
    } else {
      return { err: 0xe3 };
    }
    bodyBytes = Uint8Array.from(dec);
  }

  return {
    err: 0,
    typeBytes: Buffer.from(mime.type, 'ascii'),
    subtypeBytes: Buffer.from(mime.subtype, 'ascii'),
    paramCount: mime.params.length,
    bodyBytes,
    fragEnc: frag !== null ? encodeFragmentOracle(frag) : null,
  };
}

// ---------------------------------------------------------------------------
// Realistic `data:` URL Corpus Synthesis (500 records, ~250 KiB)
// ---------------------------------------------------------------------------
const rng = mulberry32(0x277da7a1);
const randInt = (n) => rng() % n;

function randomBytes(len) {
  const b = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) b[i] = rng() & 0xff;
  return b;
}

function wrapLines(s, width, sep) {
  let out = '';
  for (let i = 0; i < s.length; i += width) {
    if (i > 0) out += sep;
    out += s.slice(i, i + width);
  }
  return out;
}

function pctEscapeBase64Specials(s) {
  return s
    .replace(/\+/g, '%2B')
    .replace(/\//g, '%2F')
    .replace(/=/g, '%3D');
}

function pctEncodeText(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      (b >= 0x30 && b <= 0x39) ||
      b === 0x2d || b === 0x2e || b === 0x5f || b === 0x7e
    ) {
      out += String.fromCharCode(b);
    } else {
      out += pctEncodeByte(b);
    }
  }
  return out;
}

const validUrls = [
  // Curated WPT & real-world web asset edge cases
  'data:,',
  'data:;base64,',
  'data:,Hello%20World!',
  'data:text/plain;charset=utf-8,Ol%C3%A1%20Mundo%20%F0%9F%9A%80#greet',
  'data:text/plain\u000c,FormFeedMime',
  'data:IMAGE/GIF;CHARSET=UTF-8;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'data:text/html;charset="utf-8";note="a;b\\"c";charset=latin1,%3Ch1%3ETitle%3C/h1%3E#sec%201',
  'data:  ;charset=x   ;  BASe64 ,W%20%0CA#frag<1>',
  'data:application/json;charset=utf-8;base64,eyJzdGF0dXMiOiJvayIsImNvdW50Ijo0Mn0%3D',
  'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>#icon',
  '  \tDATA:text/plain;a="1;2";b=3,body%25raw%%41#end  ',
  'data:text/plain;a=b?c <d>,query-escaped',
];

const svgTemplates = [
  (id, r, c) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="${r}" fill="#${c}"/><circle cx="32" cy="32" r="${12 + (id % 14)}" fill="#ffffff" fill-opacity="0.85"/><path d="M16 32 L28 44 L48 20" stroke="#111827" stroke-width="4" fill="none"/><text x="8" y="58" font-size="10">id-${id}</text></svg>`,
  (id, r, c) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 32"><defs><linearGradient id="g${id}"><stop offset="0%" stop-color="#${c}"/><stop offset="100%" stop-color="#0f172a"/></linearGradient></defs><rect width="128" height="32" rx="${r}" fill="url(#g${id})"/><text x="12" y="21" fill="#f8fafc" font-family="monospace">badge-${id}</text></svg>`,
];

const colors = ['2563eb', '16a34a', 'dc2626', '9333ea', 'ea580c', '0891b2', '4f46e5', 'ca8a04'];
const mimesB64 = [
  'image/png',
  'image/webp',
  'image/svg+xml;charset=utf-8',
  'application/json;charset=utf-8',
  'application/octet-stream',
  'font/woff2',
  'text/css;charset=utf-8',
  'text/html;charset=utf-8',
  'TEXT/JAVASCRIPT;CHARSET="UTF-8"',
  'application/vnd.api+json;version="2.0";profile="a;b"',
  ';charset=utf-8',
  '',
];

while (validUrls.length < VALID_TARGET) {
  const idx = validUrls.length;
  const kind = idx % 7;
  const frag = idx % 4 === 0 ? `#item-${idx} <v${idx % 9}>` : (idx % 11 === 0 ? '#' : '');

  if (kind === 0 || kind === 1) {
    // Clean binary base64 payloads (PNG/WebP/font/octet-stream: 180..720 raw bytes -> 240..960 B64 chars)
    const rawLen = 180 + randInt(540);
    const raw = randomBytes(rawLen);
    // Stamp PNG or WebP magic header for realism
    if (kind === 0) {
      raw[0] = 0x89; raw[1] = 0x50; raw[2] = 0x4e; raw[3] = 0x47;
      raw[4] = 0x0d; raw[5] = 0x0a; raw[6] = 0x1a; raw[7] = 0x0a;
    } else {
      raw[0] = 0x52; raw[1] = 0x49; raw[2] = 0x46; raw[3] = 0x46;
    }
    const mime = mimesB64[randInt(mimesB64.length)];
    const b64 = raw.toString('base64');
    validUrls.push(`data:${mime};base64,${b64}${frag}`);
  } else if (kind === 2) {
    // Line-wrapped MIME/PEM-style base64 (76-char CRLF or 64-char LF + whitespace)
    const rawLen = 200 + randInt(420);
    const raw = randomBytes(rawLen);
    const b64 = raw.toString('base64');
    const sep = idx % 2 === 0 ? '\r\n' : '\n ';
    const width = idx % 2 === 0 ? 76 : 64;
    const wrapped = wrapLines(b64, width, sep);
    const mime = mimesB64[randInt(mimesB64.length)];
    validUrls.push(`data:${mime}; base64,${wrapped}${frag}`);
  } else if (kind === 3) {
    // Base64 with percent-encoded '+', '/', '=', and '%20'/'%0C' whitespace
    const rawLen = 120 + randInt(320);
    const raw = randomBytes(rawLen);
    const rawB64 = raw.toString('base64');
    const mid = Math.floor(rawB64.length / 2);
    const b64 = pctEscapeBase64Specials(rawB64.slice(0, mid)) + '%20%0C' + pctEscapeBase64Specials(rawB64.slice(mid));
    const mime = mimesB64[randInt(mimesB64.length)];
    validUrls.push(`data:${mime};BASe64,${b64}${frag}`);
  } else if (kind === 4) {
    // Realistic SVG (mix of base64 and percent-encoded)
    const tpl = svgTemplates[idx % svgTemplates.length];
    const svg = tpl(idx, 4 + (idx % 12), colors[idx % colors.length]);
    if (idx % 2 === 0) {
      validUrls.push(`data:image/svg+xml;charset=utf-8;base64,${Buffer.from(svg, 'utf8').toString('base64')}${frag}`);
    } else {
      validUrls.push(`data:image/svg+xml;charset=utf-8,${pctEncodeText(Buffer.from(svg, 'utf8'))}${frag}`);
    }
  } else if (kind === 5) {
    // Percent-encoded UTF-8 JSON / HTML / CSS with embedded tabs/newlines and literal '%'
    const text =
      idx % 3 === 0
        ? JSON.stringify({
            id: idx,
            label: `item-${idx} café résumé 日本語`,
            tags: ['fast', 'pure', `tag_${idx % 17}`],
            ratio: '100% pure',
            nested: { ok: true, seq: [idx, idx + 1, idx + 2, idx + 3] },
          })
        : idx % 3 === 1
          ? `<!doctype html><html lang="pt-BR"><head><title>Doc ${idx}</title></head><body><h1>Section ${idx}</h1><p>Preço: R$ ${idx},90 — 50% off &amp; grátis!</p></body></html>`
          : `.card-${idx}{display:flex;gap:12px;padding:16px 20px;color:#${colors[idx % colors.length]};content:"item \\"${idx}\\"";background:linear-gradient(90deg,#fff,#f1f5f9)}`;
    const mime =
      idx % 3 === 0
        ? 'application/json;charset=utf-8;schema="v1;strict"'
        : idx % 3 === 1
          ? 'text/html;charset=utf-8;lang="pt-BR"'
          : 'text/css;charset=utf-8;media="screen,print"';
    const encoded = pctEncodeText(Buffer.from(text, 'utf8'));
    validUrls.push(`data:${mime},${encoded}${frag}`);
  } else {
    // Quoted MIME parameters + duplicate parameter (first wins) + unescaped UTF-8 text body
    const repeat = 6 + randInt(12);
    const body = `chunk-${idx}: ` + 'alpha beta gamma delta 0123456789 '.repeat(repeat) + 'café 100%25 ok';
    const mime =
      idx % 2 === 0
        ? `text/plain;charset="utf-8";title="doc \\"${idx}\\";part=1";charset=iso-8859-1`
        : `TEXT/PLAIN;CHARSET=UTF-8;charset=latin1;extra="val ${idx}"`;
    validUrls.push(`data:${mime},${body}${frag}`);
  }
}

const invalidTemplates = [
  // NotADataUrl (0xE1)
  'https://example.com/asset/logo.png',
  'http://localhost:8080/data:text/plain,hi',
  'blob:https://example.com/550e8400-e29b-41d4-a716-446655440000',
  'javascript:alert(1)',
  'dat:text/plain,missing-a',
  '',
  '   \t\r\n   ',
  // NoComma (0xE2)
  'data:',
  'data:text/plain;charset=utf-8',
  'data:image/png;base64',
  'data:text/html#comma,inside,fragment',
  'data:application/json;charset="a;b"#no-comma',
  // InvalidBase64 (0xE3) — all 4 InvalidBase64Kind variants!
  'data:application/octet-stream;base64,SGVsbG8!World',
  'data:image/png;base64,ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/@bad',
  'data:;base64,ab=c',
  'data:text/plain;base64,SGVsbG8=A',
  'data:;base64,a',
  'data:;base64,abcde',
  'data:;base64,ab=',
  'data:;base64,abc==',
  'data:;base64,abcd=',
  'data:;base64,SGVs%23bG8=',
  'data:;base64,SGVs%ZZbG8=',
  'data:;base64,ab\u000bcd',
];

const invalidUrls = [];
while (invalidUrls.length < INVALID_TARGET) {
  const base = invalidTemplates[invalidUrls.length % invalidTemplates.length];
  if (invalidUrls.length < invalidTemplates.length) {
    invalidUrls.push(base);
  } else {
    // Pad valid prefix before invalid base64 to also exercise SIMD error detection!
    const prefix = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5+/'.slice(0, 48);
    const kind = invalidUrls.length % 4;
    if (kind === 0) invalidUrls.push(`data:application/octet-stream;base64,${prefix}!bad`);
    else if (kind === 1) invalidUrls.push(`data:application/octet-stream;base64,${prefix}ab=c`);
    else if (kind === 2) invalidUrls.push(`data:application/octet-stream;base64,${prefix}a`);
    else invalidUrls.push(`data:text/plain;charset=utf-8#missing_comma_${invalidUrls.length}`);
  }
}

// Combine and deterministically Fisher-Yates shuffle
const allRecords = [...validUrls, ...invalidUrls];
for (let i = allRecords.length - 1; i > 0; i--) {
  const j = randInt(i + 1);
  const tmp = allRecords[i];
  allRecords[i] = allRecords[j];
  allRecords[j] = tmp;
}

// Verify via independent oracle and compute expected_ok, max_decoded, and FNV-1a checksum
const encodedRecords = allRecords.map((s) => Buffer.from(s, 'utf8'));
let h = FNV_OFFSET;
let okCount = 0;
let errCount = 0;
let maxDecoded = 0;
let maxFrag = 0;
let totalRecBytes = 0;

for (const rec of encodedRecords) {
  totalRecBytes += 4 + rec.length;
  const res = processAndDecodeOracle(rec);
  if (res.err !== 0) {
    errCount++;
    h = mix(h, res.err);
  } else {
    okCount++;
    if (res.bodyBytes.length > maxDecoded) maxDecoded = res.bodyBytes.length;
    if (res.fragEnc !== null && res.fragEnc.length > maxFrag) maxFrag = res.fragEnc.length;
    h = mix(h, 1);
    h = foldBytes(mix(h, res.typeBytes.length), res.typeBytes);
    h = foldBytes(mix(h, res.subtypeBytes.length), res.subtypeBytes);
    h = mix(h, res.paramCount);
    h = foldBytes(mix(h, res.bodyBytes.length), res.bodyBytes);
    if (res.fragEnc !== null) {
      h = mix(h, 1);
      h = foldBytes(mix(h, res.fragEnc.length), res.fragEnc);
    } else {
      h = mix(h, 0);
    }
  }
}

if (okCount !== VALID_TARGET || errCount !== INVALID_TARGET) {
  throw new Error(`Expected ${VALID_TARGET} ok / ${INVALID_TARGET} err, got ${okCount} ok / ${errCount} err`);
}
h = mix(h, okCount);
h = mix(h, errCount);
if (h === REJECTED) h ^= 1n;

// Write binary bundle "DURL"
const out = Buffer.allocUnsafe(16 + totalRecBytes);
out.write('DURL', 0, 4, 'ascii');
out.writeUInt32LE(encodedRecords.length, 4);
out.writeUInt32LE(okCount, 8);
out.writeUInt32LE(maxDecoded, 12);
let off = 16;
for (const rec of encodedRecords) {
  out.writeUInt32LE(rec.length, off);
  off += 4;
  rec.copy(out, off);
  off += rec.length;
}

writeFileSync(OUT_PATH, out);
const sha256 = createHash('sha256').update(out).digest('hex');
console.log(
  JSON.stringify(
    {
      bytes: out.length,
      kib: Number((out.length / 1024).toFixed(2)),
      records: encodedRecords.length,
      ok: okCount,
      err: errCount,
      max_decoded: maxDecoded,
      max_frag: maxFrag,
      sha256,
      oracle_checksum_hex: '0x' + h.toString(16).padStart(16, '0'),
      oracle_checksum_dec: h.toString(10),
    },
    null,
    2,
  ),
);
