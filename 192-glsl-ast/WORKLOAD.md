# 192-glsl-ast — Benchmark Workload (GLSL 4.50 / 4.60 Full AST Parsing Suite)

## Libraries Compared
- **Blood:** `glsl_ast` `v0.1.0` (`caps: []`, `0 unsafe`, `0 extern service`, zero external dependencies) —
  zero-allocation `@derive(Copy)` streaming lexer (`GlslTokenIter`, proven `@budget(max_heap_allocs: 0)`),
  preprocessor directive parser, and recursive-descent + 15-level Pratt parser producing a flat-arena
  typed GLSL 4.50/4.60 AST (`glsl_ast.parse_translation_unit`) with zero per-node `String`/`Box`/`Vec`
  allocations.
- **Rust:** `glsl` `7.0.0` (`phaazon/glsl`, BSD-3-Clause, `default-features = false`, pure-Rust `nom 7`) —
  `glsl::syntax::TranslationUnit::parse(src)`.

## Fixture (`fixture.bin`)
Generated deterministically by `gen_fixture.mjs` (zero `Math.random()`, zero wall-clock reads):
- **24 complete GLSL 4.50 shaders** (6 realistic shader families × 4 parameterized variants), framed as
  length-prefixed `(len: u32_le, utf8_bytes[len])` records.
- **Size:** `178,860` bytes (`174.67 KiB`; `178,764` UTF-8 shader source bytes + `96` bytes framing).
- **SHA-256:** `f8ca2751b0842e32d89b89723c137af71b3780421da6f19951fdfe9e2ab48784` (verified 2× identical).
- **Families covered:**
  1. **Skinned PBR / Instanced Vertex Shaders (4 variants, ~6.9 KiB each):** `#version 450 core`,
     `#extension`, object-like and function-like `#define`, nested `struct`s, `layout(std140)` UBO,
     `layout(std430)` readonly SSBOs, vertex attributes `location = 0..7`, `out` interface block with
     `flat uint`, `invariant gl_Position;`, quaternion/skinning/morph/wind helpers, `for` loops, swizzles.
  2. **Fragment PBR / GGX + Clearcoat + Shadow Cascade + IBL Shaders (4 variants, ~9.9 KiB each):**
     `#ifdef`/`#else`/`#endif`, `precision highp float;`, `sampler2D`/`samplerCube`/`sampler2DArrayShadow`,
     GGX NDF, Smith geometry, Schlick Fresnel, clearcoat lobe, PCF shadow cascades, ACES filmic tonemap,
     `switch`/`case`/`default`, `discard`, `for`, `if`/`else if`/`else`.
  3. **Raymarching SDF + Volumetric Fog + Soft Shadows Shaders (4 variants, ~8.3 KiB each):**
     `sdSphere`/`sdBox`/`sdTorus`/`sdCapsule`/`sdOctahedron`, smooth union/subtraction, FBM noise,
     tetrahedral normal estimation, penumbra soft shadows (`while`), ambient occlusion, volumetric fog,
     ternary `?:` and dense vector math.
  4. **Post-Processing Bloom / SSAO / Temporal AA / Tonemap Shaders (4 variants, ~7.3 KiB each):**
     13-tap Karis-weighted downsample, 9-tap tent upsample with `float[9](...)` / `vec2[9](...)` array
     constructors, hemisphere SSAO, YCoCg neighborhood-clamped TAA, `switch`, `for`, swizzles.
  5. **Compute Prefix-Sum / Bitonic Sort / Parallel Reduction Shaders (4 variants, ~5.9 KiB each):**
     `layout(local_size_x = ..., local_size_y = 1, local_size_z = 1) in;`, `coherent restrict buffer`,
     `writeonly buffer`, `shared` arrays, Blelloch up/down sweep, bitonic sort, radix histogram,
     tree reduction (`do { ... } while (...)`), `while`, `for`, `switch`, shifts/bitops, `barrier()`.
  6. **Compute FFT / N-Body Particle Simulation Shaders (4 variants, ~6.4 KiB each):**
     `layout(local_size_x = ..., local_size_y = ..., local_size_z = 1) in;`, `struct Complex`,
     `struct Particle`, `image2D`, `atomic_uint`, double-precision `6.283185307179586lf` twiddle factors,
     Cooley-Tukey butterfly step, N-body tile gravity + attractor forces + bounds collision, `while`, `for`.

