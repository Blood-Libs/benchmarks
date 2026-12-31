#!/usr/bin/env node
// Deterministic Apache Kafka binary wire fixture generator + independent FNV-1a 64-bit oracle
// for benchmark 130-kafka-wire (Blood kafka_wire v0.1.0 vs Rust kafka-protocol 0.19.0).
//
// Stream format (190 frames, ~195 KiB):
//   [u8 kind, u8 api_version, u16_be reserved(0), u32_be kafka_frame_len, <Kafka wire frame>]
//   kind 0: ApiVersionsResponse v3  (40 frames, 30 API keys each, flexible, ResponseHeader v0)
//   kind 1: MetadataResponse v9     (30 frames, 6 brokers + 10 topics x 4 partitions, flexible, ResponseHeader v1)
//   kind 2: ProduceRequest v9       (40 frames, RequestHeader v2, RecordBatch v2 w/ CRC32C + 12 records)
//   kind 3: ProduceResponse v9      (40 frames, ResponseHeader v1, flexible)
//   kind 4: FetchResponse v11       (40 frames, ResponseHeader v0, classic, RecordBatch v2 w/ CRC32C + 16 records)

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (Mulberry32)
// ---------------------------------------------------------------------------
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// ---------------------------------------------------------------------------
// Castagnoli CRC32C (RFC 3720 / Kafka KIP-98)
// ---------------------------------------------------------------------------
const CRC32C_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0x82f63b78 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32C_TABLE[i] = c >>> 0;
}

function crc32c(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32C_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

if (crc32c(Buffer.from("123456789", "ascii")) !== 0xe3069283) {
  throw new Error("CRC32C self-test failed");
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit parity oracle
// ---------------------------------------------------------------------------
const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function mixI16(h, x) {
  return mix(h, BigInt(x & 0xffff));
}

function mixI32(h, x) {
  return mix(h, BigInt(x >>> 0));
}

function mixI64(h, x) {
  return mix(h, BigInt.asUintN(64, BigInt(x)));
}

function mixBool(h, b) {
  return mix(h, b ? 1n : 0n);
}

function foldBytes(h, buf) {
  let out = mix(h, BigInt(buf.length));
  for (let i = 0; i < buf.length; i++) {
    out = mix(out, BigInt(buf[i]));
  }
  return out;
}

function foldStr(h, s) {
  return foldBytes(h, Buffer.from(s, "utf8"));
}

function foldOptBytes(h, bufOrNull) {
  if (bufOrNull === null) return mix(h, 0n);
  return foldBytes(mix(h, 1n), bufOrNull);
}

function foldOptStr(h, sOrNull) {
  if (sOrNull === null) return mix(h, 0n);
  return foldStr(mix(h, 1n), sOrNull);
}

// ---------------------------------------------------------------------------
// Low-level Kafka binary writer
// ---------------------------------------------------------------------------
class WireWriter {
  constructor() {
    this.chunks = [];
    this.length = 0;
  }
  pushBuf(b) {
    this.chunks.push(b);
    this.length += b.length;
  }
  u8(v) {
    this.pushBuf(Buffer.from([v & 0xff]));
  }
  i8(v) {
    const b = Buffer.allocUnsafe(1);
    b.writeInt8(v, 0);
    this.pushBuf(b);
  }
  bool(v) {
    this.u8(v ? 1 : 0);
  }
  i16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeInt16BE(v, 0);
    this.pushBuf(b);
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(v >>> 0, 0);
    this.pushBuf(b);
  }
  i32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32BE(v | 0, 0);
    this.pushBuf(b);
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.pushBuf(b);
  }
  i64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigInt64BE(BigInt(v), 0);
    this.pushBuf(b);
  }
  uvarint(v) {
    let x = v >>> 0;
    const out = [];
    while (x >= 0x80) {
      out.push((x & 0x7f) | 0x80);
      x >>>= 7;
    }
    out.push(x);
    this.pushBuf(Buffer.from(out));
  }
  varint(v) {
    const s = v | 0;
    const zz = ((s << 1) ^ (s >> 31)) >>> 0;
    this.uvarint(zz);
  }
  varlong(v) {
    const s = BigInt.asIntN(64, BigInt(v));
    let zz = BigInt.asUintN(64, (s << 1n) ^ (s >> 63n));
    const out = [];
    while (zz >= 0x80n) {
      out.push(Number((zz & 0x7fn) | 0x80n));
      zz >>= 7n;
    }
    out.push(Number(zz));
    this.pushBuf(Buffer.from(out));
  }
  classicString(s) {
    const b = Buffer.from(s, "utf8");
    this.i16(b.length);
    this.pushBuf(b);
  }
  classicNullableString(s) {
    if (s === null) {
      this.i16(-1);
    } else {
      this.classicString(s);
    }
  }
  compactString(s) {
    const b = Buffer.from(s, "utf8");
    this.uvarint(b.length + 1);
    this.pushBuf(b);
  }
  compactNullableString(s) {
    if (s === null) {
      this.uvarint(0);
    } else {
      this.compactString(s);
    }
  }
  classicNullableBytes(b) {
    if (b === null) {
      this.i32(-1);
    } else {
      this.i32(b.length);
      this.pushBuf(b);
    }
  }
  compactNullableBytes(b) {
    if (b === null) {
      this.uvarint(0);
    } else {
      this.uvarint(b.length + 1);
      this.pushBuf(b);
    }
  }
  emptyTaggedFields() {
    this.uvarint(0);
  }
  toBuffer() {
    return Buffer.concat(this.chunks, this.length);
  }
}

