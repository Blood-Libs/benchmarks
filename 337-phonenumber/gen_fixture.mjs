#!/usr/bin/env node
// Deterministic fixture generator for benchmark `337-phonenumber`.
// Generates `_bench/337-phonenumber/fixture.bin` (Mulberry32 seed 0x33709033,
// zero timestamps, zero Math.random()).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.join(__dirname, "fixture.bin");

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x33709033);
const pick = (arr) => arr[rng() % arr.length];
const randDigits = (n) => {
  let s = "";
  for (let i = 0; i < n; i++) s += String(rng() % 10);
  return s;
};
const randNonZero = () => String(1 + (rng() % 9));
const rand29 = () => String(2 + (rng() % 8));

// Realistic international CRM / telecom phone number templates across 25+ major countries,
// mixing E.164, National, International, IDD, RFC 3966 `tel:`, extensions, vanity numbers,
// Italian leading zeros, Brazilian carrier selection codes, and parseable-but-invalid numbers.
const VALID_GENERATORS = [
  // 0. US E.164
  () => ["", `+1${pick(["201","212","310","415","650","702","800","917"])}${rand29()}${randDigits(6)}`],
  // 1. US National parens + dashes
  () => ["US", `(${pick(["201","212","415","650","305","512"])}) ${rand29()}${randDigits(2)}-${randDigits(4)}`],
  // 2. US National with extension
  () => ["US", `${pick(["650","415","212"])} ${rand29()}${randDigits(2)} ${randDigits(4)} ext. ${100 + (rng() % 8900)}`],
  // 3. US Vanity toll-free
  () => ["US", `1-800-${pick(["FLOWERS","CALLNOW","SUPPORT","DELIVER","GOOGLER","BOOKING"])}`],
  // 4. US RFC 3966 with ext
  () => ["", `tel:+1-${pick(["650","415","800"])}-${rand29()}${randDigits(2)}-${randDigits(4)};ext=${10 + (rng() % 980)}`],
  // 5. CA International
  () => ["", `+1 ${pick(["416","613","604","514"])}-${rand29()}${randDigits(2)}-${randDigits(4)}`],
  // 6. BR Mobile National
  () => ["BR", `(${pick(["11","21","31","41","51","61","71","81","85"])}) 9${pick(["8","9","7","6"])}${randDigits(3)}-${randDigits(4)}`],
  // 7. BR Mobile E.164
  () => ["", `+55${pick(["11","21","31","41","61"])}9${pick(["8","9","7"])}${randDigits(7)}`],
  // 8. BR Mobile with carrier selection code (012 / 015 / 021 / 031)
  () => ["BR", `0${pick(["12","15","21","31"])} ${pick(["11","21","31"])} 9${pick(["8","9"])}${randDigits(3)}-${randDigits(4)}`],
  // 9. BR RFC 3966 with ext
  () => ["", `tel:+55-${pick(["11","21","31"])}-9${pick(["8","9"])}${randDigits(3)}-${randDigits(4)};ext=${100 + (rng() % 899)}`],
  // 10. GB London Fixed National
  () => ["GB", `020 ${pick(["7","8"])}${randDigits(3)} ${randDigits(4)}`],
  // 11. GB Mobile International + ext
  () => ["", `+44 7${pick(["7","8","9"])}${randDigits(2)} ${randDigits(6)} x${10 + (rng() % 89)}`],
  // 12. DE Fixed National with slash
  () => ["DE", `0${pick(["30","40","69","89"])}/${randNonZero()}${randDigits(6)}`],
  // 13. DE Mobile International
  () => ["", `+49 1${pick(["51","60","70","71","76"])} ${randDigits(7)}`],
  // 14. FR Mobile with redundant leading 0 after +33
  () => ["", `+3306${randDigits(8)}`],
  // 15. FR National spaced
  () => ["FR", `0${pick(["1","6","7"])} ${randDigits(2)} ${randDigits(2)} ${randDigits(2)} ${randDigits(2)}`],
  // 16. IT Fixed-line preserving Italian leading zero!
  () => ["IT", `+39 0${pick(["2","6"])} ${randNonZero()}${randDigits(7)}`],
  // 17. IT RFC 3966 with Italian leading zero & ext
  () => ["", `tel:+39-02-${randNonZero()}${randDigits(3)}-${randDigits(4)};ext=${1 + (rng() % 99)}`],
  // 18. JP Tokyo Fixed National
  () => ["JP", `03-${rand29()}${randDigits(3)}-${randDigits(4)}`],
  // 19. JP Mobile International
  () => ["", `+81 ${pick(["70","80","90"])}-${rand29()}${randDigits(3)}-${randDigits(4)}`],
  // 20. AU Mobile National
  () => ["AU", `04${randDigits(2)} ${randDigits(3)} ${randDigits(3)}`],
  // 21. ES Mobile International
  () => ["", `+34 6${randDigits(2)} ${randDigits(3)} ${randDigits(3)}`],
  // 22. PT Mobile International
  () => ["", `+351 9${pick(["1","2","3","6"])}${randDigits(7)}`],
  // 23. MX Mexico City National
  () => ["MX", `55 ${rand29()}${randDigits(3)} ${randDigits(4)}`],
  // 24. AR Buenos Aires Mobile International
  () => ["", `+54 9 11 ${rand29()}${randDigits(3)}-${randDigits(4)}`],
  // 25. IN Mobile International
  () => ["", `+91 ${pick(["7","8","9"])}${randDigits(4)} ${randDigits(5)}`],
  // 26. CN Mobile International
  () => ["", `+86 1${pick(["38","39","58","86"])} ${randDigits(4)} ${randDigits(4)}`],
  // 27. SG Mobile International
  () => ["", `+65 ${pick(["81","91","96"])}${randDigits(2)} ${randDigits(4)}`],
  // 28. KR Mobile International
  () => ["", `+82 10-${rand29()}${randDigits(3)}-${randDigits(4)}`],
  // 29. NL / CH / SE / NO / PL / BE / IE / ZA / HK / TW
  () => pick([
    ["", `+31 6 ${randNonZero()}${randDigits(7)}`],
    ["", `+41 44 ${rand29()}${randDigits(2)} ${randDigits(2)} ${randDigits(2)}`],
    ["", `+46 70 ${randNonZero()}${randDigits(2)} ${randDigits(2)} ${randDigits(2)}`],
    ["", `+47 4${randDigits(2)} ${randDigits(2)} ${randDigits(3)}`],
    ["", `+48 5${pick(["0","1"])}${randDigits(1)} ${randDigits(3)} ${randDigits(3)}`],
    ["", `+32 47${randDigits(1)} ${randDigits(2)} ${randDigits(2)} ${randDigits(2)}`],
    ["", `+353 85 ${randDigits(3)} ${randDigits(4)}`],
    ["", `+27 71 ${randDigits(3)} ${randDigits(4)}`],
    ["", `+852 5${randDigits(3)} ${randDigits(4)}`],
    ["", `+886 912 ${randDigits(3)} ${randDigits(3)}`],
  ]),
  // 30. NZ IDD from US (`011 64 ...`) and RFC 3966 `phone-context=+64`
  () => pick([
    ["US", `011 64 21 ${randDigits(6)}`],
    ["NZ", `tel:03-331-${randDigits(4)};phone-context=+64`],
    ["DE", `00 55 11 9${pick(["8","9"])}${randDigits(3)}-${randDigits(4)}`],
  ]),
  // 31. Non-geographical +800 toll-free & parseable-but-invalid numbers (exercises is_valid() == false!)
  () => pick([
    ["", `+800 ${randDigits(4)} ${randDigits(4)}`],
    ["", `+1 ${rand29()}${randDigits(6)}`],
    ["", `+44 791234567`],
    ["", `+49 1234`],
    ["", `+800 123456789`],
    ["", `+64 3316005`],
  ]),
];

