# 179-win-evtx Benchmark Workload (Windows Event Log `.evtx` + Binary XML `BinXml`)

## Libraries Compared
- **Blood:** `win_evtx` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `win_evtx.EvtxFileView.parse_strict`, `OrderedChunkIter` (verifying 4 KiB file
  header IEEE CRC-32 and every 64 KiB chunk header & records IEEE CRC-32), `RecordIter` (verifying
  record magic `0x00002A2A` and `size == size_copy`), and streaming `BinXml` decoder + XML renderer
  `render_record_xml_with_scratch` reusing a single `RenderScratch` and `std.bytes.Bytes` buffer
  across all 240 records (zero per-record heap allocations; header/chunk/record/CRC-32 walk proven
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `evtx` `0.18.0` (`omerbenamram/EVTX`, MIT/Apache-2.0, `default-features = false`
  disabling `multithreading`/`rayon` and `evtx_dump` CLI deps) — in-memory
  `EvtxParser::from_buffer(data.to_vec())`, `header().validate_checksum()`,
  `ParserSettings::default().validate_checksums(true)`, and `parser.records()` rendering every
  record to indented UTF-8 XML.

## Fixture (`fixture.bin`)
Deterministic Windows Event Log (`.evtx`) binary (**200,704 bytes / 196.00 KiB**, SHA-256
`ce67b8de29f121de85e6afdb14364355bf42d0451aa0a2bf583a3e9c0a31d4a4`, verified identical across
repeated runs of `node gen_fixture.mjs`):
- **File Header (`4,096` bytes):** `"ElfFile\0"`, `major_version = 3`, `minor_version = 1`,
  `header_size = 128`, `header_block_size = 4096`, `chunk_count = 3`, `next_record_id = 241`,
  valid IEEE CRC-32 over bytes `0..120`.
- **3 Chunks (`3 × 65,536 = 196,608` bytes):** `"ElfChnk\0"`, each with valid header IEEE CRC-32
  (`0..120` + `128..512`), valid event records IEEE CRC-32 (`512..free_space_offset`), populated
  64-bucket `common_string_offsets` (Windows 65599 name hash chains) and 32-bucket
  `template_offsets` hash tables.
- **240 Event Records (`80` per chunk, record IDs `1..=240`):** cycling 4 authentic Windows
  Security & System event schemas (`60` of each), with each schema's `TemplateDefinition` embedded
  inline once per chunk and reused by chunk-relative offset for the remaining 19 instances in that
  chunk:
  1. **`EventID 4624` (`Security`, Logon Success):** `Provider[@Name, @Guid]`, `Keywords`
     (`HexInt64`), `TimeCreated[@SystemTime]` (`FileTime`), optional `Correlation[@ActivityID]`
     (`Guid`/`Null`), optional `Security[@UserID]` (`Sid`/`Null`), `SubjectUserSid`/`TargetUserSid`
     (`Sid`), `TargetUserName` (`String`, including XML-escaped `&`, `<`, `>` and Unicode `é`),
     `LogonType` (`UInt32`), `LogonGuid` (`Guid`), `ElevatedToken` (`HexInt32`).
  2. **`EventID 4625` (`Security`, Logon Failure):** `Status`/`SubStatus` (`HexInt32`),
     `FailureReason` (`String`), `LogonType`/`IpPort` (`UInt32`), `WorkstationName`/`IpAddress`.
  3. **`EventID 4688` (`Security`, Process Creation):** `SubjectUserSid` (`Sid`), `NewProcessId` /
     `ProcessId` (`HexInt32`), `NewProcessName`/`ParentProcessName`/`CommandLine` (Windows paths,
     quotes, XML-escaped `&`, `<`, `>`).
  4. **`EventID 7045` (`System`, Service Control Manager):** `ServiceName`, `ImagePath`,
     `ServiceType`, `StartType`, `AccountName` (including empty string `""`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Parse file header and strictly validate its IEEE CRC-32 (`0..120`).
2. Iterate all 3 chunks in record order, strictly validating each chunk's header CRC-32
   (`0..120` + `128..512`) and event records CRC-32 (`512..free_space_offset`).
3. For every record (`1..=240`), decode `BinXml` and render indented UTF-8 XML (`<?xml version="1.0" encoding="utf-8"?>\n`, 2-space indent, `<Correlation/>` / `<Security/>` empty-attribute omission, braced lowercase GUIDs, `0x` lowercase hex, 7-digit ISO-8601 UTC FILETIME, trailing `\n`), then fold:
   - `event_record_id` (`u64`)
   - `timestamp.as_second() as u64` (exact Unix seconds from Windows FILETIME)
   - `timestamp.subsec_nanosecond() as u64` (exact sub-second nanoseconds)
   - `xml_bytes.len() as u64`
   - every byte of `xml_bytes`
4. Verify `count > 0` (`240`) and fold `count`; remap accidental `REJECTED` collision via `h ^ 1`.

Independent JS wire oracle & Blood BIR VM verified checksum on full 200,704-byte `fixture.bin`:
- Hex: `0x72b7b5a9f7681a45`
- Dec: `8266275382666730053`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `win_evtx` `v0.1.0`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `evtx` `0.18.0` (`default-features = false`):** **Incompatible with freestanding 0-import
  `wasm32-unknown-unknown`.** Even with `default-features = false` (which disables
  `multithreading`/`rayon` and `evtx_dump`), `evtx 0.18.0`'s `Cargo.toml` unconditionally depends on
  `ahash = "0.8"` with default features (`runtime-rng` → `getrandom 0.3`). On
  `wasm32-unknown-unknown`, `getrandom 0.3` fails to compile by default (`The
  wasm32-unknown-unknown targets are not supported by default`); passing
  `--cfg getrandom_backend="unsupported"` compiles only a stub that panics at runtime inside
  `ahash::RandomState` on the first `AHashMap` use (`StringCache` / `IrTemplateCache`), and
  upstream's own `evtx-wasm` crate requires `getrandom = { features = ["wasm_js"] }` +
  `wasm-bindgen` + `js-sys` (introducing JS host imports for `crypto.getRandomValues`). The Native
  x86_64 Blood-vs-Rust duel and Blood's freestanding 0-import WASM32 speed/size benchmarks run
  normally via `_bench/run-all.mjs`.
