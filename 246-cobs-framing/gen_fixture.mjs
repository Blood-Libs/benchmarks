#!/usr/bin/env node
// Deterministic embedded serial COBS framing benchmark fixture generator and
// independent JS FNV-1a 64-bit oracle. Zero Math.random(), zero wall-clock reads.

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

const rng = mulberry32(0x246c0b51);
const pick = (n) => rng() % n;

const packets = [];

function pushPkt(arr) {
  if (arr.length > 2048) throw new Error(`packet too large: ${arr.length}`);
  packets.push(Uint8Array.from(arr));
}

// ---------------------------------------------------------------------------
// Category 1: Canonical COBS edge cases & block-boundary vectors (32 packets)
// ---------------------------------------------------------------------------
pushPkt([]);
pushPkt([0x00]);
pushPkt([0x42]);
pushPkt([0xaa]);
pushPkt([0xff]);
pushPkt([0x00, 0x00]);
pushPkt([0xff, 0x00]);
pushPkt([0x00, 0x11, 0x00, 0x22]);
pushPkt([10, 11, 0, 12]);
pushPkt([0, 0, 1, 0]);
pushPkt([0x11, 0x22, 0x33, 0x44]);
pushPkt([0x11, 0x00, 0x00, 0x00]);
// 253 non-zero
pushPkt(Array.from({ length: 253 }, (_, i) => 1 + (i % 254)));
// 254 non-zero (Wikipedia Ex 6: 1..=0xFE)
pushPkt(Array.from({ length: 254 }, (_, i) => i + 1));
// 255 bytes (Wikipedia Ex 7: 0..=0xFE)
pushPkt(Array.from({ length: 255 }, (_, i) => i));
// 255 non-zero (Wikipedia Ex 8: 1..=0xFF)
pushPkt(Array.from({ length: 255 }, (_, i) => i + 1));
// 255 bytes (Wikipedia Ex 9: 2..=0xFF + 0x00)
pushPkt([...Array.from({ length: 254 }, (_, i) => i + 2), 0x00]);
// 255 bytes (Wikipedia Ex 10: 3..=0xFF + 0x00 + 0x01)
pushPkt([...Array.from({ length: 253 }, (_, i) => i + 3), 0x00, 0x01]);
// 254 all-ones (cobs issue #19)
pushPkt(new Array(254).fill(1));
// 254 all-0xAA (every byte collides with custom sentinel 0xAA)
pushPkt(new Array(254).fill(0xaa));
// 256 all-zeros
pushPkt(new Array(256).fill(0));
// 508, 509, 512, 762, 1016, 1024 zero-free blocks (exact multiples & +1 of 254)
for (const len of [508, 509, 512, 762, 1016, 1024]) {
  pushPkt(Array.from({ length: len }, (_, i) => 1 + ((i * 37 + len) % 255)));
}
// Alternating 0 / non-zero patterns
for (const len of [16, 63, 64, 127, 255]) {
  pushPkt(Array.from({ length: len }, (_, i) => (i & 1) === 0 ? 0 : ((i * 19 + 1) & 0xff) || 1));
}

// ---------------------------------------------------------------------------
// Category 2: Long zero-free / low-zero firmware & sensor bursts (160 packets)
// Exercises 0xFF chain blocks, SIMD find_byte, and SIMD 2x32B bulk copy
// ---------------------------------------------------------------------------
const longSizes = [254, 255, 508, 512, 768, 1024, 1536, 2048];
for (let k = 0; k < 160; k++) {
  const len = longSizes[k % longSizes.length];
  const zeroMode = k % 4; // 0: zero-free, 1: rare 0 (~0.4%), 2: zero near end, 3: 0xAA-heavy
  const arr = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    let b = rng() & 0xff;
    if (zeroMode === 0) {
      if (b === 0) b = 1 + (i % 255);
    } else if (zeroMode === 1) {
      if ((rng() % 256) === 0) b = 0;
      else if (b === 0) b = 0x5a;
    } else if (zeroMode === 2) {
      b = i === len - 1 || i === (len >>> 1) ? 0 : (b === 0 ? 0x7f : b);
    } else {
      b = (i % 5 === 0) ? 0xaa : (b === 0 ? 0x33 : b);
    }
    arr[i] = b;
  }
  packets.push(arr);
}

// ---------------------------------------------------------------------------
// Category 3: Zero-dense embedded structs & sparse telemetry (240 packets)
// Simulates zero-padded C structs, fixed-point zeros, sparse bitmaps (30-85% zeros)
// ---------------------------------------------------------------------------
for (let k = 0; k < 240; k++) {
  const len = 32 + pick(256); // 32..=287 bytes
  const zeroPct = 30 + (k % 56); // 30%..85% zeros
  const arr = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    if (pick(100) < zeroPct) {
      arr[i] = 0;
    } else {
      // Simulate short zero runs followed by small integers/headers
      const b = rng() & 0xff;
      arr[i] = b === 0 ? 1 : b;
    }
  }
  packets.push(arr);
}

// ---------------------------------------------------------------------------
// Category 4: Realistic mixed CAN / MAVLink / UART / IMU frames (600 packets)
// Lengths 8..=256 bytes, ~3-12% zeros, realistic structured payloads
// ---------------------------------------------------------------------------
for (let k = 0; k < 600; k++) {
  const len = 8 + pick(249); // 8..=256 bytes
  const arr = new Uint8Array(len);
  // 4-byte framing header (type, seq, flags, crc_lo)
  arr[0] = 0xfd;
  arr[1] = k & 0xff;
  arr[2] = (k >>> 8) & 0xff;
  arr[3] = len & 0xff;
  for (let i = 4; i < len; i++) {
    const r = pick(100);
    if (r < 6) arr[i] = 0x00;
    else if (r < 10) arr[i] = 0xaa;
    else arr[i] = rng() & 0xff;
  }
  packets.push(arr);
}

