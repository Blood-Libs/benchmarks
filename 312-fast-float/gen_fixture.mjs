#!/usr/bin/env node
// Deterministic fixture generator & exact arbitrary-precision IEEE-754 BigInt oracle
// for `_bench/312-fast-float` (Blood `fast_float` vs Rust `fast-float2 0.2.4`).
// Zero Math.random(), zero timestamps -> 100% byte-identical across runs.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Fixed-seed Mulberry32 PRNG
function makeRng(seed) {
  let a = seed >>> 0;
  return function nextU32() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function canonicalF64Bits(b) {
  const mag = b & 0x7fffffffffffffffn;
  return mag > 0x7ff0000000000000n ? 0x7ff8000000000000n : b;
}

function canonicalF32Bits(b) {
  const mag = b & 0x7fffffffn;
  return mag > 0x7f800000n ? 0x7fc00000n : b;
}

// Exact arbitrary-precision decimal-to-IEEE-754 round-to-nearest-even oracle matching
// `fast-float2 0.2.4` grammar (`parse_partial` + `parse`) bit-for-bit!
function parsePartialGrammar(str) {
  const n = str.length;
  if (n === 0) return null;
  let pos = 0;
  let neg = false;
  if (str[0] === "-") {
    neg = true;
    pos = 1;
    if (pos >= n) return null;
  } else if (str[0] === "+") {
    pos = 1;
    if (pos >= n) return null;
  }

  const intStart = pos;
  while (pos < n && str.charCodeAt(pos) >= 48 && str.charCodeAt(pos) <= 57) pos++;
  const intPart = str.slice(intStart, pos);

  let sawDot = false;
  let fracPart = "";
  if (pos < n && str[pos] === ".") {
    sawDot = true;
    pos++;
    const fracStart = pos;
    while (pos < n && str.charCodeAt(pos) >= 48 && str.charCodeAt(pos) <= 57) pos++;
    fracPart = str.slice(fracStart, pos);
  }

  if (intPart.length + fracPart.length === 0) {
    if (sawDot) return null;
    // Check inf / infinity / nan (matching fast-float2 0.2.4 exact case-insensitive rules)
    const rest = str.slice(pos).toLowerCase();
    if (rest.startsWith("nan")) {
      return { kind: "nan", neg, consumed: pos + 3 };
    }
    if (rest.startsWith("infinity")) {
      return { kind: "inf", neg, consumed: pos + 8 };
    }
    if (rest.startsWith("inf")) {
      return { kind: "inf", neg, consumed: pos + 3 };
    }
    return null;
  }

  let expVal = 0;
  if (pos < n && (str[pos] === "e" || str[pos] === "E")) {
    const expSave = pos;
    pos++;
    let expNeg = false;
    if (pos < n && (str[pos] === "-" || str[pos] === "+")) {
      expNeg = str[pos] === "-";
      pos++;
    }
    if (pos < n && str.charCodeAt(pos) >= 48 && str.charCodeAt(pos) <= 57) {
      let acc = 0;
      while (pos < n && str.charCodeAt(pos) >= 48 && str.charCodeAt(pos) <= 57) {
        if (acc < 0x10000) acc = acc * 10 + (str.charCodeAt(pos) - 48);
        pos++;
      }
      expVal = expNeg ? -acc : acc;
    } else {
      pos = expSave;
    }
  }

  return { kind: "num", neg, intPart, fracPart, expVal, consumed: pos };
}

function cmpPow2(num, den, k) {
  if (k >= 0) {
    const rhs = den << BigInt(k);
    return num < rhs ? -1 : num > rhs ? 1 : 0;
  }
  const lhs = num << BigInt(-k);
  return lhs < den ? -1 : lhs > den ? 1 : 0;
}

function parsedToIeeeBits(parsed, expBits, mantBits) {
  const infBits = ((1n << BigInt(expBits)) - 1n) << BigInt(mantBits);
  const signBit = parsed.neg ? 1n << BigInt(expBits + mantBits) : 0n;
  if (parsed.kind === "inf") return signBit | infBits;
  if (parsed.kind === "nan") return signBit | infBits | (1n << BigInt(mantBits - 1));

  const digitsRaw = (parsed.intPart + parsed.fracPart).replace(/^0+/, "");
  if (digitsRaw.length === 0) return signBit;

  const trimmed = digitsRaw.replace(/0+$/, "");
  const exp10 = parsed.expVal - parsed.fracPart.length + (digitsRaw.length - trimmed.length);

  const maxExp = (1 << (expBits - 1)) - 1;
  const minSubExp = 1 - maxExp - mantBits;
  const approxLog10 = trimmed.length - 1 + exp10;
  if (approxLog10 > maxExp * 0.31 + 5) return signBit | infBits;
  if (approxLog10 < minSubExp * 0.30 - 5) return signBit;

  const D = BigInt(trimmed);
  let num, den;
  if (exp10 >= 0) {
    num = D * (10n ** BigInt(exp10));
    den = 1n;
  } else {
    num = D;
    den = 10n ** BigInt(-exp10);
  }

  let e = num.toString(2).length - den.toString(2).length;
  while (cmpPow2(num, den, e) < 0) e--;
  while (cmpPow2(num, den, e + 1) >= 0) e++;

  const minNormExp = 1 - maxExp;
  let shift, biasedExp;
  if (e >= minNormExp) {
    shift = mantBits - e;
    biasedExp = e + maxExp;
  } else {
    shift = -minSubExp;
    biasedExp = 0;
  }

  let sNum, sDen;
  if (shift >= 0) {
    sNum = num << BigInt(shift);
    sDen = den;
  } else {
    sNum = num;
    sDen = den << BigInt(-shift);
  }
  let q = sNum / sDen;
  const r = sNum % sDen;
  const twoR = r * 2n;
  if (twoR > sDen || (twoR === sDen && (q & 1n) === 1n)) {
    q += 1n;
  }

  if (biasedExp === 0) {
    if (q >= (1n << BigInt(mantBits))) {
      biasedExp = 1;
      q -= 1n << BigInt(mantBits);
    }
  } else {
    if (q >= (1n << BigInt(mantBits + 1))) {
      q >>= 1n;
      biasedExp += 1;
    }
    if (biasedExp >= (1 << expBits) - 1) {
      return signBit | infBits;
    }
    q -= 1n << BigInt(mantBits);
  }
  return signBit | (BigInt(biasedExp) << BigInt(mantBits)) | q;
}

// Build deterministic 16,000-record corpus
const rng = makeRng(0x312f10a7);
const records = [];

function randInt(max) {
  return rng() % max;
}

function randDigits(len) {
  let s = "";
  for (let i = 0; i < len; i++) s += String(randInt(10));
  return s;
}

function randNonZeroDigit() {
  return String(1 + randInt(9));
}

// 1. Short integers & financial decimals (4,480 records -> Clinger fast path + SWAR)
const curatedShort = [
  "0", "-0", "+0", "0.0", "-0.0", "+0.0", "0.", ".0", ".5", "-.25",
  "1", "-1", "+1", "42", "-123456", "19.99", "-0.0025", "100.00",
  "9007199254740992", "9007199254740993.0", "16777216", "16777217",
  "0.1", "0.2", "0.3", "0.125", "12345678.12345678", "-98765432.87654321",
];
for (const s of curatedShort) records.push(s);
while (records.length < 4480) {
  const neg = randInt(2) === 1 ? "-" : (randInt(16) === 0 ? "+" : "");
  const kind = randInt(4);
  if (kind === 0) {
    records.push(neg + randNonZeroDigit() + randDigits(randInt(8)));
  } else if (kind === 1) {
    records.push(neg + randNonZeroDigit() + randDigits(randInt(5)) + "." + randDigits(2));
  } else if (kind === 2) {
    records.push(neg + randDigits(1 + randInt(4)) + "." + randDigits(8 + randInt(4)));
  } else {
    records.push(neg + "0." + randDigits(1 + randInt(10)));
  }
}

// 2. 15-17 digit scientific & high-precision floats across e-308..e+308 (5,120 records -> SWAR + Eisel-Lemire)
const curatedSci = [
  "3.141592653589793", "-2.718281828459045", "1.4142135623730951",
  "6.02214076e23", "1.602176634e-19", "6.62607015e-34",
  "1.1920928955078125e-07", "1.00000006e+09", "1.2345e30", "1.2345e15",
  "-92666518056446206563E3", "-42823146028335318693e-128", "90054602635948575728E72",
  "1090544144181609348835077142190", "-2402844368454405395.2", "2402844368454405395.2",
];
for (const s of curatedSci) records.push(s);
while (records.length < 4480 + 5120) {
  const neg = randInt(2) === 1 ? "-" : "";
  const fracLen = 14 + randInt(4); // 14..17 digits (hits 1-2 SWAR 8-digit chunks!)
  const eChar = randInt(4) === 0 ? "E" : "e";
  const exp = randInt(615) - 307; // -307..+307
  const expSign = exp >= 0 && randInt(3) === 0 ? "+" : "";
  records.push(neg + randNonZeroDigit() + "." + randDigits(fracLen) + eChar + expSign + exp);
}

// 3. Disguised Clinger fast path, subnormals, overflow, underflow, boundaries (1,920 records)
const curatedEdge = [
  "1e23", "9e37", "-42e35", "9007199254740992e22", "9007199254740992e-22",
  "9007199254740992e23", "16777216e10", "16777216e-10", "1e11", "1e17", "-16e16",
  "5e-324", "3e-324", "2e-324", "-5e-324", "4.9406564584124653e-324", "4.9406564584124654e-324",
  "2.2250738585072009e-308", "2.225073858507201e-308", "2.2250738585072013e-308", "2.2250738585072014e-308",
  "1.7976931348623157e308", "1.7976931348623158e308", "1.797693134862315700000000000000001e308",
  "1.8e308", "-1.9e308", "2e3000", "2e30000000000000000", "-1e-400",
  "0e9999999999999999999999999999", "-0e9999999999999999999999999999",
  "1.4012984643e-45", "1.1754942107e-38", "1.1754943508e-38", "1.1754943508e-45",
  "7.0064923216240854e-46", "7.0060e-46", "3.4028234664e38", "3.4028234665e38",
  "3.4028234666e38", "3.5028234666e38", "0000000000000000000000000123456789012345678",
];
for (const s of curatedEdge) records.push(s);
while (records.length < 4480 + 5120 + 1920) {
  const mode = randInt(5);
  const neg = randInt(2) === 1 ? "-" : "";
  if (mode === 0) {
    // Disguised f64/f32 fast path
    const exp = 11 + randInt(27);
    records.push(neg + randNonZeroDigit() + randDigits(randInt(4)) + "e" + exp);
  } else if (mode === 1) {
    // f64 subnormals e-308..e-324
    const exp = -308 - randInt(17);
    records.push(neg + randNonZeroDigit() + "." + randDigits(12 + randInt(5)) + "e" + exp);
  } else if (mode === 2) {
    // f32 subnormals e-38..e-46
    const exp = -38 - randInt(9);
    records.push(neg + randNonZeroDigit() + "." + randDigits(8 + randInt(5)) + "e" + exp);
  } else if (mode === 3) {
    // Overflow/underflow
    const exp = randInt(2) === 0 ? (309 + randInt(500)) : (-326 - randInt(500));
    records.push(neg + randNonZeroDigit() + "." + randDigits(6) + "e" + exp);
  } else {
    // Leading zeros > 19 total digits
    records.push(neg + "0." + "0".repeat(18 + randInt(10)) + randNonZeroDigit() + randDigits(10));
  }
}

// 4. f32 double-rounding hazards & exact halfway binary fractions (640 records)
const doubleRoundPool = [
  "7.038531e-26", "-7.038531e-26", "7.5464513301849365", "1.1877630352973938",
  "0.30531780421733856", "0.21791061013936996", "0.09289376810193062",
  "0.012114629615098238", "0.004221370676532388", "0.0015924838953651488",
  "0.00036393293703440577", "1.1754947011469036e-38", "8388614.5",
  "4503599627370496.5", "4503599627475352.5", "4503599627475353.5",
  "2251799813685248.25", "1125899906842624.125", "1125899906842901.875",
  "2251799813685803.75", "4503599627370497.5", "45035996.273704995",
  "45035996.273704985", "16252921.5", "5322519.25", "3900245.875",
  "1510988.3125", "782262.28125", "328381.484375", "16407.9462890625",
];
for (let i = 0; i < 640; i++) {
  records.push(doubleRoundPool[i % doubleRoundPool.length]);
}

// 5. Exact halfway tie-breaking & 700+ digit fallback torture inputs (160 records)
const exact_2_m1075 = (5n ** 1075n).toString();
const exact_3_m1075 = (3n * (5n ** 1075n)).toString();
const exact_f32_m150 = (5n ** 150n).toString();
const f1 = "1.1754941406275178592461758986628081843312458647327962400313859427181746759860647699724722770042717456817626953125";
const torturePool = [
  exact_2_m1075[0] + "." + exact_2_m1075.slice(1) + "e-324",
  exact_2_m1075[0] + "." + exact_2_m1075.slice(1) + "1e-324",
  exact_3_m1075[0] + "." + exact_3_m1075.slice(1) + "e-324",
  exact_f32_m150[0] + "." + exact_f32_m150.slice(1) + "e-46",
  exact_f32_m150[0] + "." + exact_f32_m150.slice(1) + "1e-46",
  f1 + "e-38",
  f1 + "0".repeat(200) + "e-38",
  "2.22507385850720212418870147920222032907240528279439037814303133837435107319244194686754406432563881851382188218502438069999947733013005649884107791928741341929297200970481951993067993290969042784064731682041565926728632933630474670123316852983422152744517260835859654566319282835244787787799894310779783833699159288594555213714181128458251145584319223079897504395086859412457230891738946169368372321191373658977977723286698840356390251044443035457396733706583981055420456693824658413747607155981176573877626747665912387199931904006317334709003012790188175203447190250028061277777916798391090578584006464715943810511489154282775041174682194133952466682503431306181587829379004205392375072083366693241580002758391118854188641513168478436313080237596295773983001708984375e-308",
  "1.00000000000000188558920870223463870174566020691753515394643550663070558368373221972569761144603605635692374830246134201063722058e-309",
  "3.1415926535897932384626433832795028841971693993751058209749445923078164062862089986280348253421170679",
  "1.0000000000000006661338147750939242541790008544921875",
  "9007199254740993.0" + "0".repeat(80),
  "10000000000000000000000000000001000000000000",
  "10000000000000000000000000000000000000000001",
  "4.7019774032891500318749461488889827112746622270883500860350068251e-38",
  "2.3509887016445750159374730744444913556373311135441750430175034126e-38",
];
for (let i = 0; i < 160; i++) {
  records.push(torturePool[i % torturePool.length]);
}

// 6. Special values +/-inf, +/-infinity, +/-NaN (480 records; NaN canonicalized on both sides!)
const specialPool = [
  "inf", "INF", "InF", "+inf", "+INF", "-inf", "-INF",
  "infinity", "INFINITY", "InFiNiTy", "+infinity", "-infinity", "-INFINITY",
  "nan", "NaN", "NAN", "+nan", "+NaN", "-nan", "-NaN",
];
for (let i = 0; i < 480; i++) {
  records.push(specialPool[i % specialPool.length]);
}

// 7. Partial parse tokens with trailing delimiters (1,920 records)
const partialDelims = [",", ";", " ", "px", "ms", "foo", "a", "e", "e+", "e-", "E+x", ".5", "]", "}", "\t"];
const curatedPartial = [
  "1a", "-2e-1x", "2e2.", "2ea", "2e+", "2e-", "1.2.3", ".5xyz",
  "infinit", "-infinit", "infinity,1", "nan(123)", "-nan;end", "0x1.5p3",
  "0.00000000000000000000..",
];
for (const s of curatedPartial) records.push(s);
while (records.length < 4480 + 5120 + 1920 + 640 + 160 + 480 + 1920) {
  const neg = randInt(2) === 1 ? "-" : "";
  const delim = partialDelims[randInt(partialDelims.length)];
  const body = randInt(2) === 0
    ? neg + randNonZeroDigit() + "." + randDigits(4 + randInt(10))
    : neg + randNonZeroDigit() + "." + randDigits(6) + "e" + (randInt(40) - 20);
  records.push(body + delim);
}

// 8. Pure invalid strings rejected by both full and partial parsers (1,280 records)
const invalidPool = [
  "", " ", "\t", " 1.0", ".", "+.", "-.", ".e1", "+", "-", "x", "abc",
  "a123", "e1", "E-5", "in", "na", "++1.0", "--1.0", "+-0", "-+0",
  "null", "true", "false", "N/A", "inf_no", "nan_no", // wait: inf_no/nan_no succeed in partial! exclude them!
].filter(s => parsePartialGrammar(s) === null);
for (let i = 0; i < 1280; i++) {
  records.push(invalidPool[i % invalidPool.length]);
}

if (records.length !== 16000) {
  throw new Error(`Expected 16000 records, got ${records.length}`);
}

// Deterministic Fisher-Yates shuffle
for (let i = records.length - 1; i > 0; i--) {
  const j = randInt(i + 1);
  const tmp = records[i];
  records[i] = records[j];
  records[j] = tmp;
}

// Compute exact BigInt IEEE-754 oracle checksum (and cross-check finite f64 against V8 Number())
let h = FNV_OFFSET;
let okF64 = 0;
let okPartial = 0;
const dv = new DataView(new ArrayBuffer(8));

for (let idx = 0; idx < records.length; idx++) {
  const s = records[idx];
  const parsed = parsePartialGrammar(s);

  // 1. parse_f64
  if (parsed !== null && parsed.consumed === s.length) {
    okF64++;
    const bits64 = canonicalF64Bits(parsedToIeeeBits(parsed, 11, 52));
    // Cross-check numeric f64 against JS Number() oracle!
    if (parsed.kind === "num") {
      dv.setFloat64(0, Number(s), false);
      const jsBits = canonicalF64Bits(dv.getBigUint64(0, false));
      if (bits64 !== jsBits) {
        throw new Error(`Oracle vs V8 mismatch on "${s}": exact=0x${bits64.toString(16)} vs v8=0x${jsBits.toString(16)}`);
      }
    }
    h = mix(mix(h, 1n), bits64);
  } else {
    h = mix(h, 0n);
  }

  // 2. parse_f32
  if (parsed !== null && parsed.consumed === s.length) {
    const bits32 = canonicalF32Bits(parsedToIeeeBits(parsed, 8, 23));
    h = mix(mix(h, 2n), bits32);
  } else {
    h = mix(h, 0n);
  }

  // 3. parse_partial_f64
  if (parsed !== null) {
    okPartial++;
    const bits64 = canonicalF64Bits(parsedToIeeeBits(parsed, 11, 52));
    h = mix(mix(mix(h, 3n), bits64), BigInt(parsed.consumed));
  } else {
    h = mix(h, 0n);
  }
}

h = mix(mix(h, BigInt(okF64)), BigInt(okPartial));
if (h === REJECTED) h ^= 1n;

// Serialize binary bundle:
// Header (16 bytes): "FLT1", count (u32 LE), expected_f64_ok (u32 LE), expected_partial_ok (u32 LE)
// Body: count * [len: u16 LE, ascii_bytes...]
let totalBytes = 16;
const encRecords = records.map(s => Buffer.from(s, "ascii"));
for (const b of encRecords) {
  if (b.length > 65535) throw new Error("Record exceeds u16 length");
  totalBytes += 2 + b.length;
}
const out = Buffer.alloc(totalBytes);
out.write("FLT1", 0, "ascii");
out.writeUInt32LE(records.length, 4);
out.writeUInt32LE(okF64, 8);
out.writeUInt32LE(okPartial, 12);
let pos = 16;
for (const b of encRecords) {
  out.writeUInt16LE(b.length, pos);
  pos += 2;
  b.copy(out, pos);
  pos += b.length;
}

writeFileSync(OUT_PATH, out);
const sha256 = createHash("sha256").update(out).digest("hex");
console.log(`fixture.bin: ${out.length} bytes (${records.length} records, ok_f64=${okF64}, ok_partial=${okPartial})`);
console.log(`SHA-256:     ${sha256}`);
console.log(`ORACLE_HEX:  0x${h.toString(16).padStart(16, "0")}`);
console.log(`ORACLE_DEC:  ${h.toString(10)}`);
