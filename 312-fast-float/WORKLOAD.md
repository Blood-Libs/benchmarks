# 312-fast-float Benchmark Workload (Exact IEEE-754 `f64`/`f32` Decimal Parsing & Partial Parsing)

## Libraries Compared
- **Blood:** `fast_float` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external
  dependencies) — full 5-stage exact Daniel Lemire Eisel-Lemire pipeline:
  SWAR 8-digit chunk parsing (`std.bytes.load_u64_le` + `is_made_of_eight_digits_fast`
  + `parse_eight_digits_unrolled`), case-insensitive `±inf`/`±infinity`/`±NaN`,
  Clinger normal & disguised fast paths (`f64` & `f32`), 651-entry interleaved
  128-bit `POWER_OF_FIVE_128` Eisel-Lemire engine (`std.u64.mul_wide`), and
  exact 768-byte stack `Decimal` fallback — verified under
  `@budget(max_heap_allocs: 0)` across the entire 302,935-byte corpus in the
  Blood BIR VM.
- **Rust:** `fast-float2` `0.2.4` (`Alexhuszagh/fast-float-rust`,
  `MIT OR Apache-2.0`, 44.6M+ crates.io downloads, VCS SHA-1
  `dece2b139e3321995256c667c4fc429f6f66d50b`, `default-features = false`
  compiling `#![no_std]` with `0` dependencies) — `fast_float2::parse::<f64, _>`,
  `fast_float2::parse::<f32, _>`, and `fast_float2::parse_partial::<f64, _>`.

## Fixture (`fixture.bin`)
Deterministic compact `"FLT1"` binary bundle (**302,935 bytes / 295.83 KiB**,
SHA-256 `62431c4f302199338b51bbf045aebc869ddf1d8f7f73c1cb88b1ce3cc7ad6124`,
verified 2× byte-identical via `gen_fixture.mjs` with fixed-seed Mulberry32
PRNG `0x312f10a7`):

- **Header (16 bytes):** `"FLT1"` magic, `count = 16000` (u32 LE),
  `expected_f64_ok = 12800` (u32 LE), `expected_partial_ok = 14720` (u32 LE).
- **Records (`16,000` length-prefixed ASCII strings `[len: u16 LE, bytes]` ->
  `48,000` total float parse calls per `one_call`):**
  1. **Short integers & financial decimals (`4,480`, 28%):** signed/unsigned
     integers, 2-decimal prices, and 8–12 fractional-digit values exercising
     Clinger's fast path and SWAR 8-digit chunks.
  2. **15–17 digit scientific floats across `e-308..e+308` (`5,120`, 32%):**
     high-precision decimal scientific notation exercising 1–2 SWAR 8-digit
     chunks and the 128-bit Eisel-Lemire `POWER_OF_FIVE_128` path.
  3. **Disguised Clinger fast-path, subnormals, overflow & underflow (`1,920`,
     12%):** `1e23..9e37`, `1e11..1e17`, `f64` subnormals (`5e-324`, `3e-324`,
     `2.2250738585072009e-308`, `2.2250738585072014e-308`), max finite
     `1.7976931348623157e308`, `f32` subnormals (`7.0064923216240854e-46`,
     `1.4012984643e-45`), overflow/underflow, and >19-digit leading-zero
     inputs.
  4. **`f32` double-rounding hazards & exact binary halfways (`640`, 4%):**
     including `7.038531e-26` (exact `f32` `0x15ae43fd` vs double-rounded
     `0x15ae43fe`) and `fast-float2` `test_basic` halfway vectors.
  5. **700+ digit big-decimal fallback torture inputs (`160`, 1%):** exact
     `2^-1075` (752 digits), `2^-1075 + 1`, `3 * 2^-1075`, `f32` `2^-150`,
     `2^-150 + 1`, and upstream `test_f64_long` / `test_f32_basic` 768+ digit
     halfway tie-breakers exercising the exact stack `Decimal` fallback.
  6. **Special IEEE-754 values (`480`, 3%):** case-insensitive `±inf`,
     `±infinity`, and `±NaN` (with canonical quiet-NaN bit normalization
     `0x7ff8_0000_0000_0000` / `0x7fc0_0000` applied identically on both sides).
  7. **`parse_partial` tokens with trailing delimiters (`1,920`, 12%):**
     numbers and `inf`/`nan` followed by `,`, `;`, units, `e+`, `.5`, or
     text — rejected by full `parse`, accepted by `parse_partial` with exact
     consumed byte counts.
  8. **Pure invalid inputs (`1,280`, 8%):** empty strings, whitespace, bare
     `.`/`+`/`-`, `.e1`, `e1`, `++1.0`, non-numeric words — rejected by both
     full and partial parsers.
- All 16,000 records are deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`, `mix(h, v) = (h ^ v) * FNV_PRIME` (wrapping
`u64`).

Canonical NaN helper applied identically on both sides:
- `f64`: if `(bits & 0x7FFF_FFFF_FFFF_FFFF) > 0x7FF0_0000_0000_0000` then `0x7FF8_0000_0000_0000` else `bits`
- `f32`: if `(bits & 0x7FFF_FFFF) > 0x7F80_0000` then `0x7FC0_0000` else `bits`

For each of the `16,000` records in `one_call(fixture.bin)`:
1. Full `f64` parse (`fast_float.parse_f64_bytes` vs `fast_float2::parse::<f64, _>`):
   - `Ok(v)`: increment `ok_f64`, fold `1` and `canonical_f64_bits(v.to_bits())` into `h`.
   - `Err`: fold `0` into `h`.
2. Full `f32` parse (`fast_float.parse_f32_bytes` vs `fast_float2::parse::<f32, _>`):
   - `Ok(v)`: fold `2` and `canonical_f32_bits(v.to_bits()) as u64` into `h`.
   - `Err`: fold `0` into `h`.
3. Partial `f64` parse (`fast_float.parse_partial_f64` vs `fast_float2::parse_partial::<f64, _>`):
   - `Ok((v, consumed))`: increment `ok_partial`, fold `3`, `canonical_f64_bits(v.to_bits())`,
     and `consumed as u64` into `h`.
   - `Err`: fold `0` into `h`.
4. After all records, verify `pos == data.len()`, `ok_f64 == 12800`, and
   `ok_partial == 14720`, fold `ok_f64` and `ok_partial` into `h`, and return
   `h` (`h ^ 1` if `h == REJECTED`).

Verified 100% bit-for-bit across:
1. Exact arbitrary-precision BigInt IEEE-754 oracle in `gen_fixture.mjs`
   (additionally cross-checked against V8 `Number(s)` on all 12,800 finite `f64` records)
2. Full 302,935-byte `fixture.bin` execution of `bench_kernel.one_call` (all
   48,000 float parses) in the Blood BIR VM under `@budget(max_heap_allocs: 0)`

- **Hex:** `0xb290f284269968b4`
- **Dec:** `12867050784794699956`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `fast_float`:** `caps: []`, `0 unsafe`, `0` external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host
  imports** and **0 heap allocations** across all 48,000 parses.
- **Rust `fast-float2 0.2.4` (`default-features = false`):** `#![no_std]` with
  `0` dependencies and zero OS/FS/clock/RNG syscalls — compiles freestanding on
  `wasm32-unknown-unknown` with **0 host imports** under `lto = "fat"`.
