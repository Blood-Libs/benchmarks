#!/usr/bin/env node
// Deterministic WebAssembly 2.0 binary corpus generator for `21-wasmparser`.
// Emits 24 valid WebAssembly 2.0 binary modules packed as:
//   repeat 24: [u32_le_len][wasm_bytes]
// Every module is verified with V8's official `WebAssembly.validate(bytes)`.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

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
// Low-level WebAssembly Binary Encoding Helpers
// ---------------------------------------------------------------------------
const VAL = {
  I32: 0x7f,
  I64: 0x7e,
  F32: 0x7d,
  F64: 0x7c,
  FUNCREF: 0x70,
  EXTERNREF: 0x6f,
};

const EMPTY_BLOCK = 0x40;

function uleb(value) {
  let v = BigInt(value);
  if (v < 0n) throw new Error(`uleb negative: ${value}`);
  const out = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) byte |= 0x80;
    out.push(byte);
  } while (v !== 0n);
  return out;
}

function sleb(value) {
  let v = BigInt(value);
  const out = [];
  while (true) {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    const signBit = (byte & 0x40) !== 0;
    if ((v === 0n && !signBit) || (v === -1n && signBit)) {
      out.push(byte);
      break;
    }
    out.push(byte | 0x80);
  }
  return out;
}

function f32Bytes(val) {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setFloat32(0, val, true);
  return Array.from(new Uint8Array(buf));
}

function f64Bytes(val) {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, val, true);
  return Array.from(new Uint8Array(buf));
}

const textEncoder = new TextEncoder();
function encStr(s) {
  const b = Array.from(textEncoder.encode(s));
  return [...uleb(b.length), ...b];
}

function encVec(items) {
  const out = [...uleb(items.length)];
  for (const item of items) {
    for (let i = 0; i < item.length; i++) out.push(item[i]);
  }
  return out;
}

function encSection(id, payload) {
  return [id, ...uleb(payload.length), ...payload];
}

function encFuncType(params, results) {
  return [0x60, ...uleb(params.length), ...params, ...uleb(results.length), ...results];
}

function encLimits(min, max) {
  if (max === undefined || max === null) {
    return [0x00, ...uleb(min)];
  }
  return [0x01, ...uleb(min), ...uleb(max)];
}

function encBody(localDecls, code) {
  const inner = [...uleb(localDecls.length)];
  for (const [count, ty] of localDecls) {
    inner.push(...uleb(count), ty);
  }
  for (let i = 0; i < code.length; i++) inner.push(code[i]);
  inner.push(0x0b); // closing function End
  return [...uleb(inner.length), ...inner];
}

function memarg(align, offset) {
  return [...uleb(align), ...uleb(offset)];
}

// ---------------------------------------------------------------------------
// 10 Rich WebAssembly 2.0 Function Body Archetypes (100% Stack-Valid)
// ---------------------------------------------------------------------------

// Type 0: () -> () — module init function
function genInitBody(modIdx, gMutI32, gMutI64) {
  const c = [];
  c.push(0x23, ...uleb(gMutI32)); // global.get gMutI32
  c.push(0x41, ...sleb(modIdx + 1)); // i32.const
  c.push(0x6a); // i32.add
  c.push(0x24, ...uleb(gMutI32)); // global.set gMutI32
  c.push(0x23, ...uleb(gMutI64)); // global.get gMutI64
  c.push(0x42, ...sleb(0x10001 + modIdx * 7)); // i64.const
  c.push(0x85); // i64.xor
  c.push(0x24, ...uleb(gMutI64)); // global.set gMutI64
  c.push(0x41, ...sleb(0)); // i32.const 0
  c.push(0x41, ...sleb(0x57415300 + modIdx)); // i32.const magic
  c.push(0x36, ...memarg(2, 0)); // i32.store
  return encBody([], c);
}

// Archetype A: i32 ALU, bitwise, shifts, rotations, comparisons, select, local.tee, global.get/set
// Type 3: (i32, i32, i32) -> (i32)
function genAluI32Body(rng, rounds, gMutI32) {
  // params: 0,1,2 (i32); locals: 3,4,5,6 (i32)
  const c = [];
  c.push(0x20, 0, 0x20, 1, 0x73, 0x21, 3); // l3 = p0 ^ p1
  c.push(0x20, 2, 0x23, ...uleb(gMutI32), 0x6a, 0x21, 4); // l4 = p2 + gMutI32
  c.push(0x41, ...sleb((rng() & 0xffff) - 0x8000), 0x21, 5); // l5 = const
  c.push(0x01); // nop

  const binOps = [0x6a, 0x6b, 0x6c, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78];
  const unOps = [0x67, 0x68, 0x69];
  const cmpOps = [0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f];

  for (let r = 0; r < rounds; r++) {
    const k1 = (rng() & 0x3fff) - 0x2000;
    const k2 = (rng() & 31) + 1;
    const b1 = binOps[rng() % binOps.length];
    const b2 = binOps[rng() % binOps.length];
    const u1 = unOps[rng() % unOps.length];
    const cmp = cmpOps[rng() % cmpOps.length];

    // l3 = (l3 <b1> l4) <b2> k1
    c.push(0x20, 3, 0x20, 4, b1, 0x41, ...sleb(k1), b2, 0x22, 3);
    // l5 = select(u1(l3), l4 ^ k2, cmp(l3, l5))
    c.push(u1, 0x20, 4, 0x41, ...sleb(k2), 0x73, 0x20, 3, 0x20, 5, cmp, 0x1b, 0x21, 5);
    // safe div/rem with non-zero divisor (l4 | 1)
    c.push(0x20, 5, 0x20, 4, 0x41, 1, 0x72, r % 2 === 0 ? 0x6d : 0x70, 0x22, 6);
    c.push(0x45, 0x20, 3, 0x6a, 0x21, 4); // l4 = i32.eqz(l6) + l3
  }
  c.push(0x20, 3, 0x20, 5, 0x73, 0x22, 6, 0x24, ...uleb(gMutI32)); // update global
  c.push(0x20, 6, 0x20, 4, 0x6a); // return l6 + l4
  return encBody([[4, VAL.I32]], c);
}