// ---------------------------------------------------------------------------
// RecordBatch v2 encoder + oracle fold
// ---------------------------------------------------------------------------
function encodeRecordBatchV2(batch) {
  const recBufs = [];
  for (const r of batch.records) {
    const rw = new WireWriter();
    rw.i8(0); // record attributes
    rw.varlong(r.timestampDelta);
    rw.varint(r.offsetDelta);
    if (r.key === null) {
      rw.varint(-1);
    } else {
      rw.varint(r.key.length);
      rw.pushBuf(r.key);
    }
    if (r.value === null) {
      rw.varint(-1);
    } else {
      rw.varint(r.value.length);
      rw.pushBuf(r.value);
    }
    rw.varint(r.headers.length);
    for (const [hk, hv] of r.headers) {
      const kb = Buffer.from(hk, "utf8");
      rw.varint(kb.length);
      rw.pushBuf(kb);
      if (hv === null) {
        rw.varint(-1);
      } else {
        rw.varint(hv.length);
        rw.pushBuf(hv);
      }
    }
    const body = rw.toBuffer();
    const wrap = new WireWriter();
    wrap.varint(body.length);
    wrap.pushBuf(body);
    recBufs.push(wrap.toBuffer());
  }
  const recordsBytes = Buffer.concat(recBufs);

  let attributes = 0; // compression = None (0)
  if (batch.timestampType === 1) attributes |= 1 << 3;
  if (batch.transactional) attributes |= 1 << 4;
  if (batch.control) attributes |= 1 << 5;
  if (batch.deleteHorizon) attributes |= 1 << 6;

  // Body covered by CRC32C starts at attributes (offset 21)
  const crcBody = new WireWriter();
  crcBody.i16(attributes);
  crcBody.i32(batch.lastOffsetDelta);
  crcBody.i64(batch.baseTimestamp);
  crcBody.i64(batch.maxTimestamp);
  crcBody.i64(batch.producerId);
  crcBody.i16(batch.producerEpoch);
  crcBody.i32(batch.baseSequence);
  crcBody.i32(batch.records.length);
  crcBody.pushBuf(recordsBytes);
  const crcSlice = crcBody.toBuffer();
  const crcVal = crc32c(crcSlice);

  const batchLength = 4 + 1 + 4 + crcSlice.length; // leaderEpoch + magic + crc + crcSlice
  const full = new WireWriter();
  full.i64(batch.baseOffset);
  full.i32(batchLength);
  full.i32(batch.partitionLeaderEpoch);
  full.i8(2); // magic = 2
  full.u32(crcVal);
  full.pushBuf(crcSlice);
  return full.toBuffer();
}

