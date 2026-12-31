# 259-edid-display Benchmark Workload (VESA E-EDID 1.3 / 1.4 Base Blocks)

## Libraries Compared
- **Blood:** `edid_display` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `edid_display.EdidBlockView.parse` (including fixed 8-byte
  header & mod-256 checksum verification), `EdidHeader`, `DisplayParams`, `Descriptor`
  (`DetailedTimingDescriptor` + all `MonitorDescriptor` variants), and zero-alloc CP437 ->
  UTF-8 decoding via `MonitorTextView.write_cp437_utf8_into` into a 40-byte stack buffer —
  **0 heap allocations** across the entire 225.00 KiB `fixture.bin` (proven by
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `edid` `0.3.0` (`emersion/rust-edid`, MIT, 112K+ downloads; depends on
  `nom = { version = "3.2.0", features = ["verbose-errors"] }`) — `edid::parse(chunk).to_full_result()`
  across every 128-byte EDID base block.

## Fixture (`fixture.bin`)
Deterministic concatenated stream of **1,800 valid 128-byte VESA E-EDID 1.3 / 1.4 Base Blocks**
(**230,400 bytes / 225.00 KiB**, SHA-256
`92846890827ff79fdd0aeb1b4deb9076cdd087dc7f68c0d38aba39518d3052c2`, verified 2× byte-identical):

Cycles deterministically across **12 diverse display profiles** (150 unique monitors per
profile = 1,800 blocks, 7,200 descriptor slots total, all with valid mod-256 checksums):

| Profile | Vendor | Spec | Display & Descriptors Exercised |
|---:|---|---|---|
| 0 | `DEL` | EDID 1.4 | 4K 60Hz (`3840×2160`) + 1080p60 DTDs, Digital 10b DP, `ProductName`, `SerialNumber`, P3 chromaticity |
| 1 | `AUS` | EDID 1.4 | 1440p 144Hz (`2560×1440`) DTD, `RangeLimits`, `ProductName`, `SerialNumber` |
| 2 | `BNQ` | EDID 1.4 | 1080p 240Hz + 1080p 120Hz DTDs, `RangeLimits`, `ProductName` |
| 3 | `LGD` | EDID 1.4 | 5K2K Dual-Tile (`2560×2160`) + UW4K (`3840×1600`) DTDs, `ProductName`, `UnspecifiedText` |
| 4 | `SAM` | EDID 1.4 | UWQHD 120Hz (`3440×1440`) + `2560×1080` DTDs, Digital 10b HDMI-a, `ProductName`, `SerialNumber` |
| 5 | `SHP` | EDID 1.4 | Laptop eDP 1080p60 DTD, `Dummy (0x10)`, `UnspecifiedText` with CP437 `0x80 -> 'Ç'`, `ManufacturerDefined (0x00)` |
| 6 | `APP` | EDID 1.4 | Laptop eDP 3K Retina (`2880×1800`) + `1440×900` DTDs, `ProductName`, `Dummy (0x10)` |
| 7 | `LGD` | EDID 1.3 | HDMI 4K OLED TV (`3840×2160` + `1920×1080`) DTDs, `RangeLimits`, `ProductName` |
| 8 | `SAM` | EDID 1.3 | Analog VGA Workstation (`1680×1050`) DTD, `RangeLimits`, `ProductName`, `SerialNumber`, full Established & Standard Timings |
| 9 | `LEN` | EDID 1.4 | Enterprise QHD (`2560×1440@60`) DTD, `RangeLimits`, `ProductName`, `UnspecifiedText` |
| 10 | `ACR` | EDID 1.3 | HDMI 1080p75 DTD, `RangeLimits`, `ProductName`, `SerialNumber` |
| 11 | `EIZ` | EDID 1.4 | Studio Reference (`2560×1600`) DTD, `WhitePoint (0xFB)`, `ColorManagement (0xF9)`, `ProductName` |

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Verify `data.len() >= 128 && data.len() % 128 == 0`, compute `blocks = data.len() / 128`,
   initialize `h = mix(FNV_OFFSET, blocks)`.
2. For every 128-byte block:
   - Parse block (Blood `EdidBlockView.parse` also verifies the mod-256 checksum; Rust
     `edid::parse(chunk).to_full_result()` skips checksum verification).
   - Fold Header: `vendor[0..3]`, `product_code`, `serial_number`, `week`, `year_raw`,
     `version`, `revision`.
   - Fold Display: `video_input`, `max_h_cm`, `max_v_cm`, `gamma_raw`, `features_raw`.
   - Fold all 4 Descriptors in slot order:
     - `DetailedTiming`: tag `1`, `pixel_clock_khz`, `h_active`, `h_blank`, `v_active`,
       `v_blank`, `h_front_porch`, `h_sync_width`, `v_front_porch`, `v_sync_width`,
       `h_size_mm`, `v_size_mm`, `h_border`, `v_border`, `flags`.
     - `SerialNumber`: tag `2` + UTF-8 trimmed CP437 length & bytes.
     - `UnspecifiedText`: tag `3` + UTF-8 trimmed CP437 length & bytes.
     - `RangeLimits` (`4`), `ProductName` (`5` + UTF-8 bytes), `WhitePoint` (`6`),
       `StandardTimings` (`7`), `ColorManagement` (`8`), `CvtTimings` (`9`),
       `EstablishedTimingsIII` (`10`), `Dummy` (`11`), `Unknown`/`ManufacturerDefined`
       (`12` + 13 payload bytes).
3. Finalize `h = mix(h, blocks)`; if `h == REJECTED`, return `h ^ 1`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x3f627cca0e28523a`
- Dec: `4567350179369865786`

## Rust Crate Version, Features & WASM32 Compatibility Notes
- **Blood `edid_display 0.1.0`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  cleanly to Linux x86_64 native and freestanding `wasm32-unknown-unknown` with **0 host
  imports** and **0 heap allocations** across all 1,800 EDID blocks.
- **Rust `edid 0.3.0` (`wasm_rust_unsupported: true` expected on freestanding `wasm32-unknown-unknown`):**
  - `edid 0.3.0` (`emersion/rust-edid`, 112K+ downloads) declares no optional `[features]` and
    depends on `nom = { version = "3.2.0", features = ["verbose-errors"] }` with default
    features enabled (`nom/std` -> `memchr 1.0.2/use_std` -> `memchr/libc`).
  - On **Linux x86_64 native**, `libc 0.2.x` provides `libc::memchr` (`src/unix/mod.rs`), so
    `edid 0.3.0` compiles cleanly under Rust 1.101 (Cargo caps legacy dependency warnings via
    `--cap-lints allow`) and executes the full Native Blood-vs-Rust duel.
  - On **`wasm32-unknown-unknown`**, `memchr 1.0.2/src/lib.rs:142-148` compiles
    `use libc::memchr as libc_memchr;` for all non-Windows targets when `feature = "libc"` is
    active, while `libc 0.2.x` defines no `memchr` on `wasm32-unknown-unknown` (hard compile
    error `E0432`). Per `HARNESS.md` §1.5, the benchmark runner automatically classifies Rust
    WASM as `wasm_rust_unsupported` while running the complete Native x86_64 Blood-vs-Rust
    duel and reporting Blood's freestanding WASM32 measurements.
  - **Why `edid-rs 0.1.0` was audited and NOT substituted:** Although `edid-rs 0.1.0` (79K
    downloads) has zero dependencies, inspecting its source revealed four spec bugs that prevent
    parsing standard VESA monitors: (1) `DetailedTiming::parse` checks
    `if pixel_clock == 0 || ha_low == 0`, rejecting every resolution divisible by 256 (4K
    `3840×2160`, 1440p `2560×1440`, 5K2K `5120×2160`, 720p `1280×720`); (2) `0x10` Dummy
    descriptors execute `continue` without consuming the 13 payload bytes; (3) `ManufacturerID`
    reads LE instead of BE and omits `+'@'`; (4) stops at byte 127 without reading the checksum.
  - Note also that `edid 0.3.0` heap-allocates a `Vec<Descriptor>` plus `String` instances per
    text descriptor on every EDID block, whereas `edid_display` performs **0 heap allocations**.
