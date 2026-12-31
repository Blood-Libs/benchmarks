#!/usr/bin/env node
// Deterministic fixture generator and independent RFC 5646 + UTS #35 oracle for 143-bcp47-langtag.
// Generates fixture.bin (~150-180 KiB) with:
//   Header (12 bytes): magic "BCP4" + u32 BE count_a (2500) + u32 BE count_b (2500)
//   Block A (2,500 u16 BE length-prefixed RFC 5646 tags: 85% valid, 15% invalid)
//     -> Parity target: oxilangtag 0.1.6 LanguageTag::parse_and_normalize
//   Block B (2,500 u16 BE length-prefixed UTS #35 LanguageIdentifiers: 85% valid, 15% invalid)
//     -> Parity target: unic-langid 0.9.6 LanguageIdentifier::from_bytes
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");
const COUNT_A = 2500;
const COUNT_B = 2500;

// ---------------------------------------------------------------------------
// Deterministic PRNG (SplitMix64, zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x4243503437563031n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}
function nextRange(max) {
  return nextU32() % max;
}
function pick(arr) {
  return arr[nextRange(arr.length)];
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit wrapping hash (HARNESS.md specification)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & U64_MASK)) * FNV_PRIME) & U64_MASK;
}
function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & U64_MASK;
  }
  return acc;
}
function foldStr(h, s) {
  return foldBytes(h, Buffer.from(s, "ascii"));
}