function foldRecordBatchOracle(h, batch) {
  h = mix(h, 2n); // version / magic = 2
  h = mix(h, 0n); // compression = None (0)
  h = mix(h, BigInt(batch.records.length));
  for (const r of batch.records) {
    h = mixBool(h, batch.transactional);
    h = mixBool(h, batch.control);
    h = mixBool(h, batch.deleteHorizon);
    h = mixI32(h, batch.partitionLeaderEpoch);
    h = mixI64(h, batch.producerId);
    h = mixI16(h, batch.producerEpoch);
    h = mix(h, BigInt(batch.timestampType));
    h = mixI64(h, batch.baseOffset + BigInt(r.offsetDelta));
    h = mixI32(h, (batch.baseSequence + r.offsetDelta) | 0);
    h = mixI64(h, batch.baseTimestamp + r.timestampDelta);
    h = foldOptBytes(h, r.key);
    h = foldOptBytes(h, r.value);
    h = mix(h, BigInt(r.headers.length));
    for (const [hk, hv] of r.headers) {
      h = foldStr(h, hk);
      h = foldOptBytes(h, hv);
    }
  }
  return h;
}

// ---------------------------------------------------------------------------
// Realistic payload helpers
// ---------------------------------------------------------------------------
const STANDARD_API_KEYS = [
  [0, 0, 9], [1, 0, 12], [2, 0, 7], [3, 0, 12], [8, 0, 8], [9, 0, 8],
  [10, 0, 4], [11, 0, 9], [12, 0, 4], [13, 0, 5], [14, 0, 5], [15, 0, 5],
  [16, 0, 4], [17, 0, 1], [18, 0, 3], [19, 0, 7], [20, 0, 6], [21, 0, 2],
  [22, 0, 4], [23, 0, 4], [24, 0, 4], [25, 0, 3], [26, 0, 3], [27, 0, 1],
  [28, 0, 3], [29, 0, 3], [30, 0, 3], [31, 0, 3], [32, 0, 4], [33, 0, 2],
];

const TOPIC_NAMES = [
  "orders.events.v2",
  "payments.settled",
  "inventory.snapshots",
  "telemetry.metrics.raw",
  "users.audit.log",
  "shipping.tracking",
  "fraud.alerts",
  "billing.invoices",
  "search.index.updates",
  "notifications.outbound",
];

const RACKS = ["us-east-1a", "us-east-1b", "us-east-1c", "sa-east-1a", "eu-west-1b", null];
const REGIONS = ["us-east-1", "sa-east-1", "eu-west-1", "ap-northeast-1"];
const SOURCES = ["checkout-svc", "ingest-gw", "ledger-core", "sync-worker"];

