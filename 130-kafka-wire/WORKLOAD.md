# 130-kafka-wire Benchmark Workload (Apache Kafka Binary Wire Protocol + RecordBatch v2 CRC32C)

## Libraries Compared
- **Blood:** `kafka_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies — `std.hash.crc32c`
  from stdlib) — `RequestHeader`, `ResponseHeader`, `ApiVersionsResponse`, `MetadataResponse`,
  `ProduceRequest`, `ProduceResponse`, `FetchResponse`, and zero-allocation `RecordBatchReader` /
  `RecordView` / `RecordHeaderIter`.
- **Rust:** `kafka-protocol` `0.19.0` (`tychedelia/kafka-protocol-rs`, `default-features = false`,
  `features = ["client", "broker"]`) + `bytes` `1.10` — `RequestHeader`, `ResponseHeader`,
  `ApiVersionsResponse`, `MetadataResponse`, `ProduceRequest`, `ProduceResponse`, `FetchResponse`,
  and `RecordBatchDecoder::decode` over zero-copy `Bytes::split_to` frames.

## Fixture (`fixture.bin`)
Deterministic binary Kafka wire session (**240,923 bytes / 235.28 KiB**, SHA-256
`2c052722aea26424647b847b97e6f29a5a7e738f9cca7bd0a766f6713762701b`) containing **190 realistic
interleaved Apache Kafka frames** (`[u8 kind, u8 api_version, u16_be reserved(0), u32_be kafka_frame_len, <Kafka wire frame>]`):

| Kind | Message | Count | Wire Bytes | Details |
|---:|---|---:|---:|---|
| `0` | `ApiVersionsResponse v3` | 40 | 9,990 B | `ResponseHeader v0` (KIP-511), 30 API keys each, flexible compact arrays + v3 tagged fields (`supported_features`, `finalized_features_epoch`, `zk_migration_ready`) |
| `1` | `MetadataResponse v9` | 30 | 67,140 B | `ResponseHeader v1` (flexible), 6 brokers + 10 topics × 4 partitions (replicas, ISR, offline replicas, leader epochs) |
| `2` | `ProduceRequest v9` | 40 | 68,448 B | `RequestHeader v2` (classic `INT16` `client_id` + tagged fields), flexible body, embedded CRC32C-verified `RecordBatch v2` with **12 records** each (480 records total; keys, values, tombstones, 3–4 unique UTF-8 headers per record) |
| `3` | `ProduceResponse v9` | 40 | 2,800 B | `ResponseHeader v1` (flexible), partition offsets, timestamps, occasional `record_errors` & `error_message` |
| `4` | `FetchResponse v11` | 40 | 91,025 B | `ResponseHeader v0` (classic, pre-v12), `aborted_transactions`, `preferred_read_replica`, embedded CRC32C-verified `RecordBatch v2` with **16 records** each (640 records total; keys, values, tombstones, 3–4 unique UTF-8 headers per record) |

Total work per `one_call`: **190 Kafka frames**, **80 CRC32C-verified RecordBatch v2 batches**,
**1,120 Records** with unique UTF-8 headers (`trace-id`, `source`, `region`, `schema-ver`).

## Parity Checksum (FNV-1a 64-bit)
Constants:
- `FNV_OFFSET = 0xcbf29ce484222325`
- `FNV_PRIME  = 0x0100000001b3`
- `REJECTED   = 0xdeadbeefdeadbeef`

Helpers:
- `mix(h, v) = ((h ^ v) * FNV_PRIME) mod 2^64`
- `mix_i16(h, x) = mix(h, x as u16 as u64)`
- `mix_i32(h, x) = mix(h, x as u32 as u64)`
- `mix_i64(h, x) = mix(h, x as u64)`
- `mix_bool(h, b) = mix(h, b ? 1 : 0)`
- `fold_bytes(h, b) = mix(h, b.len)`, then `mix(h, byte)` for each byte in `b`
- `fold_opt_bytes(h, opt) = None => mix(h, 0), Some(b) => fold_bytes(mix(h, 1), b)`

For each call (`one_call`):
1. Stream all 190 frames, validating `reserved == 0` and exact per-frame consumption (`remaining == 0`).
2. Fold `(kind, api_version)`, decoded Request/Response header fields, and every decoded message field
   in wire declaration order.
3. For every `ProduceRequest v9` and `FetchResponse v11` partition `records` payload, decode all
   embedded `RecordBatch v2` batches, verify Castagnoli CRC32C, and fold batch metadata (`magic`,
   `compression`, `records_count`) plus every decoded record (`transactional`, `control`,
   `delete_horizon`, `partition_leader_epoch`, `producer_id`, `producer_epoch`, `timestamp_type`,
   `offset`, `sequence`, `timestamp`, `key`, `value`, and all `(header_key, header_value)` pairs)
   and batch count.
4. Require `frame_count > 0` and exact EOF, then fold `mix(h, frame_count)`.

Independent JS wire oracle expected checksum (`one_call(fixture.bin)`):
- Hex: `0xc4067890fe786f41`
- Dec: `14125109845434068801`

## WASM32 Compatibility
- **Blood `kafka_wire`:** `caps: []`, `0 unsafe`, stdlib only (`std.hash.crc32c`, `std.bytes`),
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `kafka-protocol 0.19.0`:** Configured with `default-features = false, features = ["client", "broker"]`
  (omitting `gzip`/`flate2`, `zstd`, `snappy`, `lz4` C/compression backends and `messages_enums`).
  Its transitive dependency graph consists strictly of pure-Rust `bytes`, `uuid` (without `v4`/`getrandom`),
  `indexmap`, `crc-fast` (software CRC32C fallback on wasm32), and `anyhow` — targeting freestanding
  `wasm32-unknown-unknown` with **0 host imports** (no `getrandom` backend cfg required).
