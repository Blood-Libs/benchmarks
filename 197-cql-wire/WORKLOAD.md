# 197-cql-wire Benchmark Workload (Apache Cassandra / ScyllaDB CQL v4 Binary Protocol)

## Libraries Compared
- **Blood:** `cql_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `FrameIter`, `FrameExtensionsView`, `StringMultimapIter`, `ErrorView`,
  `EventView`, `ResultView`, `RowsMetadataView`, `ColumnSpecIter`, `RowsIter`, `RowView`,
  and `CellIter` — **0 heap allocations** across the entire `one_call` on the real
  250.65 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `scylla-cql` `3.0.0` (`scylladb/scylla-rust-driver`, MIT OR Apache-2.0,
  `default-features = false`, `bytes = "1.10"`) — `parse_response_body_extensions`,
  `Response::deserialize`, `DeserializedMetadataAndRawRows::metadata()`, and
  `RawRowIterator::new(rows.rows_count(), specs, FrameSlice::new(rows.raw_rows()))`.

## Fixture (`fixture.bin`)
Deterministic contiguous CQL Native Protocol v4 binary response stream (**256,665 bytes /
250.65 KiB**, SHA-256 `753118ff860e7a4368fa31968ed4bd41ad14fa2f7c5f0e5dada67c7fc7ec38f3`)
containing **26 spec-compliant CQL v4 response frames** (100% decodable by `scylla-cql 3.0.0`):

1. **`SUPPORTED (0x06)`** — 3 server capability keys (`CQL_VERSION`, `COMPRESSION`, `PROTOCOL_VERSIONS`).
2. **`READY (0x02)`** — connection ready handshake acknowledgement.
3. **`RESULT::SetKeyspace (0x08 / 0x0003)`** — active keyspace `"telemetry"`.
4. **`RESULT::SchemaChange (0x08 / 0x0005)`** — `CREATED TABLE telemetry.sensor_readings`.
5. **`EVENT (0x0C, stream -1)`** — `STATUS_CHANGE UP 10.42.0.7:9042`.
6. **`ERROR (0x00)`** — `UNAVAILABLE (0x1000)` (`LOCAL_QUORUM`, `required = 2`, `alive = 1`).
7. **20× `RESULT::Rows (0x08 / 0x0002)`** — 120 rows per frame (**2,400 rows**, **19,200 cells**)
   over `telemetry.sensor_readings` with `GLOBAL_TABLES_SPEC (0x0001)`, `HAS_MORE_PAGES (0x0002)`
   with deterministic 16-byte `paging_state` on pages `0..18` (`NoMorePages` on page 19),
   and **8 typed columns** including periodic `NULL`s:
   - `event_id: bigint` (`0x0002`, 8B BE `i64`)
   - `shard_id: int` (`0x0009`, 4B BE `i32`)
   - `region_code: text` (`0x000D`, UTF-8 string + periodic `NULL`)
   - `metric_value: double` (`0x0007`, 8B BE IEEE-754 `f64`)
   - `confidence: float` (`0x0008`, 4B BE IEEE-754 `f32` + periodic `NULL`)
   - `is_anomaly: boolean` (`0x0004`, 1B `0`/`1`)
   - `trace_uuid: uuid` (`0x000C`, 16B UUIDv4)
   - `payload_digest: blob` (`0x0003`, 16–28B binary digest + periodic `NULL`)

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each CQL v4 response frame in `fixture.bin`:
1. Parse and validate 9-byte header (`raw_version == 0x84`, `flags`, `stream: u16`, `opcode`, `length`)
   and fold all 5 fields.
2. Parse response body extensions (`tracing_id`, `warnings`, `custom_payload`) and fold presence/counts.
3. Dispatch on opcode:
   - `READY`: fold `0x0200`.
   - `SUPPORTED`: fold `0x0600`, `options.len()`, plus commutative `(acc_xor, acc_sum)` over per-key
     FNV-1a hashes (so Rust's randomized `HashMap` iteration order matches Blood's zero-alloc wire-order
     `StringMultimapIter` deterministically).
   - `ERROR`: fold `0x0000`, `code`, `message`, and for `UNAVAILABLE (0x1000)`: `consistency`, `required`, `alive`.
   - `EVENT`: fold `0x0C00`, event tag, subtype tag, IPv4/IPv6 octets, and port.
   - `RESULT::Void` / `SetKeyspace` / `SchemaChange`: fold kind tag + keyspace/change_type/target/object.
   - `RESULT::Rows`: fold `0x0802`, `paging_state` flag + bytes, `col_count`, every column's
     `(keyspace, table, name, wire_type_id)`, `row_count`, and every cell across all 2,400 rows
     (`0` for `NULL`, `1 + fold_bytes(cell)` for non-null bytes).
4. At EOF verify `frame_count > 0` and fold `frame_count` (`26`), `total_rows` (`2400`), `total_cells` (`19200`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)` on the full 256,665-byte
`fixture.bin`) verified checksum (`one_call(fixture.bin)`):
- Hex: `0x9f5f652ad2131278`
- Dec: `11484008809405551224`

## Parity & WASM32 Compatibility Notes
- **Blood `cql_wire`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports** and executes the entire 250.65 KiB
  fixture with **0 heap allocations** (`@budget(max_heap_allocs: 0)`).
- **Rust `scylla-cql 3.0.0` (`default-features = false`, MSRV `1.94`, tested on `rustc 1.101.0`):**
  - Dependency audit of published `scylla-cql 3.0.0` + `scylla-cql-core 1.10.0`:
    - `tokio = { version = "1.40", features = ["io-util"] }` enables only `pin-project-lite` and
      `bytes` (no `mio`, `socket2`, `rt`, `libc`, or OS thread/time imports).
    - `uuid = "1.0"` uses default `["std"]` only (no `rng`/`v4`/`getrandom`).
    - `chrono = { version = "0.4.32", default-features = false, features = ["alloc"] }` (no `clock`
      or `wasmbind`).
    - `lz4_flex`, `snap`, `yoke`, `stable_deref_trait`, `thiserror`, `itertools`, `byteorder`, `bytes`
      are all pure Rust.
    - `SystemTime::now()` in `CqlTimestamp::now()` is unused and dead-code-eliminated under LTO.
  - Note: `scylla-cql`'s `Response::deserialize` takes `bytes::Bytes` (copying each frame body into a
    heap buffer) and `Supported` allocates a `HashMap<String, Vec<String>>`, whereas `cql_wire` parses
    the entire frame stream in-place over `[u8]` with 0 heap allocations.
  - Note: Published `scylla-cql 3.0.0` has `TopologyChangeEvent::{NewNode, RemovedNode}` (upstream
    post-3.0.0 HEAD added `MovedNode`), so `rust/src/kernel.rs` matches only `3.0.0` variants + wildcard.
