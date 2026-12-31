# 269-bytesize Benchmark Workload (Disk/Memory/Traffic Size Parsing & 4-Mode Formatting)

## Libraries Compared
- **Blood:** `bytesize` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation exact integer byte-size parser (`parse_bytes_range`, `parse_bytes`) and
  IEEE-754 exact round-half-to-even formatter (`format_into`) across `Iec`, `Si`,
  `IecShort`, and `SiShort` into a stack `[u8; 64]` buffer, verified under
  `@budget(max_heap_allocs: 0)`.
- **Rust:** `bytesize` `2.9.0` (`hyunsik/bytesize` / `bytesize-rs/bytesize`, `Apache-2.0`,
  137.1M+ downloads, `default-features = false`, zero external dependencies) —
  `ByteSize::from_str` (`s.parse::<ByteSize>()`) and zero-allocation `core::fmt::Write`
  formatting into a `[u8; 64]` stack buffer via `bs.display().iec()`, `.si()`,
  `.iec_short()`, and `.si_short()`.

## Fixture (`fixture.bin`)
Deterministic compact `"BSZ1"` binary bundle (**166,243 bytes / 162.35 KiB**, SHA-256
`616feeece7de9b8ebcc7a64407b0c47eb747a6c878fbe387f89c34f175bf780b`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"BSZ1"` magic, `count = 10,000` (u32 LE), `expected_ok = 8,500`
  (u32 LE), `reserved = 0` (u32 LE).
- **Records (`10,000` length-prefixed UTF-8 strings `[len: u8, bytes]`):**
  - **8,500 valid size strings:** curated boundary, precision, tie-rounding, and
    regression cases (`"0 B"`, `"512 B"`, `"999 B"`, `"1000 B"`, `"1023 B"`, `"1024 B"`,
    `"1050 B"`, `"1150 B"`, `"1250 B"`, `"1280 B"`, `"1750 B"`, `"1792 B"`, `"4 KiB"`,
    `"1.5 GiB"`, `"256.75 MB"`, `"12.4 TB"`, `"3.25 PiB"`, `"8.125 MiB"`, `"1048576"`,
    `"2.5K"`, `"15.999 GiB"`, `"2.01 KB"`, `"1.1 EiB"`, `".5 KiB"`, `"1. KB"`,
    `"15.999999999999999999 EiB"`, `"18446744073709551615"`, `"16 EiB"`,
    `"1048524 B"`, `"1048525 B"`, `"1048575 B"`, `"999949 B"`, `"999950 B"`,
    `"1125899906842623 B"`) plus realistic disk/memory/traffic quotas across all SI/IEC
    suffixes, optional ASCII space/tab padding, raw `> 2^53` byte counts, and 1..12-digit
    decimal fractions.
  - **1,500 invalid size strings:** unknown units (`"12 XB"`, `"42 ZB"`, `"100 bytes"`,
    `"8 MiBB"`), empty/whitespace-only (`""`, `"   "`, `"\t"`), malformed syntax (`"."`,
    `".."`, `"1.3.4 KB"`, `"a124GB"`, `"-512 MB"`, `"1 000 B"`, `"+5 KB"`,
    `"+99999999999999999999"`, `"100 KB extra"`), and disallowed whitespace (`\n`, `\r`,
    `\v`, `\f`, `\u{a0}`).
  - Valid and invalid records are deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `10,000` records in `one_call(fixture.bin)`:
1. Parse the record (`bytesize.parse_bytes_range` vs `ByteSize::from_str`):
   - If `Ok(bs)`: increment `ok_count`, fold `1` and `bs.as_u64()` into `h`, then format
     `bs` in all 4 modes in order (`iec`, `si`, `iec_short`, `si_short`) into a stack
     `[u8; 64]` buffer, folding each output's length and exact UTF-8 bytes into `h`.
   - If `Err(_)`: increment `err_count` and fold `0` into `h`.
2. After all records, verify `pos == data.len()` and `ok_count == expected_ok`, fold
   `ok_count` and `err_count` into `h`, and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
166,243-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the independent
BigInt / IEEE-754 JS oracle matching `bytesize 2.9.0`:
- Hex: `0xdab7eef790c2a68a`
- Dec: `15760328168059348618`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `bytesize`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `bytesize 2.9.0` (`default-features = false`):** `#![no_std]` crate (only `core`
  + `alloc`) with **zero external dependencies** (all optional deps `arbitrary`, `deser`,
  `schemars`, `serde_core` disabled; `std` feature disabled so `ideal_unit_no_std` is
  used without `f64::ln` / libm). Compiles 100% freestanding on `wasm32-unknown-unknown`
  with **0 host imports**.
- **Formatting parity note:** Both implementations operate on the exact IEEE-754 `f64`
  value `size / unit^exp` with `rounds_up_to_unit` carry promotion and exact
  round-half-to-even formatting to 1 decimal place (including ties such as `1050 B` →
  `"1.1 kB"`, `1150 B` → `"1.1 kB"`, `1280 B` → `"1.2 KiB"`, `1792 B` → `"1.8 KiB"`).
