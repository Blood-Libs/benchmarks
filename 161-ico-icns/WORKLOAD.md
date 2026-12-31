# 161-ico-icns Benchmark Workload (Windows ICO/CUR + macOS ICNS Icon Containers)

## Libraries Compared
- **Blood:** `ico_icns` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `ico_icns.IconDirView` (`IconEntryIter`, SIMD-accelerated `decode_entry_rgba_into`
  for 1/4/8/16/24/32 bpp + CUR hotspots) and `ico_icns.IcnsFamilyView` (`IcnsChunkIter`,
  `decode_icon_rgba_into` for PackBits RLE24 + 8-bit `*8mk` alpha masks, `"ARGB"` RLE, and classic
  Mac Palette4/Palette8 + MonoA masks) — **0 heap allocations** across the entire `one_call_with_scratch`
  on the real 240.06 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM;
  `run_kernel` allocates one single reusable 64 KiB scratch buffer once before the iteration loop).
- **Rust:** `ico` `0.6.0` (`mdsteele/rust-ico`, MIT, `default-features = false`) + `icns` `0.5.0`
  (`mdsteele/rust-icns`, MIT, `default-features = false`, depending only on `byteorder`) —
  `ico::IconDir::read(Cursor::new(blob))` + `entry.decode()` and
  `icns::IconFamily::read(Cursor::new(blob))` + `fam.available_icons()` +
  `fam.get_icon_with_type(icon_type)`.

## Fixture (`fixture.bin`)
Deterministic binary stream (**245,820 bytes / 240.06 KiB**, SHA-256
`ac547fcca6046f35f6bd1d450019db9c73fc286b5fa394186946da0cd14fb250`) containing **9 real icon
containers (40 decoded RGBA8 images total)** framed as
`(kind: u8 [0=ICO/CUR, 1=ICNS], len: u32_be, bytes[len])`:

### 5x Windows ICO / CUR (`112,190` bytes / `109.56` KiB, 21 decoded images)
0. **App Icon Bundle 32 bpp BGRA (`32,038` B):** `16x16`, `32x32`, `48x48`, `64x64` (all 32 bpp BGRA with non-binary alpha + 1 bpp AND masks).
1. **Toolbar Icon Bundle Mixed (`28,710` B):** `16x16` (32 bpp), `32x32` (24 bpp), `48x48` (24 bpp), `64x64` (32 bpp).
2. **Legacy Palette Bundle (`12,006` B):** `16x16` (4 bpp), `32x32` (8 bpp), `48x48` (8 bpp), `64x64` (8 bpp).
3. **Classic Multi-Depth Bundle (`23,142` B):** `16x16` (1 bpp), `24x24` (4 bpp), `32x32` (16 bpp RGB555), `48x48` (24 bpp), `64x64` (24 bpp).
4. **Windows Cursor `.cur` Bundle (`16,294` B):** `ResourceType = Cursor (2)` with hotspots `(0,0)`, `(7,2)`, `(15,15)`, `(23,23)` across `16x16` (32 bpp), `32x32` (24 bpp), `48x48` (32 bpp), `32x32` (8 bpp).

### 4x macOS ICNS Families (`133,585` bytes / `130.45` KiB, 19 decoded images)
5. **Full macOS App Icon Family A (`27,504` B):** `"TOC "`, `"icnV"`, `is32`+`s8mk` (16x16), `il32`+`l8mk` (32x32), `ih32`+`h8mk` (48x48), `it32`+`t8mk` (128x128 with 4-byte zero header, PackBits RLE).
6. **Full macOS App Icon Family B (`27,523` B):** `"TOC "`, `"icnV"`, `is32`+`s8mk` (16x16), `il32`+`l8mk` (32x32), `ih32`+`h8mk` (48x48), `it32`+`t8mk` (128x128 with 4-byte zero header, distinct artwork).
7. **Full macOS App Icon Family C High-Detail (`69,416` B):** `"TOC "`, `"icnV"`, `is32`+`s8mk`, `il32`+`l8mk`, `ih32`+`h8mk`, `it32`+`t8mk` (smooth gradients + fine dither exercising both PackBits literal and run packets heavily).
8. **macOS Retina ARGB + Classic Palette Family (`9,142` B):** `"TOC "`, `is32`+`s8mk` (16x16), `il32`+`l8mk` (32x32), `ih32`+`h8mk` (48x48), `ic04` (16x16 `"ARGB"` RLE), `ic05` (32x32 `"ARGB"` RLE), `ics4`+`ics#` (16x16 Palette4 + MonoA mask), `icl8`+`ICN#` (32x32 Palette8 + MonoA mask).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(kind, blen, blob)` record in `fixture.bin`:
1. Fold `kind`, `blen`.
2. **If `kind == 0` (ICO / CUR):**
   - Fold `resource_type` (`1` = Icon, `2` = Cursor) and `entry_count`.
   - For every entry in directory order: decode full RGBA8 pixel buffer and fold `width`,
     `height`, `hotspot_x` (`0` for Icon), `hotspot_y` (`0` for Icon), `rgba.len()`, and every
     decoded RGBA byte.
3. **If `kind == 1` (ICNS):**
   - Fold `available_icon_count` (all non-mask decodable icon chunks whose companion mask is
     present, in file chunk order — matching `icns::IconFamily::available_icons()`).
   - For each available icon in file chunk order: decode full RGBA8 pixel buffer (composing its
     `*8mk` or `MonoA` mask when applicable) and fold `ostype_raw_u32_be`, `width`, `height`,
     `rgba.len()`, and every decoded RGBA byte.
4. At EOF verify `total > 0` and fold `ico_count` (`5`), `icns_count` (`4`), `total` (`9`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)` on `one_call_with_scratch`)
verified bit-for-bit identical checksum on the full 240.06 KiB `fixture.bin`:
- Hex: `0x87af33eb56cc21f5`
- Dec: `9777090401911185909`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `ico_icns`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `ico 0.6.0` + `icns 0.5.0`:**
  - `icns 0.5.0` with `default-features = false` disables `pngio` (`png`) and `jp2io`
    (`hayro-jpeg2000`), leaving **only `byteorder 1`** (100% pure Rust, in-memory `std::io::Read`,
    0 host imports on `wasm32-unknown-unknown`).
  - `ico 0.6.0` with `default-features = false` depends on `byteorder 1` and `png 0.18`
    (`bitflags`, `crc32fast`, `fdeflate`, `flate2` with pure-Rust `miniz_oxide`, `miniz_oxide`),
    using only in-memory `Cursor<&[u8]>` with no filesystem/clock/RNG host imports on freestanding
    `wasm32-unknown-unknown`.
