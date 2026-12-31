# 182-win-lnk Benchmark Workload (Microsoft Shell Link `[MS-SHLLINK]` `.lnk` Binary Format)

## Libraries Compared
- **Blood:** `win_lnk` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `win_lnk.ShellLinkView`, `IDListIter`, `LinkInfoView`,
  `StringDataView` (UTF-16LE + WHATWG Windows-1252 `decode_utf8_into` onto a reused stack buffer),
  and `ExtraBlockIter` covering all 11 official `[MS-SHLLINK]` `ExtraData` blocks — **0 heap allocations**
  across the entire 200-file, 240 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the
  Blood BIR VM).
- **Rust:** `lnk` `0.7.0` (`lilopkins/lnk-rs`, MIT, 161K+ downloads) + `binrw` `0.15` + `serde` `1.0`
  (already exact transitive dependencies of `lnk 0.7.0`). Because `lnk 0.7.0`'s `ShellLink::open`
  only accepts a filesystem `Path`, `bench_rust` parses each in-memory `&[u8]` blob through
  `std::io::Cursor::new(blob)` calling the exact same 5 `binrw::BinReaderExt` reads as
  `ShellLink::open` (`ShellLinkHeader`, `LinkTargetIdList`, `LinkInfo`, `StringData`, `ExtraData`)
  with `lnk::encoding::WINDOWS_1252`. For `TrackerDataBlock` (whose fields are private in `lnk 0.7.0`
  with `#[derive(Serialize)]`), a minimal zero-overhead `serde::Serializer` folds `length`, `version`,
  `machine_id`, `droid[0..2]`, and `droid_birth[0..2]` directly into FNV-1a.

## Fixture (`fixture.bin`)
Deterministic length-prefixed binary stream (**245,726 bytes / 239.97 KiB**, SHA-256
`f451dec91ce014fc33d5d70410033b7e2d8f0b7761908bcb1c0393267e9e8770`) containing **200 real
`[MS-SHLLINK]` Windows Shell Link (`.lnk`) files** framed as `(len: u32_be, bytes[len])` across
5 realistic Windows shortcut archetypes (40 files each):

0. **Unicode Local Application Shortcuts (40×):** `IsUnicode`, `LinkTargetIDList` (RootFolder `0x1F` + Volume `0x2F` + 2× FileEntry `0x31`/`0x32` with `0xBEEF0004` v9 extensions), `LinkInfo` (`HeaderSize = 0x24`, UTF-16LE `VolumeLabel` via `VolumeLabelOffset = 0x14`, ANSI + UTF-16LE `LocalBasePath` and `CommonPathSuffix`), all 5 UTF-16LE `StringData` fields, plus `EnvironmentVariableDataBlock` / `SpecialFolderDataBlock` + `TrackerDataBlock` + `KnownFolderDataBlock`.
1. **Unicode Console / PowerShell Shortcuts (40×):** `IsUnicode`, `LinkTargetIDList`, `LinkInfo` (`HeaderSize = 0x24`, ANSI `VolumeLabel`, ANSI + UTF-16LE paths), all 5 UTF-16LE `StringData` fields, plus `ConsoleDataBlock` (with signed negative/positive origins, UTF-16LE `FaceName`, and 16-entry RGB `ColorTable`) + `IconEnvironmentDataBlock` / `KnownFolderDataBlock` + `SpecialFolderDataBlock` + `TrackerDataBlock`.
2. **ANSI / Windows-1252 Local Shortcuts (40×):** non-Unicode (`IsUnicode = false`, Windows-1252 strings including `€`, `™`, `—`, `é`, `ç`, `ã`), `LinkTargetIDList`, ANSI-only `LinkInfo` (`HeaderSize = 0x1C`), all 5 CP1252 `StringData` fields, plus `TrackerDataBlock` + `SpecialFolderDataBlock` + `KnownFolderDataBlock`.
3. **Unicode Network Mapped Drive Shortcuts (40×):** `IsUnicode`, `LinkTargetIDList`, `LinkInfo` (`HeaderSize = 0x24`, `CommonNetworkRelativeLink` with `VALID_DEVICE | VALID_NET_TYPE`, SMB/WebDAV/DFS provider types, ANSI + UTF-16LE `NetName` and `DeviceName`, UTF-16LE `CommonPathSuffix`), all 5 UTF-16LE `StringData` fields, plus `TrackerDataBlock` + `ConsoleDataBlock` + `KnownFolderDataBlock`.
4. **ANSI / Windows-1252 Network UNC Share Shortcuts (40×):** non-Unicode (`IsUnicode = false`), `LinkTargetIDList`, `LinkInfo` (`HeaderSize = 0x1C`, `CommonNetworkRelativeLink` with `VALID_NET_TYPE`), all 5 CP1252 `StringData` fields, plus `EnvironmentVariableDataBlock` / `IconEnvironmentDataBlock` (including ANSI-only with empty Unicode slot) / `SpecialFolderDataBlock + KnownFolderDataBlock` + `TrackerDataBlock`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_PRIME = 0x0100000001b3`, `FNV_OFFSET = 0xcbf29ce484222325`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(blen: u32_be, blob)` `.lnk` file in `fixture.bin`:
1. Fold `blen`.
2. **Header:** fold `header_size`, `link_flags`, `file_attributes`, `creation_time`, `access_time`,
   `write_time`, `file_size`, `icon_index as u32`, `show_command`, `hotkey.key`, `hotkey.modifiers`.
