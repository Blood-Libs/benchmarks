#!/usr/bin/env node
/**
 * Deterministic fixture generator & independent WebAssembly 2.0 reference oracle
 * for Project #141 (`wasm_encoder` vs Bytecode Alliance `wasm-encoder` 0.264.0).
 *
 * Generates `_bench/141-wasm-encoder/fixture.bin` (~68 KiB of compact binary IR)
 * describing 12 realistic WebAssembly 2.0 modules (240 functions total, ~60k+
 * varied Wasm 2.0 instructions, emitting ~240 KiB of valid `.wasm` bytecode per call).
 *
 * Independently encodes all 12 modules, validates every module with V8
 * `WebAssembly.validate()`, and computes the exact FNV-1a 64-bit oracle checksum
 * over every emitted `.wasm` byte.
 */

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic xorshift32 PRNG (no Math.random, no timestamps)
class Rng {
  constructor(seed) {
    this.s = seed >>> 0;
  }
  next() {
    let x = this.s;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this.s = x >>> 0;
    return this.s;
  }
  range(max) {
    return this.next() % max;
  }
  i32() {
    return this.next() | 0;
  }
  i16() {
    return ((this.next() & 0xffff) << 16) >> 16;
  }
  u64() {
    const lo = BigInt(this.next());
    const hi = BigInt(this.next());
    return (hi << 32n) | lo;
  }
  i64() {
    return BigInt.asIntN(64, this.u64());
  }
}

class Writer {
  constructor() {
    this.chunks = [];
  }
  u8(v) {
    this.chunks.push(v & 0xff);
  }
  u16(v) {
    this.chunks.push(v & 0xff, (v >>> 8) & 0xff);
  }
  i16(v) {
    this.u16(v & 0xffff);
  }
  u32(v) {
    this.chunks.push(
      v & 0xff,
      (v >>> 8) & 0xff,
      (v >>> 16) & 0xff,
      (v >>> 24) & 0xff,
    );
  }
  i32(v) {
    this.u32(v >>> 0);
  }
  u64(v) {
    const b = BigInt.asUintN(64, v);
    for (let i = 0n; i < 8n; i++) {
      this.chunks.push(Number((b >> (i * 8n)) & 0xffn));
    }
  }
  i64(v) {
    this.u64(BigInt.asUintN(64, v));
  }
  str8(s) {
    const b = Buffer.from(s, "utf8");
    if (b.length > 255) throw new Error("str8 overflow");
    this.u8(b.length);
    for (const byte of b) this.chunks.push(byte);
  }
  bytes(arr) {
    for (const byte of arr) this.chunks.push(byte & 0xff);
  }
  finish() {
    return Uint8Array.from(this.chunks);
  }
}

const VT_I32 = 0;
const VT_I64 = 1;
const VT_F32 = 2;
const VT_F64 = 3;
const VT_V128 = 4;
const VT_FUNCREF = 5;
const VT_EXTERNREF = 6;

