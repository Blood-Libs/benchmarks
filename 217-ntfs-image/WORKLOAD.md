# 217-ntfs-image Benchmark Workload (Microsoft NTFS Filesystem Image Codec)

## Libraries Compared
- **Blood:** `ntfs_image` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `ntfs_image.NtfsView`, `BootSector` (`"NTFS    "` OEM ID +
  `0x55 0xAA`), `read_mft_record_into` with in-place Update Sequence Array (USA) fixup verification,
  `AttributeIter`, `DataRunIter` (positive/negative LCN deltas & sparse runs), `StandardInformation`,
  `FileNameAttr` (zero-alloc UTF-16LE -> UTF-8), `VolumeInformationAttr`, `VolumeNameAttr`, and
  in-order B-tree `DirBTreeIter` (`$INDEX_ROOT` + `$INDEX_ALLOCATION` `"INDX"` with USA fixups) —
  **0 heap allocations** across the entire `one_call` on the real 242.00 KiB `fixture.bin`
  (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `ntfs` `0.4.0` (`ColinFinck/ntfs`, MIT OR Apache-2.0, 574K+ downloads,
  `default-features = false` — `#![no_std]` + `alloc` with `binrw::io::{Read, Seek}`) —
  zero-copy in-memory `SliceCursor<&[u8]>` into `Ntfs::new`, `volume_info`, `volume_name`,
  `root_directory`, recursive `directory_index().entries()`, `NtfsFile::info`, `NtfsFile::data("")`,
  and `NtfsReadSeek::read(&mut cur, &mut scratch)`.

## Fixture (`fixture.bin`)
Deterministic canonical Microsoft NTFS 3.1 filesystem image (**247,808 bytes / 242.00 KiB**,
`242` clusters × `1024` B, SHA-256
`61edb508c16e8b94a620e0b5761d109aa024e7345734eba0f10bca7e7cee9b83`, verified 2× identical):
- **Geometry:** `bytes_per_sector = 512`, `sectors_per_cluster = 2` (`cluster_size = 1024`),
  `file_record_size = 1024` (`clusters_per_file_record = -10`), `index_block_size = 2048`
  (`clusters_per_index_block = 2`), `mft_lcn = 1`, `mft_mirror_lcn = 71`, volume label
  `NTFS_BENCH_217`, volume serial `0x4e54465320260217`, NTFS version `3.1`.
- **Full USA Fixups:** valid Update Sequence Array (USA) fixups on all allocated `"FILE"` MFT
  records (`$MFT` 0, `$MFTMirr` 1, `$Volume` 3, root `.` 5, plus 6 subdirectories and 48 files)
  and all 5 `"INDX"` index allocation blocks.
- **Directory Tree (`6` subdirectories in 2–3 levels, `48` regular files, `159,478` logical file bytes / `155.74` KiB):**
  - Small `$INDEX_ROOT`-only directories: `/docs`, `/docs/specs`, `/src`.
  - Large `$INDEX_ALLOCATION` (`"INDX"`) B-tree directories: `/` (root), `/src/core`,
    `/src/codecs`, and **`/packages`** (24 files spanning **2 `"INDX"` leaf blocks** at `VCN 0`
    and `VCN 2` with a promoted separator key in `$INDEX_ROOT` + `$BITMAP`).
  - **File Storage Mix (`48` files):**
    - `16` resident `$DATA` files (`0` B empty file `/empty.lock` up to `240` B, including UTF-16LE
      Unicode names like `/docs/café-notes.txt`).
    - `13` contiguous single-run non-resident `$DATA` files (`1,950` B to `4,600` B, including
      `/docs/relatório-αβγ.md`).
    - `15` fragmented multi-run non-resident `$DATA` files (`4,200` B to `9,400` B) with out-of-order
      cluster allocation exercising **negative signed LCN deltas** (including
      `/packages/pkg_24_zulu_café.bin`).
    - `4` sparse non-resident `$DATA` files (`/sparse_ring.dat`, `/docs/specs/sparse-layout.dat`,
      `/src/codecs/sparse_codec.dat`, `/packages/pkg_13_mike.dat`) with real sparse runs
      (`off_bytes == 0`) zero-filled on read.
  - Note: `$UpCase` (record 10) is intentionally omitted from `fixture.bin` because `Ntfs::new`,
    `volume_info`, `volume_name`, `root_directory`, `directory_index`, `entries()`, `info()`,
    and unnamed `data(cur, "")` in `ntfs 0.4.0` do not require `read_upcase_table()`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Open and validate the NTFS image (`"NTFS    "` OEM ID, `0x55 0xAA`, BPB geometry, `$MFT` record 0).
   Fold `cluster_size`, `sector_size`, `file_record_size`, and `serial_number`.
2. Read `$Volume` (record 3) `$VOLUME_INFORMATION` and `$VOLUME_NAME`; fold `major_version`,
   `minor_version`, `volume_flags`, `volume_name_utf8.len()`, and `volume_name_utf8` bytes.
3. Open root directory `.` (record 5) and perform a depth-first recursive walk in exact NTFS
   `$I30` B-tree in-order (`depth = 0`, max depth `16`):
   - Open each child MFT record (`read_mft_record_into` / `ntfs.file`) and verify `is_directory`
     matches the `$FILE_NAME` index key; read `$STANDARD_INFORMATION.file_attributes`.
   - Fold `depth`, `file_record_number`, `name_utf8.len()`, `name_utf8` bytes, `is_directory`
     (`1` or `0`), `data_size` (`0` for dirs, unnamed `$DATA` byte length for files), and
     `file_attributes`.
   - **Directory:** increment `dir_count` and recurse at `depth + 1`.
   - **Regular file:** stream all `0..data_size` bytes of the unnamed `$DATA` attribute (resident,
     non-resident multi-run, or zero-filled sparse holes) via a 1024-byte stack scratch buffer
     and fold every byte; verify `total_read == data_size`; increment `file_count` and accumulate
     `total_file_bytes`.
4. Require `file_count > 0`, fold `dir_count` (`6`), `file_count` (`48`), and `total_file_bytes`
   (`159478`). If `h == REJECTED`, return `h ^ 1`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0xa25191c3c6238d54`
- Dec: `11696289977286757716`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `ntfs_image`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `ntfs 0.4.0`:** compiled with `default-features = false` (`#![no_std]` + `alloc`,
  pure Rust dependencies `arrayvec`, `binrw`, `bitflags`, `byteorder`, `derive_more`, `displaydoc`,
  `enumn`, `memoffset`, `nt-string`, `strum_macros`), fed by a zero-copy in-memory
  `SliceCursor<&[u8]>` implementing `binrw::io::{Read, Seek}` with no OS, filesystem, clock, or
  RNG calls — compiles to freestanding `wasm32-unknown-unknown` with **0 host imports**.
