#!/usr/bin/env node
// Deterministic fixture generator + independent Bincode v2/v1 wire oracle for 101-bincode benchmark.
//
// Binary fixture layout (little-endian):
//   Header (4 bytes): [u32 record_count = 360]
//   Per record (EventRecord):
//     [u64 id][i64 delta][u32 seq][i32 temp_milli][u16 flags]
//     [f64 score][f32 ratio][u8 active][u32 badge_char][6 bytes mac]  (total fixed header = 47 bytes)
//     [u16 label_len][label UTF-8 bytes]
//     [u16 tags_count] { [u16 tag_len][tag UTF-8 bytes] }*
//     [u16 samples_count] { [i32 sample] }*
//     [u8 has_note] (if 1: [u16 note_len][note UTF-8 bytes])
//     [u8 kind_tag]:
//       0 => OrderPlaced { [i64 amount_cents][u32 items] }
//       1 => MetricSample { [f64 value][u16 unit_len][unit UTF-8 bytes] }
//       2 => AuditAlert { [u16 code][u8 fatal][u16 msg_len][msg UTF-8 bytes] }
//       3 => Heartbeat (no payload)
//     [u16 payload_len][payload raw bytes]

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (v & U64_MASK)) * FNV_PRIME) & U64_MASK;
}

function foldBytes(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & U64_MASK;
  }
  return h;
}

// --- Independent Bincode 2.0 wire oracle (standard = LE+Varint, legacy = LE+Fixint) ---

function zigzagI64(v) {
  // v is signed BigInt in i64 range
  const u = BigInt.asUintN(64, v);
  const mask = v < 0n ? U64_MASK : 0n;
  return ((u << 1n) & U64_MASK) ^ mask;
}

function zigzagI32(v) {
  const u = v >>> 0;
  const mask = v < 0 ? 0xffffffff : 0;
  return (((u << 1) >>> 0) ^ mask) >>> 0;
}

function pushVarintU64LE(out, v) {
  const u = BigInt.asUintN(64, v);
  if (u <= 250n) {
    out.push(Number(u));
  } else if (u <= 0xffffn) {
    const n = Number(u);
    out.push(251, n & 0xff, (n >>> 8) & 0xff);
  } else if (u <= 0xffffffffn) {
    const n = Number(u);
    out.push(252, n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
  } else {
    out.push(253);
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(u, 0);
    for (let i = 0; i < 8; i++) out.push(b[i]);
  }
}

function pushFixU16LE(out, v) {
  out.push(v & 0xff, (v >>> 8) & 0xff);
}
function pushFixU32LE(out, v) {
  const u = v >>> 0;
  out.push(u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff);
}
function pushFixU64LE(out, v) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt.asUintN(64, v), 0);
  for (let i = 0; i < 8; i++) out.push(b[i]);
}
function pushF64LE(out, v) {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(v, 0);
  for (let i = 0; i < 8; i++) out.push(b[i]);
}
function pushF32LE(out, v) {
  const b = Buffer.alloc(4);
  b.writeFloatLE(v, 0);
  for (let i = 0; i < 4; i++) out.push(b[i]);
}

function encodeBincodeRecord(rec, legacy) {
  const out = [];
  const writeU64 = (v) => (legacy ? pushFixU64LE(out, v) : pushVarintU64LE(out, v));
  const writeI64 = (v) => (legacy ? pushFixU64LE(out, v) : pushVarintU64LE(out, zigzagI64(v)));
  const writeU32 = (v) => (legacy ? pushFixU32LE(out, v) : pushVarintU64LE(out, BigInt(v >>> 0)));
  const writeI32 = (v) => (legacy ? pushFixU32LE(out, v) : pushVarintU64LE(out, BigInt(zigzagI32(v))));
  const writeU16 = (v) => (legacy ? pushFixU16LE(out, v) : pushVarintU64LE(out, BigInt(v & 0xffff)));
  const writeStr = (s) => {
    const b = Buffer.from(s, "utf8");
    writeU64(BigInt(b.length));
    for (let i = 0; i < b.length; i++) out.push(b[i]);
  };

  writeU64(rec.id);
  writeI64(rec.delta);
  writeU32(rec.seq);
  writeI32(rec.tempMilli);
  writeU16(rec.flags);
  pushF64LE(out, rec.score);
  pushF32LE(out, rec.ratio);
  out.push(rec.active ? 1 : 0);
  const charBuf = Buffer.from(String.fromCodePoint(rec.badge), "utf8");
  for (let i = 0; i < charBuf.length; i++) out.push(charBuf[i]);
  for (let i = 0; i < 6; i++) out.push(rec.mac[i]);
  writeStr(rec.label);
  writeU64(BigInt(rec.tags.length));
  for (const t of rec.tags) writeStr(t);
  writeU64(BigInt(rec.samples.length));
  for (const s of rec.samples) writeI32(s);
  if (rec.optNote === null) {
    out.push(0);
  } else {
    out.push(1);
    writeStr(rec.optNote);
  }
  // EventKind enum (discriminant is u32 via IntEncoding)
  writeU32(rec.kind.tag);
  if (rec.kind.tag === 0) {
    writeI64(rec.kind.amountCents);
    writeU32(rec.kind.items);
  } else if (rec.kind.tag === 1) {
    pushF64LE(out, rec.kind.value);
    writeStr(rec.kind.unit);
  } else if (rec.kind.tag === 2) {
    writeU16(rec.kind.code);
    out.push(rec.kind.fatal ? 1 : 0);
    writeStr(rec.kind.msg);
  }
  writeU64(BigInt(rec.payload.length));
  for (let i = 0; i < rec.payload.length; i++) out.push(rec.payload[i]);

  return Uint8Array.from(out);
}

