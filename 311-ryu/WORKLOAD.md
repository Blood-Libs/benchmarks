# 311-ryu Benchmark Workload (Ryū Shortest Exact Round-Trip IEEE-754 `f64` & `f32` Formatting)

## Libraries Compared
- **Blood:** `ryu` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  full Ulf Adams Ryū `d2s` / `f2s` with full 128-bit `DOUBLE_POW5_INV_SPLIT` /
  `DOUBLE_POW5_SPLIT` and compact L1-friendly `FLOAT_POW5_INV_SPLIT` /
  `FLOAT_POW5_SPLIT` tables, 2-multiply `(vr, vp, vm)` boundary evaluation
  (`std.u64.mul_wide`), packed `u64`/`u32`/`u16` `DIGIT_TABLE` stores, and a
  reusable 24-byte inline stack `ryu.Buffer` (`format_f64` / `format_f32`),
  verified under `@budget(max_heap_allocs: 0)`.
- **Rust:** `ryu` `1.0.23` (`dtolnay/ryu`, `Apache-2.0 OR BSL-1.0`, 1.56B+
  downloads, crates.io VCS SHA-1 `f0b52bb194befe6fd242154f2182fafd43a819b8`,
  `default-features = false` -> full 10.6 KiB lookup tables, `#![no_std]`,
  zero dependencies) — reusable stack `ryu::Buffer::new()` calling
  `buf.format(f64::from_bits(bits))` and `buf.format(f32::from_bits(bits))`.

## Fixture (`fixture.bin`)
Deterministic compact `"RYU1"` binary bundle (**128,016 bytes / 125.02 KiB**,
SHA-256 `e513c2f51021d7eca52903bab828669f449d86f783c756ee6f6a4a6db6b26277`,
verified 2× byte-identical via `gen_fixture.mjs` with fixed-seed SplitMix64
PRNG `0x3112795cafebabe`):

- **Header (16 bytes):** `"RYU1"` magic, `n_f64 = 12_000` (u32 LE),
  `n_f32 = 8_000` (u32 LE), `version = 1` (u32 LE).
- **Payload (`20,000` IEEE-754 bit patterns = `128,000` bytes):**
  - **`12,000` `f64` bit patterns (`96,000` bytes, producing `180,514` ASCII bytes, max length `24`):**
    curated edge cases (`±0.0`, `±inf`, `±qNaN`, `sNaN`, `±5e-324`, max
    subnormal, `±2.2250738585072014e-308` 24-byte extremes,
    `±1.7976931348623157e308`, `pi`, `e`, `0.3`, `0.00001`/`1e-6`, `1e16`,
    `9007199254740991.0`/`9007199254740992.0`, `looks_like_pow5` `q=22`,
    powers of 2 and 10) plus prices/metrics (~25%), exact integers (~15%),
    small decimals across the `-5 < kk <= 0` pretty boundary (~15%), full
    dynamic-range scientific exponents `-308..+308` (~25%), subnormals (~10%),
    and uniform random 64-bit patterns (~10%), Fisher-Yates shuffled.
  - **`8,000` `f32` bit patterns (`32,000` bytes, producing `76,591` ASCII bytes, max length `16`):**
    curated edge cases (`±0.0`, `±inf`, `±qNaN`, `sNaN`, `±1e-45`, max
    subnormal, `±1.1754944e-38`, `±3.4028235e38`, `0.000001`/`1e-7`,
    `1234000000000.0`/`1.234e13`, halfway ties-to-even boundaries,
    `looks_like_pow5` `q=10`, powers of 2 and 10) plus sensor/price decimals
    (~25%), exact integers (~15%), small decimals across `-6 < kk <= 0` (~15%),
    full dynamic-range exponents `-38..+38` (~25%), subnormals (~10%), and
    uniform random 32-bit patterns (~10%), Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`, `mix(h, v) = (h ^ v) * FNV_PRIME` (wrapping
`u64`).

For each `one_call(fixture.bin)`:
1. Validate header magic `"RYU1"`, `version == 1`, `n_f64 > 0`, `n_f32 > 0`,
   and exact payload length `16 + n_f64 * 8 + n_f32 * 4 == data.len()`.
2. Format every `f64` bit pattern with a reused stack `Buffer` (`buf.format_f64`
   vs `buf.format`) and fold its byte length (`mix(h, len)`) and every ASCII
   output byte into `h`.
3. Format every `f32` bit pattern with the same reused stack `Buffer`
   (`buf.format_f32` vs `buf.format`) and fold its byte length and every ASCII
   output byte into `h`.
4. Fold `n_f64` (`12000`) and `n_f32` (`8000`) into `h`, returning `h`
   (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit across:
1. Independent pure-JS BigInt `ryu 1.0.23` oracle in `gen_fixture.mjs` (plus
   V8 `Number()` / `Math.fround()` round-trip verification of all 20,000 finite
   inputs)
2. Full 128,016-byte `fixture.bin` execution of `bench_kernel.one_call` in the
   Blood BIR VM under `@budget(max_heap_allocs: 0)`

- **Hex:** `0x64ff4687d3419d9c`
- **Dec:** `7277613072032832924`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `ryu`:** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host
  imports** and **0 heap allocations** across all 20,000 floats.
- **Rust `ryu 1.0.23` (`default-features = false`):** `#![no_std]`, zero
  dependencies — compiles freestanding on `wasm32-unknown-unknown` with
  **0 host imports** under `lto = "fat"`.
