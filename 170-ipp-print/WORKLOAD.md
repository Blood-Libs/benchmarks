# 170-ipp-print Benchmark Workload (RFC 8010 / RFC 8011 Internet Printing Protocol Wire Codec)

## Libraries Compared
- **Blood:** `ipp_print` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `ipp_print.IppMessageView` (`IppHeader`, `IppGroupIter`, `IppGroupView`,
  `IppAttrIter`, `IppAttrView`, `IppValueView`, `payload()`) performing **0 heap allocations**
  across the entire `one_call` on the real 246.34 KiB `fixture.bin` (proven by
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `ipp` `8.0.0` (`ancwrd1/ipp.rs`, MIT/Apache-2.0, `default-features = false` — disables
  `async-client-rustls` / `reqwest` / `ureq` / `tokio`, leaving pure Rust `IppParser` /
  `IppReader` / `IppHeader` / `IppAttributes` / `IppValue` with only `bytes`, `http`, `itoa`,
  and `num-traits` at runtime) — `IppParser::new(IppReader::new(Cursor::new(blob.to_vec()))).parse_parts()`.

## Fixture (`fixture.bin`)
Deterministic binary stream (**252,256 bytes / 246.34 KiB**, SHA-256
`b07ab5cd719c8210552e461ea279528ce481cc057fb9159d6c87cc90cca2563d`, 2× generation verified
identical) containing **120 real IPP 2.0 messages** framed as `(len: u32_be, msg_bytes[len])`:

- **30× `Print-Job` requests (`0x0002`):** `OperationAttributes` (`attributes-charset`,
  `attributes-natural-language`, `printer-uri`, `requesting-user-name`, `NameWithLanguage`
  `job-name`, `Boolean` `ipp-attribute-fidelity`, `MimeMediaType` `document-format`, `Keyword`
  `compression`) + `JobAttributes` (`Integer` `copies`, `Keyword` `sides`, `Enum`
  `orientation-requested`/`print-quality`, multi-valued `Enum` `finishings`, multi-valued
  `RangeOfInteger` `page-ranges`, `Resolution` `printer-resolution` in dpi/dpcm, nested
  `BegCollection` `media-col` with `media-size { x-dimension, y-dimension }`) + realistic
  binary PDF/PWG-raster trailing document payloads (`384..767` bytes each).
- **20× `Get-Printer-Attributes` requests (`0x000B`):** `OperationAttributes` with 12-value
  multi-valued `requested-attributes` keywords.
- **20× `Create-Job` requests (`0x0005`):** `OperationAttributes` + `JobAttributes` with nested
  `media-col` collection, `job-priority`, `job-hold-until`, `job-sheets`, and `media`.
- **10× `Get-Jobs` requests (`0x000A`) + 10× `Get-Jobs` responses (`0x0000`):** responses carry
  4–6 repeated `JobAttributes` groups per message, each with `job-id`, `job-uri`, `NameWithLanguage`
  `job-name`, `Enum` `job-state`, multi-valued `job-state-reasons`, and 3 RFC 2579 `DateTime`
  stamps (`date-time-at-creation`, `date-time-at-processing`, `date-time-at-completed`).
- **30× Large `Get-Printer-Attributes` responses (`0x0000` / `0x0001`):** `OperationAttributes`
  (with `TextWithLanguage` `status-message`) + occasional `UnsupportedAttributes` (`Unsupported`
  out-of-band tag) + **72 real IPP Everywhere `PrinterAttributes`** including 12-value
  `media-supported`, 18-value `operations-supported`, 10-value `finishings-supported`, 7-value
  `document-format-supported`, 4-value `printer-resolution-supported` (`dpi` & `dpcm`),
  `RangeOfInteger` (`copies-supported`, `job-k-octets-supported`, `job-impressions-supported`,
  `job-media-sheets-supported`), RFC 2579 `DateTime` (`printer-current-time`), nested
  `media-col-default`, multi-valued nested `media-col-ready` (2 collections), `TextWithLanguage`,
  `NameWithLanguage`, 32-byte `OctetString` (`printer-x509-thumbprint`), and out-of-band
  `NoValue` / `Unknown` (`printer-alert-description`).

All collection member keys inside `fixture.bin` are emitted in canonical UTF-8 lexicographical order
with unique single-valued (or nested-collection) members so Blood's zero-allocation streaming
traversal and `ipp 8.0.0`'s `BTreeMap<IppName, IppValue>` traversal visit every member in identical
deterministic order.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(len, msg)` record in `fixture.bin`:
1. Fold `len`.
2. Fold 8-byte header: `version_major`, `version_minor`, `operation_or_status` (`u16`), `request_id` (`u32`).
3. For every attribute group in wire order:
   - Fold group marker `0xFF01` and delimiter tag byte (`0x01..=0x0A`).
   - For every top-level attribute: fold attribute marker `0xFF02`, `name.len()`, and `name` bytes.
   - For each value (single, multi-valued array elements, or collection members in sorted key order):
     - `OutOfBand` (`0x10..=0x17`): fold `tag`, `0`.
     - `Integer` (`0x21`) / `Enum` (`0x23`): fold `tag`, `value as u32`.
     - `Boolean` (`0x22`): fold `0x22`, `1` or `0`.
     - `OctetString` (`0x30`): fold `0x30`, `len`, bytes.
     - `DateTime` (`0x31`): fold `0x31`, `year`, `month`, `day`, `hour`, `minutes`, `seconds`,
       `deci_seconds`, `tz_dir`, `tz_hours`, `tz_minutes`.
     - `Resolution` (`0x32`): fold `0x32`, `cross_feed as u32`, `feed as u32`, `units`.
     - `RangeOfInteger` (`0x33`): fold `0x33`, `lower as u32`, `upper as u32`.
     - `BegCollection` (`0x34`) / `MemberAttrName` (`0x4A`, `len`, bytes) / `EndCollection` (`0x37`).
     - `TextWithLanguage` (`0x35`) / `NameWithLanguage` (`0x36`): fold `tag`, `lang.len()`, `lang`, `val.len()`, `val`.
     - Character-string tags (`0x41..=0x49`): fold `tag`, `len`, bytes.
4. Fold end-of-attributes marker `0xFF03`, `group_count`, `payload.len()`, and all `payload` bytes.
5. At EOF verify `msg_count > 0` (`120`) and fold `msg_count`.

Verified bit-for-bit identical checksum (`one_call(fixture.bin)`) across independent JS wire oracle,
Blood BIR VM (`@budget(max_heap_allocs: 0)`), and exact `ipp 8.0.0` `ParserState`/`BTreeMap` model:
- Hex: `0x102e3c62eff6a179`
- Dec: `1165935749165916537`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `ipp_print`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `ipp 8.0.0` (`default-features = false`):** disables `async-client-rustls`, `reqwest`,
  `ureq`, `tokio`, `rustls`, and `log`. Its only runtime dependencies are `bytes 1`, `http 1`
  (`bytes` + `itoa`), and `num-traits 0.2` (plus compile-time proc macros `enum-as-inner`,
  `enum-primitive-derive`, `thiserror`) — zero `getrandom`, clock, filesystem, or network calls.
  Because `IppParser<R>` requires `R: 'static + Read + Send`, `kernel.rs` wraps each message in
  `std::io::Cursor::new(blob.to_vec())` and uses `parse_parts()` to avoid boxing `IppPayload` or
  re-copying the trailing document payload.