// Archetype B: i64 ALU + sign-extension (0xC0..0xC4) + i32/i64 conversions
// Type 4: (i64, i64) -> (i64)
function genAluI64Body(rng, rounds, gMutI64) {
  // params: 0,1 (i64); locals: 2,3,4 (i64), 5,6 (i32)
  const c = [];
  c.push(0x20, 0, 0x23, ...uleb(gMutI64), 0x85, 0x21, 2); // l2 = p0 ^ gMutI64
  c.push(0x20, 1, 0x21, 3); // l3 = p1
  c.push(0x42, ...sleb(BigInt(rng()) * 17n - 50000n), 0x21, 4);

  const bin64 = [0x7c, 0x7d, 0x7e, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a];
  const un64 = [0x79, 0x7a, 0x7b];
  const ext64 = [0xc2, 0xc3, 0xc4]; // i64.extend8_s, 16_s, 32_s
  const ext32 = [0xc0, 0xc1]; // i32.extend8_s, 16_s
  const cmp64 = [0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a];

  for (let r = 0; r < rounds; r++) {
    const b1 = bin64[rng() % bin64.length];
    const b2 = bin64[rng() % bin64.length];
    const u1 = un64[rng() % un64.length];
    const e64 = ext64[r % ext64.length];
    const e32 = ext32[r % ext32.length];
    const cmp = cmp64[rng() % cmp64.length];
    const imm = BigInt((rng() & 0x7ffff) - 0x40000);

    // l2 = (l2 <b1> l3) <b2> imm
    c.push(0x20, 2, 0x20, 3, b1, 0x42, ...sleb(imm), b2, e64, 0x22, 2);
    // l5 = i32.extend{8,16}_s(i32.wrap_i64(l2))
    c.push(0xa7, e32, 0x21, 5);
    // l4 = select(u1(l2), i64.extend_i32_s(l5), cmp(l2, l3))
    c.push(0x20, 2, u1, 0x20, 5, r % 2 === 0 ? 0xac : 0xad, 0x20, 2, 0x20, 3, cmp, 0x1b, 0x21, 4);
    // l6 = i64.eqz(l4)
    c.push(0x20, 4, 0x50, 0x21, 6);
    c.push(0x20, 3, 0x20, 4, 0x7c, 0x20, 6, 0xad, 0x85, 0x21, 3);
  }
  c.push(0x20, 2, 0x20, 3, 0x85, 0x20, 4, 0x7c);
  return encBody([[3, VAL.I64], [2, VAL.I32]], c);
}

// Archetype C: f32 math + non-trapping saturating float-to-int (0xFC 0..7) + reinterprets
// Type 5: (f32, f32) -> (f32)
function genFloat32Body(rng, rounds, gConstF32) {
  // params: 0,1 (f32); locals: 2,3,4 (f32), 5 (i32), 6 (i64)
  const c = [];
  c.push(0x20, 0, 0x23, ...uleb(gConstF32), 0x92, 0x21, 2); // l2 = p0 + gConstF32
  c.push(0x20, 1, 0x21, 3); // l3 = p1
  c.push(0x43, ...f32Bytes(1.25 + (rng() % 100) * 0.03125), 0x21, 4);

  const fbin = [0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98];
  const fun = [0x8b, 0x8c, 0x8d, 0x8e, 0x8f, 0x90, 0x91];
  const fcmp = [0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0x60];

  for (let r = 0; r < rounds; r++) {
    const b1 = fbin[rng() % fbin.length];
    const u1 = fun[rng() % fun.length];
    const cmp = fcmp[rng() % fcmp.length];
    const kf = ((rng() % 200) - 100) * 0.125;

    c.push(0x20, 2, u1, 0x20, 3, b1, 0x22, 2);
    // saturating trunc f32 -> i32, reinterpret back
    c.push(0xfc, ...uleb(r % 2 === 0 ? 0 : 1), 0x22, 5); // i32.trunc_sat_f32_{s,u}
    c.push(0xbe, 0x20, 4, 0x96, 0x21, 4); // f32.min(f32.reinterpret_i32(l5), l4)
    // saturating trunc f32 -> i64 -> convert back to f32
    c.push(0x20, 3, 0xfc, ...uleb(r % 2 === 0 ? 4 : 5), 0x22, 6); // i64.trunc_sat_f32_{s,u}
    c.push(r % 2 === 0 ? 0xb4 : 0xb5, 0x43, ...f32Bytes(kf), 0x92, 0x21, 3);
    // select on float cmp
    c.push(0x20, 2, 0x20, 4, 0x20, 2, 0x20, 3, cmp, 0x1b, 0x21, 2);
    c.push(0x20, 2, 0xbc, 0x41, 1, 0x73, 0xb2, 0x20, 4, 0x92, 0x21, 4);
  }
  c.push(0x20, 2, 0x20, 4, 0x92);
  return encBody([[3, VAL.F32], [1, VAL.I32], [1, VAL.I64]], c);
}

