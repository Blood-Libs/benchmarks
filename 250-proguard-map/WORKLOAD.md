# 250-proguard-map Benchmark Workload (Android / R8 `mapping.txt` + 1,500 Stack Frame Retracing)

## Libraries Compared
- **Blood:** `proguard_map` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  1. Streams all records in `mapping.txt` via zero-allocation `scan_mapping_stats`
     (`ProguardRecordIter` + SIMD `std.bytes.find_byte`/`find_byte2` + zero-alloc
     `std.json.Cursor`, proven at `@budget(max_heap_allocs: 0)`).
  2. Constructs a zero-copy flat-arena `ProguardIndex` over the borrowed `map_bytes` slice
     (SipHash-1-3 open-addressing `u32` tables, contiguous flat `ClassEntry` / `MethodBucket` /
     `MemberEntry` arenas, Pass 2 forward-reference `sourceFile` & `synthesized` resolution).
  3. Remaps all `1,500` obfuscated stack frames via zero-allocation `ProguardIndex.remap_frame_iter`
     + `RemappedFrameIter.next` + `SourceFileView.fold_fnv64` (proven at
     `@budget(max_heap_allocs: 0)` across the entire 1,500-frame lookup and fold loop).
- **Rust:** `proguard` `5.10.5` (`getsentry/rust-proguard`, `BSD-3-Clause`, 5.61M+ downloads,
  `default-features = false`) —
  1. Streams `ProguardMapping::new(map_bytes).iter()` to count headers, R8 headers, classes,
     fields, methods, line-mapped methods, and errors.
  2. Constructs `ProguardMapper::new(mapping)` borrowing `map_bytes`.
  3. Remaps all `1,500` frames via `mapper.remap_frame(&StackFrame::new(cls, meth, line))` and
     folds every returned `StackFrame` into the identical FNV-1a 64-bit checksum.

## Fixture (`fixture.bin`)
Deterministic compact `"PGM1"` binary bundle (**287,970 bytes / 281.22 KiB**, SHA-256
`fce824f64c8f70dcb6b7b3ed274958890b93768537e592b5efa474fb9187a2e5`, verified 2× identical via
`gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (12 bytes):** `"PGM1"` magic + `map_len: u32 LE` (`257,510`) + `frame_count: u32 LE`
  (`1,500`).
- **Android / R8 `mapping.txt` payload (257,510 bytes / 251.47 KiB):**
  - **6 ProGuard headers** (`# compiler: R8`, `# compiler_version: 8.5.12`, `# min_api: 24`,
    `# common_typos_disable`, `# pg_map_id`, `# pg_map_hash`).
  - **101 Android R8 JSON headers** (`com.android.tools.r8.mapping`, `sourceFile`,
    `R8$$SyntheticClass`, class- and method-level `com.android.tools.r8.synthesized`).
  - **120 classes** across Java classes, Kotlin `*Kt` top-level classes, inner classes
    (`$Worker`), Compose `ComposableSingletons$*Kt` wrappers, and R8 synthetic lambdas
    (`$$ExternalSyntheticLambda*`).
  - **4,200 members:** `720` fields + `3,480` method mappings (`3,440` line-mapped, `40` bare
    no-line) covering direct line ranges, collapsed single-line ranges, minified-only ranges,
    multi-overload obfuscated buckets, and 2- and 3-level R8 inlining chains (including
    forward-referenced peer classes in the same mapping file).
  - **0 parse errors.**
- **1,500 obfuscated stack frames** (`u16 LE class_len`, UTF-8 class, `u16 LE method_len`,
  UTF-8 method, `u32 LE line`) expanding to **1,996 remapped frames**:
  - 35% direct line-range hits (exercising `orig_start + line - startline` offset arithmetic).
  - 35% 2- and 3-level R8 inlined hits (multi-frame expansion, foreign `sourceFile` lookup,
    inherited `.kt` synthesis, and `method_synthesized` propagation).
  - 10% bare no-line, minified-only, and synthetic (`R8$$SyntheticClass`) hits.
  - 5% mapped class/method with out-of-range line (0 frames emitted).
  - 15% unmapped Android/Java/Kotlin framework frames (0 frames emitted).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Fold the 7 record summary counts from `ProguardMapping.iter()` into `h` (starting from
   `FNV_OFFSET`): `headers`, `r8_headers`, `classes`, `fields`, `methods`,
   `line_mapped_methods`, `errors`.
2. For each of the `1,500` input frames in order:
   - For every remapped frame yielded by `remap_frame`:
     - `mix(class.len)`, `fold_bytes(class)`
     - `mix(method.len)`, `fold_bytes(method)`
     - `line`: `mix(1), mix(line)` if `Some` else `mix(0)`
     - `file`: `mix(1), mix(file.len), fold_bytes(file)` if `Some` else `mix(0)`
     - `parameters`: `mix(1), mix(params.len), fold_bytes(params)` if `Some` else `mix(0)`
     - `mix(method_synthesized ? 1 : 0)`
   - Fold the per-input `expanded` frame count into `h`.
3. Finally fold `frame_count` (`1,500`) and `total_expanded` (`1,996`) into `h` (flipping bit 0
   if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
287,970-byte `fixture.bin`) and the independent JS reference oracle matching `proguard 5.10.5`:
- Hex: `0x2c0efa07f4cd10ab`
- Dec: `3174749699421573291`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `proguard_map`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `proguard 5.10.5` (`default-features = false`):** optional `uuid` feature disabled;
  remaining dependencies (`serde 1.0`, `serde_json 1.0`, `thiserror 2.0`, `watto 0.3`) are
  100% pure in-memory Rust with zero OS/FS/clock/RNG syscalls -> compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
