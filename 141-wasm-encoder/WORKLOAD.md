# Workload — `141-wasm-encoder` (`wasm_encoder` vs Bytecode Alliance `wasm-encoder` 0.264.0)

## What It Measures

End-to-end **WebAssembly 2.0 binary module encoding** from a compact deterministic binary IR (`fixture.bin`) into **12 complete, spec-valid WebAssembly 2.0 `.wasm` modules** (240 functions total, 78,676 Wasm 2.0 instructions, **209,638 bytes** of emitted `.wasm` bytecode per `one_call`).

Every single one of the 12 emitted `.wasm` binaries passes V8 `WebAssembly.validate()` and exercises the full WebAssembly 2.0 binary encoding surface:
- **All Core Sections:** `TypeSection` (8 signatures/module incl. multi-value, floats, SIMD), `ImportSection` (functions + immutable global), `FunctionSection` (240 defined functions), `TableSection` (`funcref` + `externref`), `MemorySection`, `GlobalSection` (`i32`, `i64`, `f32`, `f64`, `v128`, `global.get` `ConstExpr`), `ExportSection`, `StartSection`, `ElementSection` (Active MVP, Passive, Declared), `DataCountSection`, `CodeSection`, `DataSection` (Active + Passive), Custom `NameSection` (module, functions, indirect locals, tables, memories, globals, data), and Custom `ProducersSection`.
- **Automatic Local Run-Length Compression:** `Function::new_with_locals_types` over 10-element mixed-type local arrays (`[I32×3, I64×2, F64×2, V128×2, FuncRef]`) on every compute function.
- **Full Wasm 2.0 Instruction Mix (78,676 instructions):**
  - Control flow: nested `block`, `loop`, `if`/`else`, `br`, `br_if`, `br_table`, direct `call`, `call_indirect`
  - Numeric: `i32`/`i64`/`f64` arithmetic, shifts/rotates, sign-extension (`0xC0..=0xC4`), saturating float-to-int truncations (`0xFC 0x02/03/06/07`)
  - Memory & Bulk Memory: `i32`/`i64`/`f64` loads & stores (`8`/`16`-bit signed/unsigned) with `MemArg`, `memory.copy`, `memory.fill`, `memory.init`
  - Reference & Table: `typed_select`, `ref.func`, `ref.is_null`, `table.size`
  - SIMD 128-bit (`0xFD`): `v128.const`, `v128.load`/`v128.store`, `i32x4.splat/add/sub/mul/extract_lane`, `f32x4.add/mul`, `v128.and/or/xor/not`, `i8x16.swizzle`, `i8x16.shuffle` (exercising both 1-byte and 2-byte ULEB128 SIMD opcodes)

## Fixture Determinism

- Generator: `node _bench/141-wasm-encoder/gen_fixture.mjs`
- Size: **78,808 bytes** (`76.96 KiB`)
- SHA-256: `32bdcc9a01a65a22afe46a9298592ba384c42fd8afcb8841cc880fad1a4b0ca8`
- Emitted `.wasm` bytecode per call: **209,638 bytes** across 12 V8-validated modules

## Checksum Formula (Bit-for-Bit Binary Parity Proof)

The FNV-1a 64-bit checksum folds **every single emitted `.wasm` byte** of all 12 modules:

```text
h = 0xcbf29ce484222325
total_wasm_bytes = 0
for each module in 0..12:
    wasm = encode_module(module)
    h = mix(h, wasm.len() as u64)
    h = fold_bytes(h, wasm)
    total_wasm_bytes += wasm.len() as u64
h = mix(h, total_wasm_bytes)
h = mix(h, 12)
return h
```

- **Oracle (`gen_fixture.mjs`, V8-validated) & Blood BIR VM checksum (`seed=0, iters=1`):**
  `16091787185741701918` (`0xdf51832fff51231e`)
- Any 1-bit difference in any of the 209,638 generated `.wasm` bytes between Blood `wasm_encoder` and Rust `wasm-encoder 0.264.0` immediately fails the harness checksum gate.

## Rust Freestanding `wasm32-unknown-unknown` Notes

`wasm-encoder = { version = "0.264.0", default-features = false }` is `#![no_std]` + `alloc` with a single dependency (`leb128fmt 0.1.0`), producing `0` host imports on freestanding `wasm32-unknown-unknown`. Both Blood and Rust run full native x86_64 and freestanding WASM duels.
