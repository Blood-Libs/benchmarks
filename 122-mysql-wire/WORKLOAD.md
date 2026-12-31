# 122-mysql-wire Benchmark Workload (MySQL 8.0 Wire Session Decode: Control, Metadata, Binary & Text ResultSets)

## Libraries Compared
- **Blood:** `mysql_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-copy streaming decoders `read_packet_slice`, `decode_handshake_view`,
  `decode_ok_packet_view`, `decode_err_packet_view`, `decode_eof_packet`,
  `decode_column_definition_41_view`, `BinaryRowCursor`, and `TextRowRef`.
- **Rust:** `mysql_common` `0.38.2` (`blackbeam/rust_mysql_common`, `default-features = false`)
  with `flate2 = { version = "1", default-features = false, features = ["rust_backend"] }` —
  `ParseBuf`, `HandshakePacket`, `OkPacketDeserializer::<CommonOkPacket>`, `ErrPacket`,
  `OkPacketDeserializer::<OldEofPacket>`, `Column`, `RowDeserializer::<ServerSide, Binary>`,
  `RowDeserializer::<ServerSide, Text>`, and `OkPacketDeserializer::<ResultSetTerminator>`.

## Fixture (`fixture.bin`)
Deterministic MySQL 8.0 wire session stream (**190,299 bytes**, SHA-256
`0255b36d32e38f5844cc9879c8df2fe214515ed06c47e959a524c03c5d65594c`) composed of **620 real
4-byte MySQL wire-framed packets** (`u24_le payload_len + u8 sequence_id`):

1. **`HandshakePacket` (v10):** server `8.4.3-mysql-wire-bench`, `connection_id = 40961`,
   8+13-byte scramble, MySQL 8.0 capabilities (`CLIENT_PROTOCOL_41`, `CLIENT_SECURE_CONNECTION`,
   `CLIENT_PLUGIN_AUTH`, `CLIENT_SESSION_TRACK`, `CLIENT_DEPRECATE_EOF`, `CLIENT_TRANSACTIONS`,
   `CLIENT_LONG_PASSWORD`, `CLIENT_LONG_FLAG`), `utf8mb4` charset (`45`), `caching_sha2_password`.
2. **`OkPacket` (`0x00`):** `affected_rows = 300`, `last_insert_id = 900123456`,
   `SERVER_STATUS_AUTOCOMMIT | SERVER_SESSION_STATE_CHANGED`, `warnings = 1`, `info` string, and
   `CLIENT_SESSION_TRACK` state changes (`SESSION_TRACK_SCHEMA` + `SESSION_TRACK_SYSTEM_VARIABLES`).
3. **`ErrPacket` (`0xFF`):** Protocol 4.1 error `1146`, `#42S02`, message.
4. **`EofPacket` (`0xFE`):** 5-byte EOF packet (`warnings = 2`, `SERVER_STATUS_AUTOCOMMIT | SERVER_MORE_RESULTS_EXISTS`).
5. **ResultSet Metadata:** column-count packet (`lenenc_int = 12`) + **12 `ColumnDefinition41`**
   packets + terminating `EofPacket`, covering:
   - `0: LONGLONG` (signed `id`, `NOT_NULL_FLAG | PRI_KEY_FLAG`)
   - `1: VARCHAR` (`tenant_name`, ASCII + multibyte UTF-8: `SãoPaulo`, `Zürich`, `東京`, `Florianópolis`)
   - `2: DOUBLE` (`score`, exact binary fractions `k / 16`)
   - `3: LONG` (`event_count`, `UNSIGNED_FLAG`, including values `> 2^31`)
   - `4: DATETIME` (`created_at`, lengths `0`, `4`, `7`, and `11` with microseconds)
   - `5: TIME` (`elapsed`, lengths `0`, `8`, and `12` with positive & negative durations and microseconds)
   - `6: TINY` (`priority`, signed `i8`)
   - `7: BLOB` (`payload`, 160–300 non-UTF-8 bytes exercising both 1-byte and `0xFC` 3-byte `lenenc_int`)
   - `8: DECIMAL` (`amount`, signed ASCII decimal string)
   - `9: SHORT` (`region_code`, signed `i16`)
   - `10: FLOAT` (`ratio`, exact binary fractions `k / 8`)
   - `11: DATE` (`birth_date`, lengths `0` and `4`)
6. **300 Binary ResultSet Rows + `EofPacket`:** `0x00` row header + 2-byte server NULL-bitmap
   (bit offset `2`) + typed binary fields across all 12 columns with ~12% NULL mix.
7. **300 Text ResultSet Rows + `ResultSetTerminator` `OkPacket` (`0xFE`, 7 bytes):** mix of
   `0xFB` NULLs and `lenenc_str` values (including 200–318 byte hex blobs exercising `0xFC`
   3-byte length-encoded prefixes).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Read each 4-byte MySQL packet frame (`payload_len`, `sequence_id`) and fold `sequence_id`.
2. Decode `HandshakePacket`, `OkPacket`, `ErrPacket`, `EofPacket`, column count (`12`), all 12
   `ColumnDefinition41` packets, column-end `EofPacket`, all 300 Binary ResultSet Rows (using
   the decoded column metadata), binary-end `EofPacket`, all 300 Text ResultSet Rows, and final
   `ResultSetTerminator` `OkPacket`.
3. Verify exact consumption of every packet payload and exact end-of-stream (`pos == data.len()`).
4. Fold every decoded field value into the running FNV-1a 64-bit hash (normalizing integer values
   via `u64` two's-complement bit representation so Blood's typed `Int`/`UInt` and `mysql_common`'s
   `Value::Int`/`Value::UInt` fold identically).

Independent JS wire oracle & Blood VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x2eb0af87975c793e`
- Dec: `3364381918540626238`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `mysql_wire`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `mysql_common 0.38.2`:** On crates.io `0.38.2`, `default = ["flate2/zlib", "derive"]`
  pulls C `libz-sys`, and `flate2` (with `default-features = false`) + `getrandom 0.4` are
  unconditional dependencies (upstream `0.39.0` unreleased HEAD later made both optional).
  To compile `mysql_common 0.38.2` cleanly to freestanding `wasm32-unknown-unknown` with **0 host
  imports**:
  1. `rust/Cargo.toml` sets `mysql_common = { version = "0.38.2", default-features = false }` and
     enables pure-Rust `flate2 = { version = "1", default-features = false, features = ["rust_backend"] }`
     (`miniz_oxide`, zero C dependencies).
  2. `rust/.cargo/config.toml` sets `--cfg getrandom_backend="unsupported"` for
     `[target.wasm32-unknown-unknown]` so `getrandom 0.4` uses its built-in freestanding
     `unsupported` backend (zero `wasm-bindgen`/JS host imports; the benchmark never invokes RSA
     key randomness, so LTO eliminates it completely).
