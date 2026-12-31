# 175-fatfs-image Benchmark Workload (Microsoft FAT12 / FAT16 / FAT32 + VFAT LFN Images)

## Libraries Compared
- **Blood:** `fatfs_image` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `fatfs_image.FatVolumeView`, Brent cycle-safe `ClusterChainIter`,
  `DirEntryIter` (fixed root & cluster-chain subdirectories with full VFAT LFN UTF-16LE +
  rotated 8-bit checksum reconstruction and `name_utf8_into` into a stack scratch buffer),
  and zero-copy `FileChunkIter` — **0 heap allocations** across the entire 280.01 KiB
  `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `fatfs` `0.3.6` (`rafalh/rust-fatfs`, MIT, 2.35M+ downloads, `default-features = false`,
  `features = ["std", "alloc"]` — `chrono` disabled for 0 host imports on `wasm32-unknown-unknown`) —
  `fatfs::FileSystem::new(ReadOnlyCursor::new(blob), FsOptions::new())` (`fat_type()`,
  `cluster_size()`, `volume_id()`, `volume_label_as_bytes()`, recursive `root_dir().iter()`,
  `DirEntry::file_name()`, `attributes()`, `len()`, `to_dir()`, `to_file().read(&mut scratch)`).

## Fixture (`fixture.bin`)
Deterministic binary stream (**286,732 bytes / 280.01 KiB**, SHA-256
`aaff448023240b489383771f9e89ba79c2197e96d4c3eff6258beb3fce21fce4`) containing **3 complete real
FAT12 filesystem images** (`24` nested subdirectories, `94` regular files) framed as
`(len: u32_be, image_bytes[len])`:

0. **Image #0 (`98,304` bytes / `96.00` KiB — `192` sectors × `512` B, `1` sector/cluster, `224` root entries, `2` FATs, label `FAT12_ALPHA`):**
   - `36` files across root + `6` nested directories (`docs/`, `docs/2026/`, `assets/textures/`,
     `assets/shaders/`, `src/modules/core/`, `batch/`).
   - Pure 8.3 uppercase names (`README.TXT`, `LICENSE`, `MANIFEST.CFG`), empty file (`EMPTY.DAT`),
     long mixed-case VFAT LFNs (up to 48 chars), UTF-8 Unicode LFNs (`café-résumé-2026.txt`,
     `relatório-operação-αβγ.md`), intentionally fragmented multi-cluster files (strides `2..5`),
     and a multi-cluster subdirectory (`batch/` with 20 files spanning 3+ clusters).
1. **Image #1 (`98,304` bytes / `96.00` KiB — `192` sectors × `512` B, `2` sectors/cluster = `1024` B clusters, `128` root entries, `2` FATs, label `FAT12_BETA`):**
   - `28` files across root + `6` nested directories (`firmware/bootloader/`, `firmware/drivers/`,
     `telemetry/logs/`, `profiles/users/`).
   - Long LFNs up to 71 chars (6 LFN slots each), large fragmented multi-cluster payloads (up to
     `4,300` bytes), empty file, and interspersed deleted directory slots (`0xE5`) skipped during
     directory iteration.
2. **Image #2 (`90,112` bytes / `88.00` KiB — `176` sectors × `512` B, `1` sector/cluster, `112` root entries, `2` FATs, label `FAT12_GAMMA` + root `VOLUME_ID` entry):**
   - `30` files across root + `6` nested directories (`archive/q1..q4/`, `configs/prod/`,
     `configs/staging/`).
   - Root `VOLUME_ID` entry (skipped by `root_dir()` / `Dir::iter()`), Windows NT lowercase 8.3
     entries (`nt_reserved` bits `0x08`/`0x10`/`0x18`: `readme.txt`, `config.INI`, `NOTES.md`),
     short-name collision group (`REPORT~1.BIN`..`REPORT~8.BIN`), deleted slot (`0xE5`), Unicode
     LFNs, and fragmented multi-cluster chains (strides `1..5`).

*(Full FAT12, FAT16, and FAT32 + FSInfo + Backup Boot Sector coverage is verified in the `fatfs_image` library test suite.)*

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(len, image)` record in `fixture.bin`:
1. Fold `len`.
2. Mount volume (`FatVolumeView.parse` / `fatfs::FileSystem::new`) and fold:
   - `fat_type_tag` (`12` / `16` / `32`), `cluster_size`, `volume_id`, `volume_label.len()`,
     and `volume_label` bytes (trailing spaces trimmed).
3. Recursively traverse every directory starting at root (`depth = 0`), skipping `.` and `..`:
   - For each entry fold `depth`, `is_dir` (`1` or `0`), `attrs & 0x3F`, `file_size`,
     `name_utf8.len()`, and `name_utf8` bytes (VFAT LFN or NT-cased 8.3 short name).
   - If directory: increment `dir_count` and recurse (`depth + 1`).
   - If regular file: increment `file_count`, stream every payload byte in cluster-chain order
     into FNV-1a, and verify `bytes_read == file_size`.
4. After each image verify `file_count > 0` and fold `dir_count`, `file_count`.
5. At EOF verify `img_count > 0` and fold `img_count` (`3`), `total_dirs` (`24`), `total_files` (`94`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x2f809c2e59398e8d`
- Dec: `3422907439680949901`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `fatfs_image`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `fatfs 0.3.6`:** `default-features = false, features = ["std", "alloc"]` disables `chrono`
  (removing all clock/OS host calls); `FsOptions::new()` uses `fatfs`'s built-in zero-syscall
  `DefaultTimeProvider` (`1980-01-01 00:00:00`), and `ReadOnlyCursor<&[u8]>` wraps in-memory
  `std::io::Cursor<&[u8]>` with zero disk/OS/clock/RNG imports — compiles to freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
