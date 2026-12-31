#!/usr/bin/env node
// Deterministic generator for 288-zxcvbn benchmark fixture ("ZXV1").
// Generates 500 realistic (password, user_inputs) records covering all 7 zxcvbn
// match patterns (dictionary, reversed dictionary, l33t, spatial across QWERTY/
// DVORAK/keypad/mac_keypad, repeat, sequence, recent_year/date, bruteforce)
// plus user_inputs, passphrases, UTF-8 multibyte inputs, and high-entropy passwords.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_COUNT = 600;

// Mulberry32 deterministic PRNG (zero Math.random, zero clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x288c_0de1);

function pick(arr) {
  return arr[rng() % arr.length];
}

// Curated vectors covering every matcher, edge case, and upstream test scenario
// (all date/year values are kept within 2010..=2044 so |year - ref_year| <= 20
// across reference years 2025..=2030, guaranteeing year-invariant parity).
const CURATED = [
  // Empty & single-char edge cases
  ['', []],
  ['a', []],
  ['1', []],
  ['!', []],
  // Top common passwords & dictionary words
  ['password', []],
  ['123456', []],
  ['password123', []],
  ['qwerty', []],
  ['dragon', []],
  ['sunshine', []],
  ['monkey', []],
  ['letmein', []],
  ['motherboard', []],
  ['TestMeNow!', []],
  ['hey<123', []],
  ['08märz2010', []],
  ['𐰊𐰂𐰄𐰀𐰁', []],
  ['Imaginative-Say-Shoulder-Dish-0', []],
  ['correcthorsebatterystaple', []],
  ['!QASW@#EDFR$%TGHY^&UJKI*(OL', []],
  ['Tr0ub4dor&3#9kL!mZ', []],
  // Reversed dictionary words
  ['drowssap', []],
  ['rehtom', []],
  ['nogard', []],
  ['enihsnus', []],
  ['yeknom', []],
  ['llabtoof', []],
  ['retupmoc', []],
  ['drowssap2022', []],
  // L33t substitutions
  ['p@ssw0rd', []],
  ['p4ssw0rd', []],
  ['4dm1n', []],
  ['m0th3r', []],
  ['dr4g0n', []],
  ['$unsh1n3', []],
  ['s3cr3t', []],
  ['h@ck3r', []],
  ['1ove7ime', []],
  ['h3110w0r1d', []],
  ['p@ssw0rd2024', []],
  ['c0mput3r!', []],
  ['b@tman2021', []],
  ['$up3rm4n', []],
  // Spatial patterns (QWERTY, DVORAK, keypad, mac_keypad)
  ['qwertyuiop', []],
  ['1qaz2wsx', []],
  ['zxcvbnm', []],
  ['6tfGHJ', []],
  ['@WSX', []],
  ['hGFd', []],
  ['/;p09876yhn', []],
  ['Xdr%', []],
  ['159-', []],
  ['*84', []],
  ['/8520', []],
  ['369', []],
  ['/963.', []],
  ['*-632.0214', []],
  ['aoEP%yIxkjq:', []],
  [';qoaOQ:Aoq;a', []],
  // Repeats (single-char, multi-char, embedded, unicode)
  ['aaaaaa', []],
  ['zzzzzzzz', []],
  ['abcabcabc', []],
  ['aabaab', []],
  ['abababab', []],
  ['y4@&&&&&u%7', []],
  ['BBB1111aaaaa@@@@@@', []],
  ['passwordpassword', []],
  ['x\u{1F431}\u{1F436}\u{1F431}\u{1F436}', []],
  ['12121212', []],
  // Sequences (ascending, descending, digits, skip deltas)
  ['abcdef', []],
  ['ABCDEF', []],
  ['987654', []],
  ['ZYXWVU', []],
  ['0369', []],
  ['97531', []],
  ['abcbabc', []],
  ['!jihg22', []],
  ['zxvt', []],
  // Recent years & calendar dates (2010..=2044 -> invariant across 2025..=2030)
  ['2024', []],
  ['2018', []],
  ['2022-05-14', []],
  ['11/20/21', []],
  ['07152019', []],
  ['12052023', []],
  ['111524', []],
  ['2020.03.18', []],
  ['05_12_20', []],
  ['2015-11-29', []],
  ['dragon2022', []],
  ['summer2024!', []],
  ['winter2019', []],
  // User inputs (usernames, emails, brands, cities, unicode)
  ['bejeebus', ['bejeebus']],
  ['bejeebus2023', ['bejeebus', 'acme']],
  ['johndoe', ['john', 'doe', 'johndoe@example.com']],
  ['AcmeCorp2024!', ['acmecorp', 'acme', 'support']],
  ['seattlecoffee', ['seattle', 'raincity']],
  ['MÜLLER', ['müller']],
  ['müller2022', ['müller', 'berlin']],
  ['k@ther1ne', ['katherine', 'kate']],
  ['enirehtak', ['katherine']],
  ['nebula-quartz-velvet-horizon', ['nebula']],
];