// ---------------------------------------------------------------------------
// Category 5: High-entropy binary / compressed / encrypted payloads (120 packets)
// Lengths 64..=512 bytes, uniform random 0..=255
// ---------------------------------------------------------------------------
for (let k = 0; k < 120; k++) {
  const len = 64 + pick(449); // 64..=512 bytes
  const arr = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    arr[i] = rng() & 0xff;
  }
  packets.push(arr);
}

// Serialize as length-prefixed stream: [u32 LE pkt_len][pkt bytes]...
let totalBytes = 0;
let totalPayloadBytes = 0;
let maxPkt = 0;
for (const p of packets) {
  totalBytes += 4 + p.length;
  totalPayloadBytes += p.length;
  if (p.length > maxPkt) maxPkt = p.length;
}

const fixture = Buffer.allocUnsafe(totalBytes);
let off = 0;
for (const p of packets) {
  fixture.writeUInt32LE(p.length, off);
  off += 4;
  fixture.set(p, off);
  off += p.length;
}
writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// Independent JS COBS + FNV-1a 64-bit Oracle (parses fixture.bin from scratch)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;
const SENTINEL = 0xaa;

const mix = (h, v) => ((h ^ BigInt.asUintN(64, BigInt(v))) * FNV_PRIME) & MASK64;

function foldBytes(h, buf, len) {
  for (let i = 0; i < len; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// Reference byte-by-byte COBS encode matching `cobs 0.5.1`
function cobsEncode(src) {
  if (src.length === 0) return Uint8Array.from([0x01]);
  const out = [];
  let codeIdx = 0;
  let code = 1;
  out.push(0); // placeholder
  for (let i = 0; i < src.length; i++) {
    const b = src[i];
    if (b === 0) {
      out[codeIdx] = code;
      codeIdx = out.length;
      out.push(0);
      code = 1;
    } else {
      out.push(b);
      code++;
      if (code === 0xff) {
        out[codeIdx] = 0xff;
        code = 1;
        if (i + 1 < src.length) {
          codeIdx = out.length;
          out.push(0);
        } else {
          codeIdx = out.length; // past end, finalized as no-op
        }
      }
    }
  }
  if (codeIdx < out.length) {
    out[codeIdx] = code;
  }
  return Uint8Array.from(out);
}

// Reference COBS decode matching `cobs 0.5.1`
function cobsDecode(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const code = src[i++];
    if (code === 0) throw new Error("unexpected zero");
    const run = code - 1;
    if (i + run > src.length) throw new Error("truncated cobs");
    for (let k = 0; k < run; k++) out.push(src[i++]);
    if (code !== 0xff && i < src.length) out.push(0);
  }
  return Uint8Array.from(out);
}

let pos = 0;
let h = FNV_OFFSET;
let pktCount = 0;
let totalEncodedBytes = 0;

while (pos < fixture.length) {
  const pktLen = fixture.readUInt32LE(pos);
  pos += 4;
  const pkt = fixture.subarray(pos, pos + pktLen);
  pos += pktLen;

  // 1. Standard COBS encode
  const enc = cobsEncode(pkt);
  totalEncodedBytes += enc.length;
  h = foldBytes(mix(h, enc.length), enc, enc.length);

  // 2. Standard COBS decode
  const dec = cobsDecode(enc);
  if (dec.length !== pkt.length) throw new Error("decode length mismatch");
  for (let i = 0; i < pkt.length; i++) {
    if (dec[i] !== pkt[i]) throw new Error("decode byte mismatch");
  }
  h = foldBytes(mix(h, dec.length), dec, dec.length);

  // 3. Custom sentinel 0xAA round-trip on every 4th packet
  if ((pktCount & 3) === 0) {
    const sEnc = new Uint8Array(enc.length);
    for (let i = 0; i < enc.length; i++) sEnc[i] = enc[i] ^ SENTINEL;
    h = foldBytes(mix(h, sEnc.length), sEnc, sEnc.length);

    const sXor = new Uint8Array(sEnc.length);
    for (let i = 0; i < sEnc.length; i++) sXor[i] = sEnc[i] ^ SENTINEL;
    const sDec = cobsDecode(sXor);
    if (sDec.length !== pkt.length) throw new Error("sentinel decode length mismatch");
    h = foldBytes(mix(h, sDec.length), sDec, sDec.length);
  }

  pktCount++;
}

h = mix(h, pktCount);
if (h === REJECTED) h ^= 1n;

const sha256 = createHash("sha256").update(fixture).digest("hex");
console.log(
  JSON.stringify(
    {
      fixture_bytes: fixture.length,
      fixture_kib: Number((fixture.length / 1024).toFixed(2)),
      payload_bytes: totalPayloadBytes,
      encoded_bytes: totalEncodedBytes,
      packets: pktCount,
      max_packet_bytes: maxPkt,
      sha256,
      oracle_checksum_hex: "0x" + h.toString(16).padStart(16, "0"),
      oracle_checksum_dec: h.toString(10),
    },
    null,
    2,
  ),
);
