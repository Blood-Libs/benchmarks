#!/usr/bin/env node
// Deterministic fixture generator for Blood vs Rust `321-miniz-oxide` benchmark.
// Zero Math.random(), zero wall-clock timestamps; produces bit-identical
// `fixture.bin` on every invocation and prints the independent BigInt FNV-1a
// oracle checksums for both `fixture.bin` and the compact inline smoke vector.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, deflateSync, inflateRawSync, inflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

// Deterministic xorshift64* PRNG
function makeRng(seed) {
  let s = BigInt(seed) & MASK64;
  return () => {
    s ^= s >> 12n;
    s = (s ^ ((s << 25n) & MASK64)) & MASK64;
    s ^= s >> 27n;
    return Number(((s * 0x2545f4914f6cdd1dn) & MASK64) >> 56n);
  };
}

function genRandomBytes(len, seed) {
  const next = makeRng(seed);
  const b = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) b[i] = next();
  return b;
}

function genJsonCorpus(targetLen) {
  const parts = [];
  let total = 0;
  let id = 1000;
  const regions = ['us-east-1', 'eu-west-1', 'ap-south-1', 'sa-east-1'];
  const statuses = ['ok', 'cached', 'revalidated', 'queued'];
  while (total < targetLen) {
    const line =
      `{"id":${id},"ts":${1700000000 + id * 7},"region":"${regions[id % 4]}",` +
      `"status":"${statuses[id % 4]}","latency_ms":${(id * 17) % 250},` +
      `"path":"/v2/orders/${id % 97}/items?expand=pricing&currency=USD"}\n`;
    parts.push(line);
    total += line.length;
    id++;
  }
  return Buffer.from(parts.join('')).subarray(0, targetLen);
}

function genSourceCodeCorpus(targetLen) {
  const parts = [];
  let total = 0;
  let fnId = 0;
  while (total < targetLen) {
    const snippet =
      `pub fn process_block_${fnId}(input: &[u8], out: &mut [u8], level: u8) -> usize {\n` +
      `    let mut acc: u32 = 1;\n` +
      `    for (idx, &byte) in input.iter().enumerate() {\n` +
      `        acc = acc.wrapping_add((byte as u32) ^ (idx as u32));\n` +
      `        if idx < out.len() { out[idx] = byte.wrapping_add(level); }\n` +
      `    }\n` +
      `    (acc as usize) & 0xFFFF\n` +
      `}\n\n`;
    parts.push(snippet);
    total += snippet.length;
    fnId++;
  }
  return Buffer.from(parts.join('')).subarray(0, targetLen);
}

function genHtmlLogCorpus(targetLen) {
  const parts = [];
  let total = 0;
  let i = 0;
  const agents = [
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
    'curl/8.7.1',
    'BloodBenchClient/0.1',
  ];
  while (total < targetLen) {
    const row =
      `<tr data-req="${i}"><td>2026-12-31T12:${String(i % 60).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}Z</td>` +
      `<td>GET /assets/bundle-${i % 19}.wasm</td><td>200</td><td>${1024 + (i * 131) % 8192}</td>` +
      `<td>${agents[i % 3]}</td></tr>\n`;
    parts.push(row);
    total += row.length;
    i++;
  }
  return Buffer.from(parts.join('')).subarray(0, targetLen);
}

function genTelemetryRleCorpus(targetLen) {
  const b = Buffer.allocUnsafe(targetLen);
  let pos = 0;
  let seq = 0;
  while (pos < targetLen) {
    const kind = seq % 4;
    const run = Math.min(targetLen - pos, 12 + (seq * 19) % 48);
    if (kind === 0) {
      b.fill(0x00, pos, pos + run);
    } else if (kind === 1) {
      b.fill(0x41 + (seq % 16), pos, pos + run);
    } else if (kind === 2) {
      for (let k = 0; k < run; k++) b[pos + k] = (k & 1) ? 0x55 : 0xAA;
    } else {
      for (let k = 0; k < run; k++) b[pos + k] = 0x30 + (k % 4);
    }
    pos += run;
    seq++;
  }
  return b;
}

function genMixedMultiBlockCorpus(len) {
  // 36 KiB mixed corpus with compressible prefix, random middle, and distant 32 KiB match
  const b = Buffer.allocUnsafe(len);
  const p1 = genJsonCorpus(12288);
  const p2 = genRandomBytes(12288, 0x123456789abcdef1n);
  const p3 = genSourceCodeCorpus(len - 24576);
  p1.copy(b, 0);
  p2.copy(b, 12288);
  p3.copy(b, 24576);
  // Copy 512 bytes from offset 256 to offset 256 + 32768 (exact 32 KiB distance match)
  b.copy(b, 33024, 256, 768);
  return b;
}

