#!/usr/bin/env node
// Deterministic generator for _bench/81-flexbuffers/fixture.bin
// Builds 48 canonical Google FlexBuffers binary documents (~125 KB total) containing
// nested maps (36 root keys + 12 nested keys + sub-map), typed vectors (VectorInt, VectorUInt,
// VectorFloat, VectorFloat3), heterogeneous vectors, strings, blobs, bools, and W8..W64 ints/floats,
// plus a 26-key query table (22 hits + 4 binary-search misses) and an independent logical oracle (--oracle).

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Canonical Google FlexBuffers Wire Builder (Bit-for-Bit Compatible with Google FlatBuffers) ---
const FBT = {
  Null: 0,
  Int: 1,
  UInt: 2,
  Float: 3,
  Key: 4,
  String: 5,
  Map: 9,
  Vector: 10,
  VectorInt: 11,
  VectorUInt: 12,
  VectorFloat: 13,
  VectorKey: 14,
  VectorInt2: 16,
  VectorUInt2: 17,
  VectorFloat2: 18,
  VectorInt3: 19,
  VectorUInt3: 20,
  VectorFloat3: 21,
  VectorInt4: 22,
  VectorUInt4: 23,
  VectorFloat4: 24,
  Blob: 25,
  Bool: 26,
  VectorBool: 36,
};

const W8 = 0, W16 = 1, W32 = 2, W64 = 3;
const nBytes = (w) => 1 << w;
const packType = (ty, w) => ((ty << 2) | (w & 3)) & 0xff;
const isInline = (ty) => ty === FBT.Null || ty === FBT.Int || ty === FBT.UInt || ty === FBT.Float || ty === FBT.Bool;

function widthForU64(x) {
  const b = BigInt(x);
  if (b <= 255n) return W8;
  if (b <= 65535n) return W16;
  if (b <= 4294967295n) return W32;
  return W64;
}
function widthForI64(x) {
  const b = BigInt(x);
  if (b >= -128n && b <= 127n) return W8;
  if (b >= -32768n && b <= 32767n) return W16;
  if (b >= -2147483648n && b <= 2147483647n) return W32;
  return W64;
}
const f32Tmp = new Float32Array(1);
function widthForF64(x) {
  f32Tmp[0] = x;
  return f32Tmp[0] === x ? W32 : W64;
}

