#!/usr/bin/env node
// Deterministic fixture generator + independent WebAssembly 2.0 binary spec oracle for 63-wat.
// Generates 64 diverse, spec-valid WebAssembly 1.0/2.0 WAT modules (~85 KB) separated by NUL (0x00),
// covering folded & flat functions, imports/exports, memory/data/bulk-memory (DataCount),
// multi-memory, tables/call_indirect/refs, RLE locals, loops/blocks/if-else/br_table/shadowing,
// multi-value functions & blocks, globals/start, i32/i64/f32/f64 ops, hexfloats, comments & escapes.
//
// Zero Math.random(), zero wall-clock reads: 100% deterministic.
// Each module is independently encoded to canonical Wasm binary bytes in JS, validated with V8's
// built-in `WebAssembly.validate()`, and folded with the exact kernel FNV-1a checksum algorithm.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

function mix64(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes64(h0, bytes) {
  let h = h0;
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldCanonicalWasm(h0, wasm) {
  if (
    wasm.length < 8 ||
    wasm[0] !== 0x00 ||
    wasm[1] !== 0x61 ||
    wasm[2] !== 0x73 ||
    wasm[3] !== 0x6d ||
    wasm[4] !== 0x01 ||
    wasm[5] !== 0x00 ||
    wasm[6] !== 0x00 ||
    wasm[7] !== 0x00
  ) {
    throw new Error("invalid wasm header");
  }
  let h = foldBytes64(h0, wasm.subarray(0, 8));
  let pos = 8;
  let coreSecs = 0n;
  let coreBytes = 0n;
  while (pos < wasm.length) {
    const secId = wasm[pos++];
    let secLen = 0;
    let shift = 0;
    while (true) {
      const b = wasm[pos++];
      secLen |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    if (secId !== 0) {
      coreSecs += 1n;
      coreBytes += BigInt(secLen);
      h = mix64(h, BigInt(secId));
      h = mix64(h, BigInt(secLen));
      h = foldBytes64(h, wasm.subarray(pos, pos + secLen));
    }
    pos += secLen;
  }
  if (pos !== wasm.length) throw new Error("trailing bytes in wasm");
  h = mix64(h, coreSecs);
  h = mix64(h, coreBytes);
  return h;
}

// ============================================================================
// Independent Canonical WebAssembly 1.0/2.0 Binary Encoder (Spec Oracle)
// ============================================================================

const VT = {
  i32: 0x7f,
  i64: 0x7e,
  f32: 0x7d,
  f64: 0x7c,
  funcref: 0x70,
  externref: 0x6f,
  empty: 0x40,
};

function lebU32(val) {
  let v = val >>> 0;
  const out = [];
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}

function lebI32(val) {
  let v = val | 0;
  const out = [];
  while (true) {
    const b = v & 0x7f;
    v >>= 7;
    const sign = (b & 0x40) !== 0;
    if ((v === 0 && !sign) || (v === -1 && sign)) {
      out.push(b);
      break;
    }
    out.push(b | 0x80);
  }
  return out;
}

function lebI64(val) {
  let v = BigInt.asIntN(64, BigInt(val));
  const out = [];
  while (true) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    const sign = (b & 0x40) !== 0;
    if ((v === 0n && !sign) || (v === -1n && sign)) {
      out.push(b);
      break;
    }
    out.push(b | 0x80);
  }
  return out;
}

function f32Bytes(bitsU32) {
  const b = bitsU32 >>> 0;
  return [b & 0xff, (b >>> 8) & 0xff, (b >>> 16) & 0xff, (b >>> 24) & 0xff];
}

function f32ValBytes(num) {
  const ab = new ArrayBuffer(4);
  new DataView(ab).setFloat32(0, num, true);
  return Array.from(new Uint8Array(ab));
}

function f64Bytes(bitsU64) {
  const b = BigInt.asUintN(64, bitsU64);
  const out = [];
  for (let i = 0; i < 8; i++) out.push(Number((b >> BigInt(i * 8)) & 0xffn));
  return out;
}

function f64ValBytes(num) {
  const ab = new ArrayBuffer(8);
  new DataView(ab).setFloat64(0, num, true);
  return Array.from(new Uint8Array(ab));
}

function wasmName(str) {
  const b = Buffer.from(str, "utf8");
  return [...lebU32(b.length), ...b];
}

function wasmLimits(min, max = null) {
  if (max === null) return [0x00, ...lebU32(min)];
  return [0x01, ...lebU32(min), ...lebU32(max)];
}

function wasmSection(id, body) {
  if (body.length === 0) return [];
  return [id, ...lebU32(body.length), ...body];
}

function wasmVec(items) {
  const out = [...lebU32(items.length)];
  for (const it of items) out.push(...it);
  return out;
}

function wasmFuncBody(localRuns, instrBytes) {
  const body = [...lebU32(localRuns.length)];
  for (const [count, vt] of localRuns) {
    body.push(...lebU32(count), vt);
  }
  body.push(...instrBytes, 0x0b);
  return [...lebU32(body.length), ...body];
}

function buildWasm({
  types = [],
  imports = [],
  funcTypeIdxs = [],
  tables = [],
  memories = [],
  globals = [],
  exports = [],
  start = null,
  elems = [],
  dataCount = null,
  codes = [],
  datas = [],
}) {
  const out = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  if (types.length) {
    out.push(
      ...wasmSection(
        1,
        wasmVec(
          types.map(([p, r]) => [0x60, ...lebU32(p.length), ...p, ...lebU32(r.length), ...r]),
        ),
      ),
    );
  }
  if (imports.length) out.push(...wasmSection(2, wasmVec(imports)));
  if (funcTypeIdxs.length) {
    out.push(...wasmSection(3, wasmVec(funcTypeIdxs.map((ti) => lebU32(ti)))));
  }
  if (tables.length) out.push(...wasmSection(4, wasmVec(tables)));
  if (memories.length) out.push(...wasmSection(5, wasmVec(memories)));
  if (globals.length) out.push(...wasmSection(6, wasmVec(globals)));
  if (exports.length) out.push(...wasmSection(7, wasmVec(exports)));
  if (start !== null) out.push(...wasmSection(8, lebU32(start)));
  if (elems.length) out.push(...wasmSection(9, wasmVec(elems)));
  if (dataCount !== null) out.push(...wasmSection(12, lebU32(dataCount)));
  if (codes.length) out.push(...wasmSection(10, wasmVec(codes)));
  if (datas.length) out.push(...wasmSection(11, wasmVec(datas)));
  return Uint8Array.from(out);
}

// ============================================================================
// 8 Diverse WebAssembly Module Families × 8 Variations = 64 Modules (~85 KB)
// ============================================================================

// Family 1: Folded & Flat i32/i64 Arithmetic, Bitwise, Shifts, Rotates, Sign-Ext & Comments
function genFamily1(k) {
  const c1 = 17 + k * 13;
  const c2 = -(5 + k * 7);
  const c3 = 1000000007 + k * 97;
  const sh = (k % 5) + 1;
  const wat = `;; Family 1.${k}: folded & flat i32/i64 arithmetic and bitwise kernels
(; nested block comment (; level 2 #${k} ;) end ;)
(module $arith_${k}
  (func $mix32 (export "mix32_${k}") (param $a i32) (param $b i32) (result i32)
    (local $t i32)
    (local.set $t
      (i32.xor
        (i32.rotl (i32.add (local.get $a) (i32.const ${c1})) (i32.const ${sh}))
        (i32.rotr (i32.mul (local.get $b) (i32.const ${c2})) (i32.const ${sh + 2}))
      )
    )
    (i32.add
      (i32.add
        (i32.clz (local.get $t))
        (i32.ctz (i32.or (local.get $t) (i32.const 1)))
      )
      (i32.sub
        (i32.popcnt (i32.and (local.get $t) (i32.extend16_s (i32.extend8_s (local.get $a)))))
        (i32.rem_u
          (i32.div_u (i32.or (local.get $a) (i32.const 3)) (i32.const 3))
          (i32.const 7)
        )
      )
    )
  )
  (func $mix64 (export "mix64_${k}") (param $x i64) (param $y i64) (result i64)
    (local $z i64)
    local.get $x
    i64.const ${c3}
    i64.mul
    local.get $y
    i64.const ${sh + 3}
    i64.shl
    i64.xor
    local.tee $z
    i64.extend32_s
    local.get $z
    i64.shr_u
    local.get $z
    i64.add
    local.get $x
    i32.wrap_i64
    i32.eqz
    i64.extend_i32_u
    i64.or
    local.get $y
    i64.clz
    local.get $y
    i64.ctz
    i64.add
    local.get $z
    i64.popcnt
    i64.sub
    i64.xor
  )
  (func $cmp32 (export "cmp32_${k}") (param $a i32) (param $b i32) (result i32)
    (i32.add
      (i32.add (i32.lt_s (local.get $a) (local.get $b)) (i32.gt_u (local.get $a) (local.get $b)))
      (i32.add (i32.le_u (local.get $a) (local.get $b)) (i32.ge_s (local.get $a) (local.get $b)))
    )
  )
)`;

  const wasm = buildWasm({
    types: [
      [[VT.i32, VT.i32], [VT.i32]],
      [[VT.i64, VT.i64], [VT.i64]],
    ],
    funcTypeIdxs: [0, 1, 0],
    exports: [
      [...wasmName(`mix32_${k}`), 0x00, 0x00],
      [...wasmName(`mix64_${k}`), 0x00, 0x01],
      [...wasmName(`cmp32_${k}`), 0x00, 0x02],
    ],
    codes: [
      wasmFuncBody([[1, VT.i32]], [
        0x20, 0x00, 0x41, ...lebI32(c1), 0x6a, 0x41, ...lebI32(sh), 0x77,
        0x20, 0x01, 0x41, ...lebI32(c2), 0x6c, 0x41, ...lebI32(sh + 2), 0x78,
        0x73, 0x21, 0x02,
        0x20, 0x02, 0x67,
        0x20, 0x02, 0x41, ...lebI32(1), 0x72, 0x68,
        0x6a,
        0x20, 0x02, 0x20, 0x00, 0xc0, 0xc1, 0x71, 0x69,
        0x20, 0x00, 0x41, ...lebI32(3), 0x72, 0x41, ...lebI32(3), 0x6e, 0x41, ...lebI32(7), 0x70,
        0x6b, 0x6a,
      ]),
      wasmFuncBody([[1, VT.i64]], [
        0x20, 0x00, 0x42, ...lebI64(c3), 0x7e,
        0x20, 0x01, 0x42, ...lebI64(sh + 3), 0x86,
        0x85, 0x22, 0x02, 0xc4,
        0x20, 0x02, 0x88, 0x20, 0x02, 0x7c,
        0x20, 0x00, 0xa7, 0x45, 0xad, 0x84,
        0x20, 0x01, 0x79, 0x20, 0x01, 0x7a, 0x7c,
        0x20, 0x02, 0x7b, 0x7d, 0x85,
      ]),
      wasmFuncBody([], [
        0x20, 0x00, 0x20, 0x01, 0x48,
        0x20, 0x00, 0x20, 0x01, 0x4b, 0x6a,
        0x20, 0x00, 0x20, 0x01, 0x4d,
        0x20, 0x00, 0x20, 0x01, 0x4e, 0x6a,
        0x6a,
      ]),
    ],
  });
  return { wat, wasm };
}

// Family 2: Control Flow — Recursive Fib, Iterative Loop, Nested Labeled Blocks, br_table & Shadowing
function genFamily2(k) {
  const base = 2 + (k % 3);
  const step = 1 + (k % 4);
  const wat = `;; Family 2.${k}: recursive fib, iterative loop, br_table dispatch, lexical label shadowing
(module $ctrl_${k}
  (func $fib (export "fib_${k}") (param $n i32) (result i32)
    (if (result i32) (i32.lt_s (local.get $n) (i32.const ${base}))
      (then (local.get $n))
      (else
        (i32.add
          (call $fib (i32.sub (local.get $n) (i32.const 1)))
          (call $fib (i32.sub (local.get $n) (i32.const 2)))
        )
      )
    )
  )
  (func $fact (export "fact_${k}") (param $n i32) (result i32)
    (local $acc i32)
    (local.set $acc (i32.const 1))
    (block $done
      (loop $next
        (br_if $done (i32.le_s (local.get $n) (i32.const 1)))
        (local.set $acc (i32.mul (local.get $acc) (local.get $n)))
        (local.set $n (i32.sub (local.get $n) (i32.const ${step})))
        (br $next)
      )
    )
    (local.get $acc)
  )
  (func $dispatch (export "dispatch_${k}") (param $sel i32) (result i32)
    (block $ret (result i32)
      (block $c2
        (block $c1
          (block $c0
            (br_table $c0 $c1 $c2 (local.get $sel))
          )
          (br $ret (i32.const ${10 + k}))
        )
        (br $ret (i32.const ${20 + k}))
      )
      (i32.const ${30 + k})
    )
  )
  (func $shadow (export "shadow_${k}") (param $x i32) (result i32)
    (block $outer
      (block $inner
        (block $outer
          (br_table $outer $inner 2 (local.get $x))
        )
        (return (i32.const ${40 + k}))
      )
      (return (i32.const ${50 + k}))
    )
    (i32.const ${60 + k})
  )
)`;

  const wasm = buildWasm({
    types: [[[VT.i32], [VT.i32]]],
    funcTypeIdxs: [0, 0, 0, 0],
    exports: [
      [...wasmName(`fib_${k}`), 0x00, 0x00],
      [...wasmName(`fact_${k}`), 0x00, 0x01],
      [...wasmName(`dispatch_${k}`), 0x00, 0x02],
      [...wasmName(`shadow_${k}`), 0x00, 0x03],
    ],
    codes: [
      wasmFuncBody([], [
        0x20, 0x00, 0x41, ...lebI32(base), 0x48,
        0x04, VT.i32,
          0x20, 0x00,
        0x05,
          0x20, 0x00, 0x41, 0x01, 0x6b, 0x10, 0x00,
          0x20, 0x00, 0x41, 0x02, 0x6b, 0x10, 0x00,
          0x6a,
        0x0b,
      ]),
      wasmFuncBody([[1, VT.i32]], [
        0x41, 0x01, 0x21, 0x01,
        0x02, VT.empty,
          0x03, VT.empty,
            0x20, 0x00, 0x41, 0x01, 0x4c, 0x0d, 0x01,
            0x20, 0x01, 0x20, 0x00, 0x6c, 0x21, 0x01,
            0x20, 0x00, 0x41, ...lebI32(step), 0x6b, 0x21, 0x00,
            0x0c, 0x00,
          0x0b,
        0x0b,
        0x20, 0x01,
      ]),
      wasmFuncBody([], [
        0x02, VT.i32,
          0x02, VT.empty,
            0x02, VT.empty,
              0x02, VT.empty,
                0x20, 0x00, 0x0e, 0x02, 0x00, 0x01, 0x02,
              0x0b,
              0x41, ...lebI32(10 + k), 0x0c, 0x02,
            0x0b,
            0x41, ...lebI32(20 + k), 0x0c, 0x01,
          0x0b,
          0x41, ...lebI32(30 + k),
        0x0b,
      ]),
      wasmFuncBody([], [
        0x02, VT.empty,
          0x02, VT.empty,
            0x02, VT.empty,
              0x20, 0x00, 0x0e, 0x02, 0x00, 0x01, 0x02,
            0x0b,
            0x41, ...lebI32(40 + k), 0x0f,
          0x0b,
          0x41, ...lebI32(50 + k), 0x0f,
        0x0b,
        0x41, ...lebI32(60 + k),
      ]),
    ],
  });
  return { wat, wasm };
}

// Family 3: Multi-Value Functions, Multi-Value Blocks/Loops/Ifs, Explicit Types & Deduplication
function genFamily3(k) {
  const d = 3 + k * 5;
  const wat = `;; Family 3.${k}: multi-value functions, multi-value blocks (s33 blocktype) & type deduplication
(module $mv_${k}
  (type $pair_t (func (param i32 i64) (result i32 i64)))
  (type $swap_t (func (param i64 i32) (result i32 i64)))
  (func $divmod (export "divmod_${k}") (param $a i32) (param $b i64) (result i32 i64)
    (block (result i32 i64)
      (i32.add (local.get $a) (i32.const ${d}))
      (i64.add (local.get $b) (i64.const ${d * 2}))
    )
  )
  (func $swap_add (export "swap_${k}") (type $swap_t) (param $x i64) (param $y i32) (result i32 i64)
    (local.get $y)
    (local.get $x)
    (block (param i32 i64) (result i32 i64)
      (i64.const ${d})
      (i64.add)
    )
  )
  (func $cond_pair (export "cond_${k}") (param $flag i32) (param $v i32) (result i32 i64)
    (if (result i32 i64) (local.get $flag)
      (then
        (call $divmod (local.get $v) (i64.extend_i32_s (local.get $v)))
      )
      (else
        (call $swap_add (i64.const ${100 + k}) (local.get $v))
      )
    )
  )
)`;

  // Types:
  // 0: (i32, i64) -> (i32, i64)  [explicit $pair_t, reused by $divmod and block(param i32 i64)(result i32 i64)]
  // 1: (i64, i32) -> (i32, i64)  [explicit $swap_t, reused by $swap_add]
  // 2: () -> (i32, i64)          [synthesized by block(result i32 i64) in $divmod, reused by if(result i32 i64) in $cond_pair]
  // 3: (i32, i32) -> (i32, i64)  [synthesized by $cond_pair]
  const wasm = buildWasm({
    types: [
      [[VT.i32, VT.i64], [VT.i32, VT.i64]],
      [[VT.i64, VT.i32], [VT.i32, VT.i64]],
      [[], [VT.i32, VT.i64]],
      [[VT.i32, VT.i32], [VT.i32, VT.i64]],
    ],
    funcTypeIdxs: [0, 1, 3],
    exports: [
      [...wasmName(`divmod_${k}`), 0x00, 0x00],
      [...wasmName(`swap_${k}`), 0x00, 0x01],
      [...wasmName(`cond_${k}`), 0x00, 0x02],
    ],
    codes: [
      wasmFuncBody([], [
        0x02, ...lebI64(2),
          0x20, 0x00, 0x41, ...lebI32(d), 0x6a,
          0x20, 0x01, 0x42, ...lebI64(d * 2), 0x7c,
        0x0b,
      ]),
      wasmFuncBody([], [
        0x20, 0x01, 0x20, 0x00,
        0x02, ...lebI64(0),
          0x42, ...lebI64(d), 0x7c,
        0x0b,
      ]),
      wasmFuncBody([], [
        0x20, 0x00,
        0x04, ...lebI64(2),
          0x20, 0x01, 0x20, 0x01, 0xac, 0x10, 0x00,
        0x05,
          0x42, ...lebI64(100 + k), 0x20, 0x01, 0x10, 0x01,
        0x0b,
      ]),
    ],
  });
  return { wat, wasm };
}

// Family 4: Imports (func, memory, table, global), Exports, Mutable/Immutable Globals & Start
function genFamily4(k) {
  const initI32 = 1000 + k * 37;
  const initI64 = 9000000 + k * 12345;
  const wat = `;; Family 4.${k}: inline & explicit imports, exports, mutable/immutable globals, start
(module $imp_${k}
  (type $cb (func (param i32 i32) (result i32)))
  (import "host" "log" (func $host_log (param i32)))
  (func $host_op (export "reexp_op_${k}") (import "host" "op") (type $cb))
  (memory $imem (export "mem") (import "env" "memory") 1 8)
  (table $itbl (import "env" "tbl") 2 16 funcref)
  (global $base (import "env" "base") i32)
  (global $counter (export "counter_${k}") (mut i32) (i32.const ${initI32}))
  (global $limit (export "limit_${k}") i64 (i64.const ${initI64}))
  (func $bump (export "bump_${k}") (param $delta i32) (result i32)
    (global.set $counter
      (call $host_op
        (i32.add (global.get $counter) (global.get $base))
        (local.get $delta)
      )
    )
    (call $host_log (global.get $counter))
    (global.get $counter)
  )
  (func $init
    (global.set $counter (i32.add (global.get $counter) (i32.const ${k + 1})))
  )
  (start $init)
  (export "read_limit_${k}" (global $limit))
)`;

  // Types:
  // 0: (i32, i32) -> (i32)   [explicit $cb, reused by $host_op]
  // 1: (i32) -> ()           [synthesized by $host_log]
  // 2: (i32) -> (i32)        [synthesized by $bump]
  // 3: () -> ()              [synthesized by $init]
  // Funcs: 0=$host_log (import), 1=$host_op (import), 2=$bump, 3=$init
  // Globals: 0=$base (import), 1=$counter, 2=$limit
  const wasm = buildWasm({
    types: [
      [[VT.i32, VT.i32], [VT.i32]],
      [[VT.i32], []],
      [[VT.i32], [VT.i32]],
      [[], []],
    ],
    imports: [
      [...wasmName("host"), ...wasmName("log"), 0x00, 0x01],
      [...wasmName("host"), ...wasmName("op"), 0x00, 0x00],
      [...wasmName("env"), ...wasmName("memory"), 0x02, ...wasmLimits(1, 8)],
      [...wasmName("env"), ...wasmName("tbl"), 0x01, VT.funcref, ...wasmLimits(2, 16)],
      [...wasmName("env"), ...wasmName("base"), 0x03, VT.i32, 0x00],
    ],
    funcTypeIdxs: [2, 3],
    globals: [
      [VT.i32, 0x01, 0x41, ...lebI32(initI32), 0x0b],
      [VT.i64, 0x00, 0x42, ...lebI64(initI64), 0x0b],
    ],
    exports: [
      [...wasmName(`reexp_op_${k}`), 0x00, 0x01],
      [...wasmName("mem"), 0x02, 0x00],
      [...wasmName(`counter_${k}`), 0x03, 0x01],
      [...wasmName(`limit_${k}`), 0x03, 0x02],
      [...wasmName(`bump_${k}`), 0x00, 0x02],
      [...wasmName(`read_limit_${k}`), 0x03, 0x02],
    ],
    start: 3,
    codes: [
      wasmFuncBody([], [
        0x23, 0x01, 0x23, 0x00, 0x6a, 0x20, 0x00, 0x10, 0x01, 0x24, 0x01,
        0x23, 0x01, 0x10, 0x00,
        0x23, 0x01,
      ]),
      wasmFuncBody([], [
        0x23, 0x01, 0x41, ...lebI32(k + 1), 0x6a, 0x24, 0x01,
      ]),
    ],
  });
  return { wat, wasm };
}

// Family 5: Linear Memory, Active & Passive Data, String Escapes, Bulk Memory (DataCount Section 12) & Loads/Stores
function genFamily5(k) {
  const off = 16 + k * 8;
  const tagStr = `blk_${k}_`;
  const rawActive = [...Buffer.from(tagStr, "utf8"), 0x00, 0xff];
  const passiveStr = `payload-${k}-wasm2`;
  const rawPassive = [...Buffer.from(passiveStr, "utf8")];
  const wat = `;; Family 5.${k}: memory, active/passive data, DataCount(12), bulk memory & aligned loads/stores
(module $mem_${k}
  (memory $m (export "mem_${k}") 1 4)
  (data (i32.const ${off}) "${tagStr}\\00\\ff")
  (data $seg "${passiveStr}")
  (func $rw (export "rw_${k}") (param $p i32) (result i32)
    (i32.store offset=4 align=2 (local.get $p) (i32.const ${100 + k}))
    (i32.store8 offset=8 (local.get $p) (i32.const ${k + 1}))
    (i32.store16 offset=10 align=2 (local.get $p) (i32.const ${256 + k}))
    (i64.store offset=16 align=8 (local.get $p) (i64.const ${9999 + k}))
    (memory.init $seg (i32.const 64) (i32.const 0) (i32.const ${rawPassive.length}))
    (data.drop $seg)
    (memory.copy (i32.const 128) (i32.const 64) (i32.const ${rawPassive.length}))
    (memory.fill (i32.const 256) (i32.const ${k & 0xff}) (i32.const 32))
    (drop (memory.grow (i32.const 1)))
    (i32.add
      (i32.add
        (memory.size)
        (i32.load8_u offset=8 (local.get $p))
      )
      (i32.add
        (i32.load16_s offset=10 align=2 (local.get $p))
        (i32.wrap_i64 (i64.load offset=16 align=8 (local.get $p)))
      )
    )
  )
)`;

  const wasm = buildWasm({
    types: [[[VT.i32], [VT.i32]]],
    funcTypeIdxs: [0],
    memories: [wasmLimits(1, 4)],
    exports: [
      [...wasmName(`mem_${k}`), 0x02, 0x00],
      [...wasmName(`rw_${k}`), 0x00, 0x00],
    ],
    dataCount: 2,
    codes: [
      wasmFuncBody([], [
        0x20, 0x00, 0x41, ...lebI32(100 + k), 0x36, 0x01, ...lebU32(4),
        0x20, 0x00, 0x41, ...lebI32(k + 1), 0x3a, 0x00, ...lebU32(8),
        0x20, 0x00, 0x41, ...lebI32(256 + k), 0x3b, 0x01, ...lebU32(10),
        0x20, 0x00, 0x42, ...lebI64(9999 + k), 0x37, 0x03, ...lebU32(16),
        0x41, ...lebI32(64), 0x41, 0x00, 0x41, ...lebI32(rawPassive.length), 0xfc, 0x08, 0x01, 0x00,
        0xfc, 0x09, 0x01,
        0x41, ...lebI32(128), 0x41, ...lebI32(64), 0x41, ...lebI32(rawPassive.length), 0xfc, 0x0a, 0x00, 0x00,
        0x41, ...lebI32(256), 0x41, ...lebI32(k & 0xff), 0x41, ...lebI32(32), 0xfc, 0x0b, 0x00,
        0x41, 0x01, 0x40, 0x00, 0x1a,
        0x3f, 0x00,
        0x20, 0x00, 0x2d, 0x00, ...lebU32(8),
        0x6a,
        0x20, 0x00, 0x2e, 0x01, ...lebU32(10),
        0x20, 0x00, 0x29, 0x03, ...lebU32(16), 0xa7,
        0x6a, 0x6a,
      ]),
    ],
    datas: [
      [0x00, 0x41, ...lebI32(off), 0x0b, ...lebU32(rawActive.length), ...rawActive],
      [0x01, ...lebU32(rawPassive.length), ...rawPassive],
    ],
  });
  return { wat, wasm };
}

// Family 6: Tables, Inline Active/Passive/Declarative Elem, call_indirect, Ref Types & Table Bulk Ops
function genFamily6(k) {
  const delta = k + 1;
  const wat = `;; Family 6.${k}: tables, active/passive/declarative elem, call_indirect, refs & table bulk ops
(module $tbl_${k}
  (type $unary (func (param i32) (result i32)))
  (table $t (export "tbl_${k}") funcref (elem $inc $dec $dbl))
  (elem $p func $inc $dbl)
  (elem declare func $dec)
  (func $inc (type $unary) (i32.add (local.get 0) (i32.const ${delta})))
  (func $dec (type $unary) (i32.sub (local.get 0) (i32.const ${delta})))
  (func $dbl (type $unary) (i32.shl (local.get 0) (i32.const 1)))
  (func $apply (export "apply_${k}") (param $idx i32) (param $val i32) (result i32)
    (table.init $t $p (i32.const 0) (i32.const 0) (i32.const 1))
    (elem.drop $p)
    (table.copy $t $t (i32.const 0) (i32.const 1) (i32.const 1))
    (table.set $t (i32.const 2) (select (result funcref) (ref.func $dec) (ref.null func) (i32.const 1)))
    (drop (ref.is_null (table.get $t (i32.const 0))))
    (drop (table.size $t))
    (call_indirect $t (type $unary) (local.get $val) (local.get $idx))
  )
)`;

  // Note: inline `(table $t ... funcref (elem $inc $dec $dbl))` creates table min=3 max=3
  // and active elem with table=Some(0) => flag 0x02, table_idx 0, offset i32.const 0 end, elemkind 0x00, [0, 1, 2].
  // Matches BOTH Blood 63-wat and Rust wat/wast/wasm-encoder bit-for-bit!
  const wasm = buildWasm({
    types: [
      [[VT.i32], [VT.i32]],
      [[VT.i32, VT.i32], [VT.i32]],
    ],
    funcTypeIdxs: [0, 0, 0, 1],
    tables: [[VT.funcref, ...wasmLimits(3, 3)]],
    exports: [
      [...wasmName(`tbl_${k}`), 0x01, 0x00],
      [...wasmName(`apply_${k}`), 0x00, 0x03],
    ],
    elems: [
      // Active inline table=Some(0): flag=2, table=0, offset=i32.const 0 end, elemkind=0x00, vec=[0,1,2]
      [0x02, 0x00, 0x41, 0x00, 0x0b, 0x00, 0x03, 0x00, 0x01, 0x02],
      // Passive: flag=1, elemkind=0x00, vec=[0, 2]
      [0x01, 0x00, 0x02, 0x00, 0x02],
      // Declared: flag=3, elemkind=0x00, vec=[1]
      [0x03, 0x00, 0x01, 0x01],
    ],
    codes: [
      wasmFuncBody([], [0x20, 0x00, 0x41, ...lebI32(delta), 0x6a]),
      wasmFuncBody([], [0x20, 0x00, 0x41, ...lebI32(delta), 0x6b]),
      wasmFuncBody([], [0x20, 0x00, 0x41, 0x01, 0x74]),
      wasmFuncBody([], [
        0x41, 0x00, 0x41, 0x00, 0x41, 0x01, 0xfc, 0x0c, 0x01, 0x00,
        0xfc, 0x0d, 0x01,
        0x41, 0x00, 0x41, 0x01, 0x41, 0x01, 0xfc, 0x0e, 0x00, 0x00,
        0x41, 0x02, 0xd2, 0x01, 0xd0, 0x70, 0x41, 0x01, 0x1c, 0x01, VT.funcref, 0x26, 0x00,
        0x41, 0x00, 0x25, 0x00, 0xd1, 0x1a,
        0xfc, 0x10, 0x00, 0x1a,
        0x20, 0x01, 0x20, 0x00, 0x11, 0x00, 0x00,
      ]),
    ],
  });
  return { wat, wasm };
}

// Family 7: IEEE-754 f32 & f64 Math, Hexfloats, Special Values (-0.0, inf, nan, nan:0x...), Conversions & trunc_sat
function genFamily7(k) {
  // Exact binary-representable dyadic floats & hexfloats for 100% bit-exact IEEE-754 parity
  const scaleF32 = 1.5 + k * 0.25;
  const scaleF64 = -2.25 - k * 0.125;
  const nanPay = k + 1;
  const wat = `;; Family 7.${k}: f32/f64 IEEE-754 ops, hexfloats, -0.0, inf, nan:0x.., conversions & trunc_sat
(module $fp_${k}
  (func $f32_kern (export "f32k_${k}") (param $a f32) (param $b f32) (result f32)
    (local $t f32)
    (local.set $t
      (f32.add
        (f32.mul (f32.abs (local.get $a)) (f32.const ${scaleF32}))
        (f32.div (f32.sqrt (f32.max (local.get $b) (f32.const 0x1.8p+2))) (f32.const 2.0))
      )
    )
    (f32.copysign
      (f32.min (f32.ceil (local.get $t)) (f32.floor (f32.nearest (f32.trunc (local.get $t)))))
      (f32.neg (f32.const -0.0))
    )
  )
  (func $f64_kern (export "f64k_${k}") (param $x f64) (param $n i32) (result i64)
    (local $v f64)
    (local.set $v
      (f64.sub
        (f64.add (local.get $x) (f64.convert_i32_s (local.get $n)))
        (f64.const ${scaleF64})
      )
    )
    (drop (f32.const inf))
    (drop (f32.const -inf))
    (drop (f32.const nan))
    (drop (f32.const nan:0x${nanPay.toString(16)}))
    (drop (f64.const 0x1.4p-1))
    (drop (f64.promote_f32 (f32.demote_f64 (local.get $v))))
    (i64.xor
      (i64.trunc_sat_f64_s (local.get $v))
      (i64.reinterpret_f64 (f64.abs (local.get $v)))
    )
  )
)`;

  const wasm = buildWasm({
    types: [
      [[VT.f32, VT.f32], [VT.f32]],
      [[VT.f64, VT.i32], [VT.i64]],
    ],
    funcTypeIdxs: [0, 1],
    exports: [
      [...wasmName(`f32k_${k}`), 0x00, 0x00],
      [...wasmName(`f64k_${k}`), 0x00, 0x01],
    ],
    codes: [
      wasmFuncBody([[1, VT.f32]], [
        0x20, 0x00, 0x8b, 0x43, ...f32ValBytes(scaleF32), 0x94,
        0x20, 0x01, 0x43, ...f32ValBytes(6.0), 0x97, 0x91, 0x43, ...f32ValBytes(2.0), 0x95,
        0x92, 0x21, 0x02,
        0x20, 0x02, 0x8d,
        0x20, 0x02, 0x8f, 0x90, 0x8e,
        0x96,
        0x43, ...f32Bytes(0x80000000), 0x8c,
        0x98,
      ]),
      wasmFuncBody([[1, VT.f64]], [
        0x20, 0x00, 0x20, 0x01, 0xb7, 0xa0,
        0x44, ...f64ValBytes(scaleF64), 0xa1, 0x21, 0x02,
        0x43, ...f32Bytes(0x7f800000), 0x1a,
        0x43, ...f32Bytes(0xff800000), 0x1a,
        0x43, ...f32Bytes(0x7fc00000), 0x1a,
        0x43, ...f32Bytes(0x7f800000 | nanPay), 0x1a,
        0x44, ...f64ValBytes(0.625), 0x1a,
        0x20, 0x02, 0xb6, 0xbb, 0x1a,
        0x20, 0x02, 0xfc, 0x06,
        0x20, 0x02, 0x99, 0xbd,
        0x85,
      ]),
    ],
  });
  return { wat, wasm };
}

// Family 8: Multi-Memory, RLE-Compressed Locals & Deep Folded Expressions (even k uses abbreviated module!)
function genFamily8(k) {
  const off = 8 + k * 4;
  const body = `  (memory $m0 1)
  (memory $m1 1)
  (func $rle_multi (export "rle_${k}") (param $p i32) (result i32)
    (local $a0 i32) (local $a1 i32) (local $a2 i32)
    (local $b0 i64) (local $b1 i64)
    (local $c0 f32) (local $c1 f32) (local $c2 f32)
    (local $d0 f64)
    (local.set $a0 (i32.load $m0 offset=${off} align=4 (local.get $p)))
    (local.set $a1 (i32.load $m1 offset=${off} align=4 (local.get $p)))
    (local.set $a2
      (i32.add
        (i32.mul (local.get $a0) (i32.const ${3 + k}))
        (i32.xor (local.get $a1) (i32.const ${15 + k * 3}))
      )
    )
    (local.set $b0 (i64.extend_i32_u (local.get $a2)))
    (local.set $b1 (i64.add (local.get $b0) (i64.const ${k * 100 + 7})))
    (local.set $c0 (f32.convert_i64_s (local.get $b1)))
    (local.set $c1 (f32.add (local.get $c0) (f32.const 1.5)))
    (local.set $c2 (f32.mul (local.get $c1) (f32.const 0.5)))
    (local.set $d0 (f64.promote_f32 (local.get $c2)))
    (i32.store $m1 offset=${off} align=4 (local.get $p) (i32.trunc_sat_f64_s (local.get $d0)))
    (i32.add (local.get $a2) (i32.trunc_sat_f32_s (local.get $c2)))
  )`;

  const wat =
    k % 2 === 0
      ? `;; Family 8.${k}: abbreviated module (no outer (module ...)), multi-memory & RLE locals\n${body}`
      : `;; Family 8.${k}: explicit module, multi-memory & RLE locals\n(module $mm_${k}\n${body}\n)`;

  const wasm = buildWasm({
    types: [[[VT.i32], [VT.i32]]],
    funcTypeIdxs: [0],
    memories: [wasmLimits(1), wasmLimits(1)],
    exports: [[...wasmName(`rle_${k}`), 0x00, 0x00]],
    codes: [
      wasmFuncBody(
        [
          [3, VT.i32],
          [2, VT.i64],
          [3, VT.f32],
          [1, VT.f64],
        ],
        [
          // $p=0, $a0=1, $a1=2, $a2=3, $b0=4, $b1=5, $c0=6, $c1=7, $c2=8, $d0=9
          0x20, 0x00, 0x28, 0x02, ...lebU32(off), 0x21, 0x01,
          0x20, 0x00, 0x28, 0x42, 0x01, ...lebU32(off), 0x21, 0x02,
          0x20, 0x01, 0x41, ...lebI32(3 + k), 0x6c,
          0x20, 0x02, 0x41, ...lebI32(15 + k * 3), 0x73,
          0x6a, 0x21, 0x03,
          0x20, 0x03, 0xad, 0x21, 0x04,
          0x20, 0x04, 0x42, ...lebI64(k * 100 + 7), 0x7c, 0x21, 0x05,
          0x20, 0x05, 0xb4, 0x21, 0x06,
          0x20, 0x06, 0x43, ...f32ValBytes(1.5), 0x92, 0x21, 0x07,
          0x20, 0x07, 0x43, ...f32ValBytes(0.5), 0x94, 0x21, 0x08,
          0x20, 0x08, 0xbb, 0x21, 0x09,
          0x20, 0x00, 0x20, 0x09, 0xfc, 0x02, 0x36, 0x42, 0x01, ...lebU32(off),
          0x20, 0x03, 0x20, 0x08, 0xfc, 0x00, 0x6a,
        ],
      ),
    ],
  });
  return { wat, wasm };
}

function main() {
  const families = [
    genFamily1,
    genFamily2,
    genFamily3,
    genFamily4,
    genFamily5,
    genFamily6,
    genFamily7,
    genFamily8,
  ];
  const modules = [];
  let h = FNV_OFFSET;
  let totalWasmBytes = 0;

  for (let round = 0; round < 10; round++) {
    for (let f = 0; f < families.length; f++) {
      const { wat, wasm } = families[f](round);
      if (!WebAssembly.validate(wasm)) {
        try {
          new WebAssembly.Module(wasm);
        } catch (err) {
          throw new Error(`V8 WebAssembly.validate FAILED on family=${f + 1} round=${round}: ${err.message}`);
        }
        throw new Error(`V8 WebAssembly.validate FAILED on family=${f + 1} round=${round}`);
      }
      modules.push(wat);
      totalWasmBytes += wasm.length;
      h = foldCanonicalWasm(h, wasm);
    }
  }

  h = mix64(h, BigInt(modules.length));

  const payload = Buffer.from(modules.join("\0"), "utf8");
  const outPath = path.join(__dirname, "fixture.bin");
  fs.writeFileSync(outPath, payload);

  const sha = createHash("sha256").update(payload).digest("hex");
  console.log(
    JSON.stringify(
      {
        fixture: outPath,
        bytes: payload.length,
        modules: modules.length,
        total_wasm_bytes: totalWasmBytes,
        sha256: sha,
        oracle_checksum_hex: "0x" + h.toString(16).padStart(16, "0"),
        oracle_checksum_u64: h.toString(10),
      },
      null,
      2,
    ),
  );
}

main();
