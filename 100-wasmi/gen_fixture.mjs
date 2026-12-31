#!/usr/bin/env node
// Deterministic WebAssembly 1.0 MVP benchmark fixture generator for 100-wasmi.
// Generates 4 real Wasm 1.0 MVP binary modules (0 imports), validates all 4 with
// V8's `WebAssembly.validate()`, verifies execution results in V8, and writes `fixture.bin`.
//
// Binary format ("WSM1"):
//   [magic: 4 bytes = "WSM1"]
//   [n_modules: u32 LE]
//   repeated n_modules times:
//     [wasm_len: u32 LE]
//     [wasm_bytes: wasm_len]
//     [n_calls: u16 LE]
//     repeated n_calls times:
//       [sig_kind: u8]        (1: (i32)->i32, 2: (i32)->i64, 3: (i64)->i64)
//       [name_len: u16 LE]
//       [name_utf8: name_len]
//       [arg: i32 LE (4B) if sig_kind 1|2, else i64 LE (8B)]
//     [mem_read_offset: u32 LE]
//     [mem_read_len: u32 LE]
//
// Pure deterministic Mulberry32 PRNG — zero Math.random(), zero wall-clock reads.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// --- Deterministic PRNG ---
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Canonical Wasm 1.0 MVP Binary Assembler Helpers ---
const T_I32 = 0x7f;
const T_I64 = 0x7e;
const T_VOID = 0x40;

const OP = {
  BLOCK: 0x02,
  LOOP: 0x03,
  IF: 0x04,
  ELSE: 0x05,
  END: 0x0b,
  BR: 0x0c,
  BR_IF: 0x0d,
  BR_TABLE: 0x0e,
  CALL: 0x10,
  LOCAL_GET: 0x20,
  LOCAL_SET: 0x21,
  I32_LOAD: 0x28,
  I32_LOAD8_U: 0x2d,
  I32_STORE: 0x36,
  I32_STORE8: 0x3a,
  I32_CONST: 0x41,
  I64_CONST: 0x42,
  I32_EQZ: 0x45,
  I32_GT_S: 0x4a,
  I32_LE_S: 0x4c,
  I32_GE_S: 0x4e,
  I64_EQZ: 0x50,
  I64_LE_U: 0x58,
  I32_ADD: 0x6a,
  I32_SUB: 0x6b,
  I32_MUL: 0x6c,
  I32_DIV_U: 0x6e,
  I32_REM_U: 0x70,
  I32_AND: 0x71,
  I32_OR: 0x72,
  I32_XOR: 0x73,
  I32_SHL: 0x74,
  I32_ROTL: 0x77,
  I64_ADD: 0x7c,
  I64_MUL: 0x7e,
  I64_AND: 0x83,
  I64_SHR_U: 0x88,
  I64_EXTEND_I32_U: 0xad,
};

function uleb(v) {
  let n = BigInt(v);
  if (n < 0n) throw new Error(`negative uleb: ${v}`);
  const out = [];
  do {
    let b = Number(n & 0x7fn);
    n >>= 7n;
    if (n !== 0n) b |= 0x80;
    out.push(b);
  } while (n !== 0n);
  return out;
}

function sleb(v) {
  let n = BigInt(v);
  const out = [];
  while (true) {
    const b = Number(n & 0x7fn);
    n >>= 7n;
    if ((n === 0n && (b & 0x40) === 0) || (n === -1n && (b & 0x40) !== 0)) {
      out.push(b);
      break;
    }
    out.push(b | 0x80);
  }
  return out;
}

function i32Const(v) {
  return [OP.I32_CONST, ...sleb(v | 0)];
}

function i64Const(v) {
  return [OP.I64_CONST, ...sleb(BigInt(v))];
}

function strBytes(s) {
  const b = Array.from(Buffer.from(s, 'utf8'));
  return [...uleb(b.length), ...b];
}

function section(id, payload) {
  return [id, ...uleb(payload.length), ...payload];
}

function vec(items) {
  const out = [...uleb(items.length)];
  for (const it of items) out.push(...it);
  return out;
}

