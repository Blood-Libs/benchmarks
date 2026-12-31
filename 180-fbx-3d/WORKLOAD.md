# 180-fbx-3d Benchmark Workload (Autodesk FBX Binary v7.4 & v7.5 3D Scene Trees)

## Libraries Compared
- **Blood:** `fbx_3d` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  streaming pull-parser `fbx_3d.FbxEventIter` (fixed 64-frame inline stack, `@derive(Copy)`),
  `fbx_3d.PropIter` covering all 13 official FBX property types (`C`, `Y`, `I`, `L`, `F`, `D`,
  `b`, `i`, `l`, `f`, `d`, `S`, `R`), direct zero-copy slicing on raw arrays (`encoding = 0`),
  and reusable-scratch RFC 1950 zlib decompression (`decode_array_bytes_into` via
  `std.compress.deflate.InflateScratch` + reused `Vec<u8>` buffer) with canonical footer verification.
- **Rust:** `fbxcel` `0.9.0` (`lo48576/fbxcel`, `MIT OR Apache-2.0`, `default-features = false`) —
  `fbxcel::pull_parser::any::AnyParser::from_seekable_reader(Cursor::new(blob))` (`AnyParser::V7400`
  supporting both 32-bit v7.4 and 64-bit v7.5+ node headers) with a custom streaming
  `LoadAttribute` visitor (`FnvLoader` via `load_next_buffered`) that folds every scalar, string,
  binary blob, and every element of raw and `libflate`-inflated zlib arrays directly into FNV-1a
  without allocating per-array `Vec`s.

## Fixture (`fixture.bin`)
Deterministic length-prefixed binary stream (**224,104 bytes / 218.85 KiB**, SHA-256
`6fd9c044330010b86590aadb5455259ed471cd53b1fbe5d567b109c27a708b51`) containing **2 realistic
Autodesk FBX Binary 3D scenes** framed as `(len: u32_be, bytes[len])`:

- **Scene 0 — FBX Binary v7.4 (`7400`, 32-bit offsets, 13B null records):** `109,104` bytes (`106.55 KiB`)
- **Scene 1 — FBX Binary v7.5 (`7500`, 64-bit offsets, 25B null records):** `114,992` bytes (`112.30 KiB`)

Each scene includes:
- `FBXHeaderExtension` (`FBXHeaderVersion`, `FBXVersion`, `EncryptionType` `Y`, `CreationTimeStamp`, `Creator`)
- `GlobalSettings` (`Properties70` / `P`)
- `Objects`:
  - **8 parametric `Geometry` meshes** (`13..15 × 12..14` quad surfaces) with large `Vertices` (`d` `f64`),
    `PolygonVertexIndex` (`i` `i32`), `LayerElementNormal/Normals` (`d` `f64`), `LayerElementUV/UV` (`d` `f64`),
    `UVIndex` (`i` `i32`), plus `CustomMeshMetadata` (`C`, `Y`, `F`, `D`, `R`, `VertexMask` `b`,
    `SkinWeights` `f`, `BoneIds` `l`, and `EmptyMarker`), mixing **RFC 1950 zlib-compressed (`encoding = 1`)**
    and **raw little-endian (`encoding = 0`)** arrays.
  - **8 `Model` nodes** (with `Properties70` transforms, `Shading`, `Culling`) and **4 `Material` nodes**.
- `Connections` (`24` `C` links mixing `"OO"` and `"OP"` connections) and canonical 16-byte aligned
  Autodesk FBX footer (`unknown1`, alignment padding, `unknown2`, version echo, 120 zeroes, `unknown3`).

Total workload traversed per `one_call`: **2 scenes**, **618 nodes**, **1,174 properties**,
**81,381 array elements** (raw + zlib-inflated).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_PRIME = 0x0100000001b3`, `FNV_OFFSET = 0xcbf29ce484222325`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(blen: u32_be, blob)` scene in `fixture.bin`:
1. Fold `blen`, then header `(major, minor)`.
2. Stream all pull-parser events:
   - `StartNode`: fold tag `1`, `name.len()`, `name` bytes; increment `node_count`.
     Stream all node properties in order (`prop_count += 1`):
     - `Bool` (`0x43`): fold `0x43`, `1` or `0`.
     - `I16` (`0x59`): fold `0x59`, `v as u16 as u64`.
     - `I32` (`0x49`): fold `0x49`, `v as u32 as u64`.
     - `I64` (`0x4c`): fold `0x4c`, `v as u64`.
     - `F32` (`0x46`): fold `0x46`, `v.to_bits() as u64`.
     - `F64` (`0x44`): fold `0x44`, `v.to_bits()`.
     - `String` (`0x53`): validate UTF-8, fold `0x53`, `len`, UTF-8 bytes.
     - `Binary` (`0x52`): fold `0x52`, `len`, raw bytes.
     - `ArrBool` (`0x62`), `ArrI32` (`0x69`), `ArrI64` (`0x6c`), `ArrF32` (`0x66`), `ArrF64` (`0x64`):
       fold tag, `len`, then every decoded element (raw or zlib-inflated) as `0/1`, `u32 as u64`, `u64`,
       `f32::to_bits() as u64`, or `f64::to_bits()` respectively (`elem_count += 1` per element).
   - `EndNode`: fold tag `2`.
   - `EndFbx`: require valid canonical footer; fold tag `3`, `footer_major`, `footer_minor`,
     `footer.padding_len`, and all 16 bytes of `footer.unknown3`.
3. Fold `node_count`, `prop_count`, `elem_count`.
4. At EOF verify `scene_count > 0` and fold `scene_count`.

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x07255470df64f860`
- Dec: `514910576164796512`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `fbx_3d`:** `caps: []`, `0 unsafe`, zero external dependencies (uses pure Blood
  `std.compress.deflate`) — compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `fbxcel 0.9.0`:** with `default-features = false`, `fbxcel 0.9.0` enables the full v7400/v7500+
  `pull_parser` and depends solely on pure-Rust `libflate 1.x` (`adler32`, `crc32fast`, `libflate_lz77`,
  `rle-decode-fast`) and `log 0.4` over in-memory `std::io::Cursor<&[u8]>` — zero C/FFI, zero
  filesystem/clock/RNG syscalls, compiling freestanding to `wasm32-unknown-unknown` with **0 host imports**.
