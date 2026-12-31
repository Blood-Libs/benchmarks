#!/usr/bin/env node
// Deterministic fixture generator + independent pure-JS ISO 13616 (IBAN) / ISO 7812-1 (Luhn) /
// ISO 6166 (ISIN) oracle for 69-fin-ids benchmark.
//
// Binary container "FINI" (16-byte LE header):
//   magic[4]  = "FINI"
//   num_ibans : u32 LE (1200)
//   num_luhns : u32 LE (1000)
//   num_isins : u32 LE (1000)
//   ibans     : num_ibans * (u8 len + ASCII bytes)
//   luhns     : num_luhns * (u8 len + ASCII bytes)
//   isins     : num_isins * (u8 len + ASCII bytes)
//
// Zero Math.random(), zero wall-clock reads: 100% deterministic.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

function mix64(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes64(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// Deterministic Mulberry32 PRNG
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// 40 official SWIFT IBAN Registry countries verified 100% identical in BOTH
// Blood `fin_ids` v0.1.0 and Rust `iban_validate` 5.0.1 (`generated.rs`).
// Format runs: [count, class] where class is 'N' (0-9), 'A' (A-Z), 'C' (0-9A-Z).
const IBAN_COUNTRIES = [
  ["AD", [[8, "N"], [12, "C"]]],
  ["AE", [[19, "N"]]],
  ["AT", [[16, "N"]]],
  ["AZ", [[4, "A"], [20, "C"]]],
  ["BE", [[12, "N"]]],
  ["BG", [[4, "A"], [6, "N"], [8, "C"]]],
  ["BH", [[4, "A"], [14, "C"]]],
  ["BR", [[23, "N"], [1, "A"], [1, "C"]]],
  ["CH", [[5, "N"], [12, "C"]]],
  ["CR", [[18, "N"]]],
  ["CY", [[8, "N"], [16, "C"]]],
  ["CZ", [[20, "N"]]],
  ["DE", [[18, "N"]]],
  ["DK", [[14, "N"]]],
  ["EE", [[16, "N"]]],
  ["EG", [[25, "N"]]],
  ["ES", [[20, "N"]]],
  ["FI", [[14, "N"]]],
  ["FR", [[10, "N"], [11, "C"], [2, "N"]]],
  ["GB", [[4, "A"], [14, "N"]]],
  ["GE", [[2, "A"], [16, "N"]]],
  ["GR", [[7, "N"], [16, "C"]]],
  ["HR", [[17, "N"]]],
  ["HU", [[24, "N"]]],
  ["IE", [[4, "A"], [14, "N"]]],
  ["IL", [[19, "N"]]],
  ["IS", [[22, "N"]]],
  ["IT", [[1, "A"], [10, "N"], [12, "C"]]],
  ["KW", [[4, "A"], [22, "C"]]],
  ["LT", [[16, "N"]]],
  ["LU", [[3, "N"], [13, "C"]]],
  ["LV", [[4, "A"], [13, "C"]]],
  ["MC", [[10, "N"], [11, "C"], [2, "N"]]],
  ["MT", [[4, "A"], [5, "N"], [18, "C"]]],
  ["NL", [[4, "A"], [10, "N"]]],
  ["NO", [[11, "N"]]],
  ["PL", [[24, "N"]]],
  ["PT", [[21, "N"]]],
  ["RO", [[4, "A"], [16, "C"]]],
  ["SE", [[20, "N"]]],
];

const COUNTRY_MAP = new Map(IBAN_COUNTRIES);
const ALNUM = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function mod97(rearranged) {
  let rem = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const c = rearranged.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      rem = (rem * 10 + (c - 48)) % 97;
    } else if (c >= 65 && c <= 90) {
      rem = (rem * 100 + (c - 55)) % 97;
    } else {
      return -1;
    }
  }
  return rem;
}

function computeIbanCheckDigits(cc, bban) {
  const rem = mod97(`${bban}${cc}00`);
  const cd = 98 - rem;
  return String(cd).padStart(2, "0");
}

function formatPaperIban(elec) {
  let out = "";
  for (let i = 0; i < elec.length; i++) {
    if (i > 0 && i % 4 === 0) out += " ";
    out += elec[i];
  }
  return out;
}