function makeRecordsBatch(rng, seqIdx, recordCount) {
  const baseOffset = 1_000_000n + BigInt(seqIdx) * 100n;
  const baseTimestamp = 1_735_600_000_000n + BigInt(seqIdx) * 5_000n;
  let tsAcc = 0n;
  const records = [];
  for (let i = 0; i < recordCount; i++) {
    tsAcc += BigInt((rng() % 250) + 1);
    const hasKey = (i % 7) !== 6;
    const key = hasKey
      ? Buffer.from(`acct-${(rng() % 9000) + 1000}-p${i}`, "utf8")
      : null;
    const valLen = 36 + (rng() % 32);
    const payloadStr = `{"seq":${seqIdx},"i":${i},"amt":${(rng() % 99999) + 1},"tag":"k${(rng() % 899) + 100}"}`;
    const value = (i === recordCount - 1 && (seqIdx % 5) === 4)
      ? null // tombstone record
      : Buffer.from(payloadStr.padEnd(valLen, "_").slice(0, Math.max(valLen, payloadStr.length)), "utf8");

    // Unique header keys per record (guaranteed exact parity with Rust IndexMap)
    const headers = [
      ["trace-id", Buffer.from(`tr-${seqIdx.toString(16)}-${i.toString(16)}-${(rng() & 0xffff).toString(16)}`, "utf8")],
      ["source", Buffer.from(SOURCES[rng() % SOURCES.length], "utf8")],
      ["region", (i % 4 === 3) ? null : Buffer.from(REGIONS[rng() % REGIONS.length], "utf8")],
    ];
    if ((i % 3) === 0) {
      headers.push(["schema-ver", Buffer.from(`v${(rng() % 4) + 1}`, "utf8")]);
    }
    records.push({
      offsetDelta: i,
      timestampDelta: tsAcc,
      key,
      value,
      headers,
    });
  }
  return {
    baseOffset,
    partitionLeaderEpoch: 12 + (seqIdx % 5),
    timestampType: (seqIdx % 4 === 0) ? 1 : 0,
    transactional: (seqIdx % 3 === 1),
    control: false,
    deleteHorizon: (seqIdx % 8 === 7),
    lastOffsetDelta: recordCount - 1,
    baseTimestamp,
    maxTimestamp: baseTimestamp + tsAcc,
    producerId: (seqIdx % 3 === 0) ? -1n : (50_000n + BigInt(seqIdx % 17)),
    producerEpoch: (seqIdx % 3 === 0) ? -1 : (seqIdx % 7),
    baseSequence: (seqIdx % 3 === 0) ? -1 : (seqIdx * 32),
    records,
  };
}

// ---------------------------------------------------------------------------
// Frame builders (each writes exact Kafka wire payload + folds oracle hash)
// ---------------------------------------------------------------------------
function emitApiVersionsResponseV3(rng, idx, h) {
  const corrId = 10_000 + idx;
  const errorCode = (idx % 19 === 18) ? 35 : 0; // occasionally UNSUPPORTED_VERSION
  const throttleMs = (idx % 5) * 15;
  const apiKeys = STANDARD_API_KEYS.map(([k, mn, mx]) => ({
    apiKey: k,
    minVersion: mn,
    maxVersion: mx + (idx % 2 === 0 && k < 4 ? 0 : 0),
  }));
  const includeFeatures = (idx % 2 === 0);
  const supportedFeatures = includeFeatures
    ? [
        { name: "metadata.version", minVersion: 1, maxVersion: 19 },
        { name: "kraft.version", minVersion: 0, maxVersion: 1 },
      ]
    : [];
  const finalizedEpoch = includeFeatures ? (42_000n + BigInt(idx)) : -1n;
  const zkMigrationReady = (idx % 4 === 0);

  const w = new WireWriter();
  // ResponseHeader v0 (KIP-511: ApiVersionsResponse ALWAYS uses header v0!)
  w.i32(corrId);
  // ApiVersionsResponse v3 body
  w.i16(errorCode);
  w.uvarint(apiKeys.length + 1); // CompactArray
  for (const k of apiKeys) {
    w.i16(k.apiKey);
    w.i16(k.minVersion);
    w.i16(k.maxVersion);
    w.emptyTaggedFields();
  }
  w.i32(throttleMs);
  // Tagged fields on ApiVersionsResponse v3 (0: supported_features, 1: finalized_features_epoch, 3: zk_migration_ready)
  const tags = [];
  if (supportedFeatures.length > 0) {
    const tw = new WireWriter();
    tw.uvarint(supportedFeatures.length + 1);
    for (const sf of supportedFeatures) {
      tw.compactString(sf.name);
      tw.i16(sf.minVersion);
      tw.i16(sf.maxVersion);
      tw.emptyTaggedFields();
    }
    tags.push([0, tw.toBuffer()]);
  }
  if (finalizedEpoch !== -1n) {
    const tw = new WireWriter();
    tw.i64(finalizedEpoch);
    tags.push([1, tw.toBuffer()]);
  }
  if (zkMigrationReady) {
    const tw = new WireWriter();
    tw.bool(true);
    tags.push([3, tw.toBuffer()]);
  }
  w.uvarint(tags.length);
  for (const [tag, payload] of tags) {
    w.uvarint(tag);
    w.uvarint(payload.length);
    w.pushBuf(payload);
  }

  // Oracle fold
  h = mix(h, 0n); // kind 0
  h = mix(h, 3n); // version 3
  h = mixI32(h, corrId);
  h = mixI16(h, errorCode);
  h = mix(h, BigInt(apiKeys.length));
  for (const k of apiKeys) {
    h = mixI16(h, k.apiKey);
    h = mixI16(h, k.minVersion);
    h = mixI16(h, k.maxVersion);
  }
  h = mixI32(h, throttleMs);
  h = mix(h, BigInt(supportedFeatures.length));
  for (const sf of supportedFeatures) {
    h = foldStr(h, sf.name);
    h = mixI16(h, sf.minVersion);
    h = mixI16(h, sf.maxVersion);
  }
  h = mixI64(h, finalizedEpoch);
  h = mixBool(h, zkMigrationReady);

  return { kind: 0, version: 3, payload: w.toBuffer(), h };
}

