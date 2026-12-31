#!/usr/bin/env node
// Deterministic fixture generator for 34-bson benchmark (BSON 1.1).
// Emits 80 concatenated canonical BSON 1.1 documents (~62 KiB total), each prefixed
// by its own standard BSON 4-byte i32 LE length and covering Double, String,
// Embedded Document, Array, Binary, ObjectId, Boolean, DateTime, Null, Int32,
// Timestamp, and Int64.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function cstring(s) {
  const b = Buffer.from(s, "utf8");
  return Buffer.concat([b, Buffer.from([0x00])]);
}

function bDouble(key, val) {
  const buf = Buffer.alloc(8);
  buf.writeDoubleLE(val, 0);
  return Buffer.concat([Buffer.from([0x01]), cstring(key), buf]);
}

function bString(key, val) {
  const utf8 = Buffer.from(val, "utf8");
  const len = Buffer.alloc(4);
  len.writeInt32LE(utf8.length + 1, 0);
  return Buffer.concat([Buffer.from([0x02]), cstring(key), len, utf8, Buffer.from([0x00])]);
}

function encodeDoc(elements) {
  const body = Buffer.concat(elements);
  const total = 4 + body.length + 1;
  const header = Buffer.alloc(4);
  header.writeInt32LE(total, 0);
  return Buffer.concat([header, body, Buffer.from([0x00])]);
}

function bDoc(key, elements) {
  return Buffer.concat([Buffer.from([0x03]), cstring(key), encodeDoc(elements)]);
}

function bArray(key, valueBuilders) {
  const elems = valueBuilders.map((fn, idx) => fn(String(idx)));
  return Buffer.concat([Buffer.from([0x04]), cstring(key), encodeDoc(elems)]);
}

function bBinary(key, subtype, data) {
  const len = Buffer.alloc(4);
  len.writeInt32LE(data.length, 0);
  return Buffer.concat([Buffer.from([0x05]), cstring(key), len, Buffer.from([subtype]), data]);
}

function bObjectId(key, bytes12) {
  if (bytes12.length !== 12) throw new Error("ObjectId must be 12 bytes");
  return Buffer.concat([Buffer.from([0x07]), cstring(key), bytes12]);
}

function bBool(key, val) {
  return Buffer.concat([Buffer.from([0x08]), cstring(key), Buffer.from([val ? 1 : 0])]);
}

function bDateTime(key, millisBigInt) {
  const buf = Buffer.alloc(8);
  buf.writeBigInt64LE(millisBigInt, 0);
  return Buffer.concat([Buffer.from([0x09]), cstring(key), buf]);
}

function bNull(key) {
  return Buffer.concat([Buffer.from([0x0a]), cstring(key)]);
}

function bInt32(key, val) {
  const buf = Buffer.alloc(4);
  buf.writeInt32LE(val, 0);
  return Buffer.concat([Buffer.from([0x10]), cstring(key), buf]);
}

function bTimestamp(key, inc, ts) {
  const buf = Buffer.alloc(8);
  buf.writeUInt32LE(inc >>> 0, 0);
  buf.writeUInt32LE(ts >>> 0, 4);
  return Buffer.concat([Buffer.from([0x11]), cstring(key), buf]);
}

function bInt64(key, valBigInt) {
  const buf = Buffer.alloc(8);
  buf.writeBigInt64LE(valBigInt, 0);
  return Buffer.concat([Buffer.from([0x12]), cstring(key), buf]);
}

const regions = ["sa-east-1", "us-east-1", "eu-west-1", "ap-northeast-1"];
const services = ["checkout", "catalog", "ledger", "dispatch", "analytics"];
const tagsPool = ["bson", "zero-copy", "blood", "rust", "wasm", "canonical", "stream", "v1.1"];

function makeObjectId(i) {
  const buf = Buffer.alloc(12);
  const ts = 0x6954_0000 + i * 60;
  buf.writeUInt32BE(ts >>> 0, 0);
  buf[4] = 0xb1;
  buf[5] = 0x00;
  buf[6] = 0xd5;
  buf[7] = (i * 7) & 0xff;
  buf[8] = (i * 13 + 3) & 0xff;
  const counter = (0x100000 + i * 17) & 0xffffff;
  buf[9] = (counter >>> 16) & 0xff;
  buf[10] = (counter >>> 8) & 0xff;
  buf[11] = counter & 0xff;
  return buf;
}

function makePayload(i) {
  const len = 24 + (i % 5) * 8;
  const buf = Buffer.alloc(len);
  for (let j = 0; j < len; j++) {
    buf[j] = ((i * 31 + j * 17 + 9) & 0xff);
  }
  return buf;
}

const docs = [];
for (let i = 0; i < 80; i++) {
  const region = regions[i % regions.length];
  const service = services[i % services.length];
  const t0 = tagsPool[i % tagsPool.length];
  const t1 = tagsPool[(i + 2) % tagsPool.length];
  const t2 = tagsPool[(i + 5) % tagsPool.length];
  const balance = ((i * 37 + 19) % 4000) * 0.25 - 125.5;
  const createdMs = 1798632000000n + BigInt(i) * 60000n;
  const counter64 = 9_000_000_000n + BigInt(i) * 123_456_789n;

  const doc = encodeDoc([
    bObjectId("_id", makeObjectId(i)),
    bInt32("seq", 1000 + i),
    bString("name", `registro-${String(i).padStart(3, "0")}-${service}-ação`),
    bDouble("balance", balance),
    bBool("active", i % 4 !== 0),
    bDateTime("created_at", createdMs),
    bInt64("counter", counter64),
    bTimestamp("op_ts", 1 + (i % 100), 1798632000 + i * 10),
    bNull("deleted_at"),
    bBinary("payload", 0x00, makePayload(i)),
    bDoc("meta", [
      bString("region", region),
      bString("service", service),
      bInt32("shard", i % 16),
      bBool("replicated", true),
      bDoc("limits", [
        bInt32("max_retries", 3 + (i % 4)),
        bDouble("timeout_s", 1.5 + (i % 5) * 0.25),
        bInt64("quota_bytes", 1048576n * BigInt(1 + (i % 8))),
      ]),
    ]),
    bArray("tags", [
      (k) => bString(k, t0),
      (k) => bString(k, t1),
      (k) => bString(k, t2),
      (k) => bInt32(k, i * 10),
      (k) => bDoc(k, [
        bString("kind", "metric"),
        bDouble("score", 0.125 * (1 + (i % 32))),
        bBool("ok", i % 3 !== 0),
      ]),
    ]),
  ]);

  docs.push(doc);
}

const payload = Buffer.concat(docs);
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(`wrote ${outPath}: ${payload.length} bytes (${docs.length} BSON 1.1 documents)`);
