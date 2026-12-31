# 155-ktx2-dds Benchmark Workload (Khronos KTX2 + Microsoft DDS / DX10 GPU Texture Containers)

## Libraries Compared
- **Blood:** `ktx2_dds` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `ktx2_dds.Ktx2View` (`LevelIter`, `DfdBlockIter`, `BasicDfdView`, `DfdSampleIter`,
  `KvdIter`, `sgd_bytes`) and `ktx2_dds.DdsView` (legacy D3D + DX10 extension headers, exact
  BC1–BC7/ASTC/uncompressed stride math, `layer_data` / `mip_data`) — **0 heap allocations** across
  the entire `one_call` on the real 240 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)`
  in the Blood BIR VM).
- **Rust:** `ktx2` `0.5.0` (`BVE-Reborn/ktx2`, Apache-2.0, `default-features = false`, `#![no_std]`
  + `alloc`, only `bitflags`) + `ddsfile` `0.6.0` (`cwfitzgerald/ddsfile`, MIT, `default-features = false`,
  in-memory `std::io::Read` over `&[u8]`) — `ktx2::Reader::new(blob)` (`header()`, `dfd_blocks()`,
  `key_value_data()`, `supercompression_global_data()`, `levels()`) and `ddsfile::Dds::read(&mut slice)`
  (`get_width()`, `get_height()`, `get_depth()`, `get_num_mipmap_levels()`, `get_num_array_layers()`,
  `get_dxgi_format()`, `get_d3d_format()`, `header10`, `get_data(layer)`).

## Fixture (`fixture.bin`)
Deterministic binary stream (**245,888 bytes / 240.13 KiB**, SHA-256
`c100270f3203f4065865b33dc5aa9c809cb7a54a74ed62ac9104d85b49aa8f24`) containing **12 real GPU
texture containers** framed as `(kind: u8 [0=KTX2, 1=DDS], len: u32_be, bytes[len])`:

### 6× Khronos KTX2 (`120,360` bytes / `117.54` KiB)
0. **2D `R8G8B8A8_UNORM` (`VkFormat=37`):** `64×64`, `5` mip levels (`64..4`), DFD v1.3 RGBSDA (4 samples), `5` KVD entries.
1. **2D `BC7_UNORM_BLOCK` (`VkFormat=145`):** `128×128`, `6` mip levels (`128..4`), DFD v1.3 BC7 (4×4 block, 16B/block), `4` KVD entries.
2. **2D `R16G16B16A16_SFLOAT` (`VkFormat=97`):** `44×44`, `4` mip levels (`44, 22, 11, 5`), DFD v1.3 BT.2020 linear float premultiplied alpha (4 samples), `5` KVD entries.
3. **Cubemap `BC3_SRGB_BLOCK` (`VkFormat=138`):** `48×48`, `6` faces × `3` mip levels (`48, 24, 12`), DFD v1.3 BC3 sRGB (2 samples), `5` KVD entries.
4. **Texture2DArray `R8G8B8A8_SRGB` (`VkFormat=43`):** `32×32`, `4` layers × `3` mip levels (`32, 16, 8`), DFD v1.3 RGBSDA sRGB (4 samples, linear alpha), `6` KVD entries.
5. **3D Volume `R8G8_UNORM` (`VkFormat=16`):** `32×32×6`, `3` mip levels, `supercompression_scheme = Zstandard (2)`, `128` B 8-byte-aligned SGD payload, `4` KVD entries.

### 6× Microsoft DDS / DX10 (`125,468` bytes / `122.53` KiB)
6. **Legacy D3D `DXT1` (`FourCC="DXT1"`):** `160×160`, `6` mip levels (`160..5`, 8B/4×4 block).
7. **Legacy D3D `DXT5` (`FourCC="DXT5"`):** `128×128`, `6` mip levels (`128..4`, 16B/4×4 block).
8. **Legacy D3D `RGBA8` (`A8B8G8R8` bitmasks):** `64×64`, `5` mip levels (`64..4`, 32 bpp, `R=0xff, G=0xff00, B=0xff0000, A=0xff000000`).
9. **DX10 `BC7_UNorm` (`dxgi=98`):** `128×128`, `6` mip levels, `Texture2D`, `AlphaMode::Straight`.
10. **DX10 `R16G16B16A16_Float` (`dxgi=10`):** `44×44`, `4` mip levels (`44, 22, 11, 5`), `Texture2D`, `AlphaMode::PreMultiplied`.
11. **DX10 `Texture2DArray` `R8G8B8A8_UNorm_sRGB` (`dxgi=29`):** `32×32`, `4` array layers × `3` mip levels (`32, 16, 8`), `Texture2D`, `AlphaMode::Opaque`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(kind, len, blob)` record in `fixture.bin`:
1. Fold `kind`, `len`.
2. **If `kind == 0` (KTX2):**
   - Fold header fields: `vk_format`, `type_size`, `pixel_width`, `pixel_height`, `pixel_depth`,
     `layer_count`, `face_count`, `level_count`, `supercompression_scheme`.
   - Stream all DFD blocks: for `Basic` blocks fold tag `1`, `color_model`, `color_primaries`,
     `transfer_function`, `flags`, `texel_block_dims[0..4]` (decoded `1..=255`), `bytes_planes[0..8]`,
     every `DfdSample` (`bit_offset`, `bit_length`, `channel_type`, `qualifiers`,
     `sample_positions[0..4]`, `lower`, `upper`), and `sample_count`; then fold `dfd_block_count`.
   - Stream all KVD pairs folding `key.len()`, `key`, `value.len()`, `value`, then `kvd_count`.
   - Fold `sgd.len()` and `sgd` bytes.
   - Stream all mip levels folding `uncompressed_byte_length`, `data.len()`, `data` bytes, then `level_count_seen`.
3. **If `kind == 1` (DDS):**
   - Fold `width`, `height`, `depth`, `mip_map_count`, `num_array_layers`, `dxgi_format_raw` (`0` if `None`),
     `has_d3d_format` (`1` or `0`).
   - If DX10 header present: fold `1`, `dxgi_format`, `resource_dimension`, `misc_flag`, `array_size`, `alpha_mode`.
     Else: fold `0`, `fourcc` (`0` if absent), `rgb_bit_count` (`0` if absent).
   - For each `layer` in `0..num_array_layers`: retrieve `layer_data` / `get_data(layer)`, fold `len` and every byte.
4. At EOF verify `total > 0` and fold `ktx2_count` (`6`), `dds_count` (`6`), `total` (`12`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0xe28e5f24a8756465`
- Dec: `16325090310314353765`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `ktx2_dds`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `ktx2 0.5.0` + `ddsfile 0.6.0`:** `ktx2 0.5.0` is `#![no_std]` (`default-features = false`,
  depending only on `bitflags`), and `ddsfile 0.6.0` uses only in-memory `std::io::Read` over `&[u8]`
  (`bitflags`, `byteorder`, `enum-primitive-derive`, `num-traits`) with no OS/filesystem/clock/RNG
  calls — both compile together to freestanding `wasm32-unknown-unknown` with **0 host imports**.
