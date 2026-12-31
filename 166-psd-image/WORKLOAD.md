# 166-psd-image Benchmark Workload (Adobe Photoshop `.psd` Multi-Layer Parsing & RGBA Decoding)

## Libraries Compared
- **Blood:** `psd_image` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `psd_image.PsdView` (`ResourceIter`, `LayerIter`, `ChannelInfoIter`,
  `AdditionalInfoIter`, `name_utf8_into`) and row-interleaved reusable-buffer decoders
  (`decode_rgba_raw_rle_into`, `decode_layer_raw_rle_into`) — **0 heap allocations per call**
  across the reusable-buffer path (`@budget(max_heap_allocs: 0)` proven in the Blood BIR VM;
  buffers allocated once before the benchmark iteration loop in `run_kernel`).
- **Rust:** `psd` `0.3.5` (`chinedufn/psd`, MIT/Apache-2.0, pure Rust depending only on `thiserror`) —
  `Psd::from_bytes(blob)` (`width()`, `height()`, `depth()`, `color_mode()`, `compression()`,
  `rgba()`, `layers()` -> `name()`, `layer_top()`, `layer_left()`, `width()`, `height()`,
  `opacity()`, `visible()`, `blend_mode()`, `rgba()`).

## Fixture (`fixture.bin`)
Deterministic binary stream (**206,270 bytes / 201.44 KiB**, SHA-256
`d01c98c24de162335daf624525e3e8ae3fe1ad412abf5639fd9fece952958172`) containing **6 real
Adobe Photoshop `.psd` (v1) RGB 8-bit multi-layer documents** framed as `(len: u32_be, psd_bytes[len])`:

0. **`64×64` (4ch RGBA, RLE composite, 24,622 B, 4 layers):** `Background` (Raw 3ch RGB), `SkyGradient` (RLE RGBA + `luni`), `SunGlow` (RLE RGBA Screen opacity=200), `Watermark` (Raw RGBA Multiply opacity=128 hidden), plus Image Resources `1005` (Resolution) & `1039` (ICC).
1. **`96×64` (3ch RGB, Raw composite, 24,888 B, 4 layers):** `BaseCanvas` (RLE 3ch RGB), `HeroCard` (RLE RGBA + `luni`), `DropShadow` (RLE RGBA Multiply opacity=110), `BadgeOverlay` (RLE RGBA Overlay opacity=230), plus Resource `1005`.
2. **`128×96` (4ch RGBA, RLE composite, 44,582 B, 5 layers):** `Canvas` (RLE RGBA), `GridLines` (RLE RGBA opacity=180), `AccentBand` (Raw RGBA Screen opacity=220), `SpriteIcon` (RLE RGBA + `luni`), `HiddenGuide` (RLE RGBA Overlay opacity=90 hidden), plus Resources `1005` & `1039`.
3. **`80×80` (3ch RGB, RLE composite, 52,752 B, 3 layers):** `SolidBack` (Raw 3ch RGB), `CheckerTile` (Raw RGBA opacity=240), `TintWash` (RLE RGBA Multiply opacity=64), plus Resource `1005`.
4. **`112×64` (4ch RGBA, RLE composite, 9,334 B, 5 layers):** `Backdrop` (RLE RGBA), `LeftPanel` (RLE RGBA + `luni`), `RightPanel` (RLE RGBA opacity=245), `Divider` (RLE RGBA Overlay opacity=180), `StatusPill` (RLE RGBA Screen), plus Resources `1005` & `1039`.
5. **`96×96` (4ch RGBA, Raw composite, 50,068 B, 4 layers):** `Plate` (RLE RGBA), `RingGraphic` (RLE RGBA), `Highlight` (Raw RGBA Screen opacity=160), `DraftNotes` (RLE RGBA hidden + `luni`), plus Resource `1005`.

Total per `one_call`: **6 PSD files**, **25 named layers**, **31 full RGBA canvas decodes** (6 composites + 25 layers = **~1.04 MiB** of decoded RGBA bytes folded into FNV-1a 64-bit).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(blen: u32_be, blob)` record in `fixture.bin`:
1. Fold `blen`.
2. Parse PSD (`PsdView.parse` / `Psd::from_bytes`) and fold `width`, `height`, `depth` (`8`), `color_mode` (`3`), `composite_compression` (`0` = Raw, `1` = PackBits RLE).
3. Decode the composite image to RGBA8 (`width * height * 4` bytes); fold `rgba.len()` and every RGBA byte.
4. Iterate every layer in bottom-to-top file order (Blood `view.layers()`; Rust `psd.layers().iter().rev()` because `psd 0.3.5` reverses layer order during parsing):
   - Fold `name_utf8.len()` and `name_utf8` bytes.
   - Fold `top` (`u32`), `left` (`u32`), `width`, `height`.
   - Fold `opacity` (`0..=255`).
   - Fold true Photoshop visibility (`1` if visible, `0` if hidden).
     - *Upstream `psd 0.3.5` quirk:* Published `psd 0.3.5` (commit `b3b01f0d`) inverts layer flag bit 1 (`flags & 2 != 0` instead of `== 0`), fixed on upstream `chinedufn/psd` trunk in PR #56 (`28357a29`, unreleased). `bench_rust/src/kernel.rs` uses `!layer.visible()` to recover true Adobe PSD visibility so both kernels fold identical spec visibility.
   - Fold `blend_mode` index (`0..=27`).
   - Decode the layer's full-canvas RGBA8 (`width * height * 4` bytes); fold `layer_rgba.len()` and every RGBA byte.
5. Fold `layer_count_seen`.
6. At EOF verify `file_count > 0` and fold `file_count` (`6`).

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x1a5ec0b6d928647d`
- Dec: `1900167984356811901`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `psd_image`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `psd 0.3.5`:** pure Rust over `&[u8]` (`std::io::Cursor<&[u8]>`, `Vec`, `HashMap`) depending
  only on `thiserror 1` (compile-time proc-macro, zero runtime OS/FS/clock/RNG deps) — compiles
  freestanding to `wasm32-unknown-unknown` with **0 host imports**.
