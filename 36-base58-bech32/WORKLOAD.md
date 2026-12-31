# 36-base58-bech32 Benchmark Workload (Base58 + Base58Check + Bech32/Bech32m SegWit Roundtrips)

## Libraries Compared
- **Blood:** `base58_bech32` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps, pure `std.crypto.sha256`, chunked `2^32 <-> 58^5` limb engine, branchless LUT `polymod`) — `encode`/`decode`, `encode_check`/`decode_check`, `segwit_encode_v0`/`segwit_encode_v1`/`segwit_decode`.
- **Rust:** `bs58` `0.5.1` (`Nullus157/bs58-rs`, `default-features = false`, `features = ["alloc", "check"]`) + `bech32` `0.12.0` (`rust-bitcoin/rust-bech32`, `default-features = false`, `features = ["alloc"]`) — `bs58::encode`/`decode` (+ `.with_check()`), `bech32::segwit::{encode_v0, encode_v1, decode}`.

## Fixture (`fixture.bin`)
Compact deterministic little-endian binary container with 850 total codec roundtrips:
- **Header (12 bytes):** `u32 n_b58 = 400`, `u32 n_b58c = 150`, `u32 n_segwit = 300`.
- **Section A (400 Base58 records):** `[u16 len][payload]` across lengths `{20, 32, 33, 64, 100}` bytes, including leading-zero runs (1–4 zero bytes) and an all-zero 20B edge case.
- **Section B (150 Base58Check records):** `[u16 len][payload]` across lengths `{20, 21, 24, 28, 32}` bytes with Bitcoin-style leading version bytes (`0x00` P2PKH, `0x05` P2SH, `0x6f` testnet, `0x80` WIF) exercising double-SHA256 checksum generation & validation.
- **Section C (300 SegWit records):** `[u8 hrp_id][u8 ver][u8 len][program]` alternating HRPs `bc` (`0`) and `tb` (`1`), split evenly across 100× SegWit v0 20B P2WPKH (Bech32), 100× SegWit v0 32B P2WSH (Bech32), and 100× SegWit v1 32B Taproot P2TR (Bech32m).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. For each Base58 record: encode to ASCII string, decode back to bytes, reject (`REJECTED`) if `decoded != payload`, and fold `fold_str(h, encoded)` (`mix(h, len)` then each ASCII byte).
2. For each Base58Check record: encode with double-SHA256 checksum, decode & verify checksum, reject if `decoded != payload`, and fold `fold_str(h, encoded)`.
3. For each SegWit record: encode via `segwit_encode_v0` (Bech32) or `segwit_encode_v1` (Bech32m), decode via `segwit_decode`, verify `hrp`, `version`, and `program == original`, and fold `fold_str(h, encoded)`.
4. Verify all fixture bytes were consumed (`pos == data.len()`) and mix total record count (`850`) into the digest.

## WASM32 Compatibility
Both Blood `base58_bech32` (`caps: []`) and Rust `bs58` + `bech32` (`#![no_std]` + `alloc`, `sha2` with `default-features = false`) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