function funcType(params, results) {
  return [0x60, ...uleb(params.length), ...params, ...uleb(results.length), ...results];
}

function funcBody(localGroups, exprBytes) {
  const locals = [];
  for (const [cnt, ty] of localGroups) {
    locals.push([...uleb(cnt), ty]);
  }
  const body = [...vec(locals), ...exprBytes, OP.END];
  return [...uleb(body.length), ...body];
}

function buildModule({ types, funcs, memory, exports: exps, codes, dataSegments }) {
  const out = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  if (types.length > 0) {
    out.push(...section(1, vec(types)));
  }
  if (funcs.length > 0) {
    out.push(...section(3, vec(funcs.map((ti) => uleb(ti)))));
  }
  if (memory) {
    const { min, max } = memory;
    const lim = max !== undefined ? [0x01, ...uleb(min), ...uleb(max)] : [0x00, ...uleb(min)];
    out.push(...section(5, vec([lim])));
  }
  if (exps.length > 0) {
    out.push(...section(7, vec(exps.map(([name, kind, idx]) => [...strBytes(name), kind, ...uleb(idx)]))));
  }
  if (codes.length > 0) {
    out.push(...section(10, vec(codes)));
  }
  if (dataSegments && dataSegments.length > 0) {
    const segs = dataSegments.map(({ offset, bytes }) => [
      0x00, // active memory 0
      ...i32Const(offset),
      OP.END,
      ...uleb(bytes.length),
      ...bytes,
    ]);
    out.push(...section(11, vec(segs)));
  }
  return Uint8Array.from(out);
}

// ============================================================================
// Module 1: fib_iter(35), fib_iter64(75), fib_rec(18)
// ============================================================================
function buildMod1Fib() {
  // func 0: fib_iter(n: i32) -> i32; locals: 1=a, 2=b, 3=i, 4=t
  const fibIter = funcBody([[4, T_I32]], [
    ...i32Const(0), OP.LOCAL_SET, 1,
    ...i32Const(1), OP.LOCAL_SET, 2,
    ...i32Const(0), OP.LOCAL_SET, 3,
    OP.BLOCK, T_VOID,
      OP.LOOP, T_VOID,
        OP.LOCAL_GET, 3, OP.LOCAL_GET, 0, OP.I32_GE_S, OP.BR_IF, 1,
        OP.LOCAL_GET, 1, OP.LOCAL_GET, 2, OP.I32_ADD, OP.LOCAL_SET, 4,
        OP.LOCAL_GET, 2, OP.LOCAL_SET, 1,
        OP.LOCAL_GET, 4, OP.LOCAL_SET, 2,
        OP.LOCAL_GET, 3, ...i32Const(1), OP.I32_ADD, OP.LOCAL_SET, 3,
        OP.BR, 0,
      OP.END,
    OP.END,
    OP.LOCAL_GET, 1,
  ]);

  // func 1: fib_iter64(n: i32) -> i64; locals: 1=i(i32), 2=a(i64), 3=b(i64), 4=t(i64)
  const fibIter64 = funcBody([[1, T_I32], [3, T_I64]], [
    ...i32Const(0), OP.LOCAL_SET, 1,
    ...i64Const(0), OP.LOCAL_SET, 2,
    ...i64Const(1), OP.LOCAL_SET, 3,
    OP.BLOCK, T_VOID,
      OP.LOOP, T_VOID,
        OP.LOCAL_GET, 1, OP.LOCAL_GET, 0, OP.I32_GE_S, OP.BR_IF, 1,
        OP.LOCAL_GET, 2, OP.LOCAL_GET, 3, OP.I64_ADD, OP.LOCAL_SET, 4,
        OP.LOCAL_GET, 3, OP.LOCAL_SET, 2,
        OP.LOCAL_GET, 4, OP.LOCAL_SET, 3,
        OP.LOCAL_GET, 1, ...i32Const(1), OP.I32_ADD, OP.LOCAL_SET, 1,
        OP.BR, 0,
      OP.END,
    OP.END,
    OP.LOCAL_GET, 2,
  ]);

  // func 2: fib_rec(n: i32) -> i32
  const fibRec = funcBody([], [
    OP.LOCAL_GET, 0, ...i32Const(1), OP.I32_LE_S,
    OP.IF, T_I32,
      OP.LOCAL_GET, 0,
    OP.ELSE,
      OP.LOCAL_GET, 0, ...i32Const(1), OP.I32_SUB, OP.CALL, 2,
      OP.LOCAL_GET, 0, ...i32Const(2), OP.I32_SUB, OP.CALL, 2,
      OP.I32_ADD,
    OP.END,
  ]);

  return buildModule({
    types: [funcType([T_I32], [T_I32]), funcType([T_I32], [T_I64])],
    funcs: [0, 1, 0],
    exports: [
      ['fib_iter', 0x00, 0],
      ['fib_iter64', 0x00, 1],
      ['fib_rec', 0x00, 2],
    ],
    codes: [fibIter, fibIter64, fibRec],
  });
}

