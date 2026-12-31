# 128-gltf-glb Benchmark Workload (Khronos glTF 2.0 + GLB Parse, Validate & Binary Geometry Read)

## Libraries Compared
- **Blood:** `gltf_glb` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies — uses Blood
  stdlib `std.json.Pull` + `std.bytes` only) — `gltf_glb.parse_glb_document`,
  `gltf_glb.validate_with_bin`, `gltf_glb.open_vec3_cursor`, `gltf_glb.open_index_cursor`.
- **Rust:** `gltf` `1.4.1` (`gltf-rs/gltf`, `default-features = false, features = ["names", "utils"]`) —
  `gltf::Glb::from_slice` + `gltf::json::Root::from_slice` + `gltf::Document::from_json` (full
  validation with zero-copy borrowed BIN chunk) + `primitive.reader(...)` (`read_positions`,
  `read_indices().into_u32()`).

## Fixture (`fixture.bin`)
Deterministic `u32 BE` length-prefixed binary stream (**195,244 bytes**, SHA-256
`f71f6e8091b993d5bcbaa19c6929af2c8beaa346f4e0747d9b29a59707297b6c`) containing **6 complete
Binary glTF 2.0 (`.glb`) 3D scene files** (`195,220` B payload + `24` B framing).

Each `.glb` file contains:
- **16 nodes** arranged in a valid acyclic tree (roots `0` and `1`), mixing TRS (`translation`,
  `rotation`, `scale`) and 4×4 column-major `matrix` transforms.
- **6 multi-primitive meshes** (2 primitives each = **12 primitives per GLB**, 72 total) referencing
  `POSITION` (`VEC3` `f32`), `NORMAL` (`VEC3` `f32`), `TEXCOORD_0` (`VEC2` `f32`), and `INDICES`
  (`U16` and `U32`), including explicit `byteStride: 12` on Group C.
- **4 PBR metallic-roughness materials** (`baseColorFactor`, `metallicFactor`, `roughnessFactor`,
  `emissiveFactor`, `OPAQUE`/`MASK`/`BLEND`, `alphaCutoff`, `doubleSided`, `baseColorTexture`),
  plus 2 textures, 2 samplers, and 2 images.
- **2 cameras** (1 `perspective`, 1 `orthographic`), **1 skin** (4 joints + `MAT4` `inverseBindMatrices`),
  and **2 animations** covering all 3 glTF 2.0 interpolation modes (`LINEAR`, `STEP`, `CUBICSPLINE`)
  and `translation`/`rotation`/`scale` target paths.
- **18 bufferViews** and **18 accessors** backed by a real populated **BIN chunk** (`24,960` B per GLB)
  with exact IEEE-754 little-endian `f32` vertex positions (exact dyadic rationals `k/8`), normals,
  UVs, `U16`/`U32` triangle indices, inverse-bind matrices, and animation keyframes.

Per `one_call(fixture.bin)`: **6 GLBs**, **96 nodes**, **36 meshes / 72 primitives**, **24 PBR
materials**, **12 cameras**, **6 skins**, **12 animations**, **108 bufferViews**, **108 accessors**,
**16,128 `VEC3 f32` vertices** (`POSITION`), and **24,192 `U16`/`U32` indices** read directly from
the BIN chunks.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Iterate all 6 `u32 BE`-framed `.glb` files in `fixture.bin`.
2. Parse GLB header & chunks zero-copy, parse glTF 2.0 JSON document, and run full structural
   validation + BIN chunk length verification.
3. Fold section counts (`scenes`, `nodes`, `meshes`, `materials`, `cameras`, `skins`, `animations`,
   `bufferViews`, `accessors`), default scene and scene root nodes, all 16 node hierarchies and
   transforms (`Matrix` 16×`f32::to_bits` or `Decomposed` TRS 10×`f32::to_bits`), all 4 PBR
   materials, both cameras, skin joints/skeleton/IBM, and animation samplers/channels.
4. For every primitive of every mesh, fold `mode`, `material`, stream every `POSITION` vertex
   (`x/y/z` `f32::to_bits` + vertex count) and every index (`U16`/`U32` widened to `u32` + index
   count) directly from the BIN chunk into the running FNV-1a hash.
5. Verify exact end-of-stream consumption (`pos == data.len()`) and mix `glb_count` (`6`).

Independent JS oracle expected checksum (`one_call(fixture.bin)`):
- Hex: `0x86598d9a23753b31`
- Dec: `9680924567168957233`

Verified bit-for-bit identical in Blood BIR VM (`bench_kernel.one_call(fixture.bin) == 0x86598d9a23753b31`).

## WASM32 Compatibility
Both Blood `gltf_glb` (`caps: []`, `0 unsafe`) and Rust `gltf` `1.4.1`
(`default-features = false, features = ["names", "utils"]`, omitting the `import` feature that
pulls in `image`/`base64`/`urlencoding`, leaving only pure `gltf-json`, `serde`, `serde_json`,
and `byteorder`) target freestanding `wasm32-unknown-unknown` with **0 host imports**.
