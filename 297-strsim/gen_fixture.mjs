#!/usr/bin/env node
// Deterministic fixture generator + independent JS strsim 0.11.1 oracle for
// 297-strsim Blood vs Rust benchmark.
// Zero Math.random(), zero timestamps — Mulberry32 PRNG only.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (Mulberry32)
// ---------------------------------------------------------------------------
function makeRng(seed) {
  let s = seed >>> 0;
  return function next() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function randInt(rng, n) {
  return rng() % n;
}

function pick(rng, arr) {
  return arr[randInt(rng, arr.length)];
}

// ---------------------------------------------------------------------------
// Pair Generators (1,200 diverse pairs across 6 categories)
// ---------------------------------------------------------------------------
function mutateChars(rng, chars, edits, alphabet) {
  const out = chars.slice();
  for (let e = 0; e < edits; e++) {
    const op = randInt(rng, 4);
    if (op === 0 && out.length > 0) {
      // Substitute
      const idx = randInt(rng, out.length);
      out[idx] = pick(rng, alphabet);
    } else if (op === 1 && out.length > 1) {
      // Delete
      const idx = randInt(rng, out.length);
      out.splice(idx, 1);
    } else if (op === 2) {
      // Insert
      const idx = randInt(rng, out.length + 1);
      out.splice(idx, 0, pick(rng, alphabet));
    } else if (out.length >= 2) {
      // Adjacent transposition
      const idx = randInt(rng, out.length - 1);
      const tmp = out[idx];
      out[idx] = out[idx + 1];
      out[idx + 1] = tmp;
    }
  }
  return out;
}

function generatePairs() {
  const rng = makeRng(0x29757369);
  const pairs = [];

  // Category 0 (200 pairs): Short/medium ASCII identifiers, CLI flags & typos
  const canonical = [
    ["", ""],
    ["", "sitting"],
    ["kitten", ""],
    ["a", "a"],
    ["a", "b"],
    ["kitten", "sitting"],
    ["dixon", "dicksonx"],
    ["martha", "marhta"],
    ["dwayne", "duane"],
    ["cheeseburger", "cheese fries"],
    ["hello, world", "bye, world"],
    ["levenshtein", "levenshtein"],
    ["Friedrich Nietzsche", "Jean-Paul Sartre"],
    ["Thorkel", "Thorgier"],
    ["Dinsdale", "D"],
    ["thequickbrownfoxjumpedoverx", "thequickbrownfoxjumpedovery"],
  ];
  for (const p of canonical) pairs.push(p);

  const idWords = [
    "config", "server", "client", "parser", "metric", "encode", "decode",
    "buffer", "stream", "socket", "filter", "search", "render", "schema",
    "format", "verify", "digest", "cipher", "window", "thread", "worker",
    "module", "target", "output", "prefix", "suffix", "length", "vector",
    "matrix", "record", "header", "footer", "cursor", "offset", "budget",
  ];
  const asciiLower = Array.from("abcdefghijklmnopqrstuvwxyz_-0123456789");
  while (pairs.length < 200) {
    const base =
      randInt(rng, 3) === 0
        ? `--${pick(rng, idWords)}-${pick(rng, idWords)}`
        : `${pick(rng, idWords)}_${pick(rng, idWords)}`;
    const edits = 1 + randInt(rng, 4);
    const other =
      randInt(rng, 10) === 0
        ? base
        : mutateChars(rng, Array.from(base), edits, asciiLower).join("");
    pairs.push([base, other]);
  }

  // Category 1 (200 pairs): Equal-length ASCII Hamming pairs (12..=64 chars)
  const dna = Array.from("ACGT");
  const hex = Array.from("0123456789abcdef");
  const alnum = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789");
  pairs.push(["hamming", "hammers"]);
  pairs.push([
    "ACAAGATGCCATTGTCCCCCGGCCTCCTGCTGCTGCTGCTCTCCGGGG",
    "CCTGGAGGGTGGCCCCACCGGCCGAGACAGCGAGCATATGCAGGAAGC",
  ]);
  pairs.push(["Friedrich Nietzs", "Jean-Paul Sartre"]);
  while (pairs.length < 400) {
    const kind = randInt(rng, 3);
    const alpha = kind === 0 ? dna : kind === 1 ? hex : alnum;
    const len = 12 + randInt(rng, 53); // 12..=64
    const a = [];
    for (let i = 0; i < len; i++) a.push(pick(rng, alpha));
    const b = a.slice();
    const flips = 1 + randInt(rng, Math.min(len, 18));
    for (let f = 0; f < flips; f++) {
      b[randInt(rng, len)] = pick(rng, alpha);
    }
    pairs.push([a.join(""), b.join("")]);
  }

  // Category 2 (200 pairs): Transposition-heavy & unrestricted DL pairs
  const dlCanonical = [
    ["ca", "abc"],
    ["ab", "bca"],
    ["ac", "cba"],
    ["a cat", "an abct"],
    ["damerau", "aderua"],
    ["damerau", "aderuaxyz"],
    ["Stewart", "Colbert"],
    ["abcdefghijkl", "bacedfgihjlk"],
    ["foobar", "ofobar"],
    ["specter", "spectre"],
  ];
  for (const p of dlCanonical) pairs.push(p);

  const smallAlpha = Array.from("abcdef");
  while (pairs.length < 600) {
    const len = 6 + randInt(rng, 35); // 6..=40
    const a = [];
    for (let i = 0; i < len; i++) a.push(pick(rng, smallAlpha));
    const b = a.slice();
    // Apply transpositions interleaved with insertions/deletions to trigger
    // unrestricted Damerau-Levenshtein paths where DL < OSA.
    const ops = 2 + randInt(rng, 6);
    for (let k = 0; k < ops; k++) {
      const r = randInt(rng, 5);
      if (r < 3 && b.length >= 2) {
        const idx = randInt(rng, b.length - 1);
        const tmp = b[idx];
        b[idx] = b[idx + 1];
        b[idx + 1] = tmp;
      } else if (r === 3) {
        b.splice(randInt(rng, b.length + 1), 0, pick(rng, smallAlpha));
      } else if (b.length > 2) {
        b.splice(randInt(rng, b.length), 1);
      }
    }
    pairs.push([a.join(""), b.join("")]);
  }

  // Category 3 (200 pairs): Medium/long URLs, paths & log keys (30..=96 chars)
  const hosts = ["api.example.com", "cdn.service.io", "auth.platform.dev", "data.storage.org"];
  const segs = [
    "v1", "v2", "users", "orders", "invoices", "metrics", "events", "snapshots",
    "artifacts", "packages", "releases", "webhooks", "sessions", "analytics",
  ];
  const urlChars = Array.from("abcdefghijklmnopqrstuvwxyz0123456789/-_.");
  while (pairs.length < 800) {
    const s1 = pick(rng, segs);
    const s2 = pick(rng, segs);
    const s3 = pick(rng, segs);
    const s4 = pick(rng, segs);
    const id = String(100000 + randInt(rng, 900000));
    let base = `https://${pick(rng, hosts)}/${s1}/${s2}/${s3}/${id}/${s4}.json`;
    if (randInt(rng, 2) === 0) {
      base += `?limit=${10 + randInt(rng, 90)}&sort=${pick(rng, segs)}`;
    }
    if (base.length > 96) base = base.slice(0, 96);
    const edits = 1 + randInt(rng, 8);
    const other = mutateChars(rng, Array.from(base), edits, urlChars).join("");
    pairs.push([base, other.slice(0, 96)]);
  }

  // Category 4 (200 pairs): Multi-word phrases with whitespace for Sorensen-Dice
  const sdCanonical = [
    ["apple event", "apple    event"],
    ["iphone", "iphone x"],
    ["french", "quebec"],
    ["healed", "sealed"],
    ["fRaNce", "france"],
    ["web applications", "applications of the web"],
    ["this will have a typo somewhere", "this will huve a typo somewhere"],
    [
      "Olive-green table for sale, in extremely good condition.",
      "For sale: table in very good  condition, olive green in colour.",
    ],
    [
      "The quick brown fox jumped over the angry dog.",
      "Lorem ipsum dolor sit amet, dicta latine an eam.",
    ],
    [
      "The quick brown fox jumped over the angry dog.",
      "Lehem ipsum dolor sit amet, dicta latine an eam.",
    ],
  ];
  for (const p of sdCanonical) pairs.push(p);

  const phraseWords = [
    "fast", "pure", "string", "similarity", "edit", "distance", "metric",
    "fuzzy", "search", "matching", "index", "query", "ranking", "score",
    "bigram", "prefix", "suffix", "window", "token", "corpus", "unicode",
    "table", "graph", "cache", "stack", "slice", "vector", "bytes",
  ];
  const wsChoices = [" ", "  ", "   ", "\t", " \n "];
  while (pairs.length < 1000) {
    const wc = 3 + randInt(rng, 6);
    const ws = [];
    for (let i = 0; i < wc; i++) ws.push(pick(rng, phraseWords));
    const a = ws.join(" ");
    // Reorder / tweak words + vary whitespace
    const ws2 = ws.slice();
    if (ws2.length >= 2 && randInt(rng, 2) === 0) {
      const i = randInt(rng, ws2.length - 1);
      const t = ws2[i];
      ws2[i] = ws2[i + 1];
      ws2[i + 1] = t;
    }
    if (randInt(rng, 2) === 0) {
      ws2[randInt(rng, ws2.length)] = pick(rng, phraseWords);
    } else if (ws2.length > 2) {
      const idx = randInt(rng, ws2.length);
      ws2[idx] = mutateChars(rng, Array.from(ws2[idx]), 1, asciiLower).join("");
    }
    let b = ws2[0];
    for (let i = 1; i < ws2.length; i++) {
      b += pick(rng, wsChoices) + ws2[i];
    }
    pairs.push([a, b]);
  }

  // Category 5 (200 pairs): Rich multilingual UTF-8 & emoji pairs
  const uniCanonical = [
    ["hamming", "h香mmüng"],
    ["levenshtein", "löwenbräu"],
    ["testabctest", "testöঙ香test"],
    ["öঙ香", "abc"],
    ["café", "café!"],
    ["é", "ö"],
    ["é", "é"],
    ["hello\u00A0world\u3000!", "hello world!"],
    ["a\u200Bb", "ab"],
    ["東京 大阪", "東京大阪"],
    ["🚀🔥✨🌍", "🚀🎉✨🌎"],
    ["Привет мир", "Привeт миp"],
    ["São Paulo — Crème brûlée", "Sao Paulo - Creme brulee"],
    ["Łódź résumé naïve", "Lodz resume naive"],
  ];
  for (const p of uniCanonical) pairs.push(p);

  const uniAtoms = [
    "a", "e", "o", "s", "t", "n", "r", " ", "\u00A0", "\u3000",
    "é", "ö", "ü", "ç", "ã", "ñ", "ł", "ż",
    "Д", "П", "р", "и", "в", "е", "т",
    "東", "京", "大", "阪", "香", "ঙ", "日", "本",
    "🚀", "🔥", "✨", "🎉", "🌍", "⚡",
  ];
  while (pairs.length < 1200) {
    const len = 6 + randInt(rng, 34); // 6..=39 scalars
    const a = [];
    for (let i = 0; i < len; i++) a.push(pick(rng, uniAtoms));
    let b;
    if (randInt(rng, 3) === 0) {
      // Equal scalar length (may have unequal UTF-8 byte lengths!) -> exercises Unicode Hamming
      b = a.slice();
      const flips = 1 + randInt(rng, Math.min(len, 8));
      for (let f = 0; f < flips; f++) {
        b[randInt(rng, len)] = pick(rng, uniAtoms);
      }
    } else {
      const edits = 1 + randInt(rng, 5);
      b = mutateChars(rng, a, edits, uniAtoms);
    }
    pairs.push([a.join(""), b.join("")]);
  }

  return pairs;
}

// ---------------------------------------------------------------------------
// Independent JS Oracle Matching `strsim 0.11.1` Exact Semantics
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function toScalars(s) {
  const out = [];
  for (const ch of s) out.push(ch.codePointAt(0));
  return out;
}

function isUnicodeWhitespace(cp) {
  if (cp <= 0x20) return cp === 0x20 || (cp >= 0x09 && cp <= 0x0d);
  if (cp === 0x85 || cp === 0xa0) return true;
  if (cp === 0x1680) return true;
  if (cp >= 0x2000 && cp <= 0x200a) return true;
  return cp === 0x2028 || cp === 0x2029 || cp === 0x202f || cp === 0x205f || cp === 0x3000;
}

function utf8ByteLenOfScalar(cp) {
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  if (cp < 0x10000) return 3;
  return 4;
}

function oracleHamming(a, b) {
  if (a.length !== b.length) return MASK64;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) d++;
  }
  return BigInt(d);
}