// ============================================================================
// Module 2: sieve_primes(2000) in Linear Memory (i32.store8 / i32.load8_u)
// ============================================================================
function buildMod2Sieve() {
  // func 0: sieve_primes(n: i32) -> i32; locals: 1=i, 2=j, 3=cnt
  const sieve = funcBody([[3, T_I32]], [
    // mem[0] = 1, mem[1] = 1
    ...i32Const(0), ...i32Const(1), OP.I32_STORE8, 0, 0,
    ...i32Const(1), ...i32Const(1), OP.I32_STORE8, 0, 0,
    ...i32Const(2), OP.LOCAL_SET, 1,
    OP.BLOCK, T_VOID,
      OP.LOOP, T_VOID,
        OP.LOCAL_GET, 1, OP.LOCAL_GET, 1, OP.I32_MUL, OP.LOCAL_GET, 0, OP.I32_GT_S, OP.BR_IF, 1,
        OP.LOCAL_GET, 1, OP.I32_LOAD8_U, 0, 0, OP.I32_EQZ,
        OP.IF, T_VOID,
          OP.LOCAL_GET, 1, OP.LOCAL_GET, 1, OP.I32_MUL, OP.LOCAL_SET, 2,
          OP.BLOCK, T_VOID,
            OP.LOOP, T_VOID,
              OP.LOCAL_GET, 2, OP.LOCAL_GET, 0, OP.I32_GT_S, OP.BR_IF, 1,
              OP.LOCAL_GET, 2, ...i32Const(1), OP.I32_STORE8, 0, 0,
              OP.LOCAL_GET, 2, OP.LOCAL_GET, 1, OP.I32_ADD, OP.LOCAL_SET, 2,
              OP.BR, 0,
            OP.END,
          OP.END,
        OP.END,
        OP.LOCAL_GET, 1, ...i32Const(1), OP.I32_ADD, OP.LOCAL_SET, 1,
        OP.BR, 0,
      OP.END,
    OP.END,
    ...i32Const(0), OP.LOCAL_SET, 3,
    ...i32Const(2), OP.LOCAL_SET, 1,
    OP.BLOCK, T_VOID,
      OP.LOOP, T_VOID,
        OP.LOCAL_GET, 1, OP.LOCAL_GET, 0, OP.I32_GT_S, OP.BR_IF, 1,
        OP.LOCAL_GET, 1, OP.I32_LOAD8_U, 0, 0, OP.I32_EQZ,
        OP.IF, T_VOID,
          OP.LOCAL_GET, 3, ...i32Const(1), OP.I32_ADD, OP.LOCAL_SET, 3,
        OP.END,
        OP.LOCAL_GET, 1, ...i32Const(1), OP.I32_ADD, OP.LOCAL_SET, 1,
        OP.BR, 0,
      OP.END,
    OP.END,
    OP.LOCAL_GET, 3,
  ]);

  return buildModule({
    types: [funcType([T_I32], [T_I32])],
    funcs: [0],
    memory: { min: 1, max: 1 },
    exports: [
      ['memory', 0x02, 0],
      ['sieve_primes', 0x00, 0],
    ],
    codes: [sieve],
  });
}

