#!/usr/bin/env node
// Deterministic HTTP Range header benchmark fixture generator ("RNG1", 6,000 requests)
// and independent JS oracle matching Rust `http-range-header 1.1.0` bit-for-bit.
// Zero Math.random(), zero wall-clock reads.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const rng = mulberry32(0x26814910);
const pick = (n) => rng() % n;
const pickBig = (maxBig) => {
  const hi = BigInt(rng());
  const lo = BigInt(rng());
  return ((hi << 32n) | lo) % maxBig;
};

const TOTAL_REQUESTS = 6000;
const records = []; // { fileSize: bigint, header: string }

function addRec(fileSize, header) {
  records.push({ fileSize: BigInt(fileSize), header });
}

// ---------------------------------------------------------------------------
// 1. Canonical RFC 9110 §14 / RFC 7233 / http-range-header 1.1.0 edge cases (40)
// ---------------------------------------------------------------------------
addRec(10000n, "bytes=0-499");
addRec(10000n, "bytes=500-999");
addRec(10000n, "bytes=-500");
addRec(10000n, "bytes=9500-");
addRec(10000n, "bytes=0-0, -1");
addRec(10000n, "bytes=0-1023, 2015-3000, 4000-4500, 8000-9999");
addRec(10000n, "bytes=0-1023, 1024-");
addRec(10000n, "bytes=0-1023, -1000");
addRec(10000n, "bytes= 0-999, 4500-5499, -1000");
addRec(10000n, "Bytes=0-15");
addRec(10000n, "BYTES=0001-0099");
addRec(10000n, "bytes=0-10000");
addRec(10000n, "bytes=-10001");
addRec(10000n, "bytes=9999-");
addRec(10000n, "bytes=10000-");
addRec(10000n, "bytes=-0");
addRec(10000n, "bytes=15-20,-0");
addRec(20n, "bytes=10-20,0-0");
addRec(10n, "bytes=10-20,0-0");
addRec(0n, "bytes=-1");
addRec(0n, "bytes=-0,-1");
addRec(0n, "bytes=0-0,-1");
addRec(0n, "bytes=0-0");
addRec(0n, "bytes=0-");
addRec(0n, "bytes=-0");
addRec(10000n, "bytes=0-18446744073709551615");
addRec(10000n, "bytes=0-18446744073709551615000000000");
addRec(10000n, "bytes=0-1,,3-4,");
addRec(10000n, "bytes=0-1 , 3-4");
addRec(10000n, "bytes=0-1,\t3-4");
addRec(10000n, "bytes=0-15, 10-20, 30-50");
addRec(10000n, "bytes=0-15, 10-20, 30-50, 45-");
addRec(10000n, "bytes=15-0");
addRec(10000n, "bytes=");
addRec(10000n, "items=0-5");
addRec(10000n, "bytes=0-15 ");
addRec(10000n, "bytes=+0-15");
addRec(10000n, "bytes=0-99999999999999999999abc");
addRec(10000n, "bytes=0-0000000000000000000000000000015");
addRec(50000000000n, "bytes=4294967296-4296015871, 20000000000-20000065535, -4096");

// ---------------------------------------------------------------------------
// 2. Realistic CDN / HLS-DASH Video / Linearized PDF / Resumable Mix (5,960)
//    Target: ~85% valid (~5,100) and ~15% invalid / 416 unsatisfiable (~900)
// ---------------------------------------------------------------------------
const REMAINING = TOTAL_REQUESTS - records.length;

