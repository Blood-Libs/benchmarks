# 34-bson Benchmark Workload (BSON 1.1 Zero-Copy RawDocument Lookup + Full Decode/Re-encode)

## Libraries Compared
- **Blood:** `bson` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `bson.RawDocument.from_bytes_validated`, `get_i32`/`get_str_bytes`/`get_object_id`, `bson.decode`, `bson.encode`.
- **Rust:** `bson` `3.1.0` (`mongodb/bson-rust`, `default-features = false`, `features = ["compat-3-0-0"]`) — `bson::RawDocument::from_bytes`, `get_i32`/`get_str`/`get_object_id`, `bson::Document::from_reader`, `Document::to_vec`.

## Fixture (`fixture.bin`)
80 concatenated canonical BSON 1.1 binary documents (~36 KiB total), each starting with its own standard BSON 4-byte `i32 LE` length envelope (standard `.bson` archive framing). Every document exercises all 12 core BSON 1.1 types: `ObjectId`, `Int32`, `String` (UTF-8), `Double`, `Boolean`, `DateTime`, `Int64`, `Timestamp`, `Null`, `Binary` (Generic subtype `0x00`), nested `EmbeddedDocument`, and `Array` (with canonical decimal keys `"0"`, `"1"`, ...).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each framed BSON document in `fixture.bin`:
1. **Zero-copy `RawDocument` query phase:** wrap the document slice as `RawDocument` (`from_bytes_validated` in Blood / `from_bytes` in Rust) and query 3 typed keys directly without decoding the full document:
   - `"seq"` (`Int32`) → fold `(seq as i64) as u64`.
   - `"name"` (`String`) → fold byte length + UTF-8 bytes.
   - `"_id"` (`ObjectId`) → fold all 12 raw bytes.
2. **Full `Document` decode + canonical re-encode phase:** decode the full `Document` (preserving insertion order), re-encode to BSON 1.1 bytes, assert byte-for-byte canonical roundtrip (`reencoded == doc_bytes`), and fold `reencoded.len()` + every encoded byte into FNV-1a.
3. Mix total `doc_count` at the end.

## WASM32 Compatibility
- **Blood:** `bson` (`caps: []`, `0 unsafe`, 0 external deps) compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust:** `mongodb/bson-rust` `3.1.0` unconditionally declares `js-sys`, `uuid/js`, and `getrandom/wasm_js` under `[target.'cfg(all(target_arch = "wasm32", target_os = "unknown"))'.dependencies]` (for `ObjectId::new()` / `DateTime::now()`), which introduces JS host imports (`wasm_rust_unsupported` under the freestanding 0-import gate; the native duel and Blood freestanding WASM measurement run normally).