// ============================================================================
// Module 3: collatz_sum(500) + gcd_batch(500)
// ============================================================================
function buildMod3Arith() {
  // func 0: collatz_sum(n: i32) -> i64; locals: 1=k(i32), 2=x(i64), 3=steps(i64)
  const collatz = funcBody([[1, T_I32], [2, T_I64]], [
    ...i64Const(0), OP.LOCAL_SET, 3,
    ...i32Const(1), OP.LOCAL_SET, 1,
    OP.BLOCK, T_VOID,
      OP.LOOP, T_VOID,
        OP.LOCAL_GET, 1, OP.LOCAL_GET, 0, OP.I32_GT_S, OP.BR_IF, 1,
        OP.LOCAL_GET, 1, OP.I64_EXTEND_I32_U, OP.LOCAL_SET, 2,
        OP.BLOCK, T_VOID,
          OP.LOOP, T_VOID,
            OP.LOCAL_GET, 2, ...i64Const(1), OP.I64_LE_U, OP.BR_IF, 1,
            OP.LOCAL_GET, 2, ...i64Const(1), OP.I64_AND, OP.I64_EQZ,
            OP.IF, T_VOID,
              OP.LOCAL_GET, 2, ...i64Const(1), OP.I64_SHR_U, OP.LOCAL_SET, 2,
            OP.ELSE,
              OP.LOCAL_GET, 2, ...i64Const(3), OP.I64_MUL, ...i64Const(1), OP.I64_ADD, OP.LOCAL_SET, 2,
            OP.END,
            OP.LOCAL_GET, 3, ...i64Const(1), OP.I64_ADD, OP.LOCAL_SET, 3,
            OP.BR, 0,
          OP.END,
        OP.END,
        OP.LOCAL_GET, 1, ...i32Const(1), OP.I32_ADD, OP.LOCAL_SET, 1,
        OP.BR, 0,
      OP.END,
    OP.END,
    OP.LOCAL_GET, 3,
  ]);

  // func 1: gcd_batch(n: i32) -> i64; locals: 1=i, 2=a, 3=b, 4=t (i32), 5=acc (i64)
  const gcdBatch = funcBody([[4, T_I32], [1, T_I64]], [
    ...i64Const(0), OP.LOCAL_SET, 5,
    ...i32Const(1), OP.LOCAL_SET, 1,
    OP.BLOCK, T_VOID,
      OP.LOOP, T_VOID,
        OP.LOCAL_GET, 1, OP.LOCAL_GET, 0, OP.I32_GT_S, OP.BR_IF, 1,
        // a = (((i * 1103515245) ^ (i << 7)) & 0x0fffffff) | 1
        OP.LOCAL_GET, 1, ...i32Const(1103515245), OP.I32_MUL,
        OP.LOCAL_GET, 1, ...i32Const(7), OP.I32_SHL,
        OP.I32_XOR,
        ...i32Const(0x0fffffff), OP.I32_AND,
        ...i32Const(1), OP.I32_OR,
        OP.LOCAL_SET, 2,
        // b = (((i * 1664525) + 1013904223) & 0x0fffffff) | 1
        OP.LOCAL_GET, 1, ...i32Const(1664525), OP.I32_MUL,
        ...i32Const(1013904223), OP.I32_ADD,
        ...i32Const(0x0fffffff), OP.I32_AND,
        ...i32Const(1), OP.I32_OR,
        OP.LOCAL_SET, 3,
        // acc += (a / b)  (exercises i32.div_u)
        OP.LOCAL_GET, 5,
        OP.LOCAL_GET, 2, OP.LOCAL_GET, 3, OP.I32_DIV_U, OP.I64_EXTEND_I32_U,
        OP.I64_ADD, OP.LOCAL_SET, 5,
        // Euclidean gcd loop (exercises i32.rem_u)
        OP.BLOCK, T_VOID,
          OP.LOOP, T_VOID,
            OP.LOCAL_GET, 3, OP.I32_EQZ, OP.BR_IF, 1,
            OP.LOCAL_GET, 2, OP.LOCAL_GET, 3, OP.I32_REM_U, OP.LOCAL_SET, 4,
            OP.LOCAL_GET, 3, OP.LOCAL_SET, 2,
            OP.LOCAL_GET, 4, OP.LOCAL_SET, 3,
            OP.BR, 0,
          OP.END,
        OP.END,
        OP.LOCAL_GET, 5, OP.LOCAL_GET, 2, OP.I64_EXTEND_I32_U, OP.I64_ADD, OP.LOCAL_SET, 5,
        OP.LOCAL_GET, 1, ...i32Const(1), OP.I32_ADD, OP.LOCAL_SET, 1,
        OP.BR, 0,
      OP.END,
    OP.END,
    OP.LOCAL_GET, 5,
  ]);

  return buildModule({
    types: [funcType([T_I32], [T_I64])],
    funcs: [0, 0],
    exports: [
      ['collatz_sum', 0x00, 0],
      ['gcd_batch', 0x00, 1],
    ],
    codes: [collatz, gcdBatch],
  });
}