// Pools for deterministic synthetic generation
const WORDS_COMMON = [
  'password', 'dragon', 'shadow', 'master', 'monkey', 'sunshine', 'football',
  'baseball', 'charlie', 'michael', 'jordan', 'hunter', 'soccer', 'batman',
  'ranger', 'thomas', 'robert', 'daniel', 'jessica', 'ashley', 'joshua',
  'amanda', 'melissa', 'nicole', 'hannah', 'summer', 'winter', 'autumn',
  'spring', 'coffee', 'cookie', 'orange', 'purple', 'silver', 'golden',
  'galaxy', 'falcon', 'jaguar', 'panther', 'phoenix', 'wizard', 'knight',
  'castle', 'forest', 'island', 'mountain', 'river', 'ocean', 'thunder',
  'diamond', 'emerald', 'sapphire', 'crimson', 'velvet', 'crystal', 'harmony',
  'horizon', 'compass', 'lantern', 'harbor', 'meadow', 'canyon', 'glacier',
  'nebula', 'quartz', 'cobalt', 'copper', 'marble', 'cedar', 'willow',
];

const WORDS_UNCOMMON = [
  'albatross', 'kaleidoscope', 'labyrinth', 'archipelago', 'chrysalis',
  'zephyr', 'solstice', 'equinox', 'pendulum', 'monolith', 'tesseract',
  'algorithm', 'telemetry', 'wavelength', 'catalyst', 'obsidian', 'vermilion',
  'paradox', 'silhouette', 'cathedral', 'sanctuary', 'chronicle', 'tapestry',
  'apricot', 'cinnamon', 'cardamom', 'pistachio', 'tangerine', 'mandarin',
  'espresso', 'croissant', 'cappuccino', 'flamenco', 'crescendo', 'sonata',
];

const SPATIALS = [
  'qwerty', 'asdfgh', 'zxcvbn', '1qaz2wsx', 'qazwsx', 'qweasd', 'poiuyt',
  'lkjhgf', 'mnbvcx', '1q2w3e4r', 'zaq12wsx', '6tfGHJ', '4rfv5tgb',
  '/8520', '159-', '7410', '963.', 'aoeuid', 'htns', 'pyfgcr',
];

const SEQUENCES = [
  'abcd', 'efgh', 'wxyz', 'dcba', 'zyxw', '1234', '5678', '4321', '9876',
  '2468', '1357', '9753', 'ABCD', 'ZYXW', 'mnop', 'qrst',
];

const SEPS = ['-', '_', '.', '/', ''];
const SYMS = ['!', '@', '#', '$', '%', '&', '*', '?', '+', '='];
const YEARS_SAFE = [
  '2011', '2012', '2013', '2014', '2015', '2016', '2017', '2018',
  '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026',
  '2027', '2028', '2029', '2030',
];
const USER_POOL = [
  'alice', 'bob', 'charlie', 'diana', 'edward', 'fiona', 'george', 'helen',
  'northstar', 'cloudops', 'finledger', 'devportal', 'austin', 'denver',
  'portland', 'boston', 'chicago', 'miami', 'veritas', 'helios',
];

const L33T_MAP = { a: ['4', '@'], e: ['3'], i: ['1', '!'], o: ['0'], s: ['$', '5'], t: ['7', '+'] };

function applyL33t(word) {
  let out = '';
  for (const ch of word) {
    const subs = L33T_MAP[ch];
    if (subs && (rng() % 3) === 0) out += pick(subs);
    else out += ch;
  }
  return out;
}

function applyCap(word) {
  const mode = rng() % 4;
  if (mode === 0) return word;
  if (mode === 1) return word[0].toUpperCase() + word.slice(1);
  if (mode === 2) return word.toUpperCase();
  const idx = rng() % word.length;
  return word.slice(0, idx) + word[idx].toUpperCase() + word.slice(idx + 1);
}

// Random high-entropy string avoiding accidental distant years (19xx / 200x)
const RAND_ALPHA = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ!@#$%&*?+-=_';
const RAND_DIGITS = '23456789';

function makeRandomStrong(len) {
  let s = '';
  for (let i = 0; i < len; i++) {
    // Interleave letters/symbols with isolated digits so no 4-digit year forms
    if (i % 4 === 2) s += RAND_DIGITS[rng() % RAND_DIGITS.length];
    else s += RAND_ALPHA[rng() % RAND_ALPHA.length];
  }
  return s;
}

function makeSafeDate() {
  const y = YEARS_SAFE[rng() % YEARS_SAFE.length];
  const m = String(1 + (rng() % 12)).padStart(2, '0');
  const d = String(1 + (rng() % 28)).padStart(2, '0');
  const sep = pick(['-', '/', '.', '_', '']);
  const fmt = rng() % 3;
  if (fmt === 0) return `${y}${sep}${m}${sep}${d}`;
  if (fmt === 1) return `${m}${sep}${d}${sep}${y}`;
  return `${d}${sep}${m}${sep}${y.slice(2)}`; // 2-digit year 11..30 -> 2011..2030
}