function generateFixture() {
  const rng = new Rng(0x141a_b3c7);
  const w = new Writer();

  // Header (12 bytes): "WENC" + version 1 + 12 modules + reserved 0
  w.bytes([0x57, 0x45, 0x4e, 0x43]);
  w.u16(1);
  const MODULE_COUNT = 12;
  w.u16(MODULE_COUNT);
  w.u32(0);

  const domainPrefixes = [
    "codec",
    "crypto",
    "render",
    "physics",
    "audio",
    "parser",
    "matrix",
    "search",
    "compress",
    "image",
    "signal",
    "router",
  ];

  for (let m = 0; m < MODULE_COUNT; m++) {
    const prefix = domainPrefixes[m];
    const modName = `wasm2_${prefix}_${String(m).padStart(2, "0")}`;
    w.str8(modName);

    // 1. Types (8 signatures per module)
    const types = [
      [[VT_I32, VT_I32], [VT_I32]],
      [[VT_I32, VT_I64, VT_F64], [VT_I64]],
      [[], []],
      [[VT_I32], [VT_I32]],
      [[VT_I32, VT_I32, VT_I32], []],
      [[VT_I32, VT_F64], [VT_F64]],
      [[VT_V128, VT_V128], [VT_V128]],
      [[VT_I32, VT_I32], [VT_I32, VT_I64]],
    ];
    w.u16(types.length);
    for (const [params, results] of types) {
      w.u8(params.length);
      for (const p of params) w.u8(p);
      w.u8(results.length);
      for (const r of results) w.u8(r);
    }

    // 2. Imports: 2 imported functions + 1 imported immutable global
    const impFuncs = 2;
    const impGlobals = 1;
    w.u16(impFuncs + impGlobals);
    w.str8("env");
    w.str8(`${prefix}_trace`);
    w.u8(0);
    w.u32(3);
    w.str8("env");
    w.str8(`${prefix}_sink`);
    w.u8(0);
    w.u32(2);
    w.str8("env");
    w.str8("base_seed");
    w.u8(3);
    w.u8(VT_I32);
    w.u8(0);

    // 3. Functions: 20 defined functions per module => 240 total
    const FUNC_COUNT = 20;
    w.u16(FUNC_COUNT);
    w.u32(2); // defined 0: start () -> ()
    w.u32(3); // defined 1: helper (i32) -> (i32)
    for (let f = 2; f < FUNC_COUNT; f++) w.u32(0);

    // 4. Tables: 2 tables (funcref dispatch + externref slots)
    w.u8(2);
    w.u8(0); w.u32(8); w.u8(1); w.u32(64);
    w.u8(1); w.u32(4); w.u8(1); w.u32(32);

    // 5. Memories: 1 local memory (min 2 pages, max 16 pages)
    w.u8(1);
    w.u32(2); w.u8(1); w.u32(16);

    // 6. Globals: 6 local globals (indices 1..6)
    w.u16(6);
    w.u8(VT_I32); w.u8(1); w.u8(0); w.i32(0x1000 + m * 17);
    w.u8(VT_I64); w.u8(1); w.u8(1); w.i64(0x1234_5678_9abc_def0n + BigInt(m) * 1009n);
    w.u8(VT_F32); w.u8(0); w.u8(2); w.u32(0x3fc00000 + m * 0x100);
    w.u8(VT_F64); w.u8(0); w.u8(3); w.u64(0x400921fb54442d18n + BigInt(m));
    w.u8(VT_V128); w.u8(0); w.u8(4); w.u64(0x0706050403020100n ^ BigInt(m)); w.u64(0x0f0e0d0c0b0a0908n ^ BigInt(m * 3));
    w.u8(VT_I32); w.u8(0); w.u8(6); w.u32(0);

    // 7. Exports: 11 exports per module
    w.u16(11);
    w.str8("memory"); w.u8(2); w.u32(0);
    w.str8("dispatch_table"); w.u8(1); w.u32(0);
    w.str8("state_counter"); w.u8(3); w.u32(1);
    for (let e = 0; e < 8; e++) {
      w.str8(`${prefix}_fn_${e}`);
      w.u8(0);
      w.u32(impFuncs + 2 + e);
    }

    // 8. Start section
    w.u8(1);
    w.u32(impFuncs + 0);

    // 9. Element section: Active MVP, Passive, Declared
    const helperFnIdx = impFuncs + 1;
    w.u8(3);
    w.u8(0); w.i32(0); w.u16(4);
    for (let k = 0; k < 4; k++) w.u32(helperFnIdx);
    w.u8(1); w.u16(2); w.u32(helperFnIdx); w.u32(impFuncs + 2);
    w.u8(2); w.u16(4); w.u32(helperFnIdx); w.u32(impFuncs + 2); w.u32(impFuncs + 3); w.u32(impFuncs + 4);

    // 10. DataCount flag
    w.u8(1);

    // 11. CodeSection: 20 functions
    // Func 0 (start)
    w.u8(0);
    w.u16(1);
    w.u8(0x14); w.u32(1);

    // Func 1 (helper)
    w.u8(2); w.u8(VT_I32); w.u8(VT_I32);
    w.u16(2);
    w.u8(0x01); w.u8(1); w.u8(0); w.u8(0); w.u8(2); w.i32((0x9e3779b1 + m * 13) | 0);
    w.u8(0x02); w.u8(2); w.u8(1); w.u8(3);

    // Funcs 2..19: 18 compute functions per module (216 total)
    const computeLocals = [
      VT_I32, VT_I32, VT_I32,
      VT_I64, VT_I64,
      VT_F64, VT_F64,
      VT_V128, VT_V128,
      VT_FUNCREF,
    ];
    for (let f = 2; f < FUNC_COUNT; f++) {
      w.u8(computeLocals.length);
      for (const lt of computeLocals) w.u8(lt);

      // 34 compact IR ops per compute function -> ~78k real Wasm 2.0 instructions (~211 KiB `.wasm`)
      // while compact IR immediates keep `fixture.bin` cleanly under 80 KiB!
      const opCount = 34;
      w.u16(opCount);
      for (let oi = 0; oi < opCount; oi++) {
        const kind = (m * 7 + f * 5 + oi * 3 + rng.range(3)) % 19;
        switch (kind) {
          case 0: {
            // 0x01 I32Arith (9 bytes IR -> 6 insns)
            w.u8(0x01);
            w.u8(2 + (oi % 3));
            w.u8(oi % 2);
            w.u8(2 + ((oi + 1) % 3));
            w.u8(rng.range(11));
            w.i32(rng.i32());
            break;
          }
          case 1: {
            // 0x02 I32UnarySignExt (4 bytes IR -> 3 insns)
            w.u8(0x02);
            w.u8(2 + (oi % 3));
            w.u8(2 + ((oi + 1) % 3));
            w.u8(rng.range(5));
            break;
          }
          case 2: {
            // 0x03 I64Arith (13 bytes IR -> 6 insns)
            w.u8(0x03);
            w.u8(5 + (oi % 2));
            w.u8(5);
            w.u8(6);
            w.u8(rng.range(8));
            w.i64(rng.i64());
            break;
          }
          case 3: {
            // 0x04 I64ConvertMix (4 bytes IR -> 8 insns)
            w.u8(0x04);
            w.u8(5 + (oi % 2));
            w.u8(2 + (oi % 3));
            w.u8(2 + ((oi + 2) % 3));
            break;
          }
          case 4: {
            // 0x05 F64Arith (9 bytes IR -> 7 insns, f64 bits derived from compact u32 seed)
            w.u8(0x05);
            w.u8(7 + (oi % 2));
            w.u8(7);
            w.u8(8);
            w.u8(rng.range(7));
            w.u32(rng.next());
            break;
          }
          case 5: {
            // 0x06 F64TruncSat (5 bytes IR -> 6 insns)
            w.u8(0x06);
            w.u8(2 + (oi % 3));
            w.u8(7 + (oi % 2));
            w.u8(5 + (oi % 2));
            w.u8(rng.range(2));
            break;
          }
          case 6: {
            // 0x07 MemLoadStoreI32 (6 bytes IR -> 11 insns)
            w.u8(0x07);
            w.u8(3);
            w.u8(2);
            w.u16((rng.range(256) * 4) & 0xffff);
            w.u8(rng.range(5));
            break;
          }
          case 7: {
            // 0x08 MemLoadStoreI64F64 (6 bytes IR -> 8 insns)
            w.u8(0x08);
            w.u8(3);
            w.u8(5);
            w.u8(7);
            w.u16((rng.range(128) * 8) & 0xffff);
            break;
          }
          case 8: {
            // 0x09 CountedLoop (6 bytes IR -> 23 insns)
            w.u8(0x09);
            w.u8(4);
            w.u8(2);
            w.u8(4 + rng.range(60));
            w.u8(1 + rng.range(3));
            w.u8((rng.range(125) * 2 + 1) & 0xff);
            break;
          }
          case 9: {
            // 0x0A IfElseBranch (9 bytes IR -> 13 insns)
            w.u8(0x0a);
            w.u8(0);
            w.u8(2);
            w.i16(rng.i16());
            w.i16(rng.i16());
            w.i16(rng.i16());
            break;
          }
          case 10: {
            // 0x0B BrTableSwitch (11 bytes IR -> 26 insns)
            w.u8(0x0b);
            w.u8(1);
            w.u8(2);
            w.i16(rng.i16());
            w.i16(rng.i16());
            w.i16(rng.i16());
            w.i16(rng.i16());
            break;
          }
          case 11: {
            // 0x0C DirectCall (5 bytes IR -> 5 insns)
            w.u8(0x0c);
            w.u16(oi % 2 === 0 ? helperFnIdx : 0);
            w.u8(0);
            w.u8(2);
            break;
          }
          case 12: {
            // 0x0D CallIndirect (6 bytes IR -> 8 insns)
            w.u8(0x0d);
            w.u8(3); // type_idx
            w.u8(0); // table_idx
            w.u8(0); // arg
            w.u8(1); // slot
            w.u8(2); // dst
            break;
          }
          case 13: {
            // 0x0E BulkMemoryCopyFill (7 bytes IR -> 8 insns)
            w.u8(0x0e);
            w.u16(1024 + rng.range(256) * 4);
            w.u16(rng.range(256) * 4);
            w.u8(16 + rng.range(48));
            w.u8(rng.range(256));
            break;
          }
          case 14: {
            // 0x0F SimdV128Block (10 bytes IR -> 17 insns incl. 16B v128.const + 2B SIMD LEB)
            w.u8(0x0f);
            w.u8(9);
            w.u8(9);
            w.u8(10);
            w.u8(2);
            w.u32(rng.next()); // seed expands deterministically into 16B v128.const
            w.u8(rng.range(4));
            break;
          }
          case 15: {
            // 0x10 SimdShuffleSwizzleF32x4 (6 bytes IR -> 17 insns incl. 16B shuffle + load/store)
            w.u8(0x10);
            w.u8(10);
            w.u8(9);
            w.u8(10);
            w.u16((rng.range(64) * 16) & 0xffff);
            break;
          }
          case 16: {
            // 0x11 GlobalAndSelect (5 bytes IR -> 7 insns)
            w.u8(0x11);
            w.u8(1);
            w.u8(0);
            w.u8(1);
            w.u8(2);
            break;
          }
          case 17: {
            // 0x12 RefFuncAndTableSize (5 bytes IR -> 8 insns)
            w.u8(0x12);
            w.u8(11);
            w.u16(helperFnIdx);
            w.u8(2);
            break;
          }
          default: {
            // 0x13 BulkMemoryInit (5 bytes IR -> 4 insns)
            w.u8(0x13);
            w.u8(2);
            w.u16(2048 + rng.range(128) * 4);
            w.u8(16);
            break;
          }
        }
      }
    }

    // 12. DataSection: 3 segments per module (2 active + 1 passive, 768B/module)
    w.u8(3);
    w.u8(0); w.i32(0); w.u16(256);
    for (let b = 0; b < 256; b++) w.u8(rng.next() & 0xff);
    w.u8(0); w.i32(4096); w.u16(256);
    for (let b = 0; b < 256; b++) w.u8(rng.next() & 0xff);
    w.u8(1); w.u16(256);
    for (let b = 0; b < 256; b++) w.u8(rng.next() & 0xff);

    // 13. NameSection
    w.u8(1);
    w.u16(impFuncs + FUNC_COUNT);
    w.u32(0); w.str8(`${prefix}_trace`);
    w.u32(1); w.str8(`${prefix}_sink`);
    w.u32(2); w.str8(`${prefix}_start`);
    w.u32(3); w.str8(`${prefix}_helper`);
    for (let f = 2; f < FUNC_COUNT; f++) {
      w.u32(impFuncs + f);
      w.str8(`${prefix}_kernel_${String(f - 2).padStart(2, "0")}`);
    }
    w.u8(4);
    for (let lf = 0; lf < 4; lf++) {
      w.u32(impFuncs + 2 + lf);
      w.u8(4);
      w.u32(0); w.str8("arg_a");
      w.u32(1); w.str8("arg_b");
      w.u32(2); w.str8("acc");
      w.u32(9); w.str8("vec0");
    }
    w.u8(3);
    w.u32(0); w.str8("base_seed");
    w.u32(1); w.str8("state_i32");
    w.u32(2); w.str8("state_i64");
    w.u8(1);
    w.u32(0); w.str8("main_mem");
    w.u8(2);
    w.u32(0); w.str8("fn_dispatch");
    w.u32(1); w.str8("ext_slots");
    w.u8(3);
    w.u32(0); w.str8("rodata_0");
    w.u32(1); w.str8("rodata_1");
    w.u32(2); w.str8("passive_blob");

    // 14. ProducersSection
    w.u8(1);
    w.str8("wasm-encoder-bench");
    w.str8("0.1.0");
  }

  return w.finish();
}