// ============================================================================
// Module 4: matmul_i32(16) in Linear Memory + Active Data Segments + br_table
// ============================================================================
function buildMod4Matmul() {
  const rng = mulberry32(0x1005a5a1);
  const matA = Buffer.alloc(1024);
  const matB = Buffer.alloc(1024);
  for (let i = 0; i < 256; i++) {
    const va = Math.floor(rng() * 255) - 127;
    const vb = Math.floor(rng() * 255) - 127;
    matA.writeInt32LE(va, i * 4);
    matB.writeInt32LE(vb, i * 4);
  }

  // func 0: matmul_i32(n: i32) -> i32
  // locals: 1=i, 2=j, 3=k, 4=sum, 5=val, 6=hash
  const matmul = funcBody([[6, T_I32]], [
    ...i32Const(0), OP.LOCAL_SET, 6,
    ...i32Const(0), OP.LOCAL_SET, 1,
    OP.BLOCK, T_VOID,
      OP.LOOP, T_VOID,
        OP.LOCAL_GET, 1, OP.LOCAL_GET, 0, OP.I32_GE_S, OP.BR_IF, 1,
        ...i32Const(0), OP.LOCAL_SET, 2,
        OP.BLOCK, T_VOID,
          OP.LOOP, T_VOID,
            OP.LOCAL_GET, 2, OP.LOCAL_GET, 0, OP.I32_GE_S, OP.BR_IF, 1,
            ...i32Const(0), OP.LOCAL_SET, 4,
            ...i32Const(0), OP.LOCAL_SET, 3,
            OP.BLOCK, T_VOID,
              OP.LOOP, T_VOID,
                OP.LOCAL_GET, 3, OP.LOCAL_GET, 0, OP.I32_GE_S, OP.BR_IF, 1,
                // sum += A[i*n + k] * B[k*n + j]
                OP.LOCAL_GET, 4,
                OP.LOCAL_GET, 1, OP.LOCAL_GET, 0, OP.I32_MUL, OP.LOCAL_GET, 3, OP.I32_ADD,
                ...i32Const(2), OP.I32_SHL,
                OP.I32_LOAD, 2, ...uleb(0),
                OP.LOCAL_GET, 3, OP.LOCAL_GET, 0, OP.I32_MUL, OP.LOCAL_GET, 2, OP.I32_ADD,
                ...i32Const(2), OP.I32_SHL,
                OP.I32_LOAD, 2, ...uleb(1024),
                OP.I32_MUL,
                OP.I32_ADD,
                OP.LOCAL_SET, 4,
                OP.LOCAL_GET, 3, ...i32Const(1), OP.I32_ADD, OP.LOCAL_SET, 3,
                OP.BR, 0,
              OP.END,
            OP.END,
            // 4-way br_table dispatch on ((i + j) & 3)
            OP.BLOCK, T_I32,          // $after (depth 4 from inner, 3 from c0, 2 from c1, 1 from c2, 0 from c3)
              OP.BLOCK, T_VOID,       // $def
                OP.BLOCK, T_VOID,     // $c3
                  OP.BLOCK, T_VOID,   // $c2
                    OP.BLOCK, T_VOID, // $c1
                      OP.BLOCK, T_VOID, // $c0
                        OP.LOCAL_GET, 1, OP.LOCAL_GET, 2, OP.I32_ADD, ...i32Const(3), OP.I32_AND,
                        OP.BR_TABLE, 4, 0, 1, 2, 3, 4,
                      OP.END, // $c0: identity
                      OP.LOCAL_GET, 4,
                      OP.BR, 4,
                    OP.END, // $c1: xor 0x5a5a5a5a
                    OP.LOCAL_GET, 4, ...i32Const(0x5a5a5a5a), OP.I32_XOR,
                    OP.BR, 3,
                  OP.END, // $c2: rotl(sum, 5)
                  OP.LOCAL_GET, 4, ...i32Const(5), OP.I32_ROTL,
                  OP.BR, 2,
                OP.END, // $c3: sum + i*31 + j*17
                OP.LOCAL_GET, 4,
                OP.LOCAL_GET, 1, ...i32Const(31), OP.I32_MUL, OP.I32_ADD,
                OP.LOCAL_GET, 2, ...i32Const(17), OP.I32_MUL, OP.I32_ADD,
                OP.BR, 1,
              OP.END, // $def: identity
              OP.LOCAL_GET, 4,
            OP.END,
            OP.LOCAL_SET, 5,
            // Store C[i*n + j] at offset 2048
            OP.LOCAL_GET, 1, OP.LOCAL_GET, 0, OP.I32_MUL, OP.LOCAL_GET, 2, OP.I32_ADD,
            ...i32Const(2), OP.I32_SHL,
            OP.LOCAL_GET, 5,
            OP.I32_STORE, 2, ...uleb(2048),
            // hash = (hash * 33) ^ val
            OP.LOCAL_GET, 6, ...i32Const(33), OP.I32_MUL, OP.LOCAL_GET, 5, OP.I32_XOR,
            OP.LOCAL_SET, 6,
            OP.LOCAL_GET, 2, ...i32Const(1), OP.I32_ADD, OP.LOCAL_SET, 2,
            OP.BR, 0,
          OP.END,
        OP.END,
        OP.LOCAL_GET, 1, ...i32Const(1), OP.I32_ADD, OP.LOCAL_SET, 1,
        OP.BR, 0,
      OP.END,
    OP.END,
    OP.LOCAL_GET, 6,
  ]);

  return buildModule({
    types: [funcType([T_I32], [T_I32])],
    funcs: [0],
    memory: { min: 1, max: 1 },
    exports: [
      ['memory', 0x02, 0],
      ['matmul_i32', 0x00, 0],
    ],
    codes: [matmul],
    dataSegments: [
      { offset: 0, bytes: Array.from(matA) },
      { offset: 1024, bytes: Array.from(matB) },
    ],
  });
}