function emitMetadataResponseV9(rng, idx, h) {
  const corrId = 20_000 + idx;
  const throttleMs = (idx % 3) * 10;
  const brokers = [];
  for (let b = 0; b < 6; b++) {
    brokers.push({
      nodeId: 101 + b,
      host: `kafka-b${b}.prod.internal`,
      port: 9092 + (b % 2),
      rack: RACKS[(b + idx) % RACKS.length],
    });
  }
  const clusterId = `cluster-kafka-${(idx % 3) + 1}`;
  const controllerId = 101 + (idx % 6);
  const topics = [];
  for (let t = 0; t < 10; t++) {
    const partitions = [];
    for (let p = 0; p < 4; p++) {
      const leaderIdx = (t + p + idx) % 6;
      const leaderId = 101 + leaderIdx;
      const rep1 = 101 + ((leaderIdx + 1) % 6);
      const rep2 = 101 + ((leaderIdx + 2) % 6);
      const hasOffline = ((t + p + idx) % 9 === 0);
      partitions.push({
        errorCode: 0,
        partitionIndex: p,
        leaderId,
        leaderEpoch: 40 + ((idx + t + p) % 15),
        replicas: [leaderId, rep1, rep2],
        isr: hasOffline ? [leaderId, rep1] : [leaderId, rep1, rep2],
        offline: hasOffline ? [rep2] : [],
      });
    }
    topics.push({
      errorCode: 0,
      name: TOPIC_NAMES[t],
      isInternal: t === 4,
      partitions,
      topicAuthOps: -2147483648,
    });
  }
  const clusterAuthOps = -2147483648;

  const w = new WireWriter();
  // ResponseHeader v1 (flexible)
  w.i32(corrId);
  w.emptyTaggedFields();
  // MetadataResponse v9 body
  w.i32(throttleMs);
  w.uvarint(brokers.length + 1);
  for (const b of brokers) {
    w.i32(b.nodeId);
    w.compactString(b.host);
    w.i32(b.port);
    w.compactNullableString(b.rack);
    w.emptyTaggedFields();
  }
  w.compactNullableString(clusterId);
  w.i32(controllerId);
  w.uvarint(topics.length + 1);
  for (const t of topics) {
    w.i16(t.errorCode);
    w.compactNullableString(t.name);
    w.bool(t.isInternal);
    w.uvarint(t.partitions.length + 1);
    for (const p of t.partitions) {
      w.i16(p.errorCode);
      w.i32(p.partitionIndex);
      w.i32(p.leaderId);
      w.i32(p.leaderEpoch);
      w.uvarint(p.replicas.length + 1);
      for (const r of p.replicas) w.i32(r);
      w.uvarint(p.isr.length + 1);
      for (const r of p.isr) w.i32(r);
      w.uvarint(p.offline.length + 1);
      for (const r of p.offline) w.i32(r);
      w.emptyTaggedFields();
    }
    w.i32(t.topicAuthOps);
    w.emptyTaggedFields();
  }
  w.i32(clusterAuthOps);
  w.emptyTaggedFields();

  // Oracle fold
  h = mix(h, 1n); // kind 1
  h = mix(h, 9n); // version 9
  h = mixI32(h, corrId);
  h = mixI32(h, throttleMs);
  h = mix(h, BigInt(brokers.length));
  for (const b of brokers) {
    h = mixI32(h, b.nodeId);
    h = foldStr(h, b.host);
    h = mixI32(h, b.port);
    h = foldOptStr(h, b.rack);
  }
  h = foldOptStr(h, clusterId);
  h = mixI32(h, controllerId);
  h = mix(h, BigInt(topics.length));
  for (const t of topics) {
    h = mixI16(h, t.errorCode);
    h = foldOptStr(h, t.name);
    h = mixBool(h, t.isInternal);
    h = mix(h, BigInt(t.partitions.length));
    for (const p of t.partitions) {
      h = mixI16(h, p.errorCode);
      h = mixI32(h, p.partitionIndex);
      h = mixI32(h, p.leaderId);
      h = mixI32(h, p.leaderEpoch);
      h = mix(h, BigInt(p.replicas.length));
      for (const r of p.replicas) h = mixI32(h, r);
      h = mix(h, BigInt(p.isr.length));
      for (const r of p.isr) h = mixI32(h, r);
      h = mix(h, BigInt(p.offline.length));
      for (const r of p.offline) h = mixI32(h, r);
    }
    h = mixI32(h, t.topicAuthOps);
  }
  h = mixI32(h, clusterAuthOps);

  return { kind: 1, version: 9, payload: w.toBuffer(), h };
}