## Work in `one_call(data)` & Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(len: u32_le, chunk[len])` record in `fixture.bin`:
1. Reject `data.len() < 4`, truncated/zero-length chunks, invalid UTF-8, or any parse error.
2. Parse the shader into a full typed AST via `glsl_ast.parse_translation_unit(chunk)` (Blood) /
   `glsl::syntax::TranslationUnit::parse(src)` (Rust).
3. Fold `chunk_len` and recursively fold the entire `TranslationUnit` starting from `h = FNV_OFFSET`:
   - Every `ExternalDeclaration` (tag `1` = `Preprocessor` [all 15 variants], `2` = `FunctionDefinition`,
     `3` = `Declaration` [all 5 variants: `FunctionPrototype`, `InitDeclaratorList`, `Precision`, `Block`,
     `Global`]).
   - Every `TypeQualifier`, `LayoutQualifier`, `TypeSpecifier` (all 113 `BuiltinType` tags `1..=113`,
     `Struct`, `TypeName`), `ArraySpecifier`, `StructFieldSpecifier`, `FunctionParameterDeclaration`,
     and `Initializer`.
   - Every `Statement` recursively (`Compound`, `Declaration`, `Expression`, `Selection`, `Switch`,
     `CaseLabel`, `While`, `DoWhile`, `For`, `Jump`).
   - Every `Expr` recursively (all 16 variants including exact `i32` bit pattern, `u32`, `bool`,
     IEEE-754 `f32::to_bits()`, IEEE-754 `f64::to_bits()`, unary/binary/assignment operator tags,
     identifiers, swizzles, array brackets, and function/constructor call arguments).
4. At EOF require `shader_count > 0`, fold `shader_count` (`24`), and guard against `REJECTED`.

Independent JS GLSL 4.50 oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)` and
`run_kernel(fixture.bin, 0, 1)`):
- Hex: **`0xdf809a18ba0b0fbc`**
- Dec: **`16105041698468073404`**

All 24 shaders also verified lossless `parse -> format_translation_unit -> parse -> format_translation_unit`
idempotence in the Blood BIR VM.

## Parity & WASM32 Freestanding Notes (`glsl 7.0.0`)
- **Blood `glsl_ast`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports** (verified by `check-bench-blood.sh`).
- **Rust `glsl 7.0.0`:** Configured with `default-features = false` (omitting optional `shaderc` C++
  bindings), depending exclusively on pure-Rust `nom = { version = "7", default-features = false,
  features = ["std"] }` with zero OS, filesystem, clock, or RNG calls — compiles cleanly to freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
- **Documented `glsl 7.0.0` grammar quirks respected by `fixture.bin`:**
  1. `glsl 7.0.0` only accepts `#...` preprocessor directives at top-level (`ExternalDeclaration`).
  2. `glsl 7.0.0`'s `global_declaration` (`layout(...) in;`) leaves the trailing `;` to be consumed by
     the following `external_declaration`, so `fixture.bin` always places declarations/functions after
     `layout(local_size_x = ...) in;`.
  3. `glsl 7.0.0`'s `and_expr`/`exclusive_or_expr`/`inclusive_or_expr` recurse right-associatively on
     unparenthesized 3-way `&`/`^`/`|`; `glsl_ast` implements standard GLSL 4.50 left-associativity and
     `fixture.bin` parenthesizes compound bitwise expressions for exact tree parity.
  4. `glsl 7.0.0`'s `floating_middle` rejects `0eN` without a decimal point; `fixture.bin` uses standard
     `0.0` / `1eN` float spellings.
