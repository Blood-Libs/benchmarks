# 168-tiled-tmx Benchmark Workload (Tiled Map Editor `.tmx` XML & Tile Data Codec)

## Libraries Compared
- **Blood:** `tiled_tmx` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) — purpose-built
  zero-copy streaming XML scanner (`XmlTokenIter` / `AttrIter`), zero-allocation `CsvGidIter`,
  RFC 4648 Base64 codec, pure Blood RFC 1951 DEFLATE / RFC 1950 Zlib / RFC 1952 Gzip inflater
  with 2-level O(1) canonical Huffman lookup tables, Adler-32 / CRC-32 verification, and complete
  finite + infinite (`<chunk>`) TMX map/tileset/layer/object/property model.
- **Rust:** `tiled` `0.16.1` (`mapeditor/rs-tiled`, MIT, `default-features = false` — disables the
  C `zstd` dependency so only pure-Rust `quick-xml`, `base64`, and `flate2`/`miniz_oxide` are
  compiled) loaded via `Loader::with_cache_and_reader(NoopCache, InMemoryReader)` over `&[u8]`
  with zero filesystem I/O.

## Fixture (`fixture.bin`)
Deterministic binary stream (**167,174 bytes / 163.26 KiB**, SHA-256
`750ec1b4bde61dfc02cc7f8c479c575b88193a98be4082f08ea3720c4c33f804`) containing **6 complete TMX 1.10 maps**
framed as `(len: u32_be, tmx_xml_bytes[len])`:

0. **Orthogonal Overworld (`64×48`, `33,041` B):** 2 embedded tilesets (animated water + collision box),
   2 **CSV** tile layers (`Ground`, `Decor` with H/V/D flips), 24-object `ObjectGroup` (Rect, Ellipse, Point,
   Polygon, Polyline, Text, Tile GID), `ImageLayer`, and typed map properties (String, Int, Float, Bool, Color,
   File, Object, nested Class).
1. **Dungeon Citadel (`80×60`, `58,448` B):** 2 embedded tilesets, 2 **Base64 uncompressed** tile layers
   (`Floor`, `Walls`), and a nested `GroupLayer` (`DungeonSecrets`) containing an `ObjectGroup` (16 traps)
   and an `ImageLayer` (`TorchGlow`).
2. **Isometric Kingdom (`64×64`, `21,209` B):** `orientation="isometric"`, 2 embedded tilesets,
   3 **Base64+Zlib** (dynamic Huffman) tile layers (`Base`, `Elevation`, `Props`), and an 18-object `ObjectGroup`.
3. **Staggered Canyon (`64×48`, `19,434` B):** `orientation="staggered"` (`y`/`odd`), mixed **CSV** + **Base64+Zlib**
   tile layers, and a 2-level nested `GroupLayer` (`CanyonRegions` → `NorthRim` → `ObjectGroup` + `ImageLayer`).
4. **Infinite Frontier (`infinite="1"`, `11,498` B):** 2 embedded tilesets, 2 infinite `<chunk>` tile layers
   across negative and positive coordinates (`[-16..32) × [-16..16)`) in **Base64+Zlib** (`Biome`, 6 chunks)
   and **CSV** (`Canopy`, 4 chunks), plus `ObjectGroup` (`CampMarkers`, 12 objects).
5. **Arena Complex (`48×48`, `23,520` B):** `renderorder="right-up"`, 2 embedded tilesets (animated spike tile
   with collision box), 1 **Base64 raw** tile layer (`ArenaFloor`) + 1 **Base64+Gzip** (dynamic Huffman) tile layer
   (`Hazards`), `SpawnZones` `ObjectGroup`, and a `Broadcast` `GroupLayer` (`ImageLayer` + `ObjectGroup`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(len, xml_blob)` map record in `fixture.bin`:
1. Fold `len`.
2. Parse the map and fold header fields: `version`, `orientation` (`0..=4`), `renderorder` (`0..=3`),
   `width`, `height`, `tilewidth`, `tileheight`, `infinite`, `backgroundcolor`, and sorted custom `properties`.
3. Fold `tilesets.len()` and for each tileset: `name`, `tilewidth`, `tileheight`, `spacing`, `margin`,
   `tilecount`, `columns`, `image` (`source`, `width`, `height`), sorted `properties`, and explicit tiles
   (ascending `id`) with `animation` frames, `collision` object counts, and sorted `properties`.
4. Recursively fold `layers`: `id`, `name`, `visible`, `opacity`, `offset_x`, `offset_y`, sorted `properties`,
   plus layer-type payload:
   - **Finite TileLayer:** `width`, `height`, and every cell in row-major order packed as
     `(1<<63) | (tileset_idx<<40) | (local_id<<4) | (flip_h<<2) | (flip_v<<1) | flip_d` (`0` if empty).
   - **Infinite TileLayer:** all non-empty `(x, y, packed)` tiles sorted by `(y, x)`, folding count and each entry
     (100% independent of `tiled`'s internal 16×16 chunk re-bucketing).
   - **ObjectGroup:** `color`, `draw_order`, `objects.len()`, and each object (`id`, `name`, `user_type`, `x`, `y`,
     `rotation`, `visible`, `tile` GID, shape discriminant + geometry/text fields, sorted `properties`).
   - **ImageLayer:** `repeat_x`, `repeat_y`, and `image` (`source`, `width`, `height`).
   - **GroupLayer:** recursive `fold_layers`.
5. At EOF verify `map_count > 0` and fold `map_count` (`6`).

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x965ce0cec5416585`
- Dec: `10834781982223852933`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `tiled_tmx`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `tiled 0.16.1`:** With `default-features = false` (disabling optional C `zstd`) and
  `Loader::with_cache_and_reader(NoopCache, InMemoryReader)` over `&[u8]`, only pure-Rust
  `quick-xml`, `base64`, and `flate2` (`miniz_oxide`) are linked — freestanding `wasm32-unknown-unknown`
  compatible with **0 host imports**.
