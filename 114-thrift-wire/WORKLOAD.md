# 114-thrift-wire Benchmark Workload (Apache Thrift Binary & Compact Decode + Cross-Protocol Re-encode)

## Libraries Compared
- **Blood:** `thrift_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `thrift_wire.BinaryReader`, `thrift_wire.BinaryWriter`, `thrift_wire.CompactReader`,
  `thrift_wire.CompactWriter`.
- **Rust:** official Apache Thrift crate `thrift` `0.25.0` (`default-features = false`) +
  `uuid` `1` (`default-features = false`) — `TBinaryInputProtocol`, `TBinaryOutputProtocol`,
  `TCompactInputProtocol`, `TCompactOutputProtocol` over in-memory `std::io::Cursor<&[u8]>` and
  reusable `&mut Vec<u8>` (zero mutex overhead — faster and cleaner than `TBufferChannel` while
  using the official `TReadTransport`/`TWriteTransport` blanket impls).

## Fixture (`fixture.bin`)
Deterministic `u32 LE` length-prefixed binary stream (**148,779 bytes**, SHA-256
`f742a03d9332e944c10f5bcab54bc3dbb5d4e8daab8b470db89407b52c298f93`) containing **460 realistic
Apache Thrift RPC messages** (**230 TCompactProtocol** starting with `0x82` + **230 TBinaryProtocol**
strict v1 starting with `0x80`):
- **Header:** all 4 `MessageType` values (`Call`, `Reply`, `Exception`, `Oneway`), positive &
  negative `seq_id` (non-ZigZag varint32 in Compact, BE `i32` in Binary), UTF-8 method names.
- **Outer struct `RpcPayload`:**
  - `1: bool active` (inline Compact `BoolTrue=1`/`BoolFalse=2`)
  - `2: i8 priority`, `3: i16 region_code`, `4: i32 event_id`, `5: i64 timestamp_delta` (mixed positive & negative ZigZag values across 1..10 varint bytes)
  - `6: double score` (IEEE-754 BE in Binary vs IEEE-754 LE in Compact)
  - `7: string tenant` (ASCII + multibyte UTF-8: `SãoPaulo`, `Zürich`, `東京`)
  - `8: binary payload_blob` (16–47 raw non-UTF-8 bytes)
  - `9: uuid trace_id` (16-byte network-order UUID)
  - `10: list<i32> samples` (4–19 items, exercising both Compact short `<= 14` and long `>= 15` list headers)
  - `11: set<string> tags` (1–4 UTF-8 strings)
  - `12: map<string, i64> counters` (0–3 entries, exercising both empty Compact `0x00` maps and non-empty maps)
  - `13: struct SubMeta` (nested struct exercising Compact inline struct stack push/pop, delta & long field ID `22`, and unknown skipped field `88: list<i64>`)
  - `31: i32 flags` (long-form ZigZag field ID after nested struct restores `last_field_id = 13`)
  - **Unknown fields skipped with `skip`:** field `77: binary` (non-UTF-8 payload, THRIFT-5928) and field `95: struct` (nested struct with inline bool, `i64`, `list<i32>`, `map<string, i32>`)
  - `99: bool terminal` (short-delta inline bool on decode, long-form inline bool on re-encode)

Field ID deltas are chosen in `1..=14` or `>= 16` (avoiding `delta == 15` where `apache/thrift/lib/rs`
differs from the Compact spec's `1..=15` rule) so Blood and Rust emit **100% byte-for-byte identical**
wire encodings in both directions.

Total input wire bytes: `62,137` B (Compact) + `84,802` B (Binary).
Total cross-protocol re-encoded wire bytes per call: `74,391` B (Binary) + `59,671` B (Compact).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Iterate all 460 `u32 LE`-framed RPC messages in `fixture.bin`.
2. Auto-detect protocol from byte `0` (`0x82` = Compact, `0x80` = Binary), decode the RPC header and
   every known field of `RpcPayload` + nested `SubMeta`, skip unknown fields (`77`, `95`, `SubMeta.88`)
   using `skip_field` / `skip`, and verify exact consumption (`pos == msg_len`).
3. Re-encode the decoded `RpcPayload` into the **opposite protocol** (`Compact -> Binary`,
   `Binary -> Compact`) in canonical ascending field order (`1..=13, 31, 99`).
4. Fold every decoded header & field value plus the full re-encoded cross-protocol wire byte length
   and every re-encoded byte into the running FNV-1a 64-bit hash.
5. Verify exact end-of-stream consumption (`pos == data.len()`) and mix `msg_count` (`460`).

Independent JS wire oracle expected checksum (`one_call(fixture.bin)`):
- Hex: `0x9d0520ab23303717`
- Dec: `11314485558240098071`

## WASM32 Compatibility
Both Blood `thrift_wire` (`caps: []`, `0 unsafe`) and Rust `thrift` `0.25.0`
(`default-features = false`, omitting the optional `server` feature that depends on `threadpool`/`log`
and `rustls`, leaving only pure `byteorder`, `ordered-float`, `uuid` without `v4`/`getrandom`, and
`varint-rs`) target freestanding `wasm32-unknown-unknown` with **0 host imports**.