class FlexBuilder {
  constructor() {
    this.buf = [];
    this.keyPool = new Map();
    this.f32Buf = Buffer.alloc(4);
    this.f64Buf = Buffer.alloc(8);
  }
  align(w) {
    const nb = nBytes(w);
    const rem = this.buf.length % nb;
    if (rem !== 0) {
      for (let i = 0; i < nb - rem; i++) this.buf.push(0);
    }
  }
  writeU(val, w) {
    let v = BigInt.asUintN(64, BigInt(val));
    const nb = nBytes(w);
    for (let i = 0; i < nb; i++) {
      this.buf.push(Number((v >> BigInt(i * 8)) & 0xffn));
    }
  }
  writeI(val, w) {
    const nb = nBytes(w);
    const v = BigInt.asUintN(nb * 8, BigInt(val));
    for (let i = 0; i < nb; i++) {
      this.buf.push(Number((v >> BigInt(i * 8)) & 0xffn));
    }
  }
  writeF(val, w) {
    if (w === W32) {
      this.f32Buf.writeFloatLE(val, 0);
      for (let i = 0; i < 4; i++) this.buf.push(this.f32Buf[i]);
    } else if (w === W64) {
      this.f64Buf.writeDoubleLE(val, 0);
      for (let i = 0; i < 8; i++) this.buf.push(this.f64Buf[i]);
    } else {
      throw new Error(`invalid float width ${w}`);
    }
  }
  storeKey(k) {
    if (this.keyPool.has(k)) return this.keyPool.get(k);
    const addr = this.buf.length;
    const bytes = Buffer.from(k, 'utf8');
    for (let i = 0; i < bytes.length; i++) this.buf.push(bytes[i]);
    this.buf.push(0);
    this.keyPool.set(k, addr);
    return addr;
  }
  storeString(s) {
    const bytes = Buffer.from(s, 'utf8');
    const w = widthForU64(bytes.length);
    this.align(w);
    this.writeU(bytes.length, w);
    const addr = this.buf.length;
    for (let i = 0; i < bytes.length; i++) this.buf.push(bytes[i]);
    this.buf.push(0);
    return { ty: FBT.String, addr, childWidth: w };
  }
  storeBlob(bytes) {
    const w = widthForU64(bytes.length);
    this.align(w);
    this.writeU(bytes.length, w);
    const addr = this.buf.length;
    for (let i = 0; i < bytes.length; i++) this.buf.push(bytes[i] & 0xff);
    return { ty: FBT.Blob, addr, childWidth: w };
  }
  widthInVector(v, vectorStart, idx) {
    if (v.ty === FBT.Null || v.ty === FBT.Bool) return W8;
    if (v.ty === FBT.Int) return widthForI64(v.val);
    if (v.ty === FBT.UInt) return widthForU64(v.val);
    if (v.ty === FBT.Float) return widthForF64(v.val);
    // Reference (Key or container/string/blob)
    for (let w = W8; w <= W64; w++) {
      const nb = nBytes(w);
      const rem = vectorStart % nb;
      const pad = rem === 0 ? 0 : nb - rem;
      const writtenAt = vectorStart + pad + idx * nb;
      const off = writtenAt - v.addr;
      if (off >= 0 && widthForU64(off) <= w) return w;
    }
    return W64;
  }
  packedType(v, parentWidth) {
    const w = isInline(v.ty) ? Math.max(parentWidth, this.elemMinWidth(v)) : v.childWidth;
    return packType(v.ty, w);
  }
  elemMinWidth(v) {
    if (v.ty === FBT.Null || v.ty === FBT.Bool) return W8;
    if (v.ty === FBT.Int) return widthForI64(v.val);
    if (v.ty === FBT.UInt) return widthForU64(v.val);
    if (v.ty === FBT.Float) return widthForF64(v.val);
    return v.childWidth;
  }
  storeVal(v, w) {
    if (v.addr !== undefined) {
      const off = this.buf.length - v.addr;
      if (off < 0) throw new Error('negative offset');
      this.writeU(off, w);
    } else if (v.ty === FBT.Null) {
      this.writeU(0, w);
    } else if (v.ty === FBT.Bool) {
      this.writeU(v.val ? 1 : 0, w);
    } else if (v.ty === FBT.Int) {
      this.writeI(v.val, w);
    } else if (v.ty === FBT.UInt) {
      this.writeU(v.val, w);
    } else if (v.ty === FBT.Float) {
      this.writeF(v.val, w);
    } else {
      throw new Error(`unknown val ${JSON.stringify(v)}`);
    }
  }
  storeTypedVector(elemTy, values, fixed) {
    const n = values.length;
    let w = fixed ? W8 : widthForU64(n);
    if (elemTy === FBT.Float) w = Math.max(w, W32);
    for (let i = 0; i < n; i++) {
      if (elemTy === FBT.Int) w = Math.max(w, widthForI64(values[i]));
      else if (elemTy === FBT.UInt) w = Math.max(w, widthForU64(values[i]));
      else if (elemTy === FBT.Float) w = Math.max(w, widthForF64(values[i]));
    }
    this.align(w);
    if (!fixed) this.writeU(n, w);
    const addr = this.buf.length;
    for (let i = 0; i < n; i++) {
      if (elemTy === FBT.Int) this.writeI(values[i], w);
      else if (elemTy === FBT.UInt) this.writeU(values[i], w);
      else if (elemTy === FBT.Float) this.writeF(values[i], w);
    }
    let vecTy;
    if (fixed) {
      if (elemTy === FBT.Float && n === 3) vecTy = FBT.VectorFloat3;
      else if (elemTy === FBT.Int && n === 3) vecTy = FBT.VectorInt3;
      else throw new Error('unsupported fixed vector');
    } else {
      vecTy = elemTy === FBT.Int ? FBT.VectorInt : elemTy === FBT.UInt ? FBT.VectorUInt : FBT.VectorFloat;
    }
    return { ty: vecTy, addr, childWidth: w };
  }
  storeHeteroVector(items) {
    const n = items.length;
    let w = widthForU64(n);
    const vecStart = this.buf.length;
    for (let i = 0; i < n; i++) {
      w = Math.max(w, this.widthInVector(items[i], vecStart, i + 1));
    }
    this.align(w);
    this.writeU(n, w);
    const addr = this.buf.length;
    for (let i = 0; i < n; i++) {
      this.storeVal(items[i], w);
    }
    for (let i = 0; i < n; i++) {
      this.buf.push(this.packedType(items[i], w));
    }
    return { ty: FBT.Vector, addr, childWidth: w };
  }
  storeMap(entries) {
    // entries: Array<[keyStr, encodedVal]> — sort strictly by UTF-8 byte order (unsigned strcmp)
    const sorted = [...entries].sort((a, b) => Buffer.compare(Buffer.from(a[0], 'utf8'), Buffer.from(b[0], 'utf8')));
    const n = sorted.length;
    const keyRefs = sorted.map(([k]) => ({ ty: FBT.Key, addr: this.storeKey(k), childWidth: W8 }));

    // 1. Store VectorKey: [len: kw][key_off_0..n-1: kw]
    let kw = widthForU64(n);
    const kVecStart = this.buf.length;
    for (let i = 0; i < n; i++) {
      kw = Math.max(kw, this.widthInVector(keyRefs[i], kVecStart, i + 1));
    }
    this.align(kw);
    this.writeU(n, kw);
    const keysAddr = this.buf.length;
    for (let i = 0; i < n; i++) {
      this.storeVal(keyRefs[i], kw);
    }

    // 2. Store Map prefix + values + types:
    //    [keys_off: vw][keys_width_bytes: vw][len: vw] @valuesAddr [val_0..n-1: vw][types_0..n-1: u8]
    const keysVecRef = { ty: FBT.VectorKey, addr: keysAddr, childWidth: kw };
    let vw = Math.max(widthForU64(n), widthForU64(nBytes(kw)));
    const mStart = this.buf.length;
    vw = Math.max(vw, this.widthInVector(keysVecRef, mStart, 0));
    for (let i = 0; i < n; i++) {
      vw = Math.max(vw, this.widthInVector(sorted[i][1], mStart, i + 3));
    }
    // Re-check offset for keysVecRef & all value refs under chosen vw (monotone convergence)
    for (let pass = 0; pass < 3; pass++) {
      const nb = nBytes(vw);
      const rem = this.buf.length % nb;
      const alignedStart = this.buf.length + (rem === 0 ? 0 : nb - rem);
      let need = vw;
      need = Math.max(need, widthForU64(alignedStart - keysAddr));
      for (let i = 0; i < n; i++) {
        const v = sorted[i][1];
        if (v.addr !== undefined) {
          need = Math.max(need, widthForU64(alignedStart + (i + 3) * nb - v.addr));
        }
      }
      if (need === vw) break;
      vw = need;
    }

    this.align(vw);
    this.storeVal(keysVecRef, vw); // keys_offset
    this.writeU(nBytes(kw), vw);   // keys_width in bytes
    this.writeU(n, vw);            // map length
    const valuesAddr = this.buf.length;
    for (let i = 0; i < n; i++) {
      this.storeVal(sorted[i][1], vw);
    }
    for (let i = 0; i < n; i++) {
      this.buf.push(this.packedType(sorted[i][1], vw));
    }
    return { ty: FBT.Map, addr: valuesAddr, childWidth: vw };
  }
  finish(root) {
    const rw = this.widthInVector(root, this.buf.length, 0);
    this.align(rw);
    this.storeVal(root, rw);
    this.buf.push(this.packedType(root, rw));
    this.buf.push(nBytes(rw));
    return Buffer.from(this.buf);
  }
}

