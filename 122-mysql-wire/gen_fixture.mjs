#!/usr/bin/env node
// Deterministic generator + independent JS wire oracle for _bench/122-mysql-wire/fixture.bin.
// Generates a realistic MySQL 8.0 wire session (4-byte u24_le + seq_id packets):
//   1. HandshakePacket v10 (caching_sha2_password)
//   2. OkPacket (0x00, with CLIENT_SESSION_TRACK info + session_state_changes)
//   3. ErrPacket (0xFF, Protocol 4.1 #42S02)
//   4. EofPacket (0xFE, 5 bytes)
//   5. Column Count packet (lenenc_int = 12) + 12 ColumnDefinition41 packets + EofPacket
//   6. 300 Binary ResultSet Rows (server NULL-bitmap offset 2, all 12 column types) + EofPacket
//   7. 300 Text ResultSet Rows (0xFB NULL + lenenc_str) + ResultSetTerminator OkPacket (0xFE, 7B)

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt.asUintN(64, v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  let acc = h;
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function foldLenBytes(h, bytes) {
  return foldBytes(mix(h, BigInt(bytes.length)), bytes);
}

// Deterministic SplitMix64 PRNG
let rngState = 0x1220_5951_4c57_4952n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}

function nextInt(max) {
  return Number(nextU64() % BigInt(max));
}

// Growable byte builder
class Buf {
  constructor() {
    this.chunks = [];
  }
  u8(v) {
    this.chunks.push(Buffer.from([v & 0xff]));
  }
  i8(v) {
    const b = Buffer.alloc(1);
    b.writeInt8(v, 0);
    this.chunks.push(b);
  }
  u16le(v) {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v & 0xffff, 0);
    this.chunks.push(b);
  }
  i16le(v) {
    const b = Buffer.alloc(2);
    b.writeInt16LE(v, 0);
    this.chunks.push(b);
  }
  u24le(v) {
    this.chunks.push(Buffer.from([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff]));
  }
  u32le(v) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.chunks.push(b);
  }
  i32le(v) {
    const b = Buffer.alloc(4);
    b.writeInt32LE(v | 0, 0);
    this.chunks.push(b);
  }
  u64le(v) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt.asUintN(64, v), 0);
    this.chunks.push(b);
  }
  i64le(v) {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(BigInt.asIntN(64, v), 0);
    this.chunks.push(b);
  }
  f32le(v) {
    const b = Buffer.alloc(4);
    b.writeFloatLE(v, 0);
    this.chunks.push(b);
  }
  f64le(v) {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(v, 0);
    this.chunks.push(b);
  }
  bytes(b) {
    this.chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(b));
  }
  zeros(n) {
    this.chunks.push(Buffer.alloc(n));
  }
  nulStr(s) {
    this.bytes(Buffer.from(s, 'utf8'));
    this.u8(0);
  }
  lenencInt(n) {
    const v = BigInt(n);
    if (v < 251n) {
      this.u8(Number(v));
    } else if (v < 65536n) {
      this.u8(0xfc);
      this.u16le(Number(v));
    } else if (v < 16777216n) {
      this.u8(0xfd);
      this.u24le(Number(v));
    } else {
      this.u8(0xfe);
      this.u64le(v);
    }
  }
  lenencBytes(b) {
    const buf = Buffer.isBuffer(b) ? b : Buffer.from(b);
    this.lenencInt(buf.length);
    this.bytes(buf);
  }
  lenencStr(s) {
    this.lenencBytes(Buffer.from(s, 'utf8'));
  }
  toBuffer() {
    return Buffer.concat(this.chunks);
  }
}

// MySQL constants
const CLIENT_LONG_PASSWORD = 0x0000_0001;
const CLIENT_LONG_FLAG = 0x0000_0004;
const CLIENT_PROTOCOL_41 = 0x0000_0200;
const CLIENT_TRANSACTIONS = 0x0000_2000;
const CLIENT_SECURE_CONNECTION = 0x0000_8000;
const CLIENT_PLUGIN_AUTH = 0x0008_0000;
const CLIENT_SESSION_TRACK = 0x0080_0000;
const CLIENT_DEPRECATE_EOF = 0x0100_0000;

const SERVER_STATUS_AUTOCOMMIT = 0x0002;
const SERVER_MORE_RESULTS_EXISTS = 0x0008;
const SERVER_SESSION_STATE_CHANGED = 0x4000;