function oracleLevenshtein(a, b) {
  const alen = a.length;
  const blen = b.length;
  const cache = new Array(blen);
  for (let j = 0; j < blen; j++) cache[j] = j + 1;
  let result = blen;
  for (let i = 0; i < alen; i++) {
    result = i + 1;
    let distB = i;
    for (let j = 0; j < blen; j++) {
      const cost = a[i] === b[j] ? 0 : 1;
      const distA = distB + cost;
      distB = cache[j];
      result = Math.min(result + 1, Math.min(distA, distB + 1));
      cache[j] = result;
    }
  }
  return result;
}

function oracleOsa(a, b) {
  const alen = a.length;
  const blen = b.length;
  let prev2 = Array.from({ length: blen + 1 }, (_, k) => k);
  let prev1 = Array.from({ length: blen + 1 }, (_, k) => k);
  let curr = new Array(blen + 1).fill(0);
  for (let i = 0; i < alen; i++) {
    curr[0] = i + 1;
    for (let j = 0; j < blen; j++) {
      const cost = a[i] === b[j] ? 0 : 1;
      let d = Math.min(curr[j] + 1, Math.min(prev1[j + 1] + 1, prev1[j] + cost));
      if (i > 0 && j > 0 && a[i] !== b[j] && a[i] === b[j - 1] && b[j] === a[i - 1]) {
        d = Math.min(d, prev2[j - 1] + 1);
      }
      curr[j + 1] = d;
    }
    const tmp = prev2;
    prev2 = prev1;
    prev1 = curr;
    curr = tmp;
  }
  return prev1[blen];
}