function emitProduceRequestV9(rng, idx, h) {
  const corrId = 30_000 + idx;
  const clientId = `producer-node-${idx % 4}`;
  const txnId = (idx % 3 === 1) ? `txn-orders-${idx % 5}` : null;
  const acks = (idx % 2 === 0) ? -1 : 1;
  const timeoutMs = 30_000;
  const topicName = TOPIC_NAMES[idx % TOPIC_NAMES.length];
  const partitionIdx = idx % 4;
  const batch = makeRecordsBatch(rng, idx, 12);
  const batchBytes = encodeRecordBatchV2(batch);

  const w = new WireWriter();
  // RequestHeader v2 (client_id is ALWAYS classic INT16 nullable string!)
  w.i16(0); // ApiKey::Produce
  w.i16(9); // version 9
  w.i32(corrId);
  w.classicNullableString(clientId);
  w.emptyTaggedFields();
  // ProduceRequest v9 body (flexible)
  w.compactNullableString(txnId);
  w.i16(acks);
  w.i32(timeoutMs);
  w.uvarint(1 + 1); // 1 topic
  w.compactString(topicName);
  w.uvarint(1 + 1); // 1 partition
  w.i32(partitionIdx);
  w.compactNullableBytes(batchBytes);
  w.emptyTaggedFields(); // partition tagged fields
  w.emptyTaggedFields(); // topic tagged fields
  w.emptyTaggedFields(); // request tagged fields

  // Oracle fold
  h = mix(h, 2n); // kind 2
  h = mix(h, 9n); // version 9
  h = mixI16(h, 0);
  h = mixI16(h, 9);
  h = mixI32(h, corrId);
  h = foldOptStr(h, clientId);
  h = foldOptStr(h, txnId);
  h = mixI16(h, acks);
  h = mixI32(h, timeoutMs);
  h = mix(h, 1n); // 1 topic
  h = foldStr(h, topicName);
  h = mix(h, 1n); // 1 partition
  h = mixI32(h, partitionIdx);
  h = mix(h, 1n); // records = Some
  h = foldRecordBatchOracle(h, batch);
  h = mix(h, 1n); // 1 RecordBatch decoded

  return { kind: 2, version: 9, payload: w.toBuffer(), h };
}