for (let i = 0; i < REMAINING; i++) {
  const r = pick(100);

  if (r < 42) {
    // Profile A (42%): Single closed chunk (CDN / HLS-DASH 256 KiB - 4 MiB segments)
    const is64 = pick(6) === 0;
    const fileSize = is64
      ? 4_294_967_296n + pickBig(64_000_000_000n)
      : BigInt(65536 + pick(100_000_000));
    const chunk = BigInt([4096, 16384, 65536, 262144, 524288, 1048576, 2097152][pick(7)]);
    const maxStart = fileSize > 2n ? fileSize - 1n : 1n;
    const start = pickBig(maxStart);
    const clampCase = pick(8) === 0;
    const end = clampCase ? fileSize + BigInt(pick(65536)) : start + chunk - 1n;
    const prefix = pick(20) === 0 ? "Bytes=" : "bytes=";
    addRec(fileSize, `${prefix}${start}-${end}`);
  } else if (r < 58) {
    // Profile B (16%): Open-ended resumable download (bytes=offset-)
    const is64 = pick(5) === 0;
    const fileSize = is64
      ? 5_000_000_000n + pickBig(20_000_000_000n)
      : BigInt(4096 + pick(50_000_000));
    const start = pick(10) === 0 ? 0n : pickBig(fileSize);
    addRec(fileSize, `bytes=${start}-`);
  } else if (r < 72) {
    // Profile C (14%): Suffix tail fetch (ZIP EOCD, MP4 moov atom, PDF xref)
    const fileSize = BigInt(128 + pick(20_000_000));
    const suffix = pick(6) === 0
      ? fileSize + BigInt(1 + pick(8192)) // suffix > file_size
      : BigInt([1, 64, 128, 512, 1024, 4096, 65536][pick(7)] + pick(256));
    addRec(fileSize, `bytes=-${suffix}`);
  } else if (r < 85) {
    // Profile D (13%): Multi-range (2..12 intervals: linearized PDF / sparse video / parquet)
    const is64 = pick(6) === 0;
    const fileSize = is64
      ? 8_000_000_000n + pickBig(32_000_000_000n)
      : BigInt(100_000 + pick(2_000_000));
    const numRanges = 2 + pick(11); // 2..=12 ranges
    const stride = fileSize / BigInt(numRanges + 2);
    const parts = [];
    for (let k = 0; k < numRanges; k++) {
      const base = stride * BigInt(k) + BigInt(pick(1024));
      const span = BigInt(64 + pick(4096));
      const end = base + span;
      if (k === numRanges - 1 && pick(4) === 0) {
        // Suffix tail
        parts.push(`-${128 + pick(4096)}`);
      } else if (k === numRanges - 1 && pick(5) === 0) {
        // Open-ended tail
        parts.push(`${base}-`);
      } else {
        parts.push(`${base}-${end}`);
      }
    }
    // 25% unsorted order (exercises zero-alloc unsorted overlap validator)
    if (pick(4) === 0 && parts.length >= 2) {
      parts.reverse();
    }
    // Occasional single allowed overlap (first two items)
    if (pick(12) === 0 && parts.length >= 2 && !parts[0].startsWith("-")) {
      const s0 = BigInt(100 + pick(500));
      parts[0] = `${s0}-${s0 + 300n}`;
      parts[1] = `${s0 + 150n}-${s0 + 450n}`;
    }
    const sep = pick(5) === 0 ? "," : ", ";
    const lead = pick(10) === 0 ? " " : "";
    addRec(fileSize, `bytes=${lead}${parts.join(sep)}`);
  } else {
    // Profile E (~15%): Invalid syntax & 416 Unsatisfiable paths
    const errKind = pick(11);
    const fileSize = BigInt(1000 + pick(500_000));
    if (errKind === 0) {
      // 416 start >= file_size
      addRec(fileSize, `bytes=${fileSize + BigInt(pick(10000))}-`);
    } else if (errKind === 1) {
      // 416 closed start >= file_size
      const s = fileSize + BigInt(pick(5000));
      addRec(fileSize, `bytes=${s}-${s + 500n}`);
    } else if (errKind === 2) {
      // Bad unit
      addRec(fileSize, `items=0-${10 + pick(100)}`);
    } else if (errKind === 3) {
      // Reversed range
      const lo = 100 + pick(500);
      addRec(fileSize, `bytes=${lo + 200}-${lo}`);
    } else if (errKind === 4) {
      // Empty range
      addRec(fileSize, "bytes=");
    } else if (errKind === 5) {
      // Zero suffix (416)
      addRec(fileSize, "bytes=-0");
    } else if (errKind === 6) {
      // Illegal trailing whitespace
      addRec(fileSize, `bytes=0-${100 + pick(500)} `);
    } else if (errKind === 7) {
      // Plus sign / non-digit garbage
      addRec(fileSize, pick(2) === 0 ? "bytes=+0-500" : "bytes=0-100, abc");
    } else if (errKind === 8) {
      // Too many overlapping ranges (3 overlapping ranges)
      addRec(fileSize, "bytes=0-500, 100-600, 200-700");
    } else if (errKind === 9) {
      // Too many digits (> 30)
      addRec(fileSize, "bytes=0-0000000000000000000000000000099");
    } else {
      // Empty file unsatisfiable
      addRec(0n, "bytes=0-99");
    }
  }
}

