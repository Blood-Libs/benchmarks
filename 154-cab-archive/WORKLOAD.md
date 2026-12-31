# 154-cab-archive Benchmark Workload (Microsoft Cabinet `.cab` MS-CAB v1.3 — `None` + Solid `MsZip` Decode)

## Libraries Compared
- **Blood:** `cab_archive` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `cab_archive.CabinetReader.open(blk)` with 4×-unrolled `CSUMCompute` verification, sequential
  folder decompression caching (inflating each solid MSZIP `CFDATA` block once per folder via a
  unified 64 KiB sliding window and 2-level 9-bit O(1) Huffman tables), and zero-copy streaming
  `fold_file_entry`.
- **Rust:** `cab` `0.6.0` (`mdsteele/rust-cab`, MIT, 8.6M+ downloads on crates.io; depends on
  pure-Rust `byteorder`, `flate2` [`rust_backend` / `miniz_oxide`], `lzxd`, `time`) —
  `cab::Cabinet::new(Cursor::new(blk))`, iterating `folder_entries()` -> `file_entries()`, and
  extracting every file via `cabinet.read_file(name)` into a stack `[u8; 4096]` buffer.

## Fixture (`fixture.bin`)
Deterministic 2-block `u32 BE` length-prefixed binary stream (**173,478 bytes / 169.41 KiB**,
SHA-256 `887c94d96cd8d5fa8b68c2b7c6fdf24986aca50c96a1c61a0450b25ef87bc191`) containing **2 valid
MS-CAB v1.3 `.cab` archives**, **5 folders**, and **54 files** (**370,112 bytes / 361.44 KiB**
uncompressed total):
1. **Block 0 — Uncompressed (`None`) `.cab` (`91,001` B raw / `90,112` B uncompressed, `set_id = 0x1540`):**
   - `2` folders (`2 + 2` `CFDATA` blocks of up to 32 KiB) containing `24` firmware & INI config
     files (`128 B .. 8 KiB`), including UTF-8 filenames (`ATTR_NAME_IS_UTF`), files straddling
     32 KiB block boundaries, and exact `CSUMCompute` checksums on every block.
2. **Block 1 — Solid `MsZip` (DEFLATE `"CK"`) `.cab` (`82,469` B raw / `280,000` B uncompressed, `set_id = 0x1541`):**
   - `3` solid-compressed folders (`3 + 3 + 3 = 9` `CFDATA` blocks compressed via Node.js
     `zlib.deflateRawSync` with `"CK"` prefix and exact `CSUMCompute` checksums) containing `30`
     files (structured JSON, server logs, Blood source modules, and mixed binary tables), with
     files deliberately straddling `32,768` and `65,536`-byte block boundaries.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Read 2 `u32 BE`-framed `.cab` slices and verify exact consumption (`pos == data.len()`).
2. For each `.cab`:
   - Open the cabinet and fold `set_id`, `i_cabinet`, and `num_folders`.
   - For each folder in index order (`0..num_folders`), fold `compression_type` tag (`None = 0`,
     `MsZip = 1`) and `num_data_blocks`.
   - For each file entry belonging to that folder (in `CFFILE` order), fold:
     `name_bytes.len()`, `name_bytes`, `uncompressed_size`, canonical attributes bitmask
     (`RDONLY=0x01 | HIDDEN=0x02 | SYSTEM=0x04 | ARCH=0x20 | EXEC=0x40 | NAME_IS_UTF=0x80`),
     and every decompressed byte of the file (verifying `CSUMCompute` checksums and exact byte
     length `== uncompressed_size`).
   - Fold `cab_files`.
3. Fold `total_files` (`54`).

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x956256798d741b6b`
- Dec: `10764261139433134955`

## WASM32 Compatibility
Both Blood `cab_archive` (`caps: []`, `0 unsafe`) and Rust `cab 0.6.0` (using pure-Rust
`flate2` `rust_backend`/`miniz_oxide`, `byteorder`, `lzxd`, and `time` without wall-clock calls
on the read path) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
