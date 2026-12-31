#!/usr/bin/env node
// Deterministic AMQP 0-9-1 (RabbitMQ) wire stream fixture generator + independent FNV-1a oracle.
// Produces `fixture.bin` (~166 KiB) with 1,006 concatenated AMQP 0-9-1 frames:
//   - Handshake & topology setup (ProtocolHeader, Connection.*, Channel.*, Exchange.*, Queue.*, Confirm.*, Basic.Qos/Consume)
//   - 136 realistic messaging cycles (Basic.Publish + ContentHeader with rich 14-flag BasicProperties & nested FieldTable/FieldArray
//     covering ALL 17 RabbitMQ field value tags + ContentBody + Basic.Deliver + ContentHeader + ContentBody + Ack/Nack + Heartbeat)
//   - Transaction & clean teardown (Tx.*, Channel.Close/CloseOk, Connection.Close/CloseOk)
//
// All FieldTable keys are emitted in strict UTF-8 byte order so order-preserving codecs (Blood `amqp_wire`)
// and BTreeMap-backed codecs (Rust `amq-protocol`) achieve 100% bit-for-bit identical decode, fold, and re-encode parity.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic xorshift64* PRNG
// ---------------------------------------------------------------------------
let rngState = 0x51a7_9c3e_24d8_6b1fn;
function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x ^= (x << 25n) & 0xffff_ffff_ffff_ffffn;
  x ^= x >> 27n;
  rngState = x;
  return (x * 0x2545_f491_4f6c_dd1dn) & 0xffff_ffff_ffff_ffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffff_ffffn);
}
function nextInt(max) {
  return nextU32() % max;
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit parity oracle (exact match with blood/kernel.blood & rust/src/kernel.rs)
// ---------------------------------------------------------------------------
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffff_ffff_ffff_ffffn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function foldStr(h, s) {
  const b = Buffer.from(s, "utf8");
  h = mix(h, b.length);
  return foldBytes(h, b);
}
function foldBin(h, b) {
  h = mix(h, b.length);
  return foldBytes(h, b);
}
function foldBool(h, b) {
  return mix(h, b ? 1 : 0);
}

const f32Scratch = new ArrayBuffer(4);
const f32View = new DataView(f32Scratch);
function f32ToBits(v) {
  f32View.setFloat32(0, v, false);
  return f32View.getUint32(0, false);
}
const f64Scratch = new ArrayBuffer(8);
const f64View = new DataView(f64Scratch);
function f64ToBits(v) {
  f64View.setFloat64(0, v, false);
  return f64View.getBigUint64(0, false);
}

// ---------------------------------------------------------------------------
// AMQP 0-9-1 Binary Builder
// ---------------------------------------------------------------------------
class BufWriter {
  constructor() {
    this.chunks = [];
    this.len = 0;
  }
  u8(v) {
    const b = Buffer.allocUnsafe(1);
    b[0] = v & 0xff;
    this.chunks.push(b);
    this.len += 1;
  }
  i8(v) {
    const b = Buffer.allocUnsafe(1);
    b.writeInt8(v, 0);
    this.chunks.push(b);
    this.len += 1;
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(v >>> 0, 0);
    this.chunks.push(b);
    this.len += 2;
  }
  i16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeInt16BE(v, 0);
    this.chunks.push(b);
    this.len += 2;
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.chunks.push(b);
    this.len += 4;
  }
  i32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32BE(v, 0);
    this.chunks.push(b);
    this.len += 4;
  }
  u64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64BE(BigInt(v), 0);
    this.chunks.push(b);
    this.len += 8;
  }
  i64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigInt64BE(BigInt(v), 0);
    this.chunks.push(b);
    this.len += 8;
  }
  f32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeFloatBE(v, 0);
    this.chunks.push(b);
    this.len += 4;
  }
  f64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeDoubleBE(v, 0);
    this.chunks.push(b);
    this.len += 8;
  }
  bytes(buf) {
    this.chunks.push(buf);
    this.len += buf.length;
  }
  shortStr(s) {
    const b = Buffer.from(s, "utf8");
    if (b.length > 255) throw new Error("shortstr > 255");
    this.u8(b.length);
    this.bytes(b);
  }
  longStr(buf) {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, "utf8");
    this.u32(b.length);
    this.bytes(b);
  }
  finish() {
    return Buffer.concat(this.chunks, this.len);
  }
}