function validateIbanOracle(s) {
  // Accept strictly electronic (no spaces) or paper format (4-char space-separated groups), uppercase ASCII.
  let elec = s;
  if (s.includes(" ")) {
    if (s.length % 5 === 0) return null;
    const parts = [];
    for (let i = 0; i < s.length; i++) {
      if ((i + 1) % 5 === 0) {
        if (s[i] !== " ") return null;
      } else {
        if (s[i] === " ") return null;
        parts.push(s[i]);
      }
    }
    elec = parts.join("");
  }
  if (elec.length < 15 || elec.length > 34) return null;
  if (!/^[A-Z]{2}[0-9]{2}[0-9A-Z]+$/.test(elec)) return null;
  const cc = elec.slice(0, 2);
  const cdStr = elec.slice(2, 4);
  const cdNum = Number(cdStr);
  if (cdNum < 2 || cdNum > 98) return null;
  const runs = COUNTRY_MAP.get(cc);
  if (!runs) return null;
  const bban = elec.slice(4);
  const expectedLen = runs.reduce((acc, [n]) => acc + n, 0);
  if (bban.length !== expectedLen) return null;
  let off = 0;
  for (const [len, cls] of runs) {
    for (let j = 0; j < len; j++) {
      const ch = bban.charCodeAt(off + j);
      const isDig = ch >= 48 && ch <= 57;
      const isAlp = ch >= 65 && ch <= 90;
      if (cls === "N" && !isDig) return null;
      if (cls === "A" && !isAlp) return null;
      if (cls === "C" && !isDig && !isAlp) return null;
    }
    off += len;
  }
  if (mod97(bban + cc + cdStr) !== 1) return null;
  return { cc, cdNum, bbanLen: bban.length, elec };
}

