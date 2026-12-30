#!/usr/bin/env node
// Deterministic multilingual fixture generator for 27-unicode-text benchmark
// (UAX #29 grapheme/word/sentence + UAX #15 NFC/NFD/NFKC + UAX #11 display width).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const templates = [
  // 0: English ASCII prose with contractions, decimals, abbreviations (exercises ASCII fast path & SB/WB rules)
  (i) =>
    `Mr. Smith #${i} said: "The quick brown fox can't jump 32.${i % 10} meters in 1.5s." Dr. Jones agreed! Visit https://example.org/p/${i} now.`,
  // 1: Western European mixed precomposed + decomposed combining marks + compatibility ligatures
  (i) =>
    `Cafe\u0301 & r\u00e9sum\u00e9 #${i}: \u212Bngstr\u00f6m, na\u00efve, co\u0308perate, \uFB01le \uFB02ow, \u2167-th edition, o\u0308\u0332 + A\u030A + c\u0327!`,
  // 2: Emoji ZWJ, skin tones, flags, variation selectors (VS15 text / VS16 emoji), keycaps
  (i) =>
    `Release #${i} \uD83D\uDE80 \uD83C\uDDE7\uD83C\uDDF7 \uD83C\uDDFA\uD83C\uDDF8 \uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67\u200D\uD83D\uDC66 \uD83D\uDC69\u200D\uD83D\uDD2C \u2648\uFE0E #\uFE0F 1\uFE0F\u20E3 \uD83D\uDC4B\uD83C\uDFFD ok.`,
  // 3: CJK + Hangul precomposed & decomposed Jamo + fullwidth/ambiguous punctuation
  (i) =>
    `\u201c\u6771\u4EAC\u30BF\u30EF\u30FC #${i}\u201d \u3053\u3093\u306B\u3061\u306F \uD55C\uAE00 \u1112\u1161\u11AB\u1100\u1173\u11AF \uFF21\uFF22\uFF23\uFF11\uFF12\uFF13 \u4E2D\u6587\u6D4B\u8BD5\u3002`,
  // 4: Arabic (Lam-Alef ligature) + Devanagari Indic Conjuncts (GB9c) + Greek/Cyrillic combining marks
  (i) =>
    `Text #${i}: \u0644\u0627 \u0645\u0631\u062D\u0628\u0627 \u0915\u094D\u0937\u0924\u094D\u0930\u093F\u092F \u0391\u0301\u03BB\u03C6\u03B1 \u041F\u0440\u0438\u0432\u0435\u0442 \u0438\u0306 \u05E9\u05C1\u05B8\u05DC\u05D5\u05B9\u05DD.`,
  // 5: Pure ASCII log/code line (tests zero-alloc ASCII fast path ratio)
  (i) =>
    `2026-12-30T16:00:${String(i % 60).padStart(2, "0")}Z INFO worker_${i % 8} processed_records=${1000 + i * 17} latency_ms=0.${String((i * 37) % 1000).padStart(3, "0")} status=OK`,
];

const lines = [];
for (let i = 0; i < 120; i++) {
  lines.push(templates[i % templates.length](i));
}

const payload = Buffer.from(lines.join("\n"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(`wrote ${outPath}: ${payload.length} bytes (${lines.length} multilingual lines)`);
