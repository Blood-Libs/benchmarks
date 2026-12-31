#!/usr/bin/env node
// Deterministic fixture generator + independent Erlang ETF v131 wire oracle for 215-erlang-etf.
// Produces _bench/215-erlang-etf/fixture.bin (~240 KiB, 600 real uncompressed ETF v131 terms)
// framed as (len: u32_le, payload[len]) covering GenServer calls, Phoenix Channel messages,
// and distributed BEAM ETS sync envelopes across all core ETF tags compatible with `eetf 0.12.0`.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// ETF v131 wire tags
const ETF_VERSION = 131;
const NEW_FLOAT_EXT = 70;
const BIT_BINARY_EXT = 77;
const NEW_PID_EXT = 88;
const NEW_PORT_EXT = 89;
const NEWER_REFERENCE_EXT = 90;
const SMALL_INTEGER_EXT = 97;
const INTEGER_EXT = 98;
const ATOM_EXT = 100;
const PORT_EXT = 102;
const PID_EXT = 103;
const SMALL_TUPLE_EXT = 104;
const LARGE_TUPLE_EXT = 105;
const NIL_EXT = 106;
const STRING_EXT = 107;
const LIST_EXT = 108;
const BINARY_EXT = 109;
const SMALL_BIG_EXT = 110;
const LARGE_BIG_EXT = 111;
const EXPORT_EXT = 113;
const NEW_REFERENCE_EXT = 114;
const SMALL_ATOM_EXT = 115;
const MAP_EXT = 116;
const ATOM_UTF8_EXT = 118;
const SMALL_ATOM_UTF8_EXT = 119;
const V4_PORT_EXT = 120;