// --- Logical Document Generator + Binary Encoding + Independent Oracle ---
const QUERY_KEYS = [
  'account_id',
  'active',
  'balance_cents',
  'blob_sig',
  'blob_token',
  'code_point',
  'country',
  'delta_i64',
  'email',
  'enabled',
  'epoch_ms',
  'flag_beta',
  'latency_ms',
  'missing_alpha',  // miss 1
  'nested',         // nested Map -> 6 sub-lookups!
  'note',
  'null_field',
  'precision_f64',
  'region',
  'retries',
  'score_f32',
  'status',
  'vec_float',
  'vec_het',
  'vec_int',
  'vec_pos',
  'vec_uint',
  'zzz_absent',     // miss 2
  'aaa_absent',     // miss 3
  'mid_absent',     // miss 4
];

const NESTED_SUBKEYS = ['id', 'label', 'active', 'weight', 'scores', 'meta'];

const COUNTRIES = ['BR', 'US', 'DE', 'JP', 'GB', 'FR', 'CA', 'NL'];
const REGIONS = ['sa-east-1', 'us-east-1', 'eu-central-1', 'ap-northeast-1'];
const STATUSES = ['active', 'pending', 'verified', 'throttled', 'archived'];

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK = (1n << 64n) - 1n;
const mix = (h, v) => ((h ^ BigInt.asUintN(64, BigInt(v))) * FNV_PRIME) & MASK;
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK;
  }
  return h;
}
const f64View = new DataView(new ArrayBuffer(8));
function f64ToBits(x) {
  f64View.setFloat64(0, x, true);
  return f64View.getBigUint64(0, true);
}