function f64Bits(v) {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(v, 0);
  return b.readBigUInt64LE(0);
}

function f32Bits(v) {
  const b = Buffer.alloc(4);
  b.writeFloatLE(v, 0);
  return BigInt(b.readUInt32LE(0));
}

// --- Deterministic PRNG & record generation ---

let rngState = 0x101b_c0de;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}

const regions = ["sa-east", "us-east", "eu-west", "ap-ne"];
const tagPool = ["bincode", "canary", "edge", "fw2", "order", "pay", "prod", "rpc", "v2", "zero"];
const unitPool = ["ms", "MiB/s", "°C", "req/s", "µs"];
const badgePool = [0x41, 0x7a, 0x00e9, 0x03b1, 0x6587, 0x26a1, 0x1f680, 0x1f980]; // 1B, 2B, 3B, 4B UTF-8
const labelTemplates = [
  (i) => `ord-${String(i).padStart(4, "0")}`,
  (i) => `gw-SãoPaulo-${String(i).padStart(3, "0")}`,
  (i) => `telemetry-α-${String(i).padStart(3, "0")}`,
  (i) => `checkout-worker-${regions[i % regions.length]}-shard-${i}`,
];

const idCases = [
  0n,
  1n,
  250n,
  251n,
  65535n,
  65536n,
  0xffffffffn,
  0x100000000n,
  1_700_000_000_000_000_000n,
  0xffffffffffffffffn,
];
const deltaCases = [
  0n,
  -1n,
  1n,
  -125n,
  125n,
  -126n,
  126n,
  -32768n,
  3_000_000_000n,
  -9_000_000_000_000_000_000n,
];
const flagsCases = [0, 1, 250, 251, 300, 0x3fff, 0xa5c7, 0xffff];

const N_RECORDS = 360;
const records = [];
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

for (let i = 0; i < N_RECORDS; i++) {
  const id =
    i < idCases.length
      ? idCases[i]
      : i % 3 === 0
        ? BigInt(i % 251)
        : i % 3 === 1
          ? BigInt(251 + ((i * 97) % 60000))
          : 1_700_000_000_000_000_000n + BigInt(i) * 1_000_003n + BigInt(nextU32() & 0xffff);

  const delta =
    i < deltaCases.length
      ? deltaCases[i]
      : i % 4 === 0
        ? BigInt((i % 240) - 120)
        : (i % 2 === 0 ? 1n : -1n) * (BigInt(i * 97 + 13) * BigInt((i % 7) * 10_000 + 1));

  const seq =
    i === 0
      ? 0
      : i === 1
        ? 250
        : i === 2
          ? 251
          : i === 3
            ? 0xffffffff
            : i % 2 === 0
              ? i % 250
              : (i * 7919 + (nextU32() & 0x3ffff)) >>> 0;

  const tempMilli = ((i * 1319) % 165_000) - 40_000;
  const flags = flagsCases[i % flagsCases.length];
  const score = ((i * 17 - 1500) / 8.0) + (i % 5) * 0.125; // exact binary64 fractions
  const ratio = Math.fround(((i % 200) - 100) / 32.0); // exact binary32 fractions
  const active = i % 2 === 0;
  const badge = badgePool[i % badgePool.length];
  const mac = [
    (0x02 + (i & 0xfe)) & 0xff,
    (i * 7) & 0xff,
    (nextU32() >>> 0) & 0xff,
    (nextU32() >>> 8) & 0xff,
    (nextU32() >>> 16) & 0xff,
    i & 0xff,
  ];
  const label = labelTemplates[i % labelTemplates.length](i);

  const tagCount = i % 5;
  const tags = [];
  for (let t = 0; t < tagCount; t++) {
    tags.push(tagPool[(i + t * 3) % tagPool.length]);
  }

  const sampleCount = 4 + (i % 20);
  const samples = [];
  for (let s = 0; s < sampleCount; s++) {
    // Mix of small 1-byte ZigZag ints (-125..125) and larger signed values
    const val =
      s % 2 === 0
        ? ((i * 7 + s * 13) % 240) - 120
        : ((i * 31 + s * 997) % 200_000) - 100_000;
    samples.push(val | 0);
  }

  const optNote =
    i % 3 === 0
      ? null
      : `calib=${(i % 17) - 8};zone=${regions[i % regions.length]};rev=${i}`;

  const kindTag = i % 4;
  let kind;
  if (kindTag === 0) {
    kind = {
      tag: 0,
      amountCents: BigInt((i + 1) * 1999) * (i % 5 === 0 ? -1n : 1n),
      items: (1 + (i % 12)) >>> 0,
    };
  } else if (kindTag === 1) {
    kind = {
      tag: 1,
      value: ((i * 23) % 10_000) / 16.0 - 100.0,
      unit: unitPool[i % unitPool.length],
    };
  } else if (kindTag === 2) {
    kind = {
      tag: 2,
      code: (100 + (i % 500)) & 0xffff,
      fatal: i % 8 === 2,
      msg: `alert-${regions[i % regions.length]}-code-${i}`,
    };
  } else {
    kind = { tag: 3 };
  }

  const plen = 16 + (i % 81);
  const payload = Buffer.alloc(plen);
  for (let k = 0; k < plen; k++) {
    payload[k] = nextU32() & 0xff;
  }

  records.push({
    id,
    delta,
    seq,
    tempMilli,
    flags,
    score,
    ratio,
    active,
    badge,
    mac,
    label,
    tags,
    samples,
    optNote,
    kind,
    payload,
  });
}