const NOT_NULL_FLAG = 0x0001;
const PRI_KEY_FLAG = 0x0002;
const BLOB_FLAG = 0x0010;
const UNSIGNED_FLAG = 0x0020;
const BINARY_FLAG = 0x0080;
const NUM_FLAG = 0x8000;

const TYPE_DECIMAL = 0x00;
const TYPE_TINY = 0x01;
const TYPE_SHORT = 0x02;
const TYPE_LONG = 0x03;
const TYPE_FLOAT = 0x04;
const TYPE_DOUBLE = 0x05;
const TYPE_LONGLONG = 0x08;
const TYPE_DATE = 0x0a;
const TYPE_TIME = 0x0b;
const TYPE_DATETIME = 0x0c;
const TYPE_VARCHAR = 0x0f;
const TYPE_BLOB = 0xfc;

const CHARSET_UTF8MB4 = 45;
const CHARSET_BINARY = 63;

const SESSION_CAPS =
  CLIENT_LONG_PASSWORD |
  CLIENT_LONG_FLAG |
  CLIENT_PROTOCOL_41 |
  CLIENT_TRANSACTIONS |
  CLIENT_SECURE_CONNECTION |
  CLIENT_PLUGIN_AUTH |
  CLIENT_SESSION_TRACK |
  CLIENT_DEPRECATE_EOF;

const COLUMNS = [
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'id', orgName: 'event_id', charset: CHARSET_BINARY, length: 20, type: TYPE_LONGLONG, flags: NOT_NULL_FLAG | PRI_KEY_FLAG | NUM_FLAG, decimals: 0 },
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'tenant_name', orgName: 'tenant', charset: CHARSET_UTF8MB4, length: 255, type: TYPE_VARCHAR, flags: 0, decimals: 0 },
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'score', orgName: 'score', charset: CHARSET_BINARY, length: 22, type: TYPE_DOUBLE, flags: NUM_FLAG, decimals: 31 },
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'event_count', orgName: 'cnt', charset: CHARSET_BINARY, length: 10, type: TYPE_LONG, flags: UNSIGNED_FLAG | NUM_FLAG, decimals: 0 },
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'created_at', orgName: 'created_at', charset: CHARSET_BINARY, length: 26, type: TYPE_DATETIME, flags: BINARY_FLAG, decimals: 6 },
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'elapsed', orgName: 'elapsed', charset: CHARSET_BINARY, length: 17, type: TYPE_TIME, flags: BINARY_FLAG, decimals: 6 },
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'priority', orgName: 'prio', charset: CHARSET_BINARY, length: 4, type: TYPE_TINY, flags: NUM_FLAG, decimals: 0 },
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'payload', orgName: 'raw_payload', charset: CHARSET_BINARY, length: 65535, type: TYPE_BLOB, flags: BLOB_FLAG | BINARY_FLAG, decimals: 0 },
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'amount', orgName: 'amount_dec', charset: CHARSET_BINARY, length: 18, type: TYPE_DECIMAL, flags: NUM_FLAG, decimals: 4 },
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'region_code', orgName: 'region', charset: CHARSET_BINARY, length: 6, type: TYPE_SHORT, flags: NUM_FLAG, decimals: 0 },
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'ratio', orgName: 'ratio', charset: CHARSET_BINARY, length: 12, type: TYPE_FLOAT, flags: NUM_FLAG, decimals: 31 },
  { schema: 'analytics', table: 'ev', orgTable: 'events', name: 'birth_date', orgName: 'event_date', charset: CHARSET_BINARY, length: 10, type: TYPE_DATE, flags: BINARY_FLAG, decimals: 0 },
];

const TENANTS = [
  'sa-east/SãoPaulo-cluster-01',
  'eu-central/Zürich-edge-node',
  'ap-northeast/東京-primary-shard',
  'us-west/oregon-compute-pool-a',
  'eu-west/dublin-analytics-replica',
  'sa-south/Florianópolis-ingest',
  'ap-south/mumbai-warehouse-02',
  'us-east/virginia-realtime-hub',
];

const NUM_BIN_ROWS = 300;
const NUM_TXT_ROWS = 300;

function framePacket(out, payloadBuf, seqId) {
  out.u24le(payloadBuf.length);
  out.u8(seqId & 0xff);
  out.bytes(payloadBuf);
  return (seqId + 1) & 0xff;
}