// FNV-1a 64-bit constants (exact parity with Blood & Rust kernels)
const MASK64 = 0xffffffffffffffffn;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MAP_MIX_MUL = 0x9e3779b97f4a7c15n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf, start = 0, end = buf.length) {
  for (let i = start; i < end; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// Deterministic Mulberry32 PRNG (zero Math.random / Date.now)
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// ---------------------------------------------------------------------------
// ETF v131 Binary Encoder Helpers (strictly spec-compliant with OTP & eetf 0.12.0)
// ---------------------------------------------------------------------------

class EtfBuf {
  constructor() {
    this.chunks = [];
  }
  u8(v) {
    this.chunks.push(Buffer.from([v & 0xff]));
  }
  u16be(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(v & 0xffff, 0);
    this.chunks.push(b);
  }
  u32be(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.chunks.push(b);
  }
  i32be(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32BE(v | 0, 0);
    this.chunks.push(b);
  }
  u64be(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64BE(BigInt(v) & MASK64, 0);
    this.chunks.push(b);
  }
  f64be(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeDoubleBE(v, 0);
    this.chunks.push(b);
  }
  raw(buf) {
    this.chunks.push(buf);
  }
  smallInt(v) {
    this.u8(SMALL_INTEGER_EXT);
    this.u8(v);
  }
  int32(v) {
    if (v >= 0 && v <= 255) {
      this.smallInt(v);
    } else {
      this.u8(INTEGER_EXT);
      this.i32be(v);
    }
  }
  float64(v) {
    this.u8(NEW_FLOAT_EXT);
    this.f64be(v);
  }
  bigInt(negative, digitsLe) {
    // digitsLe must be canonical (either [0] with negative=false, or non-empty with last byte != 0)
    if (digitsLe.length <= 255) {
      this.u8(SMALL_BIG_EXT);
      this.u8(digitsLe.length);
    } else {
      this.u8(LARGE_BIG_EXT);
      this.u32be(digitsLe.length);
    }
    this.u8(negative ? 1 : 0);
    this.raw(Buffer.from(digitsLe));
  }
  atomUtf8(s, forceWide = false) {
    const b = Buffer.from(s, 'utf8');
    if (!forceWide && b.length <= 255) {
      this.u8(SMALL_ATOM_UTF8_EXT);
      this.u8(b.length);
    } else {
      this.u8(ATOM_UTF8_EXT);
      this.u16be(b.length);
    }
    this.raw(b);
  }
  atomAsciiLegacy(s, small = false) {
    const b = Buffer.from(s, 'ascii');
    if (small) {
      this.u8(SMALL_ATOM_EXT);
      this.u8(b.length);
    } else {
      this.u8(ATOM_EXT);
      this.u16be(b.length);
    }
    this.raw(b);
  }
  binary(buf) {
    this.u8(BINARY_EXT);
    this.u32be(buf.length);
    this.raw(buf);
  }
  binaryStr(s) {
    this.binary(Buffer.from(s, 'utf8'));
  }
  bitBinary(bytes, bits) {
    // Wire-aligned: last byte holds `bits` (1..=8) MSBs, unused low bits zeroed
    const b = Buffer.from(bytes);
    const mask = (0xff << (8 - bits)) & 0xff;
    b[b.length - 1] &= mask;
    this.u8(BIT_BINARY_EXT);
    this.u32be(b.length);
    this.u8(bits);
    this.raw(b);
  }
  byteString(buf) {
    this.u8(STRING_EXT);
    this.u16be(buf.length);
    this.raw(buf);
  }
  nil() {
    this.u8(NIL_EXT);
  }
  tupleHeader(arity) {
    if (arity <= 255) {
      this.u8(SMALL_TUPLE_EXT);
      this.u8(arity);
    } else {
      this.u8(LARGE_TUPLE_EXT);
      this.u32be(arity);
    }
  }
  listHeader(len) {
    this.u8(LIST_EXT);
    this.u32be(len);
  }
  mapHeader(arity) {
    this.u8(MAP_EXT);
    this.u32be(arity);
  }
  newPid(node, id, serial, creation) {
    this.u8(NEW_PID_EXT);
    this.atomUtf8(node);
    this.u32be(id);
    this.u32be(serial);
    this.u32be(creation);
  }
  oldPid(node, id, serial, creation8) {
    this.u8(PID_EXT);
    this.atomAsciiLegacy(node, false);
    this.u32be(id);
    this.u32be(serial);
    this.u8(creation8);
  }
  port(node, idBig, creation) {
    if (idBig <= 0xffffffffn) {
      this.u8(NEW_PORT_EXT);
      this.atomUtf8(node);
      this.u32be(Number(idBig));
      this.u32be(creation);
    } else {
      this.u8(V4_PORT_EXT);
      this.atomUtf8(node);
      this.u64be(idBig);
      this.u32be(creation);
    }
  }
  newerRef(node, creation, ids) {
    this.u8(NEWER_REFERENCE_EXT);
    this.u16be(ids.length);
    this.atomUtf8(node);
    this.u32be(creation);
    for (const w of ids) this.u32be(w);
  }
  newRef(node, creation8, ids) {
    this.u8(NEW_REFERENCE_EXT);
    this.u16be(ids.length);
    this.atomAsciiLegacy(node, true);
    this.u8(creation8);
    for (const w of ids) this.u32be(w);
  }
  exportFun(mod, fn, arity) {
    this.u8(EXPORT_EXT);
    this.atomUtf8(mod);
    this.atomUtf8(fn);
    this.smallInt(arity);
  }
  finishTerm() {
    return Buffer.concat([Buffer.from([ETF_VERSION]), ...this.chunks]);
  }
}

function randBytes(rng, len) {
  const b = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) b[i] = rng() & 0xff;
  return b;
}

function randBigIntDigits(rng, len) {
  const d = [];
  for (let i = 0; i < len; i++) d.push(rng() & 0xff);
  if (d[len - 1] === 0) d[len - 1] = 1 + (rng() % 254);
  return d;
}

const NODES = [
  'beam_core@node01.prod.internal',
  'phoenix_edge@eu-west-2.mesh',
  'worker_pool@us-east-1.cluster',
  'ets_replica@sa-east-1.beam',
];
const STATUS_ATOMS = ['ok', 'queued', 'acked', 'retried', 'settled', 'ação', 'café', 'módulo'];
const REGIONS = ['sa-east-1', 'us-east-1', 'eu-central-1', 'ap-northeast-1'];
const MODULES = ['Elixir.OrderEngine', 'Elixir.Phoenix.Channel', 'Elixir.Telemetry.Metrics', 'ets'];
const FUNCS = ['handle_call', 'broadcast_from', 'dispatch_batch', 'insert'];

// Archetype 0: GenServer $gen_call envelope with nested Elixir struct map
function buildGenServerCall(rng, idx) {
  const b = new EtfBuf();
  const node = NODES[idx % NODES.length];
  b.tupleHeader(3);
  b.atomUtf8('$gen_call');

  // From tuple: {pid, ref}
  b.tupleHeader(2);
  b.newPid(node, 1000 + idx, idx & 0x7f, 1 + (idx % 4));
  b.newerRef(node, 1 + (idx % 4), [rng(), rng(), rng()]);

  // Request tuple: {:dispatch, %Elixir.Beam.OrderEvent{...}}
  b.tupleHeader(2);
  b.atomUtf8('dispatch');
  b.mapHeader(9);

  b.atomUtf8('__struct__');
  b.atomUtf8('Elixir.Beam.OrderEvent');

  b.atomUtf8('order_id');
  b.bigInt((idx & 1) === 1, randBigIntDigits(rng, 10 + (idx % 5)));

  b.atomUtf8('seq');
  b.int32((idx & 3) === 0 ? -(100000 + idx * 17) : (50000 + idx * 31));

  b.atomUtf8('priority');
  b.smallInt(idx % 256);

  b.atomUtf8('status');
  b.atomUtf8(STATUS_ATOMS[idx % STATUS_ATOMS.length], (idx % 7) === 0);

  b.atomUtf8('price');
  b.float64(((rng() % 200000) - 100000) / 16.0);

  b.atomUtf8('tags');
  b.listHeader(3);
  b.atomUtf8(STATUS_ATOMS[(idx + 1) % STATUS_ATOMS.length]);
  b.atomUtf8(STATUS_ATOMS[(idx + 2) % STATUS_ATOMS.length]);
  b.atomAsciiLegacy(REGIONS[idx % REGIONS.length], true);
  b.nil();

  b.atomUtf8('payload');
  b.binary(randBytes(rng, 20 + (idx % 16)));

  b.atomUtf8('flags_and_cb');
  b.tupleHeader(3);
  b.bitBinary(randBytes(rng, 4 + (idx % 4)), 1 + (idx % 7));
  b.byteString(Buffer.from(`route/v2/shard-${idx % 32}`, 'ascii'));
  b.exportFun(MODULES[idx % MODULES.length], FUNCS[idx % FUNCS.length], (idx % 4) + 1);

  return b.finishTerm();
}

// Archetype 1: Phoenix Channel / PubSub broadcast message
function buildPhoenixMessage(rng, idx) {
  const b = new EtfBuf();
  const node = NODES[(idx + 1) % NODES.length];
  b.tupleHeader(2);
  b.atomUtf8('ok');

  b.mapHeader(8);

  b.atomUtf8('__struct__');
  b.atomUtf8('Elixir.Phoenix.Socket.Message');

  b.atomUtf8('topic');
  b.binaryStr(`room:telemetry:${idx % 64}`);

  b.atomUtf8('event');
  b.binaryStr('metrics_snapshot');

  b.atomUtf8('join_ref');
  b.smallInt((idx * 3) & 0xff);

  b.atomUtf8('from_pid');
  if ((idx & 1) === 0) {
    b.newPid(node, 4000 + idx, (idx >> 2) & 0xff, 2);
  } else {
    b.oldPid(node, 4000 + idx, (idx >> 2) & 0xff, 2);
  }

  b.atomUtf8('socket_port');
  const portId = ((idx & 2) === 0)
    ? (0x0000000400000000n | BigInt(rng()))
    : BigInt(100 + idx);
  b.port(node, portId, 2);

  b.atomUtf8('samples');
  b.listHeader(4);
  for (let s = 0; s < 4; s++) {
    b.tupleHeader(4);
    b.atomUtf8(`m_${s}`);
    b.float64(((rng() % 65536) - 32768) / 32.0);
    b.int32((rng() | 0) >> 4);
    b.smallInt((idx + s * 13) & 0xff);
  }
  b.nil();

  b.atomUtf8('meta');
  b.mapHeader(5);
  b.atomUtf8('region');
  b.atomUtf8(REGIONS[idx % REGIONS.length]);
  b.atomUtf8('ref');
  b.newRef(node, 3, [rng(), rng()]);
  b.atomUtf8('empty');
  b.nil();
  b.atomUtf8('trace_id');
  b.binary(randBytes(rng, 16));
  b.atomUtf8('blob');
  b.binary(randBytes(rng, 10 + (idx % 10)));

  return b.finishTerm();
}

// Archetype 2: Distributed ETS Replication Batch (including improper list & nested maps)
function buildEtsReplication(rng, idx) {
  const b = new EtfBuf();
  const node = NODES[(idx + 2) % NODES.length];
  b.tupleHeader(5);
  b.atomUtf8('ets_sync');
  b.smallInt(2);
  b.newPid(node, 9000 + idx, 1, 7);
  b.exportFun('ets', 'insert', 2);

  b.mapHeader(5);

  b.atomUtf8('checkpoint');
  if (idx % 10 === 0) {
    b.bigInt(false, [0]);
  } else {
    b.bigInt((idx % 3) === 0, randBigIntDigits(rng, 9 + (idx % 4)));
  }

  b.atomUtf8('checksum_bits');
  b.bitBinary(randBytes(rng, 5), 2 + (idx % 6));

  b.atomUtf8('table_name');
  b.byteString(Buffer.from(`ets_orders_part_${idx % 16}`, 'ascii'));

  b.atomUtf8('tail_marker');
  b.listHeader(2);
  b.atomUtf8('head_item');
  b.smallInt(idx & 0xff);
  b.int32(-((idx + 1) * 19)); // Improper list tail!

  b.atomUtf8('shards');
  b.listHeader(3);
  for (let sh = 0; sh < 3; sh++) {
    b.mapHeader(3);
    b.atomUtf8('slot');
    b.int32(idx * 3 + sh);
    b.atomUtf8('ratio');
    b.float64((1 + (rng() % 1024)) / 64.0);
    b.atomUtf8('chunk');
    b.binary(randBytes(rng, 8 + ((idx + sh) % 8)));
  }
  b.nil();

  return b.finishTerm();
}

// ---------------------------------------------------------------------------
// Independent Wire Oracle (parses raw fixture.bin bytes -> FNV-1a 64-bit)
// ---------------------------------------------------------------------------

function readAtom(buf, st) {
  const tag = buf[st.pos++];
  let len = 0;
  if (tag === SMALL_ATOM_UTF8_EXT || tag === SMALL_ATOM_EXT) {
    len = buf[st.pos++];
  } else if (tag === ATOM_UTF8_EXT || tag === ATOM_EXT) {
    len = buf.readUInt16BE(st.pos);
    st.pos += 2;
  } else {
    throw new Error(`expected atom tag, got ${tag}`);
  }
  const s = buf.subarray(st.pos, st.pos + len);
  st.pos += len;
  return s;
}

function oracleFoldTerm(buf, st, h0, tagCounts) {
  const tag = buf[st.pos++];
  tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
  let h = h0;

  if (tag === SMALL_INTEGER_EXT) {
    const v = buf[st.pos++];
    return mix(mix(h, 1n), BigInt(v));
  }
  if (tag === INTEGER_EXT) {
    const v = buf.readUInt32BE(st.pos);
    st.pos += 4;
    return mix(mix(h, 1n), BigInt(v));
  }
  if (tag === SMALL_BIG_EXT || tag === LARGE_BIG_EXT) {
    const n = tag === SMALL_BIG_EXT ? buf[st.pos++] : buf.readUInt32BE(st.pos);
    if (tag === LARGE_BIG_EXT) st.pos += 4;
    const sign = buf[st.pos++];
    const raw = buf.subarray(st.pos, st.pos + n);
    st.pos += n;
    let m = raw.length;
    while (m > 0 && raw[m - 1] === 0) m--;
    if (m === 0) {
      h = mix(mix(mix(h, 2n), 0n), 1n);
      return mix(h, 0n);
    }
    h = mix(mix(mix(h, 2n), BigInt(sign)), BigInt(m));
    return foldBytes(h, raw, 0, m);
  }
  if (tag === NEW_FLOAT_EXT) {
    const bits = buf.readBigUInt64BE(st.pos);
    st.pos += 8;
    return mix(mix(h, 3n), bits);
  }
  if (tag === SMALL_ATOM_UTF8_EXT || tag === ATOM_UTF8_EXT || tag === SMALL_ATOM_EXT || tag === ATOM_EXT) {
    const len = (tag === SMALL_ATOM_UTF8_EXT || tag === SMALL_ATOM_EXT)
      ? buf[st.pos++]
      : ((st.pos += 2), buf.readUInt16BE(st.pos - 2));
    const s = buf.subarray(st.pos, st.pos + len);
    st.pos += len;
    h = mix(mix(h, 4n), BigInt(len));
    return foldBytes(h, s);
  }
  if (tag === BINARY_EXT) {
    const len = buf.readUInt32BE(st.pos);
    st.pos += 4;
    const s = buf.subarray(st.pos, st.pos + len);
    st.pos += len;
    h = mix(mix(h, 5n), BigInt(len));
    return foldBytes(h, s);
  }
  if (tag === BIT_BINARY_EXT) {
    const len = buf.readUInt32BE(st.pos);
    st.pos += 4;
    const bits = buf[st.pos++];
    const s = buf.subarray(st.pos, st.pos + len);
    st.pos += len;
    h = mix(mix(mix(h, 6n), BigInt(len)), BigInt(bits));
    if (len > 0) {
      h = foldBytes(h, s, 0, len - 1);
      const lastShifted = s[len - 1] >>> (8 - bits);
      h = mix(h, BigInt(lastShifted));
    }
    return h;
  }
  if (tag === STRING_EXT) {
    const len = buf.readUInt16BE(st.pos);
    st.pos += 2;
    const s = buf.subarray(st.pos, st.pos + len);
    st.pos += len;
    h = mix(mix(h, 7n), BigInt(len));
    return foldBytes(h, s);
  }
  if (tag === NIL_EXT) {
    return mix(h, 8n);
  }
  if (tag === LIST_EXT) {
    const len = buf.readUInt32BE(st.pos);
    st.pos += 4;
    h = mix(mix(h, 9n), BigInt(len));
    for (let i = 0; i < len; i++) {
      h = oracleFoldTerm(buf, st, h, tagCounts);
    }
    return oracleFoldTerm(buf, st, h, tagCounts); // tail
  }
  if (tag === SMALL_TUPLE_EXT || tag === LARGE_TUPLE_EXT) {
    const arity = tag === SMALL_TUPLE_EXT ? buf[st.pos++] : ((st.pos += 4), buf.readUInt32BE(st.pos - 4));
    h = mix(mix(h, 10n), BigInt(arity));
    for (let i = 0; i < arity; i++) {
      h = oracleFoldTerm(buf, st, h, tagCounts);
    }
    return h;
  }
  if (tag === MAP_EXT) {
    const arity = buf.readUInt32BE(st.pos);
    st.pos += 4;
    let accSum = 0n;
    let accXor = 0n;
    for (let i = 0; i < arity; i++) {
      let eh = oracleFoldTerm(buf, st, FNV_OFFSET, tagCounts);
      eh = oracleFoldTerm(buf, st, eh, tagCounts);
      accSum = (accSum + eh) & MASK64;
      accXor = (accXor ^ ((eh * MAP_MIX_MUL) & MASK64)) & MASK64;
    }
    return mix(mix(mix(mix(h, 11n), BigInt(arity)), accSum), accXor);
  }
  if (tag === PID_EXT || tag === NEW_PID_EXT) {
    const node = readAtom(buf, st);
    const id = buf.readUInt32BE(st.pos);
    const serial = buf.readUInt32BE(st.pos + 4);
    st.pos += 8;
    const creation = tag === PID_EXT ? buf[st.pos++] : ((st.pos += 4), buf.readUInt32BE(st.pos - 4));
    h = mix(mix(h, 12n), BigInt(node.length));
    h = foldBytes(h, node);
    return mix(mix(mix(h, BigInt(id)), BigInt(serial)), BigInt(creation));
  }
  if (tag === PORT_EXT || tag === NEW_PORT_EXT || tag === V4_PORT_EXT) {
    const node = readAtom(buf, st);
    let id;
    if (tag === V4_PORT_EXT) {
      id = buf.readBigUInt64BE(st.pos);
      st.pos += 8;
    } else {
      id = BigInt(buf.readUInt32BE(st.pos));
      st.pos += 4;
    }
    const creation = tag === PORT_EXT ? buf[st.pos++] : ((st.pos += 4), buf.readUInt32BE(st.pos - 4));
    h = mix(mix(h, 13n), BigInt(node.length));
    h = foldBytes(h, node);
    return mix(mix(h, id), BigInt(creation));
  }
  if (tag === NEW_REFERENCE_EXT || tag === NEWER_REFERENCE_EXT) {
    const cnt = buf.readUInt16BE(st.pos);
    st.pos += 2;
    const node = readAtom(buf, st);
    const creation = tag === NEW_REFERENCE_EXT ? buf[st.pos++] : ((st.pos += 4), buf.readUInt32BE(st.pos - 4));
    h = mix(mix(h, 14n), BigInt(node.length));
    h = foldBytes(h, node);
    h = mix(mix(h, BigInt(creation)), BigInt(cnt));
    for (let i = 0; i < cnt; i++) {
      const w = buf.readUInt32BE(st.pos);
      st.pos += 4;
      h = mix(h, BigInt(w));
    }
    return h;
  }
  if (tag === EXPORT_EXT) {
    const mod = readAtom(buf, st);
    const fn = readAtom(buf, st);
    const arityTag = buf[st.pos++];
    if (arityTag !== SMALL_INTEGER_EXT) throw new Error(`expected small int arity, got ${arityTag}`);
    const arity = buf[st.pos++];
    h = mix(mix(h, 15n), BigInt(mod.length));
    h = foldBytes(h, mod);
    h = mix(h, BigInt(fn.length));
    h = foldBytes(h, fn);
    return mix(h, BigInt(arity));
  }
  throw new Error(`unexpected tag ${tag} at pos ${st.pos - 1}`);
}

function oracleRun(buf) {
  let h = FNV_OFFSET;
  let pos = 0;
  let count = 0n;
  const tagCounts = new Map();

  while (pos < buf.length) {
    const plen = buf.readUInt32LE(pos);
    pos += 4;
    const payload = buf.subarray(pos, pos + plen);
    pos += plen;
    if (payload[0] !== ETF_VERSION) throw new Error(`bad magic ${payload[0]}`);
    h = mix(h, BigInt(plen));
    const st = { pos: 1 };
    h = oracleFoldTerm(payload, st, h, tagCounts);
    if (st.pos !== payload.length) {
      throw new Error(`trailing bytes in frame ${count}: ${st.pos} != ${payload.length}`);
    }
    count += 1n;
  }
  if (count === 0n) throw new Error('empty stream');
  h = mix(h, count);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, count: Number(count), tagCounts };
}

