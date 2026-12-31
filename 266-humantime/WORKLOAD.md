# 266-humantime Benchmark Workload (Human Duration & UTC RFC 3339 Parse + Format Pipeline)

## Libraries Compared
- **Blood:** `humantime` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  parses all 3,000 human-readable durations via `parse_duration_bytes`, formats each
  back into a 128-byte stack slice via `format_duration_into`, parses all 3,000 UTC
  RFC 3339 timestamps (1,500 strict via `parse_rfc3339_bytes` + 1,500 weak via
  `parse_rfc3339_weak_bytes` using SWAR header decoding and divisionless calendar math),
  and formats each back into a 64-byte stack slice cycling all 5 precisions
  (`format_rfc3339_into`, `_seconds_into`, `_millis_into`, `_micros_into`, `_nanos_into`)
  using O(1) Neri-Schneider + SWAR packing — with **0 heap allocations** across the
  entire 203,391-byte bundle (proven under `@budget(max_heap_allocs: 0)` in the Blood
  BIR VM).
- **Rust:** `humantime` `2.4.0` (crates.io, `MIT OR Apache-2.0`, 541.3M+ downloads,
  `#![forbid(unsafe_code)]`, zero runtime dependencies, tarball SHA-256
  `15cdd26707701c53297e2fa6afb323d55fbc1d0810c3aec078ae3ef0424c3c15`, VCS SHA-1
  `fc092817fa8689298eaac28ff49bd8bede4ff605`) — validates UTF-8 via
  `core::str::from_utf8`, parses all 3,000 durations via `humantime::parse_duration`,
  formats each via `core::fmt::Write` directly into a fixed 128-byte `StackBuf<128>`
  (zero heap allocation on the Rust side as well), parses all 3,000 timestamps via
  `humantime::parse_rfc3339` / `humantime::parse_rfc3339_weak`, and formats each via
  `core::fmt::Write` into a fixed 64-byte `StackBuf<64>` cycling all 5 precisions.

## Fixture (`fixture.bin`)
Deterministic binary bundle `"HTM1"` (**203,391 bytes / 198.62 KiB**, SHA-256
`3b44f06f43ab073b50f547380bbea37e869123b5bdf81c026741a6fb8e558d10`, verified 2×
identical via `gen_fixture.mjs` with a fixed-seed Mulberry32 PRNG):

- **Header (12 bytes):** `[4B "HTM1"][u32 LE dur_count = 3000][u32 LE ts_count = 3000]`
- **Section 1 — `3,000` human-readable duration strings** (`112,312` UTF-8 input bytes;
  `88,243` formatted output bytes), length-prefixed `[u16 LE len][bytes]`:
  - 20 canonical edge-case & upstream vectors (`"0"`, `"0ns"`, `"150ns"`, `"163µs"`,
    `"4.2s"`, `"1.234s0.345ms0.678us0ns"`, `"2years 4months 12days 7h 45m 32s 891ms 456µs 123ns"`).
  - 6 balanced profiles spanning multi-unit spans (`years`..`nanos`), short CLI/RPC
    timeouts, long English words (`hours`/`minutes`/`seconds`), concatenated tokens
    without spaces (`14days12hours30mins45secs100ms250µs500ns`), exact fractional
    durations across seconds/millis/micros/minutes/hours/days, and multi-year spans.
  - Uses UTF-8 `µs` (`U+00B5` micro sign) to maintain 100% compatibility with Rust
    `humantime 2.4.0` (which accepts `U+00B5` micro sign, not `U+03BC` Greek mu).
- **Section 2 — `3,000` UTC RFC 3339 timestamps** (`76,067` UTF-8 input bytes;
  `76,620` formatted output bytes), prefixed `[u8 mode][u16 LE len][bytes]`:
  - **`1,500` strict (`mode = 0`):** `'T'` separator with `Z` or `+00:00` UTC designator
    and `0`, `3`, `6`, or `9` fractional digits.
  - **`1,500` weak (`mode = 1`):** space `' '` or `'T'` separator, with or without `Z` /
    `+00:00`, and `0`, `3`, `6`, or `9` fractional digits.
  - Covers `1970-01-01` through `2099-12-31` plus leap days (`1972`..`2096`, `2000-02-29`,
    `2024-02-29`), leap seconds (`2016-12-31T23:59:60Z`, `2016-12-31 23:59:60.500`), and
    the `9999-12-31T23:59:59.999999999Z` upper bound.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Validate header magic `"HTM1"` and non-zero `dur_count`, `ts_count`.
2. For each of the `3,000` duration strings:
   - Parse to `(secs, nanos)`.
   - `h = mix(h, secs)`, `h = mix(h, nanos)`.
   - Format into stack buffer `[0u8; 128]` via `format_duration` (ASCII `"us"`).
   - `h = mix(h, out.len())`, `h = fold_bytes(h, out)`.
3. For each of the `3,000` timestamp strings at index `ti`:
   - Parse via `parse_rfc3339` (`mode == 0`) or `parse_rfc3339_weak` (`mode == 1`) to
     `(unix_secs, nanos)`.
   - `h = mix(h, unix_secs)`, `h = mix(h, nanos)`.
   - Format into stack buffer `[0u8; 64]` cycling precision by `ti % 5`:
     `0 => Smart`, `1 => Seconds`, `2 => Millis`, `3 => Micros`, `4 => Nanos`.
   - `h = mix(h, out.len())`, `h = fold_bytes(h, out)`.
4. Verify exact consumption (`pos == data.len()`), fold `dur_count` and `ts_count`:
   - `h = mix(h, dur_count)`, `h = mix(h, ts_count)`.
   - Return `if h == REJECTED { h ^ 1 } else { h }`.

Verified bit-exact across:
1. Independent JS `humantime 2.4.0` oracle in `gen_fixture.mjs`
2. Full 203,391-byte `fixture.bin` execution of `bench_kernel.one_call` in the Blood BIR
   VM under `@budget(max_heap_allocs: 0)`

- **Hex:** `0xab3d7908184bb50f`
- **Dec:** `12339151629739341071`

## Rust Features & WASM32 Compatibility (`0` Host Imports)
- **Blood `humantime`:** `caps: []`, `0 unsafe`, `0` external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `humantime 2.4.0`:**
  - `humantime = { version = "2.4.0", default-features = false }`
  - `humantime 2.4.0` has **zero external dependencies** in `Cargo.toml`, `#![forbid(unsafe_code)]`,
    and only one optional feature (`mu`, off by default, which toggles `"us"` vs `"µs"`
    microsecond formatting).
  - Although `parse_rfc3339*` / `format_rfc3339*` use `std::time::SystemTime`, `humantime 2.4.0`
    never calls `SystemTime::now()` outside `#[cfg(test)]`: it constructs values purely in
    memory via `UNIX_EPOCH + Duration::new(secs, nanos)` and decomposes via
    `duration_since(UNIX_EPOCH)`, and enables the full 64-bit `9999-12-31T23:59:59Z` range
    on `all(target_arch = "wasm32", not(target_os = "emscripten"))`.
  - Compiles freestanding to `wasm32-unknown-unknown` with **0 host imports** under
    `lto = "fat"` (both Linux x86_64 and `wasm32-unknown-unknown` preserve full 1 ns
    `SystemTime` precision).