function emitProduceResponseV9(rng, idx, h) {
  const corrId = 30_000 + idx;
  const topicName = TOPIC_NAMES[idx % TOPIC_NAMES.length];
  const partitionIdx = idx % 4;
  const hasErr = (idx % 10 === 9);
  const errorCode = hasErr ? 2 : 0; // CORRUPT_MESSAGE or NONE
  const baseOffset = 1_000_000n + BigInt(idx) * 100n;
  const logAppendTimeMs = (idx % 4 === 0) ? (1_735_600_000_123n + BigInt(idx)) : -1n;
  const logStartOffset = 500_000n;
  const recordErrors = hasErr ? [{ batchIndex: 3, msg: "invalid timestamp delta" }] : [];
  const errorMessage = hasErr ? "batch rejected by validator" : null;
  const throttleMs = (idx % 7) * 5;

  const w = new WireWriter();
  // ResponseHeader v1 (flexible)
  w.i32(corrId);
  w.emptyTaggedFields();
  // ProduceResponse v9 body
  w.uvarint(1 + 1); // 1 topic
  w.compactString(topicName);
  w.uvarint(1 + 1); // 1 partition
  w.i32(partitionIdx);
  w.i16(errorCode);
  w.i64(baseOffset);
  w.i64(logAppendTimeMs);
  w.i64(logStartOffset);
  w.uvarint(recordErrors.length + 1);
  for (const re of recordErrors) {
    w.i32(re.batchIndex);
    w.compactNullableString(re.msg);
    w.emptyTaggedFields();
  }
  w.compactNullableString(errorMessage);
  w.emptyTaggedFields(); // partition tagged
  w.emptyTaggedFields(); // topic tagged
  w.i32(throttleMs);
  w.emptyTaggedFields(); // response tagged

  // Oracle fold
  h = mix(h, 3n); // kind 3
  h = mix(h, 9n); // version 9
  h = mixI32(h, corrId);
  h = mix(h, 1n); // 1 topic
  h = foldStr(h, topicName);
  h = mix(h, 1n); // 1 partition
  h = mixI32(h, partitionIdx);
  h = mixI16(h, errorCode);
  h = mixI64(h, baseOffset);
  h = mixI64(h, logAppendTimeMs);
  h = mixI64(h, logStartOffset);
  h = mix(h, BigInt(recordErrors.length));
  for (const re of recordErrors) {
    h = mixI32(h, re.batchIndex);
    h = foldOptStr(h, re.msg);
  }
  h = foldOptStr(h, errorMessage);
  h = mixI32(h, throttleMs);

  return { kind: 3, version: 9, payload: w.toBuffer(), h };
}

