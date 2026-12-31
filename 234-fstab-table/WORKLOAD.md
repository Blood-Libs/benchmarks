# 234-fstab-table Benchmark Workload (Enterprise Linux `/etc/fstab` Streaming Codec)

## Libraries Compared
- **Blood:** `fstab_table` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  validates UTF-8 once via `std.bytes.is_valid_utf8`, then streams all entries directly over the
  input `[u8]` slice via `FstabLineIter.next_entry` + `MountOptionIter` using SIMD scanners
  (`std.bytes.find_byte`, `std.bytes.find_byte2`, `std.bytes.find_byte3`,
  `std.bytes.find_stop_nibble`), zero-copy borrowing plain fields and unescaping octal sequences
  (`\040`, `\011`, `\012`, `\134`, `\NNN`, `\\`) into a stack `[u8; 512]` buffer via
  `unescape_field_into` — **0 heap allocations** across the entire 300.51 KiB `fixture.bin`
  (proven under `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `mount-fstab` `0.1.1` (`franckcl1989/mount-fstab`, MIT, `#![forbid(unsafe_code)]`) —
  parses the full in-memory `&str` via `Fstab::parse_str(text)` (handling `#` comments, blank
  lines, CRLF/LF, 4/5/6 fields, octal escapes, `UUID=`/`LABEL=`/`PARTUUID=`/`PARTLABEL=`/`ID=`/
  device/NFS/CIFS/pseudo-fs specifiers, and structured comma-separated mount options with quoted
  values).
  - *Why `mount-fstab 0.1.1` instead of `fstab 0.4.0`:* The primary upstream studied for the
    Blood library (`cholcombe973/fstab` `0.4.0`, MIT, 1.09M+ downloads, SHA
    `9c44edde811d9fde708015134328b499d31c5e36`) keeps `FsTab::parse_entries<T: Read>` private
    (`fn`, not `pub fn`) and only exposes disk-backed `FsTab::get_entries(&self)` calling
    `File::open`, making in-memory and freestanding `wasm32-unknown-unknown` benchmarking
    impossible. Similarly, `proc-mounts 0.3.0` imports `std::os::unix::ffi::{OsStrExt,
    OsStringExt}` unconditionally (cannot compile on `wasm32-unknown-unknown`), and
    `procfs-core 0.18.0` parses `/proc/mounts` only (rejects `#` comments, blank lines, and tab
    separators, and stores options in an unordered `HashMap`). `mount-fstab 0.1.1` provides a
    public in-memory `Fstab::parse_str(&str)` API implementing full `fstab(5)` semantics on both
    native Linux x86_64 and freestanding `wasm32-unknown-unknown`.

## Fixture (`fixture.bin`)
Deterministic enterprise Linux cluster `/etc/fstab` corpus (**307,721 bytes / 300.51 KiB**,
SHA-256 `0eae317fafce4266065860082c9412d8768db4baa9a3df5c1d56da044a621e40`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **2,176 valid entries**, **53 `#` comments** (header + block dividers + indented comments),
  and **38 blank lines**, mixing tab and multi-space column separators, LF (`\n`) and CRLF
  (`\r\n`) endings, and 4-, 5-, and 6-field lines (`dump_freq` and `passno` defaulting to `0`
  when omitted per `fstab(5)`):
  - **Core OS mounts:** `UUID=` root (`ext4`), FAT `UUID=` EFI (`/boot/efi`, `vfat`),
    `PARTUUID=` `/boot`, LVM `/dev/mapper/...` (`swap` on `none` and `xfs`), `tmpfs`, `proc`,
    `sysfs`, `devpts`, `overlay`, `LABEL=` & `PARTLABEL=` with octal escapes (`\040`, `\134`),
    `ID=`, `PATH=`, IPv6 NFS (`[fd00:10:20::1]:/exports/...`), and CIFS (`//smb01.example.internal/...`).
  - **36 cluster storage blocks (2,160 entries):** `UUID=` (`ext4`/`xfs`/`vfat`), `PARTUUID=`
    (`btrfs` with subvolumes), `/dev/mapper/vg_*-lv_*`, escaped `LABEL=` + escaped mountpoints
    (`\040`, `\134`), NFSv4 (`nfs4`, hostname/IPv4/IPv6), CIFS (`cifs`), `tmpfs` (including
    SELinux quoted comma-bearing `context="...,..."`), `overlay` (`lowerdir`/`upperdir`/
    `workdir`), and `swap` entries — each with rich 4–10 mount option lists.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For every parsed entry in document order:
1. Increment `entry_count`.
2. Fold `spec.len()` and every UTF-8 byte of the decoded `fs_spec` string.
3. Fold `mountpoint.len()` and every UTF-8 byte of the decoded `fs_file` mountpoint.
4. Fold `vfs_type.len()` and every UTF-8 byte of `fs_vfstype`.
5. For each mount option `(key, opt_val)` in order:
   - Fold `key.len()` and every UTF-8 byte of `key`.
   - If `Some(val)`: fold `1`, `val.len()`, and every UTF-8 byte of `val`; else fold `0`.
6. Fold `opt_count`, `dump_freq as u64`, and `passno as u64`.

Finally fold `entry_count` into `h` (flipping bit 0 if `h == REJECTED`).

Verified bit-for-bit across Blood BIR VM (`@budget(max_heap_allocs: 0)` `one_call(fixture.bin)`),
independent JS byte-level oracle, and exact `mount-fstab 0.1.1` simulation:
- Hex: `0x32ec1f7502498bc9`
- Dec: `3669342383810120649`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `fstab_table`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `mount-fstab 0.1.1`:** `#![forbid(unsafe_code)]`, zero platform-specific code; its
  dependencies are `thiserror 2` (pure proc-macro) and `tempfile 3` (which gates `rustix` and
  `getrandom` out on `wasm32-unknown-unknown` via target `cfg`, using pure `file/imp/other.rs`
  and `fastrand` without `js` feature). Since `bench_rust` only invokes `Fstab::parse_str`, fat
  LTO eliminates `write_atomic`/`tempfile` completely, targeting freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