// Archetype D: f64 math + full cross-type conversions (i32/i64/f32/f64)
// Type 7: (i32, i64, f32, f64) -> (f64)
function genFloat64Body(rng, rounds, gMutF64) {
  // params: 0:i32, 1:i64, 2:f32, 3:f64; locals: 4,5,6:f64, 7:f32, 8:i64
  const c = [];
  c.push(0x20, 0, 0xb7, 0x20, 1, 0xb9, 0xa0, 0x21, 4); // l4 = f64(p0) + f64(p1)
  c.push(0x20, 2, 0xbb, 0x20, 3, 0xa2, 0x21, 5); // l5 = promote(p2) * p3
  c.push(0x23, ...uleb(gMutF64), 0x21, 6); // l6 = gMutF64

  const dbin = [0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6];
  const dun = [0x99, 0x9a, 0x9b, 0x9c, 0x9d, 0x9e, 0x9f];
  const dcmp = [0x61, 0x62, 0x63, 0x64, 0x65, 0x66];

  for (let r = 0; r < rounds; r++) {
    const b1 = dbin[rng() % dbin.length];
    const u1 = dun[rng() % dun.length];
    const cmp = dcmp[rng() % dcmp.length];
    const kd = ((rng() % 400) - 200) * 0.0625;

    c.push(0x20, 4, u1, 0x20, 5, b1, 0x44, ...f64Bytes(kd), 0xa0, 0x22, 4);
    // demote -> f32 -> promote
    c.push(0xb6, 0x8b, 0x22, 7, 0xbb, 0x20, 6, 0xa5, 0x21, 6);
    // trunc_sat_f64 -> i64 -> reinterpret_f64
    c.push(0x20, 5, 0xfc, ...uleb(r % 2 === 0 ? 6 : 7), 0x22, 8);
    c.push(0xbf, 0x20, 4, 0x20, 5, 0x20, 6, cmp, 0x1b, 0x21, 5);
    c.push(0x20, 8, 0xba, 0x20, 4, 0xa4, 0x21, 4);
  }
  c.push(0x20, 4, 0x20, 5, 0xa0, 0x22, 6, 0x24, ...uleb(gMutF64));
  c.push(0x20, 6, 0x20, 4, 0xa1);
  return encBody([[3, VAL.F64], [1, VAL.F32], [1, VAL.I64]], c);
}

// Archetype E: Nested structured control flow (block, loop, if/else, br, br_if, return, unreachable)
// Type 2: (i32, i32) -> (i32)
function genControlFlowBody(rng, rounds) {
  // params: 0,1 (i32); locals: 2,3,4,5 (i32)
  const c = [];
  c.push(0x20, 0, 0x21, 2); // acc = p0
  c.push(0x20, 1, 0x41, 0x1f, 0x71, 0x21, 3); // counter = p1 & 31
  c.push(0x41, 0, 0x21, 4);

  for (let r = 0; r < rounds; r++) {
    const k = (rng() & 0xff) + 1;
    // block (result i32)
    c.push(0x02, VAL.I32);
    //   block (empty)
    c.push(0x02, EMPTY_BLOCK);
    //     loop (empty)
    c.push(0x03, EMPTY_BLOCK);
    //       if (l3 <= 0) br 1 (break inner block)
    c.push(0x20, 3, 0x41, 0, 0x4c, 0x0d, 1);
    //       if ((l2 & 1) != 0) -> result i32
    c.push(0x20, 2, 0x41, 1, 0x71, 0x04, VAL.I32);
    c.push(0x20, 2, 0x41, ...sleb(k), 0x6a, 0x20, 3, 0x73);
    c.push(0x05); // else
    c.push(0x20, 2, 0x41, 1, 0x76, 0x41, ...sleb(k ^ 0x55), 0x6c);
    c.push(0x0b); // end if
    c.push(0x22, 2); // local.tee 2
    //       if (l2 == 0x7fff) return l2
    c.push(0x41, ...sleb(0x7fff), 0x46, 0x04, EMPTY_BLOCK);
    c.push(0x20, 2, 0x0f); // return
    c.push(0x00); // unreachable (tests polymorphic stack!)
    c.push(0x0b); // end if
    //       l3 = l3 - 1; br_if 0 (continue loop)
    c.push(0x20, 3, 0x41, 1, 0x6b, 0x22, 3, 0x41, 0, 0x4a, 0x0d, 0);
    c.push(0x0b); // end loop
    c.push(0x0b); // end inner block
    //   push block result
    c.push(0x20, 2, 0x41, ...sleb(r + 3), 0x6a, 0x0c, 0); // br 0 with i32
    c.push(0x0b); // end outer block (result i32)
    c.push(0x22, 4, 0x1a); // tee 4; drop
    c.push(0x20, 2, 0x20, 4, 0x73, 0x21, 2);
    c.push(0x41, ...sleb(4 + (r & 3)), 0x21, 3);
  }
  c.push(0x20, 2, 0x20, 4, 0x6a);
  return encBody([[4, VAL.I32]], c);
}