function buildSession() {
  const stream = new Buf();
  let seq = 0;

  // 1. HandshakePacket v10
  {
    const p = new Buf();
    p.u8(10); // protocol_version
    p.nulStr('8.4.3-mysql-wire-bench');
    p.u32le(40961); // connection_id
    p.bytes(Buffer.from([0x21, 0x32, 0x43, 0x54, 0x65, 0x76, 0x87, 0x98])); // scramble_1
    p.u8(0); // filler
    p.u16le(SESSION_CAPS & 0xffff);
    p.u8(CHARSET_UTF8MB4);
    p.u16le(SERVER_STATUS_AUTOCOMMIT);
    p.u16le((SESSION_CAPS >>> 16) & 0xffff);
    p.u8(21); // auth_plugin_data_len
    p.zeros(10); // 6 reserved + 4 mariadb ext (0)
    p.bytes(Buffer.from([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0x00])); // scramble_2 (13B)
    p.nulStr('caching_sha2_password');
    seq = framePacket(stream, p.toBuffer(), seq);
  }

  // 2. OkPacket (0x00 with CLIENT_SESSION_TRACK info + session_state_changes)
  {
    const state = new Buf();
    // Schema change to "analytics"
    state.u8(0x01); // SESSION_TRACK_SCHEMA
    const schemaEntry = new Buf();
    schemaEntry.lenencStr('analytics');
    state.lenencBytes(schemaEntry.toBuffer());
    // System variable change: time_zone = +00:00
    state.u8(0x00); // SESSION_TRACK_SYSTEM_VARIABLES
    const svEntry = new Buf();
    svEntry.lenencStr('time_zone');
    svEntry.lenencStr('+00:00');
    state.lenencBytes(svEntry.toBuffer());

    const p = new Buf();
    p.u8(0x00);
    p.lenencInt(300); // affected_rows
    p.lenencInt(900123456); // last_insert_id
    p.u16le(SERVER_STATUS_AUTOCOMMIT | SERVER_SESSION_STATE_CHANGED);
    p.u16le(1); // warnings
    p.lenencStr('Rows matched: 300  Changed: 300  Warnings: 1');
    p.lenencBytes(state.toBuffer());
    seq = framePacket(stream, p.toBuffer(), seq);
  }

  // 3. ErrPacket (0xFF, Protocol 4.1)
  {
    const p = new Buf();
    p.u8(0xff);
    p.u16le(1146);
    p.u8(0x23); // '#'
    p.bytes(Buffer.from('42S02', 'ascii'));
    p.bytes(Buffer.from("Table 'analytics.missing_events' doesn't exist", 'utf8'));
    seq = framePacket(stream, p.toBuffer(), seq);
  }

  // 4. EofPacket (0xFE, 5 bytes)
  {
    const p = new Buf();
    p.u8(0xfe);
    p.u16le(2); // warnings
    p.u16le(SERVER_STATUS_AUTOCOMMIT | SERVER_MORE_RESULTS_EXISTS);
    seq = framePacket(stream, p.toBuffer(), seq);
  }

  // 5. Column count packet (12) + 12 ColumnDefinition41 packets + EofPacket
  {
    const p = new Buf();
    p.lenencInt(COLUMNS.length);
    seq = framePacket(stream, p.toBuffer(), seq);
  }

  for (const col of COLUMNS) {
    const p = new Buf();
    p.lenencStr('def');
    p.lenencStr(col.schema);
    p.lenencStr(col.table);
    p.lenencStr(col.orgTable);
    p.lenencStr(col.name);
    p.lenencStr(col.orgName);
    p.u8(0x0c);
    p.u16le(col.charset);
    p.u32le(col.length);
    p.u8(col.type);
    p.u16le(col.flags);
    p.u8(col.decimals);
    p.u16le(0);
    seq = framePacket(stream, p.toBuffer(), seq);
  }

  {
    const p = new Buf();
    p.u8(0xfe);
    p.u16le(0);
    p.u16le(SERVER_STATUS_AUTOCOMMIT);
    seq = framePacket(stream, p.toBuffer(), seq);
  }

  // 6. 300 Binary ResultSet Rows
  for (let rowIdx = 0; rowIdx < NUM_BIN_ROWS; rowIdx++) {
    const p = new Buf();
    p.u8(0x00); // Binary row header

    // Decide NULL mask for 12 columns (col 0 NOT NULL; cols 1..11 nullable ~12%)
    const nulls = new Array(COLUMNS.length).fill(false);
    const bm = Buffer.alloc((COLUMNS.length + 7 + 2) >> 3); // 2 bytes
    for (let c = 1; c < COLUMNS.length; c++) {
      if ((rowIdx + c * 5) % 9 === 0 || nextInt(12) === 0) {
        nulls[c] = true;
        const bitPos = c + 2;
        bm[bitPos >> 3] |= 1 << (bitPos & 7);
      }
    }
    p.bytes(bm);

    // col 0: LONGLONG signed
    const idVal = BigInt(rowIdx) * 1000003n - (rowIdx % 3 === 0 ? 50000000000n : -1000000000n);
    p.i64le(idVal);

    // col 1: VARCHAR
    if (!nulls[1]) {
      const base = TENANTS[rowIdx % TENANTS.length];
      const suffix = `-seq-${rowIdx}-tag-${(nextU32() & 0xffff).toString(16)}`;
      p.lenencStr(base + suffix);
    }

    // col 2: DOUBLE (exact binary fractions: integer / 16)
    if (!nulls[2]) {
      const n = (nextInt(65536) - 32768) / 16.0;
      p.f64le(n);
    }

    // col 3: LONG unsigned (includes values > 2^31)
    if (!nulls[3]) {
      const u = (rowIdx % 2 === 0 ? 0x80000000 : 0) + (nextU32() & 0x7fffffff);
      p.u32le(u >>> 0);
    }

    // col 4: DATETIME (mix len 0, 4, 7, 11)
    if (!nulls[4]) {
      const mode = rowIdx % 4;
      if (mode === 0) {
        p.u8(0);
      } else if (mode === 1) {
        p.u8(4);
        p.u16le(2020 + (rowIdx % 7));
        p.u8(1 + (rowIdx % 12));
        p.u8(1 + (rowIdx % 28));
      } else if (mode === 2) {
        p.u8(7);
        p.u16le(2020 + (rowIdx % 7));
        p.u8(1 + (rowIdx % 12));
        p.u8(1 + (rowIdx % 28));
        p.u8(rowIdx % 24);
        p.u8((rowIdx * 7) % 60);
        p.u8((rowIdx * 13) % 60);
      } else {
        p.u8(11);
        p.u16le(2020 + (rowIdx % 7));
        p.u8(1 + (rowIdx % 12));
        p.u8(1 + (rowIdx % 28));
        p.u8(rowIdx % 24);
        p.u8((rowIdx * 7) % 60);
        p.u8((rowIdx * 13) % 60);
        p.u32le(1 + nextInt(999999));
      }
    }

    // col 5: TIME (mix len 0, 8 pos/neg, 12 pos/neg)
    if (!nulls[5]) {
      const mode = rowIdx % 3;
      if (mode === 0) {
        p.u8(0);
      } else if (mode === 1) {
        p.u8(8);
        p.u8(rowIdx & 1);
        p.u32le(rowIdx % 35);
        p.u8(rowIdx % 24);
        p.u8((rowIdx * 3) % 60);
        p.u8((rowIdx * 11) % 60);
      } else {
        p.u8(12);
        p.u8((rowIdx + 1) & 1);
        p.u32le(1 + (rowIdx % 200));
        p.u8(rowIdx % 24);
        p.u8((rowIdx * 5) % 60);
        p.u8((rowIdx * 17) % 60);
        p.u32le(1 + nextInt(999999));
      }
    }

    // col 6: TINY signed
    if (!nulls[6]) {
      p.i8((nextInt(256) - 128));
    }

    // col 7: BLOB (binary non-UTF-8 payload, 160..300 bytes -> exercises both 1-byte and 0xFC 3-byte lenenc!)
    if (!nulls[7]) {
      const blen = 160 + nextInt(141);
      const blob = Buffer.alloc(blen);
      for (let b = 0; b < blen; b++) {
        blob[b] = (nextU32() & 0xff) ^ ((b * 37 + rowIdx) & 0xff);
      }
      p.lenencBytes(blob);
    }

    // col 8: DECIMAL (ASCII decimal string)
    if (!nulls[8]) {
      const sign = (rowIdx & 1) ? '-' : '';
      const whole = nextInt(999999);
      const frac = String(nextInt(10000)).padStart(4, '0');
      p.lenencStr(`${sign}${whole}.${frac}`);
    }

    // col 9: SHORT signed
    if (!nulls[9]) {
      p.i16le(nextInt(65536) - 32768);
    }

    // col 10: FLOAT (exact binary fractions: integer / 8)
    if (!nulls[10]) {
      const f = (nextInt(2048) - 1024) / 8.0;
      p.f32le(f);
    }

    // col 11: DATE (len 0 or 4)
    if (!nulls[11]) {
      if (rowIdx % 5 === 0) {
        p.u8(0);
      } else {
        p.u8(4);
        p.u16le(1975 + (rowIdx % 50));
        p.u8(1 + (rowIdx % 12));
        p.u8(1 + (rowIdx % 28));
      }
    }

    seq = framePacket(stream, p.toBuffer(), seq);
  }

  // Binary ResultSet terminating EofPacket (5 bytes)
  {
    const p = new Buf();
    p.u8(0xfe);
    p.u16le(0);
    p.u16le(SERVER_STATUS_AUTOCOMMIT | SERVER_MORE_RESULTS_EXISTS);
    seq = framePacket(stream, p.toBuffer(), seq);
  }

  // 7. 300 Text ResultSet Rows (12 text columns per row, mix of lenenc_str & 0xFB NULL)
  for (let rowIdx = 0; rowIdx < NUM_TXT_ROWS; rowIdx++) {
    const p = new Buf();
    const tenant = TENANTS[(rowIdx + 3) % TENANTS.length];
    const hexBytes = 100 + nextInt(60); // 200..318 ASCII hex chars -> exercises 1B and 0xFC 3B lenenc_str!
    const padHex = Buffer.from(
      Array.from({ length: hexBytes }, (_, k) => ((rowIdx * 19 + k * 7 + nextInt(256)) & 0xff).toString(16).padStart(2, '0')).join(''),
      'ascii',
    );
    const cells = [
      String(rowIdx * 1000003 - 500000),
      `${tenant}#row=${rowIdx}`,
      `${((nextInt(65536) - 32768) / 16.0).toFixed(4)}`,
      String(((rowIdx % 2 === 0 ? 0x80000000 : 0) + (nextU32() & 0x7fffffff)) >>> 0),
      `2026-${String(1 + (rowIdx % 12)).padStart(2, '0')}-${String(1 + (rowIdx % 28)).padStart(2, '0')} ${String(rowIdx % 24).padStart(2, '0')}:${String((rowIdx * 7) % 60).padStart(2, '0')}:${String((rowIdx * 13) % 60).padStart(2, '0')}.${String(nextInt(1000000)).padStart(6, '0')}`,
      `${rowIdx % 2 === 0 ? '' : '-'}${String(10 + (rowIdx % 90)).padStart(2, '0')}:${String((rowIdx * 3) % 60).padStart(2, '0')}:${String((rowIdx * 11) % 60).padStart(2, '0')}.123456`,
      String(nextInt(256) - 128),
      padHex,
      `${rowIdx % 2 === 0 ? '' : '-'}${nextInt(999999)}.${String(nextInt(10000)).padStart(4, '0')}`,
      String(nextInt(65536) - 32768),
      `${((nextInt(2048) - 1024) / 8.0).toFixed(3)}`,
      `199${rowIdx % 10}-${String(1 + (rowIdx % 12)).padStart(2, '0')}-${String(1 + (rowIdx % 28)).padStart(2, '0')}`,
    ];

    for (let c = 0; c < COLUMNS.length; c++) {
      if (c > 0 && ((rowIdx + c * 7) % 11 === 0 || nextInt(14) === 0)) {
        p.u8(0xfb); // NULL
      } else {
        const val = cells[c];
        p.lenencBytes(Buffer.isBuffer(val) ? val : Buffer.from(val, 'utf8'));
      }
    }
    seq = framePacket(stream, p.toBuffer(), seq);
  }

  // Final ResultSetTerminator OkPacket (0xFE, 7 bytes under CLIENT_DEPRECATE_EOF)
  {
    const p = new Buf();
    p.u8(0xfe);
    p.u8(0x00); // affected_rows = 0
    p.u8(0x00); // last_insert_id = 0
    p.u16le(SERVER_STATUS_AUTOCOMMIT);
    p.u16le(0); // warnings
    seq = framePacket(stream, p.toBuffer(), seq);
  }

  return stream.toBuffer();
}

