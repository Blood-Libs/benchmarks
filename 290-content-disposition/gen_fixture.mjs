#!/usr/bin/env node
// Deterministic generator for 290-content-disposition benchmark fixture ("CDIS")
// + independent JS parity oracle matching `content_disposition 0.4.0` & RFC 6266/8187.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_COUNT = 4_000;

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
// Independent Oracle matching `content_disposition 0.4.0` + sanitizer
// ---------------------------------------------------------------------------

function isHexDigit(c) {
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
}

function hexVal(c) {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
  return c - 0x61 + 10;
}

function percentDecodeBytes(str) {
  const src = Buffer.from(str, 'utf8');
  const out = [];
  let i = 0;
  while (i < src.length) {
    const b = src[i];
    if (b === 0x25 && i + 2 < src.length && isHexDigit(src[i + 1]) && isHexDigit(src[i + 2])) {
      out.push((hexVal(src[i + 1]) << 4) | hexVal(src[i + 2]));
      i += 3;
    } else {
      out.push(b);
      i += 1;
    }
  }
  return Buffer.from(out);
}

function decodeCharset(label, bytes) {
  const lc = label.trim().toLowerCase();
  if (lc === 'utf-8' || lc === 'utf8' || lc === 'unicode-1-1-utf-8') {
    return bytes.toString('utf8');
  }
  if (
    lc === 'iso-8859-1' ||
    lc === 'iso8859-1' ||
    lc === 'iso88591' ||
    lc === 'iso_8859-1' ||
    lc === 'latin1' ||
    lc === 'l1'
  ) {
    // Bytes in 0x00..0x7F and 0xA0..0xFF are identical in ISO-8859-1 and Windows-1252.
    let s = '';
    for (let i = 0; i < bytes.length; i++) {
      s += String.fromCharCode(bytes[i]);
    }
    return s;
  }
  if (lc === 'us-ascii' || lc === 'ascii') {
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] >= 0x80) return null;
    }
    return bytes.toString('ascii');
  }
  return null;
}

function isSupportedCharset(label) {
  const lc = label.trim().toLowerCase();
  return (
    lc === 'utf-8' ||
    lc === 'utf8' ||
    lc === 'unicode-1-1-utf-8' ||
    lc === 'iso-8859-1' ||
    lc === 'iso8859-1' ||
    lc === 'iso88591' ||
    lc === 'iso_8859-1' ||
    lc === 'latin1' ||
    lc === 'l1' ||
    lc === 'us-ascii' ||
    lc === 'ascii'
  );
}

// Mirrors `content_disposition 0.4.0` (`src/lib.rs`) exactly on the shared parity subset.
function oracleParse040(header) {
  const tokens = header.split(';');
  const rawDisp = tokens[0].trim().toLowerCase();
  let dispCode = 4n;
  let extBytes = null;
  if (rawDisp === 'inline') {
    dispCode = 1n;
  } else if (rawDisp === 'attachment') {
    dispCode = 2n;
  } else if (rawDisp === 'form-data') {
    dispCode = 3n;
  } else {
    dispCode = 4n;
    extBytes = Buffer.from(rawDisp, 'utf8');
  }

  const map = new Map();
  for (let i = 1; i < tokens.length; i++) {
    const kv = tokens[i];
    const idx = kv.indexOf('=');
    if (idx === -1) continue;
    const key = kv.slice(0, idx).trim().toLowerCase();
    let val = kv.slice(idx + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length > 1) {
      val = val.slice(1, val.length - 1);
    }
    map.set(key, val);
  }

  // RFC 2184 Section 4: decode `*` keys not already in map
  const decodeKeys = [];
  for (const k of map.keys()) {
    if (k.endsWith('*')) {
      const stripped = k.slice(0, -1);
      if (!map.has(stripped)) decodeKeys.push(stripped);
    }
  }
  const encodings = new Map();
  for (const dk of decodeKeys) {
    if (dk.endsWith('*0')) {
      const base = dk.slice(0, -2);
      const enc = (map.get(`${dk}*`) || '').split("'")[0] || '';
      const prefix = `${base}*`;
      for (const ck of decodeKeys) {
        if (ck.startsWith(prefix)) {
          encodings.set(ck, [enc, ck === dk]);
        }
      }
    } else if (!encodings.has(dk)) {
      const enc = (map.get(`${dk}*`) || '').split("'")[0] || '';
      encodings.set(dk, [enc, true]);
    }
  }
  for (const [k, [enc, strip]] of encodings.entries()) {
    if (isSupportedCharset(enc)) {
      const raw = map.get(`${k}*`);
      map.delete(`${k}*`);
      let payload = raw;
      if (strip) {
        const q1 = raw.indexOf("'");
        const q2 = q1 === -1 ? -1 : raw.indexOf("'", q1 + 1);
        payload = q2 === -1 ? '' : raw.slice(q2 + 1);
      }
      const bytes = percentDecodeBytes(payload);
      const decoded = decodeCharset(enc, bytes);
      if (decoded !== null) map.set(k, decoded);
    }
  }

  // RFC 2184 Section 3: unwrap `*0`, `*1`, ... continuations
  const unwrapKeys = [];
  for (const k of map.keys()) {
    if (k.endsWith('*0')) {
      const base = k.slice(0, -2);
      if (!map.has(base)) unwrapKeys.push(base);
    }
  }
  for (const base of unwrapKeys) {
    let out = '';
    let idx = 0;
    while (map.has(`${base}*${idx}`)) {
      out += map.get(`${base}*${idx}`);
      map.delete(`${base}*${idx}`);
      idx++;
    }
    map.set(base, out);
  }

  const full = map.has('filename') ? map.get('filename') : null;
  return { dispCode, extBytes, full };
}