// Archetype F: br_table 5-way state machine dispatcher
// Type 3: (i32, i32, i32) -> (i32)
function genBrTableBody(rng, rounds) {
  // params: 0:state, 1:acc, 2:steps; locals: 3,4,5 (i32)
  const c = [];
  c.push(0x20, 0, 0x21, 3); // state
  c.push(0x20, 1, 0x21, 4); // acc
  c.push(0x20, 2, 0x21, 5); // steps

  for (let r = 0; r < rounds; r++) {
    const k0 = (rng() & 0x7f) + 1;
    const k1 = (rng() & 0x7f) + 3;
    const k2 = (rng() & 0x7f) + 5;
    const k3 = (rng() & 0x7f) + 7;

    // 6 nested empty blocks: outer=done, inner 5 = cases 0..4
    c.push(0x02, EMPTY_BLOCK); // depth 5 (done)
    c.push(0x02, EMPTY_BLOCK); // depth 4 (case 4 default)
    c.push(0x02, EMPTY_BLOCK); // depth 3 (case 3)
    c.push(0x02, EMPTY_BLOCK); // depth 2 (case 2)
    c.push(0x02, EMPTY_BLOCK); // depth 1 (case 1)
    c.push(0x02, EMPTY_BLOCK); // depth 0 (case 0)
    c.push(0x20, 3, 0x41, 7, 0x71); // state & 7
    c.push(0x0e, ...uleb(5), ...uleb(0), ...uleb(1), ...uleb(2), ...uleb(3), ...uleb(1), ...uleb(4));
    c.push(0x0b); // end case 0 block -> runs case 0
    c.push(0x20, 4, 0x41, ...sleb(k0), 0x6a, 0x21, 4, 0x41, 1, 0x21, 3, 0x0c, 4);
    c.push(0x0b); // end case 1 block -> runs case 1
    c.push(0x20, 4, 0x41, ...sleb(k1), 0x73, 0x21, 4, 0x41, 2, 0x21, 3, 0x0c, 3);
    c.push(0x0b); // end case 2 block -> runs case 2
    c.push(0x20, 4, 0x41, ...sleb(k2), 0x6c, 0x21, 4, 0x41, 3, 0x21, 3, 0x0c, 2);
    c.push(0x0b); // end case 3 block -> runs case 3
    c.push(0x20, 4, 0x41, ...sleb(k3), 0x77, 0x21, 4, 0x41, 4, 0x21, 3, 0x0c, 1);
    c.push(0x0b); // end case 4 block -> runs default
    c.push(0x20, 4, 0x20, 5, 0x6b, 0x21, 4, 0x41, 0, 0x21, 3);
    c.push(0x0b); // end done block
    c.push(0x20, 3, 0x20, 4, 0x41, 3, 0x71, 0x6a, 0x21, 3);
  }
  c.push(0x20, 4, 0x20, 3, 0x73);
  return encBody([[3, VAL.I32]], c);
}

// Archetype G: Memory loads/stores + memory.size + memory.grow + bulk memory (fill/copy/init)
// Type 2: (i32, i32) -> (i32)
function genMemoryBody(rng, rounds, passiveDataIdx) {
  // params: 0:ptr, 1:len; locals: 2,3,4:i32, 5,6:i64, 7:f32, 8:f64
  const c = [];
  c.push(0x3f, 0x00, 0x21, 2); // l2 = memory.size 0
  c.push(0x20, 2, 0x41, 4, 0x48, 0x04, EMPTY_BLOCK); // if (size < 4)
  c.push(0x41, 1, 0x40, 0x00, 0x1a); // drop(memory.grow 1)
  c.push(0x0b);
  c.push(0x20, 0, 0x41, ...sleb(0x3fc), 0x71, 0x21, 3); // aligned base ptr
  c.push(0x41, 0, 0x21, 4); // sum = 0

  for (let r = 0; r < rounds; r++) {
    const off4 = (r & 7) * 4;
    const off8 = (r & 3) * 8;
    // load & store i32, i32.load8_u, i32.load16_s
    c.push(0x20, 3, 0x28, ...memarg(2, off4), 0x20, 4, 0x6a, 0x21, 4);
    c.push(0x20, 3, 0x2d, ...memarg(0, off4), 0x20, 3, 0x2e, ...memarg(1, off4), 0x73, 0x20, 4, 0x6a, 0x21, 4);
    c.push(0x20, 3, 0x20, 4, 0x36, ...memarg(2, off4));
    c.push(0x20, 3, 0x20, 4, 0x3a, ...memarg(0, off4 + 1));
    c.push(0x20, 3, 0x20, 4, 0x3b, ...memarg(1, off4 + 2));
    // load & store i64 + i64.load32_u + i64.store32
    c.push(0x20, 3, 0x29, ...memarg(3, off8), 0x21, 5);
    c.push(0x20, 3, 0x35, ...memarg(2, off4), 0x20, 5, 0x7c, 0x21, 6);
    c.push(0x20, 3, 0x20, 6, 0x37, ...memarg(3, off8));
    c.push(0x20, 3, 0x20, 6, 0x3e, ...memarg(2, off4));
    c.push(0x20, 6, 0xa7, 0x20, 4, 0x73, 0x21, 4);
    // load & store f32 / f64
    c.push(0x20, 3, 0x2a, ...memarg(2, off4), 0x43, ...f32Bytes(1.5), 0x92, 0x21, 7);
    c.push(0x20, 3, 0x20, 7, 0x38, ...memarg(2, off4));
    c.push(0x20, 3, 0x2b, ...memarg(3, off8), 0x44, ...f64Bytes(0.25), 0xa0, 0x21, 8);
    c.push(0x20, 3, 0x20, 8, 0x39, ...memarg(3, off8));
    // bulk memory ops: memory.fill & memory.copy
    c.push(0x20, 3, 0x41, ...sleb(rng() & 0xff), 0x41, 16, 0xfc, ...uleb(11), 0x00); // memory.fill
    c.push(0x20, 3, 0x41, ...sleb(64), 0x6a, 0x20, 3, 0x41, 16, 0xfc, ...uleb(10), 0x00, 0x00); // memory.copy
  }
  // memory.init from passive data segment
  c.push(0x20, 3, 0x41, 0, 0x41, 8, 0xfc, ...uleb(8), ...uleb(passiveDataIdx), 0x00);
  c.push(0x20, 4, 0x20, 2, 0x6a, 0x20, 1, 0x73);
  return encBody([[3, VAL.I32], [2, VAL.I64], [1, VAL.F32], [1, VAL.F64]], c);
}