// ---------------------------------------------------------------------------
// Case Randomizer (Deterministic)
// ---------------------------------------------------------------------------
function mutateCase(s, mode) {
  if (mode === 0) return s;
  if (mode === 1) return s.toLowerCase();
  if (mode === 2) return s.toUpperCase();
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z")) {
      out += nextRange(2) === 0 ? ch.toLowerCase() : ch.toUpperCase();
    } else {
      out += ch;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Independent RFC 5646 Oracle (matches oxilangtag 0.1.6 parse_and_normalize)
// ---------------------------------------------------------------------------
const GRANDFATHERED_MAP = new Map([
  ["art-lojban", "art-lojban"],
  ["cel-gaulish", "cel-gaulish"],
  ["en-gb-oed", "en-GB-oed"],
  ["i-ami", "i-ami"],
  ["i-bnn", "i-bnn"],
  ["i-default", "i-default"],
  ["i-enochian", "i-enochian"],
  ["i-hak", "i-hak"],
  ["i-klingon", "i-klingon"],
  ["i-lux", "i-lux"],
  ["i-mingo", "i-mingo"],
  ["i-navajo", "i-navajo"],
  ["i-pwn", "i-pwn"],
  ["i-tao", "i-tao"],
  ["i-tay", "i-tay"],
  ["i-tsu", "i-tsu"],
  ["no-bok", "no-bok"],
  ["no-nyn", "no-nyn"],
  ["sgn-be-fr", "sgn-BE-FR"],
  ["sgn-be-nl", "sgn-BE-NL"],
  ["sgn-ch-de", "sgn-CH-DE"],
  ["zh-guoyu", "zh-guoyu"],
  ["zh-hakka", "zh-hakka"],
  ["zh-min", "zh-min"],
  ["zh-min-nan", "zh-min-nan"],
  ["zh-xiang", "zh-xiang"],
]);

const RE_ALPHA = /^[A-Za-z]+$/;
const RE_DIGIT = /^[0-9]+$/;
const RE_ALNUM = /^[A-Za-z0-9]+$/;

function oracleParseRfc5646(tag) {
  if (tag.length === 0) return null;
  const low = tag.toLowerCase();
  if (GRANDFATHERED_MAP.has(low)) {
    const cased = GRANDFATHERED_MAP.get(low);
    return {
      normalized: cased,
      primary_language: cased,
      script: null,
      region: null,
      variant: null,
      extension: null,
      private_use: null,
    };
  }
  if (tag.length >= 2 && (tag[0] === "x" || tag[0] === "X") && tag[1] === "-") {
    const rest = tag.slice(2);
    if (rest.length === 0) return null;
    const parts = rest.split("-");
    for (const p of parts) {
      if (p.length === 0 || p.length > 8 || !RE_ALNUM.test(p)) return null;
    }
    return {
      normalized: low,
      primary_language: low,
      script: null,
      region: null,
      variant: null,
      extension: null,
      private_use: low,
    };
  }

  const parts = tag.split("-");
  let state = "Start";
  let primary = null;
  const extlangs = [];
  let script = null;
  let region = null;
  const variants = [];
  const variantSeen = new Set();
  const extParts = [];
  const singletonSeen = new Set();
  const privParts = [];

  for (const sub of parts) {
    if (sub.length === 0 || sub.length > 8) return null;
    if (state === "Start") {
      if (sub.length < 2 || !RE_ALPHA.test(sub)) return null;
      primary = sub.toLowerCase();
      state = sub.length < 4 ? "AfterLang" : "AfterExtLang";
    } else if (state === "InPrivExpected" || state === "InPriv") {
      if (!RE_ALNUM.test(sub)) return null;
      privParts.push(sub.toLowerCase());
      state = "InPriv";
    } else if (sub.length === 1 && RE_ALNUM.test(sub)) {
      if (state === "InExtExpected") return null;
      const lo = sub.toLowerCase();
      if (lo === "x") {
        privParts.push("x");
        state = "InPrivExpected";
      } else {
        if (singletonSeen.has(lo)) return null;
        singletonSeen.add(lo);
        extParts.push(lo);
        state = "InExtExpected";
      }
    } else if (state === "InExtExpected" || state === "InExt") {
      if (!RE_ALNUM.test(sub)) return null;
      extParts.push(sub.toLowerCase());
      state = "InExt";
    } else if (state === "AfterLang" && sub.length === 3 && RE_ALPHA.test(sub)) {
      if (extlangs.length >= 3) return null;
      extlangs.push(sub.toLowerCase());
      state = "AfterLang";
    } else if (
      (state === "AfterLang" || state === "AfterExtLang") &&
      sub.length === 4 &&
      RE_ALPHA.test(sub)
    ) {
      script = sub[0].toUpperCase() + sub.slice(1).toLowerCase();
      state = "AfterScript";
    } else if (
      (state === "AfterLang" || state === "AfterExtLang" || state === "AfterScript") &&
      ((sub.length === 2 && RE_ALPHA.test(sub)) || (sub.length === 3 && RE_DIGIT.test(sub)))
    ) {
      region = sub.toUpperCase();
      state = "AfterRegion";
    } else if (
      (state === "AfterLang" ||
        state === "AfterExtLang" ||
        state === "AfterScript" ||
        state === "AfterRegion") &&
      (sub.length >= 5 || (sub.length === 4 && RE_DIGIT.test(sub[0]))) &&
      RE_ALNUM.test(sub)
    ) {
      const lo = sub.toLowerCase();
      if (variantSeen.has(lo)) return null;
      variantSeen.add(lo);
      variants.push(lo);
      state = "AfterRegion";
    } else {
      return null;
    }
  }

  if (state === "InExtExpected" || state === "InPrivExpected") return null;

  const outParts = [primary, ...extlangs];
  if (script !== null) outParts.push(script);
  if (region !== null) outParts.push(region);
  for (const v of variants) outParts.push(v);
  for (const e of extParts) outParts.push(e);
  for (const p of privParts) outParts.push(p);

  return {
    normalized: outParts.join("-"),
    primary_language: primary,
    script,
    region,
    variant: variants.length > 0 ? variants.join("-") : null,
    extension: extParts.length > 0 ? extParts.join("-") : null,
    private_use: privParts.length > 0 ? privParts.join("-") : null,
  };
}

// ---------------------------------------------------------------------------
// Independent UTS #35 Oracle (matches unic-langid 0.9.6 LanguageIdentifier::from_bytes)
// ---------------------------------------------------------------------------
function oracleParseUts35(input) {
  if (input.length === 0) return null;
  const parts = input.split(/[-_]/);
  if (parts.length === 0) return null;
  const langRaw = parts[0];
  if (langRaw.length < 2 || langRaw.length > 8 || langRaw.length === 4 || !RE_ALPHA.test(langRaw)) {
    return null;
  }
  const language = langRaw.toLowerCase();
  let script = null;
  let region = null;
  const varSet = new Set();
  let stage = 1;

  for (let i = 1; i < parts.length; i++) {
    const sub = parts[i];
    if (sub.length === 0 || sub.length > 8) return null;
    if (stage === 1 && sub.length === 4 && RE_ALPHA.test(sub)) {
      script = sub[0].toUpperCase() + sub.slice(1).toLowerCase();
      stage = 2;
    } else if (
      (stage === 1 || stage === 2) &&
      ((sub.length === 2 && RE_ALPHA.test(sub)) || (sub.length === 3 && RE_DIGIT.test(sub)))
    ) {
      region = sub.toUpperCase();
      stage = 3;
    } else if (
      (sub.length >= 5 || (sub.length === 4 && RE_DIGIT.test(sub[0]))) &&
      RE_ALNUM.test(sub)
    ) {
      varSet.add(sub.toLowerCase());
      stage = 3;
    } else {
      return null;
    }
  }

  const variants = Array.from(varSet).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (variants.length > 4) return null;
  const out = [language];
  if (script !== null) out.push(script);
  if (region !== null) out.push(region);
  for (const v of variants) out.push(v);

  return {
    language,
    script,
    region,
    variants,
    formatted: out.join("-"),
  };
}

// ---------------------------------------------------------------------------
// Corpus Builders (Block A: 2,500 RFC 5646; Block B: 2,500 UTS #35)
// ---------------------------------------------------------------------------
const LANGS_23 = [
  "pt", "en", "zh", "es", "fr", "de", "sr", "ja", "ko", "ru",
  "ar", "hi", "it", "nl", "pl", "tr", "uk", "sv", "sl", "ca",
  "el", "he", "vi", "th", "fil", "yue", "cmn", "ast", "ckb", "nan",
];
const LANGS_LONG = ["qaaab", "qlocal", "customa", "xlangtag"];
const EXTLANGS = [
  ["zh", "cmn"], ["zh", "yue"], ["zh", "gan"], ["zh", "hak"],
  ["ar", "afb"], ["ar", "arz"], ["ms", "zsm"], ["xr", "lxs"],
];
const SCRIPTS = ["Latn", "Hans", "Hant", "Cyrl", "Arab", "Jpan", "Kore", "Deva", "Grek", "Hebr", "Latg"];
const REGIONS = ["BR", "US", "GB", "CN", "TW", "HK", "DE", "CH", "AT", "FR", "CA", "RS", "ME", "JP", "KR", "IT", "ES", "PT", "419", "005", "001", "150"];
const VARIANTS = ["1996", "1901", "1994", "ekavsk", "nedis", "rozaj", "biske", "boont", "valencia", "scotland", "pinyin", "alalc97", "fonipa", "macos", "windows", "posix", "arabic"];
const U_EXTS = [
  "u-ca-gregory-nu-latn",
  "u-co-phonebk-kf-upper",
  "u-ca-japanese-hc-h23-tz-jptyo",
  "u-ca-chinese-nu-hanidec",
  "u-attr1-co-pinyin-kn-true",
  "u-cu-brl-ms-metric-fw-mon",
  "u-rg-brzzzz-va-posix",
];
const T_EXTS = [
  "t-en-m0-und",
  "t-und-latn-m0-ungegn",
  "t-ja-hira-m0-alaloc",
  "t-ru-cyrl-d0-ascii-m0-bgn",
  "t-zh-hans-s0-ascii",
];
const OTHER_EXTS = [
  "a-ext1-val2",
  "b-beta-gamma",
  "r-extended-sequence",
  "0-numext-42",
];
const PRIV_EXTS = [
  "x-private-tag",
  "x-app-v2-beta",
  "x-custom-01-a-z",
  "x-twain-1884",
  "x-aze-derbend",
];
const GRANDFATHERED_LIST = Array.from(GRANDFATHERED_MAP.keys());

const INVALID_A_TEMPLATES = [
  "",
  "f",
  "f-Latn",
  "fr-Latn-F",
  "a-value",
  "tlh-a-b-foo",
  "i-notexist",
  "abcdefghi-US",
  "zh-aaa-bbb-ccc-ddd",
  "en-US-Latn",
  "en-u",
  "en-a-b-ccc",
  "en-a-x-priv",
  "en-x",
  "x-",
  "x--foo",
  "x-foo-",
  "x-123456789",
  "ab--cd",
  "en-US-",
  "-en-US",
  "en-123-abc",
  "a1-US",
  "en_US",
  "pt_Latn_BR",
  "abcd-efg",
  "en-US-foo!",
  "de-CH-1996-bad_var",
];

const INVALID_B_TEMPLATES = [
  "",
  "a",
  "abcd",
  "abcd-US",
  "abcdefghi",
  "123-US",
  "en--US",
  "en__US",
  "en-",
  "en_",
  "-en",
  "_pt_BR",
  "en-12",
  "en-USA",
  "en-US-GB",
  "en-US-u-ca-gregory",
  "en-x-private",
  "i-klingon",
  "x-custom-tag",
  "en-US-ab",
  "en-US-abc",
  "en-US-abcdefghi",
  "en-US-bad!var",
  "en-123-456",
  "zh_Hans_12",
  "pt-BR-u-cu-brl",
];

function buildBlockATag(i) {
  // 15% invalid (375 of 2500: every i % 20 >= 17)
  if (i % 20 >= 17) {
    const raw = INVALID_A_TEMPLATES[(i + nextRange(INVALID_A_TEMPLATES.length)) % INVALID_A_TEMPLATES.length];
    return raw;
  }

  const kind = i % 17;
  const caseMode = nextRange(4);
  let tag;

  if (kind === 0) {
    // Grandfathered (cycles all 26)
    tag = GRANDFATHERED_LIST[(i / 17 | 0) % GRANDFATHERED_LIST.length];
  } else if (kind === 1) {
    // Standalone private-use
    tag = `x-${pick(["private", "custom", "internal", "vendor"])}-${pick(["tag", "v1", "007", "alpha"])}-${pick(["a", "01", "beta", "br"])}`;
  } else if (kind === 2 || kind === 3) {
    // Extlang + script + region + optional variant/u-ext
    const [p, e] = pick(EXTLANGS);
    const parts = [p, e];
    if (nextRange(3) !== 0) parts.push(pick(SCRIPTS));
    parts.push(pick(REGIONS));
    if (nextRange(2) === 0) parts.push(pick(VARIANTS));
    if (nextRange(2) === 0) parts.push(pick(U_EXTS));
    tag = parts.join("-");
  } else if (kind >= 4 && kind <= 7) {
    // Full tag with -u- Unicode extension (+ optional variant & privateuse)
    const parts = [pick(LANGS_23)];
    if (nextRange(2) === 0) parts.push(pick(SCRIPTS));
    parts.push(pick(REGIONS));
    if (nextRange(2) === 0) parts.push(pick(VARIANTS));
    parts.push(pick(U_EXTS));
    if (nextRange(3) === 0) parts.push(pick(PRIV_EXTS));
    tag = parts.join("-");
  } else if (kind === 8 || kind === 9) {
    // Transformed -t- extension (+ optional -u- extension, distinct singletons!)
    const parts = [pick(LANGS_23), pick(SCRIPTS), pick(REGIONS), pick(T_EXTS)];
    if (nextRange(2) === 0) parts.push(pick(U_EXTS));
    tag = parts.join("-");
  } else if (kind === 10 || kind === 11) {
    // Multiple distinct variants (2-3) + optional extension
    const parts = [pick(LANGS_23)];
    if (nextRange(2) === 0) parts.push(pick(SCRIPTS));
    parts.push(pick(REGIONS));
    const idx0 = nextRange(VARIANTS.length);
    const idx1 = (idx0 + 1 + nextRange(5)) % VARIANTS.length;
    const idx2 = (idx1 + 1 + nextRange(5)) % VARIANTS.length;
    parts.push(VARIANTS[idx0], VARIANTS[idx1]);
    if (nextRange(2) === 0) parts.push(VARIANTS[idx2]);
    if (nextRange(2) === 0) parts.push(pick(PRIV_EXTS));
    tag = parts.join("-");
  } else if (kind === 12 || kind === 13) {
    // Multi-extension tag (other + t/u + privateuse, all distinct singletons)
    const parts = [pick(LANGS_23), pick(SCRIPTS), pick(REGIONS), pick(OTHER_EXTS), pick(U_EXTS), pick(PRIV_EXTS)];
    tag = parts.join("-");
  } else if (kind === 14) {
    // 5..8-char primary language + script + region + variant + privateuse
    tag = [pick(LANGS_LONG), pick(SCRIPTS), pick(REGIONS), pick(VARIANTS), pick(PRIV_EXTS)].join("-");
  } else {
    // Classic BCP 47 web/HTTP tags (pt-Latn-BR, zh-Hant-HK, sr-Cyrl-RS-ekavsk, de-CH-1996, es-419)
    const parts = [pick(LANGS_23)];
    if (nextRange(3) !== 0) parts.push(pick(SCRIPTS));
    if (nextRange(4) !== 0) parts.push(pick(REGIONS));
    if (nextRange(2) === 0) parts.push(pick(VARIANTS));
    tag = parts.join("-");
  }

  return mutateCase(tag, caseMode);
}

function buildBlockBTag(i) {
  // 15% invalid (375 of 2500: every i % 20 >= 17)
  if (i % 20 >= 17) {
    return INVALID_B_TEMPLATES[(i + nextRange(INVALID_B_TEMPLATES.length)) % INVALID_B_TEMPLATES.length];
  }

  const kind = i % 17;
  const caseMode = nextRange(4);
  const sep = () => (nextRange(2) === 0 ? "-" : "_");
  const parts = [];

  if (kind === 0) {
    // und + optional script + region + variant
    parts.push("und");
    if (nextRange(2) === 0) parts.push(pick(SCRIPTS));
    if (nextRange(3) !== 0) parts.push(pick(REGIONS));
    if (nextRange(2) === 0) parts.push(pick(VARIANTS));
  } else if (kind >= 1 && kind <= 5) {
    // lang + script + region + 2-3 unsorted variants (exercises sorting!)
    parts.push(pick(LANGS_23));
    parts.push(pick(SCRIPTS));
    parts.push(pick(REGIONS));
    const idx0 = nextRange(VARIANTS.length);
    const idx1 = (idx0 + 3 + nextRange(5)) % VARIANTS.length;
    const idx2 = (idx1 + 3 + nextRange(5)) % VARIANTS.length;
    parts.push(VARIANTS[idx2], VARIANTS[idx0], VARIANTS[idx1]);
  } else if (kind >= 6 && kind <= 9) {
    // Duplicate variants mixed case (exercises dedup + sort, <= 4 distinct!)
    parts.push(pick(LANGS_23));
    if (nextRange(2) === 0) parts.push(pick(SCRIPTS));
    parts.push(pick(REGIONS));
    const idx0 = nextRange(VARIANTS.length);
    const idx1 = (idx0 + 2 + nextRange(4)) % VARIANTS.length;
    const idx2 = (idx1 + 2 + nextRange(4)) % VARIANTS.length;
    parts.push(VARIANTS[idx1], VARIANTS[idx0], VARIANTS[idx1], VARIANTS[idx2], VARIANTS[idx0]);
  } else if (kind >= 10 && kind <= 12) {
    // 5..8-char language + script + UN M.49 / ISO region + 2 variants
    parts.push(pick(LANGS_LONG), pick(SCRIPTS), pick(REGIONS));
    const idx0 = nextRange(VARIANTS.length);
    const idx1 = (idx0 + 1 + nextRange(6)) % VARIANTS.length;
    parts.push(VARIANTS[idx1], VARIANTS[idx0]);
  } else {
    // Common UTS #35 locale IDs with `-` / `_` mix
    parts.push(pick(LANGS_23));
    if (nextRange(3) !== 0) parts.push(pick(SCRIPTS));
    if (nextRange(4) !== 0) parts.push(pick(REGIONS));
    if (nextRange(2) === 0) parts.push(pick(VARIANTS));
  }

  let out = mutateCase(parts[0], caseMode);
  for (let k = 1; k < parts.length; k++) {
    out += sep() + mutateCase(parts[k], caseMode);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Emit fixture.bin + Compute Independent Oracle FNV-1a Checksum
// ---------------------------------------------------------------------------
const chunks = [];
const hdr = Buffer.allocUnsafe(12);
hdr.write("BCP4", 0, 4, "ascii");
hdr.writeUInt32BE(COUNT_A, 4);
hdr.writeUInt32BE(COUNT_B, 8);
chunks.push(hdr);

let h = FNV_OFFSET;
let validA = 0;
let invalidA = 0;
let validB = 0;
let invalidB = 0;
let bytesA = 0;
let bytesB = 0;

for (let i = 0; i < COUNT_A; i++) {
  const s = buildBlockATag(i);
  const raw = Buffer.from(s, "ascii");
  const lp = Buffer.allocUnsafe(2);
  lp.writeUInt16BE(raw.length, 0);
  chunks.push(lp, raw);
  bytesA += raw.length;

  const parsed = oracleParseRfc5646(s);
  const expectInvalid = i % 20 >= 17;
  if (expectInvalid && parsed !== null) {
    throw new Error(`Block A expected invalid at ${i}: ${s}`);
  }
  if (!expectInvalid && parsed === null) {
    throw new Error(`Block A expected valid at ${i}: ${s}`);
  }

  if (parsed !== null) {
    validA++;
    h = mix(h, 1);
    h = mix(h, parsed.normalized.length);
    h = foldStr(h, parsed.normalized);
    h = mix(h, parsed.primary_language.length);
    h = foldStr(h, parsed.primary_language);
    if (parsed.script !== null) {
      h = mix(h, 1);
      h = foldStr(h, parsed.script);
    } else {
      h = mix(h, 0);
    }
    if (parsed.region !== null) {
      h = mix(h, 1);
      h = foldStr(h, parsed.region);
    } else {
      h = mix(h, 0);
    }
    if (parsed.variant !== null) {
      h = mix(h, 1);
      h = foldStr(h, parsed.variant);
    } else {
      h = mix(h, 0);
    }
    if (parsed.extension !== null) {
      h = mix(h, 1);
      h = foldStr(h, parsed.extension);
    } else {
      h = mix(h, 0);
    }
    if (parsed.private_use !== null) {
      h = mix(h, 1);
      h = foldStr(h, parsed.private_use);
    } else {
      h = mix(h, 0);
    }
  } else {
    invalidA++;
    h = mix(h, 0);
    h = mix(h, raw.length);
  }
}

for (let i = 0; i < COUNT_B; i++) {
  const s = buildBlockBTag(i);
  const raw = Buffer.from(s, "ascii");
  const lp = Buffer.allocUnsafe(2);
  lp.writeUInt16BE(raw.length, 0);
  chunks.push(lp, raw);
  bytesB += raw.length;

  const parsed = oracleParseUts35(s);
  const expectInvalid = i % 20 >= 17;
  if (expectInvalid && parsed !== null) {
    throw new Error(`Block B expected invalid at ${i}: ${s}`);
  }
  if (!expectInvalid && parsed === null) {
    throw new Error(`Block B expected valid at ${i}: ${s}`);
  }

  if (parsed !== null) {
    validB++;
    h = mix(h, 1);
    h = mix(h, parsed.language.length);
    h = foldStr(h, parsed.language);
    if (parsed.script !== null) {
      h = mix(h, 1);
      h = foldStr(h, parsed.script);
    } else {
      h = mix(h, 0);
    }
    if (parsed.region !== null) {
      h = mix(h, 1);
      h = foldStr(h, parsed.region);
    } else {
      h = mix(h, 0);
    }
    h = mix(h, parsed.variants.length);
    for (const v of parsed.variants) {
      h = mix(h, v.length);
      h = foldStr(h, v);
    }
    h = mix(h, parsed.formatted.length);
    h = foldStr(h, parsed.formatted);
  } else {
    invalidB++;
    h = mix(h, 0);
    h = mix(h, raw.length);
  }
}

h = mix(h, validA);
h = mix(h, invalidA);
h = mix(h, validB);
h = mix(h, invalidB);

const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash("sha256").update(fixture).digest("hex");

console.log(`fixture_path=${OUT_PATH}`);
console.log(`fixture_bytes=${fixture.length}`);
console.log(`fixture_sha256=${sha256}`);
console.log(`block_a: total=${COUNT_A} valid=${validA} invalid=${invalidA} raw_bytes=${bytesA}`);
console.log(`block_b: total=${COUNT_B} valid=${validB} invalid=${invalidB} raw_bytes=${bytesB}`);
console.log(`oracle_checksum_hex=0x${h.toString(16).padStart(16, "0")}`);
console.log(`oracle_checksum_dec=${h.toString(10)}`);
