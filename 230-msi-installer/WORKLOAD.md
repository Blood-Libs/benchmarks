# 230-msi-installer Benchmark Workload (Microsoft Windows Installer `.msi` Database Codec)

## Libraries Compared
- **Blood:** `msi_installer` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `msi_installer.MsiPackageView.open` (embedded MS-CFB v3/v4 container +
  Root CLSID check + OLE `\x05SummaryInformation` `SummaryInfoView` + `_StringPool`/`_StringData`
  `StringPoolView` with O(1) stack index + `_Tables`/`_Columns` schema decoding + transposed
  columnar `MsiTableCursor` + 6-bit stream name codec + embedded binary stream reads) —
  **0 heap allocations** across the entire `one_call` on the real 198.00 KiB `fixture.bin`
  (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `msi` `0.11.1` (`mdsteele/rust-msi`, MIT, 7.23M+ downloads on crates.io) —
  `msi::Package::open(Cursor::new(data))`, `summary_info()`, `tables()`, `get_table()`,
  `select_rows(msi::Select::table(name))`, `streams()`, and `read_stream(&name)`.

## Fixture (`fixture.bin`)
Deterministic canonical Microsoft Windows Installer (`.msi`) package inside an MS-CFB v3
container (**202,752 bytes / 198.00 KiB**, SHA-256
`ac9cf7779ef689d0112a8dd1923e751f566309a2ae3fc64fcb3cb1a44e0ead91`, verified 2× identical):
- **Root Storage CLSID:** `000C1084-0000-0000-C000-000000000046` (`PackageType::Installer`).
- **SummaryInformation (`\x05SummaryInformation`):** UTF-8 (`CodePage = 65001`), title
  `"Installation Database"`, subject `"Apex Workstation Suite 4.2"`, author `"Blood-Libs"`,
  keywords, comments, template `"x64;1033"`, UUID, FILETIME timestamps, `page_count = 500`,
  `word_count = 2`, `creating_application = "Blood-Libs MSI Builder 1.0"`, `doc_security = 2`.
- **String Pool (`_StringPool` + `_StringData`):** `2,052` deduplicated UTF-8 strings (16-bit
  string references, crossing multiple 512-byte CFB sectors).
- **12 Database Tables (`1,280` total rows in transposed columnar layout):**
  - 2 catalog tables: `_Columns` (`55` rows), `_Tables` (`10` rows).
  - 10 standard Windows Installer tables (`1,215` user rows):
    `Property` (`40`), `Directory` (`60`), `Feature` (`25`), `Component` (`220`),
    `FeatureComponents` (`240`), `File` (`260`), `Registry` (`180`), `Shortcut` (`45`),
    `InstallExecuteSequence` (`90`), and `CustomAction` (`55`), mixing `Int16` (positive &
    negative `-1..-4`), `Int32` (positive & negative), `NULL`, primary-key, nullable, and
    localizable `Str` columns.
- **3 Embedded Binary Streams (`137,984` bytes total, MSI 6-bit encoded names):**
  - `Icon.AppIcon.ico`: `2,816` bytes (stored in CFB Root MiniStream + MiniFAT, `< 4096` B).
  - `Binary.InstallBanner.bmp`: `28,672` bytes (stored in regular 512-byte FAT sectors).
  - `media1.cab`: `106,496` bytes (multi-sector regular FAT stream).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Open the `.msi` package in memory; fold `package_type` tag (`Installer = 1`, `Patch = 2`,
   `Transform = 3`) and `database_codepage().id()` (`65001`).
2. Read `SummaryInfo` properties and fold in order: `title`, `subject`, `author`, `comments`,
   `creating_application`, `arch`, `page_count`, and `word_count`.
3. Collect all `12` tables (`tables()`, including `_Columns` and `_Tables`), sorted in ascending
   UTF-8 byte order, and fold `table_count`:
   - For each table: fold `name`, `col_count`, and every column's `(name, col_type_tag, max_len
     if Str, flags_bitmask)`.
   - Select all rows in table stream order: fold `row_count`, then for every cell fold:
     `Null -> tag 0`, `Int(v) -> tag 1 + (v as u32 as u64)`, `Str(s) -> tag 2 + s.len() + bytes`,
     `Binary -> tag 3`.
   - Fold `total_rows` (`1280`).
4. Collect all non-table embedded binary streams (`streams()`), sorted in ascending UTF-8 byte
   order, and fold `stream_count` (`3`):
   - For each stream: fold `name`, stream every payload byte into `h`, then fold `stream_len`.
   - Fold `total_stream_bytes` (`137984`).
5. Require `total_rows > 0 && stream_count > 0`; return `if h == REJECTED { h ^ 1 } else { h }`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x1e9fdf1d722c2106`
- Dec: `2206727659997372678`

## WASM32 Compatibility
- **Blood (`msi_installer` `v0.1.0`):** `caps: []`, `0 unsafe`, `0` external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports** and executes
  `one_call(fixture.bin)` with **0 heap allocations**.
- **Rust (`msi` `0.11.1`):** `msi 0.11.1` defines no optional Cargo features and depends
  unconditionally on `byteorder 1`, `cfb 0.16`, `encoding_rs 0.8`, and `uuid 1`. Because
  `cfb 0.16` unconditionally depends on `web-time 1.1` (`wasm-bindgen` + `js-sys`) on
  `target_arch = "wasm32"`, compiling `msi 0.11.1` for `wasm32-unknown-unknown` pulls in
  `__wbindgen_*` host imports (making freestanding 0-import WASM32 unsupported for upstream
  Rust, automatically classified as `wasm_rust_unsupported` by the benchmark runner while the
  full Native x86_64 duel and Blood freestanding WASM32 run proceed normally).
