#!/usr/bin/env node
// Deterministic fixture generator for 60-capnp benchmark
// (Cap'n Proto zero-copy flat slice decode + canonical check + builder deep-copy +
//  official packed stream compress/decompress + zero-copy struct/text/data/list traversal).
//
// Emits 8-byte-aligned binary container "CPNP":
//   - Header (8 bytes LE): magic "CPNP" (4B), msg_count: u32 LE (120)
//   - For each message (120 records):
//       - Record header (8 bytes LE): byte_len: u32 LE (multiple of 8), reserved: u32 LE (0)
//       - Standard-framed canonical single-segment Cap'n Proto message (byte_len bytes):
//           - Segment table (8B): segment_count - 1 = 0, seg0_words: u32 LE
//           - Word 0: Root StructPointer (offset_from_next = 0, data_words = 3, ptr_count = 3)
//           - Words 1..4 (Data section):
//               - Word 1 (u64 slot 0): id: u64
//               - Word 2 (u32 slot 2, bit 96): flags: u32, active: bool (bit 96), zero upper bits
//               - Word 3 (f64 slot 2): score: f64 (strictly non-zero dyadic IEEE-754 float)
//           - Words 4..7 (Pointer section, strict pre-order):
//               - Ptr 0: name: Text (NUL-terminated UTF-8, incl. multi-byte PT-BR chars)
//               - Ptr 1: payload: Data (mix of zero-word runs, sparse words, dense literal runs)
//               - Ptr 2: metrics: List(FourBytes) (28..76 u32 elements, odd & even lengths)
//
// Zero Math.random(), zero timestamps: byte-for-byte deterministic.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MSG_COUNT = 120;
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

// Deterministic 32-bit PRNG (Mulberry32).
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

function roundBytesUpToWords(n) {
  return n === 0 ? 0 : Math.ceil(n / 8);
}

function countZeroBytes(buf, off) {
  let z = 0;
  for (let k = 0; k < 8; k++) {
    if (buf[off + k] === 0) z++;
  }
  return z;
}

// Independent JS reference implementation of official Cap'n Proto packed stream encoding.
function capnpPack(wordsBuf) {
  if ((wordsBuf.length & 7) !== 0) {
    throw new Error(`unaligned input length ${wordsBuf.length}`);
  }
  const out = [];
  let pos = 0;
  const n = wordsBuf.length;
  let zeroRuns = 0;
  let litRuns = 0;
  let taggedWords = 0;

  while (pos < n) {
    let tag = 0;
    const nz = [];
    for (let bit = 0; bit < 8; bit++) {
      const b = wordsBuf[pos + bit];
      if (b !== 0) {
        tag |= 1 << bit;
        nz.push(b);
      }
    }
    out.push(tag);
    for (let k = 0; k < nz.length; k++) out.push(nz[k]);
    pos += 8;

    if (tag === 0) {
      zeroRuns++;
      let run = 0;
      while (
        run < 255 &&
        pos < n &&
        wordsBuf.readBigUInt64LE(pos) === 0n
      ) {
        run++;
        pos += 8;
      }
      out.push(run);
    } else if (tag === 0xff) {
      litRuns++;
      let run = 0;
      const runStart = pos;
      while (
        run < 255 &&
        pos < n &&
        countZeroBytes(wordsBuf, pos) < 2
      ) {
        run++;
        pos += 8;
      }
      out.push(run);
      const runBytes = run * 8;
      for (let k = 0; k < runBytes; k++) {
        out.push(wordsBuf[runStart + k]);
      }
    } else {
      taggedWords++;
    }
  }
  return { bytes: Buffer.from(out), zeroRuns, litRuns, taggedWords };
}

const PREFIXES = [
  "rpc.serviço.pagamento/v2/lote",
  "telemetria.região.sa-east-1/latência",
  "edge.produção.gateway/roteamento",
  "capnp.rpc.pipeline/sessão",
  "audit.métrica.cluster/observação",
  "stream.evento.fila/verificação",
];

const SUFFIXES = [
  "alfa", "beta", "gama", "delta", "núcleo", "borda", "malha", "índice",
];

function buildPayload(rng, msgIdx) {
  // Deterministic 160..440 byte payload combining zero-word runs, sparse words, and dense literal runs
  const targetLen = 160 + (rng() % 281);
  const buf = Buffer.alloc(targetLen, 0);
  let p = 0;
  let phase = msgIdx % 3;

  while (p < targetLen) {
    const rem = targetLen - p;
    if (phase === 0) {
      // Zero-word run (2..5 words) -> triggers packed tag 0x00 runs
      const words = 2 + (rng() % 4);
      const chunk = Math.min(rem, words * 8);
      // already zeroed
      p += chunk;
    } else if (phase === 1) {
      // Sparse words (2..5 words, 1..4 non-zero bytes per word) -> triggers tags 0x01..0xFE
      const words = 2 + (rng() % 4);
      for (let w = 0; w < words && p < targetLen; w++) {
        const mask = 1 + (rng() % 254); // avoid 0x00 and 0xFF
        for (let b = 0; b < 8 && p < targetLen; b++) {
          if (((mask >> b) & 1) !== 0) {
            buf[p] = 1 + (rng() % 255);
          }
          p++;
        }
      }
    } else {
      // Dense literal run (2..6 words with 0 or 1 zero byte per word) -> triggers tag 0xFF runs
      const words = 2 + (rng() % 5);
      for (let w = 0; w < words && p < targetLen; w++) {
        const zeroSlot = w === 0 ? -1 : (rng() % 3 === 0 ? (rng() % 8) : -1);
        for (let b = 0; b < 8 && p < targetLen; b++) {
          buf[p] = b === zeroSlot ? 0 : 1 + (rng() % 255);
          p++;
        }
      }
    }
    phase = (phase + 1) % 3;
  }
  return buf;
}

