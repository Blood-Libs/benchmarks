#!/usr/bin/env node
// Deterministic fixture generator and independent Apache Thrift wire oracle for 114-thrift-wire.
// Produces 360 realistic Thrift RPC messages (180 TCompactProtocol + 180 TBinaryProtocol,
// u32 LE length-prefixed, ~140 KiB total) exercising every wire type, ZigZag varints,
// field-ID delta & long headers, inline bools, IEEE-754 BE vs LE doubles, UTF-8 strings,
// raw non-UTF-8 binary blobs, 16-byte UUIDs, list<i32>, set<string>, map<string, i64>,
// nested structs, and unknown skipped fields.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (SplitMix64-based, zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x9e3779b97f4a7c15n;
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
function nextI8() {
  const v = nextU32() & 0xff;
  return v >= 128 ? v - 256 : v;
}
function nextI16() {
  const mode = nextRange(4);
  if (mode === 0) return nextRange(64) - 32;
  if (mode === 1) return nextRange(4096) - 2048;
  const v = nextU32() & 0xffff;
  return v >= 32768 ? v - 65536 : v;
}
function nextI32() {
  const mode = nextRange(5);
  if (mode === 0) return nextRange(128) - 64;
  if (mode === 1) return nextRange(16384) - 8192;
  if (mode === 2) return nextRange(2000000) - 1000000;
  const v = nextU32();
  return v >= 0x80000000 ? v - 0x100000000 : v;
}
function nextI64() {
  const mode = nextRange(5);
  if (mode === 0) return BigInt(nextRange(256) - 128);
  if (mode === 1) return BigInt(nextRange(1000000) - 500000);
  if (mode === 2) return -1n * (1n + (nextU64() & 0xffffffffffn));
  const raw = nextU64();
  return raw >= 0x8000000000000000n ? raw - 0x10000000000000000n : raw;
}
function nextFiniteDouble() {
  const base = (nextRange(200000) - 100000) / 137.0;
  const frac = (nextRange(1000) - 500) * 0.000125;
  return base + frac;
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit wrapping oracle (exact HARNESS.md specification)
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
function f64ToBits(v) {
  const b = Buffer.allocUnsafe(8);
  b.writeDoubleLE(v, 0);
  return b.readBigUInt64LE(0);
}

// ---------------------------------------------------------------------------
// Independent Apache Thrift Binary Protocol encoder
// ---------------------------------------------------------------------------
const TTYPE = {
  STOP: 0,
  BOOL: 2,
  I8: 3,
  DOUBLE: 4,
  I16: 6,
  I32: 8,
  I64: 10,
  STRING: 11,
  STRUCT: 12,
  MAP: 13,
  SET: 14,
  LIST: 15,
  UUID: 16,
};

class BinaryEnc {
  constructor() {
    this.chunks = [];
  }
  u8(v) {
    this.chunks.push(Buffer.from([v & 0xff]));
  }
  i16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeInt16BE(v, 0);
    this.chunks.push(b);
  }
  i32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32BE(v, 0);
    this.chunks.push(b);
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.chunks.push(b);
  }
  i64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigInt64BE(BigInt.asIntN(64, v), 0);
    this.chunks.push(b);
  }
  double(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeDoubleBE(v, 0);
    this.chunks.push(b);
  }
  bytes(buf) {
    this.i32(buf.length);
    this.chunks.push(Buffer.from(buf));
  }
  str(s) {
    this.bytes(Buffer.from(s, "utf8"));
  }
  uuid(buf16) {
    this.chunks.push(Buffer.from(buf16));
  }
  msgBegin(name, msgType, seqId) {
    this.u32((0x80010000 | (msgType & 0xff)) >>> 0);
    this.str(name);
    this.i32(seqId);
  }
  fieldBegin(ttype, id) {
    this.u8(ttype);
    this.i16(id);
  }
  fieldStop() {
    this.u8(0);
  }
  bool(v) {
    this.u8(v ? 1 : 0);
  }
  listBegin(elemType, size) {
    this.u8(elemType);
    this.i32(size);
  }
  setBegin(elemType, size) {
    this.u8(elemType);
    this.i32(size);
  }
  mapBegin(kType, vType, size) {
    this.u8(kType);
    this.u8(vType);
    this.i32(size);
  }
  finish() {
    return Buffer.concat(this.chunks);
  }
}