function oracleDamerau(a, b) {
  const alen = a.length;
  const blen = b.length;
  if (alen === 0) return blen;
  if (blen === 0) return alen;
  const w = alen + 2;
  const dist = new Array((alen + 2) * (blen + 2)).fill(0);
  const maxD = alen + blen;
  dist[0] = maxD;
  for (let i = 0; i <= alen; i++) {
    dist[i + 1] = maxD;
    dist[w + i + 1] = i;
  }
  for (let j = 0; j <= blen; j++) {
    dist[(j + 1) * w] = maxD;
    dist[(j + 1) * w + 1] = j;
  }
  const elems = new Map();
  for (let i = 1; i <= alen; i++) {
    let db = 0;
    for (let j = 1; j <= blen; j++) {
      const k = elems.get(b[j - 1]) || 0;
      const ins = dist[(j + 1) * w + i] + 1;
      const del = dist[j * w + (i + 1)] + 1;
      const tr = dist[db * w + k] + (i - k - 1) + 1 + (j - db - 1);
      let sub = dist[j * w + i] + 1;
      if (a[i - 1] === b[j - 1]) {
        db = j;
        sub -= 1;
      }
      dist[(j + 1) * w + (i + 1)] = Math.min(sub, ins, del, tr);
    }
    elems.set(a[i - 1], i);
  }
  return dist[(blen + 1) * w + (alen + 1)];
}