// ===========================================================================
// Independent Reference WebAssembly 2.0 Encoder + V8 Validator + FNV-1a Oracle
// ===========================================================================
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;

function mix64(h, v) {
  return ((h ^ BigInt.asUintN(64, v)) * FNV_PRIME) & MASK64;
}

function foldBytes64(h, bytes) {
  let acc = h;
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function encU32(out, val) {
  let v = val >>> 0;
  while (true) {
    const b = v & 0x7f;
    v >>>= 7;
    if (v === 0) {
      out.push(b);
      return;
    }
    out.push(b | 0x80);
  }
}

function encU64(out, val) {
  let v = BigInt.asUintN(64, val);
  while (true) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    if (v === 0n) {
      out.push(b);
      return;
    }
    out.push(b | 0x80);
  }
}

function encI32(out, val) {
  let v = val | 0;
  while (true) {
    const b = v & 0x7f;
    v >>= 7;
    const sign = (b & 0x40) !== 0;
    if ((v === 0 && !sign) || (v === -1 && sign)) {
      out.push(b);
      return;
    }
    out.push(b | 0x80);
  }
}

function encI64(out, val) {
  let v = BigInt.asIntN(64, val);
  while (true) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    const sign = (b & 0x40) !== 0;
    if ((v === 0n && !sign) || (v === -1n && sign)) {
      out.push(b);
      return;
    }
    out.push(b | 0x80);
  }
}

function encU32Le(out, v) {
  out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
}

