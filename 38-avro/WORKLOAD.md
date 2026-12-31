# 38-avro Benchmark Workload (Avro 1.11 OCF Multi-Block Decode + Rabin Fingerprint + Binary Re-encode)

## Libraries Compared
- **Blood:** `avro` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `avro.OcfReader.from_bytes`, `OcfReader.next`, `avro.rabin_fingerprint` (Parsing Canonical Form + CRC-64-AVRO), `avro.encode_into`.
- **Rust:** `apache-avro` `0.24.0` (`apache/avro-rs`, path `../../../38-avro/_upstream/avro-rs/avro`, `default-features = false`) — `apache_avro::Reader::new`, `Schema::fingerprint::<apache_avro::rabin::Rabin>()`, `apache_avro::writer::datum::GenericDatumWriter::builder(&schema).build()?.write_value_ref(...)`.
  - Note: in `apache-avro` `0.24.0`, the legacy free function `to_avro_datum` was replaced by `writer::datum::GenericDatumWriter` (with schema validation enabled by default, matching Blood `avro.encode_into`).

## Fixture (`fixture.bin`)
1 canonical Apache Avro 1.11 Object Container File (`26,035` bytes, magic `Obj\x01`, `avro.codec = "null"`, custom header metadata `bench.producer = "38-avro-fixture"`, deterministic 16-byte sync marker `10 21 32 43 54 65 76 87 98 a9 ba cb dc ed fe 0f`) containing **120** `bench.avro.EventEnvelope` records split across **3 OCF data blocks** (40 records per block).

Schema fields (`namespace: "bench.avro"`, with `doc` on the record and `default: null` on `note` to exercise PCF stripping):
- `id: long`
- `ts_ms: long`
- `level: enum LogLevel { DEBUG, INFO, WARN, ERROR }`
- `service: string`
- `ok: boolean`
- `latency_us: int`
- `tags: array<string>` (0 to 4 items, including UTF-8 accents)
- `attrs: map<string>` (0 or 1 entry per record so Rust `HashMap<String, Value>` and Blood `Vec<(str, Value)>` re-encode identical Avro binary wire bytes with zero hash-order nondeterminism)
- `payload: bytes` (48..144 deterministic bytes)
- `trace_id: fixed TraceId[16]`
- `note: union ["null", "string"]` (null on `i % 3 == 0`, UTF-8 diagnostic string otherwise)

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Reject inputs shorter than 21 bytes; open the OCF stream (`OcfReader.from_bytes` / `Reader::new`), parsing the `Obj\x01` header, metadata map, writer schema, codec (`"null"`), and 16-byte sync marker.
2. Compute the 64-bit Rabin fingerprint (`CRC-64-AVRO`) of the writer schema's Parsing Canonical Form:
   - Blood: `avro.rabin_fingerprint(schema)` (`u64`)
   - Rust: `u64::from_le_bytes(schema.fingerprint::<Rabin>().bytes)` (`8` bytes LE)
   - Reject if `fp == 0`; initialize `h = mix(FNV_OFFSET, fp)`.
   - Reference fingerprint for `fixture.bin`: `0x4450b6515e3d4342` (`4922634853305631554`).
3. Iterate all records across all 3 OCF blocks (verifying every block's trailing 16-byte sync marker). For each decoded `Value`, re-encode into canonical Avro binary datum bytes (`encode_into` / `GenericDatumWriter::write_value_ref` into a reused `Vec<u8>`) and fold `buf.len()` + every encoded byte into `h`.
4. Reject if `record_count == 0`, then return `mix(h, record_count)`.
   - Verified reference checksum on `fixture.bin`: `0x3d8753799fef7916` (`4433604140008962326`).

## WASM32 Compatibility
- **Blood:** `avro` (`caps: []`, `0 unsafe`, 0 external deps) compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust:** `apache-avro` `0.24.0` with `default-features = false` omits `snappy`/`zstandard`/`bzip`/`xz`/`derive` and switches `rand` to pure-Rust `quad-rand` (`0.2.3`, 0 dependencies) under `[target.'cfg(target_arch = "wasm32")'.dependencies]`. It still depends on `uuid` (`default-features = false, features = ["serde", "std"]`), whose `1.30.0` entry in upstream `Cargo.lock` resolves `js-sys` and `wasm-bindgen` on `wasm32`. If LTO does not eliminate every JS import on `wasm32-unknown-unknown`, the freestanding 0-import gate in `run-all.mjs` automatically classifies Rust WASM as `wasm_rust_unsupported` while the native duel and Blood freestanding WASM measurement run normally.