// Assemble and validate all 4 modules via Node.js V8 WebAssembly engine!
const MODULES = [
  {
    label: 'fib',
    wasm: buildMod1Fib(),
    calls: [
      { sig: 1, name: 'fib_iter', arg: 35 },
      { sig: 2, name: 'fib_iter64', arg: 75 },
      { sig: 1, name: 'fib_rec', arg: 18 },
    ],
    memOffset: 0,
    memLen: 0,
  },
  {
    label: 'sieve',
    wasm: buildMod2Sieve(),
    calls: [
      { sig: 1, name: 'sieve_primes', arg: 2000 },
    ],
    memOffset: 0,
    memLen: 2001,
  },
  {
    label: 'arith',
    wasm: buildMod3Arith(),
    calls: [
      { sig: 2, name: 'collatz_sum', arg: 500 },
      { sig: 2, name: 'gcd_batch', arg: 500 },
    ],
    memOffset: 0,
    memLen: 0,
  },
  {
    label: 'matmul',
    wasm: buildMod4Matmul(),
    calls: [
      { sig: 1, name: 'matmul_i32', arg: 16 },
    ],
    memOffset: 2048,
    memLen: 1024,
  },
];

// Validate 4/4 modules via V8 WebAssembly.validate() and compute independent V8 FNV-1a checksum!
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const mix = (h, v) => (((h ^ BigInt(v)) & MASK64) * FNV_PRIME) & MASK64;
const foldBytes = (h, bs) => {
  for (let i = 0; i < bs.length; i++) {
    h = (((h ^ BigInt(bs[i])) & MASK64) * FNV_PRIME) & MASK64;
  }
  return h;
};