function encU64Le(out, v) {
  const b = BigInt.asUintN(64, v);
  for (let i = 0n; i < 8n; i++) out.push(Number((b >> (i * 8n)) & 0xffn));
}

function encBytesVec(out, bytes) {
  encU32(out, bytes.length);
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i]);
}

function encSection(mod, id, payload) {
  mod.push(id);
  encU32(mod, payload.length);
  for (let i = 0; i < payload.length; i++) mod.push(payload[i]);
}

function encCountedSection(mod, id, count, body) {
  const cnt = [];
  encU32(cnt, count);
  mod.push(id);
  encU32(mod, cnt.length + body.length);
  for (const b of cnt) mod.push(b);
  for (let i = 0; i < body.length; i++) mod.push(body[i]);
}

function vtByte(code) {
  switch (code) {
    case 0: return 0x7f;
    case 1: return 0x7e;
    case 2: return 0x7d;
    case 3: return 0x7c;
    case 4: return 0x7b;
    case 5: return 0x70;
    case 6: return 0x6f;
    default: throw new Error(`bad vt ${code}`);
  }
}

function encMemArg(out, align, offset) {
  encU32(out, align);
  encU64(out, BigInt(offset >>> 0));
}

// Deterministic expansion of compact 32-bit seed into finite f64 bits
function seedToF64Bits(seed) {
  const s = BigInt(seed >>> 0);
  const exp = 0x3f0n + (s & 0x1fn);
  const mant = ((s >> 5n) & 0x7ffffffn) << 25n;
  return (exp << 52n) | mant;
}

// Deterministic expansion of compact 32-bit seed into 128-bit v128 (lo, hi)
function seedToV128(seed) {
  const s = BigInt(seed >>> 0);
  const lo = ((s * 0x9e3779b97f4a7c15n) & MASK64);
  const hi = (((s ^ 0x5bf03635n) * 0xbf58476d1ce4e5b9n) & MASK64);
  return [lo, hi];
}

const SHUFFLE_LANES = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15];

class Reader {
  constructor(buf) {
    this.buf = buf;
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.pos = 0;
  }
  u8() { return this.buf[this.pos++]; }
  u16() { const v = this.dv.getUint16(this.pos, true); this.pos += 2; return v; }
  i16() { const v = this.dv.getInt16(this.pos, true); this.pos += 2; return v; }
  u32() { const v = this.dv.getUint32(this.pos, true); this.pos += 4; return v; }
  i32() { const v = this.dv.getInt32(this.pos, true); this.pos += 4; return v; }
  u64() { const v = this.dv.getBigUint64(this.pos, true); this.pos += 8; return v; }
  i64() { const v = this.dv.getBigInt64(this.pos, true); this.pos += 8; return v; }
  slice(n) { const s = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return s; }
  str8Bytes() { return this.slice(this.u8()); }
}

