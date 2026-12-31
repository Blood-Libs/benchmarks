# 305-weezl-lzw Benchmark Workload (GIF LSB & TIFF MSB/Early-Change LZW Encode + Decode)

## Libraries Compared
- **Blood:** `weezl_lzw` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  reusable `weezl_lzw.Encoder` (flat `8192`-slot single-`u64` generation-stamped open-addressed
  hash table with O(1) `CLEAR`/`reset`, unrolled 1st-probe 8-bit fast path, 32-bit fast bit
  flush) and `weezl_lzw.Decoder` (8-byte-packed `u64` streaming suffix table, 64-bit LSB/MSB
  branch-free refill, 6-code burst decoding, 8-byte `store_u64_le_slice` reconstruction, O(1)
  `reset`) operating over pre-allocated `comp_buf` (`128 KiB`) and `out_buf` (`64 KiB + 64 B`)
  slices with **0 heap allocations** per warm call (proven by `@budget(max_heap_allocs: 0)` in
  `blood/kernel.blood` on the Blood BIR VM).
- **Rust:** `weezl` `0.2.1` (`image-rs/weezl`, `MIT OR Apache-2.0`, `default-features = false,
  features = ["alloc"]`, **0** runtime crate dependencies, **0** host imports on
  `wasm32-unknown-unknown`) — reusable `weezl::encode::Encoder` (`reset` + `finish` +
  `encode_bytes`) and `weezl::decode::Decoder` (`reset` + `decode_bytes`) operating over the
  exact same pre-allocated `128 KiB` / `64 KiB + 64 B` scratch slices.

## Fixture (`fixture.bin`)
Deterministic binary bundle (**352,336 bytes / 344.08 KiB**, SHA-256
`d52453d774e97d687bb97b1ab6a6944117ef9b964e20fcd8982fc7694e651d9a`, verified bit-identical
across 2× regeneration via `gen_fixture.mjs`) exercising **256 KiB of LZW encoding + 512 KiB of
LZW decoding** per call across all four major LZW profiles:

- Header: `[magic: "WLZW"][rt_count: u32_le = 4][dec_count: u32_le = 4]`
- **Part 1 — 4 Roundtrip Payloads (`[order: u8, min_size: u8, tiff: u8, 0, raw_len: u32_le, raw[raw_len]]`):**
  Encoded with `Encoder`, immediately decoded back with `Decoder`, verified byte-for-byte
  against `raw`, and folded into FNV-1a (guarantees 100% checksum parity independent of minor
  encoder dictionary/clear choices while keeping both `Encoder` and `Decoder` live).
- **Part 2 — 4 Canonical Pre-Encoded Streams (`[order: u8, min_size: u8, tiff: u8, 0, raw_len: u32_le, comp_len: u32_le, comp[comp_len]]`):**
  Decoded with `Decoder`, verified against `raw_len`, and folded into FNV-1a.

| # | Workload | Kind | BitOrder / Size / Mode | Raw Size | Compressed Size | Ratio | Profile |
|---|---|---|---|---:|---:|---:|---|
| 0 | `rt-0-gif8-sprite` | Encode + Decode | `Lsb`, `8`, Standard (GIF) | 65,536 B | ~21,284 B | 32.5% | 256×256 8-bit indexed pixel-art sprite sheet |
| 1 | `rt-1-gif4-icons` | Encode + Decode | `Lsb`, `4`, Standard (GIF) | 65,536 B | ~12,785 B | 19.5% | 256×256 4-bit (16-color) UI icon palette |
| 2 | `rt-2-tiff8-gray` | Encode + Decode | `Msb`, `8`, TIFF early-change | 65,536 B | ~37,704 B | 57.5% | 256×256 8-bit grayscale scanline image |
| 3 | `rt-3-msb8-logs` | Encode + Decode | `Msb`, `8`, Standard | 65,536 B | ~18,511 B | 28.2% | Structured ASCII HTTP/telemetry log lines |
| 4 | `dec-0-gif8-tile` | Decode only | `Lsb`, `8`, Standard (GIF) | 65,536 B | 21,344 B | 32.6% | Canonical pre-encoded GIF 8-bit sprite tile |
| 5 | `dec-1-gif4-ui` | Decode only | `Lsb`, `4`, Standard (GIF) | 65,536 B | 12,752 B | 19.5% | Canonical pre-encoded GIF 4-bit icon bitmap |
| 6 | `dec-2-msb8-logs` | Decode only | `Msb`, `8`, Standard | 65,536 B | 18,476 B | 28.2% | Canonical pre-encoded MSB 8-bit log stream |
| 7 | `dec-3-tiff8-early` | Decode only | `Msb`, `8`, TIFF early-change | 65,536 B | 37,528 B | 57.3% | Canonical pre-encoded TIFF early-change scanline |
| **Total** | **8 workloads** | **256 KiB enc + 512 KiB dec** | **All 4 LZW flavors** | **524,288 B decoded** | **352,336 B fixture** | — | Full GIF + TIFF encoder & decoder coverage |

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Verify `"WLZW"` magic and non-zero `rt_count`, `dec_count`; initialize `h = FNV_OFFSET`.
2. For each of the `rt_count` roundtrip items:
   - Encode `raw` into `comp_buf`, decode back into `out_buf`, verify exact length and
     byte-for-byte equality against `raw`.
   - Fold `dlen` (`h = (h ^ dlen) * FNV_PRIME`) and every decoded byte in `out_buf[0..dlen]`.
3. For each of the `dec_count` pre-encoded streams:
   - Decode `comp` into `out_buf`, verify `dlen == expect_len`.
   - Fold `dlen` and every decoded byte in `out_buf[0..dlen]`.
4. Verify exact consumption (`pos == data.len()`), fold `rt_count` then `dec_count`, and avoid
   `REJECTED` collision (`if h == REJECTED { h ^ 1 } else { h }`).
5. In `run_kernel(data, seed, iters)`: reuse the single `CodecSet` across all `iters`
   iterations, folding `h = (h * FNV_PRIME) ^ (payload ^ seed64 ^ i)`.

Independent JS oracle checksum (`one_call(fixture.bin)`) & Blood BIR VM verified per-stream
hashes (`dec-0: 0xeb1bd74a3a3456d6`, `dec-1: 0x7c1b4d7169efa128`, `dec-2: 0x5f6fcba4a07b429a`,
`dec-3: 0xc8f8ef8a76ac5142`):
- Hex: `0x8642a5495f08003b`
- Dec: `9674476684090802235`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `weezl_lzw`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `weezl 0.2.1`:** `default-features = false, features = ["alloc"]` (`#![no_std]` +
  `alloc`, zero runtime dependencies, zero OS/FS/clock/thread calls) — compiles cleanly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
