#!/usr/bin/env node
// Deterministic generator & independent wire oracle for 152-python-pickle benchmark.
// Produces ~190 KiB fixture.bin containing 120 u32_be length-prefixed Python Pickle
// payloads (40x Protocol 2, 40x Protocol 3, 40x Protocol 4 with FRAME + MEMOIZE/BINGET).

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// FNV-1a 64-bit constants (contract from _bench/HARNESS.md)
const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// Deterministic xorshift32 PRNG (no Math.random, no clock)
function makeRng(seed) {
  let s = seed >>> 0;
  return function nextU32() {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

// Pickle opcodes
const OP_MARK = 0x28;
const OP_EMPTY_TUPLE = 0x29;
const OP_STOP = 0x2e;
const OP_BINBYTES = 0x42;
const OP_SHORT_BINBYTES = 0x43;
const OP_BINFLOAT = 0x47;
const OP_BININT = 0x4a;
const OP_BININT1 = 0x4b;
const OP_BININT2 = 0x4d;
const OP_NONE = 0x4e;
const OP_BINSTRING = 0x54;
const OP_SHORT_BINSTRING = 0x55;
const OP_BINUNICODE = 0x58;
const OP_EMPTY_LIST = 0x5d;
const OP_APPEND = 0x61;
const OP_APPENDS = 0x65;
const OP_BINGET = 0x68;
const OP_LONG_BINGET = 0x6a;
const OP_BINPUT = 0x71;
const OP_LONG_BINPUT = 0x72;
const OP_SETITEM = 0x73;
const OP_TUPLE = 0x74;
const OP_SETITEMS = 0x75;
const OP_EMPTY_DICT = 0x7d;
const OP_PROTO = 0x80;
const OP_TUPLE1 = 0x85;
const OP_TUPLE2 = 0x86;
const OP_TUPLE3 = 0x87;
const OP_NEWTRUE = 0x88;
const OP_NEWFALSE = 0x89;
const OP_LONG1 = 0x8a;
const OP_SHORT_BINUNICODE = 0x8c;
const OP_EMPTY_SET = 0x8f;
const OP_ADDITEMS = 0x90;
const OP_FROZENSET = 0x91;
const OP_MEMOIZE = 0x94;
const OP_FRAME = 0x95;

const te = new TextEncoder();
const td = new TextDecoder("utf-8", { fatal: true });

// Canonical minimal signed two's-complement little-endian bytes for any BigInt
function bigintToTwosCompLe(n) {
  if (n === 0n) return [];
  const bytes = [];
  if (n > 0n) {
    let x = n;
    while (x > 0n) {
      bytes.push(Number(x & 0xffn));
      x >>= 8n;
    }
    if ((bytes[bytes.length - 1] & 0x80) !== 0) {
      bytes.push(0x00);
    }
    return bytes;
  }
  // Negative: find minimal byte width k such that -2^(8k-1) <= n
  let k = 1;
  while (-(1n << BigInt(8 * k - 1)) > n) {
    k++;
  }
  let enc = (1n << BigInt(8 * k)) + n;
  for (let i = 0; i < k; i++) {
    bytes.push(Number(enc & 0xffn));
    enc >>= 8n;
  }
  return bytes;
}

class BufWriter {
  constructor() {
    this.arr = [];
  }
  u8(v) {
    this.arr.push(v & 0xff);
  }
  u16le(v) {
    this.arr.push(v & 0xff, (v >>> 8) & 0xff);
  }
  u32le(v) {
    this.arr.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  }
  i32le(v) {
    this.u32le(v >>> 0);
  }
  u64le(v) {
    let x = BigInt(v);
    for (let i = 0; i < 8; i++) {
      this.arr.push(Number(x & 0xffn));
      x >>= 8n;
    }
  }
  putU64le(at, v) {
    let x = BigInt(v);
    for (let i = 0; i < 8; i++) {
      this.arr[at + i] = Number(x & 0xffn);
      x >>= 8n;
    }
  }
  f64be(v) {
    const ab = new ArrayBuffer(8);
    new DataView(ab).setFloat64(0, v, false);
    const u = new Uint8Array(ab);
    for (let i = 0; i < 8; i++) this.arr.push(u[i]);
  }
  bytes(u) {
    for (let i = 0; i < u.length; i++) this.arr.push(u[i]);
  }
  toUint8Array() {
    return Uint8Array.from(this.arr);
  }
}

// Structured value constructors for unambiguous encoding + verification
const VNone = () => ({ kind: "none" });
const VBool = (v) => ({ kind: "bool", v });
const VI64 = (v) => ({ kind: "i64", v: BigInt(v) });
const VBigInt = (v) => ({ kind: "bigint", v: BigInt(v), le: bigintToTwosCompLe(BigInt(v)) });
const VF64 = (v) => ({ kind: "f64", v });
const VBytes = (v) => ({ kind: "bytes", v: Uint8Array.from(v) });
const VStr = (v) => ({ kind: "str", v });
const VList = (v) => ({ kind: "list", v });
const VTuple = (v) => ({ kind: "tuple", v });
const VSet = (v) => ({ kind: "set", v });
const VFrozenSet = (v) => ({ kind: "frozenset", v });
const VDict = (entries) => ({ kind: "dict", entries });

function encodePickle(val, protocol) {
  const w = new BufWriter();
  w.u8(OP_PROTO);
  w.u8(protocol);

  let frameLenPos = 0;
  let payloadStart = 0;
  if (protocol >= 4) {
    w.u8(OP_FRAME);
    frameLenPos = w.arr.length;
    w.u64le(0n);
    payloadStart = w.arr.length;
  }

  // Memoize strings across all protocols (MEMOIZE in v4, BINPUT in v2/v3)
  // to exercise real Python memoization + BINGET deduplication.
  const strMemo = new Map();
  let nextMemo = 0;

  function emitMemoSave() {
    const id = nextMemo++;
    if (protocol >= 4) {
      w.u8(OP_MEMOIZE);
    } else if (id < 256) {
      w.u8(OP_BINPUT);
      w.u8(id);
    } else {
      w.u8(OP_LONG_BINPUT);
      w.u32le(id);
    }
    return id;
  }

  function emitMemoGet(id) {
    if (id < 256) {
      w.u8(OP_BINGET);
      w.u8(id);
    } else {
      w.u8(OP_LONG_BINGET);
      w.u32le(id);
    }
  }

  function emit(node) {
    switch (node.kind) {
      case "none":
        w.u8(OP_NONE);
        break;
      case "bool":
        w.u8(node.v ? OP_NEWTRUE : OP_NEWFALSE);
        break;
      case "i64": {
        const n = node.v;
        if (n >= 0n && n <= 255n) {
          w.u8(OP_BININT1);
          w.u8(Number(n));
        } else if (n >= 256n && n <= 65535n) {
          w.u8(OP_BININT2);
          w.u16le(Number(n));
        } else if (n >= -2147483648n && n <= 2147483647n) {
          w.u8(OP_BININT);
          w.i32le(Number(n));
        } else {
          const le = bigintToTwosCompLe(n);
          w.u8(OP_LONG1);
          w.u8(le.length);
          w.bytes(le);
        }
        break;
      }
      case "bigint": {
        const le = node.le;
        w.u8(OP_LONG1);
        w.u8(le.length);
        w.bytes(le);
        break;
      }
      case "f64":
        w.u8(OP_BINFLOAT);
        w.f64be(node.v);
        break;
      case "bytes": {
        const b = node.v;
        if (protocol >= 3) {
          if (b.length < 256) {
            w.u8(OP_SHORT_BINBYTES);
            w.u8(b.length);
          } else {
            w.u8(OP_BINBYTES);
            w.u32le(b.length);
          }
        } else {
          // Protocol 2: SHORT_BINSTRING / BINSTRING (decoded as Value::Bytes under DeOptions::default())
          if (b.length < 256) {
            w.u8(OP_SHORT_BINSTRING);
            w.u8(b.length);
          } else {
            w.u8(OP_BINSTRING);
            w.i32le(b.length);
          }
        }
        w.bytes(b);
        if (protocol >= 4) emitMemoSave();
        break;
      }
      case "str": {
        if (strMemo.has(node.v)) {
          emitMemoGet(strMemo.get(node.v));
          break;
        }
        const utf8 = te.encode(node.v);
        if (protocol >= 4 && utf8.length < 256) {
          w.u8(OP_SHORT_BINUNICODE);
          w.u8(utf8.length);
        } else {
          w.u8(OP_BINUNICODE);
          w.u32le(utf8.length);
        }
        w.bytes(utf8);
        const id = emitMemoSave();
        strMemo.set(node.v, id);
        break;
      }
      case "list": {
        w.u8(OP_EMPTY_LIST);
        if (protocol >= 4) emitMemoSave();
        if (node.v.length === 1) {
          emit(node.v[0]);
          w.u8(OP_APPEND);
        } else if (node.v.length > 1) {
          w.u8(OP_MARK);
          for (const item of node.v) emit(item);
          w.u8(OP_APPENDS);
        }
        break;
      }
      case "tuple": {
        const xs = node.v;
        if (xs.length === 0) {
          w.u8(OP_EMPTY_TUPLE);
        } else if (xs.length === 1) {
          emit(xs[0]);
          w.u8(OP_TUPLE1);
        } else if (xs.length === 2) {
          emit(xs[0]);
          emit(xs[1]);
          w.u8(OP_TUPLE2);
        } else if (xs.length === 3) {
          emit(xs[0]);
          emit(xs[1]);
          emit(xs[2]);
          w.u8(OP_TUPLE3);
        } else {
          w.u8(OP_MARK);
          for (const x of xs) emit(x);
          w.u8(OP_TUPLE);
        }
        break;
      }
      case "set": {
        if (protocol < 4) throw new Error("native EMPTY_SET requires protocol >= 4");
        w.u8(OP_EMPTY_SET);
        emitMemoSave();
        if (node.v.length > 0) {
          w.u8(OP_MARK);
          for (const x of node.v) emit(x);
          w.u8(OP_ADDITEMS);
        }
        break;
      }
      case "frozenset": {
        if (protocol < 4) throw new Error("native FROZENSET requires protocol >= 4");
        w.u8(OP_MARK);
        for (const x of node.v) emit(x);
        w.u8(OP_FROZENSET);
        emitMemoSave();
        break;
      }
      case "dict": {
        w.u8(OP_EMPTY_DICT);
        if (protocol >= 4) emitMemoSave();
        if (node.entries.length === 1) {
          emit(node.entries[0][0]);
          emit(node.entries[0][1]);
          w.u8(OP_SETITEM);
        } else if (node.entries.length > 1) {
          w.u8(OP_MARK);
          for (const [k, v] of node.entries) {
            emit(k);
            emit(v);
          }
          w.u8(OP_SETITEMS);
        }
        break;
      }
      default:
        throw new Error(`unknown node kind ${node.kind}`);
    }
  }

  emit(val);
  w.u8(OP_STOP);

  if (protocol >= 4) {
    const flen = BigInt(w.arr.length - payloadStart);
    w.putU64le(frameLenPos, flen);
  }
  return w.toUint8Array();
}

// ---------------------------------------------------------------------------
// Independent JS Pickle VM Oracle (decodes wire bytes from scratch & folds)
// ---------------------------------------------------------------------------

function decodeTwosCompLeOracle(slice) {
  let n = slice.length;
  if (n === 0) return VI64(0n);
  const neg = (slice[n - 1] & 0x80) !== 0;
  while (n > 1) {
    const hi = slice[n - 1];
    const prev = slice[n - 2];
    if (neg && hi === 0xff && (prev & 0x80) !== 0) n--;
    else if (!neg && hi === 0x00 && (prev & 0x80) === 0) n--;
    else break;
  }
  if (n === 1 && slice[0] === 0) return VI64(0n);
  if (n <= 8) {
    let u = 0n;
    for (let i = 0; i < n; i++) {
      u |= BigInt(slice[i]) << BigInt(i * 8);
    }
    if (neg) {
      u -= 1n << BigInt(n * 8);
    }
    return VI64(u);
  }
  return { kind: "bigint", le: Array.from(slice.subarray(0, n)) };
}

function decodePickleOracle(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 0;
  const stack = [];
  const marks = [];
  const memo = new Map();

  function popMark() {
    if (marks.length === 0) throw new Error("missing mark");
    const m = marks.pop();
    return stack.splice(m);
  }

  while (pos < buf.length) {
    const op = buf[pos++];
    switch (op) {
      case OP_PROTO: {
        const ver = buf[pos++];
        if (ver > 5) throw new Error(`bad proto ${ver}`);
        break;
      }
      case OP_FRAME: {
        const flen = Number(dv.getBigUint64(pos, true));
        pos += 8;
        if (flen > buf.length - pos) throw new Error("truncated frame");
        break;
      }
      case OP_STOP: {
        if (pos !== buf.length) throw new Error("trailing bytes");
        if (stack.length === 0) throw new Error("empty stack at STOP");
        return stack.pop();
      }
      case OP_MARK:
        marks.push(stack.length);
        break;
      case OP_NONE:
        stack.push(VNone());
        break;
      case OP_NEWTRUE:
        stack.push(VBool(true));
        break;
      case OP_NEWFALSE:
        stack.push(VBool(false));
        break;
      case OP_BININT1:
        stack.push(VI64(buf[pos++]));
        break;
      case OP_BININT2:
        stack.push(VI64(dv.getUint16(pos, true)));
        pos += 2;
        break;
      case OP_BININT:
        stack.push(VI64(dv.getInt32(pos, true)));
        pos += 4;
        break;
      case OP_BINFLOAT:
        stack.push(VF64(dv.getFloat64(pos, false)));
        pos += 8;
        break;
      case OP_LONG1: {
        const n = buf[pos++];
        stack.push(decodeTwosCompLeOracle(buf.subarray(pos, pos + n)));
        pos += n;
        break;
      }
      case OP_SHORT_BINUNICODE: {
        const n = buf[pos++];
        stack.push(VStr(td.decode(buf.subarray(pos, pos + n))));
        pos += n;
        break;
      }
      case OP_BINUNICODE: {
        const n = dv.getUint32(pos, true);
        pos += 4;
        stack.push(VStr(td.decode(buf.subarray(pos, pos + n))));
        pos += n;
        break;
      }
      case OP_SHORT_BINBYTES:
      case OP_SHORT_BINSTRING: {
        const n = buf[pos++];
        stack.push(VBytes(buf.subarray(pos, pos + n)));
        pos += n;
        break;
      }
      case OP_BINBYTES: {
        const n = dv.getUint32(pos, true);
        pos += 4;
        stack.push(VBytes(buf.subarray(pos, pos + n)));
        pos += n;
        break;
      }
      case OP_BINSTRING: {
        const n = dv.getInt32(pos, true);
        pos += 4;
        stack.push(VBytes(buf.subarray(pos, pos + n)));
        pos += n;
        break;
      }
      case OP_EMPTY_LIST:
        stack.push(VList([]));
        break;
      case OP_APPEND: {
        const v = stack.pop();
        stack[stack.length - 1].v.push(v);
        break;
      }
      case OP_APPENDS: {
        const items = popMark();
        stack[stack.length - 1].v.push(...items);
        break;
      }
      case OP_EMPTY_TUPLE:
        stack.push(VTuple([]));
        break;
      case OP_TUPLE1:
        stack.push(VTuple([stack.pop()]));
        break;
      case OP_TUPLE2: {
        const b = stack.pop();
        const a = stack.pop();
        stack.push(VTuple([a, b]));
        break;
      }
      case OP_TUPLE3: {
        const c = stack.pop();
        const b = stack.pop();
        const a = stack.pop();
        stack.push(VTuple([a, b, c]));
        break;
      }
      case OP_TUPLE:
        stack.push(VTuple(popMark()));
        break;
      case OP_EMPTY_DICT:
        stack.push(VDict([]));
        break;
      case OP_SETITEM: {
        const v = stack.pop();
        const k = stack.pop();
        stack[stack.length - 1].entries.push([k, v]);
        break;
      }
      case OP_SETITEMS: {
        const items = popMark();
        const d = stack[stack.length - 1];
        for (let i = 0; i < items.length; i += 2) {
          d.entries.push([items[i], items[i + 1]]);
        }
        break;
      }
      case OP_EMPTY_SET:
        stack.push(VSet([]));
        break;
      case OP_ADDITEMS: {
        const items = popMark();
        stack[stack.length - 1].v.push(...items);
        break;
      }
      case OP_FROZENSET:
        stack.push(VFrozenSet(popMark()));
        break;
      case OP_MEMOIZE:
        memo.set(memo.size, stack[stack.length - 1]);
        break;
      case OP_BINPUT:
        memo.set(buf[pos++], stack[stack.length - 1]);
        break;
      case OP_LONG_BINPUT: {
        const id = dv.getUint32(pos, true);
        pos += 4;
        memo.set(id, stack[stack.length - 1]);
        break;
      }
      case OP_BINGET:
        stack.push(memo.get(buf[pos++]));
        break;
      case OP_LONG_BINGET: {
        const id = dv.getUint32(pos, true);
        pos += 4;
        stack.push(memo.get(id));
        break;
      }
      default:
        throw new Error(`unexpected opcode 0x${op.toString(16)}`);
    }
  }
  throw new Error("missing STOP");
}

function f64ToBits(f) {
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  dv.setFloat64(0, f, false);
  return dv.getBigUint64(0, false);
}

function foldValueOracle(h, node) {
  switch (node.kind) {
    case "none":
      return mix(h, 0n);
    case "bool":
      return mix(mix(h, 1n), node.v ? 1n : 0n);
    case "i64":
      return mix(mix(h, 2n), BigInt.asUintN(64, node.v));
    case "bigint":
      h = mix(mix(h, 3n), BigInt(node.le.length));
      return foldBytes(h, node.le);
    case "f64":
      return mix(mix(h, 4n), f64ToBits(node.v));
    case "bytes":
      h = mix(mix(h, 5n), BigInt(node.v.length));
      return foldBytes(h, node.v);
    case "str": {
      const b = te.encode(node.v);
      h = mix(mix(h, 6n), BigInt(b.length));
      return foldBytes(h, b);
    }
    case "list": {
      h = mix(mix(h, 7n), BigInt(node.v.length));
      for (const x of node.v) h = foldValueOracle(h, x);
      return h;
    }
    case "tuple": {
      h = mix(mix(h, 8n), BigInt(node.v.length));
      for (const x of node.v) h = foldValueOracle(h, x);
      return h;
    }
    case "set": {
      h = mix(mix(h, 9n), BigInt(node.v.length));
      for (const x of node.v) h = foldValueOracle(h, x);
      return h;
    }
    case "frozenset": {
      h = mix(mix(h, 10n), BigInt(node.v.length));
      for (const x of node.v) h = foldValueOracle(h, x);
      return h;
    }
    case "dict": {
      h = mix(mix(h, 11n), BigInt(node.entries.length));
      for (const [k, v] of node.entries) {
        h = foldValueOracle(h, k);
        h = foldValueOracle(h, v);
      }
      return h;
    }
    default:
      throw new Error(`fold unknown kind ${node.kind}`);
  }
}

// ---------------------------------------------------------------------------
// Generate 120 realistic ML/telemetry Pickle payloads (40x v2, 40x v3, 40x v4)
// ---------------------------------------------------------------------------

const rng = makeRng(0x1520_cafe);
const DTYPES = ["bf16", "fp16", "fp32"];
const ACTS = ["gelu", "relu", "silu"];
const LAYER_TAGS = ["attn.qkv", "attn.out", "mlp.fc1", "mlp.fc2", "norm.ln"];
const NOTES = [
  "época-estável",
  "camada-α-otimizada",
  "checkpoint-verificado",
  "grad-clip-ativo",
];

function dyadicFloat(r) {
  // Exact IEEE-754 dyadic rational in [-16.0, +16.0) with step 1/256
  const signed = ((r & 0x1fff) - 4096);
  return signed / 256.0;
}

function buildRecord(idx, protocol) {
  const grads = [];
  for (let g = 0; g < 26; g++) {
    grads.push(VF64(dyadicFloat(rng())));
  }

  const layers = [];
  const nLayers = 8 + (idx % 3); // 8..10 layers sharing exact same 7 sorted keys
  for (let l = 0; l < nLayers; l++) {
    const dimA = 64 + ((rng() % 16) * 64);
    const dimB = 128 + ((rng() % 8) * 128);
    const dimC = 1 + (rng() % 12);
    let shape;
    if (l % 3 === 0) shape = VTuple([VI64(dimA)]);
    else if (l % 3 === 1) shape = VTuple([VI64(dimA), VI64(dimB)]);
    else shape = VTuple([VI64(dimA), VI64(dimB), VI64(dimC)]);

    // Keys strictly sorted ASCII: act < bias_sum < id < norm < params < shape < tag
    layers.push(
      VDict([
        [VStr("act"), VStr(ACTS[(idx + l) % ACTS.length])],
        [VStr("bias_sum"), VF64(dyadicFloat(rng()))],
        [VStr("id"), VI64(l < 8 ? l : 256 + l * 17)],
        [VStr("norm"), VF64(dyadicFloat(rng()))],
        [VStr("params"), VI64(((rng() & 0x00ff_ffff) - 0x0010_0000))],
        [VStr("shape"), shape],
        [VStr("tag"), VStr(LAYER_TAGS[(idx + l) % LAYER_TAGS.length])],
      ]),
    );
  }

  // 32-byte digest (SHORT_BINBYTES in v3/v4, SHORT_BINSTRING in v2)
  const digest = new Uint8Array(32);
  for (let j = 0; j < 32; j++) digest[j] = rng() & 0xff;
  digest[0] = 0x00;
  digest[31] = 0xff;

  // 280..327 byte weights blob (BINBYTES in v3/v4, BINSTRING in v2)
  const blobLen = 280 + (idx % 48);
  const weightsBlob = new Uint8Array(blobLen);
  for (let j = 0; j < blobLen; j++) weightsBlob[j] = rng() & 0xff;

  // Config dict: strictly sorted ASCII keys
  // batch_size < clip_norm < dropout < dtype < lr < note < seed < shape
  const configDict = VDict([
    [VStr("batch_size"), VI64(idx % 2 === 0 ? 32 + (idx % 128) : 512 + (idx % 256))],
    [VStr("clip_norm"), VF64((1 + (idx % 8)) / 4.0)],
    [VStr("dropout"), VF64((idx % 5) / 16.0)],
    [VStr("dtype"), VStr(DTYPES[idx % DTYPES.length])],
    [VStr("lr"), VF64((1 + (idx % 7)) / 2048.0)],
    [VStr("note"), idx % 3 === 0 ? VNone() : VStr(`${NOTES[idx % NOTES.length]}-${idx}`)],
    [VStr("seed"), VI64(-1_048_576 + idx * 7919)],
    [VStr("shape"), VTuple([VI64(12 + (idx % 24)), VI64(16), VI64(1024 + (idx % 4) * 512)])],
  ]);

  // Token counter: exercise both >i64 positive BigInt, <i64 negative BigInt, and large i64 LONG1
  let tokenCounter;
  if (idx % 4 === 0) {
    tokenCounter = VBigInt((1n << 64n) + BigInt(idx) * 104729n + 17n);
  } else if (idx % 4 === 2) {
    tokenCounter = VBigInt(-((1n << 65n) + BigInt(idx) * 4099n + 3n));
  } else {
    tokenCounter = VI64(1_735_620_000_000_000n + BigInt(idx) * 9713n);
  }

  // Tags & frozen tags: Protocol 4 uses native EMPTY_SET/ADDITEMS & FROZENSET (sorted elements!);
  // Protocol 2/3 uses Tuple of identical sorted elements to stay pure data opcodes.
  const sortedTagStrs = [VStr("bf16"), VStr("cuda"), VStr("grad_ckpt"), VStr(`run_${String(idx).padStart(3, "0")}`)];
  const sortedTagInts = [VI64(100 + idx), VI64(2000 + idx), VI64(50000 + idx)];
  const tagsVal = protocol >= 4 ? VSet(sortedTagStrs) : VTuple(sortedTagStrs);
  const frozenVal = protocol >= 4 ? VFrozenSet(sortedTagInts) : VTuple(sortedTagInts);

  // Outer dict: strictly ascending ASCII keys!
  // active < checkpoint_id < config < digest < epoch < gradients < layers <
  // optional_err < step < tags < tags_frozen < token_counter < weights_blob
  return VDict([
    [VStr("active"), VBool((idx & 1) === 0)],
    [VStr("checkpoint_id"), VI64(1_735_600_000_000_000n + BigInt(idx) * 65537n)],
    [VStr("config"), configDict],
    [VStr("digest"), VBytes(digest)],
    [VStr("epoch"), VI64(idx % 250)],
    [VStr("gradients"), VList(grads)],
    [VStr("layers"), VList(layers)],
    [VStr("optional_err"), idx % 5 === 0 ? VStr(`warn_step_${idx}`) : VNone()],
    [VStr("step"), VI64(1000 + idx * 513)],
    [VStr("tags"), tagsVal],
    [VStr("tags_frozen"), frozenVal],
    [VStr("token_counter"), tokenCounter],
    [VStr("weights_blob"), VBytes(weightsBlob)],
  ]);
}

// Verify strict lexicographical key order in every Dict (guarantees Rust BTreeMap == Blood Vec)
function assertSortedKeys(node) {
  if (node.kind === "dict") {
    for (let i = 1; i < node.entries.length; i++) {
      const prev = node.entries[i - 1][0].v;
      const cur = node.entries[i][0].v;
      if (!(prev < cur)) {
        throw new Error(`unsorted dict keys: "${prev}" >= "${cur}"`);
      }
    }
    for (const [, v] of node.entries) assertSortedKeys(v);
  } else if (node.kind === "list" || node.kind === "tuple") {
    for (const x of node.v) assertSortedKeys(x);
  } else if (node.kind === "set" || node.kind === "frozenset") {
    for (let i = 1; i < node.v.length; i++) {
      if (!(node.v[i - 1].v < node.v[i].v)) {
        throw new Error(`unsorted set elements at index ${i}`);
      }
    }
  }
}

const PAYLOAD_COUNT = 120;
const chunks = [];
let totalLen = 0;
let oracleHash = FNV_OFFSET;
const countsByProto = { 2: 0, 3: 0, 4: 0 };

for (let i = 0; i < PAYLOAD_COUNT; i++) {
  const proto = [2, 3, 4][i % 3];
  countsByProto[proto]++;
  const rec = buildRecord(i, proto);
  assertSortedKeys(rec);
  const wire = encodePickle(rec, proto);

  // Independently decode emitted wire bytes and verify checksum parity with source tree
  const decoded = decodePickleOracle(wire);
  const hSrc = foldValueOracle(FNV_OFFSET, rec);
  const hDec = foldValueOracle(FNV_OFFSET, decoded);
  if (hSrc !== hDec) {
    throw new Error(`oracle round-trip mismatch at payload ${i} (proto ${proto})`);
  }

  // Frame: u32_be length + payload
  const hdr = new Uint8Array(4);
  new DataView(hdr.buffer).setUint32(0, wire.length, false);
  chunks.push(hdr, wire);
  totalLen += 4 + wire.length;

  oracleHash = mix(oracleHash, BigInt(wire.length));
  oracleHash = foldValueOracle(oracleHash, decoded);
}

oracleHash = mix(oracleHash, BigInt(PAYLOAD_COUNT));
if (oracleHash === REJECTED) oracleHash ^= 1n;

const out = new Uint8Array(totalLen);
let off = 0;
for (const c of chunks) {
  out.set(c, off);
  off += c.length;
}

writeFileSync(OUT_PATH, out);
const sha256 = createHash("sha256").update(out).digest("hex");
console.log(
  JSON.stringify(
    {
      path: OUT_PATH,
      bytes: out.length,
      kib: Number((out.length / 1024).toFixed(2)),
      payloads: PAYLOAD_COUNT,
      by_protocol: countsByProto,
      sha256,
      fnv1a_hex: `0x${oracleHash.toString(16).padStart(16, "0")}`,
      fnv1a_dec: oracleHash.toString(10),
    },
    null,
    2,
  ),
);