function runReferenceOracle(fixture) {
  const r = new Reader(fixture);
  if (r.u8() !== 0x57 || r.u8() !== 0x45 || r.u8() !== 0x4e || r.u8() !== 0x43) {
    throw new Error("bad magic");
  }
  if (r.u16() !== 1) throw new Error("bad version");
  const modCount = r.u16();
  r.u32();

  let h = FNV_OFFSET;
  let totalWasmBytes = 0;
  let totalFuncs = 0;
  let totalInsns = 0;

  for (let m = 0; m < modCount; m++) {
    const mod = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
    const modName = r.str8Bytes();

    // 1. Types
    const typeCount = r.u16();
    const typeBody = [];
    for (let i = 0; i < typeCount; i++) {
      typeBody.push(0x60);
      const np = r.u8();
      encU32(typeBody, np);
      for (let p = 0; p < np; p++) typeBody.push(vtByte(r.u8()));
      const nr = r.u8();
      encU32(typeBody, nr);
      for (let q = 0; q < nr; q++) typeBody.push(vtByte(r.u8()));
    }
    encCountedSection(mod, 1, typeCount, typeBody);

    // 2. Imports
    const impCount = r.u16();
    const impBody = [];
    for (let i = 0; i < impCount; i++) {
      const mn = r.str8Bytes();
      const nn = r.str8Bytes();
      const kind = r.u8();
      encBytesVec(impBody, mn);
      encBytesVec(impBody, nn);
      if (kind === 0) {
        impBody.push(0x00);
        encU32(impBody, r.u32());
      } else if (kind === 1) {
        const min = r.u32(), hasMax = r.u8(), max = r.u32();
        impBody.push(0x02, hasMax ? 0x01 : 0x00);
        encU32(impBody, min);
        if (hasMax) encU32(impBody, max);
      } else if (kind === 2) {
        const min = r.u32(), hasMax = r.u8(), max = r.u32();
        impBody.push(0x01, 0x70, hasMax ? 0x01 : 0x00);
        encU32(impBody, min);
        if (hasMax) encU32(impBody, max);
      } else if (kind === 3) {
        const vt = r.u8(), mut = r.u8();
        impBody.push(0x03, vtByte(vt), mut ? 1 : 0);
      } else {
        throw new Error(`bad import kind ${kind}`);
      }
    }
    if (impCount > 0) encCountedSection(mod, 2, impCount, impBody);

    // 3. Functions
    const funcCount = r.u16();
    totalFuncs += funcCount;
    const fnBody = [];
    const fnTypes = [];
    for (let i = 0; i < funcCount; i++) {
      const ti = r.u32();
      fnTypes.push(ti);
      encU32(fnBody, ti);
    }
    encCountedSection(mod, 3, funcCount, fnBody);

    // 4. Tables
    const tblCount = r.u8();
    const tblBody = [];
    for (let i = 0; i < tblCount; i++) {
      const ek = r.u8(), min = r.u32(), hasMax = r.u8(), max = r.u32();
      tblBody.push(ek === 0 ? 0x70 : 0x6f);
      tblBody.push(hasMax ? 0x01 : 0x00);
      encU32(tblBody, min);
      if (hasMax) encU32(tblBody, max);
    }
    if (tblCount > 0) encCountedSection(mod, 4, tblCount, tblBody);

    // 5. Memories
    const memCount = r.u8();
    const memBody = [];
    for (let i = 0; i < memCount; i++) {
      const min = r.u32(), hasMax = r.u8(), max = r.u32();
      memBody.push(hasMax ? 0x01 : 0x00);
      encU32(memBody, min);
      if (hasMax) encU32(memBody, max);
    }
    if (memCount > 0) encCountedSection(mod, 5, memCount, memBody);

    // 6. Globals
    const globCount = r.u16();
    const globBody = [];
    for (let i = 0; i < globCount; i++) {
      const vt = r.u8(), mut = r.u8(), ik = r.u8();
      globBody.push(vtByte(vt), mut ? 1 : 0);
      if (ik === 0) {
        globBody.push(0x41); encI32(globBody, r.i32());
      } else if (ik === 1) {
        globBody.push(0x42); encI64(globBody, r.i64());
      } else if (ik === 2) {
        globBody.push(0x43); encU32Le(globBody, r.u32());
      } else if (ik === 3) {
        globBody.push(0x44); encU64Le(globBody, r.u64());
      } else if (ik === 4) {
        globBody.push(0xfd, 0x0c); encU64Le(globBody, r.u64()); encU64Le(globBody, r.u64());
      } else if (ik === 5) {
        globBody.push(0xd0, 0x70);
      } else if (ik === 6) {
        globBody.push(0x23); encU32(globBody, r.u32());
      } else {
        throw new Error(`bad global init kind ${ik}`);
      }
      globBody.push(0x0b);
    }
    if (globCount > 0) encCountedSection(mod, 6, globCount, globBody);

    // 7. Exports
    const expCount = r.u16();
    const expBody = [];
    for (let i = 0; i < expCount; i++) {
      const en = r.str8Bytes();
      const ek = r.u8();
      const idx = r.u32();
      encBytesVec(expBody, en);
      expBody.push(ek);
      encU32(expBody, idx);
    }
    if (expCount > 0) encCountedSection(mod, 7, expCount, expBody);

    // 8. Start
    const hasStart = r.u8();
    if (hasStart) {
      const sb = [];
      encU32(sb, r.u32());
      encSection(mod, 8, sb);
    }

    // 9. Elements
    const elemCount = r.u8();
    const elemBody = [];
    for (let i = 0; i < elemCount; i++) {
      const mode = r.u8();
      if (mode === 0) {
        const off = r.i32(), cnt = r.u16();
        elemBody.push(0x00, 0x41); encI32(elemBody, off); elemBody.push(0x0b);
        encU32(elemBody, cnt);
        for (let k = 0; k < cnt; k++) encU32(elemBody, r.u32());
      } else if (mode === 1) {
        const cnt = r.u16();
        elemBody.push(0x01, 0x00);
        encU32(elemBody, cnt);
        for (let k = 0; k < cnt; k++) encU32(elemBody, r.u32());
      } else if (mode === 2) {
        const cnt = r.u16();
        elemBody.push(0x03, 0x00);
        encU32(elemBody, cnt);
        for (let k = 0; k < cnt; k++) encU32(elemBody, r.u32());
      } else if (mode === 3) {
        const tbl = r.u32(), off = r.i32(), cnt = r.u16();
        elemBody.push(0x02); encU32(elemBody, tbl);
        elemBody.push(0x41); encI32(elemBody, off); elemBody.push(0x0b, 0x00);
        encU32(elemBody, cnt);
        for (let k = 0; k < cnt; k++) encU32(elemBody, r.u32());
      } else {
        throw new Error(`bad elem mode ${mode}`);
      }
    }
    if (elemCount > 0) encCountedSection(mod, 9, elemCount, elemBody);

    // 10. DataCount flag
    const emitDataCount = r.u8();

    // 11. CodeSection
    const codeBody = [];
    for (let f = 0; f < funcCount; f++) {
      const nLoc = r.u8();
      const rawLocs = [];
      for (let li = 0; li < nLoc; li++) rawLocs.push(vtByte(r.u8()));

      const groups = [];
      for (const lt of rawLocs) {
        if (groups.length > 0 && groups[groups.length - 1][1] === lt) {
          groups[groups.length - 1][0]++;
        } else {
          groups.push([1, lt]);
        }
      }
      const fbuf = [];
      encU32(fbuf, groups.length);
      for (const [cnt, lt] of groups) {
        encU32(fbuf, cnt);
        fbuf.push(lt);
      }

      const opCount = r.u16();
      for (let oi = 0; oi < opCount; oi++) {
        const op = r.u8();
        switch (op) {
          case 0x01: {
            const dst = r.u8(), lhs = r.u8(), rhs = r.u8(), alu = r.u8(), imm = r.i32();
            fbuf.push(0x20); encU32(fbuf, lhs);
            fbuf.push(0x20); encU32(fbuf, rhs);
            const aluOps = [0x6a, 0x6b, 0x6c, 0x71, 0x72, 0x73, 0x74, 0x76, 0x75, 0x77, 0x78];
            fbuf.push(aluOps[alu]);
            fbuf.push(0x41); encI32(fbuf, imm);
            fbuf.push(0x73);
            fbuf.push(0x21); encU32(fbuf, dst);
            totalInsns += 6;
            break;
          }
          case 0x02: {
            const dst = r.u8(), src = r.u8(), k = r.u8();
            fbuf.push(0x20); encU32(fbuf, src);
            const uOps = [0x67, 0x68, 0x69, 0xc0, 0xc1];
            fbuf.push(uOps[k]);
            fbuf.push(0x21); encU32(fbuf, dst);
            totalInsns += 3;
            break;
          }
          case 0x03: {
            const dst = r.u8(), lhs = r.u8(), rhs = r.u8(), alu = r.u8(), imm = r.i64();
            fbuf.push(0x20); encU32(fbuf, lhs);
            fbuf.push(0x20); encU32(fbuf, rhs);
            const alu64 = [0x7c, 0x7d, 0x7e, 0x83, 0x84, 0x85, 0x89, 0x8a];
            fbuf.push(alu64[alu]);
            fbuf.push(0x42); encI64(fbuf, imm);
            fbuf.push(0x7c);
            fbuf.push(0x21); encU32(fbuf, dst);
            totalInsns += 6;
            break;
          }
          case 0x04: {
            const i64Dst = r.u8(), i32Src = r.u8(), i32Dst = r.u8();
            fbuf.push(0x20); encU32(fbuf, i32Src);
            fbuf.push(0xad);
            fbuf.push(0x20); encU32(fbuf, i64Dst);
            fbuf.push(0x85, 0xc4, 0x22); encU32(fbuf, i64Dst);
            fbuf.push(0xa7, 0x21); encU32(fbuf, i32Dst);
            totalInsns += 8;
            break;
          }
          case 0x05: {
            const dst = r.u8(), lhs = r.u8(), rhs = r.u8(), fop = r.u8(), seed = r.u32();
            const bits = seedToF64Bits(seed);
            fbuf.push(0x20); encU32(fbuf, lhs);
            fbuf.push(0x20); encU32(fbuf, rhs);
            const f64Ops = [0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6];
            fbuf.push(f64Ops[fop]);
            fbuf.push(0x44); encU64Le(fbuf, bits);
            fbuf.push(0xa0, 0x99);
            fbuf.push(0x21); encU32(fbuf, dst);
            totalInsns += 7;
            break;
          }
          case 0x06: {
            const i32Dst = r.u8(), f64Src = r.u8(), i64Dst = r.u8(), signed = r.u8();
            fbuf.push(0x20); encU32(fbuf, f64Src);
            fbuf.push(0xfc, signed ? 0x02 : 0x03);
            fbuf.push(0x21); encU32(fbuf, i32Dst);
            fbuf.push(0x20); encU32(fbuf, f64Src);
            fbuf.push(0xfc, signed ? 0x06 : 0x07);
            fbuf.push(0x21); encU32(fbuf, i64Dst);
            totalInsns += 6;
            break;
          }
          case 0x07: {
            const addr = r.u8(), val = r.u8(), off = r.u16(), sub = r.u8();
            fbuf.push(0x20); encU32(fbuf, addr);
            fbuf.push(0x41); encI32(fbuf, 1023);
            fbuf.push(0x71, 0x22); encU32(fbuf, addr);
            const ldOps = [0x28, 0x2d, 0x2c, 0x2f, 0x2e];
            const ldAlign = [2, 0, 0, 1, 1];
            const stOps = [0x36, 0x3a, 0x3a, 0x3b, 0x3b];
            fbuf.push(ldOps[sub]); encMemArg(fbuf, ldAlign[sub], off);
            fbuf.push(0x20); encU32(fbuf, val);
            fbuf.push(0x6a, 0x21); encU32(fbuf, val);
            fbuf.push(0x20); encU32(fbuf, addr);
            fbuf.push(0x20); encU32(fbuf, val);
            fbuf.push(stOps[sub]); encMemArg(fbuf, ldAlign[sub], off);
            totalInsns += 11;
            break;
          }
          case 0x08: {
            const addr = r.u8(), i64Loc = r.u8(), f64Loc = r.u8(), off = r.u16();
            fbuf.push(0x20); encU32(fbuf, addr);
            fbuf.push(0x29); encMemArg(fbuf, 3, off);
            fbuf.push(0x20); encU32(fbuf, i64Loc);
            fbuf.push(0x85, 0x21); encU32(fbuf, i64Loc);
            fbuf.push(0x20); encU32(fbuf, addr);
            fbuf.push(0x20); encU32(fbuf, f64Loc);
            fbuf.push(0x39); encMemArg(fbuf, 3, off + 8);
            totalInsns += 8;
            break;
          }
          case 0x09: {
            const ctr = r.u8(), acc = r.u8(), lim = r.u8(), step = r.u8(), mulK = r.u8();
            fbuf.push(0x41, 0x00, 0x21); encU32(fbuf, ctr);
            fbuf.push(0x02, 0x40, 0x03, 0x40);
            fbuf.push(0x20); encU32(fbuf, ctr);
            fbuf.push(0x41); encI32(fbuf, lim);
            fbuf.push(0x4f, 0x0d, 0x01);
            fbuf.push(0x20); encU32(fbuf, acc);
            fbuf.push(0x41); encI32(fbuf, mulK);
            fbuf.push(0x6c, 0x20); encU32(fbuf, ctr);
            fbuf.push(0x73, 0x21); encU32(fbuf, acc);
            fbuf.push(0x20); encU32(fbuf, ctr);
            fbuf.push(0x41); encI32(fbuf, step);
            fbuf.push(0x6a, 0x21); encU32(fbuf, ctr);
            fbuf.push(0x0c, 0x00, 0x0b, 0x0b);
            totalInsns += 23;
            break;
          }
          case 0x0a: {
            const cond = r.u8(), res = r.u8(), thr = r.i16(), tk = r.i16(), ek = r.i16();
            fbuf.push(0x20); encU32(fbuf, cond);
            fbuf.push(0x41); encI32(fbuf, thr);
            fbuf.push(0x48, 0x04, 0x7f);
            fbuf.push(0x20); encU32(fbuf, res);
            fbuf.push(0x41); encI32(fbuf, tk);
            fbuf.push(0x6a, 0x05);
            fbuf.push(0x20); encU32(fbuf, res);
            fbuf.push(0x41); encI32(fbuf, ek);
            fbuf.push(0x6b, 0x0b, 0x21); encU32(fbuf, res);
            totalInsns += 13;
            break;
          }
          case 0x0b: {
            const sel = r.u8(), acc = r.u8();
            const k0 = r.i16(), k1 = r.i16(), k2 = r.i16(), k3 = r.i16();
            fbuf.push(0x02, 0x7f, 0x02, 0x40, 0x02, 0x40, 0x02, 0x40);
            fbuf.push(0x20); encU32(fbuf, sel);
            fbuf.push(0x41, 0x03, 0x71);
            fbuf.push(0x0e, 0x03, 0x00, 0x01, 0x02, 0x02, 0x0b);
            fbuf.push(0x20); encU32(fbuf, acc);
            fbuf.push(0x41); encI32(fbuf, k0);
            fbuf.push(0x6a, 0x0c, 0x02, 0x0b);
            fbuf.push(0x20); encU32(fbuf, acc);
            fbuf.push(0x41); encI32(fbuf, k1);
            fbuf.push(0x6b, 0x0c, 0x01, 0x0b);
            fbuf.push(0x20); encU32(fbuf, acc);
            fbuf.push(0x41); encI32(fbuf, k2);
            fbuf.push(0x73, 0x41); encI32(fbuf, k3);
            fbuf.push(0x6a, 0x0b, 0x21); encU32(fbuf, acc);
            totalInsns += 26;
            break;
          }
          case 0x0c: {
            const fnIdx = r.u16(), arg = r.u8(), dst = r.u8();
            fbuf.push(0x20); encU32(fbuf, arg);
            fbuf.push(0x10); encU32(fbuf, fnIdx);
            fbuf.push(0x20); encU32(fbuf, dst);
            fbuf.push(0x6a, 0x21); encU32(fbuf, dst);
            totalInsns += 5;
            break;
          }
          case 0x0d: {
            const tyIdx = r.u8(), tbIdx = r.u8(), arg = r.u8(), slot = r.u8(), dst = r.u8();
            fbuf.push(0x20); encU32(fbuf, arg);
            fbuf.push(0x20); encU32(fbuf, slot);
            fbuf.push(0x41, 0x03, 0x71);
            fbuf.push(0x11); encU32(fbuf, tyIdx); encU32(fbuf, tbIdx);
            fbuf.push(0x20); encU32(fbuf, dst);
            fbuf.push(0x73, 0x21); encU32(fbuf, dst);
            totalInsns += 8;
            break;
          }
          case 0x0e: {
            const dstOff = r.u16(), srcOff = r.u16(), len = r.u8(), fillByte = r.u8();
            fbuf.push(0x41); encI32(fbuf, dstOff);
            fbuf.push(0x41); encI32(fbuf, srcOff);
            fbuf.push(0x41); encI32(fbuf, len);
            fbuf.push(0xfc, 0x0a, 0x00, 0x00);
            fbuf.push(0x41); encI32(fbuf, dstOff);
            fbuf.push(0x41); encI32(fbuf, fillByte);
            fbuf.push(0x41); encI32(fbuf, len);
            fbuf.push(0xfc, 0x0b, 0x00);
            totalInsns += 8;
            break;
          }
          case 0x0f: {
            const vd = r.u8(), va = r.u8(), vb = r.u8(), i32L = r.u8();
            const seed = r.u32(), lane = r.u8();
            const [lo, hi] = seedToV128(seed);
            fbuf.push(0xfd, 0x0c); encU64Le(fbuf, lo); encU64Le(fbuf, hi);
            fbuf.push(0x21); encU32(fbuf, va);
            fbuf.push(0x20); encU32(fbuf, i32L);
            fbuf.push(0xfd, 0x11, 0x21); encU32(fbuf, vb);
            fbuf.push(0x20); encU32(fbuf, va);
            fbuf.push(0x20); encU32(fbuf, vb);
            fbuf.push(0xfd, 0xae, 0x01); // i32x4.add
            fbuf.push(0x20); encU32(fbuf, va);
            fbuf.push(0xfd, 0xb5, 0x01); // i32x4.mul
            fbuf.push(0x20); encU32(fbuf, vb);
            fbuf.push(0xfd, 0x51); // v128.xor
            fbuf.push(0x20); encU32(fbuf, va);
            fbuf.push(0xfd, 0xb1, 0x01); // i32x4.sub
            fbuf.push(0x20); encU32(fbuf, vb);
            fbuf.push(0xfd, 0x4e); // v128.and
            fbuf.push(0x20); encU32(fbuf, va);
            fbuf.push(0xfd, 0x50); // v128.or
            fbuf.push(0x22); encU32(fbuf, vd);
            fbuf.push(0xfd, 0x1b, lane);
            fbuf.push(0x20); encU32(fbuf, i32L);
            fbuf.push(0x6a, 0x21); encU32(fbuf, i32L);
            totalInsns += 23;
            break;
          }
          case 0x10: {
            const vd = r.u8(), va = r.u8(), vb = r.u8(), memOff = r.u16();
            fbuf.push(0x41); encI32(fbuf, memOff);
            fbuf.push(0xfd, 0x00); encMemArg(fbuf, 4, 0);
            fbuf.push(0x21); encU32(fbuf, va);
            fbuf.push(0x20); encU32(fbuf, va);
            fbuf.push(0x20); encU32(fbuf, vb);
            fbuf.push(0xfd, 0xe4, 0x01); // f32x4.add
            fbuf.push(0x20); encU32(fbuf, va);
            fbuf.push(0xfd, 0xe6, 0x01); // f32x4.mul
            fbuf.push(0x20); encU32(fbuf, vb);
            fbuf.push(0xfd, 0x0e); // i8x16.swizzle
            fbuf.push(0x20); encU32(fbuf, va);
            fbuf.push(0xfd, 0x0d, ...SHUFFLE_LANES);
            fbuf.push(0xfd, 0x4d, 0x22); encU32(fbuf, vd);
            fbuf.push(0x20); encU32(fbuf, vb);
            fbuf.push(0xfd, 0x0d, ...SHUFFLE_LANES);
            fbuf.push(0x20); encU32(fbuf, va);
            fbuf.push(0xfd, 0xe4, 0x01);
            fbuf.push(0x21); encU32(fbuf, vd);
            fbuf.push(0x41); encI32(fbuf, memOff);
            fbuf.push(0x20); encU32(fbuf, vd);
            fbuf.push(0xfd, 0x0b); encMemArg(fbuf, 4, 16);
            totalInsns += 22;
            break;
          }
          case 0x11: {
            const gIdx = r.u8(), la = r.u8(), lb = r.u8(), lc = r.u8();
            fbuf.push(0x20); encU32(fbuf, la);
            fbuf.push(0x20); encU32(fbuf, lb);
            fbuf.push(0x20); encU32(fbuf, lc);
            fbuf.push(0x1c, 0x01, 0x7f);
            fbuf.push(0x23); encU32(fbuf, gIdx);
            fbuf.push(0x6a, 0x24); encU32(fbuf, gIdx);
            totalInsns += 7;
            break;
          }
          case 0x12: {
            const refLoc = r.u8(), fnIdx = r.u16(), dst = r.u8();
            fbuf.push(0xd2); encU32(fbuf, fnIdx);
            fbuf.push(0x22); encU32(fbuf, refLoc);
            fbuf.push(0xd1, 0xfc, 0x10, 0x00, 0x6a);
            fbuf.push(0x20); encU32(fbuf, dst);
            fbuf.push(0x73, 0x21); encU32(fbuf, dst);
            totalInsns += 8;
            break;
          }
          case 0x13: {
            const segIdx = r.u8(), dstOff = r.u16(), len = r.u8();
            fbuf.push(0x41); encI32(fbuf, dstOff);
            fbuf.push(0x41, 0x00);
            fbuf.push(0x41); encI32(fbuf, len);
            fbuf.push(0xfc, 0x08); encU32(fbuf, segIdx); encU32(fbuf, 0);
            totalInsns += 4;
            break;
          }
          case 0x14: {
            const fnIdx = r.u32();
            fbuf.push(0x10); encU32(fbuf, fnIdx);
            totalInsns += 1;
            break;
          }
          default:
            throw new Error(`bad op ${op}`);
        }
      }

      if (fnTypes[f] !== 2) {
        fbuf.push(0x20, 0x02);
        totalInsns += 1;
      }
      fbuf.push(0x0b);
      totalInsns += 1;

      encBytesVec(codeBody, fbuf);
    }

    // 12. Data segments
    const dataCount = r.u8();
    const dataBody = [];
    for (let i = 0; i < dataCount; i++) {
      const mode = r.u8();
      if (mode === 0) {
        const off = r.i32();
        const len = r.u16();
        const seg = r.slice(len);
        dataBody.push(0x00, 0x41); encI32(dataBody, off); dataBody.push(0x0b);
        encBytesVec(dataBody, seg);
      } else {
        const len = r.u16();
        const seg = r.slice(len);
        dataBody.push(0x01);
        encBytesVec(dataBody, seg);
      }
    }

    if (emitDataCount) {
      const dcb = [];
      encU32(dcb, dataCount);
      encSection(mod, 12, dcb);
    }
    encCountedSection(mod, 10, funcCount, codeBody);
    if (dataCount > 0) encCountedSection(mod, 11, dataCount, dataBody);

    // 13. Custom "name" section
    const hasNames = r.u8();
    if (hasNames) {
      const ns = [];
      const pushSub = (id, payload) => {
        ns.push(id);
        encU32(ns, payload.length);
        for (const b of payload) ns.push(b);
      };
      const modSub = [];
      encBytesVec(modSub, modName);
      pushSub(0, modSub);

      const readNameMap = (cnt) => {
        const nb = [];
        encU32(nb, cnt);
        for (let i = 0; i < cnt; i++) {
          encU32(nb, r.u32());
          encBytesVec(nb, r.str8Bytes());
        }
        return nb;
      };
      pushSub(1, readNameMap(r.u16()));
      const locFnCnt = r.u8();
      const locSub = [];
      encU32(locSub, locFnCnt);
      for (let i = 0; i < locFnCnt; i++) {
        encU32(locSub, r.u32());
        const inner = readNameMap(r.u8());
        for (const b of inner) locSub.push(b);
      }
      pushSub(2, locSub);
      const globMap = readNameMap(r.u8());
      const memMap = readNameMap(r.u8());
      const tblMap = readNameMap(r.u8());
      const dataMap = readNameMap(r.u8());
      pushSub(5, tblMap);
      pushSub(6, memMap);
      pushSub(7, globMap);
      pushSub(9, dataMap);

      const customPayload = [];
      encBytesVec(customPayload, Buffer.from("name", "utf8"));
      for (const b of ns) customPayload.push(b);
      encSection(mod, 0, customPayload);
    }

    // 14. Custom "producers" section
    const hasProd = r.u8();
    if (hasProd) {
      const tool = r.str8Bytes();
      const verBytes = r.str8Bytes();
      const pp = [];
      encBytesVec(pp, Buffer.from("producers", "utf8"));
      encU32(pp, 1);
      encBytesVec(pp, Buffer.from("processed-by", "utf8"));
      encU32(pp, 1);
      encBytesVec(pp, tool);
      encBytesVec(pp, verBytes);
      encSection(mod, 0, pp);
    }

    const wasmBytes = Uint8Array.from(mod);
    if (!WebAssembly.validate(wasmBytes)) {
      try {
        new WebAssembly.Module(wasmBytes);
      } catch (e) {
        throw new Error(`Module ${m} failed WebAssembly.validate(): ${e.message}`);
      }
      throw new Error(`Module ${m} failed WebAssembly.validate()`);
    }

    h = mix64(h, BigInt(wasmBytes.length));
    h = foldBytes64(h, wasmBytes);
    totalWasmBytes += wasmBytes.length;
  }

  if (r.pos !== fixture.length) {
    throw new Error(`Trailing fixture bytes: pos=${r.pos} len=${fixture.length}`);
  }
  h = mix64(h, BigInt(totalWasmBytes));
  h = mix64(h, BigInt(modCount));
  return { checksum: h, modCount, totalFuncs, totalInsns, totalWasmBytes };
}

const fixture = generateFixture();
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash("sha256").update(fixture).digest("hex");
const oracle = runReferenceOracle(fixture);

console.log(`fixture_path=${OUT_PATH}`);
console.log(`fixture_bytes=${fixture.length}`);
console.log(`fixture_sha256=${sha256}`);
console.log(`modules=${oracle.modCount} (all V8 WebAssembly.validate() == true)`);
console.log(`functions=${oracle.totalFuncs}`);
console.log(`instructions=${oracle.totalInsns}`);
console.log(`total_wasm_bytes=${oracle.totalWasmBytes}`);
console.log(`oracle_fnv1a_u64=${oracle.checksum.toString()}`);
console.log(`oracle_fnv1a_hex=0x${oracle.checksum.toString(16).padStart(16, "0")}`);