function buildMetrics(rng, msgIdx) {
  // 28..76 u32 values (exercises both odd and even lengths, sparse + zero + dense patterns)
  const count = 28 + (rng() % 49);
  const out = new Uint32Array(count);
  for (let j = 0; j < count; j++) {
    const mode = (msgIdx + j) % 5;
    if (mode === 0) {
      out[j] = 0; // zero slots for packed zero-runs
    } else if (mode === 1 || mode === 2) {
      out[j] = (rng() % 4096) >>> 0; // sparse u32 (upper 2 bytes zero)
    } else if (mode === 3) {
      out[j] = ((1 + (rng() % 255)) | ((1 + (rng() % 255)) << 8) | ((1 + (rng() % 255)) << 16) | ((1 + (rng() % 255)) << 24)) >>> 0;
    } else {
      out[j] = rng() >>> 0;
    }
  }
  return out;
}

function encodeCanonicalMessage(rec) {
  const textBytes = Buffer.from(rec.name, "utf8");
  const textWireLen = textBytes.length + 1; // trailing NUL
  const w0 = roundBytesUpToWords(textWireLen);
  const w1 = roundBytesUpToWords(rec.payload.length);
  const w2 = roundBytesUpToWords(rec.metrics.length * 4);

  // Word 0: root struct pointer
  // Words 1..4: data section (3 words)
  // Words 4..7: pointer section (3 pointers)
  // Words 7..7+w0: name (Text)
  // Words 7+w0..7+w0+w1: payload (Data)
  // Words 7+w0+w1..7+w0+w1+w2: metrics (List(FourBytes))
  const seg0Words = 7 + w0 + w1 + w2;
  const totalBytes = 8 + seg0Words * 8;
  const buf = Buffer.alloc(totalBytes, 0);

  // Standard stream framing header (1 segment)
  buf.writeUInt32LE(0, 0); // segment_count - 1 = 0
  buf.writeUInt32LE(seg0Words >>> 0, 4);

  const S = 8; // start of segment 0

  // Word 0: Struct pointer (offset_from_next = 0 -> word 1, data_words = 3, ptr_count = 3)
  buf.writeUInt32LE(0, S + 0);
  buf.writeUInt32LE((3 | (3 << 16)) >>> 0, S + 4);

  // Word 1 (u64 slot 0): id
  buf.writeBigUInt64LE(rec.id, S + 8);

  // Word 2 (u32 slot 2 = bytes 8..12, bit 96 = byte 12 bit 0): flags + active
  buf.writeUInt32LE(rec.flags >>> 0, S + 16);
  buf[S + 20] = rec.active ? 1 : 0;

  // Word 3 (f64 slot 2 = bytes 16..24): score (strictly non-zero for canonicality)
  buf.writeDoubleLE(rec.score, S + 24);
  const scoreBits = buf.readBigUInt64LE(S + 24);
  if (scoreBits === 0n) {
    throw new Error("score bits must be non-zero for canonical struct");
  }

  // Word 4 (Pointer 0): Text at word 7 -> offset_from_next = 7 - (4 + 1) = 2
  const p0Lo = ((2 << 2) | 1) >>> 0;
  const p0Hi = (((textWireLen << 3) | 2) >>> 0); // ElementSize.Byte = 2
  buf.writeUInt32LE(p0Lo, S + 32);
  buf.writeUInt32LE(p0Hi, S + 36);

  // Word 5 (Pointer 1): Data at word 7 + w0 -> offset_from_next = (7 + w0) - (5 + 1) = 1 + w0
  const p1Lo = ((((1 + w0) << 2) | 1) >>> 0);
  const p1Hi = (((rec.payload.length << 3) | 2) >>> 0); // ElementSize.Byte = 2
  buf.writeUInt32LE(p1Lo, S + 40);
  buf.writeUInt32LE(p1Hi, S + 44);

  // Word 6 (Pointer 2): List(FourBytes) at word 7 + w0 + w1 -> offset_from_next = w0 + w1
  const p2Lo = ((((w0 + w1) << 2) | 1) >>> 0);
  const p2Hi = (((rec.metrics.length << 3) | 4) >>> 0); // ElementSize.FourBytes = 4
  buf.writeUInt32LE(p2Lo, S + 48);
  buf.writeUInt32LE(p2Hi, S + 52);

  // Copy Text (NUL and trailing word padding are already 0)
  textBytes.copy(buf, S + 7 * 8);

  // Copy Data (trailing word padding is already 0)
  rec.payload.copy(buf, S + (7 + w0) * 8);

  // Write metrics u32 LE array (trailing u32 padding if odd length is already 0)
  const metricsOff = S + (7 + w0 + w1) * 8;
  for (let j = 0; j < rec.metrics.length; j++) {
    buf.writeUInt32LE(rec.metrics[j] >>> 0, metricsOff + j * 4);
  }

  return { buf, textBytes, scoreBits };
}