const MALFORMED_POOL = [
  ["", ""],
  ["US", ""],
  ["", "not a phone number"],
  ["US", "someletters1110@gmail.com"],
  ["", "6502530000"],
  ["", "+999 1234 5678"],
  ["", "+000 12345678"],
  ["", "+44 1"],
  ["", "+12"],
  ["US", "1"],
  ["US", "1+1+1"],
  ["US", "80+0"],
  ["US", "8-PIZZA"],
  ["DE", "12. March"],
  ["", "+1 234567890123456789"],
  ["BR", "+55 11 987654321012345678"],
  ["", " 2 22#:"],
  ["", ".;phone-context="],
  ["", "+dwPAA;phone-context=AA"],
  ["", "tel:;phone-context=+"],
  ["US", "tel:+;phone-context="],
  ["", "+;phone-context=é"],
  ["", "+\u{1F4A9};phone-context=\u{1F4A9}"],
  ["", "Num-...."],
];

const OK_COUNT = 800;
const ERR_COUNT = 200;

const chunks = [];
const header = Buffer.alloc(16);
header.write("PN37", 0, 4, "ascii");
header.writeUInt32LE(OK_COUNT, 4);
header.writeUInt32LE(ERR_COUNT, 8);
header.writeUInt32LE(0, 12);
chunks.push(header);

function pushRecord(iso, text) {
  const tb = Buffer.from(text, "utf8");
  const rec = Buffer.alloc(4 + tb.length);
  if (iso.length === 2) {
    rec[0] = iso.charCodeAt(0);
    rec[1] = iso.charCodeAt(1);
  } else {
    rec[0] = 0;
    rec[1] = 0;
  }
  rec.writeUInt16LE(tb.length, 2);
  tb.copy(rec, 4);
  chunks.push(rec);
}

for (let i = 0; i < OK_COUNT; i++) {
  const gen = VALID_GENERATORS[i % VALID_GENERATORS.length];
  const [iso, text] = gen();
  pushRecord(iso, text);
}

for (let i = 0; i < ERR_COUNT; i++) {
  const [iso, text] = MALFORMED_POOL[i % MALFORMED_POOL.length];
  pushRecord(iso, text);
}

const out = Buffer.concat(chunks);
fs.writeFileSync(outPath, out);
const sha = crypto.createHash("sha256").update(out).digest("hex");
console.log(`wrote ${outPath} (${out.length} bytes, ok=${OK_COUNT}, err=${ERR_COUNT}) sha256=${sha}`);