function buildDoc(idx, rng) {
  const rint = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];

  // Logical values (also encoded into FlexBuffers)
  const doc = new Map();
  doc.set('account_id', { k: 'uint', v: BigInt(100000 + idx * 997 + rint(0, 500)) });
  doc.set('active', { k: 'bool', v: (idx & 1) === 0 });
  doc.set('balance_cents', { k: 'int', v: BigInt(rint(-500000, 9000000)) });
  const blobSig = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) blobSig[i] = (idx * 31 + i * 17 + rint(0, 255)) & 0xff;
  doc.set('blob_sig', { k: 'blob', v: blobSig });
  const blobTok = Buffer.alloc(12);
  for (let i = 0; i < 12; i++) blobTok[i] = (idx * 13 + i * 29 + rint(0, 255)) & 0xff;
  doc.set('blob_token', { k: 'blob', v: blobTok });
  doc.set('code_point', { k: 'int', v: BigInt(rint(-120, 120)) }); // W8 signed
  doc.set('country', { k: 'str', v: pick(COUNTRIES) });
  doc.set('delta_i64', { k: 'int', v: BigInt(idx % 2 === 0 ? 5_000_000_000 + idx * 123456 : -5_000_000_000 - idx * 78901) }); // W64 signed!
  doc.set('email', { k: 'str', v: `user${idx + 1}@bench-${pick(COUNTRIES).toLowerCase()}.example.org` });
  doc.set('enabled', { k: 'bool', v: (idx % 3) !== 0 });
  doc.set('epoch_ms', { k: 'uint', v: BigInt(1_735_689_600_000) + BigInt(idx * 60_000) }); // W64 unsigned!
  doc.set('flag_beta', { k: 'bool', v: (idx % 4) === 1 });
  doc.set('latency_ms', { k: 'float', v: rint(1, 4000) * 0.125 }); // exact f32/f64 dyadic
  doc.set('note', { k: 'str', v: `FlexBuffer record #${idx + 1} — café résumé ok` }); // UTF-8!
  doc.set('null_field', { k: 'null' });
  doc.set('precision_f64', { k: 'float', v: 1_000_000.0 + rint(1, 255) * 0.00390625 }); // W64 exact dyadic (1/256)
  doc.set('region', { k: 'str', v: pick(REGIONS) });
  doc.set('retries', { k: 'uint', v: BigInt(rint(0, 200)) }); // W8 unsigned
  doc.set('score_f32', { k: 'float', v: rint(-200, 800) * 0.25 }); // W32 exact
  doc.set('status', { k: 'str', v: pick(STATUSES) });

  // Typed vectors
  const vecInt = Array.from({ length: 32 }, (_, i) => BigInt(((idx * 17 + i * 37) % 1000) - 500));
  doc.set('vec_int', { k: 'vec_int', v: vecInt });
  const vecUint = Array.from({ length: 24 }, (_, i) => BigInt((idx * 19 + i * 41 + 100) % 60000));
  doc.set('vec_uint', { k: 'vec_uint', v: vecUint });
  const vecFloat = Array.from({ length: 24 }, (_, i) => (((idx * 11 + i * 13) % 400) - 200) * 0.125);
  doc.set('vec_float', { k: 'vec_float', v: vecFloat });
  const vecPos = [(idx + 1) * 0.5, -(idx + 2) * 0.25, (idx * 3 + 5) * 0.125];
  doc.set('vec_pos', { k: 'vec_pos', v: vecPos }); // fixed-length VectorFloat3!
  const vecHet = [
    { k: 'int', v: BigInt(idx * 10 - 55) },
    { k: 'str', v: `het-${idx}` },
    { k: 'bool', v: (idx & 2) !== 0 },
    { k: 'float', v: (idx + 7) * 0.25 },
  ];
  doc.set('vec_het', { k: 'vec_het', v: vecHet });

  // Nested map (12 keys including inner VectorInt `scores` and sub-map `meta`)
  const metaMap = new Map([
    ['tag', { k: 'str', v: `v${(idx % 9) + 1}` }],
    ['rev', { k: 'uint', v: BigInt(100 + idx * 3) }],
    ['extra', { k: 'bool', v: (idx % 2) === 1 }],
  ]);
  const nestedMap = new Map([
    ['id', { k: 'int', v: BigInt(idx * 100 + 7) }],
    ['label', { k: 'str', v: `cluster-${idx % 8}` }],
    ['active', { k: 'bool', v: (idx % 5) !== 0 }],
    ['weight', { k: 'float', v: (idx + 10) * 0.125 }],
    ['scores', { k: 'vec_int', v: Array.from({ length: 12 }, (_, j) => BigInt((idx + j) * 25 - 100)) }],
    ['meta', { k: 'map', v: metaMap }],
    ['pad_a', { k: 'int', v: BigInt(11) }],
    ['pad_b', { k: 'str', v: 'b-val' }],
    ['pad_c', { k: 'uint', v: BigInt(33) }],
    ['pad_d', { k: 'bool', v: false }],
    ['pad_e', { k: 'int', v: BigInt(-44) }],
    ['pad_f', { k: 'str', v: 'f-val' }],
  ]);
  doc.set('nested', { k: 'map', v: nestedMap });

  // Extra keys to bring root map size to 36 keys (richer O(log N) binary search tree!)
  for (let p = 0; p < 10; p++) {
    doc.set(`z_extra_${String(p).padStart(2, '0')}`, { k: 'int', v: BigInt(idx * 13 + p * 7 - 50) });
  }

  // Encode logical map to canonical FlexBuffers wire bytes
  const fb = new FlexBuilder();
  function encodeVal(item) {
    switch (item.k) {
      case 'null': return { ty: FBT.Null };
      case 'bool': return { ty: FBT.Bool, val: item.v };
      case 'int': return { ty: FBT.Int, val: item.v };
      case 'uint': return { ty: FBT.UInt, val: item.v };
      case 'float': return { ty: FBT.Float, val: item.v };
      case 'str': return fb.storeString(item.v);
      case 'blob': return fb.storeBlob(item.v);
      case 'vec_int': return fb.storeTypedVector(FBT.Int, item.v, false);
      case 'vec_uint': return fb.storeTypedVector(FBT.UInt, item.v, false);
      case 'vec_float': return fb.storeTypedVector(FBT.Float, item.v, false);
      case 'vec_pos': return fb.storeTypedVector(FBT.Float, item.v, true);
      case 'vec_het': return fb.storeHeteroVector(item.v.map(encodeVal));
      case 'map': {
        const entries = [];
        for (const [k, v] of item.v.entries()) entries.push([k, encodeVal(v)]);
        return fb.storeMap(entries);
      }
      default: throw new Error(`bad kind ${item.k}`);
    }
  }
  const rootRef = encodeVal({ k: 'map', v: doc });
  const wire = fb.finish(rootRef);
  return { doc, wire };
}