let h = mix(FNV_OFFSET, MODULES.length);
let totalCalls = 0;
let totalMemBytes = 0;

for (const m of MODULES) {
  if (!WebAssembly.validate(m.wasm)) {
    throw new Error(`V8 WebAssembly.validate() FAILED for module ${m.label}`);
  }
  const mod = new WebAssembly.Module(m.wasm);
  if (WebAssembly.Module.imports(mod).length !== 0) {
    throw new Error(`module ${m.label} has non-zero imports`);
  }
  const inst = new WebAssembly.Instance(mod);
  h = mix(h, m.wasm.length);
  h = mix(h, m.calls.length);
  for (const c of m.calls) {
    const fn = inst.exports[c.name];
    if (typeof fn !== 'function') throw new Error(`missing export ${c.name}`);
    if (c.sig === 1) {
      const res = fn(c.arg) >>> 0;
      if (c.name === 'fib_iter' && res !== 9227465) throw new Error(`bad fib_iter: ${res}`);
      if (c.name === 'fib_rec' && res !== 2584) throw new Error(`bad fib_rec: ${res}`);
      if (c.name === 'sieve_primes' && res !== 303) throw new Error(`bad sieve_primes: ${res}`);
      h = mix(h, res);
    } else if (c.sig === 2) {
      const res = BigInt.asUintN(64, fn(c.arg));
      if (c.name === 'fib_iter64' && res !== 2111485077978050n) throw new Error(`bad fib_iter64: ${res}`);
      h = mix(h, res);
    } else if (c.sig === 3) {
      const res = BigInt.asUintN(64, fn(BigInt(c.arg)));
      h = mix(h, res);
    }
    totalCalls++;
  }
  if (m.memLen > 0) {
    const mem = new Uint8Array(inst.exports.memory.buffer, m.memOffset, m.memLen);
    h = mix(h, m.memLen);
    h = foldBytes(h, mem);
    totalMemBytes += m.memLen;
  }
}
h = mix(mix(h, totalCalls), totalMemBytes);

// Serialize "WSM1" binary fixture
const chunks = [];
const hdr = Buffer.alloc(8);
hdr.write('WSM1', 0, 'ascii');
hdr.writeUInt32LE(MODULES.length, 4);
chunks.push(hdr);

for (const m of MODULES) {
  const mlen = Buffer.alloc(4);
  mlen.writeUInt32LE(m.wasm.length, 0);
  chunks.push(mlen, Buffer.from(m.wasm));

  const ncalls = Buffer.alloc(2);
  ncalls.writeUInt16LE(m.calls.length, 0);
  chunks.push(ncalls);

  for (const c of m.calls) {
    const nb = Buffer.from(c.name, 'utf8');
    const chdr = Buffer.alloc(3);
    chdr.writeUInt8(c.sig, 0);
    chdr.writeUInt16LE(nb.length, 1);
    chunks.push(chdr, nb);
    if (c.sig === 1 || c.sig === 2) {
      const ab = Buffer.alloc(4);
      ab.writeInt32LE(c.arg, 0);
      chunks.push(ab);
    } else {
      const ab = Buffer.alloc(8);
      ab.writeBigInt64LE(BigInt(c.arg), 0);
      chunks.push(ab);
    }
  }

  const mread = Buffer.alloc(8);
  mread.writeUInt32LE(m.memOffset, 0);
  mread.writeUInt32LE(m.memLen, 4);
  chunks.push(mread);
}

const out = Buffer.concat(chunks);
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `100-wasmi fixture.bin: ${out.length} bytes (${MODULES.length} Wasm 1.0 MVP modules, ${totalCalls} calls, ${totalMemBytes} mem bytes, V8 validated 4/4), sha256=${sha}, v8_checksum=0x${h.toString(16).padStart(16, '0')} (${h})`
);
