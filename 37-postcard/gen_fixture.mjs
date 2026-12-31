#!/usr/bin/env node
// Deterministic fixture generator for 37-postcard benchmark.
// Binary layout (little-endian):
//   Header (4 bytes): [u32 record_count = 200]
//   Per record (TelemetryRecord):
//     [u64 id][i64 delta][u32 seq][i32 temp_milli][u16 flags][u8 active]
//     [u16 label_len][label UTF-8 bytes]
//     [u16 tags_count] { [u16 tag_len][tag UTF-8 bytes] }*
//     [u16 samples_count] { [i32 sample] }*
//     [u8 has_note] (if 1: [u16 note_len][note UTF-8 bytes])
//     [u16 payload_len][payload raw bytes]
//
// Covers full varint width spectrum (1..10 bytes), ZigZag signed boundary values,
// UTF-8 strings, empty/multi-element sequences, Option Some/None, embedded 0x00 runs,
// and >254-byte non-zero payloads exercising COBS 0xFF continuation blocks.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let rngState = 0x37c0_b501;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}

const regions = ["sa-east", "us-east", "eu-west", "ap-ne"];
const tagPool = ["ble", "canary", "edge", "fw2", "gps", "lora", "mqtt", "ota", "prod", "v3"];
const labelTemplates = [
  (i) => `sensor-node-${String(i).padStart(3, "0")}`,
  (i) => `gw-SãoPaulo-${String(i).padStart(3, "0")}`,
  (i) => `telemetry-α-${String(i).padStart(3, "0")}`,
  (i) => `rpc-worker-${regions[i % regions.length]}-${i}`,
];

const N_RECORDS = 200;
const chunks = [];

const hdr = Buffer.alloc(4);
hdr.writeUInt32LE(N_RECORDS, 0);
chunks.push(hdr);

function pushU16(v) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(v, 0);
  chunks.push(b);
}

function pushStr(s) {
  const b = Buffer.from(s, "utf8");
  pushU16(b.length);
  chunks.push(b);
}

const idCases = [
  0n,
  127n,
  128n,
  16383n,
  16384n,
  2_097_151n,
  0xffff_ffffn,
  1_700_000_000_000_000_000n,
  0x7fff_ffff_ffff_ffffn,
  0xffff_ffff_ffff_ffffn,
];

const deltaCases = [
  0n,
  -1n,
  1n,
  -64n,
  64n,
  -65n,
  1_000_000n,
  -1_000_000n,
  5_000_000_000_000n,
  -9_000_000_000_000_000_000n,
];

const flagsCases = [0, 0x0001, 0x007f, 0x0080, 0x3fff, 0x4000, 0xa5c7, 0xffff];

for (let i = 0; i < N_RECORDS; i++) {
  const id =
    i < idCases.length
      ? idCases[i]
      : 1_700_000_000_000_000_000n + BigInt(i) * 1_000_003n + BigInt(nextU32() & 0xffff);
  const delta =
    i < deltaCases.length
      ? deltaCases[i]
      : (i % 2 === 0 ? 1n : -1n) * (BigInt(i * 97 + 13) * BigInt((i % 7) * 10_000 + 1));
  const seq = i === 0 ? 0 : i === 1 ? 0xffff_ffff : (i * 7919 + (nextU32() & 0x3fff)) >>> 0;
  const tempMilli = ((i * 1319) % 165_000) - 40_000;
  const flags = flagsCases[i % flagsCases.length];
  const active = i % 2 === 0 ? 1 : 0;

  const fixed = Buffer.alloc(27);
  fixed.writeBigUInt64LE(id, 0);
  fixed.writeBigInt64LE(delta, 8);
  fixed.writeUInt32LE(seq, 16);
  fixed.writeInt32LE(tempMilli, 20);
  fixed.writeUInt16LE(flags, 24);
  fixed.writeUInt8(active, 26);
  chunks.push(fixed);

  // label
  pushStr(labelTemplates[i % labelTemplates.length](i));

  // tags (0..4)
  const tagCount = i % 5;
  pushU16(tagCount);
  for (let t = 0; t < tagCount; t++) {
    pushStr(tagPool[(i + t * 3) % tagPool.length]);
  }

  // samples (4..23 signed i32 values)
  const sampleCount = 4 + (i % 20);
  pushU16(sampleCount);
  const sbuf = Buffer.alloc(sampleCount * 4);
  for (let s = 0; s < sampleCount; s++) {
    const val = ((i * 31 + s * 997) % 200_000) - 100_000;
    sbuf.writeInt32LE(val, s * 4);
  }
  chunks.push(sbuf);

  // opt_note
  if (i % 3 === 0) {
    chunks.push(Buffer.from([0]));
  } else {
    chunks.push(Buffer.from([1]));
    pushStr(`calib=${(i % 17) - 8};zone=${regions[i % regions.length]};rev=${i}`);
  }

  // payload: mix of short/medium with zeros AND >254B non-zero COBS 0xFF boundary frames
  let plen;
  let pbuf;
  if (i % 20 === 0) {
    // 270 non-zero bytes -> triggers COBS 0xFF full-block continuation
    plen = 270;
    pbuf = Buffer.alloc(plen);
    for (let k = 0; k < plen; k++) {
      pbuf[k] = 1 + ((nextU32() + k) % 254);
    }
  } else if (i % 20 === 5) {
    // Exactly 254 non-zero bytes followed by 0x00 -> tricky COBS 0xFF + 0x01 + 0x01 boundary
    plen = 255;
    pbuf = Buffer.alloc(plen);
    for (let k = 0; k < 254; k++) {
      pbuf[k] = 1 + ((nextU32() + k) % 254);
    }
    pbuf[254] = 0;
  } else {
    plen = 16 + (i % 65);
    pbuf = Buffer.alloc(plen);
    for (let k = 0; k < plen; k++) {
      // Inject ~12% zeros (including consecutive and trailing zeros)
      if ((k + i) % 9 === 0 || (k === plen - 1 && i % 4 === 1)) {
        pbuf[k] = 0;
      } else {
        pbuf[k] = nextU32() & 0xff;
      }
    }
  }
  pushU16(plen);
  chunks.push(pbuf);
}

const out = Buffer.concat(chunks);
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, out);
console.log(`wrote ${outPath}: ${out.length} bytes (${N_RECORDS} TelemetryRecord items)`);
