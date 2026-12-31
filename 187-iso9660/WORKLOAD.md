# 187-iso9660 Benchmark Workload (ISO 9660 / ECMA-119 Optical Disc Filesystem Codec)

## Libraries Compared
- **Blood:** `iso9660` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `iso9660.Iso9660View`, `VolumeDescriptorView`, `DirRecordView`,
  `DirEntryIter` (crossing 2,048-byte sector boundaries on `record_len == 0`), and zero-copy
  `read_file_slice` — **0 heap allocations** across the entire `one_call` on the real 290 KiB
  `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `iso9660` `0.1.1` (`ids1024/iso9660-rs`, `MIT OR Apache-2.0`, `default-features = false`,
  dependencies: `bitflags 2.0`, `nom 7.1`, `time 0.3`) — `ISO9660::new(Cursor::new(data))`,
  `fs.block_size()`, PVD string accessors, recursive `ISODirectory::contents()`,
  `DirectoryEntry::{Directory, File}`, `entry.header().extent_loc`, `file.size()`, `file.version`,
  and `ISOFile::read()` streaming all file bytes into a 2,048-byte stack buffer.

## Fixture (`fixture.bin`)
Deterministic canonical **ISO 9660 / ECMA-119** optical disc image (**296,960 bytes / 290.00 KiB =
145 sectors of 2,048 bytes**, SHA-256
`9564ca4ca93595961c30cc3c3909e3f37982b9326a72c73a9da9d4ff5b3e1e4a`):

- **System Area:** 16 zero sectors (`32,768` bytes, sectors `0..16`).
- **Volume Descriptors:** Primary Volume Descriptor (sector `16`, `volume_id = "BLOOD_ISO9660_BENCH"`,
  `volume_set_id = "BLOOD_LIBS_187_SET"`, `publisher_id = "BLOOD_LIBS_BENCHMARK"`,
  `preparer_id = "GEN_FIXTURE_MJS"`, `application_id = "ISO9660_BENCHMARK_V1"`,
  `bibliographic_file_id = "BIBLIO.TXT"`, valid 17-byte ASCII decimal timestamps) +
  Volume Descriptor Set Terminator (sector `17`).
- **Path Tables:** Breadth-first sorted Type L (little-endian, sector `18`) and Type M
  (big-endian, sector `19`) covering all 12 directories.
- **Directory Hierarchy (12 directories across 3 nesting levels):**
  - `/`, `/ASSETS`, `/ASSETS/SHADERS`, `/ASSETS/TEXTURES`, `/DATA`, `/DATA/MANY`,
    `/DOCS`, `/DOCS/SPECS`, `/LOGS`, `/SRC`, `/SRC/CORE`, `/SRC/UTILS`.
  - `/DATA/MANY` is a **multi-sector directory** (`4,096` bytes = `2` sectors) containing `46`
    records (`.`, `..`, and `44` files), terminating sector 0 at byte `2,012` with `0x00` padding
    and continuing `3` records in sector 1 so `record_len == 0` sector-boundary stepping is exercised
    on every call.
- **Files (64 files, `191,287` bytes / `186.80 KiB` total content):**
  - Includes `0`-byte empty file (`/LOGS/EMPTY.LOG`), small files (`512`–`1,536` bytes),
    exact-sector and off-by-one files (`2,049`B, `4,096`B), multi-sector files up to `12,288` bytes
    (`12 KiB`: `ECMA119.TXT`, `ALBEDO.BIN`), `;1` version suffixes, and extensionless trailing-dot
    names (`MAKEFILE.;1`, `LICENSE.;1`, `ITEM_000.;1` -> normalized to `MAKEFILE`, `LICENSE`,
    `ITEM_000`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Open the ISO 9660 image (`Iso9660View.parse` / `ISO9660::new(Cursor::new(data))`).
2. Fold PVD metadata: `block_size` (`2048`), followed by `(len, bytes)` of `volume_set_id`,
   `publisher_id`, `preparer_id`, `application_id`, and `bibliographic_file_id`.
   *(Note: `copyright_file_id` and `abstract_file_id` are left empty and omitted from the fold
   because `iso9660 0.1.1` reads 38B/36B instead of ECMA-119's 37B/37B at offset 739.)*
3. Recursively walk the directory tree from root (`depth = 0`, guard `depth <= 32`) in on-disk
   directory record order:
   - **Directory record:** fold tag `1`, `depth`, `identifier.len()`, `identifier` bytes (`.` for
     `0x00`, `..` for `0x01`, else directory name), `extent_length`, `extent_lba`. If not `.` or
     `..`, increment `subdir_count` and recurse at `depth + 1`.
   - **File record:** fold tag `2`, `depth`, `identifier.len()`, normalized `identifier` bytes
     (`;version` and trailing `.` stripped), `size`, `extent_lba`, `version`, and **every byte of
     the file's content**. Verify read byte count equals `size`; increment `file_count` and add
     `size` to `total_file_bytes`.
4. Verify `file_count > 0`, then fold `subdir_count` (`11`), `file_count` (`64`), and
   `total_file_bytes` (`191287`). If result equals `REJECTED`, XOR with `1`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x1f2a37ec5f556ca1`
- Dec: `2245668852548856993`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `iso9660`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `iso9660 0.1.1`:** `default-features = false` pulls only `bitflags 2.0`, `nom 7.1`
  (`memchr`, `minimal-lexical`), and `time 0.3` (`time-core`; pure calendar date/time construction
  without `local-offset` or OS clock calls). In-memory reading via `ISO9660::new(Cursor::new(data))`
  performs zero filesystem, network, clock, or RNG syscalls — compiles to freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