// ---------------------------------------------------------------------------
// Pack "RNG1" binary container:
//   magic[4] = "RNG1"
//   count: u32 LE
//   count * { file_size: u64 LE, header_len: u16 LE, header_bytes[header_len] }
// ---------------------------------------------------------------------------
const enc = new TextEncoder();
const encodedHeaders = records.map((r) => enc.encode(r.header));
let totalBytes = 8;
for (let i = 0; i < records.length; i++) {
  if (encodedHeaders[i].length > 65535) {
    throw new Error(`header too long: ${encodedHeaders[i].length}`);
  }
  totalBytes += 10 + encodedHeaders[i].length;
}

const out = new Uint8Array(totalBytes);
const view = new DataView(out.buffer);
out[0] = 0x52; // 'R'
out[1] = 0x4e; // 'N'
out[2] = 0x47; // 'G'
out[3] = 0x31; // '1'
view.setUint32(4, records.length, true);

let offset = 8;
for (let i = 0; i < records.length; i++) {
  view.setBigUint64(offset, records[i].fileSize, true);
  offset += 8;
  const hb = encodedHeaders[i];
  view.setUint16(offset, hb.length, true);
  offset += 2;
  out.set(hb, offset);
  offset += hb.length;
}
if (offset !== totalBytes) {
  throw new Error(`packing mismatch: ${offset} !== ${totalBytes}`);
}

writeFileSync(OUT_PATH, out);
const sha256 = createHash("sha256").update(out).digest("hex");

// ---------------------------------------------------------------------------
// Independent JS Oracle replicating Rust `http-range-header 1.1.0` verbatim
// ---------------------------------------------------------------------------
const MASK64 = (1n << 64n) - 1n;
const U64_MAX = MASK64;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function isOwsChar(ch) {
  return ch === " " || ch === "\t";
}

function trimRust(s) {
  let a = 0;
  let b = s.length;
  while (a < b && isOwsChar(s[a])) a++;
  while (b > a && isOwsChar(s[b - 1])) b--;
  const t = s.slice(a, b);
  if (t.length > 0 && (/^\s/.test(t) || /\s$/.test(t))) {
    return null;
  }
  return t;
}

function strictParseU64(s) {
  if (s.length === 0 || s[0] === "+") return null;
  if (s.length > 30) return null;
  if (!/^[0-9]+$/.test(s)) return null;
  const v = BigInt(s);
  return v > U64_MAX ? U64_MAX : v;
}

function parseInner(s) {
  const idx = s.indexOf("-");
  if (idx === -1) return null;
  const left = s.slice(0, idx);
  const right = s.slice(idx + 1);
  if (left.length === 0) {
    const end = strictParseU64(right);
    if (end === null) return null;
    return { kind: "FromLast", a: end };
  }
  const start = strictParseU64(left);
  if (start === null) return null;
  if (right.length === 0) {
    return { kind: "FromStart", a: start };
  }
  const end = strictParseU64(right);
  if (end === null) return null;
  if (start > end) return null;
  return { kind: "Indexed", a: start, b: end };
}

