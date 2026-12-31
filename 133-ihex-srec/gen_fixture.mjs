#!/usr/bin/env node
// Deterministic fixture generator and independent Intel HEX oracle for 133-ihex-srec.
// Produces a 4,500-record (~281 KiB) multi-segment embedded firmware Intel HEX image
// covering all 6 record types:
//   00 Data (16B & 32B payloads, mixed uppercase/lowercase hex, LF & CRLF line endings)
//   01 EndOfFile
//   02 ExtendedSegmentAddress (0x1200)
//   03 StartSegmentAddress (CS=0x1200, IP=0x0100)
//   04 ExtendedLinearAddress (Flash 0x0800/0x0801, Config 0x0804, Bootloader 0x0808)
//   05 StartLinearAddress (0x0800_0101)
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (SplitMix64 — zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x517cc1b727220a95n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}
function nextByte() {
  return Number(nextU64() & 0xffn);
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit wrapping oracle
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (v & U64_MASK)) * FNV_PRIME) & U64_MASK;
}
function foldBytes(h, bytes) {
  let acc = h;
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc ^ BigInt(bytes[i])) * FNV_PRIME) & U64_MASK;
  }
  return acc;
}

// ---------------------------------------------------------------------------
// Independent Intel HEX record formatter (Intel HEX Rev A)
// ---------------------------------------------------------------------------
function toHex2(b) {
  return (b & 0xff).toString(16).toUpperCase().padStart(2, "0");
}

function formatIhexRecord(recType, addr16, payload, lowercase = false) {
  const len = payload.length;
  const hi = (addr16 >> 8) & 0xff;
  const lo = addr16 & 0xff;
  let sum = (len + hi + lo + recType) & 0xff;
  let hex = `:${toHex2(len)}${toHex2(hi)}${toHex2(lo)}${toHex2(recType)}`;
  for (let i = 0; i < len; i++) {
    const b = payload[i] & 0xff;
    sum = (sum + b) & 0xff;
    hex += toHex2(b);
  }
  const ck = (0x100 - sum) & 0xff;
  hex += toHex2(ck);
  return lowercase ? hex.toLowerCase() : hex;
}

function makePayload(n) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = nextByte();
  }
  return out;
}

// ---------------------------------------------------------------------------
// Build realistic 4,500-record firmware image
// ---------------------------------------------------------------------------
const records = [];

function pushDataBlock(count, sizeFn, startOffset) {
  let off = startOffset;
  for (let i = 0; i < count; i++) {
    const sz = sizeFn(i);
    if (off + sz > 0x10000) off = 0;
    records.push({
      type: 0,
      offset: off,
      data: makePayload(sz),
    });
    off = (off + sz) & 0xffff;
  }
}

// 1. Flash bank 0: ELA 0x0800 + 1,600 x 32B records
records.push({ type: 4, ela: 0x0800 });
pushDataBlock(1600, () => 32, 0x0000);

// 2. Flash bank 1: ELA 0x0801 + 1,200 alternating 16B/32B records
records.push({ type: 4, ela: 0x0801 });
pushDataBlock(1200, (i) => ((i & 1) === 0 ? 16 : 32), 0x0000);

// 3. Config region: ELA 0x0804 + 800 x 16B records
records.push({ type: 4, ela: 0x0804 });
pushDataBlock(800, () => 16, 0x0000);

// 4. Bootloader region: ELA 0x0808 + 800 alternating 32B/16B records
records.push({ type: 4, ela: 0x0808 });
pushDataBlock(800, (i) => ((i & 1) === 0 ? 32 : 16), 0x0000);

// 5. Legacy 16-bit real-mode stub: ESA 0x1200 + 92 x 16B records + SSA
records.push({ type: 2, esa: 0x1200 });
pushDataBlock(92, () => 16, 0x0100);
records.push({ type: 3, cs: 0x1200, ip: 0x0100 });