// ---------------------------------------------------------------------------
// Independent JS wire decoder & FNV-1a oracle
// ---------------------------------------------------------------------------
class WireReader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
  }
  remaining() {
    return this.buf.length - this.pos;
  }
  u8() {
    if (this.pos >= this.buf.length) throw new Error('eof u8');
    return this.buf[this.pos++];
  }
  i8() {
    const v = this.buf.readInt8(this.pos);
    this.pos += 1;
    return v;
  }
  u16le() {
    const v = this.buf.readUInt16LE(this.pos);
    this.pos += 2;
    return v;
  }
  i16le() {
    const v = this.buf.readInt16LE(this.pos);
    this.pos += 2;
    return v;
  }
  u24le() {
    const v = this.buf[this.pos] | (this.buf[this.pos + 1] << 8) | (this.buf[this.pos + 2] << 16);
    this.pos += 3;
    return v >>> 0;
  }
  u32le() {
    const v = this.buf.readUInt32LE(this.pos);
    this.pos += 4;
    return v;
  }
  i32le() {
    const v = this.buf.readInt32LE(this.pos);
    this.pos += 4;
    return v;
  }
  u64le() {
    const v = this.buf.readBigUInt64LE(this.pos);
    this.pos += 8;
    return v;
  }
  i64le() {
    const v = this.buf.readBigInt64LE(this.pos);
    this.pos += 8;
    return v;
  }
  slice(n) {
    if (this.remaining() < n) throw new Error('eof slice');
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  rest() {
    const out = this.buf.subarray(this.pos);
    this.pos = this.buf.length;
    return out;
  }
  nulBytes() {
    const idx = this.buf.indexOf(0, this.pos);
    if (idx < 0) throw new Error('missing nul');
    const out = this.buf.subarray(this.pos, idx);
    this.pos = idx + 1;
    return out;
  }
  lenencInt() {
    const b = this.u8();
    if (b < 0xfb) return BigInt(b);
    if (b === 0xfc) return BigInt(this.u16le());
    if (b === 0xfd) return BigInt(this.u24le());
    if (b === 0xfe) return this.u64le();
    throw new Error(`bad lenenc ${b}`);
  }
  lenencBytes() {
    const n = Number(this.lenencInt());
    return this.slice(n);
  }
  nextPacket() {
    const len = this.u24le();
    const seq = this.u8();
    const payload = this.slice(len);
    return { seq, payload };
  }
}