function encodeFixture(inflateItems, roundtripItems, invalidItems) {
  const parts = [];
  const hdr = Buffer.alloc(20);
  hdr.write('MZ01', 0, 4, 'ascii');
  hdr.writeUInt32LE(inflateItems.length, 4);
  hdr.writeUInt32LE(roundtripItems.length, 8);
  hdr.writeUInt32LE(invalidItems.length, 12);
  hdr.writeUInt32LE(1, 16);
  parts.push(hdr);

  let h = FNV_OFFSET;

  // Phase 1: pre-compressed inflate streams
  for (const item of inflateItems) {
    // Sanity check with Node zlib
    const verify = item.isZlib ? inflateSync(item.comp) : inflateRawSync(item.comp);
    if (!verify.equals(item.raw)) {
      throw new Error(`Phase 1 self-check failed for ${item.name}`);
    }
    const rec = Buffer.alloc(12);
    rec[0] = item.isZlib ? 1 : 0;
    rec.writeUInt32LE(item.raw.length, 4);
    rec.writeUInt32LE(item.comp.length, 8);
    parts.push(rec, item.comp);

    h = mix(h, item.raw.length);
    h = foldBytes(h, item.raw);
  }

  // Phase 2: deflate + round-trip inflate raw payloads
  for (const item of roundtripItems) {
    const rec = Buffer.alloc(8);
    rec[0] = item.isZlib ? 1 : 0;
    rec[1] = item.level;
    rec[2] = item.compressible ? 1 : 0;
    rec[3] = 0;
    rec.writeUInt32LE(item.raw.length, 4);
    parts.push(rec, item.raw);

    h = mix(h, 1);
    h = mix(h, item.raw.length);
    h = foldBytes(h, item.raw);
  }

  // Phase 3: malformed / corrupted stream rejection
  for (const item of invalidItems) {
    const rec = Buffer.alloc(8);
    rec[0] = item.isZlib ? 1 : 0;
    rec.writeUInt32LE(item.bytes.length, 4);
    parts.push(rec, item.bytes);

    h = mix(h, 0);
  }

  h = mix(h, inflateItems.length);
  h = mix(h, roundtripItems.length);
  h = mix(h, invalidItems.length);
  if (h === REJECTED) h ^= 1n;

  return { buf: Buffer.concat(parts), oracleChecksum: h };
}

// ---------------------------------------------------------------------------
// Build Main Benchmark Fixture (~120 KiB inflate + ~60 KiB deflate+roundtrip + 12 invalid)
// ---------------------------------------------------------------------------

const json16k = genJsonCorpus(16384);
const code16k = genSourceCodeCorpus(16384);
const html20k = genHtmlLogCorpus(20480);
const rle20k = genTelemetryRleCorpus(20480);
const fixedSmall = Buffer.from('The quick brown fox jumps over the lazy dog! 123');
const stored4k = genRandomBytes(4096, 0xfeedfacecafebeefn);
const incomp8k = genRandomBytes(8192, 0xa5a55a5af00dbaben);
const mixed36k = genMixedMultiBlockCorpus(36864);

const inflateItems = [
  { name: 'json_16k_zlib_l6', isZlib: true, raw: json16k, comp: deflateSync(json16k, { level: 6 }) },
  { name: 'code_16k_raw_l6', isZlib: false, raw: code16k, comp: deflateRawSync(code16k, { level: 6 }) },
  { name: 'html_20k_zlib_l9', isZlib: true, raw: html20k, comp: deflateSync(html20k, { level: 9 }) },
  { name: 'rle_20k_raw_l1', isZlib: false, raw: rle20k, comp: deflateRawSync(rle20k, { level: 1 }) },
  { name: 'fixed_48b_raw_l6', isZlib: false, raw: fixedSmall, comp: deflateRawSync(fixedSmall, { level: 6 }) },
  { name: 'stored_4k_zlib_l0', isZlib: true, raw: stored4k, comp: deflateSync(stored4k, { level: 0 }) },
  { name: 'incomp_8k_raw_l6', isZlib: false, raw: incomp8k, comp: deflateRawSync(incomp8k, { level: 6 }) },
  { name: 'mixed_36k_zlib_l6', isZlib: true, raw: mixed36k, comp: deflateSync(mixed36k, { level: 6 }) },
];