// Archetype H: call, call_indirect, table.get/set/size, ref.null/is_null/func, typed select
// Type 2: (i32, i32) -> (i32)
function genCallAndRefsBody(rng, rounds, impLogIdx, directTargetIdx, declaredFuncIdx) {
  // params: 0,1 (i32); locals: 2,3 (i32), 4 (funcref)
  const c = [];
  c.push(0x20, 0, 0x10, ...uleb(impLogIdx), 0x21, 2); // call imported log_i32 (type 1: i32->i32)
  c.push(0xfc, ...uleb(16), ...uleb(0), 0x21, 3); // table.size 0
  c.push(0xd0, VAL.FUNCREF, 0x21, 4); // ref.null func

  for (let r = 0; r < rounds; r++) {
    // direct call to a defined (i32, i32) -> (i32) function
    c.push(0x20, 2, 0x20, 1, 0x10, ...uleb(directTargetIdx), 0x21, 2);
    // call_indirect via table 0 using type 2: (i32, i32) -> (i32)
    c.push(0x20, 2, 0x41, ...sleb((rng() & 0x3f) + 1), 0x20, 1, 0x41, 7, 0x71, 0x11, ...uleb(2), ...uleb(0), 0x21, 2);
    // table.get 0, ref.is_null, typed select [funcref] with ref.func
    c.push(0x20, 1, 0x41, 7, 0x71, 0x25, ...uleb(0), 0x22, 4); // table.get 0 -> l4
    c.push(0xd1); // ref.is_null(l4) -> i32
    c.push(0x20, 2, 0x6a, 0x21, 2);
    // typed select of funcref: select(ref.func declaredFuncIdx, l4, (l2 & 1))
    c.push(0xd2, ...uleb(declaredFuncIdx), 0x20, 4, 0x20, 2, 0x41, 1, 0x71, 0x1c, 0x01, VAL.FUNCREF, 0x21, 4);
    // table.set 0 at index 15
    c.push(0x41, 15, 0x20, 4, 0x26, ...uleb(0));
  }
  c.push(0x20, 2, 0x20, 3, 0x73);
  return encBody([[2, VAL.I32], [1, VAL.FUNCREF]], c);
}

// Archetype I: Multi-value blocks, if/else, and multi-value function return
// Type 8: (i32, i32) -> (i32, i32)
function genMultiValueBody(rng, rounds) {
  // params: 0,1 (i32); locals: 2,3 (i32)
  const c = [];
  c.push(0x20, 0, 0x21, 2);
  c.push(0x20, 1, 0x21, 3);

  for (let r = 0; r < rounds; r++) {
    const k = (rng() & 0xff) + 1;
    // block (type 8: (i32, i32) -> (i32, i32))
    c.push(0x20, 2, 0x20, 3);
    c.push(0x02, ...sleb(8));
    // stack has [a, b]; swap & mix
    c.push(0x21, 3, 0x21, 2);
    c.push(0x20, 2, 0x20, 3, 0x6a, 0x20, 2, 0x41, ...sleb(k), 0x73);
    c.push(0x0b); // end block -> [a+b, a^k]
    // if (type 8)
    c.push(0x20, 2, 0x41, 1, 0x71, 0x04, ...sleb(8));
    c.push(0x21, 3, 0x21, 2, 0x20, 3, 0x20, 2, 0x6b, 0x20, 2, 0x41, 3, 0x77);
    c.push(0x05);
    c.push(0x21, 3, 0x21, 2, 0x20, 2, 0x20, 3, 0x73, 0x20, 3, 0x41, 5, 0x78);
    c.push(0x0b); // end if
    c.push(0x21, 3, 0x21, 2);
  }
  c.push(0x20, 2, 0x20, 3);
  return encBody([[2, VAL.I32]], c);
}

// Archetype J: Mixed heavy kernel (loop + memory + f64 + multi-value call + global)
// Type 12: (i32, i32, i32, i32) -> (i32)
function genHeavyMixedBody(rng, rounds, multiValFuncIdx, impMixF64Idx, gMutI32, gMutF64) {
  // params: 0,1,2,3 (i32); locals: 4,5,6,7 (i32), 8,9 (i64), 10,11 (f64)
  const c = [];
  c.push(0x20, 0, 0x20, 1, 0x10, ...uleb(multiValFuncIdx), 0x21, 5, 0x21, 4);
  c.push(0x20, 2, 0x41, ...sleb(0x1fc), 0x71, 0x21, 6);
  c.push(0x20, 3, 0x21, 7);
  c.push(0x20, 4, 0xac, 0x21, 8);
  c.push(0x20, 5, 0xad, 0x21, 9);
  c.push(0x23, ...uleb(gMutF64), 0x21, 10);
  c.push(0x44, ...f64Bytes(1.61803398875), 0x21, 11);

  for (let r = 0; r < rounds; r++) {
    const off = (r & 7) * 4;
    // call multi-value function
    c.push(0x20, 4, 0x20, 5, 0x10, ...uleb(multiValFuncIdx), 0x21, 5, 0x21, 4);
    // memory load & store
    c.push(0x20, 6, 0x28, ...memarg(2, off), 0x20, 4, 0x73, 0x21, 4);
    c.push(0x20, 6, 0x20, 4, 0x36, ...memarg(2, off));
    // i64 rolling mix + sign-ext
    c.push(0x20, 8, 0x20, 9, 0x7c, 0xc4, 0x42, ...sleb(BigInt((rng() & 0xfff) + 1)), 0x85, 0x22, 8);
    c.push(0x20, 9, 0x42, 7, 0x89, 0x85, 0x21, 9);
    // f64 mix + imported f64 call
    c.push(0x20, 10, 0x20, 11, 0x10, ...uleb(impMixF64Idx), 0x22, 10);
    c.push(0xfc, ...uleb(2), 0x20, 7, 0x6a, 0x21, 7); // i32.trunc_sat_f64_s
    c.push(0x20, 4, 0x20, 7, 0x73, 0x22, 4, 0x24, ...uleb(gMutI32));
  }
  c.push(0x20, 10, 0x24, ...uleb(gMutF64));
  c.push(0x20, 4, 0x20, 5, 0x6a, 0x20, 8, 0xa7, 0x73);
  return encBody([[4, VAL.I32], [2, VAL.I64], [2, VAL.F64]], c);
}