function oracleOneCall(data) {
  const sr = new WireReader(data);
  let h = FNV_OFFSET;

  // 1. Handshake
  let caps = 0;
  {
    const pkt = sr.nextPacket();
    h = mix(h, BigInt(pkt.seq));
    const r = new WireReader(pkt.payload);
    const pver = r.u8();
    if (pver !== 10) throw new Error('bad pver');
    const sver = r.nulBytes();
    const connId = r.u32le();
    const s1 = r.slice(8);
    r.u8(); // filler
    const capLo = r.u16le();
    const charset = r.u8();
    const status = r.u16le();
    const capHi = r.u16le();
    const authLen = r.u8();
    r.slice(10);
    caps = (capLo | (capHi << 16)) >>> 0;
    const s2Len = Math.max(13, authLen - 8);
    const s2 = r.slice(s2Len);
    let plugin = r.rest();
    if (plugin.length > 0 && plugin[plugin.length - 1] === 0) {
      plugin = plugin.subarray(0, plugin.length - 1);
    }
    h = mix(h, BigInt(pver));
    h = foldLenBytes(h, sver);
    h = mix(h, BigInt(connId));
    h = foldBytes(h, s1);
    h = foldLenBytes(h, s2);
    h = mix(h, BigInt(caps));
    h = mix(h, BigInt(charset));
    h = mix(h, BigInt(status));
    h = foldLenBytes(h, plugin);
  }

  // 2. OkPacket
  {
    const pkt = sr.nextPacket();
    h = mix(h, BigInt(pkt.seq));
    const r = new WireReader(pkt.payload);
    if (r.u8() !== 0x00) throw new Error('bad ok');
    const aff = r.lenencInt();
    const lid = r.lenencInt();
    const status = r.u16le();
    const warn = r.u16le();
    let info = Buffer.alloc(0);
    let state = Buffer.alloc(0);
    if ((caps & CLIENT_SESSION_TRACK) !== 0 && r.remaining() > 0) {
      info = r.lenencBytes();
      if ((status & SERVER_SESSION_STATE_CHANGED) !== 0 && r.remaining() > 0) {
        state = r.lenencBytes();
      }
    }
    if (r.remaining() !== 0) throw new Error('trailing ok');
    h = mix(h, aff);
    h = mix(h, lid);
    h = mix(h, BigInt(status));
    h = mix(h, BigInt(warn));
    h = foldLenBytes(h, info);
    h = foldLenBytes(h, state);
  }

  // 3. ErrPacket
  {
    const pkt = sr.nextPacket();
    h = mix(h, BigInt(pkt.seq));
    const r = new WireReader(pkt.payload);
    if (r.u8() !== 0xff) throw new Error('bad err');
    const code = r.u16le();
    if (r.u8() !== 0x23) throw new Error('bad #');
    const sqlState = r.slice(5);
    const msg = r.rest();
    h = mix(h, BigInt(code));
    h = foldBytes(h, sqlState);
    h = foldLenBytes(h, msg);
  }

  // 4. EofPacket
  {
    const pkt = sr.nextPacket();
    h = mix(h, BigInt(pkt.seq));
    const r = new WireReader(pkt.payload);
    if (r.u8() !== 0xfe) throw new Error('bad eof');
    const warn = r.u16le();
    const status = r.u16le();
    if (r.remaining() !== 0) throw new Error('trailing eof');
    h = mix(h, BigInt(warn));
    h = mix(h, BigInt(status));
  }

  // 5. Column count + 12 ColumnDefinition41 + EofPacket
  let numCols = 0;
  {
    const pkt = sr.nextPacket();
    h = mix(h, BigInt(pkt.seq));
    const r = new WireReader(pkt.payload);
    numCols = Number(r.lenencInt());
    if (r.remaining() !== 0) throw new Error('trailing colcount');
    h = mix(h, BigInt(numCols));
  }

  const cols = [];
  for (let i = 0; i < numCols; i++) {
    const pkt = sr.nextPacket();
    h = mix(h, BigInt(pkt.seq));
    const r = new WireReader(pkt.payload);
    const catalog = r.lenencBytes();
    if (catalog.toString('ascii') !== 'def') throw new Error('bad catalog');
    const schema = r.lenencBytes();
    const table = r.lenencBytes();
    const orgTable = r.lenencBytes();
    const name = r.lenencBytes();
    const orgName = r.lenencBytes();
    if (r.u8() !== 0x0c) throw new Error('bad 0x0c');
    const charset = r.u16le();
    const colLen = r.u32le();
    const colType = r.u8();
    const flags = r.u16le();
    const decimals = r.u8();
    r.slice(2);
    if (r.remaining() !== 0) throw new Error('trailing col41');
    cols.push({ colType, flags });
    h = foldLenBytes(h, schema);
    h = foldLenBytes(h, table);
    h = foldLenBytes(h, orgTable);
    h = foldLenBytes(h, name);
    h = foldLenBytes(h, orgName);
    h = mix(h, BigInt(charset));
    h = mix(h, BigInt(colLen));
    h = mix(h, BigInt(colType));
    h = mix(h, BigInt(flags));
    h = mix(h, BigInt(decimals));
  }

  // Column defs EOF
  {
    const pkt = sr.nextPacket();
    h = mix(h, BigInt(pkt.seq));
    const r = new WireReader(pkt.payload);
    if (r.u8() !== 0xfe) throw new Error('bad col eof');
    const warn = r.u16le();
    const status = r.u16le();
    if (r.remaining() !== 0) throw new Error('trailing col eof');
    h = mix(h, BigInt(warn));
    h = mix(h, BigInt(status));
  }

  // 6. Binary ResultSet rows until 5-byte EOF
  let binRows = 0n;
  while (true) {
    const pkt = sr.nextPacket();
    if (pkt.payload.length === 5 && pkt.payload[0] === 0xfe) {
      h = mix(h, BigInt(pkt.seq));
      const r = new WireReader(pkt.payload);
      r.u8();
      const warn = r.u16le();
      const status = r.u16le();
      h = mix(h, BigInt(warn));
      h = mix(h, BigInt(status));
      break;
    }
    h = mix(h, BigInt(pkt.seq));
    const r = new WireReader(pkt.payload);
    if (r.u8() !== 0x00) throw new Error('bad binrow hdr');
    const bmLen = (numCols + 7 + 2) >> 3;
    const bm = r.slice(bmLen);
    for (let c = 0; c < numCols; c++) {
      const bitPos = c + 2;
      if ((bm[bitPos >> 3] & (1 << (bitPos & 7))) !== 0) {
        h = mix(h, 0n);
        continue;
      }
      const { colType, flags } = cols[c];
      const unsigned = (flags & UNSIGNED_FLAG) !== 0;
      if (colType === TYPE_TINY) {
        const v = unsigned ? BigInt(r.u8()) : BigInt.asUintN(64, BigInt(r.i8()));
        h = mix(mix(h, 1n), v);
      } else if (colType === TYPE_SHORT) {
        const v = unsigned ? BigInt(r.u16le()) : BigInt.asUintN(64, BigInt(r.i16le()));
        h = mix(mix(h, 1n), v);
      } else if (colType === TYPE_LONG) {
        const v = unsigned ? BigInt(r.u32le()) : BigInt.asUintN(64, BigInt(r.i32le()));
        h = mix(mix(h, 1n), v);
      } else if (colType === TYPE_LONGLONG) {
        const v = unsigned ? r.u64le() : BigInt.asUintN(64, r.i64le());
        h = mix(mix(h, 1n), v);
      } else if (colType === TYPE_FLOAT) {
        const bits = BigInt(r.u32le());
        h = mix(mix(h, 2n), bits);
      } else if (colType === TYPE_DOUBLE) {
        const bits = r.u64le();
        h = mix(mix(h, 3n), bits);
      } else if (colType === TYPE_VARCHAR || colType === TYPE_BLOB || colType === TYPE_DECIMAL) {
        const b = r.lenencBytes();
        h = foldLenBytes(mix(h, 4n), b);
      } else if (colType === TYPE_DATE || colType === TYPE_DATETIME) {
        const dlen = r.u8();
        let y = 0, mo = 0, d = 0, hh = 0, mm = 0, ss = 0, us = 0;
        if (dlen >= 4) { y = r.u16le(); mo = r.u8(); d = r.u8(); }
        if (dlen >= 7) { hh = r.u8(); mm = r.u8(); ss = r.u8(); }
        if (dlen === 11) { us = r.u32le(); }
        const packed =
          (BigInt(y) << 48n) | (BigInt(mo) << 40n) | (BigInt(d) << 32n) |
          (BigInt(hh) << 24n) | (BigInt(mm) << 16n) | (BigInt(ss) << 8n);
        h = mix(mix(mix(h, 5n), packed), BigInt(us));
      } else if (colType === TYPE_TIME) {
        const tlen = r.u8();
        let neg = 0, days = 0, hh = 0, mm = 0, ss = 0, us = 0;
        if (tlen >= 8) { neg = r.u8(); days = r.u32le(); hh = r.u8(); mm = r.u8(); ss = r.u8(); }
        if (tlen === 12) { us = r.u32le(); }
        const packed =
          (BigInt(neg) << 56n) | (BigInt(days) << 24n) |
          (BigInt(hh) << 16n) | (BigInt(mm) << 8n) | BigInt(ss);
        h = mix(mix(mix(h, 6n), packed), BigInt(us));
      } else {
        throw new Error(`unsupported colType ${colType}`);
      }
    }
    if (r.remaining() !== 0) throw new Error('trailing binrow');
    binRows += 1n;
  }
  h = mix(h, binRows);

  // 7. Text ResultSet rows until 7-byte ResultSetTerminator OK packet (0xFE)
  let txtRows = 0n;
  while (true) {
    const pkt = sr.nextPacket();
    if (pkt.payload.length >= 7 && pkt.payload[0] === 0xfe) {
      h = mix(h, BigInt(pkt.seq));
      const r = new WireReader(pkt.payload);
      r.u8();
      r.lenencInt();
      r.lenencInt();
      const status = r.u16le();
      const warn = r.u16le();
      if (r.remaining() !== 0) throw new Error('trailing term ok');
      h = mix(h, BigInt(status));
      h = mix(h, BigInt(warn));
      break;
    }
    h = mix(h, BigInt(pkt.seq));
    const r = new WireReader(pkt.payload);
    for (let c = 0; c < numCols; c++) {
      if (r.buf[r.pos] === 0xfb) {
        r.pos += 1;
        h = mix(h, 0n);
      } else {
        const b = r.lenencBytes();
        h = foldLenBytes(mix(h, 7n), b);
      }
    }
    if (r.remaining() !== 0) throw new Error('trailing txtrow');
    txtRows += 1n;
  }
  if (sr.remaining() !== 0) throw new Error(`trailing stream ${sr.remaining()}`);
  h = mix(h, txtRows);
  return { hash: h, binRows: Number(binRows), txtRows: Number(txtRows) };
}

const buf = buildSession();
writeFileSync(OUT_PATH, buf);
const sha = createHash('sha256').update(buf).digest('hex');
const oracle = oracleOneCall(buf);

console.log(`fixture: ${OUT_PATH}`);
console.log(`bytes:   ${buf.length}`);
console.log(`sha256:  ${sha}`);
console.log(`rows:    ${oracle.binRows} binary + ${oracle.txtRows} text (12 columns)`);
console.log(`oracle:  0x${oracle.hash.toString(16).padStart(16, '0')} (${oracle.hash.toString(10)})`);
