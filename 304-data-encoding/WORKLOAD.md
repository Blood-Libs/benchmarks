# 304-data-encoding Benchmark Workload (RFC 4648 Multi-Codec Encode/Decode + Error Parity)

## Libraries Compared
- **Blood:** `data_encoding` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  specialized SIMD (`u8x32`/`u8x16`) fast paths for Muła-Lemire Base64 / Base64URL, direct
  76-character CRLF SIMD Base64 MIME, nibble-LUT Hex (strict & case-insensitive), and
  20B↔32B Base32 / Base32hex using reusable stack scratch buffers (`32 KiB` encoded +
  `17 KiB` decoded) — **0 heap allocations** across all 121 valid payloads and 120 invalid
  inputs, proven under `@budget(max_heap_allocs: 0)` in the Blood BIR VM.
- **Rust:** `data-encoding` `2.12.0` (`ia0/data-encoding`, `MIT`, VCS SHA-1
  `3dbc50e85c25cb4782552c6e84d0079a8a2b0c12`, `default-features = false, features = ["alloc"]`,
  `0` external dependencies) — exact same in-place `encode_mut` + `decode_mut` hot loop
  with identical reusable stack scratch buffers (`[0u8; 32768]` + `[0u8; 17408]`, 0 heap
  allocations per call).

## Fixture (`fixture.bin`)
Deterministic binary framing (`DE34` magic + `u16 LE` counts + `(codec_id: u8, len: u16 LE, bytes)`
records; **241,911 bytes / 236.24 KiB**, SHA-256
`7d16a9c1c5c6b8e49930e65a281875768961cdc1957804e30e669376e3d3ef2b`, verified 2× identical
via `gen_fixture.mjs` with deterministic Mulberry32 PRNG seeded with `0x3040_4648`):

- **121 valid binary payloads (`0..=16,384` B each, `229,843` B raw total → `372,283` B encoded → `229,843` B decoded)** distributed round-robin across 7 built-in encodings:
  - `0`: `BASE64` (padded RFC 4648 §4)
  - `1`: `BASE64URL_NOPAD` (unpadded RFC 4648 §5)
  - `2`: `BASE32` (padded RFC 4648 §6)
  - `3`: `BASE32HEX_NOPAD` (unpadded RFC 4648 §7)
  - `4`: `HEXLOWER` (strict lowercase hexadecimal)
  - `5`: `HEXUPPER_PERMISSIVE` (uppercase encode, case-insensitive decode)
  - `6`: `BASE64_MIME` (76-char `\r\n` wrapped RFC 2045 Base64)
- **120 invalid decode inputs** covering all 7 codecs and all 4 `DecodeKind` variants:
  - `31` `DecodeKind::Length`
  - `64` `DecodeKind::Symbol`
  - `11` `DecodeKind::Trailing`
  - `14` `DecodeKind::Padding`

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

In `one_call(fixture.bin)`:
1. Verify magic `DE34`, read `valid_count` and `invalid_count`.
2. For each of the 121 valid records `(codec_id, payload)`:
   - Encode with `enc.encode_mut(payload, &mut enc_buf[..elen])`; fold `codec_id`, `elen`,
     and all encoded bytes into `h`; accumulate `total_enc`.
   - Decode with `enc.decode_mut(&enc_buf[..elen], &mut dec_buf[..dlen])`; verify exact
     roundtrip (`dec_buf[..written] == payload`); fold `written` and all decoded bytes into
     `h`; accumulate `total_dec`.
3. For each of the 120 invalid records `(codec_id, bad)`:
   - Run `decode_len` + `decode_mut`, asserting failure; map `DecodeKind` (`Length=1`,
     `Symbol=2`, `Trailing=3`, `Padding=4`); fold `(codec_id, kind_code, error.position,
     partial.read, partial.written)` into `h`.
4. Verify full fixture consumption (`pos == data.len()`), fold `valid_count`,
   `invalid_count`, `total_enc`, and `total_dec` into `h`, returning `h` (`h ^ 1` if `h == REJECTED`).

Verified **100% bit-for-bit** between the Blood BIR VM (`bench_kernel.run_kernel(fixture.bin, 0, 1)`
under `@budget(max_heap_allocs: 0)`) and the independent JS BigInt oracle mirroring
`data-encoding 2.12.0`:
- Hex: `0x823dfb4d56f1c8d9`
- Dec: `9384933508099721433`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `data_encoding` (`v0.1.0`):** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `data-encoding` `2.12.0`:** Compiled with `default-features = false, features = ["alloc"]`
  (`#![no_std]` + `alloc`, 0 external dependencies) — compiles 100% freestanding on
  `wasm32-unknown-unknown` with **0 host imports**.