function main() {
  const rng = makeRng(0x60ca9101);
  const chunks = [];

  // Container header (8 bytes): magic "CPNP" + msg_count u32 LE
  const hdr = Buffer.alloc(8, 0);
  hdr.write("CPNP", 0, "ascii");
  hdr.writeUInt32LE(MSG_COUNT, 4);
  chunks.push(hdr);

  let oracleHash = mix64(FNV_OFFSET, BigInt(MSG_COUNT));
  let totalUnpackedBytes = 0;
  let totalPackedBytes = 0;
  let totalZeroRuns = 0;
  let totalLitRuns = 0;
  let totalTaggedWords = 0;

  for (let i = 0; i < MSG_COUNT; i++) {
    const hi = BigInt((0x10000000 + i * 7919) >>> 0);
    const lo = BigInt(rng() >>> 0);
    const id = ((hi << 32n) | lo) | 1n; // strictly non-zero u64
    const flags = (i % 4 === 0)
      ? ((i << 8) | (rng() & 0xff)) >>> 0
      : rng() >>> 0;
    const active = ((i ^ (flags & 1)) & 1) === 1;
    const sign = (i % 3 === 0) ? -1.0 : 1.0;
    const score = sign * (1.25 + ((i * 37 + (rng() % 997)) / 64.0));
    const prefix = PREFIXES[i % PREFIXES.length];
    const suffix = SUFFIXES[(i + (rng() % SUFFIXES.length)) % SUFFIXES.length];
    const name = `${prefix}/${suffix}-${String(i).padStart(3, "0")}`;
    const payload = buildPayload(rng, i);
    const metrics = buildMetrics(rng, i);

    const { buf, textBytes, scoreBits } = encodeCanonicalMessage({
      id,
      flags,
      active,
      score,
      name,
      payload,
      metrics,
    });

    // Record header (8 bytes LE): byte_len: u32, reserved: u32 = 0 (preserves 8-byte alignment)
    const recHdr = Buffer.alloc(8, 0);
    recHdr.writeUInt32LE(buf.length >>> 0, 0);
    recHdr.writeUInt32LE(0, 4);
    chunks.push(recHdr, buf);

    // Independent oracle fold matching blood/kernel.blood & rust/src/kernel.rs
    const packed = capnpPack(buf);
    totalUnpackedBytes += buf.length;
    totalPackedBytes += packed.bytes.length;
    totalZeroRuns += packed.zeroRuns;
    totalLitRuns += packed.litRuns;
    totalTaggedWords += packed.taggedWords;

    oracleHash = mix64(oracleHash, BigInt(packed.bytes.length));
    oracleHash = foldBytes64(oracleHash, packed.bytes);

    oracleHash = mix64(oracleHash, id);
    oracleHash = mix64(oracleHash, BigInt(flags >>> 0));
    oracleHash = mix64(oracleHash, active ? 1n : 0n);
    oracleHash = mix64(oracleHash, scoreBits);
    oracleHash = foldBytes64(mix64(oracleHash, BigInt(textBytes.length)), textBytes);
    oracleHash = foldBytes64(mix64(oracleHash, BigInt(payload.length)), payload);
    oracleHash = mix64(oracleHash, BigInt(metrics.length));
    for (let j = 0; j < metrics.length; j++) {
      oracleHash = mix64(oracleHash, BigInt(metrics[j] >>> 0));
    }
  }

  oracleHash = mix64(oracleHash, BigInt(MSG_COUNT));

  const out = Buffer.concat(chunks);
  const outPath = path.join(__dirname, "fixture.bin");
  fs.writeFileSync(outPath, out);

  const sha256 = createHash("sha256").update(out).digest("hex");
  const hexChecksum = "0x" + oracleHash.toString(16).padStart(16, "0");
  const ratio = ((totalPackedBytes / totalUnpackedBytes) * 100).toFixed(2);
  console.log(
    `wrote ${outPath} (${out.length} bytes, ${MSG_COUNT} msgs, sha256=${sha256})\n` +
    `  unpacked=${totalUnpackedBytes}B -> packed=${totalPackedBytes}B (${ratio}%), ` +
    `zero_runs=${totalZeroRuns}, lit_runs=${totalLitRuns}, tagged=${totalTaggedWords}\n` +
    `  oracle_checksum=${hexChecksum} (${oracleHash.toString(10)})`
  );
}

main();