// 6. Entry point (SLA) + EOF
records.push({ type: 5, sla: 0x08000101 });
records.push({ type: 1 });

// Serialize to fixture.bin AND compute independent FNV-1a oracle checksum
const chunks = [];
let h = FNV_OFFSET;
let recCount = 0;
let reencCount = 0;
let dataBytesTotal = 0;

for (let i = 0; i < records.length; i++) {
  const r = records[i];
  const emitLower = r.type === 0 && (i % 7) === 0;
  const eol = (i % 16) === 0 ? "\r\n" : "\n";

  let canonicalUpper = "";
  let lineText = "";

  if (r.type === 0) {
    canonicalUpper = formatIhexRecord(0, r.offset, r.data, false);
    lineText = emitLower ? canonicalUpper.toLowerCase() : canonicalUpper;
    h = mix(h, 0n);
    h = mix(h, BigInt(r.offset));
    h = mix(h, BigInt(r.data.length));
    h = foldBytes(h, r.data);
    dataBytesTotal += r.data.length;
  } else if (r.type === 1) {
    canonicalUpper = formatIhexRecord(1, 0, new Uint8Array(0), false);
    lineText = canonicalUpper;
    h = mix(h, 1n);
  } else if (r.type === 2) {
    const p = new Uint8Array([(r.esa >> 8) & 0xff, r.esa & 0xff]);
    canonicalUpper = formatIhexRecord(2, 0, p, false);
    lineText = canonicalUpper;
    h = mix(h, 2n);
    h = mix(h, BigInt(r.esa));
  } else if (r.type === 3) {
    const p = new Uint8Array([
      (r.cs >> 8) & 0xff,
      r.cs & 0xff,
      (r.ip >> 8) & 0xff,
      r.ip & 0xff,
    ]);
    canonicalUpper = formatIhexRecord(3, 0, p, false);
    lineText = canonicalUpper;
    h = mix(h, 3n);
    h = mix(h, BigInt(r.cs));
    h = mix(h, BigInt(r.ip));
  } else if (r.type === 4) {
    const p = new Uint8Array([(r.ela >> 8) & 0xff, r.ela & 0xff]);
    canonicalUpper = formatIhexRecord(4, 0, p, false);
    lineText = canonicalUpper;
    h = mix(h, 4n);
    h = mix(h, BigInt(r.ela));
  } else if (r.type === 5) {
    const p = new Uint8Array([
      (r.sla >>> 24) & 0xff,
      (r.sla >>> 16) & 0xff,
      (r.sla >>> 8) & 0xff,
      r.sla & 0xff,
    ]);
    canonicalUpper = formatIhexRecord(5, 0, p, false);
    lineText = canonicalUpper;
    h = mix(h, 5n);
    h = mix(h, BigInt(r.sla >>> 0));
  }

  // Re-serialize every control record + every 8th Data record
  if (r.type !== 0 || (recCount & 7) === 0) {
    const encBytes = Buffer.from(canonicalUpper, "ascii");
    h = mix(h, BigInt(encBytes.length));
    h = foldBytes(h, encBytes);
    reencCount += 1;
  }

  chunks.push(Buffer.from(lineText + eol, "ascii"));
  recCount += 1;
}

h = mix(h, BigInt(recCount));
h = mix(h, BigInt(reencCount));

const fixtureBuf = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixtureBuf);

const sha256 = createHash("sha256").update(fixtureBuf).digest("hex");
console.log(`fixture: ${OUT_PATH}`);
console.log(`bytes:   ${fixtureBuf.length}`);
console.log(`records: ${recCount} (re-encoded: ${reencCount}, payload bytes: ${dataBytesTotal})`);
console.log(`sha256:  ${sha256}`);
console.log(`oracle_fnv1a_hex: 0x${h.toString(16).padStart(16, "0")}`);
console.log(`oracle_fnv1a_dec: ${h.toString(10)}`);
