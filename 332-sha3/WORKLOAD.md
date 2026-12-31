# Workload — `332-sha3` (Blood `sha3` vs Rust `sha3 0.12.0`)

## Scope & Parity Note
- **Rust crate:** `sha3 = { version = "=0.12.0", default-features = false }` (`RustCrypto/hashes`, MIT OR Apache-2.0, pure `#![no_std]`, **0 host imports** on `wasm32-unknown-unknown`).
- **Blood package:** `sha3` (`caps: []`, `0 unsafe`, 0 external deps, **0 heap allocations**).
- Upstream `sha3 0.12.0` moved `Shake128`/`Shake256` into the separate `shake` crate (PR #869) and `CShake`/`TurboShake` into `cshake`/`turboshake` (PR #815). To maintain a strict single-crate apples-to-apples speed and WASM binary-size comparison against pinned `sha3 = "=0.12.0"`, this benchmark exercises the complete `sha3 0.12.0` public surface: `Sha3_224`, `Sha3_256`, `Sha3_384`, `Sha3_512`, `Keccak224`, `Keccak256` (Ethereum-style ABI/tx hashing), `Keccak384`, `Keccak512`, and `Keccak256Full` (full 200-byte sponge extraction). The Blood `sha3` package also provides `Shake128/256`, `CShake128/256`, and `TurboShake128/256`, verified in its unit and property test suites.

## Fixture Format (`fixture.bin`)
Generated deterministically by `gen_fixture.mjs` (69,392 bytes total, 240 records, **1,198,144 bytes / 1.14 MiB** hashed per `one_call`):
- **Header (16 bytes):** magic `"SH3B"`, `record_count: u32 LE` (240), `pool_len: u32 LE` (65,536), `reserved: u32 LE` (0).
- **Record Table (`240 * 16 = 3,840` bytes):** each 16-byte record specifies `(alg: u8, chunks: u8, pad: u16, msg_off: u32, msg_len: u32, split_seed: u32)`.
  - `alg` in `0..=8`: weighted cycle across `Sha3_256` (0), `Sha3_512` (1), `Keccak256` (2), `Sha3_224` (3), `Sha3_384` (4), `Keccak224` (5), `Keccak384` (6), `Keccak512` (7), `Keccak256Full` (8).
  - `chunks` in `{1, 2, 3, 5}`: one-shot, 2-way split, 3-way uneven split, and stride-based multi-chunk streaming across rate boundaries (`17..215` B steps).
  - Buffer size tiers: small (`32 B`, `64 B`, `136 B`, `256 B`), medium (`1 KiB`, `4 KiB`), and large (`16 KiB`, `64 KiB`).
- **Payload Pool (65,536 bytes):** deterministic SplitMix64 stream (`seed = 0x534e_4950_4552_0332`).

## Checksum Formula (Anti-Cheat FNV-1a)
- Constants: `FNV_PRIME = 0x0100_0000_01b3`, `FNV_OFFSET = 0xcbf2_9ce4_8422_2325`, `REJECTED = 0xdead_beef_dead_beef`.
- For every record `r` in `0..record_count`:
  - Reuse a stack-allocated hasher per algorithm (`finalize_reset()`, 0 heap allocations).
  - Feed `msg` in `chunks` splits and extract the full digest (`28`, `32`, `48`, `64`, or `200` bytes).
  - Fold every single digest byte via `fold_bytes(h, digest)` (`for b in digest: h = (h ^ b) * FNV_PRIME`), then `h = mix(h, alg)` and `h = mix(h, msg_len)`.
- Finalize `one_call` with `h = mix(h, record_count)` and `h = mix(h, pool_len)`.
- Independent OpenSSL (`node:crypto`) + reference Keccak oracle checksums:
  - Main fixture (`fixture.bin`, 240 records): `0xcb76_272d_f692_6388`
  - Embedded smoke fixture (`bench_kernel_smoke`, 18 records): `0x64c1_b7c4_52b9_52be`
- Outer loop `run_kernel(data, seed, iters)`: standard `HARNESS.md` fold.
