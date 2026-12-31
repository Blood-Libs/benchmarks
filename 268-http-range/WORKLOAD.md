# 268-http-range Benchmark Workload (RFC 9110 §14 HTTP `Range` Header Parsing & Validation)

## Libraries Compared
- **Blood:** `http_range` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  reads all 6,000 `(file_size, header_bytes)` entries from the `"RNG1"` binary bundle,
  validates UTF-8 via SIMD `std.bytes.is_valid_utf8`, parses and validates every HTTP
  `Range` header in a single pass via `http_range.validate_ranges_into` into a reusable
  100-slot stack buffer `[ValidRange; 100]`, and folds every `(ok/err, len, (start, end)*)`
  outcome into FNV-1a 64-bit with **0 heap allocations** across the entire 234,164-byte
  corpus (proven under `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `http-range-header` `1.1.0` (crates.io, MIT License, 165.0M+ downloads,
  Author: MarcusGrass, tarball SHA-256
  `b9da4ef94fe6551507165b22e3685e13c3bb5fbcabb64d38615c80b44c85d2be`, VCS SHA-1
  `a876a6faf6688941f5e7162bdb0256101baa9aa8`, zero runtime dependencies) — reads the
  exact same 6,000 entries, validates UTF-8 via `std::str::from_utf8`, calls
  `http_range_header::parse_range_header(hdr).and_then(|p| p.validate(file_size))`,
  and folds the exact same `(ok/err, len, (start, end)*)` outcomes into FNV-1a 64-bit.

## Fixture (`fixture.bin`)
Deterministic `"RNG1"` binary bundle (**234,164 bytes / 228.68 KiB**, SHA-256
`b694a5f32097b25eef64b2a5527eaf1364bebcdbfb001493779ceb9d44519d53`, verified 2×
identical via `gen_fixture.mjs` with a fixed-seed Mulberry32 PRNG):

- **Header:** 4-byte magic `"RNG1"` + `u32 LE` record count (`6,000`).
- **Records (`6,000` total — `5,111` valid [85.2%], `889` invalid / 416 unsatisfiable [14.8%], `9,530` total validated byte ranges):**
  - 40 canonical RFC 9110 §14 / RFC 7233 / `http-range-header 1.1.0` edge cases
    (empty-file `bytes=-1` returning `Ok([])`, `bytes=0-0` on empty file, `u64::MAX`
    clamping, >30-digit rejection, Errata 7306 leading OWS, trailing comma vs trailing
    space, single vs multiple overlaps, reversed ranges, `+` signs, bad units).
  - Profile A (~42%): Single closed CDN / HLS-DASH video segments (`bytes=start-end`),
    including 64-bit file sizes (> 4 GiB), `end >= file_size` clamping, and mixed-case
    `Bytes=` prefixes.
  - Profile B (~16%): Open-ended resumable downloads (`bytes=offset-`) across 32-bit
    and 64-bit (> 4 GiB) files.
  - Profile C (~14%): Suffix tail fetches (`bytes=-suffix`, ZIP EOCD / MP4 `moov` /
    PDF `xref`), including `suffix > file_size` full-file selection.
  - Profile D (~13%): Multi-range requests of 2..12 intervals (linearized PDF / sparse
    media / columnar reads) combining closed, open-ended, suffix, unsorted orders (25%),
    and occasional allowed single-pair overlaps.
  - Profile E (~15%): Malformed syntax and HTTP `416 Range Not Satisfiable` requests
    (`bytes=999999-`, `items=0-5`, `bytes=500-100`, `bytes=`, `bytes=-0`, trailing space,
    `+0-500`, 3 overlapping ranges, >30 digits, and empty-file non-suffix ranges).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`, `mix(h, v) = (h ^ v) * FNV_PRIME` (wrapping `u64`).

1. Validate `"RNG1"` magic, `count > 0`, exact record framing, valid UTF-8 on every
   header slice, and zero trailing bytes (returning `REJECTED` on any container error).
2. Starting from `h = FNV_OFFSET`, for each of the `6,000` records `(file_size, hdr)`:
   - On `Ok(ranges)`:
     - `ok_count += 1`
     - `h = mix(h, 1)`
     - `h = mix(h, ranges.len())`
     - For each `(start, end)` in `ranges`: `h = mix(h, start)`, `h = mix(h, end)`
   - On `Err(_)`:
     - `err_count += 1`
     - `h = mix(h, 0)`
3. After all records:
   - `h = mix(h, count)` (`6000`)
   - `h = mix(h, ok_count)` (`5111`)
   - `h = mix(h, err_count)` (`889`)
   - If `h == REJECTED`, return `h ^ 1`, else `h`.

Verified bit-exact across:
1. Literal `http-range-header 1.1.0` JS oracle in `gen_fixture.mjs`
2. Full 234,164-byte `fixture.bin` execution of `bench_kernel.one_call` in the Blood
   BIR VM under `@budget(max_heap_allocs: 0)`

- **Hex:** `0x35c4ddac2f867933`
- **Dec:** `3874465311046924595`

## Rust Features & WASM32 Compatibility (`0` Host Imports)
- **Blood `http_range`:** `caps: []`, `0 unsafe`, `0` external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `http-range-header 1.1.0`:**
  - `http-range-header = { version = "1.1.0", default-features = false }`
  - `Cargo.toml` defines **0 runtime dependencies** and no optional Cargo features.
  - `src/lib.rs` uses Rust `std` in-memory types only (`Vec`, `core::ops::RangeInclusive`,
    `std::num::{IntErrorKind, NonZeroUsize}`, `std::error::Error`) with **0 `unsafe`**
    and **0 OS/FS/clock/RNG syscalls**.
  - Compiles freestanding to `wasm32-unknown-unknown` with **0 host imports** under
    `lto = "fat"`.
