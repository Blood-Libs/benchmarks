# 207-aseprite Benchmark Workload (Aseprite `.ase` / `.aseprite` Parsing, ZLIB Decompression & RGBA32 Frame Compositing)

## Libraries Compared
- **Blood:** `aseprite` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-copy 128-byte header & `FrameIter` / `ChunkIter` / `CelView` framing, reusable
  `AseDecoder` (`std.compress.deflate.InflateScratch` + contiguous `pixel_pool` arena reuse),
  O(1) dense palette lookup with stack-allocated `[u32; 256]` LUT, and zero-allocation
  RGBA32 compositor (`render_frame_rgba_into`, `@budget(max_heap_allocs: 0)` proven in the
  Blood BIR VM).
- **Rust:** `asefile` `0.3.8` (`alpine-alpaca/asefile`, MIT, `default-features = false`, pure Rust
  depending on `bitflags 2`, `byteorder 1.3`, `flate2 1.0` [`rust_backend`/`miniz_oxide`],
  `image 0.24..0.26` [`default-features = false`], `log 0.4`, `nohash 0.2`) —
  `AsepriteFile::read(Cursor::new(blob))` (`width()`, `height()`, `num_frames()`, `num_layers()`,
  `pixel_format()`, `palette()`, `layer(i)`, `tag(i)`, `slices()`, `frame(i).duration()`,
  `frame(i).image().as_raw()`).

## Fixture (`fixture.bin`)
Deterministic binary stream (**207,742 bytes / 202.87 KiB**, SHA-256
`d7dd4b8bfdad2f9dfe657089f296c6274e8767ad7103aca4d2ef571430774200`) containing **6 real,
diverse Aseprite `.aseprite` sprite files** framed as `(len: u32_le, aseprite_bytes[len])`:

0. **`hero_rgba_64x64_8f` (`64×64`, RGBA 32-bit, 8 frames, 65,961 B, 4 layers):** `background` (Background, Normal, Raw + Linked), `body` (Normal, Raw + ZLIB), `shadow` (Multiply opacity=145, ZLIB + Linked), `highlight` (Screen opacity=180, ZLIB), plus `ColorProfile(Srgb)`, `Tags` (`idle` Forward, `run` PingPong), and `Slice` (`hitbox` with 9-patch + pivot).
1. **`boss_rgba_64x64_8f` (`64×64`, RGBA 32-bit, 8 frames, 36,345 B, 4 layers):** `background` (Background, Normal, ZLIB + Linked), `body` (Normal opacity=245, Raw + ZLIB), `shadow` (Darken opacity=160, ZLIB + Linked), `highlight` (Addition opacity=130, ZLIB), plus `Tags` (`charge` Forward, `recoil` Reverse) and `Slice` (`hurtbox` with pivot).
2. **`mage_indexed_96x96_6f` (`96×96`, Indexed 8-bit, 6 frames, 31,461 B, 3 layers, 32-color palette, `transparent_index = 0`):** `background` (Background flag — index 0 opaque, Raw + Linked), `character` (Normal — index 0 transparent, Raw + ZLIB), `spell_fx` (Screen opacity=175, ZLIB), plus `Tag` (`cast` PingPong) and `Slice` (`staff_tip`).
3. **`dungeon_indexed_96x96_6f` (`96×96`, Indexed 8-bit, 6 frames, 18,932 B, 3 layers, 32-color palette, `transparent_index = 0`):** `background` (Background flag, ZLIB + Linked), `tile_detail` (Normal, Raw + ZLIB), `lighting` (Multiply opacity=150, ZLIB + Linked), plus `Tag` (`flicker` Forward) and `Slice` (`panel_9slice` 9-patch).
4. **`mask_gray16_64x64_4f` (`64×64`, Grayscale 16-bit, 4 frames, 35,737 B, 2 layers):** `base_mask` (Normal, Raw + ZLIB), `rim_light` (Screen opacity=190, ZLIB), plus `Tag` (`pulse` PingPong).
5. **`height_gray16_64x64_4f` (`64×64`, Grayscale 16-bit, 4 frames, 19,282 B, 2 layers):** `height_map` (Normal, Raw + Linked), `detail_pass` (Overlay opacity=165, ZLIB), plus `Tag` (`shift` Reverse).

Total per `one_call`: **6 `.aseprite` files**, **18 layers**, **36 composited animation frames**
(`16 × 64×64` RGBA + `12 × 96×96` Indexed + `8 × 64×64` Grayscale = **~835.6 KiB** of
composited RGBA32 output folded byte-for-byte into FNV-1a 64-bit).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(blen: u32_le, blob)` record in `fixture.bin`:
1. Fold `blen`.
2. Parse the `.aseprite` file (`AseDecoder.parse_into` / `AsepriteFile::read(Cursor::new(blob))`) and fold `width`, `height`, `num_frames`, `num_layers`, `bytes_per_pixel` (`4`/`2`/`1`), and `palette_len` (`0` if absent).
3. For each layer `0..num_layers`: fold `name.len()`, `name` UTF-8 bytes, `opacity`, `effective_visible` (`1`/`0`), and `blend_mode` id (`0..=18`).
4. Fold `num_tags`; for each tag fold `name.len()`, `name` UTF-8 bytes, `from_frame`, `to_frame`, `direction` (`0=Forward, 1=Reverse, 2=PingPong`), and `repeat` (`0` for infinite).
5. Fold `slices.len()`; for each slice fold `name.len()`, `name` UTF-8 bytes, `keys.len()`, and for each key fold `from_frame`, `origin_x as u32`, `origin_y as u32`, `width`, `height`, optional 9-patch (`1` + 4 fields, or `0`), and optional pivot (`1` + 2 fields, or `0`).
6. For each frame `0..num_frames`: fold `duration_ms`, render the full composited RGBA32 frame (`render_frame_rgba_into` / `frame(i).image().as_raw()`), fold `rgba.len()`, and fold every RGBA32 byte.
7. At EOF verify `file_count > 0` and fold `file_count` (`6`).

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x6957f9f4ee76903c`
- Dec: `7590810527324344380`

Per-sprite standalone BIR VM & JS oracle parity checksums (all 6 sprites + 3 cross-depth reuse pairs verified bit-exact):
- `#0 hero_rgba_64x64_8f`: `0xb6771ed17183f9ae`
- `#1 boss_rgba_64x64_8f`: `0x55d2c75f054dc354`
- `#2 mage_indexed_96x96_6f`: `0x4f34ed9dcb1ca484`
- `#3 dungeon_indexed_96x96_6f`: `0xf0a50652f49c22f7`
- `#4 mask_gray16_64x64_4f`: `0xd2f736fe71516701`
- `#5 height_gray16_64x64_4f`: `0xed8ed8cc2dc31177`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `aseprite`:** `caps: []`, `0 unsafe`, zero external dependencies (uses `std.compress.deflate` for RFC 1950 ZLIB) — compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `asefile 0.3.8` (`default-features = false`):** pure Rust (`flate2 1.0` default `rust_backend`/`miniz_oxide`, `image` without format/IO features, `byteorder`, `bitflags`, `log`, `nohash`) operating purely on `std::io::Cursor<&[u8]>` — compiles freestanding to `wasm32-unknown-unknown` with **0 host imports**.
