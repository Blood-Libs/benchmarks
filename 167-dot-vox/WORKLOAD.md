# 167-dot-vox Benchmark Workload (MagicaVoxel `.vox` v150 / v200 3D Voxel Codec)

## Libraries Compared
- **Blood:** `dot_vox` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `dot_vox.VoxView` (`VoxChunkIter`, `VoxelIter`, `DictIter`, `PaletteView`,
  `IndexMapView`, `TransformNodeView`, `FrameIter`, `GroupNodeView`, `ChildIdIter`,
  `ShapeNodeView`, `ShapeModelIter`, `LayerView`, `MaterialView`) — **0 heap allocations**
  across the entire `one_call` on the real 262.35 KiB `fixture.bin` (proven by
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `dot_vox` `5.2.0` (`dust-engine/dot_vox`, MIT, `default-features = false` — disables
  `ahash` / `getrandom` so freestanding `wasm32-unknown-unknown` links with **0 host imports**,
  using `std::collections::HashMap`, `lazy_static`, `log`, and `nom` `8` with `alloc` + `memchr`) —
  `dot_vox::load_bytes(blob)` (`version`, `models`, `palette`, `index_map`, `scenes`, `layers`,
  `materials`, `Frame::position`, `Frame::orientation`, `Rotation::to_cols_array_2d`, `Layer::hidden`,
  `Layer::color`).

## Fixture (`fixture.bin`)
Deterministic binary stream (**268,642 bytes / 262.35 KiB**, SHA-256
`92ee26571e217c9ec218222a2345ba2a08a3f95a3455a570e87f7ee4f822b44e`) containing **12 realistic
MagicaVoxel `.vox` scenes** framed as `(len: u32_be, vox_bytes[len])`, totaling **40 models**,
**50,000 voxels**, **152 scene graph nodes** (`nTRN`/`nGRP`/`nSHP` with multi-frame `_t`/`_r`/`_f`
animations exercising all 48 signed permutation matrices), **95 layers** (`LAYR`), and **226 PBR
materials** (`MATL`):

| # | Scene | Version | Size (B) | Models | Voxels | Nodes | Layers | MATL | Palette | IMAP | v200 Extras |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|---|---|
| 0 | `castle_tower` | 150 | 19,048 | 3 | 3,800 | 12 | 6 | 14 | default | default | — |
| 1 | `pine_forest` | 150 | 22,661 | 4 | 4,200 | 14 | 8 | 18 | custom | default | — |
| 2 | `racing_car` | 150 | 22,385 | 3 | 4,100 | 12 | 6 | 20 | custom | custom | — |
| 3 | `terrain_island` | 150 | 22,320 | 2 | 4,500 | 10 | 5 | 12 | custom | default | — |
| 4 | `mech_robot` | 150 | 20,934 | 4 | 3,900 | 14 | 8 | 22 | default | default | — |
| 5 | `stone_bridge` | 150 | 22,357 | 3 | 4,300 | 12 | 6 | 16 | custom | default | — |
| 6 | `crystal_cavern` | 200 | 24,751 | 4 | 4,400 | 14 | 10 | 24 | custom | default | `rOBJ`, `rCAM`, `NOTE` |
| 7 | `starship_hull` | 200 | 23,787 | 3 | 4,200 | 12 | 8 | 24 | custom | custom | `rOBJ`, `rCAM`, `NOTE` |
| 8 | `dungeon_room` | 200 | 21,479 | 4 | 4,100 | 14 | 8 | 18 | default | default | `rOBJ`, `rCAM`, `NOTE` |
| 9 | `city_block` | 200 | 24,401 | 3 | 4,500 | 12 | 12 | 20 | custom | default | `rOBJ`, `rCAM`, `NOTE` |
| 10 | `pagoda_temple` | 200 | 21,585 | 4 | 4,000 | 14 | 8 | 16 | custom | default | — |
| 11 | `sky_archipelago` | 200 | 22,886 | 3 | 4,000 | 12 | 10 | 22 | custom | custom | `rOBJ`, `rCAM`, `NOTE` |

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

Order-independent `fold_dict(h, dict)` hashes each `(key, value)` pair to `eh` (folding
`key.len`, `key`, `val.len`, `val` from `FNV_OFFSET`), accumulates `(count, xor_acc, sum_acc)`
commutatively, and mixes `(count, xor_acc, sum_acc)` into `h` — guaranteeing **100% bit-identical**
digests between Rust's unordered `HashMap` (`dot_vox::Dict`) and Blood's wire-order zero-alloc
`DictIter` with zero allocations.

For each `(blen: u32_be, blob)` record in `fixture.bin`:
1. Fold `blen`.
2. Parse the `.vox` scene and fold into per-section accumulators (`h_models`, `h_scenes`, `h_layers`,
   `h_materials`, each seeded at `FNV_OFFSET`):
   - **Models:** `size.x`, `size.y`, `size.z`, `voxels.len`, and each voxel packed as
     `x | (y << 8) | (z << 16) | (i << 24)` (`i` is 0-based `wire_color_index.saturating_sub(1)`).
   - **Scene nodes:**
     - `Transform` (tag `1`): `fold_dict(attributes)`, `child`, `layer_id`, `frames.len`, and for
       each frame `fold_dict(frame.attributes)`, decoded `_t` (`1, x, y, z` or `0`), and decoded `_r`
       (`1` + all 9 IEEE-754 `f32::to_bits` entries of `to_cols_array_2d()` / `to_cols_f32()`, or `0`).
     - `Group` (tag `2`): `fold_dict(attributes)`, `children.len`, each `child_id`.
     - `Shape` (tag `3`): `fold_dict(attributes)`, `models.len`, each `(model_id, fold_dict(attrs))`.
   - **Layers:** `fold_dict(attributes)`, `hidden` (`1`/`0`), decoded `_color` (`1, r|(g<<8)|(b<<16)` or `0`).
   - **Materials (`MATL`):** `id`, `fold_dict(properties)`.
3. Combine into `h`: `version`, `model_count`, `h_models`, all 256 palette RGBA entries packed as
   `r | (g << 8) | (b << 16) | (a << 24)` (custom `RGBA` or official MagicaVoxel default palette),
   all 256 `index_map` bytes (custom `IMAP` or default `[1..255, 0]`), `scene_count`, `h_scenes`,
   `layer_count`, `h_layers`, `mat_count`, `h_materials`.
4. At EOF verify `total_scenes > 0` and fold `total_scenes` (`12`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x075dcec73f970f5a`
- Dec: `530807686260264794`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `dot_vox`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `dot_vox 5.2.0` (`default-features = false`):** Upstream `dot_vox 5.2.0` enables `ahash`
  by default (`ahash 0.8` defaults to `runtime-rng` → `getrandom`, which fails freestanding
  `wasm32-unknown-unknown`). Setting `default-features = false` switches `Dict` cleanly to
  `std::collections::HashMap` (which uses a static counter on `wasm32-unknown-unknown` with no host
  imports), leaving only `lazy_static 1.5`, `log 0.4`, and `nom 8` (`alloc` + `memchr` `#![no_std]`),
  all compiling to freestanding `wasm32-unknown-unknown` with **0 host imports**.