function oracleJaro(a, b) {
  const alen = a.length;
  const blen = b.length;
  if (alen === 0 && blen === 0) return 1.0;
  if (alen === 0 || blen === 0) return 0.0;
  let sr = Math.floor(Math.max(alen, blen) / 2);
  sr = sr > 0 ? sr - 1 : 0;
  const af = new Uint8Array(alen);
  const bf = new Uint8Array(blen);
  let matches = 0;
  for (let i = 0; i < alen; i++) {
    const lo = i > sr ? i - sr : 0;
    const hi = Math.min(blen, i + sr + 1);
    for (let j = lo; j < hi; j++) {
      if (!bf[j] && a[i] === b[j]) {
        af[i] = 1;
        bf[j] = 1;
        matches++;
        break;
      }
    }
  }
  if (matches === 0) return 0.0;
  let trans = 0;
  let k = 0;
  for (let i = 0; i < alen; i++) {
    if (af[i]) {
      while (!bf[k]) k++;
      if (a[i] !== b[k]) trans++;
      k++;
    }
  }
  trans = Math.floor(trans / 2);
  return (matches / alen + matches / blen + (matches - trans) / matches) / 3.0;
}

function oracleJaroWinkler(a, b) {
  const sim = oracleJaro(a, b);
  if (sim > 0.7) {
    let p = 0;
    const lim = Math.min(4, a.length, b.length);
    while (p < lim && a[p] === b[p]) p++;
    return sim + 0.1 * p * (1.0 - sim);
  }
  return sim;
}

