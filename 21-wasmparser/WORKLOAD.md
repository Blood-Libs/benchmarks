# Workload — `21-wasmparser` (`wasmparser` Blood vs `bytecodealliance/wasm-tools` `wasmparser`)

## What It Measures
Full WebAssembly 2.0 binary parsing, section decoding, polymorphic operand-stack validation, and operator counting over a deterministic corpus of **24 valid WebAssembly 2.0 binary modules** (`215,277` bytes, `735` defined functions, `102,036` decoded instructions including each function body's closing `End` opcode).

### Fixture Format (`fixture.bin`)
Generated deterministically by `gen_fixture.mjs` (Mulberry32 PRNG, no randomness/timestamps/external files) and verified against V8's official `WebAssembly.validate(modBytes)` on every module:
- Framed as 24 consecutive records `[u32_le_len][wasm_bytes]`.
- Each module contains canonical WebAssembly 2.0 sections:
  - **Custom** (`bench.manifest`, `bench.metadata`), **Type** (13–17 signatures including multi-value), **Import** (functions + immutable globals), **Function** (27–35 defined functions), **Table** (`funcref` + optional `externref`), **Memory** (linear memory), **Global** (mutable/immutable `i32`/`i64`/`f32`/`f64`/`funcref`, including `global.get` initializers), **Export** (memory, table, global, and 11–15 named functions), **Start** (on even modules), **Element** (active, declarative, and passive segments), **DataCount** (`id = 12`), **Code**, and **Data** (active + passive segments).
- Function bodies span 10 non-trivial stack-valid archetypes exercising `i32`/`i64`/`f32`/`f64` ALU & comparisons, `local.get`/`set`/`tee`, `global.get`/`set`, nested `block`/`loop`/`if`/`else`/`br`/`br_if`/`br_table`/`return`/`unreachable`, `call`/`call_indirect`, linear memory loads/stores, `memory.size`/`grow`, bulk memory (`memory.fill`/`copy`/`init`), reference types (`table.get`/`set`/`size`, `ref.null`/`is_null`/`func`, typed `select`), multi-value blocks/returns, sign-extension (`0xC0..0xC4`), and non-trapping saturating float-to-int conversions (`0xFC 0..7`).

### Per-Call Work & Checksum Parity
For each of the 24 framed modules, both Blood (`wasmparser.Validator.new().validate(mod_bytes)` with `WasmFeatures.wasm2()`) and Rust (`Parser::new(0)` + `Validator::new_with_features(WasmFeatures::WASM2)` + per-function `FuncValidator` operator visitor loop) parse and fully validate the module, then fold into 64-bit FNV-1a (`P = 0x0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`):
1. `types`, `imports`, `functions` (defined), `tables` (defined), `memories` (defined), `globals` (defined), `exports` counts.
2. For each export in section order: UTF-8 byte length + UTF-8 bytes of `export.name`.
3. `elements`, `datas`, `custom_sections` counts, and `total_ops` (total decoded operators across all function bodies, **including** each body's trailing `End` opcode — matching both Blood's `body.operators.len()` and Rust's `BinaryReader::visit_operator` / `OperatorsReader`).
4. Finally mixes total module count (`24`).

Full fixture checksum (`seed = 0, iters = 1`): `12759041627981841193` (`0xb11138c2a6478329`).

## Freestanding WASM32 Notes
- **Blood (`wasmparser`):** `caps: []`, `0 unsafe`, zero external dependencies — compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust (`wasmparser`):** configured with `default-features = false, features = ["validate", "features", "std"]`, disabling `hash-collections` (uses `alloc::collections::BTreeMap`/`BTreeSet` with no hash randomization), `component-model`, `serde`, and `simd` (only unconditional dep is `bitflags`, pure `no_std`). Compiles cleanly to both `x86_64-unknown-linux-gnu` and freestanding `wasm32-unknown-unknown` with **0 host imports**.
