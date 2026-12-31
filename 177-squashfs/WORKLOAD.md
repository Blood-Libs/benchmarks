# 177-squashfs Benchmark Workload (Linux SquashFS v4.0 `"hsqs"` Filesystem Images)

## Libraries Compared
- **Blood:** `squashfs` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `squashfs.Superblock.parse`, `squashfs.SquashfsArchive` + reusable `squashfs.SquashfsCache`
  (RFC 1950 zlib/DEFLATE via `std.compress.deflate` with reusable `InflateScratch` + O(1) fragment
  block caching + streaming `visit_dfs` & `stream_file_chunks`) for Gzip-compressed images, and
  zero-allocation `squashfs.ZeroAllocSquashfsView` (`@budget(max_heap_allocs: 0)` proven across
  the entire 128 KiB uncompressed Image 1!) for uncompressed images.
- **Rust:** `backhand` `0.25.5` (`wcampbell0x2a/backhand`, `MIT OR Apache-2.0`, 765K+ downloads,
  `default-features = false, features = ["gzip"]`, using pure-Rust `flate2` with `zlib-rs` and
  zero C dependencies) — `FilesystemReader::from_reader(Cursor::new(blob))`, iterating all
  `fs.files()`, reading every file via `fs.file(f).reader_checked()?.read_to_end(&mut file_buf)`.

## Fixture (`fixture.bin`)
Deterministic binary stream (**221,192 bytes / 216.01 KiB**, SHA-256
`e31fe5a9dc6eb2f91429da12ea5f39918de9a1ba11ae14df19560fa547313b66`) containing **2 real Linux
SquashFS v4.0 (`"hsqs"`) filesystem images** framed as `(len: u32_be, image_bytes[len])`,
totaling **448,752 uncompressed file bytes (438.23 KiB)** across **157 nodes** (`110` files,
`27` directories, `14` symlinks, `6` special device/IPC nodes):

### Image 0 — Gzip/Zlib-Compressed SquashFS v4.0 (`90,112` bytes / `88.00` KiB on disk; `315,898` B uncompressed)
- `block_size = 16384` (`16 KiB`, `block_log = 14`), `compressor = Gzip (1)`, `flags = ALWAYS_FRAGS | NO_XATTRS`, `4 KiB` padded.
- **94 nodes:** root `/` + `15` nested subdirectories (`/dev`, `/etc`, `/etc/conf.d`, `/etc/init.d`, `/opt/app/assets`, `/run`, `/usr/bin`, `/usr/lib`, `/usr/share/doc`, `/var/log`, etc.), **66 files** (2 empty files, 56 small fragment-packed configs/scripts/sources/assets across `11` compressed fragment blocks, 2 exact block multiples `16 KiB` & `32 KiB`, 4 multi-block files with tail fragments `19.5–51.1 KiB`, 1 sparse `ExtendedFile` with a `16 KiB` all-zero hole + tail fragment, 1 high-entropy `4 KiB` payload), **8 symlinks**, **4 special nodes** (block device, char device, FIFO, socket), `7` UID/GID entries.

### Image 1 — Uncompressed SquashFS v4.0 (`131,072` bytes / `128.00` KiB on disk; `132,854` B uncompressed)
- `block_size = 8192` (`8 KiB`, `block_log = 13`), `compressor = Gzip (1)`, `flags = UNCOMPRESSED_INODES | UNCOMPRESSED_DATA | UNCOMPRESSED_FRAGS | ALWAYS_FRAGS | NO_XATTRS`, `4 KiB` padded.
- **63 nodes:** root `/` + `10` nested subdirectories (`/bin`, `/cfg`, `/data/chunks`, `/data/tables`, `/dev`, `/lib`, `/meta`, `/srv/static`), **44 files** (1 empty file, 39 fragment-packed configs/chunks/tables/pages across `12` fragment blocks, 1 exact `8 KiB` block file, 2 multi-block files with tail fragments `13.6 KiB` & `21.3 KiB`, 1 sparse `ExtendedFile` with an `8 KiB` all-zero hole + tail fragment), **6 symlinks**, **2 special nodes** (char device, FIFO), `4` UID/GID entries.
- Proven **`@budget(max_heap_allocs: 0)`** on Blood's `ZeroAllocSquashfsView` across all 63 nodes and all `132,854` extracted file bytes!

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(blen: u32_be, blob[blen])` image record in `fixture.bin`:
1. Fold `blen`.
2. Open and validate the SquashFS v4.0 image.
3. Fold `block_size`, `block_log`, `mod_time`, `id_count`, every `id` in `id_table`, and `frag_count`.
4. Traverse all nodes in canonical sorted DFS pre-order (root `/` first; proven identical to `backhand`'s `PathBuf::cmp` sort on all 157 paths):
   - Fold `path.len()`, `path` UTF-8 bytes, `permissions`, resolved `uid`, resolved `gid`, `mtime`.
   - Fold node type tag + body:
     - `Dir` → tag `1`
     - `File` → tag `2`, `file_len`, and every extracted byte (data blocks + sparse zero holes + tail fragment)
     - `Symlink` → tag `3`, `target.len()`, and `target` bytes
     - `BlockDevice` → tag `4`, `device_number`
     - `CharDevice` → tag `5`, `device_number`
     - `Fifo / NamedPipe` → tag `6`
     - `Socket` → tag `7`
5. Verify `node_count == inode_count` (`> 0`) and fold `node_count`.
6. At EOF verify `img_count > 0` (`2`) and fold `img_count`.

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x650bf60248bb513c`
- Dec: `7281183712245141820`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `squashfs`:** `caps: []`, `0 unsafe`, zero external dependencies (uses `std.compress.deflate`
  pure-Blood RFC 1950 zlib/DEFLATE) — compiles directly to freestanding `wasm32-unknown-unknown`
  with **0 host imports** (verified by `check-bench-blood.sh` WASM workspace check).
- **Rust `backhand 0.25.5` (`wasm_rust_unsupported: true`):** Even with
  `default-features = false, features = ["gzip"]` (which selects pure-Rust `flate2` with `zlib-rs`
  and avoids all C libraries `liblzma-sys`/`zstd-safe` and `rayon`), `backhand 0.25.5`'s
  `src/v4/unix_string.rs` only implements `OsStrExt` and `OsStringExt` under `#[cfg(unix)]` and
  `#[cfg(windows)]` with no fallback for `wasm32-unknown-unknown`. There is no feature flag in
  `backhand 0.25.5` to enable `wasm32-unknown-unknown` compilation, so the native Linux `x86_64`
  duel runs both implementations identically while freestanding `wasm32-unknown-unknown` is
  supported exclusively by Blood `squashfs`.