function packBits(...bits) {
  let octet = 0;
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) octet |= 1 << i;
  }
  return octet;
}

// Sort FieldTable entries strictly by UTF-8 bytes (matching Rust BTreeMap<ShortString, AMQPValue>)
function sortTable(entries) {
  const copy = entries.slice();
  copy.sort((a, b) => Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8")));
  for (let i = 1; i < copy.length; i++) {
    if (copy[i][0] === copy[i - 1][0]) {
      throw new Error(`Duplicate FieldTable key: ${copy[i][0]}`);
    }
  }
  return copy;
}

function encodeValue(w, val) {
  switch (val.t) {
    case "t":
      w.u8(116);
      w.u8(val.v ? 1 : 0);
      break;
    case "b":
      w.u8(98);
      w.i8(val.v);
      break;
    case "B":
      w.u8(66);
      w.u8(val.v);
      break;
    case "s":
      w.u8(115);
      w.i16(val.v);
      break;
    case "u":
      w.u8(117);
      w.u16(val.v);
      break;
    case "I":
      w.u8(73);
      w.i32(val.v);
      break;
    case "i":
      w.u8(105);
      w.u32(val.v);
      break;
    case "l":
      w.u8(108);
      w.i64(val.v);
      break;
    case "f":
      w.u8(102);
      w.f32(val.v);
      break;
    case "d":
      w.u8(100);
      w.f64(val.v);
      break;
    case "D":
      w.u8(68);
      w.u8(val.scale);
      w.u32(val.value);
      break;
    case "S":
      w.u8(83);
      w.longStr(val.v);
      break;
    case "A": {
      w.u8(65);
      const inner = new BufWriter();
      for (const item of val.v) encodeValue(inner, item);
      const b = inner.finish();
      w.u32(b.length);
      w.bytes(b);
      break;
    }
    case "T":
      w.u8(84);
      w.u64(val.v);
      break;
    case "F":
      w.u8(70);
      encodeTable(w, val.v);
      break;
    case "x":
      w.u8(120);
      w.longStr(val.v);
      break;
    case "V":
      w.u8(86);
      break;
    default:
      throw new Error(`Unknown value tag ${val.t}`);
  }
}

function encodeTable(w, entries) {
  const sorted = sortTable(entries);
  const inner = new BufWriter();
  for (const [k, v] of sorted) {
    inner.shortStr(k);
    encodeValue(inner, v);
  }
  const b = inner.finish();
  w.u32(b.length);
  w.bytes(b);
}

function foldValue(h, val) {
  switch (val.t) {
    case "t":
      h = mix(h, 116);
      return foldBool(h, val.v);
    case "b":
      h = mix(h, 98);
      return mix(h, val.v & 0xff);
    case "B":
      h = mix(h, 66);
      return mix(h, val.v & 0xff);
    case "s":
      h = mix(h, 115);
      return mix(h, val.v & 0xffff);
    case "u":
      h = mix(h, 117);
      return mix(h, val.v & 0xffff);
    case "I":
      h = mix(h, 73);
      return mix(h, val.v >>> 0);
    case "i":
      h = mix(h, 105);
      return mix(h, val.v >>> 0);
    case "l":
      h = mix(h, 108);
      return mix(h, BigInt.asUintN(64, BigInt(val.v)));
    case "f":
      h = mix(h, 102);
      return mix(h, f32ToBits(val.v));
    case "d":
      h = mix(h, 100);
      return mix(h, f64ToBits(val.v));
    case "D":
      h = mix(h, 68);
      h = mix(h, val.scale);
      return mix(h, val.value >>> 0);
    case "S": {
      h = mix(h, 83);
      const b = Buffer.isBuffer(val.v) ? val.v : Buffer.from(val.v, "utf8");
      return foldBin(h, b);
    }
    case "A":
      h = mix(h, 65);
      h = mix(h, val.v.length);
      for (const item of val.v) h = foldValue(h, item);
      return h;
    case "T":
      h = mix(h, 84);
      return mix(h, BigInt.asUintN(64, BigInt(val.v)));
    case "F":
      h = mix(h, 70);
      return foldTable(h, val.v);
    case "x":
      h = mix(h, 120);
      return foldBin(h, val.v);
    case "V":
      return mix(h, 86);
    default:
      throw new Error(`Unknown value tag ${val.t}`);
  }
}

function foldTable(h, entries) {
  const sorted = sortTable(entries);
  h = mix(h, sorted.length);
  for (const [k, v] of sorted) {
    h = foldStr(h, k);
    h = foldValue(h, v);
  }
  return h;
}

function wrapFrame(frameType, channel, payload) {
  const w = new BufWriter();
  w.u8(frameType);
  w.u16(channel);
  w.u32(payload.length);
  w.bytes(payload);
  w.u8(0xce);
  return w.finish();
}

function propsBitmask(p) {
  let m = 0;
  if (p.content_type !== undefined) m |= 0x8000;
  if (p.content_encoding !== undefined) m |= 0x4000;
  if (p.headers !== undefined) m |= 0x2000;
  if (p.delivery_mode !== undefined) m |= 0x1000;
  if (p.priority !== undefined) m |= 0x0800;
  if (p.correlation_id !== undefined) m |= 0x0400;
  if (p.reply_to !== undefined) m |= 0x0200;
  if (p.expiration !== undefined) m |= 0x0100;
  if (p.message_id !== undefined) m |= 0x0080;
  if (p.timestamp !== undefined) m |= 0x0040;
  if (p.kind !== undefined) m |= 0x0020;
  if (p.user_id !== undefined) m |= 0x0010;
  if (p.app_id !== undefined) m |= 0x0008;
  if (p.cluster_id !== undefined) m |= 0x0004;
  return m;
}

function encodeHeaderFrame(channel, bodySize, props) {
  const w = new BufWriter();
  w.u16(60); // Basic
  w.u16(0); // weight
  w.u64(bodySize);
  w.u16(propsBitmask(props));
  if (props.content_type !== undefined) w.shortStr(props.content_type);
  if (props.content_encoding !== undefined) w.shortStr(props.content_encoding);
  if (props.headers !== undefined) encodeTable(w, props.headers);
  if (props.delivery_mode !== undefined) w.u8(props.delivery_mode);
  if (props.priority !== undefined) w.u8(props.priority);
  if (props.correlation_id !== undefined) w.shortStr(props.correlation_id);
  if (props.reply_to !== undefined) w.shortStr(props.reply_to);
  if (props.expiration !== undefined) w.shortStr(props.expiration);
  if (props.message_id !== undefined) w.shortStr(props.message_id);
  if (props.timestamp !== undefined) w.u64(props.timestamp);
  if (props.kind !== undefined) w.shortStr(props.kind);
  if (props.user_id !== undefined) w.shortStr(props.user_id);
  if (props.app_id !== undefined) w.shortStr(props.app_id);
  if (props.cluster_id !== undefined) w.shortStr(props.cluster_id);
  return wrapFrame(2, channel, w.finish());
}

function foldOptStr(h, v) {
  if (v !== undefined) {
    h = mix(h, 1);
    return foldStr(h, v);
  }
  return mix(h, 0);
}
function foldOptU8(h, v) {
  if (v !== undefined) {
    h = mix(h, 1);
    return mix(h, v);
  }
  return mix(h, 0);
}
function foldOptU64(h, v) {
  if (v !== undefined) {
    h = mix(h, 1);
    return mix(h, v);
  }
  return mix(h, 0);
}
function foldOptTable(h, v) {
  if (v !== undefined) {
    h = mix(h, 1);
    return foldTable(h, v);
  }
  return mix(h, 0);
}
function foldProps(h, p) {
  h = mix(h, propsBitmask(p));
  h = foldOptStr(h, p.content_type);
  h = foldOptStr(h, p.content_encoding);
  h = foldOptTable(h, p.headers);
  h = foldOptU8(h, p.delivery_mode);
  h = foldOptU8(h, p.priority);
  h = foldOptStr(h, p.correlation_id);
  h = foldOptStr(h, p.reply_to);
  h = foldOptStr(h, p.expiration);
  h = foldOptStr(h, p.message_id);
  h = foldOptU64(h, p.timestamp);
  h = foldOptStr(h, p.kind);
  h = foldOptStr(h, p.user_id);
  h = foldOptStr(h, p.app_id);
  h = foldOptStr(h, p.cluster_id);
  return h;
}

// ---------------------------------------------------------------------------
// Stream Construction + Independent Oracle Folding
// ---------------------------------------------------------------------------
const frames = [];
let oracleHash = FNV_OFFSET;
let frameCount = 0;

function emitProtocolHeader() {
  const wire = Buffer.from([65, 77, 81, 80, 0, 0, 9, 1]);
  frames.push(wire);
  oracleHash = mix(oracleHash, 0);
  oracleHash = mix(oracleHash, 0);
  oracleHash = mix(oracleHash, 9);
  oracleHash = mix(oracleHash, 1);
  oracleHash = mix(oracleHash, wire.length);
  oracleHash = foldBytes(oracleHash, wire);
  frameCount++;
}

function emitMethod(channel, classId, methodId, encodeBody, foldBody) {
  const w = new BufWriter();
  w.u16(classId);
  w.u16(methodId);
  encodeBody(w);
  const wire = wrapFrame(1, channel, w.finish());
  frames.push(wire);

  oracleHash = mix(oracleHash, 1);
  oracleHash = mix(oracleHash, channel);
  oracleHash = mix(oracleHash, classId);
  oracleHash = mix(oracleHash, methodId);
  oracleHash = foldBody(oracleHash);
  oracleHash = mix(oracleHash, wire.length);
  oracleHash = foldBytes(oracleHash, wire);
  frameCount++;
}

function emitHeader(channel, bodySize, props) {
  const wire = encodeHeaderFrame(channel, bodySize, props);
  frames.push(wire);
  oracleHash = mix(oracleHash, 2);
  oracleHash = mix(oracleHash, channel);
  oracleHash = mix(oracleHash, 60);
  oracleHash = mix(oracleHash, bodySize);
  oracleHash = foldProps(oracleHash, props);
  oracleHash = mix(oracleHash, wire.length);
  oracleHash = foldBytes(oracleHash, wire);
  frameCount++;
}

function emitBody(channel, payload) {
  const wire = wrapFrame(3, channel, payload);
  frames.push(wire);
  oracleHash = mix(oracleHash, 3);
  oracleHash = mix(oracleHash, channel);
  oracleHash = foldBin(oracleHash, payload);
  oracleHash = mix(oracleHash, wire.length);
  oracleHash = foldBytes(oracleHash, wire);
  frameCount++;
}

function emitHeartbeat() {
  const wire = wrapFrame(8, 0, Buffer.alloc(0));
  frames.push(wire);
  oracleHash = mix(oracleHash, 8);
  oracleHash = mix(oracleHash, 0);
  oracleHash = mix(oracleHash, wire.length);
  oracleHash = foldBytes(oracleHash, wire);
  frameCount++;
}

// --- 1. Handshake & Topology Setup ---
emitProtocolHeader();

const serverProps = sortTable([
  [
    "capabilities",
    {
      t: "F",
      v: sortTable([
        ["authentication_failure_close", { t: "t", v: true }],
        ["basic.nack", { t: "t", v: true }],
        ["connection.blocked", { t: "t", v: true }],
        ["consumer_cancel_notify", { t: "t", v: true }],
        ["exchange_exchange_bindings", { t: "t", v: true }],
        ["publisher_confirms", { t: "t", v: true }],
      ]),
    },
  ],
  ["cluster_name", { t: "S", v: "rabbit@sa-east-prod-01" }],
  ["information", { t: "S", v: "Licensed under the MPL 2.0" }],
  ["platform", { t: "S", v: "Erlang/OTP 27.2" }],
  ["product", { t: "S", v: "RabbitMQ" }],
  ["version", { t: "S", v: "4.1.0" }],
]);
const mechanismsBuf = Buffer.from("PLAIN AMQPLAIN", "utf8");
const localesBuf = Buffer.from("en_US", "utf8");

emitMethod(
  0,
  10,
  10,
  (w) => {
    w.u8(0);
    w.u8(9);
    encodeTable(w, serverProps);
    w.longStr(mechanismsBuf);
    w.longStr(localesBuf);
  },
  (h) => {
    h = mix(h, 0);
    h = mix(h, 9);
    h = foldTable(h, serverProps);
    h = foldBin(h, mechanismsBuf);
    return foldBin(h, localesBuf);
  },
);

const clientProps = sortTable([
  [
    "capabilities",
    {
      t: "F",
      v: sortTable([
        ["basic.nack", { t: "t", v: true }],
        ["publisher_confirms", { t: "t", v: true }],
      ]),
    },
  ],
  ["connection_name", { t: "S", v: "checkout-publisher-01" }],
  ["product", { t: "S", v: "amqp_wire" }],
  ["version", { t: "S", v: "0.1.0" }],
]);
const authResp = Buffer.from("\0guest\0guest", "utf8");

emitMethod(
  0,
  10,
  11,
  (w) => {
    encodeTable(w, clientProps);
    w.shortStr("PLAIN");
    w.longStr(authResp);
    w.shortStr("en_US");
  },
  (h) => {
    h = foldTable(h, clientProps);
    h = foldStr(h, "PLAIN");
    h = foldBin(h, authResp);
    return foldStr(h, "en_US");
  },
);

emitMethod(
  0,
  10,
  30,
  (w) => {
    w.u16(2047);
    w.u32(131072);
    w.u16(60);
  },
  (h) => mix(mix(mix(h, 2047), 131072), 60),
);
emitMethod(
  0,
  10,
  31,
  (w) => {
    w.u16(128);
    w.u32(131072);
    w.u16(30);
  },
  (h) => mix(mix(mix(h, 128), 131072), 30),
);
emitMethod(
  0,
  10,
  40,
  (w) => {
    w.shortStr("/prod");
    w.shortStr("");
    w.u8(0);
  },
  (h) => foldStr(h, "/prod"),
);
emitMethod(0, 10, 41, (w) => w.shortStr(""), (h) => h);

for (const ch of [1, 2, 3, 4]) {
  emitMethod(ch, 20, 10, (w) => w.shortStr(""), (h) => h);
  emitMethod(ch, 20, 11, (w) => w.longStr(Buffer.alloc(0)), (h) => h);
}

const exArgs = sortTable([["alternate-exchange", { t: "S", v: "ae.unrouted" }]]);
emitMethod(
  1,
  40,
  10,
  (w) => {
    w.u16(0);
    w.shortStr("orders.topic");
    w.shortStr("topic");
    w.u8(packBits(false, true, false, false, false));
    encodeTable(w, exArgs);
  },
  (h) => {
    h = foldStr(h, "orders.topic");
    h = foldStr(h, "topic");
    h = foldBool(h, false);
    h = foldBool(h, true);
    h = foldBool(h, false);
    h = foldBool(h, false);
    h = foldBool(h, false);
    return foldTable(h, exArgs);
  },
);
emitMethod(1, 40, 11, () => {}, (h) => h);

emitMethod(
  1,
  40,
  30,
  (w) => {
    w.u16(0);
    w.shortStr("audit.fanout");
    w.shortStr("orders.topic");
    w.shortStr("order.#");
    w.u8(0);
    encodeTable(w, []);
  },
  (h) => {
    h = foldStr(h, "audit.fanout");
    h = foldStr(h, "orders.topic");
    h = foldStr(h, "order.#");
    h = foldBool(h, false);
    return foldTable(h, []);
  },
);
emitMethod(1, 40, 31, () => {}, (h) => h);

const qArgs = sortTable([
  ["x-dead-letter-exchange", { t: "S", v: "orders.dlx" }],
  ["x-max-length", { t: "i", v: 50000 }],
  ["x-message-ttl", { t: "I", v: 300000 }],
  ["x-queue-type", { t: "S", v: "quorum" }],
]);
emitMethod(
  1,
  50,
  10,
  (w) => {
    w.u16(0);
    w.shortStr("orders.created");
    w.u8(packBits(false, true, false, false, false));
    encodeTable(w, qArgs);
  },
  (h) => {
    h = foldStr(h, "orders.created");
    h = foldBool(h, false);
    h = foldBool(h, true);
    h = foldBool(h, false);
    h = foldBool(h, false);
    h = foldBool(h, false);
    return foldTable(h, qArgs);
  },
);
emitMethod(
  1,
  50,
  11,
  (w) => {
    w.shortStr("orders.created");
    w.u32(12);
    w.u32(4);
  },
  (h) => mix(mix(foldStr(h, "orders.created"), 12), 4),
);
emitMethod(
  1,
  50,
  20,
  (w) => {
    w.u16(0);
    w.shortStr("orders.created");
    w.shortStr("orders.topic");
    w.shortStr("order.*");
    w.u8(0);
    encodeTable(w, []);
  },
  (h) => {
    h = foldStr(h, "orders.created");
    h = foldStr(h, "orders.topic");
    h = foldStr(h, "order.*");
    h = foldBool(h, false);
    return foldTable(h, []);
  },
);
emitMethod(1, 50, 21, () => {}, (h) => h);

emitMethod(1, 85, 10, (w) => w.u8(0), (h) => foldBool(h, false));
emitMethod(1, 85, 11, () => {}, (h) => h);

emitMethod(
  2,
  60,
  10,
  (w) => {
    w.u32(0);
    w.u16(64);
    w.u8(0);
  },
  (h) => foldBool(mix(h, 64), false),
);
emitMethod(2, 60, 11, () => {}, (h) => h);

const consumeArgs = sortTable([["x-priority", { t: "I", v: 10 }]]);
emitMethod(
  2,
  60,
  20,
  (w) => {
    w.u16(0);
    w.shortStr("orders.created");
    w.shortStr("ctag-worker-01");
    w.u8(packBits(false, false, false, false));
    encodeTable(w, consumeArgs);
  },
  (h) => {
    h = foldStr(h, "orders.created");
    h = foldStr(h, "ctag-worker-01");
    h = foldBool(h, false);
    h = foldBool(h, false);
    h = foldBool(h, false);
    h = foldBool(h, false);
    return foldTable(h, consumeArgs);
  },
);
emitMethod(
  2,
  60,
  21,
  (w) => w.shortStr("ctag-worker-01"),
  (h) => foldStr(h, "ctag-worker-01"),
);

// --- 2. 88 Rich Messaging Cycles (Publish -> Header -> Body -> Deliver -> Header -> Body -> Ack/Nack + Heartbeats) ---
const exchanges = ["orders.topic", "payments.direct", "events.fanout", "notifications.headers"];
const routingKeys = ["order.created.br", "payment.captured.usd", "inventory.reserved", "invoice.emitted.eu"];
const regions = ["SãoPaulo", "Zürich", "東京", "us-east-1"];
const contentTypes = ["application/json", "application/octet-stream", "application/protobuf", "text/plain"];

const CYCLES = 136;
for (let i = 0; i < CYCLES; i++) {
  const chPub = 1 + (i % 4);
  const chSub = 1 + ((i + 1) % 4);
  const ex = exchanges[i % exchanges.length];
  const rk = routingKeys[i % routingKeys.length];
  const region = regions[i % regions.length];
  const mandatory = (i & 1) === 0;
  const immediate = false;

  // Deterministic body payload (128..383 bytes)
  const bodyLen = 128 + (nextU32() % 256);
  const body = Buffer.allocUnsafe(bodyLen);
  for (let b = 0; b < bodyLen; b++) {
    body[b] = (nextU32() + b) & 0xff;
  }

  // Rich FieldTable exercising ALL 17 RabbitMQ field value tags (t, b, B, s, u, I, i, l, f, d, D, S, A, T, F, V, x)
  const rawBlob = Buffer.from([0xde, 0xad, i & 0xff, (i * 7) & 0xff, 0x00, 0xfe]);
  const deathRow = sortTable([
    ["count", { t: "l", v: BigInt((i % 5) + 1) }],
    ["exchange", { t: "S", v: ex }],
    ["queue", { t: "S", v: "orders.created" }],
    ["reason", { t: "S", v: i % 3 === 0 ? "expired" : "rejected" }],
    ["time", { t: "T", v: BigInt(1735600000 + i * 17) }],
  ]);

  const headers = sortTable([
    ["a-flag", { t: "t", v: (i & 1) === 1 }],
    ["b-i8", { t: "b", v: ((i % 200) - 100) }],
    ["c-u8", { t: "B", v: (i * 3) & 0xff }],
    ["d-i16", { t: "s", v: ((i % 500) - 250) * 13 }],
    ["e-u16", { t: "u", v: 1000 + i * 19 }],
    ["f-i32", { t: "I", v: (i % 2 === 0 ? 1 : -1) * (100000 + i * 97) }],
    ["g-u32", { t: "i", v: 500000 + i * 131 }],
    ["h-i64", { t: "l", v: BigInt(i % 2 === 0 ? 1 : -1) * (9000000000n + BigInt(i) * 1009n) }],
    ["i-f32", { t: "f", v: Math.fround((i - 44) * 0.25) }],
    ["j-f64", { t: "d", v: (i - 44) * 0.125 + 0.5 }],
    ["k-dec", { t: "D", scale: 2, value: ((i % 2 === 0 ? 1 : -1) * (1050 + i * 25)) >>> 0 }],
    ["l-region", { t: "S", v: region }],
    [
      "m-tags",
      {
        t: "A",
        v: [
          { t: "S", v: `batch-${i}` },
          { t: "I", v: i },
          { t: "t", v: true },
          { t: "V" },
        ],
      },
    ],
    ["n-ts", { t: "T", v: BigInt(1735601000 + i * 31) }],
    ["o-void", { t: "V" }],
    ["p-sig", { t: "x", v: rawBlob }],
    ["x-death", { t: "A", v: [{ t: "F", v: deathRow }] }],
  ]);

  const pubProps = {
    content_type: contentTypes[i % contentTypes.length],
    content_encoding: i % 2 === 0 ? "utf-8" : undefined,
    headers,
    delivery_mode: (i % 2) + 1,
    priority: i % 10,
    correlation_id: `corr-${10000 + i}`,
    reply_to: i % 3 === 0 ? "amq.rabbitmq.reply-to" : undefined,
    expiration: i % 4 === 0 ? "60000" : undefined,
    message_id: `msg-${200000 + i}`,
    timestamp: BigInt(1735602000 + i * 11),
    kind: `event.v${(i % 3) + 1}`,
    user_id: "guest",
    app_id: "orders-api",
    cluster_id: i % 5 === 0 ? "br-sa-1" : undefined,
  };

  // Basic.Publish
  emitMethod(
    chPub,
    60,
    40,
    (w) => {
      w.u16(0);
      w.shortStr(ex);
      w.shortStr(rk);
      w.u8(packBits(mandatory, immediate));
    },
    (h) => foldBool(foldBool(foldStr(foldStr(h, ex), rk), mandatory), immediate),
  );
  // ContentHeader + ContentBody (publish)
  emitHeader(chPub, BigInt(body.length), pubProps);
  emitBody(chPub, body);

  // Basic.Deliver
  const dtag = BigInt(i + 1);
  const redelivered = i % 7 === 0;
  const ctag = `ctag-worker-0${(i % 4) + 1}`;
  emitMethod(
    chSub,
    60,
    60,
    (w) => {
      w.shortStr(ctag);
      w.u64(dtag);
      w.u8(packBits(redelivered));
      w.shortStr(ex);
      w.shortStr(rk);
    },
    (h) => foldStr(foldStr(foldBool(mix(foldStr(h, ctag), dtag), redelivered), ex), rk),
  );
  // ContentHeader + ContentBody (deliver, compact props subset)
  const delivProps = {
    content_type: pubProps.content_type,
    headers: sortTable([
      ["x-attempt", { t: "I", v: (i % 3) + 1 }],
      ["x-region", { t: "S", v: region }],
    ]),
    delivery_mode: pubProps.delivery_mode,
    message_id: pubProps.message_id,
    timestamp: pubProps.timestamp,
  };
  emitHeader(chSub, BigInt(body.length), delivProps);
  emitBody(chSub, body);

  // Basic.Nack every 4th cycle, else Basic.Ack
  if (i % 4 === 3) {
    const multiple = i % 8 === 7;
    const requeue = i % 12 !== 11;
    emitMethod(
      chSub,
      60,
      120,
      (w) => {
        w.u64(dtag);
        w.u8(packBits(multiple, requeue));
      },
      (h) => foldBool(foldBool(mix(h, dtag), multiple), requeue),
    );
  } else {
    const multiple = i % 5 === 0;
    emitMethod(
      chSub,
      60,
      80,
      (w) => {
        w.u64(dtag);
        w.u8(packBits(multiple));
      },
      (h) => foldBool(mix(h, dtag), multiple),
    );
  }

  if (i % 8 === 7) {
    emitHeartbeat();
  }
}

// --- 3. Local Transaction + Graceful Teardown ---
emitMethod(1, 90, 10, () => {}, (h) => h);
emitMethod(1, 90, 11, () => {}, (h) => h);
emitMethod(1, 90, 20, () => {}, (h) => h);
emitMethod(1, 90, 21, () => {}, (h) => h);

emitMethod(
  1,
  20,
  40,
  (w) => {
    w.u16(200);
    w.shortStr("Normal shutdown");
    w.u16(0);
    w.u16(0);
  },
  (h) => mix(mix(foldStr(mix(h, 200), "Normal shutdown"), 0), 0),
);
emitMethod(1, 20, 41, () => {}, (h) => h);

emitMethod(
  0,
  10,
  50,
  (w) => {
    w.u16(200);
    w.shortStr("Client shutdown");
    w.u16(0);
    w.u16(0);
  },
  (h) => mix(mix(foldStr(mix(h, 200), "Client shutdown"), 0), 0),
);
emitMethod(0, 10, 51, () => {}, (h) => h);

oracleHash = mix(oracleHash, frameCount);

const fixture = Buffer.concat(frames);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
console.log(`wrote ${OUT_PATH}`);
console.log(`bytes=${fixture.length} frames=${frameCount}`);
console.log(`sha256=${sha256}`);
console.log(`oracle_checksum_hex=0x${oracleHash.toString(16).padStart(16, "0")}`);
console.log(`oracle_checksum_dec=${oracleHash.toString(10)}`);
