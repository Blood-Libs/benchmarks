# 184-lzfse-lzss Benchmark Workload (Apple LZFSE v2/v1 + LZVN + Raw)

## Libraries Compared
- **Blood:** `lzfse_lzss` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  reusable `lzfse_lzss.LzfseDecoder` (`decode_into` over a pre-reserved `Vec<u8>` via
  `std.Vec.write_spare_u8` / `std.bytes.SpareWriter.copy_within` SIMD overlap-safe match copy)
  executing **0 heap allocations** per warm call across all five Apple LZFSE magic blocks
  (`bvx2`, `bvx1`, `bvxn`, `bvx-`, `bvx$`), proven by `@budget(max_heap_allocs: 0)` in the Blood
  BIR VM.
- **Rust:** `lzfse_rust` `0.2.1` (`shampoofactory/lzfse_rust`, `MIT OR Apache-2.0`, **0** runtime
  dependencies, explicit `target_pointer_width = "32"` support, **0** host imports on
  `wasm32-unknown-unknown`) — reusable `lzfse_rust::LzfseDecoder::default()` calling
  `decoder.decode_bytes(stream, &mut out)` into a pre-reserved `Vec<u8>` (the reusable decoder
  backing `lzfse_rust::decode_bytes`).

## Fixture (`fixture.bin`)
Deterministic binary stream (**177,876 bytes / 173.71 KiB** compressed, **610,304 bytes / 596.00 KiB**
uncompressed, SHA-256 `1be448380c8fca5b7f7751f612c8a3f69aae760b0a2b41573d7f9577ad27a902`, verified
identical across 2× regeneration via `gen_fixture.mjs`) framed as
`[count: u32_le = 8]` followed by 8 length-prefixed Apple LZFSE streams `[clen: u32_le][bytes[clen]]`:

| # | Stream | Block Magic | Uncompressed | Compressed | Ratio | Profile |
|---|---|---|---:|---:|---:|---|
| 0 | `0-json-telemetry` | `bvx2` | 139,264 B | 30,968 B | 22.2% | JSON API telemetry & traces (multi-block FSE v2 + VLC weights) |
| 1 | `1-source-code` | `bvx2` | 118,784 B | 12,646 B | 10.6% | Source code / codec kernels (FSE v2 4-way literals + L/M/D) |
| 2 | `2-server-logs` | `bvx2` | 114,688 B | 22,967 B | 20.0% | Repetitive structured server logs (FSE v2) |
| 3 | `3-binary-frames` | `bvx1` | 73,728 B | 41,045 B | 55.7% | 32-byte binary telemetry frames (FSE v1 raw 722B weight tables) |
| 4 | `4-config-manifest` | `bvx1` | 57,344 B | 7,586 B | 13.2% | INI/manifest configuration profiles (FSE v1) |
| 5 | `5-lzvn-records` | `bvxn` | 36,864 B | 11,932 B | 32.4% | Delimited ASCII records (LZVN `SmlD`/`MedD`/`LrgD`/`PreD`/`L`/`M`) |
| 6 | `6-lzvn-rle-mix` | `bvxn` | 24,576 B | 5,628 B | 22.9% | Mixed overlap RLE (`dist=1,2,3,4`) + literal bursts (LZVN) |
| 7 | `7-raw-entropy` | `bvx-` | 45,056 B | 45,068 B | 100.0% | Incompressible high-entropy binary payload (Raw `bvx-`) |
| **Total** | **8 streams** | **All 5 magics** | **610,304 B** | **177,876 B** | **29.1%** | Every stream terminated by `bvx$` (`0x24787662`) |

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Read `count: u32_le` at offset `0` (`count == 8`), initialize `h = FNV_OFFSET`, allocate one
   reusable decoder and one reusable output `Vec<u8>` (`with_capacity(262_144)`).
2. For each of the `count` length-prefixed LZFSE streams:
   - Clear `out`, decompress the stream into `out`.
   - Fold `out.len()` (`h = (h ^ out.len()) * FNV_PRIME`).
   - Fold every uncompressed byte (`for b in out { h = (h ^ b) * FNV_PRIME }`).
3. Verify exact consumption (`pos == data.len()`), fold `count`, and avoid `REJECTED` collision
   (`if h == REJECTED { h ^ 1 } else { h }`).
4. In `run_kernel(data, seed, iters)`: reuse the single decoder and output buffer across all
   `iters` iterations, folding `h = (h * FNV_PRIME) ^ (payload ^ seed ^ i)`.

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0xfa77c5901edfb2c7`
- Dec: `18048111254494491335`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `lzfse_lzss`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `lzfse_rust 0.2.1`:** **0** runtime crate dependencies (only dev-dependency `version-sync`),
  no OS/filesystem/clock/thread/RNG calls, explicit `#[cfg(target_pointer_width = "32")]` bit
  reader/writer and allocator code paths — compiles cleanly to freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