function hasMultipleOverlaps(ranges) {
  if (ranges.length <= 1) return false;
  let sorted = true;
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i - 1][0] > ranges[i][0]) {
      sorted = false;
      break;
    }
  }
  const arr = sorted ? ranges : [...ranges].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  let maxEnd = arr[0][1];
  let seen = false;
  for (let i = 1; i < arr.length; i++) {
    const [s, e] = arr[i];
    if (s <= maxEnd) {
      if (seen) return true;
      seen = true;
    }
    if (e > maxEnd) maxEnd = e;
  }
  return false;
}

function oracleParseAndValidate(hdr, fileSize) {
  if (hdr.length < 6 || hdr.slice(0, 6).toLowerCase() !== "bytes=") {
    return null;
  }
  const ind = hdr.slice(6);
  const parts = ind.split(",");
  let lastErr = false;
  let numEmpty = 0;
  const ranges = [];
  for (const part of parts) {
    if (numEmpty >= 15) return null;
    const trimmed = trimRust(part);
    if (trimmed === null) {
      lastErr = true;
      numEmpty++;
      continue;
    }
    if (trimmed.length === 0) {
      numEmpty++;
      continue;
    }
    const spec = parseInner(trimmed);
    if (spec === null) {
      lastErr = true;
      numEmpty++;
      continue;
    }
    ranges.push(spec);
    if (ranges.length > 100) return null;
  }
  if (lastErr) return null;
  if (ind.length > 0 && isOwsChar(ind[ind.length - 1])) {
    let k = ind.length;
    while (k > 0 && isOwsChar(ind[k - 1])) k--;
    if (k === 0 || ind[k - 1] !== ",") return null;
  }
  if (ranges.length === 0) return null;

  if (fileSize === 0n) {
    let anyPass = false;
    let hasErr = false;
    for (const r of ranges) {
      if (r.kind === "FromLast" && r.a > 0n) {
        anyPass = true;
      } else {
        hasErr = true;
      }
    }
    if (!anyPass && hasErr) return null;
    return [];
  }

  const lastByte = fileSize - 1n;
  const validated = [];
  let bad = false;
  for (const r of ranges) {
    if (r.kind === "FromStart") {
      if (r.a > lastByte) {
        bad = true;
        continue;
      }
      validated.push([r.a, lastByte]);
    } else if (r.kind === "FromLast") {
      if (r.a === 0n) {
        bad = true;
        continue;
      }
      const s = r.a >= fileSize ? 0n : fileSize - r.a;
      validated.push([s, lastByte]);
    } else {
      const ce = r.b < lastByte ? r.b : lastByte;
      if (r.a > ce) {
        bad = true;
        continue;
      }
      validated.push([r.a, ce]);
    }
  }
  if (validated.length === 0 && bad) return null;
  if (hasMultipleOverlaps(validated)) return null;
  return validated;
}

let h = FNV_OFFSET;
let okCount = 0n;
let errCount = 0n;
let totalValidRanges = 0n;

for (const rec of records) {
  const res = oracleParseAndValidate(rec.header, rec.fileSize);
  if (res !== null) {
    okCount++;
    h = mix(h, 1n);
    h = mix(h, BigInt(res.length));
    totalValidRanges += BigInt(res.length);
    for (const [s, e] of res) {
      h = mix(h, s);
      h = mix(h, e);
    }
  } else {
    errCount++;
    h = mix(h, 0n);
  }
}
h = mix(h, BigInt(records.length));
h = mix(h, okCount);
h = mix(h, errCount);
if (h === REJECTED) h ^= 1n;

console.log(`fixture.bin: ${out.length} bytes (${(out.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:      ${sha256}`);
console.log(`requests:    ${records.length} (ok=${okCount}, err=${errCount}, valid_ranges=${totalValidRanges})`);
console.log(`checksum:    0x${h.toString(16).padStart(16, "0")} (${h.toString(10)})`);