function emitFetchResponseV11(rng, idx, h) {
  const corrId = 40_000 + idx;
  const throttleMs = (idx % 6) * 4;
  const topErr = 0;
  const sessionId = 900_000 + (idx % 8);
  const topicName = TOPIC_NAMES[(idx + 3) % TOPIC_NAMES.length];
  const partitionIdx = idx % 4;
  const highWatermark = 2_000_000n + BigInt(idx) * 200n;
  const lastStableOffset = highWatermark - 4n;
  const logStartOffset = 100_000n;
  const abortedTxns = (idx % 4 === 0)
    ? [{ producerId: 77_000n + BigInt(idx), firstOffset: highWatermark - 12n }]
    : (idx % 4 === 1 ? [] : null);
  const preferredReadReplica = (idx % 3 === 0) ? (101 + (idx % 6)) : -1;
  const batch = makeRecordsBatch(rng, 100 + idx, 16);
  const batchBytes = encodeRecordBatchV2(batch);

  const w = new WireWriter();
  // ResponseHeader v0 (FetchResponse v11 is CLASSIC; becomes flexible at v12)
  w.i32(corrId);
  // FetchResponse v11 body (classic)
  w.i32(throttleMs);
  w.i16(topErr);
  w.i32(sessionId);
  w.i32(1); // classic array: 1 topic
  w.classicString(topicName);
  w.i32(1); // classic array: 1 partition
  w.i32(partitionIdx);
  w.i16(0); // partition error_code
  w.i64(highWatermark);
  w.i64(lastStableOffset);
  w.i64(logStartOffset);
  if (abortedTxns === null) {
    w.i32(-1);
  } else {
    w.i32(abortedTxns.length);
    for (const ab of abortedTxns) {
      w.i64(ab.producerId);
      w.i64(ab.firstOffset);
    }
  }
  w.i32(preferredReadReplica);
  w.classicNullableBytes(batchBytes);

  // Oracle fold
  h = mix(h, 4n); // kind 4
  h = mix(h, 11n); // version 11
  h = mixI32(h, corrId);
  h = mixI32(h, throttleMs);
  h = mixI16(h, topErr);
  h = mixI32(h, sessionId);
  h = mix(h, 1n); // 1 topic
  h = foldStr(h, topicName);
  h = mix(h, 1n); // 1 partition
  h = mixI32(h, partitionIdx);
  h = mixI16(h, 0);
  h = mixI64(h, highWatermark);
  h = mixI64(h, lastStableOffset);
  h = mixI64(h, logStartOffset);
  if (abortedTxns === null) {
    h = mix(h, 0n);
  } else {
    h = mix(h, 1n);
    h = mix(h, BigInt(abortedTxns.length));
    for (const ab of abortedTxns) {
      h = mixI64(h, ab.producerId);
      h = mixI64(h, ab.firstOffset);
    }
  }
  h = mixI32(h, preferredReadReplica);
  h = mix(h, 1n); // records = Some
  h = foldRecordBatchOracle(h, batch);
  h = mix(h, 1n); // 1 RecordBatch decoded

  return { kind: 4, version: 11, payload: w.toBuffer(), h };
}

// ---------------------------------------------------------------------------
// Build deterministic interleaved session (190 frames total)
// ---------------------------------------------------------------------------
function main() {
  const rng = makeRng(0x130cafe1);
  const out = new WireWriter();
  let h = FNV_OFFSET;
  let frameCount = 0;

  const counts = { api: 0, meta: 0, prodReq: 0, prodResp: 0, fetchResp: 0 };
  const bytesByKind = { api: 0, meta: 0, prodReq: 0, prodResp: 0, fetchResp: 0 };

  function appendFrame(res, bucket) {
    out.u8(res.kind);
    out.u8(res.version);
    out.u16(0); // reserved
    out.u32(res.payload.length); // standard Kafka TCP 4-byte BE length prefix
    out.pushBuf(res.payload);
    h = res.h;
    frameCount += 1;
    counts[bucket] += 1;
    bytesByKind[bucket] += res.payload.length;
  }

  // 40 rounds: each round emits ApiVersionsResponse v3, ProduceRequest v9, ProduceResponse v9,
  // FetchResponse v11, and (for the first 30 rounds) MetadataResponse v9 -> 190 frames total.
  for (let i = 0; i < 40; i++) {
    appendFrame(emitApiVersionsResponseV3(rng, i, h), "api");
    if (i < 30) {
      appendFrame(emitMetadataResponseV9(rng, i, h), "meta");
    }
    appendFrame(emitProduceRequestV9(rng, i, h), "prodReq");
    appendFrame(emitProduceResponseV9(rng, i, h), "prodResp");
    appendFrame(emitFetchResponseV11(rng, i, h), "fetchResp");
  }

  h = mix(h, BigInt(frameCount));
  const fixture = out.toBuffer();
  fs.writeFileSync(OUT_PATH, fixture);

  const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
  const hex = "0x" + h.toString(16).padStart(16, "0");

  console.log(`Wrote ${OUT_PATH}`);
  console.log(`Size: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
  console.log(`Frames: ${frameCount} (${JSON.stringify(counts)})`);
  console.log(`Wire payload bytes by kind: ${JSON.stringify(bytesByKind)}`);
  console.log(`SHA-256: ${sha256}`);
  console.log(`Oracle FNV-1a hex: ${hex}`);
  console.log(`Oracle FNV-1a dec: ${h.toString(10)}`);
}

main();