// ---------------------------------------------------------------------------
// Build One Complete Valid WebAssembly 2.0 Module
// ---------------------------------------------------------------------------
function buildModule(modIdx) {
  const rng = makeRng(0x2100_0001 + modIdx * 0x9e37_79b9);

  // 1. Types (13 base types + 0..4 extra per-module signatures)
  const types = [
    encFuncType([], []),                                               // 0: () -> ()
    encFuncType([VAL.I32], [VAL.I32]),                                 // 1: (i32) -> (i32)
    encFuncType([VAL.I32, VAL.I32], [VAL.I32]),                        // 2: (i32, i32) -> (i32)
    encFuncType([VAL.I32, VAL.I32, VAL.I32], [VAL.I32]),               // 3: (i32, i32, i32) -> (i32)
    encFuncType([VAL.I64, VAL.I64], [VAL.I64]),                        // 4: (i64, i64) -> (i64)
    encFuncType([VAL.F32, VAL.F32], [VAL.F32]),                        // 5: (f32, f32) -> (f32)
    encFuncType([VAL.F64, VAL.F64], [VAL.F64]),                        // 6: (f64, f64) -> (f64)
    encFuncType([VAL.I32, VAL.I64, VAL.F32, VAL.F64], [VAL.F64]),      // 7: mixed -> f64
    encFuncType([VAL.I32, VAL.I32], [VAL.I32, VAL.I32]),               // 8: multi-value
    encFuncType([VAL.I32], [VAL.I64]),                                 // 9: (i32) -> (i64)
    encFuncType([VAL.I64], [VAL.I32]),                                 // 10: (i64) -> (i32)
    encFuncType([VAL.F64, VAL.F64, VAL.I32], [VAL.F64]),               // 11: (f64, f64, i32) -> (f64)
    encFuncType([VAL.I32, VAL.I32, VAL.I32, VAL.I32], [VAL.I32]),      // 12: (i32 x 4) -> (i32)
  ];
  const extraTypes = modIdx % 5;
  for (let e = 0; e < extraTypes; e++) {
    const p = [VAL.I32, VAL.I64, VAL.F32, VAL.F64].slice(0, (e % 4) + 1);
    const res = e % 2 === 0 ? [VAL.I32] : [VAL.I32, VAL.I64];
    types.push(encFuncType(p, res));
  }

  // 2. Imports (3 imported funcs + 1 or 2 imported immutable globals)
  // Imported func indices: 0 = env.log_i32 (ty 1), 1 = env.mix_f64 (ty 6), 2 = env.notify (ty 0)
  const imports = [
    [...encStr('env'), ...encStr('log_i32'), 0x00, ...uleb(1)],
    [...encStr('env'), ...encStr('mix_f64'), 0x00, ...uleb(6)],
    [...encStr('env'), ...encStr('notify'), 0x00, ...uleb(0)],
    // Imported immutable i32 global (global index 0)
    [...encStr('env'), ...encStr('seed_i32'), 0x03, VAL.I32, 0x00],
  ];
  let numImpFuncs = 3;
  let numImpGlobals = 1;
  if (modIdx % 2 === 0) {
    imports.push([...encStr('env'), ...encStr('seed_i64'), 0x03, VAL.I64, 0x00]);
    numImpGlobals = 2;
  }
  if (modIdx % 3 === 0) {
    imports.push([...encStr('host'), ...encStr('trace'), 0x00, ...uleb(2)]);
    numImpFuncs = 4;
  }

  const impLogIdx = 0;
  const impMixF64Idx = 1;

  // Global indices (defined start at numImpGlobals):
  const gMutI32 = numImpGlobals + 0;
  const gMutI64 = numImpGlobals + 1;
  const gConstF32 = numImpGlobals + 2;
  const gMutF64 = numImpGlobals + 3;

  // 3. Defined Functions (36..44 per module)
  // First 3 defined functions have fixed roles so other functions can call them cleanly:
  //   def 0 (idx = numImpFuncs + 0): type 0 () -> () init
  //   def 1 (idx = numImpFuncs + 1): type 2 (i32, i32) -> (i32) control-flow helper
  //   def 2 (idx = numImpFuncs + 2): type 8 (i32, i32) -> (i32, i32) multi-value helper
  const initFuncIdx = numImpFuncs + 0;
  const helperI32FuncIdx = numImpFuncs + 1;
  const multiValFuncIdx = numImpFuncs + 2;

  const numExtraFuncs = 24 + (modIdx % 9); // total defined funcs: 27..35
  const funcTypeIndices = [];
  const codeBodies = [];
  const type2FuncIndices = [helperI32FuncIdx]; // functions with signature (i32, i32) -> (i32) for table 0

  // Data segments count (passive data segment is always index 2)
  const passiveDataIdx = 2;

  // def 0: init
  funcTypeIndices.push(uleb(0));
  codeBodies.push(genInitBody(modIdx, gMutI32, gMutI64));

  // def 1: helper (i32, i32) -> (i32)
  funcTypeIndices.push(uleb(2));
  codeBodies.push(genControlFlowBody(rng, 2));

  // def 2: multi-value helper (i32, i32) -> (i32, i32)
  funcTypeIndices.push(uleb(8));
  codeBodies.push(genMultiValueBody(rng, 3));

  for (let fi = 0; fi < numExtraFuncs; fi++) {
    const absIdx = numImpFuncs + 3 + fi;
    const kind = (fi + modIdx) % 9;
    if (kind === 0) {
      funcTypeIndices.push(uleb(3));
      codeBodies.push(genAluI32Body(rng, 4 + (fi % 3), gMutI32));
    } else if (kind === 1) {
      funcTypeIndices.push(uleb(4));
      codeBodies.push(genAluI64Body(rng, 4 + (fi % 3), gMutI64));
    } else if (kind === 2) {
      funcTypeIndices.push(uleb(5));
      codeBodies.push(genFloat32Body(rng, 3 + (fi % 3), gConstF32));
    } else if (kind === 3) {
      funcTypeIndices.push(uleb(7));
      codeBodies.push(genFloat64Body(rng, 3 + (fi % 2), gMutF64));
    } else if (kind === 4) {
      funcTypeIndices.push(uleb(2));
      codeBodies.push(genControlFlowBody(rng, 2 + (fi % 2)));
      type2FuncIndices.push(absIdx);
    } else if (kind === 5) {
      funcTypeIndices.push(uleb(3));
      codeBodies.push(genBrTableBody(rng, 2 + (fi % 2)));
    } else if (kind === 6) {
      funcTypeIndices.push(uleb(2));
      codeBodies.push(genMemoryBody(rng, 2 + (fi % 2), passiveDataIdx));
      type2FuncIndices.push(absIdx);
    } else if (kind === 7) {
      funcTypeIndices.push(uleb(2));
      codeBodies.push(genCallAndRefsBody(rng, 2 + (fi % 2), impLogIdx, helperI32FuncIdx, helperI32FuncIdx));
      type2FuncIndices.push(absIdx);
    } else {
      funcTypeIndices.push(uleb(12));
      codeBodies.push(genHeavyMixedBody(rng, 3 + (fi % 2), multiValFuncIdx, impMixF64Idx, gMutI32, gMutF64));
    }
  }

  // 4. Tables
  const tables = [
    [VAL.FUNCREF, ...encLimits(16, 64)],
  ];
  if (modIdx % 2 === 1) {
    tables.push([VAL.EXTERNREF, ...encLimits(4, 16)]);
  }

  // 5. Memories (1 memory per module in WASM 2.0)
  const memories = [
    encLimits(2, 16),
  ];

  // 6. Globals
  const globals = [
    // gMutI32
    [VAL.I32, 0x01, 0x41, ...sleb(0x1000 + modIdx * 37), 0x0b],
    // gMutI64
    [VAL.I64, 0x01, 0x42, ...sleb(BigInt(modIdx) * 0x100003n + 42n), 0x0b],
    // gConstF32
    [VAL.F32, 0x00, 0x43, ...f32Bytes(3.1415925 + modIdx * 0.125), 0x0b],
    // gMutF64
    [VAL.F64, 0x01, 0x44, ...f64Bytes(2.718281828459045 + modIdx * 0.25), 0x0b],
    // immutable i32 initialized from imported global 0
    [VAL.I32, 0x00, 0x23, ...uleb(0), 0x0b],
  ];
  if (modIdx % 2 === 0) {
    globals.push([VAL.FUNCREF, 0x01, 0xd0, VAL.FUNCREF, 0x0b]);
  }
  if (modIdx % 3 === 1) {
    globals.push([VAL.I32, 0x00, 0x41, ...sleb(-1024 - modIdx), 0x0b]);
  }

  // 7. Exports
  const modTag = `m${String(modIdx).padStart(2, '0')}`;
  const exports = [
    [...encStr('memory'), 0x02, ...uleb(0)],
    [...encStr('dispatch_table'), 0x01, ...uleb(0)],
    [...encStr(`${modTag}_state`), 0x03, ...uleb(gMutI32)],
    [...encStr(`${modTag}_init`), 0x00, ...uleb(initFuncIdx)],
    [...encStr(`${modTag}_helper`), 0x00, ...uleb(helperI32FuncIdx)],
    [...encStr(`${modTag}_multival`), 0x00, ...uleb(multiValFuncIdx)],
  ];
  const exportNamesPool = [
    'alu_i32', 'hash_i64', 'math_f32', 'kernel_f64', 'flow_eval',
    'switch_vm', 'mem_scan', 'indirect_call', 'mixed_pipeline', 'checksum_step',
    'transform_block', 'reduce_state',
  ];
  const extraExportCount = 8 + (modIdx % 5);
  for (let ei = 0; ei < extraExportCount && ei < numExtraFuncs; ei++) {
    const absIdx = numImpFuncs + 3 + ei;
    const base = exportNamesPool[ei % exportNamesPool.length];
    exports.push([...encStr(`${modTag}_${base}_${ei}`), 0x00, ...uleb(absIdx)]);
  }

  // 8. Start (on even modules)
  const hasStart = modIdx % 2 === 0;

  // 9. Elements
  // Active segment 0: populates table 0 slots 0..7 with type-2 functions
  const tblFuncs = [];
  for (let ti = 0; ti < 8; ti++) {
    tblFuncs.push(uleb(type2FuncIndices[ti % type2FuncIndices.length]));
  }
  const elements = [
    // flags = 0 (active, table 0, func indices), offset = i32.const 0; end
    [0x00, 0x41, 0x00, 0x0b, ...encVec(tblFuncs)],
  ];
  if (modIdx % 2 === 0) {
    // Declarative element segment (flags = 3, elemkind = 0x00)
    elements.push([0x03, 0x00, ...encVec([uleb(helperI32FuncIdx), uleb(multiValFuncIdx)])]);
  }
  if (modIdx % 3 === 0) {
    // Passive element segment (flags = 1, elemkind = 0x00)
    elements.push([0x01, 0x00, ...encVec([uleb(initFuncIdx), uleb(helperI32FuncIdx)])]);
  }

  // 11. Data segments (built before DataCount so we know exact length)
  const makeBytes = (n) => {
    const b = [];
    for (let i = 0; i < n; i++) b.push(rng() & 0xff);
    return b;
  };
  const d0 = makeBytes(64 + (modIdx % 5) * 16);
  const d1 = Array.from(textEncoder.encode(`wasmparser-bench-module-${modTag}-corpus-v2-payload-segment-data`));
  const d2 = makeBytes(48 + (modIdx % 4) * 8); // passive segment at index 2!
  const datas = [
    // Active segment 0 (flags 0, offset i32.const 64)
    [0x00, 0x41, ...sleb(64), 0x0b, ...uleb(d0.length), ...d0],
    // Active segment 1 (flags 0, offset i32.const 512)
    [0x00, 0x41, ...sleb(512), 0x0b, ...uleb(d1.length), ...d1],
    // Passive segment 2 (flags 1) — referenced by memory.init in Archetype G
    [0x01, ...uleb(d2.length), ...d2],
  ];
  if (modIdx % 2 === 0) {
    const d3 = makeBytes(40 + (modIdx % 3) * 16);
    datas.push([0x00, 0x41, ...sleb(1024), 0x0b, ...uleb(d3.length), ...d3]);
  }

  // Custom sections (use neutral names so neither parser invokes hidden name/producers decoders)
  const custom1Payload = [
    ...encStr('bench.manifest'),
    ...Array.from(textEncoder.encode(`module=${modTag};edition=wasm2;funcs=${funcTypeIndices.length};seed=${modIdx}`)),
  ];
  const custom2Bytes = makeBytes(48 + (modIdx % 4) * 16);
  const custom2Payload = [
    ...encStr('bench.metadata'),
    ...custom2Bytes,
  ];

  // Assemble full WebAssembly binary in canonical section order:
  // Header -> Custom -> Type(1) -> Import(2) -> Function(3) -> Table(4) -> Memory(5)
  // -> Global(6) -> Export(7) -> [Start(8)] -> Element(9) -> DataCount(12) -> Code(10) -> Data(11) -> Custom
  const out = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  out.push(...encSection(0, custom1Payload));
  out.push(...encSection(1, encVec(types)));
  out.push(...encSection(2, encVec(imports)));
  out.push(...encSection(3, encVec(funcTypeIndices)));
  out.push(...encSection(4, encVec(tables)));
  out.push(...encSection(5, encVec(memories)));
  out.push(...encSection(6, encVec(globals)));
  out.push(...encSection(7, encVec(exports)));
  if (hasStart) {
    out.push(...encSection(8, uleb(initFuncIdx)));
  }
  out.push(...encSection(9, encVec(elements)));
  out.push(...encSection(12, uleb(datas.length)));
  out.push(...encSection(10, encVec(codeBodies)));
  out.push(...encSection(11, encVec(datas)));
  if (modIdx % 2 === 1) {
    out.push(...encSection(0, custom2Payload));
  }

  const bytes = new Uint8Array(out);
  if (!WebAssembly.validate(bytes)) {
    let reason = 'unknown validation error';
    try {
      new WebAssembly.Module(bytes);
    } catch (e) {
      reason = e.message;
    }
    throw new Error(`Module ${modIdx} FAILED V8 WebAssembly.validate! (len=${bytes.length}): ${reason}`);
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// Generate 24 Modules & Write Packed fixture.bin
// ---------------------------------------------------------------------------
const NUM_MODULES = 24;
const modules = [];
let totalPayloadBytes = 0;

for (let i = 0; i < NUM_MODULES; i++) {
  const mod = buildModule(i);
  modules.push(mod);
  totalPayloadBytes += 4 + mod.length;
}

const packed = new Uint8Array(totalPayloadBytes);
const dv = new DataView(packed.buffer);
let cursor = 0;
for (const mod of modules) {
  dv.setUint32(cursor, mod.length, true);
  cursor += 4;
  packed.set(mod, cursor);
  cursor += mod.length;
}

writeFileSync(OUT_PATH, packed);
console.log(
  `gen_fixture: wrote ${OUT_PATH} (${packed.length} bytes, ${NUM_MODULES} valid WebAssembly 2.0 modules, avg ${Math.round(packed.length / NUM_MODULES)} B/mod)`
);