function oracleSorensenDice(a, b) {
  const sa = [];
  const sb = [];
  let aBytes = 0;
  let bBytes = 0;
  for (const cp of a) {
    if (!isUnicodeWhitespace(cp)) {
      sa.push(cp);
      aBytes += utf8ByteLenOfScalar(cp);
    }
  }
  for (const cp of b) {
    if (!isUnicodeWhitespace(cp)) {
      sb.push(cp);
      bBytes += utf8ByteLenOfScalar(cp);
    }
  }
  if (sa.length === sb.length) {
    let eq = true;
    for (let i = 0; i < sa.length; i++) {
      if (sa[i] !== sb[i]) { eq = false; break; }
    }
    if (eq) return 1.0;
  }
  if (aBytes < 2 || bBytes < 2) return 0.0;
  const map = new Map();
  for (let i = 0; i + 1 < sa.length; i++) {
    const k = sa[i] * 0x200000 + sa[i + 1];
    map.set(k, (map.get(k) || 0) + 1);
  }
  let inter = 0;
  for (let i = 0; i + 1 < sb.length; i++) {
    const k = sb[i] * 0x200000 + sb[i + 1];
    const c = map.get(k) || 0;
    if (c > 0) {
      map.set(k, c - 1);
      inter++;
    }
  }
  return (2 * inter) / (aBytes + bBytes - 2);
}

// Track whether any quantized score sits close to a half-integer `.5` tie.
let nearHalfCount = 0;
function quant(x) {
  const scaled = x * 1_000_000.0;
  const frac = scaled - Math.floor(scaled);
  if (Math.abs(frac - 0.5) < 1e-6) {
    nearHalfCount++;
  }
  return BigInt(Math.round(scaled));
}

// ---------------------------------------------------------------------------
// Build Binary Bundle & Compute Oracle Checksum
// ---------------------------------------------------------------------------
const pairs = generatePairs();
const encoded = pairs.map(([a, b]) => [Buffer.from(a, "utf8"), Buffer.from(b, "utf8")]);
let totalUtf8Bytes = 0;
for (const [ab, bb] of encoded) {
  totalUtf8Bytes += ab.length + bb.length;
}
const totalSize = 16 + pairs.length * 4 + totalUtf8Bytes;
const buf = Buffer.alloc(totalSize);
buf.write("STR1", 0, 4, "ascii");
buf.writeUInt32LE(pairs.length, 4);
buf.writeUInt32LE(totalUtf8Bytes, 8);
buf.writeUInt32LE(0, 12);

let off = 16;
for (const [ab, bb] of encoded) {
  buf.writeUInt16LE(ab.length, off);
  buf.writeUInt16LE(bb.length, off + 2);
  off += 4;
  ab.copy(buf, off);
  off += ab.length;
  bb.copy(buf, off);
  off += bb.length;
}
if (off !== totalSize) throw new Error(`offset mismatch: ${off} != ${totalSize}`);

fs.writeFileSync(OUT_PATH, buf);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");

// Run JS oracle over exact pairs
let h = FNV_OFFSET;
let hamOkCount = 0;
let dlStrictLtOsa = 0;
for (const [aStr, bStr] of pairs) {
  const a = toScalars(aStr);
  const b = toScalars(bStr);
  const ham = oracleHamming(a, b);
  if (ham !== MASK64) hamOkCount++;
  const lev = oracleLevenshtein(a, b);
  const nlev = (a.length === 0 && b.length === 0) ? 1.0 : 1.0 - lev / Math.max(a.length, b.length);
  const osa = oracleOsa(a, b);
  const dl = oracleDamerau(a, b);
  if (dl < osa) dlStrictLtOsa++;
  const ndl = (a.length === 0 && b.length === 0) ? 1.0 : 1.0 - dl / Math.max(a.length, b.length);
  const jr = oracleJaro(a, b);
  const jw = oracleJaroWinkler(a, b);
  const sd = oracleSorensenDice(a, b);

  h = mix(h, ham);
  h = mix(h, BigInt(lev));
  h = mix(h, quant(nlev));
  h = mix(h, BigInt(osa));
  h = mix(h, BigInt(dl));
  h = mix(h, quant(ndl));
  h = mix(h, quant(jr));
  h = mix(h, quant(jw));
  h = mix(h, quant(sd));
}
h = mix(h, BigInt(pairs.length));
h = mix(h, BigInt(totalUtf8Bytes));
if (h === REJECTED) h ^= 1n;

console.log(`fixture: ${OUT_PATH}`);
console.log(`pairs=${pairs.length} total_utf8_bytes=${totalUtf8Bytes} file_bytes=${buf.length}`);
console.log(`sha256=${sha256}`);
console.log(`hamming_equal_len_pairs=${hamOkCount} dl_strictly_lt_osa_pairs=${dlStrictLtOsa} near_half_ties=${nearHalfCount}`);
console.log(`oracle_checksum_hex=0x${h.toString(16).padStart(16, "0")}`);
console.log(`oracle_checksum_dec=${h.toString(10)}`);
