# 270-scale-codec Benchmark Workload (Polkadot / Substrate SCALE v3)

## Libraries Compared
- **Blood:** `scale_codec` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `scale_codec.ScaleReader`, `scale_codec.SliceScaleWriter`,
  `scale_codec.U128`, `scale_codec.ResultTag`, SIMD UTF-8 validation (`std.bytes.is_valid_utf8`),
  and strict canonical SCALE Compact decoding/encoding — **0 heap allocations** across the entire
  `one_call` on the real 234.55 KiB `fixture.bin` (proven under `@budget(max_heap_allocs: 0)` in
  the Blood BIR VM).
- **Rust:** `parity-scale-codec` `3.8.0` (`paritytech/parity-scale-codec`, `Apache-2.0`,
  76.0M+ downloads; `default-features = false, features = ["derive"]`, `#![no_std]` + `alloc`
  with zero OS/host imports) — `#[derive(Encode, Decode)]`, `#[codec(compact)]`, `OptionBool`,
  `DecodeAll::decode_all`, and `Encode::encode_to` into a reused `Vec<u8>` buffer (`buf.clear()`).

## Fixture (`fixture.bin`)
Deterministic Polkadot / Substrate SCALE v3 stream formatted as `Vec<Vec<u8>>` (`Compact<u32>`
count followed by `800` length-prefixed `SignedExtrinsicBatch` SCALE records, **240,181 bytes /
234.55 KiB**, min record `244 B`, max record `363 B`, **4,400** total `CallVariant` enum calls,
SHA-256 `d9d8b159de338dbe3afcdfdf51be2cde4675c535454ff83f32c710ef7bb326fa`, verified 2×
byte-identical):

| Field / Variant | SCALE Wire Representation | Coverage Highlights |
|---|---|---|
| `block_number` | `Compact<u32>` | Exercises all 4 modes: 1B (`0..=63`), 2B (`64..=16383`), 4B (`16384..=2^30-1`), 5B (`>= 2^30`, `u32::MAX`) |
| `parent_hash` | `[u8; 32]` | Fixed 32-byte Substrate block hash (no length prefix) |
| `timestamp` | `Compact<u64>` | 1B, 2B, 4B, and 5B–9B big-int encodings (including realistic ms timestamps and `u64::MAX`) |
| `total_issuance` | `Compact<u128>` | Full range across 1B–17B compact encodings up to `u128::MAX` |
| `is_finalized` | `OptionBool` (1B) | Special SCALE 1-byte `Option<bool>`: `0x00=None`, `0x01=Some(true)`, `0x02=Some(false)` |
| `dispatch_outcome` | `Result<u64, u16>` | `0x00` + 8B LE `Ok(weight)` and `0x01` + 2B LE `Err(code)` |
| `runtime_spec` | `String` | `Compact<u32>` byte length + validated UTF-8 bytes |
| `calls: Vec<CallVariant>` | `Compact<u32>` + 5–6 tagged variants | 5 variants (`4,400` calls total): `BalancesTransfer` (`0x00`), `StakingBond` (`0x01`), `UtilityBatch` (`0x02`, `Vec<u32>` + `Vec<u8>`), `SystemRemark` (`0x03`, multi-script UTF-8 + `OptionBool`), `GovernanceVote` (`0x04`) |

## Workload & Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)` invocation (Decode + Verify + Re-Encode Round-Trip):
1. Reject empty input or `record_count == 0` (`REJECTED`).
2. Read `record_count` (`Compact<u32>`) from the outer stream and fold `record_count`.
3. For each of the `800` length-prefixed records:
   - Strictly decode the entire record (`ScaleReader` + `finish()` in Blood vs
     `SignedExtrinsicBatch::decode_all` in Rust), rejecting any non-canonical compact integer,
     invalid boolean/tag, ill-formed UTF-8, or trailing byte.
   - Fold every decoded header field (`block_number`, `parent_hash`, `timestamp`,
     `total_issuance` low & high 64-bit limbs, `is_finalized` 0/1/2, `dispatch_outcome` tag &
     value, `runtime_spec` length & UTF-8 bytes, `calls.len()`) and every `CallVariant` field
     into `h`.
   - Re-encode the decoded record into a reused buffer (`SliceScaleWriter` into stack
     `[u8; 2048]` in Blood; `enc_buf.clear(); rec.encode_to(&mut enc_buf)` in Rust).
   - Verify exact byte-for-byte equality between the re-encoded bytes and the original fixture
     record slice (`REJECTED` on any mismatch).
   - Fold `encoded.len()` and every re-encoded byte into `h`.
4. Verify zero trailing bytes remain in the outer stream (`finish()` / `outer.is_empty()`).
5. Fold `total_calls` (`4,400`) and `total_reencoded_bytes`; if `h == REJECTED`, return `h ^ 1`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x779e9285bf3b43ec`
- Dec: `8619487839970345964`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `scale_codec`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports** and **0 heap
  allocations** across the entire 234.55 KiB decode + re-encode round-trip workload.
- **Rust `parity-scale-codec 3.8.0`:** Declares `#![cfg_attr(not(feature = "std"), no_std)]`
  with `extern crate alloc;`. With `default-features = false, features = ["derive"]`, its
  runtime dependencies (`arrayvec 0.7`, `byte-slice-cast 1.2.3`, `const_format 0.2.36`) are all
  pure `#![no_std]` (`parity-scale-codec-derive =3.8.0` and `impl-trait-for-tuples 0.2.3` are
  compile-time proc-macros), `Output for Vec<u8>` is enabled directly in `no_std`, and `Error`
  compiles as a zero-sized type without `chain-error`. Both native Linux x86_64 and freestanding
  `wasm32-unknown-unknown` compile cleanly with **0 host imports**.
- **Important SCALE detail:** In `parity-scale-codec 3.8.0`, `Option<bool>` uses the generic
  2-byte `Option<T>` impl (`[0x01, 0x01]` / `[0x01, 0x00]`), whereas the spec's compact 1-byte
  `Option<bool>` (`0x00=None, 0x01=Some(true), 0x02=Some(false)`) is represented by the
  first-class `parity_scale_codec::OptionBool` shim type used in `rust/src/kernel.rs`.
