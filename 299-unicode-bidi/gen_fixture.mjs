#!/usr/bin/env node
// Deterministic generator for _bench/299-unicode-bidi/fixture.bin ("BID1" format).
// Zero Math.random(), zero Date/time dependencies. Produces identical SHA-256 on every run.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG
function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = makeRng(0x299b1d10);
function pick(arr) {
  return arr[Math.floor(rng() * arr.length)];
}
function randInt(lo, hi) {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

// 1. Pure LTR ASCII / Latin UI, code, logs (90 records)
const ASCII_TEMPLATES = [
  "GET /api/v2/users/1048576/profile?lang=en-US&format=json HTTP/1.1",
  "The quick brown fox jumps over the lazy dog 0123456789! [ok] (status=200)",
  "INFO [2026-12-31T14:22:09Z] worker-04: processed 1,024 paragraphs in 1.42ms",
  "fn compute_layout(width: u32, height: u32) -> Result<Rect, LayoutError>",
  "Invoice #INV-2026-88412: Subtotal $1,249.50 + Tax $112.45 = Total $1,361.95",
  "https://docs.example.org/unicode/uax9/bidirectional-algorithm#L1_L2_rules",
  "SELECT id, title, updated_at FROM documents WHERE locale = 'en_US' LIMIT 50;",
  "Pure ASCII paragraph one.\nSecond paragraph with numbers 42, 99.9%, and (notes).",
  "build/release/target/wasm32-unknown-unknown/unicode_bidi.wasm (size: 24,576 B)",
  "Configuration loaded: max_depth=125, cache_size=16384, simd=avx2, mode=strict",
];

// 2. Arabic + European/Arabic-Indic numbers + currency + separators (90 records)
const ARABIC_TEMPLATES = [
  "مرحبا بكم في عالم الحوسبة السحابية لعام 2026!",
  "السعر الإجمالي: $1,250.75 (خصم 15%) — الدفع عند الاستلام.",
  "التاريخ: 2026-12-31 الساعة 14:30 بتوقيت القاهرة، مصر.",
  "الرقم المرجعي ١٢٣٤٥٦، الرمز البريدي 11511، الهاتف +20-2-555-0199.",
  "تقرير الأداء الشهري: زيادة بنسبة 42.5% في سرعة المعالجة (v2.4.1).",
  "مراجعة الكود في الملف src/bidi/algorithm.rs السطر 408–512.",
  "العربية والانجليزية English mixed text 123-456 + 789,000 ريال.",
  "قائمة المنتجات: (1) هاتف ذكي €699، (2) حاسوب محمول €1,299.",
  "البريد الإلكتروني: support@example.com — الموقع: https://example.org/ar",
  "الأرقام الفارسية ۰۱۲۳۴۵۶۷۸۹ والأرقام العربية ٠١٢٣٤٥٦٧٨٩ معاً!",
];

// 3. Hebrew + English code/URLs/paths + BD16 paired brackets + NSM diacritics (72 records)
const HEBREW_TEMPLATES = [
  "שלום עולם! ברוכים הבאים למערכת הניהול גרסה 3.14.",
  "נתיב הקובץ: /var/log/app/2026-12-31.log (שגיאה #404) [טופל]",
  "אב(גד[&ef].)gh — בדיקת סוגריים מקוננים (N0/BD16) במערכת!",
  "הזמנה מספר 98765: סה״כ ₪450.00 כולל מע״מ (17%) בתאריך 31/12/2026.",
  "פונקציה `reorder_line(para, 0..len)` מחזירה טקסט מסודר חזותית.",
  "שָׁלוֹם עוֹלָם (עם ניקוד מלא) — 123 + 456 = 579!",
  "כתובת האתר https://example.co.il/docs/bidi?rtl=1&v=2 זמינה עכשיו.",
  "משתמשים פעילים: 12,480 {שרת ראשי: eu-west-1} [זמן תגובה: 4.2ms]",
  "בדיקת סוגריים קנוניים \u{2329}טקסט עברי\u{3009} וגם （סוגריים רחבים）.",
];

// 4. Explicit isolates (LRI/RLI/FSI/PDI) + embeddings/overrides (LRE/RLE/LRO/RLO/PDF) (54 records)
const CONTROL_TEMPLATES = [
  "Hello, \u{2068}\u{202E}world\u{202C}\u{2069}! User: \u{2068}דניאל\u{2069} (3 unread).",
  "File \u{2066}/home/user/مجلد/report.pdf\u{2069} saved by \u{2067}أحمد (Admin)\u{2069}.",
  "\u{202B}abc אבג 123\u{202C} — outer LTR with \u{2067}.-\u{2069} and \u{2066}def\u{2069}.",
  "From: \u{2068}שרה כהן\u{2069} <sara@example.org> | Subject: \u{2068}Re: تحديث النظام #42\u{2069}",
  "A אבג?\u{200F} vs \u{200E}אבג! and \u{061C}2026-01-01 \u{202D}אבג123\u{202C}.",
  "Nested: \u{2067}אב \u{2066}cd \u{202B}גה 12\u{202C} ef\u{2069} זח\u{2069} end.",
  "FSI auto: \u{2068}123\u{2068}א\u{2069}456\u{2069} + \u{2068}مرحبا 99\u{2069} + \u{2068}hello 88\u{2069}.",
  "\u{060B}\u{20CF}\u{06F9} \u{202A}A\u{202C}\u{202A}B\u{202C} \u{2067}\u{202C}\u{0590} \u{2068}\u{2069} tail.",
];

// 5. Multi-paragraph (\n, \r\n, U+2029) + trailing WS/tab L1 + SMP RTL & emoji (54 records)
const MULTIPARA_TEMPLATES = [
  "Header: Summary\nمرحبا بكم في التقرير   \nשלום לכולם!  ",
  "Line 1: Pure ASCII\r\nLine 2: אבג def   \r\nLine 3: 123-456\t789  ",
  "Paragraph A\u{2029}فقرة ثانية بالعربية 2026\u{2029}פסקה שלישית (ok)   ",
  "אבג abc \t def  \nالعربية 100$ \t 200€   ",
  "SMP Adlam \u{1E900}\u{1E901}\u{1E902} + Kharoshthi \u{10A00}\u{10A01} + Emoji 🚀🔥✨ 2026!",
  "Trailing controls: אבג \u{2067} \u{2069}   \n\u{0627}\u{0628}\u{062C}\u{0000}   ",
  "a א.\nג\n\u{0627}\u{0628}\u{062C}\nabc\n   ",
  "Arabic math \u{1EE00}\u{1EE01} + (1+2) [שלום] \u{2067}مرحبا\u{2069}   \t   ",
];

const records = [];

function addBatch(templates, count, modes, suffixPool) {
  for (let i = 0; i < count; i++) {
    let s = templates[i % templates.length];
    if (i >= templates.length) {
      // Deterministic realistic variation to prevent trivial memoization
      const tag = ` [#${(i * 17 + 3) % 997}]`;
      const extra = pick(suffixPool);
      s = s + extra + tag;
    }
    const mode = modes[i % modes.length];
    records.push({ mode, text: s });
  }
}

addBatch(ASCII_TEMPLATES, 90, [0, 0, 1, 0, 0, 2], ["", " ", " --ok", " (v2)", "\nnext line 123"]);
addBatch(ARABIC_TEMPLATES, 90, [0, 0, 1, 2, 0], ["", "   ", " (جديد)", " 2026", " — $19.99"]);
addBatch(HEBREW_TEMPLATES, 72, [0, 1, 2, 0], ["", "  ", " (בדוק)", " [1/2]", " 42%"]);
addBatch(CONTROL_TEMPLATES, 54, [0, 1, 2], ["", " \u{2068}ok\u{2069}", "   ", " \u{200F}!"]);
addBatch(MULTIPARA_TEMPLATES, 54, [0, 1, 2], ["", "\nend", "   ", "\r\n\u{05D0}\u{05D1}"]);

// Deterministic Fisher-Yates shuffle
for (let i = records.length - 1; i > 0; i--) {
  const j = randInt(0, i);
  const tmp = records[i];
  records[i] = records[j];
  records[j] = tmp;
}

// Encode binary bundle:
// Header (16B): "BID1" + count(u32 LE) + max_rec_len(u32 LE) + reserved(u32 LE = 0)
// Record: mode(u8) + rlen(u16 LE) + utf8_bytes[rlen]
const chunks = [];
let maxRecLen = 0;
let totalTextBytes = 0;
const encodedRecs = records.map(({ mode, text }) => {
  const buf = Buffer.from(text, "utf8");
  if (buf.length > 65535) throw new Error("Record too large");
  if (buf.length > maxRecLen) maxRecLen = buf.length;
  totalTextBytes += buf.length;
  const hdr = Buffer.alloc(3);
  hdr.writeUInt8(mode, 0);
  hdr.writeUInt16LE(buf.length, 1);
  return Buffer.concat([hdr, buf]);
});

const header = Buffer.alloc(16);
header.write("BID1", 0, "ascii");
header.writeUInt32LE(records.length, 4);
header.writeUInt32LE(maxRecLen, 8);
header.writeUInt32LE(0, 12);

const outBuf = Buffer.concat([header, ...encodedRecs]);
fs.writeFileSync(OUT_PATH, outBuf);

const sha256 = crypto.createHash("sha256").update(outBuf).digest("hex");
console.log(
  `Wrote ${OUT_PATH}: ${outBuf.length} bytes, ${records.length} records, max_rec_len=${maxRecLen}, total_text_bytes=${totalTextBytes}, sha256=${sha256}`
);