function genSynthetic(idx) {
  const cat = idx % 10;
  if (cat === 0) {
    // Dictionary word + optional capitalization + safe year or symbol
    const w = applyCap(pick(WORDS_COMMON));
    const tail = (rng() % 2 === 0) ? pick(YEARS_SAFE) : pick(SYMS) + String(10 + (rng() % 35));
    return [w + tail, []];
  }
  if (cat === 1) {
    // L33t word + suffix
    const w = applyL33t(pick(WORDS_COMMON));
    const suf = (rng() % 2 === 0) ? pick(SYMS) : String(10 + (rng() % 35));
    return [w + suf, []];
  }
  if (cat === 2) {
    // Reversed word + optional word/symbol
    const w = [...pick(WORDS_COMMON)].reverse().join('');
    const tail = (rng() % 2 === 0) ? '' : pick(SYMS) + pick(YEARS_SAFE);
    return [w + tail, []];
  }
  if (cat === 3) {
    // Spatial pattern + optional word/digit
    const sp = pick(SPATIALS);
    const tail = (rng() % 2 === 0) ? '' : pick(SYMS) + pick(WORDS_COMMON).slice(0, 4);
    return [sp + tail, []];
  }
  if (cat === 4) {
    // Repeat pattern (word or short token repeated 2..4 times)
    const base = (rng() % 2 === 0) ? pick(WORDS_COMMON).slice(0, 4 + (rng() % 4)) : pick(['ab', 'xyz', 'q1', 'k9', '7a', 'm#']);
    const reps = 2 + (rng() % 3);
    return [base.repeat(reps), []];
  }
  if (cat === 5) {
    // Sequence + word/symbol
    const seq = pick(SEQUENCES);
    const w = applyCap(pick(WORDS_COMMON));
    return [(rng() % 2 === 0) ? (w + seq) : (seq + pick(SYMS) + w), []];
  }
  if (cat === 6) {
    // Date + word
    const dt = makeSafeDate();
    const w = applyCap(pick(WORDS_COMMON));
    return [(rng() % 2 === 0) ? (w + dt) : (dt + pick(SYMS) + w), []];
  }
  if (cat === 7) {
    // User inputs present in password (plain, l33t, or reversed) with realistic account context
    const u1 = pick(USER_POOL);
    const u2 = pick(USER_POOL);
    const u3 = pick(USER_POOL);
    const u4 = `${u1}.${u2}@example.org`;
    const variant = rng() % 3;
    let core = u1;
    if (variant === 1) core = applyL33t(u1);
    else if (variant === 2) core = [...u1].reverse().join('');
    const pw = applyCap(core) + pick(SEPS) + pick(YEARS_SAFE);
    return [pw, [u1, u2, u3, u4]];
  }
  if (cat === 8) {
    // Multi-word passphrase (3..4 words)
    const sep = pick(['-', '_', '.', ' ', '']);
    const w1 = applyCap(pick(WORDS_UNCOMMON));
    const w2 = applyCap(pick(WORDS_COMMON));
    const w3 = applyCap(pick(WORDS_UNCOMMON));
    const w4 = (rng() % 2 === 0) ? (sep + pick(WORDS_COMMON)) : '';
    return [`${w1}${sep}${w2}${sep}${w3}${w4}`, []];
  }
  // High-entropy random password (10..26 chars)
  const len = 10 + (rng() % 17);
  return [makeRandomStrong(len), []];
}

const records = [];
for (const rec of CURATED) records.push(rec);
let synthIdx = 0;
while (records.length < TOTAL_COUNT) {
  records.push(genSynthetic(synthIdx++));
}

// Deterministic Fisher-Yates shuffle
for (let i = records.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  const tmp = records[i];
  records[i] = records[j];
  records[j] = tmp;
}

// Encode binary format "ZXV1"
const chunks = [];
const hdr = Buffer.alloc(16);
hdr.write('ZXV1', 0, 'ascii');
hdr.writeUInt32LE(records.length, 4);
hdr.writeUInt32LE(0, 8);
hdr.writeUInt32LE(0, 12);
chunks.push(hdr);

for (const [pw, uis] of records) {
  const pwBytes = Buffer.from(pw, 'utf8');
  if (pwBytes.length > 255) throw new Error(`Password byte length > 255: ${pw}`);
  if (uis.length > 255) throw new Error(`User inputs count > 255`);
  chunks.push(Buffer.from([pwBytes.length]));
  chunks.push(pwBytes);
  chunks.push(Buffer.from([uis.length]));
  for (const u of uis) {
    const uBytes = Buffer.from(u, 'utf8');
    if (uBytes.length > 255) throw new Error(`User input byte length > 255: ${u}`);
    chunks.push(Buffer.from([uBytes.length]));
    chunks.push(uBytes);
  }
}

const outBuf = Buffer.concat(chunks);
writeFileSync(OUT_PATH, outBuf);
const sha256 = createHash('sha256').update(outBuf).digest('hex');
console.log(`Wrote ${OUT_PATH}: ${outBuf.length} bytes (${records.length} records), sha256=${sha256}`);
