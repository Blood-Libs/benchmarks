# 131-warc-archive Benchmark Workload (ISO 28500 WARC 1.0 & 1.1 Streaming Archive Parse)

## Libraries Compared
- **Blood:** `warc_archive` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `warc_archive.WarcIter`, `warc_archive.WarcRecordRef`, `warc_archive.HeaderIter`,
  `warc_archive.is_valid_rfc3339` (zero heap allocations across the entire 220-record stream,
  verified with `@budget(max_heap_allocs: 0)`).
- **Rust:** `warc` `0.4.0` (`jedireza/warc`, `default-features = false`, disabling optional
  `gzip`/`libflate`) — `warc::WarcReader::new(std::io::Cursor::new(data)).iter_records()`.

## Fixture (`fixture.bin`)
Deterministic ISO 28500 `.warc` archive (**277,319 bytes / 270.82 KiB**, SHA-256
`49e0452993ca4c2d81477c4ae95d0028033458c2d968d31339c3c7816f1cd1c1`) containing **220 concatenated
WARC 1.0 & 1.1 records** (**2,283 headers**, **160,028 payload bytes**):
- **1 `warcinfo`** (`WARC/1.0`, 8 headers, `application/warc-fields` payload, no `WARC-Target-URI`)
- **70 `request`** (`WARC/1.0`, 9 headers, realistic HTTP/1.1 request headers)
- **70 `response`** (`WARC/1.1`, 12 headers, HTTP/1.1 `200`/`301`/`404` status + realistic HTML)
- **35 `metadata`** (`WARC/1.1`, 9 headers, `application/warc-fields` crawl/outlink metadata)
- **20 `revisit`** (`WARC/1.1`, 12–13 headers including `WARC-Profile`, `WARC-Refers-To`,
  `WARC-Refers-To-Target-URI`, `WARC-Refers-To-Date`; half `Content-Length: 0`, half HTTP `304`)
- **15 `resource`** (`WARC/1.0`, 10 headers — DNS responses, JSON manifests, and raw binary blobs
  containing embedded `\r\n\r\n` sequences)
- **9 `conversion`** (`WARC/1.0`, 10 headers, extracted UTF-8 plain text)

All records use canonical UTC RFC 3339 timestamps (`YYYY-MM-DDTHH:MM:SSZ`), unique header names per
record, strict `\r\n` line endings, exact decimal `Content-Length`, and mandatory `\r\n\r\n` record
terminators so both implementations produce 100% bit-for-bit identical FNV-1a checksums.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

Helper: `fold_slice_with_len(h, b) = fold_bytes(mix(h, b.len()), b)`.

For each call (`one_call`):
1. Stream all records from `fixture.bin` (`WarcIter` in Blood, `WarcReader::new(Cursor::new(data)).iter_records()` in Rust), validating mandatory headers (`WARC-Type`, `WARC-Record-ID`, `WARC-Date` as RFC 3339, `Content-Length == body.len()`).
2. For each record, fold in exact order:
   - `fold_slice_with_len(h, version_bytes)` (`"1.0"` or `"1.1"`)
   - `mix(h, warc_type_tag)` (`1=warcinfo`, `2=response`, `3=resource`, `4=request`, `5=metadata`, `6=revisit`, `7=conversion`, `8=continuation`, `0=unknown`)
   - `fold_slice_with_len(h, record_id_bytes)`
   - `fold_slice_with_len(h, date_bytes)`
   - `WARC-Target-URI`: `mix(h, 1)` + `fold_slice_with_len(h, uri_bytes)` if present, else `mix(h, 0)`
   - `Content-Type`: `mix(h, 1)` + `fold_slice_with_len(h, content_type_bytes)` if present, else `mix(h, 0)`
   - `mix(h, content_length)`
   - `mix(h, header_count)`
   - `fold_slice_with_len(h, body_bytes)`
3. Reject empty streams (`count == 0`) or parse errors with `REJECTED`; return `mix(h, count)`.

Independent JS oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0xb37f3a363ef1cf48`
- Dec: `12934120659490033480`

## WASM32 Compatibility (`wasm_rust_unsupported: true`)
- **Blood (`warc_archive` `v0.1.0`):** `caps: []`, `0 unsafe`, `0` external dependencies — builds
  cleanly for freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust (`warc` `0.4.0`):** Even with `default-features = false` (disabling `gzip`/`libflate`),
  `warc 0.4.0` unconditionally depends on `uuid = { version = "0.8.1", features = ["v4"] }`
  (which pulls `rand 0.7` -> `getrandom 0.1`, failing to compile on freestanding
  `wasm32-unknown-unknown` without JS host imports; `--cfg getrandom_backend="unsupported"` is
  only supported in `getrandom 0.3+`) and `chrono` default features (`Utc::now()` inside
  `Record::default()`, which is invoked during `Record::try_from` on every parsed record).
  Consequently, Rust `warc 0.4.0` does not support freestanding `wasm32-unknown-unknown` with 0
  host imports (`wasm_rust_unsupported: true`), while native Linux x86_64 benchmarks both
  implementations head-to-head and Blood WASM32 is measured independently.