function oracleSanitize(rawStr) {
  const raw = Buffer.from(rawStr, 'utf8');
  if (raw.length === 0) return null;
  let base = 0;
  for (let i = raw.length - 1; i >= 0; i--) {
    if (raw[i] === 0x2f || raw[i] === 0x5c) {
      base = i + 1;
      break;
    }
  }
  if (base >= raw.length) return null;
  const kept = [];
  for (let i = base; i < raw.length; i++) {
    const b = raw[i];
    if (b >= 0x20 && b !== 0x7f) kept.push(b);
  }
  let s = 0;
  while (s < kept.length && kept[s] === 0x20) s++;
  let e = kept.length;
  while (e > s && kept[e - 1] === 0x20) e--;
  const finalLen = e - s;
  if (finalLen === 0) return null;
  const out = Buffer.from(kept.slice(s, e));
  if (out.length === 1 && out[0] === 0x2e) return null;
  if (out.length === 2 && out[0] === 0x2e && out[1] === 0x2e) return null;
  return out;
}

// ---------------------------------------------------------------------------
// RFC 8187 Encoding Helpers for Fixture Construction
// ---------------------------------------------------------------------------

function isAttrChar(b) {
  if (b >= 0x30 && b <= 0x39) return true;
  if (b >= 0x41 && b <= 0x5a) return true;
  if (b >= 0x61 && b <= 0x7a) return true;
  return (
    b === 0x21 || b === 0x23 || b === 0x24 || b === 0x26 ||
    b === 0x2b || b === 0x2d || b === 0x2e || b === 0x5e ||
    b === 0x5f || b === 0x60 || b === 0x7c || b === 0x7e
  );
}

function encodeRfc8187Utf8(str) {
  const bytes = Buffer.from(str, 'utf8');
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (isAttrChar(b)) {
      out += String.fromCharCode(b);
    } else {
      out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
    }
  }
  return out;
}