function oracleFoldScalar(h, item, sums) {
  switch (item.k) {
    case 'null':
      return mix(h, 1);
    case 'bool':
      return mix(mix(h, 2), item.v ? 1 : 0);
    case 'int': {
      const u = BigInt.asUintN(64, item.v);
      sums.i = BigInt.asUintN(64, sums.i + u);
      return mix(mix(h, 3), u);
    }
    case 'uint': {
      const u = BigInt.asUintN(64, item.v);
      sums.u = BigInt.asUintN(64, sums.u + u);
      return mix(mix(h, 4), u);
    }
    case 'float': {
      sums.f += item.v;
      return mix(mix(h, 5), f64ToBits(item.v));
    }
    case 'str': {
      const b = Buffer.from(item.v, 'utf8');
      return foldBytes(mix(mix(h, 6), b.length), b);
    }
    case 'blob':
      return foldBytes(mix(mix(h, 7), item.v.length), item.v);
    default:
      throw new Error(`not scalar: ${item.k}`);
  }
}

function oracleFoldValue(h, item, sums, depth) {
  if (item.k === 'vec_int') {
    h = mix(mix(h, 8), item.v.length);
    for (const x of item.v) h = oracleFoldScalar(h, { k: 'int', v: x }, sums);
    return h;
  }
  if (item.k === 'vec_uint') {
    h = mix(mix(h, 8), item.v.length);
    for (const x of item.v) h = oracleFoldScalar(h, { k: 'uint', v: x }, sums);
    return h;
  }
  if (item.k === 'vec_float' || item.k === 'vec_pos') {
    h = mix(mix(h, 8), item.v.length);
    for (const x of item.v) h = oracleFoldScalar(h, { k: 'float', v: x }, sums);
    return h;
  }
  if (item.k === 'vec_het') {
    h = mix(mix(h, 8), item.v.length);
    for (const el of item.v) h = oracleFoldScalar(h, el, sums);
    return h;
  }
  if (item.k === 'map') {
    h = mix(mix(h, 9), item.v.size);
    if (depth === 0) {
      for (const sk of NESTED_SUBKEYS) {
        const sub = item.v.get(sk);
        if (!sub) {
          h = mix(h, 0);
        } else {
          h = oracleFoldValue(h, sub, sums, depth + 1);
        }
      }
    } else if (depth === 1) {
      for (const mk of ['tag', 'rev', 'absent_meta']) {
        const mv = item.v.get(mk);
        if (!mv) h = mix(h, 0);
        else h = oracleFoldScalar(h, mv, sums);
      }
    }
    return h;
  }
  return oracleFoldScalar(h, item, sums);
}

