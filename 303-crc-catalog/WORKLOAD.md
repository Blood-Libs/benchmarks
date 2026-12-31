# Benchmark Workload — `303-crc-catalog` (`crc_catalog` vs `crc 3.4.0`)

## What It Measures

End-to-end throughput of parameterized **CRC-8 / CRC-16 / CRC-32 / CRC-64**
checksum calculation across both **one-shot** (`Crc.checksum`) and **irregular
chunked streaming** (`Crc.digest` + `Digest.update` + `Digest.finalize`), plus
custom initial-value streaming (`digest_with_initial`), across all 4 container
widths and both reflected and non-reflected polynomials:

1. `CRC_32_ISO_HDLC` (IEEE 802.3 / ZIP / PNG, `width=32`, reflected)
2. `CRC_32_ISCSI` (Castagnoli / CRC-32C, `width=32`, reflected)
3. `CRC_64_XZ` (`width=64`, reflected)
4. `CRC_64_NVME` (NVM Express 2.0, `width=64`, reflected)
5. `CRC_16_MODBUS` (`width=16`, reflected)
6. `CRC_16_XMODEM` (`width=16`, non-reflected)
7. `CRC_8_SMBUS` (`width=8`, non-reflected)
8. `CRC_8_AUTOSAR` (`width=8`, non-reflected)

Each `one_call(fixture.bin)` processes **2.016 MiB** of deterministic CRC input:
- **Pass A (One-shot, 1.0 MiB):** full 128 KiB payload through all 8 algorithms.
- **Pass B (Chunked streaming, 1.0 MiB):** full 128 KiB payload split into
  irregular deterministic chunk sizes cycling through
  `[1, 3, 7, 15, 16, 17, 31, 63, 64, 127, 257, 509, 1021, 2053, 4099, 8191]`
  bytes, exercising unaligned loads, 1–15 B scalar tails, 16 B slicing-by-16
  loops, and 1,024 B 4-way parallel lanes. Every algorithm asserts
  `stream_crc == oneshot_crc` (returning `REJECTED` on any mismatch).
- **Pass C (Custom initial values, 16 KiB):** `digest_with_initial` over
  `payload[37..4133]` across `CRC_32_ISO_HDLC` (`0x1234_5678`), `CRC_64_XZ`
  (`0x0123_4567_89ab_cdef`), `CRC_16_XMODEM` (`0xbeef`), and `CRC_8_SMBUS`
  (`0x5a`).

## Fixture Format (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (zero `Math.random()`, zero
timestamps):

- **Size:** `131,088` bytes (`16`-byte header + `131,072`-byte payload)
- **SHA-256:** `c2cb54e306c1842f816f63805e9e02fb11142777e56f244e8555e1d40b9e9cb4`
- **Header (16 B):**
  - `0..4`: ASCII magic `"CRC1"`
  - `4..8`: `u32` LE `payload_len` (`131072`)
  - `8..12`: `u32` LE `schedule_len` (`16`)
  - `12..16`: `u32` LE `version` (`1`)
- **Payload (128 KiB):** SplitMix64 PRNG seeded with `0x534e495045520303`.

## Checksum Formula (FNV-1a 64-bit)

Starting from `h = 0xcbf29ce484222325` (`FNV_OFFSET`) with `P = 0x0100000001b3`:
- For each of the 8 algorithms in order `(CRC_32_ISO_HDLC, CRC_32_ISCSI,
  CRC_64_XZ, CRC_64_NVME, CRC_16_MODBUS, CRC_16_XMODEM, CRC_8_SMBUS,
  CRC_8_AUTOSAR)`:
  - `h = mix(h, oneshot as u64)`
  - `h = mix(h, stream as u64)`
- Then fold the 4 `digest_with_initial` results (`u32`, `u64`, `u16`, `u8`) as `u64`.
- Then `h = mix(h, payload_len as u64)`.
- Independent JS BigInt oracle `one_call(fixture.bin)`:
  **`10650458534151568315`** (`0x93ce079bb721bbbb`).

## Implementation & Fairness Notes

- **Rust (`crc = "=3.4.0"`):**
  - Uses the crate's default idiomatic `const` API: `Crc::<W>::new(&ALG)`
    (which selects `DefaultImpl = Table<1>`, 256-entry byte-wise lookup table,
    pure `#![no_std]` + `#![forbid(unsafe_code)]`).
  - Note that `crc 3.4.0` also offers an opt-in `Crc::<W, Table<16>>::new(&ALG)`
    type parameter; here both Blood (`CrcN.new(ALG)`) and Rust (`Crc::<W>::new(&ALG)`)
    are benchmarked via their default idiomatic `const` constructors.
  - Because `crc-catalog 2.4.0` predates RevEng's `CRC-64/NVME` entry,
    `CRC_64_NVME` is defined as an identical `const crc::Algorithm<u64>` struct
    in `rust/src/kernel.rs` (built-in in Blood's `crc_catalog`).
  - Compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.
- **Blood (`crc_catalog 0.1.0`):**
  - Uses `CrcN.new(ALG)` as `const` calculators (`caps: []`, `0 unsafe`,
    zero external deps, zero heap allocations).
  - Pure Blood software slicing-by-16 + 4-way parallel slicing-by-8 using
    unaligned `std.bytes.load_u64_le` word reads (no hardware `pclmulqdq` /
    `crc32` intrinsics), freestanding `wasm32-unknown-unknown` compatible with
    **0 host imports**.