const roundtripItems = [
  { name: 'rt_json_12k_raw_l1', isZlib: false, level: 1, compressible: true, raw: genJsonCorpus(12288) },
  { name: 'rt_code_12k_zlib_l6', isZlib: true, level: 6, compressible: true, raw: genSourceCodeCorpus(12288) },
  { name: 'rt_html_16k_raw_l6', isZlib: false, level: 6, compressible: true, raw: genHtmlLogCorpus(16384) },
  { name: 'rt_rle_12k_zlib_l1', isZlib: true, level: 1, compressible: true, raw: genTelemetryRleCorpus(12288) },
  { name: 'rt_rand_8k_raw_l6', isZlib: false, level: 6, compressible: false, raw: genRandomBytes(8192, 0x0badc0de12345678n) },
];

const invalidItems = [
  // Raw DEFLATE invalid vectors (from RFC 1951 & miniz_oxide bogus_input)
  { isZlib: false, bytes: Buffer.from([]) },
  { isZlib: false, bytes: Buffer.from([0x06]) },
  { isZlib: false, bytes: Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00]) },
  { isZlib: false, bytes: Buffer.from([0x4d, 0xff, 0xff, 0x4d, 0x2a, 0xad, 0xad, 0xad, 0xad, 0xad, 0xad, 0xad, 0xcd, 0xcd, 0xcd, 0x4d]) },
  { isZlib: false, bytes: Buffer.from([0x04, 0x00, 0xfe, 0xff]) },
  { isZlib: false, bytes: Buffer.from([0x0c, 0xc0, 0x81, 0x00, 0x00, 0x00, 0x00, 0x00, 0x90, 0xff, 0x6b, 0x04, 0x00]) },
  // Zlib invalid vectors (bad header / FDICT / Adler-32 mismatch)
  { isZlib: true, bytes: Buffer.from([]) },
  { isZlib: true, bytes: Buffer.from([0x77, 0x85]) },
  { isZlib: true, bytes: Buffer.from([0x88, 0x98]) },
  { isZlib: true, bytes: Buffer.from([0x78, 0x98]) },
  { isZlib: true, bytes: Buffer.from([0x78, 0xbb, 0x00, 0x00, 0x00, 0x00]) },
  { isZlib: true, bytes: Buffer.from([120, 156, 243, 72, 205, 201, 201, 215, 81, 168, 202, 201, 76, 82, 4, 0, 27, 101, 4, 20]) },
];

const mainFix = encodeFixture(inflateItems, roundtripItems, invalidItems);
writeFileSync(OUT_PATH, mainFix.buf);
const sha256 = createHash('sha256').update(mainFix.buf).digest('hex');

// Also compute independent oracle checksum for the compact smoke fixture in blood/kernel.blood
const smokeRaw1 = Buffer.from('Hello, zlib!');
const smokeRaw2 = Buffer.from('Deflate late');
const smokeRt1 = Buffer.from('alpha beta gamma alpha beta gamma alpha beta gamma 0123456789');
const smokeRt2 = Buffer.from('ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZzzzzzzzzzzzzzzzz');
const smokeFix = encodeFixture(
  [
    { name: 'smoke_zlib', isZlib: true, raw: smokeRaw1, comp: Buffer.from([120, 156, 243, 72, 205, 201, 201, 215, 81, 168, 202, 201, 76, 82, 4, 0, 27, 101, 4, 19]) },
    { name: 'smoke_raw', isZlib: false, raw: smokeRaw2, comp: Buffer.from([0x73, 0x49, 0x4d, 0xcb, 0x49, 0x2c, 0x49, 0x55, 0x00, 0x11, 0x00]) },
  ],
  [
    { name: 'smoke_rt1', isZlib: false, level: 1, compressible: true, raw: smokeRt1 },
    { name: 'smoke_rt2', isZlib: true, level: 6, compressible: true, raw: smokeRt2 },
  ],
  [
    { isZlib: false, bytes: Buffer.from([0x06]) },
    { isZlib: true, bytes: Buffer.from([0x78, 0x98]) },
  ],
);

const totalInfPlain = inflateItems.reduce((a, x) => a + x.raw.length, 0);
const totalInfComp = inflateItems.reduce((a, x) => a + x.comp.length, 0);
const totalRtRaw = roundtripItems.reduce((a, x) => a + x.raw.length, 0);

console.log(`wrote ${OUT_PATH}`);
console.log(`fixture_bytes=${mainFix.buf.length} sha256=${sha256}`);
console.log(`phase1_inflate: streams=${inflateItems.length} comp_bytes=${totalInfComp} plain_bytes=${totalInfPlain}`);
console.log(`phase2_roundtrip: streams=${roundtripItems.length} raw_bytes=${totalRtRaw}`);
console.log(`phase3_invalid: streams=${invalidItems.length}`);
console.log(`fixture_oracle_checksum=0x${mainFix.oracleChecksum.toString(16).padStart(16, '0')}`);
console.log(`smoke_oracle_checksum=0x${smokeFix.oracleChecksum.toString(16).padStart(16, '0')}`);
