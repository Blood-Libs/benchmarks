# 176-ext4-image Benchmark Workload (Linux ext4 Filesystem Image Codec)

## Libraries Compared
- **Blood:** `ext4_image` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `ext4_image.Ext4View`, `BlockGroupDesc`, `InodeView`,
  `DirEntryIter`, O(log N) extent-tree lookup (`ExtentHeader` / `ExtentIdx` / `ExtentLeaf`),
  `read_file_range_into`, `read_symlink_into`, and full Castagnoli CRC32C (`0x82F63B78`)
  `METADATA_CSUM` validation across Superblock, Block Group Descriptor, Inodes, Extent Tree
  child blocks, and Directory `0xDE` tail blocks — **0 heap allocations** across the entire
  `one_call` on the real 256 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the
  Blood BIR VM).
- **Rust:** `ext4-view` `1.0.0` (`nicholasbishop/ext4-view-rs`, MIT OR Apache-2.0,
  `default-features = false`, `#![no_std]` + `alloc`, depending only on `bitflags` + `crc`) —
  zero-copy `Ext4Read` slice adapter into `Ext4::load`, `fs.uuid()`, `fs.label()`,
  `fs.metadata(Path::new("/"))`, recursive `fs.read_dir(...)`, `entry.metadata()`,
  `fs.open(...)` + `File::read_bytes(&mut scratch)`, and `fs.read_link(...)`.

## Fixture (`fixture.bin`)
Deterministic canonical Linux ext4 filesystem image (**262,144 bytes / 256.00 KiB**, `256` blocks × `1024` B,
SHA-256 `45a99db3adc5a9fef11a9ed72071a84de341126e431d33d90bee84e1185cd9b2`, verified 2× identical):
- **Geometry:** `block_size = 1024`, `first_data_block = 1`, `blocks_per_group = 255`,
  `inodes_per_group = 128`, `inode_size = 256`, `desc_size = 64` (`218/256` blocks used, `98/128` inodes used).
- **Features:**
  - `s_feature_incompat`: `FILETYPE | EXTENTS | 64BIT | CSUM_SEED` (`0x20C2`)
  - `s_feature_ro_compat`: `SPARSE_SUPER | LARGE_FILE | HUGE_FILE | DIR_NLINK | EXTRA_ISIZE | METADATA_CSUM` (`0x046B`)
- **Full `METADATA_CSUM` CRC32C (`0x82F63B78`):** valid checksums on the Superblock, Block Group
  Descriptor 0, all 98 allocated Inodes, every non-root Depth-1 Extent Tree block, and every
  Directory block (`0xDE` 12-byte tail entry).
- **Directory Tree (`14` subdirectories, `66` regular files, `8` symlinks, `132,346` logical file bytes):**
  - Nested up to depth 4 (`/etc/systemd/system`, `/etc/conf.d`, `/usr/bin`, `/usr/lib`,
    `/usr/share/doc`, `/var/log`, `/var/cache`, `/opt/service`).
  - **Multi-block directory:** `/usr/share/doc` holds 34 documentation files spanning **2 checksummed
    1024B directory blocks**.
  - **Multi-extent files (depth-0 & depth-1):** `/usr/bin/codec_tool` (3 non-contiguous extents,
    depth 0), `/usr/lib/libcodec.so` (4 non-contiguous extents, depth 0), `/usr/bin/ext4_scanner`
    (6 non-contiguous extents, **depth 1** with 2 checksummed child leaf blocks), and
    `/opt/service/sharded.bin` (5 non-contiguous extents, **depth 1** with 1 checksummed child leaf block).
  - **Sparse files with real extent holes:** `/var/cache/sparse_ring.dat` (9,000 B with leading,
    middle, and trailing holes), `/var/cache/sparse_journal.dat` (8,192 B), `/var/cache/sparse_zero.dat`
    (4,096 B, 0 extents), plus empty file `/var/cache/empty.lock` (0 B).
  - **High 32-bit UID/GID:** `/opt/service/*` exercises `l_i_uid_high` / `l_i_gid_high` (`70001:70002`).
  - **Fast & long symlinks:** 5 inline fast symlinks (`<= 59` B in `i_block`, relative & absolute) and
    3 block-backed extent symlinks (`>= 60` B: `67` B, `68` B, `76` B).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Open and validate the ext4 image (superblock, magic, features, superblock CRC32C, all block group descriptors + CRC32C).
2. Fold superblock `uuid` (16 bytes) and `volume_name` / `label` (16 raw bytes).
3. Read root directory `/` metadata and fold `mode & 0o7777`, `uid`, `gid`, `size`, `mtime.seconds`.
4. Depth-first recursive walk from `/` in exact on-disk `read_dir` order (skipping `.` and `..`, max depth 16):
   - Verify `entry.file_type == metadata.file_type` (symlink metadata is read without following targets).
   - Fold `depth`, `name.len()`, `name` bytes, `file_type_tag` (`1..=7`), `mode & 0o7777`, `uid`, `gid`, `size`, `mtime.seconds`.
   - **Regular file:** stream all `0..size` bytes (zero-filling sparse holes) via a 1024-byte stack scratch buffer and fold every byte; accumulate `file_count` and `total_file_bytes`.
   - **Symlink:** read symlink target bytes (fast inline or block-backed), fold `target.len()` and `target` bytes; increment `symlink_count`.
   - **Directory:** increment `dir_count` and recurse at `depth + 1`.
5. Require `file_count > 0`, fold `dir_count` (`14`), `file_count` (`66`), `symlink_count` (`8`), and `total_file_bytes` (`132346`). If `h == REJECTED`, return `h ^ 1`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum (`one_call(fixture.bin)`):
- Hex: `0xa9dc828fb2cf04ee`
- Dec: `12239801440978011374`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `ext4_image`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `ext4-view 1.0.0`:** compiled with `default-features = false` (`#![no_std]` + `alloc`, depending only on `bitflags` and `crc`), fed by a zero-copy in-memory `Ext4Read` slice adapter with no OS, filesystem, clock, or RNG calls — compiles to freestanding `wasm32-unknown-unknown` with **0 host imports**.