3. **LinkTargetIDList:** fold presence bit (`1`/`0`), `id_list_size`, every `ItemID` (`raw_size`,
   `data.len()`, `data` bytes), and `item_count`.
4. **LinkInfo:** fold presence bit (`1`/`0`), `link_info_size`, `link_info_header_size`,
   `link_info_flags`, optional `VolumeID` (`volume_id_size`, `drive_type`, `drive_serial_number`,
   UTF-8 `volume_label`), optional UTF-8 `local_base_path`, optional UTF-8 `local_base_path_unicode`,
   optional `CommonNetworkRelativeLink` resolved name (UTF-8), UTF-8 `common_path_suffix`, and
   optional UTF-8 `common_path_suffix_unicode`.
5. **StringData:** fold all 5 optional fields (`name_string`, `relative_path`, `working_dir`,
   `command_line_arguments`, `icon_location`) decoded to UTF-8 (`0` if absent, else `1`, `len`, UTF-8 bytes).
6. **ExtraData:** iterate every block folding `signature` + every decoded field (`EnvironmentVariable`,
   `Console`, `Tracker` [`length`, `version`, `machine_id`, 4 lowercase RFC 4122 GUID strings],
   `ConsoleFE`, `SpecialFolder`, `Darwin`, `IconEnvironment`, `Shim`, `PropertyStore`, `KnownFolder`
   [lowercase RFC 4122 GUID string + `offset`], `VistaAndAboveIDList`), then fold `block_count`.
7. At EOF verify `count > 0` (`200`) and fold `count`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x7c089205ff48a5ab`
- Dec: `8937554014972192171`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `win_lnk`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `lnk 0.7.0`:** Note that `lnk 0.7.0` unconditionally imports `serde::Serialize` in
  `itemid.rs`, `stringdata.rs`, `idlist.rs`, and `shell_item_identifiers.rs` (so `default-features = false`
  does not compile upstream; default features `["serde"]` are kept enabled). Its full dependency graph
  (`binrw 0.15`, `bitflags 2.9`, `encoding_rs 0.8`, `getset 0.1`, `jiff 1.1.1` with default pure-Rust
  TZDB and without its optional `js` feature, `log 0.4`, `num-derive`, `num-traits`, `serde 1.0`,
  `substring 1.4`, `thiserror 2.0`, `uuid 1.7`) contains zero C/FFI and zero JS/WASI host imports.
  Parsing via `binrw::BinReaderExt` over in-memory `std::io::Cursor<&[u8]>` avoids `ShellLink::open`
  (`std::fs::File`), enabling freestanding `wasm32-unknown-unknown` builds with **0 host imports**.