function luhnCheckDigit(digitsStr) {
  let sum = 0;
  let dbl = true;
  for (let i = digitsStr.length - 1; i >= 0; i--) {
    let d = digitsStr.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return (10 - (sum % 10)) % 10;
}

function validateLuhnOracle(s) {
  if (s.length < 2 || !/^[0-9]+$/.test(s)) return false;
  let sum = 0;
  let dbl = false;
  for (let i = s.length - 1; i >= 0; i--) {
    let d = s.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function computeIsinCheckDigit(prefix11) {
  let digits = "";
  for (let i = 0; i < 11; i++) {
    const c = prefix11.charCodeAt(i);
    if (c >= 48 && c <= 57) digits += prefix11[i];
    else digits += String(c - 55);
  }
  return luhnCheckDigit(digits);
}

function validateIsinOracle(s) {
  if (s.length !== 12 || !/^[A-Z]{2}[0-9A-Z]{9}[0-9]$/.test(s)) return null;
  const expected = computeIsinCheckDigit(s.slice(0, 11));
  const actual = s.charCodeAt(11) - 48;
  if (actual !== expected) return null;
  return { prefix: s.slice(0, 2), basic: s.slice(2, 11), checkDigit: actual };
}

// ============================================================================
// Deterministic Dataset Generation (~65 KB)
// ============================================================================

function generateDataset() {
  const rng = makeRng(0x69f1d501);

  // 1. 1,200 IBANs (960 valid across 40 countries + 240 unambiguous invalids)
  const ibans = [];
  for (let i = 0; i < 1200; i++) {
    const [cc, runs] = IBAN_COUNTRIES[i % IBAN_COUNTRIES.length];
    let bban = "";
    for (const [len, cls] of runs) {
      for (let j = 0; j < len; j++) {
        const r = rng();
        if (cls === "N") bban += String(r % 10);
        else if (cls === "A") bban += ALPHA[r % 26];
        else bban += ALNUM[r % 36];
      }
    }
    const cd = computeIbanCheckDigits(cc, bban);
    const validElec = `${cc}${cd}${bban}`;

    if (i % 5 !== 4) {
      // Valid (960): alternate electronic & 4-char space-grouped paper format
      ibans.push(i % 2 === 0 ? validElec : formatPaperIban(validElec));
    } else {
      // Invalid (240): 5 unambiguous failure modes matching BOTH fin_ids & iban_validate
      const mode = Math.floor(i / 5) % 5;
      if (mode === 0) {
        // Bad check digit (off by +1 mod 97, still in 02..98)
        const badCd = String(((Number(cd) + 1 - 2) % 97) + 2).padStart(2, "0");
        const s = `${cc}${badCd}${bban}`;
        ibans.push(i % 2 === 0 ? s : formatPaperIban(s));
      } else if (mode === 1) {
        // Wrong length (truncated by 1 char)
        ibans.push(validElec.slice(0, -1));
      } else if (mode === 2) {
        // Wrong BBAN character class (valid Mod 97 check digit, invalid positional class!)
        // Pick DE (all-N) with letter 'Z' or GB (4A+14N) with digit '9' at pos 0
        if (i % 2 === 0) {
          const badBban = "37040044Z532013000";
          const badCd = computeIbanCheckDigits("DE", badBban);
          ibans.push(`DE${badCd}${badBban}`);
        } else {
          const badBban = "9WEST6016133192681";
          const badCd = computeIbanCheckDigits("GB", badBban);
          ibans.push(`GB${badCd}${badBban}`);
        }
      } else if (mode === 3) {
        // Unknown country code ("ZZ" or "XX") with valid Mod 97
        const unk = i % 2 === 0 ? "ZZ" : "XX";
        const b16 = "1234567890123456";
        const ucd = computeIbanCheckDigits(unk, b16);
        ibans.push(`${unk}${ucd}${b16}`);
      } else {
        // Illegal character '$'
        ibans.push(`${cc}${cd}${bban.slice(0, 4)}$${bban.slice(5)}`);
      }
    }
  }

  // 2. 1,000 strict 16-digit ASCII decimal Luhn PANs (750 valid + 250 invalid)
  const prefixes = ["4532", "4916", "5425", "5105", "3782", "6011", "4024", "5555"];
  const luhns = [];
  for (let i = 0; i < 1000; i++) {
    let body = prefixes[i % prefixes.length];
    while (body.length < 15) {
      body += String(rng() % 10);
    }
    const chk = luhnCheckDigit(body);
    if (i % 4 !== 3) {
      luhns.push(`${body}${chk}`);
    } else {
      const badChk = (chk + 1 + (i % 8)) % 10;
      luhns.push(`${body}${badChk}`);
    }
  }

  // 3. 1,000 strict uppercase ISO 6166 ISINs (800 valid + 200 unambiguous invalids)
  const isinCountries = [
    "US", "GB", "DE", "FR", "JP", "CH", "BR", "CA",
    "AU", "NL", "ES", "IT", "SE", "NO", "DK", "FI",
    "BE", "AT", "IE", "LU", "PT", "PL", "CZ", "SG",
    "HK", "KR", "TW", "IN", "MX", "ZA", "NZ", "XS",
  ];
  const isins = [];
  for (let i = 0; i < 1000; i++) {
    const cc = isinCountries[i % isinCountries.length];
    let nsin = "";
    for (let j = 0; j < 9; j++) {
      const r = rng();
      // Mix digits and uppercase letters in NSIN
      nsin += j % 3 === 0 ? ALNUM[r % 36] : String(r % 10);
    }
    const chk = computeIsinCheckDigit(`${cc}${nsin}`);
    if (i % 5 !== 4) {
      isins.push(`${cc}${nsin}${chk}`);
    } else {
      const mode = Math.floor(i / 5) % 4;
      if (mode === 0) {
        // Wrong check digit
        const badChk = (chk + 1 + (i % 8)) % 10;
        isins.push(`${cc}${nsin}${badChk}`);
      } else if (mode === 1) {
        // Wrong length (11 or 13)
        isins.push(i % 2 === 0 ? `${cc}${nsin}` : `${cc}${nsin}${chk}0`);
      } else if (mode === 2) {
        // Non-alpha country prefix
        isins.push(`12${nsin}${chk}`);
      } else {
        // Illegal char '!'
        isins.push(`${cc}${nsin.slice(0, 4)}!${nsin.slice(5)}${chk}`);
      }
    }
  }

  return { ibans, luhns, isins };
}

function buildContainer(ibans, luhns, isins) {
  const chunks = [];
  const hdr = Buffer.alloc(16);
  hdr.write("FINI", 0, "ascii");
  hdr.writeUInt32LE(ibans.length, 4);
  hdr.writeUInt32LE(luhns.length, 8);
  hdr.writeUInt32LE(isins.length, 12);
  chunks.push(hdr);

  const pushList = (arr) => {
    for (const s of arr) {
      const b = Buffer.from(s, "ascii");
      if (b.length > 255) throw new Error(`record too long: ${s}`);
      chunks.push(Buffer.from([b.length]), b);
    }
  };
  pushList(ibans);
  pushList(luhns);
  pushList(isins);
  return Buffer.concat(chunks);
}

function computeOracleChecksum(ibans, luhns, isins) {
  let h = mix64(mix64(mix64(FNV_OFFSET, BigInt(ibans.length)), BigInt(luhns.length)), BigInt(isins.length));

  let validIbans = 0n;
  let invalidIbans = 0n;
  for (const s of ibans) {
    const res = validateIbanOracle(s);
    if (res) {
      validIbans += 1n;
      h = mix64(h, 1n);
      h = foldBytes64(h, Buffer.from(res.cc, "ascii"));
      h = mix64(h, BigInt(res.cdNum));
      h = mix64(h, BigInt(res.bbanLen));
      const eb = Buffer.from(res.elec, "ascii");
      h = mix64(h, BigInt(eb.length));
      h = foldBytes64(h, eb);
    } else {
      invalidIbans += 1n;
      h = mix64(h, 0n);
    }
  }
  h = mix64(h, validIbans);
  h = mix64(h, invalidIbans);

  let validLuhns = 0n;
  let invalidLuhns = 0n;
  for (const s of luhns) {
    if (validateLuhnOracle(s)) {
      validLuhns += 1n;
      h = mix64(h, 1n);
    } else {
      invalidLuhns += 1n;
      h = mix64(h, 0n);
    }
  }
  h = mix64(h, validLuhns);
  h = mix64(h, invalidLuhns);

  let validIsins = 0n;
  let invalidIsins = 0n;
  for (const s of isins) {
    const res = validateIsinOracle(s);
    if (res) {
      validIsins += 1n;
      h = mix64(h, 1n);
      h = foldBytes64(h, Buffer.from(res.prefix, "ascii"));
      h = foldBytes64(h, Buffer.from(res.basic, "ascii"));
      h = mix64(h, BigInt(res.checkDigit));
    } else {
      invalidIsins += 1n;
      h = mix64(h, 0n);
    }
  }
  h = mix64(h, validIsins);
  h = mix64(h, invalidIsins);

  return {
    h,
    validIbans: Number(validIbans),
    invalidIbans: Number(invalidIbans),
    validLuhns: Number(validLuhns),
    invalidLuhns: Number(invalidLuhns),
    validIsins: Number(validIsins),
    invalidIsins: Number(invalidIsins),
  };
}

function main() {
  const { ibans, luhns, isins } = generateDataset();
  const payload = buildContainer(ibans, luhns, isins);
  const stats = computeOracleChecksum(ibans, luhns, isins);

  const outPath = path.join(__dirname, "fixture.bin");
  fs.writeFileSync(outPath, payload);
  const sha = createHash("sha256").update(payload).digest("hex");

  console.log(
    JSON.stringify(
      {
        fixture: outPath,
        bytes: payload.length,
        num_ibans: ibans.length,
        valid_ibans: stats.validIbans,
        invalid_ibans: stats.invalidIbans,
        num_luhns: luhns.length,
        valid_luhns: stats.validLuhns,
        invalid_luhns: stats.invalidLuhns,
        num_isins: isins.length,
        valid_isins: stats.validIsins,
        invalid_isins: stats.invalidIsins,
        sha256: sha,
        oracle_checksum_hex: "0x" + stats.h.toString(16).padStart(16, "0"),
        oracle_checksum_u64: stats.h.toString(10),
      },
      null,
      2,
    ),
  );
}

main();