// ---------------------------------------------------------------------------
// Independent Apache Thrift Compact Protocol encoder
// ---------------------------------------------------------------------------
const CTYPE = {
  STOP: 0,
  BOOL_TRUE: 1,
  BOOL_FALSE: 2,
  I8: 3,
  I16: 4,
  I32: 5,
  I64: 6,
  DOUBLE: 7,
  BINARY: 8,
  LIST: 9,
  SET: 10,
  MAP: 11,
  STRUCT: 12,
  UUID: 13,
};

function ttypeToCompactCollection(t) {
  switch (t) {
    case TTYPE.BOOL: return 1;
    case TTYPE.I8: return 3;
    case TTYPE.I16: return 4;
    case TTYPE.I32: return 5;
    case TTYPE.I64: return 6;
    case TTYPE.DOUBLE: return 7;
    case TTYPE.STRING: return 8;
    case TTYPE.LIST: return 9;
    case TTYPE.SET: return 10;
    case TTYPE.MAP: return 11;
    case TTYPE.STRUCT: return 12;
    case TTYPE.UUID: return 13;
    default: throw new Error(`bad ttype ${t}`);
  }
}

function zigzag32(n) {
  const i = n | 0;
  return ((i << 1) ^ (i >> 31)) >>> 0;
}
function zigzag64(n) {
  const i = BigInt.asIntN(64, n);
  return BigInt.asUintN(64, (i << 1n) ^ (i >> 63n));
}

