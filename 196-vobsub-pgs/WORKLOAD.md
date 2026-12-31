# 196-vobsub-pgs Benchmark Workload (DVD VobSub `.sub` MPEG-2 PS / DVD SPU 2-bit RLE Codec)

## Libraries Compared
- **Blood:** `vobsub_pgs` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `vobsub_pgs.SpuStreamIter` (MPEG-2 Program Stream `0x00 0x00 0x01 0xBA` +
  Private Stream 1 PES `0x00 0x00 0x01 0xBD` with 33-bit PTS + multi-PES reassembly into a
  stack `[u8; 16384]` scratch buffer + full `DCSQ` control sequence parsing) and
  `vobsub_pgs.decode_spu_stream_into` unpacking interlaced 2-bit DVD RLE directly into a stack
  `[u8; 65536]` pixel buffer — **0 heap allocations** across the entire 192.00 KiB `fixture.bin`
  (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `vobsub` `0.2.3` (`emk/subtitles-rs`, `CC0-1.0` on crates.io / `Apache-2.0` on git
  master, ~54K downloads): `vobsub::subtitles(data)` in-memory iterator over MPEG-2 PS / PES /
  DVD SPU packets (`nom 2.1.0` bit-level combinators + `Vec<u8>` multi-PES reassembly +
  `Vec<u8>` RLE decompression per subtitle).

## Fixture (`fixture.bin`)
Deterministic DVD-Video MPEG-2 Program Stream `.sub` file (**196,608 bytes / 192.00 KiB**,
**96 × 2048-byte DVD sectors**, SHA-256
`182afeea388ee127c4a6b31fcf09610b86c303636d933b9acefaf66d28f5c044`) containing **48 realistic
DVD SPU subtitles** and **1,736,704 total decoded 2-bit pixels**:

- **Bounding boxes:** 6 film subtitle profiles cycling from `320×48` (`15,360` px, 1-line) up to
  `640×96` (`61,440` px, 2-line), centered in a `720×480` DVD frame.
- **Rendered bitmap content:** 5×7 bitmap glyphs scaled 2×–3× with transparent background (`0`),
  offset drop shadow (`1`), 1px anti-aliased outline (`2`), and foreground glyph fill (`3`),
  exercising all 5 DVD SPU 2-bit RLE token widths (`1..3`, `4..15`, `16..63`, `64..255`, and
  run-to-end-of-line `0x000x`) plus interlaced odd/even scanline fields and byte alignment.
- **Multi-PES DVD sectors:** **32 of 48** subtitles exceed one 2048-byte DVD sector (`max SPU =
  5,426 bytes`) and span 2–3 consecutive MPEG-2 PS + PES `0xBD` sectors with standard `0xBE`
  MPEG-2 Padding Streams filling each sector to 2048 bytes.
- **Control sequences (`DCSQ`):** every subtitle carries explicit `STA_DSP` (`date = 0`),
  `FSTA_DSP` on forced subtitles (`i % 7 == 0`), `SET_COLOR`, `SET_CONTR`, `SET_DAREA`,
  `SET_DSPXA`, and a second `DCSQ` with `STP_DSP` (`date = 120..399` centiseconds). All PTS
  timestamps are exact multiples of `900` ticks (`10 ms`), yielding exact integer millisecond
  parity with zero floating-point rounding drift.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For every subtitle `sub_count` (`0..48`) in `fixture.bin`:
1. Fold metadata: `sub_count`, `start_ms`, `end_ms`, `x1`, `y1`, `x2`, `y2`, `forced (0|1)`,
   `palette[0..4]`, `alpha[0..4]`.
2. Decode the full interlaced 2-bit RLE bitmap (`width * height` pixels) and fold every pixel
   byte (`0..=3`) in row-major order into `h`.
3. At EOF verify `sub_count > 0` and fold `sub_count` (`48`) and `total_pixels` (`1736704`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x1b6276cbe905b7e7`
- Dec: `1973270204901603303`

## Rust Crate Version, API & WASM32 Notes
- **Crate version:** `vobsub = "0.2.3"` on crates.io (latest published stable release; Edition
  2015, `CC0-1.0`). Note that `emk/subtitles-rs` `master` (`5d02b526`) bumped `vobsub/Cargo.toml`
  to Edition 2021 with an unresolved local path dependency (`../common_failures`, moved to
  `deprecated/common_failures`) and commented `vobsub` out of the workspace; therefore the
  benchmark pins the published crates.io release `vobsub = "0.2.3"`.
- **In-memory API:** `vobsub::subtitles(data: &[u8]) -> Subtitles` decodes `.sub` streams
  entirely in memory (`Index::open` requires filesystem I/O and is not used). `Coordinates`
  exposes `left()`, `top()`, `width()`, `height()` (`x2 = left + width - 1`, `y2 = top + height - 1`).
- **WASM32 freestanding compatibility:**
  - **Blood `vobsub_pgs`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
    to freestanding `wasm32-unknown-unknown` with **0 host imports**.
  - **Rust `vobsub 0.2.3`:** pulls Edition 2015 pure-Rust dependencies (`nom 2.1.0`, `image 0.13.0`
    with `default-features = false`, `error-chain 0.10.0` + `backtrace 0.3` which is a no-op stub
    on `wasm32-unknown-unknown`, `regex 0.2`, `cast 0.2`, `lazy_static 0.2`, `log 0.3`,
    `safemem 0.2`). Because `vobsub::subtitles` never calls `std::fs` or `regex` (stripped by
    LTO), it is pure-Rust and targets freestanding `wasm32-unknown-unknown` with 0 host imports
    (note: if `rustc 1.101` emits warnings on legacy 2017 crates like `nom 2.1.0` / `error-chain
    0.10.0`, Cargo caps dependency lints via `--cap-lints allow`).