const rng = mulberry32(0x81f1e042);
const DOC_COUNT = 64;
const docs = [];
let oracleHash = FNV_OFFSET;

for (let i = 0; i < DOC_COUNT; i++) {
  const { doc, wire } = buildDoc(i, rng);
  docs.push(wire);

  oracleHash = mix(oracleHash, doc.size);
  const sums = { i: 0n, u: 0n, f: 0.0 };
  for (const qk of QUERY_KEYS) {
    const val = doc.get(qk);
    if (!val) {
      oracleHash = mix(oracleHash, 0);
    } else {
      oracleHash = oracleFoldValue(oracleHash, val, sums, 0);
    }
  }
  oracleHash = mix(oracleHash, sums.i);
  oracleHash = mix(oracleHash, sums.u);
  oracleHash = mix(oracleHash, f64ToBits(sums.f));
}
oracleHash = mix(oracleHash, DOC_COUNT);

// Serialize fixture.bin:
// [magic "FXB1"][num_queries: u32 LE] ([qlen: u16 LE][key_utf8])* [num_docs: u32 LE] ([dlen: u32 LE][wire])*
const parts = [];
parts.push(Buffer.from('FXB1', 'ascii'));
const nqBuf = Buffer.alloc(4);
nqBuf.writeUInt32LE(QUERY_KEYS.length, 0);
parts.push(nqBuf);
for (const qk of QUERY_KEYS) {
  const kb = Buffer.from(qk, 'utf8');
  const kl = Buffer.alloc(2);
  kl.writeUInt16LE(kb.length, 0);
  parts.push(kl, kb);
}
const ndBuf = Buffer.alloc(4);
ndBuf.writeUInt32LE(docs.length, 0);
parts.push(ndBuf);
for (const w of docs) {
  const dl = Buffer.alloc(4);
  dl.writeUInt32LE(w.length, 0);
  parts.push(dl, w);
}

const fixtureBuf = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixtureBuf);

const sha = createHash('sha256').update(fixtureBuf).digest('hex');
console.log(
  `wrote ${OUT_PATH}: ${fixtureBuf.length} bytes (${DOC_COUNT} FlexBuffers docs, ${QUERY_KEYS.length} queries/doc), sha256=${sha}`,
);
if (process.argv.includes('--oracle')) {
  console.log(
    `oracle_fnv1a=0x${oracleHash.toString(16).padStart(16, '0')} (${oracleHash.toString()})`,
  );
}