function generateBuffer() {
  const rng = makeRng(0x215e7f01);
  const frames = [];
  const TOTAL_TERMS = 600;

  for (let i = 0; i < TOTAL_TERMS; i++) {
    let payload;
    const kind = i % 3;
    if (kind === 0) payload = buildGenServerCall(rng, i);
    else if (kind === 1) payload = buildPhoenixMessage(rng, i);
    else payload = buildEtsReplication(rng, i);

    const hdr = Buffer.allocUnsafe(4);
    hdr.writeUInt32LE(payload.length, 0);
    frames.push(hdr, payload);
  }
  return Buffer.concat(frames);
}

const buf1 = generateBuffer();
const buf2 = generateBuffer();
const sha1 = createHash('sha256').update(buf1).digest('hex');
const sha2 = createHash('sha256').update(buf2).digest('hex');
if (sha1 !== sha2 || !buf1.equals(buf2)) {
  throw new Error('non-deterministic fixture generation!');
}

writeFileSync(OUT_PATH, buf1);
const res = oracleRun(buf1);
const hex = '0x' + res.checksum.toString(16).padStart(16, '0');
console.log(`fixture: ${OUT_PATH}`);
console.log(`bytes:   ${buf1.length} (${(buf1.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:  ${sha1} (2x verified identical)`);
console.log(`terms:   ${res.count}`);
console.log(`fnv1a64: ${hex} (${res.checksum.toString(10)})`);
const sortedTags = [...res.tagCounts.entries()].sort((a, b) => a[0] - b[0]);
console.log('tags:   ', sortedTags.map(([k, v]) => `${k}:${v}`).join(' '));