// Serialize deterministic fixture binary stream (49-byte fixed header per record)
for (const rec of records) {
  const fixed = Buffer.alloc(49);
  fixed.writeBigUInt64LE(rec.id, 0);
  fixed.writeBigInt64LE(rec.delta, 8);
  fixed.writeUInt32LE(rec.seq, 16);
  fixed.writeInt32LE(rec.tempMilli, 20);
  fixed.writeUInt16LE(rec.flags, 24);
  fixed.writeDoubleLE(rec.score, 26);
  fixed.writeFloatLE(rec.ratio, 34);
  fixed.writeUInt8(rec.active ? 1 : 0, 38);
  fixed.writeUInt32LE(rec.badge, 39);
  for (let m = 0; m < 6; m++) fixed.writeUInt8(rec.mac[m], 43 + m);
  chunks.push(fixed);

  pushStr(rec.label);
  pushU16(rec.tags.length);
  for (const t of rec.tags) pushStr(t);

  pushU16(rec.samples.length);
  const sbuf = Buffer.alloc(rec.samples.length * 4);
  for (let s = 0; s < rec.samples.length; s++) sbuf.writeInt32LE(rec.samples[s], s * 4);
  chunks.push(sbuf);

  if (rec.optNote === null) {
    chunks.push(Buffer.from([0]));
  } else {
    chunks.push(Buffer.from([1]));
    pushStr(rec.optNote);
  }

  chunks.push(Buffer.from([rec.kind.tag]));
  if (rec.kind.tag === 0) {
    const kb = Buffer.alloc(12);
    kb.writeBigInt64LE(rec.kind.amountCents, 0);
    kb.writeUInt32LE(rec.kind.items, 8);
    chunks.push(kb);
  } else if (rec.kind.tag === 1) {
    const kb = Buffer.alloc(8);
    kb.writeDoubleLE(rec.kind.value, 0);
    chunks.push(kb);
    pushStr(rec.kind.unit);
  } else if (rec.kind.tag === 2) {
    const kb = Buffer.alloc(3);
    kb.writeUInt16LE(rec.kind.code, 0);
    kb.writeUInt8(rec.kind.fatal ? 1 : 0, 2);
    chunks.push(kb);
    pushStr(rec.kind.msg);
  }

  pushU16(rec.payload.length);
  chunks.push(rec.payload);
}

const out = Buffer.concat(chunks);
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, out);

// Compute independent oracle FNV-1a digest over all records
let h = FNV_OFFSET;
let totalStdBytes = 0;
let totalLegBytes = 0;
for (const rec of records) {
  const stdWire = encodeBincodeRecord(rec, false);
  totalStdBytes += stdWire.length;
  h = foldBytes(mix(h, BigInt(stdWire.length)), stdWire);
  h = mix(h, BigInt.asUintN(64, rec.id));
  h = mix(h, BigInt.asUintN(64, rec.delta));
  h = mix(h, BigInt(rec.seq >>> 0));
  h = mix(h, f64Bits(rec.score));

  const legWire = encodeBincodeRecord(rec, true);
  totalLegBytes += legWire.length;
  h = foldBytes(mix(h, BigInt(legWire.length)), legWire);
  h = mix(h, BigInt(rec.tempMilli >>> 0));
  h = mix(h, BigInt(rec.flags));
  h = mix(h, f32Bits(rec.ratio));
  h = mix(h, BigInt(rec.badge));
}
h = mix(h, BigInt(N_RECORDS));

const sha256 = crypto.createHash("sha256").update(out).digest("hex");
console.log(
  `wrote ${outPath}: ${out.length} bytes (${N_RECORDS} EventRecord items, std_wire=${totalStdBytes}B, legacy_wire=${totalLegBytes}B)`
);
console.log(`fixture_sha256=${sha256}`);
console.log(`oracle_checksum_dec=${h.toString(10)}`);
console.log(`oracle_checksum_hex=0x${h.toString(16).padStart(16, "0")}`);