class CompactEnc {
  constructor() {
    this.bytesOut = [];
    this.lastId = 0;
    this.stack = [];
  }
  u8(b) {
    this.bytesOut.push(b & 0xff);
  }
  varint32(v) {
    let n = v >>> 0;
    while (n >= 0x80) {
      this.u8((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    this.u8(n);
  }
  varint64(v) {
    let n = BigInt.asUintN(64, v);
    while (n >= 0x80n) {
      this.u8(Number(n & 0x7fn) | 0x80);
      n >>= 7n;
    }
    this.u8(Number(n));
  }
  msgBegin(name, msgType, seqId) {
    this.u8(0x82);
    this.u8(((msgType & 0x07) << 5) | 0x01);
    this.varint32(seqId >>> 0);
    this.str(name);
    this.lastId = 0;
  }
  structBegin() {
    this.stack.push(this.lastId);
    this.lastId = 0;
  }
  structEnd() {
    this.lastId = this.stack.pop();
  }
  fieldHeader(ct, id) {
    const delta = id - this.lastId;
    if (delta === 15) {
      throw new Error(`Invariant violated: delta === 15 for id=${id}, lastId=${this.lastId}`);
    }
    if (delta > 0 && delta < 15) {
      this.u8((delta << 4) | ct);
    } else {
      this.u8(ct);
      this.varint32(zigzag32(id));
    }
    this.lastId = id;
  }
  fieldBegin(ttype, id) {
    this.fieldHeader(ttypeToCompactCollection(ttype), id);
  }
  boolField(id, val) {
    this.fieldHeader(val ? CTYPE.BOOL_TRUE : CTYPE.BOOL_FALSE, id);
  }
  fieldStop() {
    this.u8(0);
  }
  i8(v) {
    this.u8(v & 0xff);
  }
  i16(v) {
    this.varint32(zigzag32(v));
  }
  i32(v) {
    this.varint32(zigzag32(v));
  }
  i64(v) {
    this.varint64(zigzag64(v));
  }
  double(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeDoubleLE(v, 0);
    for (let i = 0; i < 8; i++) this.u8(b[i]);
  }
  bytes(buf) {
    this.varint32(buf.length);
    for (let i = 0; i < buf.length; i++) this.u8(buf[i]);
  }
  str(s) {
    this.bytes(Buffer.from(s, "utf8"));
  }
  uuid(buf16) {
    for (let i = 0; i < 16; i++) this.u8(buf16[i]);
  }
  listBegin(elemType, size) {
    const ct = ttypeToCompactCollection(elemType);
    if (size <= 14) {
      this.u8((size << 4) | ct);
    } else {
      this.u8(0xf0 | ct);
      this.varint32(size);
    }
  }
  setBegin(elemType, size) {
    this.listBegin(elemType, size);
  }
  mapBegin(kType, vType, size) {
    if (size === 0) {
      this.u8(0);
    } else {
      this.varint32(size);
      this.u8((ttypeToCompactCollection(kType) << 4) | ttypeToCompactCollection(vType));
    }
  }
  finish() {
    return Buffer.from(this.bytesOut);
  }
}

// ---------------------------------------------------------------------------
// Message generator + encoder (with optional unknown skipped fields)
// ---------------------------------------------------------------------------
const METHODS = [
  "ingestTelemetry",
  "recordOrderEvent",
  "syncShardMetrics",
  "dispatchAuditLog",
  "commitLedgerRow",
  "heartbeatNode",
];
const TENANTS = [
  "sa-east-1/SãoPaulo",
  "us-east-1/virginia",
  "eu-central-1/Zürich",
  "ap-northeast-1/東京",
  "ap-southeast-1/singapore",
  "eu-west-1/dublin-edge",
];
const SOURCES = [
  "gateway-alpha",
  "worker-br-02",
  "collector-eu",
  "relay-東京-09",
  "edge-cache-v4",
];
const TAG_POOL = [
  "prod",
  "canary",
  "v2",
  "high-prio",
  "rápido",
  "shard-a",
  "edge",
  "telemetry",
  "strict",
  "audit",
];
const COUNTER_KEYS = [
  "rx_bytes",
  "tx_bytes",
  "cache_hit",
  "db_rows",
  "retries",
  "drop_cnt",
];

function genMessage(idx) {
  const isCompactInput = idx % 2 === 0;
  const msgTypes = [1, 2, 3, 4]; // Call, Reply, Exception, Oneway
  const msgType = msgTypes[idx % 4];
  const seqId = idx % 7 === 0 ? -(idx * 131 + 17) : idx * 97 + 1;
  const name = METHODS[idx % METHODS.length];

  const active = (idx & 1) === 0;
  const priority = nextI8();
  const regionCode = nextI16();
  const eventId = nextI32();
  const timestampDelta = nextI64();
  const score = nextFiniteDouble();
  const tenant = `${TENANTS[idx % TENANTS.length]}#${idx}`;

  // Non-UTF-8 raw binary blob (16..47 bytes)
  const blobLen = 16 + nextRange(32);
  const payloadBlob = Buffer.allocUnsafe(blobLen);
  payloadBlob[0] = 0xff;
  payloadBlob[1] = 0xfe;
  for (let i = 2; i < blobLen; i++) payloadBlob[i] = nextU32() & 0xff;

  const traceId = Buffer.allocUnsafe(16);
  for (let i = 0; i < 16; i++) traceId[i] = nextU32() & 0xff;

  // List<i32> length 4..19 (exercises Compact short <=14 and long >=15)
  const sampleLen = 4 + (idx % 16);
  const samples = [];
  for (let i = 0; i < sampleLen; i++) samples.push(nextI32());

  // Set<string> length 1..4
  const tagLen = 1 + (idx % 4);
  const tags = [];
  for (let i = 0; i < tagLen; i++) {
    tags.push(TAG_POOL[(idx + i * 3) % TAG_POOL.length]);
  }

  // Map<string, i64> length 0..3 (includes empty map every 4th message!)
  const counterLen = idx % 4;
  const counters = [];
  for (let i = 0; i < counterLen; i++) {
    counters.push([COUNTER_KEYS[(idx + i) % COUNTER_KEYS.length], nextI64()]);
  }

  const meta = {
    verified: idx % 3 !== 0,
    retries: nextRange(25) - 5,
    source: SOURCES[(idx * 5) % SOURCES.length],
    latencyMs: Math.abs(nextFiniteDouble()) * 0.125,
    hasUnknown: idx % 3 === 0,
  };

  const flags = nextI32();
  const terminal = idx % 5 === 0;
  const hasUnknownOuter = idx % 2 === 0;

  return {
    isCompactInput,
    name,
    msgType,
    seqId,
    active,
    priority,
    regionCode,
    eventId,
    timestampDelta,
    score,
    tenant,
    payloadBlob,
    traceId,
    samples,
    tags,
    counters,
    meta,
    flags,
    terminal,
    hasUnknownOuter,
  };
}

function encodeBinaryMsg(m, includeUnknown) {
  const e = new BinaryEnc();
  e.msgBegin(m.name, m.msgType, m.seqId);

  e.fieldBegin(TTYPE.BOOL, 1); e.bool(m.active);
  e.fieldBegin(TTYPE.I8, 2); e.u8(m.priority);
  e.fieldBegin(TTYPE.I16, 3); e.i16(m.regionCode);
  e.fieldBegin(TTYPE.I32, 4); e.i32(m.eventId);
  e.fieldBegin(TTYPE.I64, 5); e.i64(m.timestampDelta);
  e.fieldBegin(TTYPE.DOUBLE, 6); e.double(m.score);
  e.fieldBegin(TTYPE.STRING, 7); e.str(m.tenant);
  e.fieldBegin(TTYPE.STRING, 8); e.bytes(m.payloadBlob);
  e.fieldBegin(TTYPE.UUID, 9); e.uuid(m.traceId);

  e.fieldBegin(TTYPE.LIST, 10);
  e.listBegin(TTYPE.I32, m.samples.length);
  for (const s of m.samples) e.i32(s);

  e.fieldBegin(TTYPE.SET, 11);
  e.setBegin(TTYPE.STRING, m.tags.length);
  for (const t of m.tags) e.str(t);

  e.fieldBegin(TTYPE.MAP, 12);
  e.mapBegin(TTYPE.STRING, TTYPE.I64, m.counters.length);
  for (const [k, v] of m.counters) {
    e.str(k);
    e.i64(v);
  }

  e.fieldBegin(TTYPE.STRUCT, 13);
  e.fieldBegin(TTYPE.BOOL, 1); e.bool(m.meta.verified);
  e.fieldBegin(TTYPE.I32, 2); e.i32(m.meta.retries);
  e.fieldBegin(TTYPE.STRING, 4); e.str(m.meta.source);
  e.fieldBegin(TTYPE.DOUBLE, 22); e.double(m.meta.latencyMs);
  if (includeUnknown && m.meta.hasUnknown) {
    // Unknown field 88 inside SubMeta: list<i64> (skipped)
    e.fieldBegin(TTYPE.LIST, 88);
    e.listBegin(TTYPE.I64, 3);
    e.i64(-100n); e.i64(200n); e.i64(-300n);
  }
  e.fieldStop();

  e.fieldBegin(TTYPE.I32, 31); e.i32(m.flags);

  if (includeUnknown && m.hasUnknownOuter) {
    // Unknown field 77: non-UTF-8 binary blob (THRIFT-5928)
    e.fieldBegin(TTYPE.STRING, 77);
    e.bytes(Buffer.from([0xff, 0xfe, 0x80, 0x90, 0xde, 0xad, 0xbe, 0xef, 0x00, 0xca, 0xfe]));
    // Unknown field 95: nested struct with inline bool, i64, list<i32>, map<string, i32>
    e.fieldBegin(TTYPE.STRUCT, 95);
    e.fieldBegin(TTYPE.BOOL, 1); e.bool(true);
    e.fieldBegin(TTYPE.I64, 3); e.i64(-9999999999n);
    e.fieldBegin(TTYPE.LIST, 4);
    e.listBegin(TTYPE.I32, 2); e.i32(-5); e.i32(19);
    e.fieldBegin(TTYPE.MAP, 9);
    e.mapBegin(TTYPE.STRING, TTYPE.I32, 1); e.str("k"); e.i32(7);
    e.fieldStop();
  }

  e.fieldBegin(TTYPE.BOOL, 99); e.bool(m.terminal);
  e.fieldStop();
  return e.finish();
}

function encodeCompactMsg(m, includeUnknown) {
  const e = new CompactEnc();
  e.msgBegin(m.name, m.msgType, m.seqId);
  e.structBegin();

  e.boolField(1, m.active);
  e.fieldBegin(TTYPE.I8, 2); e.i8(m.priority);
  e.fieldBegin(TTYPE.I16, 3); e.i16(m.regionCode);
  e.fieldBegin(TTYPE.I32, 4); e.i32(m.eventId);
  e.fieldBegin(TTYPE.I64, 5); e.i64(m.timestampDelta);
  e.fieldBegin(TTYPE.DOUBLE, 6); e.double(m.score);
  e.fieldBegin(TTYPE.STRING, 7); e.str(m.tenant);
  e.fieldBegin(TTYPE.STRING, 8); e.bytes(m.payloadBlob);
  e.fieldBegin(TTYPE.UUID, 9); e.uuid(m.traceId);

  e.fieldBegin(TTYPE.LIST, 10);
  e.listBegin(TTYPE.I32, m.samples.length);
  for (const s of m.samples) e.i32(s);

  e.fieldBegin(TTYPE.SET, 11);
  e.setBegin(TTYPE.STRING, m.tags.length);
  for (const t of m.tags) e.str(t);

  e.fieldBegin(TTYPE.MAP, 12);
  e.mapBegin(TTYPE.STRING, TTYPE.I64, m.counters.length);
  for (const [k, v] of m.counters) {
    e.str(k);
    e.i64(v);
  }

  e.fieldBegin(TTYPE.STRUCT, 13);
  e.structBegin();
  e.boolField(1, m.meta.verified);
  e.fieldBegin(TTYPE.I32, 2); e.i32(m.meta.retries);
  e.fieldBegin(TTYPE.STRING, 4); e.str(m.meta.source);
  e.fieldBegin(TTYPE.DOUBLE, 22); e.double(m.meta.latencyMs);
  if (includeUnknown && m.meta.hasUnknown) {
    e.fieldBegin(TTYPE.LIST, 88);
    e.listBegin(TTYPE.I64, 3);
    e.i64(-100n); e.i64(200n); e.i64(-300n);
  }
  e.fieldStop();
  e.structEnd();

  e.fieldBegin(TTYPE.I32, 31); e.i32(m.flags);

  if (includeUnknown && m.hasUnknownOuter) {
    e.fieldBegin(TTYPE.STRING, 77);
    e.bytes(Buffer.from([0xff, 0xfe, 0x80, 0x90, 0xde, 0xad, 0xbe, 0xef, 0x00, 0xca, 0xfe]));
    e.fieldBegin(TTYPE.STRUCT, 95);
    e.structBegin();
    e.boolField(1, true);
    e.fieldBegin(TTYPE.I64, 3); e.i64(-9999999999n);
    e.fieldBegin(TTYPE.LIST, 4);
    e.listBegin(TTYPE.I32, 2); e.i32(-5); e.i32(19);
    e.fieldBegin(TTYPE.MAP, 9);
    e.mapBegin(TTYPE.STRING, TTYPE.I32, 1); e.str("k"); e.i32(7);
    e.fieldStop();
    e.structEnd();
  }

  e.boolField(99, m.terminal);
  e.fieldStop();
  e.structEnd();
  return e.finish();
}

function foldOracle(h, m, reencoded) {
  h = mix(h, BigInt(m.msgType));
  h = mix(h, BigInt(m.seqId >>> 0));
  h = foldBytes(h, Buffer.from(m.name, "utf8"));
  h = mix(h, m.active ? 1n : 0n);
  h = mix(h, BigInt(m.priority & 0xff));
  h = mix(h, BigInt(m.regionCode & 0xffff));
  h = mix(h, BigInt(m.eventId >>> 0));
  h = mix(h, BigInt.asUintN(64, m.timestampDelta));
  h = mix(h, f64ToBits(m.score));
  h = foldBytes(h, Buffer.from(m.tenant, "utf8"));
  h = foldBytes(h, m.payloadBlob);
  h = foldBytes(h, m.traceId);
  h = mix(h, BigInt(m.samples.length));
  for (const s of m.samples) h = mix(h, BigInt(s >>> 0));
  h = mix(h, BigInt(m.tags.length));
  for (const t of m.tags) h = foldBytes(h, Buffer.from(t, "utf8"));
  h = mix(h, BigInt(m.counters.length));
  for (const [k, v] of m.counters) {
    h = foldBytes(h, Buffer.from(k, "utf8"));
    h = mix(h, BigInt.asUintN(64, v));
  }
  h = mix(h, m.meta.verified ? 1n : 0n);
  h = mix(h, BigInt(m.meta.retries >>> 0));
  h = foldBytes(h, Buffer.from(m.meta.source, "utf8"));
  h = mix(h, f64ToBits(m.meta.latencyMs));
  h = mix(h, BigInt(m.flags >>> 0));
  h = mix(h, m.terminal ? 1n : 0n);
  h = mix(h, BigInt(reencoded.length));
  h = foldBytes(h, reencoded);
  return h;
}

const MSG_COUNT = 460;
const parts = [];
let oracleHash = FNV_OFFSET;
let compactInputBytes = 0;
let binaryInputBytes = 0;
let reencodedCompactBytes = 0;
let reencodedBinaryBytes = 0;

for (let i = 0; i < MSG_COUNT; i++) {
  const m = genMessage(i);
  const inputWire = m.isCompactInput ? encodeCompactMsg(m, true) : encodeBinaryMsg(m, true);
  const outputWire = m.isCompactInput ? encodeBinaryMsg(m, false) : encodeCompactMsg(m, false);

  if (m.isCompactInput) {
    compactInputBytes += inputWire.length;
    reencodedBinaryBytes += outputWire.length;
  } else {
    binaryInputBytes += inputWire.length;
    reencodedCompactBytes += outputWire.length;
  }

  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32LE(inputWire.length, 0);
  parts.push(lenBuf, inputWire);

  oracleHash = foldOracle(oracleHash, m, outputWire);
}

oracleHash = mix(oracleHash, BigInt(MSG_COUNT));
const fixture = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
console.log(`Generated ${OUT_PATH}`);
console.log(`  messages: ${MSG_COUNT} (${MSG_COUNT / 2} Compact + ${MSG_COUNT / 2} Binary)`);
console.log(`  fixture bytes: ${fixture.length} (Compact in=${compactInputBytes}, Binary in=${binaryInputBytes})`);
console.log(`  re-encoded bytes: Binary out=${reencodedBinaryBytes}, Compact out=${reencodedCompactBytes}`);
console.log(`  SHA-256: ${sha256}`);
console.log(`  Oracle FNV-1a hex: 0x${oracleHash.toString(16).padStart(16, "0")}`);
console.log(`  Oracle FNV-1a dec: ${oracleHash.toString(10)}`);
