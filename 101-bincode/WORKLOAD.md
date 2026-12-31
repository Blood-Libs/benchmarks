# 101-bincode Benchmark Workload (Bincode v2 `standard()` + v1 `legacy()` Roundtrip)

## Libraries Compared
- **Blood:** `bincode` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `bincode.Encode`,
  `bincode.EncodeSlice`, `bincode.Decode`, `bincode.encode_to_vec`, `bincode.encode_into_slice`,
  `bincode.decode_from_slice` with `Config.standard()` and `Config.legacy()`.
- **Rust:** `bincode` `2` (`default-features = false`, `features = ["alloc", "derive"]`) —
  `#[derive(bincode::Encode, bincode::Decode)]`, `bincode::encode_to_vec`,
  `bincode::encode_into_slice`, `bincode::decode_from_slice` with `bincode::config::standard()`
  and `bincode::config::legacy()`.

## Fixture (`fixture.bin`)
Deterministic little-endian binary stream (`82,618` bytes, SHA-256
`cdf003cd1978b9243b36df74caf13dcb81ab324b49a4186de366c2b987842c6f`) describing **360 realistic
`EventRecord` entries** covering every major Bincode v2 & v1 wire type:
- `id: u64` (1-byte `0..=250`, 3-byte `251..=65535`, 5-byte `u32`, 9-byte `u64::MAX`)
- `delta: i64` (ZigZag varints covering `0`, `±1`, `±125`, `±126`, and ±large 64-bit values)
- `seq: u32`, `temp_milli: i32`, `flags: u16`
- `score: f64`, `ratio: f32` (finite deterministic IEEE 754 binary64/binary32 values)
- `active: bool` (`0`/`1`)
- `badge: char` (raw 1..=4-byte UTF-8 Unicode scalars: ASCII, `é`, `α`, `文`, `⚡`, `🚀`, `🦀`)
- `mac: [u8; 6]` (fixed-size byte array with no length prefix)
- `label: str` (short SSO `<= 23B` and longer `> 23B` ASCII + multibyte UTF-8 strings)
- `tags: Vec<str>` (0–4 tags per record)
- `samples: Vec<i32>` (4–23 signed samples per record, mixing 1-byte and multi-byte ZigZag ints)
- `opt_note: Option<str>` (`None` / `Some`, 1-byte tag in both `standard()` and `legacy()`)
- `kind: EventKind` (4-variant enum: `OrderPlaced`, `MetricSample`, `AuditAlert`, `Heartbeat` —
  `u32` varint discriminant in `standard()`, 4-byte LE fixint in `legacy()`)
- `payload: Vec<u8>` (16–96 raw bytes)

Total emitted wire bytes per call: `70,696` B (`standard()`) + `98,634` B (`legacy()`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Parse all 360 `EventRecord` items from `fixture.bin`.
2. For each record:
   - **Phase 1 (`standard()`):** `encode_to_vec` -> fold byte length and all wire bytes ->
     `decode_from_slice` -> verify `bytes_read == len` and full bit-exact structural equality ->
     mix decoded `id`, `delta as u64`, `seq as u64`, `score.to_bits()`.
   - **Phase 2 (`legacy()`):** zero-alloc `encode_into_slice` into reusable `[u8; 2048]` ->
     fold byte length and all wire bytes -> `decode_from_slice` -> verify `bytes_read == len` and
     full bit-exact structural equality -> mix decoded `(temp_milli as u32) as u64`, `flags as u64`,
     `ratio.to_bits() as u64`, `badge as u64`.
3. Verify all fixture bytes were consumed (`pos == data.len()`) and mix `record_count` (`360`).

Independent JS wire oracle expected checksum (`one_call(fixture.bin)`):
- Hex: `0x0b2a85b6d6fbca13`
- Dec: `804602503776422419`

## WASM32 Compatibility
Both Blood `bincode` (`caps: []`, `0 unsafe`) and Rust `bincode` `2` (`default-features = false`,
`features = ["alloc", "derive"]`, `#![no_std]` + `alloc`) compile to freestanding
`wasm32-unknown-unknown` with **0 host imports**.
