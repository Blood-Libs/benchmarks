# 162-exr-hdr Benchmark Workload (OpenEXR 2.0 HDR Cinema/VFX — `NONE` + `RLE` + `ZIPS` + `ZIP`)

## Libraries Compared
- **Blood:** `exr_hdr` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `exr_hdr.ExrFileView.parse(blob)` + reusable `exr_hdr.ExrDecoder` decoding
  every scanline chunk via `decode_scanline_block_in_place` (zero-copy `NONE`, zero-alloc `RLE`,
  reusable 10-bit/9-bit 2-level Huffman `ZlibInflater` + 8x-unrolled Adler-32 for `ZIPS`/`ZIP`,
  fused OpenEXR delta reconstruction & byte interleaving).
- **Rust:** `exr` `1.74.3` (`johannesvollmer/exrs`, BSD-3-Clause, 108.2M+ downloads,
  `default-features = false` disabling `rayon-core`) —
  `exr::prelude::read().no_deep_data().largest_resolution_level().all_channels().first_valid_layer().all_attributes().non_parallel().from_buffered(Cursor::new(blob))`,
  using `zune-inflate` (`zlib`) for `ZIPS`/`ZIP`, native RLE, and `FlatSamples` (`F16`/`F32`/`U32`).

## Fixture (`fixture.bin`)
Deterministic length-prefixed (`len: u32_be, exr_bytes[len]`) binary stream
(**176,908 bytes / 172.76 KiB**, SHA-256
`69c417ff814c28282cee3e4d2996591f259d4dce8b5d8d3980ae8ff774391b97`) containing **8 canonical
OpenEXR 2.0 HDR images** totaling **379,904 bytes (371.00 KiB)** of uncompressed pixel data
across all 4 native codecs and both `HALF` RGBA & `FLOAT` RGB cinema/VFX plates:

| # | Dimensions | Channels | Compression | Uncompressed Pixels | EXR File Bytes |
|---|---|---|---|---:|---:|
| 0 | `64×48` | `A, B, G, R` (`HALF` 16-bit) | `NONE` (`0`) | 24,576 B | 25,814 B |
| 1 | `96×64` | `A, B, G, R` (`HALF` 16-bit) | `RLE` (`1`) | 49,152 B | 24,185 B |
| 2 | `96×64` | `A, B, G, R` (`HALF` 16-bit) | `ZIPS` (`2`, 1 line/block) | 49,152 B | 13,552 B |
| 3 | `128×80` | `A, B, G, R` (`HALF` 16-bit) | `ZIP` (`3`, 16 lines/block) | 81,920 B | 11,617 B |
| 4 | `48×32` | `B, G, R` (`FLOAT` 32-bit) | `NONE` (`0`) | 18,432 B | 19,392 B |
| 5 | `80×48` | `B, G, R` (`FLOAT` 32-bit) | `RLE` (`1`) | 46,080 B | 45,190 B |
| 6 | `64×48` | `B, G, R` (`FLOAT` 32-bit) | `ZIPS` (`2`, 1 line/block) | 36,864 B | 16,636 B |
| 7 | `96×64` | `B, G, R` (`FLOAT` 32-bit) | `ZIP` (`3`, 16 lines/block) | 73,728 B | 20,490 B |

Every image carries full canonical OpenEXR 2.0 headers (`channels`, `compression`, `dataWindow`,
`displayWindow`, `lineOrder = INCREASING_Y`, `pixelAspectRatio = 1.0`, `screenWindowCenter`,
`screenWindowWidth`) plus VFX metadata (`comments`, `exposure`, Rec.709 `chromaticities`) and
exact `u64` LE chunk offset tables. `ZIPS`/`ZIP` blocks are compressed with standard Node.js
`zlib.deflateSync` (level 6, RFC 1950 + Adler-32) after OpenEXR byte separation and delta prediction.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(blen: u32_be, blob[blen])` image in `fixture.bin`:
1. Fold `blen`.
2. Decode header & all scanline blocks of part 0, folding `width`, `height`, `compression_code`
   (`0=NONE, 1=RLE, 2=ZIPS, 3=ZIP`), and `channel_count`.
3. For each channel in canonical alphabetical order (`0..channel_count`), fold `name.len()`,
   `name` bytes, and `sample_type_code` (`0=UInt, 1=Half, 2=Float`).
4. Fold **every decoded pixel sample's raw bit pattern** in canonical `(y, x, c)` order:
   - `y` in `0..height`, `x` in `0..width`, `c` in `0..channel_count`
   - `Half`: `u16` IEEE 754 binary16 bits (`as u64`)
   - `Float`: `u32` IEEE 754 binary32 bits (`as u64`)
   - `UInt`: `u32` value (`as u64`)
5. At EOF verify `img_count > 0` (`8`) and fold `img_count`.

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x1cb723d03d6f166b`
- Dec: `2069161931090892395`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `exr_hdr`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `exr 1.74.3`:** with `default-features = false`, the optional `rayon-core` threading
  dependency is omitted completely and `.non_parallel()` runs single-threaded over `Cursor<&[u8]>`.
  All remaining runtime dependencies (`lebe`, `half`, `bit_field`, `miniz_oxide`, `smallvec`,
  `zune-inflate`) are pure Rust with no OS/filesystem/clock/RNG host imports, and `multiversion`
  is gated to `x86`/`x86_64` targets only — compiling cleanly to freestanding `wasm32-unknown-unknown`
  with **0 host imports** (verified against upstream `Cargo.toml` and `exrs-wasm`).