function encodeRfc8187Latin1(str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const cp = str.charCodeAt(i);
    if (cp < 0x80 && isAttrChar(cp)) {
      out += str[i];
    } else {
      out += '%' + cp.toString(16).toUpperCase().padStart(2, '0');
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fixture Construction (4,000 realistic HTTP Content-Disposition headers)
// ---------------------------------------------------------------------------

const rng = mulberry32(0x290c_d150);
const pick = (arr) => arr[rng() % arr.length];
const randInt = (lo, hi) => lo + (rng() % (hi - lo + 1));

const entries = [];

// 1. Curated canonical & edge-case vectors (exact parity between 0.4.0 & RFC 6266)
const curated = [
  'inline',
  'INLINE',
  '  inline  ',
  'attachment',
  'ATTACHMENT',
  'attachment; filename="report.pdf"',
  'attachment; filename=report.pdf',
  'attachment; FILENAME="Annual_Report_2026.pdf"',
  'attachment; filename = "spaced_equals.docx"',
  'attachment; filename="report.pdf"; filename*=UTF-8\'\'report.pdf',
  'attachment; filename*=UTF-8\'\'relat%C3%B3rio%202026.pdf',
  'attachment; filename*=utf-8\'pt-BR\'nota%20fiscal%20%E2%82%AC.pdf',
  'attachment; filename*=UTF-8\'en\'%C2%A3%20and%20%E2%82%AC%20rates.pdf',
  'attachment; filename*=UTF-8\'\'rocket%20%F0%9F%9A%80%20launch.png',
  'attachment; filename*=UTF-8\'ja\'%E6%97%A5%E6%9C%AC%E8%AA%9E_%E3%83%AC%E3%83%9D%E3%83%BC%E3%83%88.pdf',
  'attachment; filename*=iso-8859-1\'en\'%A3%20rates.pdf',
  'attachment; filename*=ISO-8859-1\'\'caf%E9%20r%E9sum%E9.pdf',
  'attachment; filename*=latin1\'fr\'d%E9claration_%E9t%E9.pdf',
  'attachment; filename*0*=utf-8\'en\'%E2%82%AC%20; filename*1*=rates%202026.pdf',
  'attachment; filename*0="quarterly_"; filename*1="report_2026.pdf"',
  'attachment; filename*0*=iso-8859-1\'\'caf%E9_; filename*1*=menu_2026.pdf',
  'form-data; name="avatar"; filename="pic.png"',
  ' form-data; name="cover"; filename="exif.jpg"',
  'form-data; name="csrf_token"',
  'form-data; name="document"; filename*=UTF-8\'\'contrato%20assinado.pdf',
  'inline; filename="preview.png"',
  'inline; filename*=UTF-8\'\'gr%C3%A1fico%20mensal.svg',
  'attachment; filename="../../etc/passwd"',
  'attachment; filename="/var/log/secret.txt"',
  'attachment; filename*=UTF-8\'\'C%3A%5CWindows%5CSystem32%5Cwin.ini',
  'attachment; filename*=UTF-8\'\'..%5C..%5Csecret.txt',
  'attachment; filename*=UTF-8\'\'dir%2Fsub%5Cpayload.bin',
  'attachment; filename*=UTF-8\'\'evil%00name%0A%0D%7F.pdf',
  'attachment; filename*=UTF-8\'\'a%3Bb%20quoted.txt',
  'attachment; filename="doc.pdf"; size=1048576; creation-date="Wed, 12 Feb 1997 16:29:51 -0500"',
  ' attachment; x=y; charset="fake" ; x2=y2; name="King Joffrey.death"',
  'attachment; filename="first.txt"; filename="second.txt"',
  'signal; handling=optional',
  'render; filename="chart.svg"',
  'alert; priority=high',
  'X-Custom-Disposition; foo=bar; baz="qux"',
  '',
  '   ',
  'attachment; broken_no_equals',
  'attachment; ; ; ',
  'attachment; filename*=unknown-charset\'\'test.txt',
  'attachment; filename*=\'\'test.txt',
  'attachment; filename*=utf-8\'\'trunc%2',
  'attachment; filename*=utf-8\'\'bad%ZZ.txt',
  'attachment; filename*=utf-8\'\'trailing%',
  'attachment; filename=""',
  'attachment; filename="   "',
  'attachment; filename="."',
  'attachment; filename=".."',
  'attachment; filename="///"',
  'attachment; filename*=UTF-8\'\'%00%01%0A%0D',
  'attachment; filename="foo-%41.html"',
  'attachment; filename="50%.html"',
];
for (const h of curated) entries.push(h);

const ASCII_STEMS = [
  'report', 'invoice', 'statement', 'backup', 'export', 'archive', 'receipt',
  'contract', 'summary', 'telemetry', 'dataset', 'audit_log', 'diagram',
  'snapshot', 'bundle', 'manifest', 'release_notes', 'quarterly-q4', 'photo',
];
const EXTS = ['pdf', 'csv', 'json', 'xlsx', 'png', 'jpg', 'svg', 'zip', 'tar.gz', 'txt', 'docx', 'parquet'];
const UTF8_NAMES = [
  'relatório financeiro', 'nota fiscal eletrônica', 'orçamento anual',
  'currículo técnico', 'apresentação café', 'fatura € 2026', 'preços £ mensais',
  '日本語ドキュメント', 'отчёт за квартал', 'résumé été', 'überblick märz',
  'dados ação 100%', 'lançamento 🚀 v2', 'análise;final', 'proposta nº 42',
];
const LATIN1_NAMES = [
  '£ rates', 'café résumé', 'déclaration été', 'überblick märz', '© copyright',
  'naïve façade', 'piñata mañana', 'grüße straße', 'ação sessão', 'résultat nº 9',
];
const FIELD_NAMES = ['avatar', 'document', 'upload', 'attachment', 'photo', 'invoice', 'resume', 'certificate', 'payload', 'signature'];
const DATES = [
  'Wed, 12 Feb 1997 16:29:51 -0500',
  'Mon, 15 Jun 2026 09:30:00 GMT',
  'Thu, 31 Dec 2026 23:59:59 GMT',
  'Tue, 03 Nov 2026 14:15:22 +0000',
];
const LANGS = ['', '', 'en', 'en-US', 'pt-BR', 'fr', 'de', 'es', 'ja'];
const DISP_CASE_ATT = ['attachment', 'attachment', 'attachment', 'ATTACHMENT', 'Attachment', ' attachment'];
const DISP_CASE_INL = ['inline', 'inline', 'INLINE', 'Inline', ' inline '];
const DISP_CASE_FD = ['form-data', 'form-data', 'FORM-DATA', 'Form-Data', ' form-data'];
const EXT_DISPS = ['signal', 'render', 'alert', 'icon', 'x-custom', 'X-PREVIEW', 'x-download', 'disposition-ext'];

while (entries.length < TOTAL_COUNT) {
  const roll = rng() % 100;
  let hdr;
  if (roll < 22) {
    // 22%: Standard quoted / unquoted ASCII attachment
    const stem = pick(ASCII_STEMS);
    const ext = pick(EXTS);
    const id = randInt(100, 99999);
    const fname = `${stem}_${id}.${ext}`;
    const disp = pick(DISP_CASE_ATT);
    const fnKey = pick(['filename', 'filename', 'FILENAME', 'Filename']);
    const eq = pick(['=', '=', ' = ']);
    if (rng() % 5 === 0) {
      hdr = `${disp}; ${fnKey}${eq}${fname}`;
    } else if (rng() % 4 === 0) {
      hdr = `${disp}; ${fnKey}${eq}"${fname}"; size=${randInt(512, 99_000_000)}`;
    } else {
      hdr = `${disp}; ${fnKey}${eq}"${fname}"`;
    }
  } else if (roll < 40) {
    // 18%: RFC 5987 / 8187 UTF-8 filename*
    const base = pick(UTF8_NAMES);
    const ext = pick(EXTS);
    const id = randInt(1, 9999);
    const full = `${base} ${id}.${ext}`;
    const cs = pick(['UTF-8', 'utf-8', 'utf8']);
    const lang = pick(LANGS);
    const enc = encodeRfc8187Utf8(full);
    const disp = pick(DISP_CASE_ATT);
    hdr = `${disp}; filename*=${cs}'${lang}'${enc}`;
  } else if (roll < 52) {
    // 12%: Dual RFC 6266 ASCII filename + filename*=UTF-8'' (matching ASCII value for 0.4.0 parity)
    const stem = pick(ASCII_STEMS);
    const ext = pick(EXTS);
    const id = randInt(100, 99999);
    const fname = `${stem}-${id}.${ext}`;
    const enc = encodeRfc8187Utf8(fname);
    hdr = `attachment; filename="${fname}"; filename*=UTF-8''${enc}`;
  } else if (roll < 64) {
    // 12%: RFC 5987 / 8187 ISO-8859-1 filename* (0xA0..0xFF accented Latin-1)
    const base = pick(LATIN1_NAMES);
    const ext = pick(EXTS);
    const id = randInt(1, 999);
    const full = `${base} ${id}.${ext}`;
    const cs = pick(['iso-8859-1', 'ISO-8859-1', 'latin1']);
    const lang = pick(LANGS);
    const enc = encodeRfc8187Latin1(full);
    hdr = `${pick(DISP_CASE_ATT)}; filename*=${cs}'${lang}'${enc}`;
  } else if (roll < 72) {
    // 8%: RFC 2184 / 2231 continuations (plain and encoded)
    const kind = rng() % 3;
    const id = randInt(10, 9999);
    const ext = pick(EXTS);
    if (kind === 0) {
      const p0 = encodeRfc8187Utf8(`${pick(UTF8_NAMES)}_`);
      const p1 = encodeRfc8187Utf8(`part_${id}.${ext}`);
      hdr = `attachment; filename*0*=utf-8'${pick(LANGS)}'${p0}; filename*1*=${p1}`;
    } else if (kind === 1) {
      hdr = `attachment; filename*0="${pick(ASCII_STEMS)}_"; filename*1="${id}_final.${ext}"`;
    } else {
      const p0 = encodeRfc8187Latin1(`${pick(LATIN1_NAMES)}_`);
      const p1 = encodeRfc8187Latin1(`${id}.${ext}`);
      hdr = `attachment; filename*0*=iso-8859-1'en'${p0}; filename*1*=${p1}`;
    }
  } else if (roll < 82) {
    // 10%: form-data (with filename, with filename*, or name-only)
    const field = pick(FIELD_NAMES);
    const disp = pick(DISP_CASE_FD);
    const sub = rng() % 4;
    if (sub === 0) {
      hdr = `${disp}; name="${field}_${randInt(1, 99)}"`;
    } else if (sub === 1) {
      const enc = encodeRfc8187Utf8(`${pick(UTF8_NAMES)}_${randInt(1, 99)}.${pick(EXTS)}`);
      hdr = `${disp}; name="${field}"; filename*=UTF-8''${enc}`;
    } else {
      hdr = `${disp}; name="${field}"; filename="${pick(ASCII_STEMS)}_${randInt(1, 999)}.${pick(EXTS)}"`;
    }
  } else if (roll < 88) {
    // 6%: inline (bare or with filename / filename*)
    const disp = pick(DISP_CASE_INL);
    const sub = rng() % 3;
    if (sub === 0) {
      hdr = disp;
    } else if (sub === 1) {
      hdr = `${disp}; filename="${pick(ASCII_STEMS)}_${randInt(1, 999)}.${pick(EXTS)}"`;
    } else {
      const enc = encodeRfc8187Utf8(`${pick(UTF8_NAMES)}.${pick(EXTS)}`);
      hdr = `${disp}; filename*=UTF-8''${enc}`;
    }
  } else if (roll < 93) {
    // 5%: Path traversal & control-char sanitization workloads
    const sub = rng() % 5;
    const leaf = `${pick(ASCII_STEMS)}_${randInt(1, 999)}.${pick(EXTS)}`;
    if (sub === 0) {
      hdr = `attachment; filename="../../etc/${leaf}"`;
    } else if (sub === 1) {
      hdr = `attachment; filename="/var/tmp/uploads/${leaf}"`;
    } else if (sub === 2) {
      hdr = `attachment; filename*=UTF-8''C%3A%5CWindows%5CSystem32%5C${encodeRfc8187Utf8(leaf)}`;
    } else if (sub === 3) {
      hdr = `attachment; filename*=UTF-8''..%5C..%5Csecret%2F${encodeRfc8187Utf8(leaf)}`;
    } else {
      hdr = `attachment; filename*=UTF-8''%20evil%00%0A%0D${encodeRfc8187Utf8(leaf)}%7F%20`;
    }
  } else if (roll < 97) {
    // 4%: Extra metadata params (creation-date, modification-date, size) or extension types
    if (rng() % 2 === 0) {
      hdr = `attachment; filename="${pick(ASCII_STEMS)}_${randInt(1, 999)}.${pick(EXTS)}"; creation-date="${pick(DATES)}"; modification-date="${pick(DATES)}"; size=${randInt(100, 50_000_000)}`;
    } else {
      const extD = pick(EXT_DISPS);
      if (rng() % 2 === 0) {
        hdr = `${extD}; foo=bar; id=${randInt(1, 9999)}`;
      } else {
        hdr = `${extD}; filename="${pick(ASCII_STEMS)}.${pick(EXTS)}"`;
      }
    }
  } else {
    // 3%: Malformed / edge cases (strictly identical in 0.4.0 & RFC 6266)
    const sub = rng() % 8;
    if (sub === 0) {
      hdr = pick(['', '   ', '\t  ']);
    } else if (sub === 1) {
      hdr = `attachment; broken_token_${randInt(1, 99)}; ;`;
    } else if (sub === 2) {
      hdr = `attachment; filename*=bogus-enc''file_${randInt(1, 99)}.txt`;
    } else if (sub === 3) {
      hdr = `attachment; filename*=utf-8''trunc_${randInt(1, 99)}%2`;
    } else if (sub === 4) {
      hdr = `attachment; filename*=utf-8''bad_${randInt(1, 99)}%ZZ.pdf`;
    } else if (sub === 5) {
      hdr = pick(['attachment; filename=""', 'attachment; filename="."', 'attachment; filename=".."', 'attachment; filename="///"']);
    } else if (sub === 6) {
      hdr = `attachment; filename*=UTF-8''%00%01%0A%0D`;
    } else {
      hdr = `attachment; filename="old_${randInt(1, 99)}.txt"; filename="new_${randInt(1, 99)}.pdf"`;
    }
  }

  if (Buffer.byteLength(hdr, 'utf8') <= 480) {
    entries.push(hdr);
  }
}

// Deterministic Fisher-Yates shuffle
for (let i = entries.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  const tmp = entries[i];
  entries[i] = entries[j];
  entries[j] = tmp;
}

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
let withFull = 0n;
let withSan = 0n;

for (const hdr of entries) {
  const parsed = oracleParse040(hdr);
  h = mix(h, parsed.dispCode);
  if (parsed.dispCode === 4n) {
    h = mix(h, BigInt(parsed.extBytes.length));
    h = foldBytes(h, parsed.extBytes);
  }
  if (parsed.full !== null) {
    withFull += 1n;
    const fb = Buffer.from(parsed.full, 'utf8');
    h = mix(h, 1n);
    h = mix(h, BigInt(fb.length));
    h = foldBytes(h, fb);

    const san = oracleSanitize(parsed.full);
    if (san !== null) {
      withSan += 1n;
      h = mix(h, 1n);
      h = mix(h, BigInt(san.length));
      h = foldBytes(h, san);
    } else {
      h = mix(h, 0n);
    }
  } else {
    h = mix(h, 0n);
    h = mix(h, 0n);
  }
}

h = mix(h, withFull);
h = mix(h, withSan);
if (h === REJECTED) h ^= 1n;

// Encode binary bundle "CDIS"
const chunks = [];
const header = Buffer.alloc(16);
header.write('CDIS', 0, 4, 'ascii');
header.writeUInt32LE(TOTAL_COUNT, 4);
header.writeUInt32LE(Number(withFull), 8);
header.writeUInt32LE(Number(withSan), 12);
chunks.push(header);

for (const entry of entries) {
  const raw = Buffer.from(entry, 'utf8');
  if (raw.length > 512) throw new Error(`Entry too long (${raw.length}): ${entry}`);
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16LE(raw.length, 0);
  chunks.push(lenBuf, raw);
}

const bundle = Buffer.concat(chunks);
writeFileSync(OUT_PATH, bundle);

const sha256 = createHash('sha256').update(bundle).digest('hex');
console.log(
  JSON.stringify(
    {
      fixture: OUT_PATH,
      bytes: bundle.length,
      kib: Number((bundle.length / 1024).toFixed(2)),
      sha256,
      entries: TOTAL_COUNT,
      with_full: Number(withFull),
      with_sanitized: Number(withSan),
      checksum_hex: '0x' + h.toString(16).padStart(16, '0'),
      checksum_dec: h.toString(10),
    },
    null,
    2,
  ),
);
