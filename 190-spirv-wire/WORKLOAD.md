# 190-spirv-wire Benchmark Workload (Khronos SPIR-V 1.5 Binary Shader IR)

## Libraries Compared
- **Blood:** `spirv_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `spirv_wire.SpirvModuleView`, `InstIter`, `InstView`, O(1) 404-byte opcode
  metadata lookup (`OpcodeInfo`), and `OperandCursor` — **0 heap allocations** across the entire
  `one_call` on the real 245.33 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the
  Blood BIR VM).
- **Rust:** `rspirv` `0.13.0+sdk-1.4.341.0` (`gfx-rs/rspirv`, Apache-2.0, `default-features = false`,
  depending only on `spirv 0.4.0` + `rustc-hash 1.1.0` + `bitflags 2.0`) — `rspirv::dr::load_bytes(blob)`
  parsing each binary SPIR-V module into `rspirv::dr::Module` (`header`, `all_inst_iter()`,
  `Operand::assemble_into`).

## Fixture (`fixture.bin`)
Deterministic length-prefixed binary stream (**251,220 bytes / 245.33 KiB**, SHA-256
`b3446e52351b3da237404c86ef08560796accf8ea3a4302bab09c756e48804d3`) containing **16 real Khronos
SPIR-V 1.5 shader modules** framed as `(len: u32_be, spirv_bytes[len])`, all strictly compliant
with SPIR-V §2.4 canonical logical layout (`magic = 0x07230203`, `version = 1.5`,
`generator = 0x000F0000` [`rspirv`], `schema = 0`):

### 4× Vertex Shaders (`69,560` bytes)
0. `vs_pbr_skinned` (`16,636` B, `4,159` words, `bound = 761`): 4-bone skinned PBR vertex transform + helper function + conditional branch/phi.
1. `vs_instanced_foliage` (`17,852` B, `4,463` words, `bound = 817`): instanced wind-sway foliage vertex shader (`BuiltIn InstanceIndex`, `GLSL.std.450` `Sin`/`Cos`).
2. `vs_shadow_cascade` (`16,052` B, `4,013` words, `bound = 733`): cascaded shadow-map transform + selection merge.
3. `vs_terrain_tess` (`19,020` B, `4,755` words, `bound = 873`): heightfield terrain displacement vertex shader.

### 6× Fragment PBR / Lighting / Post-Processing Shaders (`107,316` bytes)
4. `fs_pbr_metallic_roughness` (`17,292` B, `4,323` words, `bound = 812`): Cook-Torrance GGX PBR (NDF, Smith Geometry, Schlick Fresnel, ACES tonemap, `OpImageSampleImplicitLod`, `OriginUpperLeft`).
5. `fs_pbr_clearcoat_ibl` (`18,504` B, `4,626` words, `bound = 871`): clearcoat + IBL split-sum BRDF fragment shader.
6. `fs_deferred_lighting` (`19,728` B, `4,932` words, `bound = 930`): deferred multi-light accumulation pass.
7. `fs_volumetric_fog` (`17,268` B, `4,317` words, `bound = 812`): volumetric scattering lighting pass.
8. `fs_ssao_kernel` (`18,480` B, `4,620` words, `bound = 871`): SSAO hemisphere kernel evaluation.
9. `fs_post_bloom_aces` (`16,044` B, `4,011` words, `bound = 753`): bloom + ACES Filmic tonemap + gamma encode.

### 6× Compute Shaders (`74,280` bytes)
10. `cs_matmul_tiled` (`12,284` B, `3,071` words, `bound = 566`): tiled `16×16` SGEMM (`LocalSize 16 16 1`, `SPV_KHR_storage_buffer_storage_class`, `StorageBuffer` `RuntimeArray`, `Workgroup` tile, `OpLoopMerge`, `OpControlBarrier`, `GLSL.std.450` `Fma`).
11. `cs_fft_radix2` (`12,832` B, `3,208` words, `bound = 592`): radix-2 complex FFT butterfly kernel (`LocalSize 64 1 1`).
12. `cs_parallel_reduction` (`11,752` B, `2,938` words, `bound = 540`): workgroup parallel tree reduction (`LocalSize 256 1 1`).
13. `cs_prefix_scan` (`12,284` B, `3,071` words, `bound = 566`): Blelloch prefix-sum scan (`LocalSize 128 1 1`).
14. `cs_bvh_ray_aabb` (`12,836` B, `3,209` words, `bound = 592`): BVH ray-AABB slab traversal (`LocalSize 64 1 1`, `FMin`/`FMax`/`OpSelect`).
15. `cs_nbody_gravity` (`12,292` B, `3,073` words, `bound = 566`): N-body gravitational force kernel (`LocalSize 128 1 1`, `InverseSqrt`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(blen: u32_be, blob[blen])` module in `fixture.bin`:
1. Parse module (`spirv_wire.SpirvModuleView.parse(blob)` in Blood; `rspirv::dr::load_bytes(blob)` in Rust).
2. Fold `blob.len()`, `version`, `generator`, `bound`, `schema`.
3. Stream every instruction in canonical module order (`view.instructions()` vs `module.all_inst_iter()`):
   - Fold `opcode`, `result_type.unwrap_or(0)`, `result_id.unwrap_or(0)`, `operand_words.len()`, and every operand `u32` word.
4. Fold `inst_count` for the module.
5. At EOF verify `mod_count > 0` and fold `mod_count` (`16`) and `total_insts`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x38d8405b1e6c37f7`
- Dec: `4096094621190076407`

## Parity & WASM32 Compatibility Notes (`0` Host Imports)
- **Header `generator` note:** `rspirv::binary::Parser::parse_header` ignores word 2 of the input
  binary and initializes `ModuleHeader::generator` to `0x000F_0000` (`rspirv`). Setting
  `generator = 0x000F_0000` in `fixture.bin` keeps Blood (which preserves the exact input word)
  and `rspirv` bit-for-bit identical.
- **Endianness note:** `rspirv` rejects Big-Endian SPIR-V with `State::EndiannessUnsupported`, so
  `fixture.bin` uses standard Little-Endian SPIR-V; `spirv_wire` additionally supports automatic
  Big-Endian decoding (`Endianness.Big`), covered in the library's unit and property test suites.
- **Blood `spirv_wire`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `rspirv 0.13.0+sdk-1.4.341.0`:** Pure Rust (`spirv 0.4.0` `#![no_std]`, `rustc-hash 1.1.0`
  `#![no_std]`, `bitflags 2.0` `#![no_std]`); `rspirv::dr::load_bytes` uses only in-memory `Vec`,
  `String`, `Box`, and `std::collections::HashMap` (which uses a deterministic constant seed on
  `wasm32-unknown-unknown` with no `getrandom` or OS imports) — compiles to freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
