# 37-postcard Benchmark Workload (Postcard Wire Serialization + COBS Framing + Roundtrip Verification)

## Libraries Compared
- **Blood:** `postcard` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — typed `postcard.Encode`/`postcard.Decode` impls, `postcard.to_stdvec_cobs`, `postcard.from_bytes_cobs`.
- **Rust:** `postcard` `2.0.0-rc.6` + `postcard-cobs` `0.3.0-rc.6` (`jamesmunns/postcard`, `default-features = false`, `features = ["alloc"]`) + `serde` `1.0.228` (`default-features = false`, `features = ["derive", "alloc"]`) — `#[derive(Serialize, Deserialize)]`, `postcard_cobs::to_vec_cobs`, `postcard_cobs::from_bytes_cobs`.

> **Upstream API note (`postcard` 2.0-rc.6):** In `jamesmunns/postcard` v2 (`2.0.0-rc.6`), COBS framing moved from `postcard::to_allocvec_cobs` / `postcard::from_bytes_cobs` into the sibling workspace crate `postcard-cobs` (`postcard_cobs::to_vec_cobs` / `postcard_cobs::from_bytes_cobs`). Both `postcard` and `postcard-cobs` are `#![no_std]` + `alloc` and produce identical wire bytes and `0x00`-terminated COBS frames to Blood's `postcard.to_stdvec_cobs` / `postcard.from_bytes_cobs`.

## Fixture (`fixture.bin`)
Compact deterministic little-endian binary stream describing **200 heterogeneous IoT/RPC `TelemetryRecord` entries**:
- `id: u64` (full LEB128 varint range from 1-byte `0` to 10-byte `u64::MAX`)
- `delta: i64` (ZigZag varints covering `0`, `-1`, `-64`, `-65`, and ±large 64-bit deltas)
- `seq: u32`, `temp_milli: i32`, `flags: u16`, `active: bool`
- `label: str` (ASCII + multibyte UTF-8 strings)
- `tags: Vec<str>` (0–4 tags per record)
- `samples: Vec<i32>` (4–23 signed samples per record)
- `opt_note: Option<str>` (`None` / `Some`)
- `payload: Vec<u8>` (16–80B with embedded/consecutive/trailing `0x00` bytes, plus 270B non-zero payloads and 254B non-zero + trailing `0x00` payloads exercising COBS `0xFF` continuation blocks)

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Parse all 200 records from the binary fixture stream.
2. For each record:
   - Serialize in Postcard wire format and COBS-frame with trailing `0x00` sentinel (`to_stdvec_cobs` / `postcard_cobs::to_vec_cobs`).
   - Fold the exact COBS frame length and every emitted COBS byte into the running FNV-1a digest (`fold_bytes(mix(h, cobs.len()), cobs)`), proving byte-for-byte wire & COBS parity between Blood and Rust.
   - Decode back from the COBS frame (`from_bytes_cobs`) and verify full field-by-field structural equality (`decoded == rec`); reject (`REJECTED`) on any mismatch.
3. Verify all fixture bytes were consumed (`pos == data.len()`) and mix `record_count` (`200`) into the digest.

## WASM32 Compatibility
Both Blood `postcard` (`caps: []`) and Rust `postcard` + `postcard-cobs` + `serde` (`#![no_std]` + `alloc`, `default-features = false`) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
