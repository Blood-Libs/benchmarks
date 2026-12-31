# 149-cfb-ole2 Benchmark Workload (MS-CFB / OLE2 v3 512B & v4 4096B Full Tree Walk + All-Stream Read)

## Libraries Compared
- **Blood:** `cfb_ole2` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `cfb_ole2.CfbView.open_strict` + `CfbWalkIter` (in-place canonical preorder
  UTF-8 path stack with O(1) bitset cycle detection) + `StreamChunkIter` (zero-copy coalesced
  regular & mini-stream chunk slices with Brent cycle detection) — **0 heap allocations**
  across the entire `one_call` on the real 235,528-byte `fixture.bin` (verified by
  `@budget(max_heap_allocs: 0)` in BIR VM).
- **Rust:** `cfb` `0.17.0` (`mdsteele/rust-cfb`, MIT, 115.9M+ downloads on crates.io) —
  `cfb::CompoundFile::open(Cursor::new(blk))` + `comp.walk()` + `comp.open_stream(&path)` +
  `io::Read` into a stack `[u8; 4096]` buffer.

## Fixture (`fixture.bin`)
Deterministic 2-block `u32 BE` length-prefixed binary stream (**235,528 bytes / 230.01 KiB**,
SHA-256 `8bef0cfb09386f9f6a6cac763ead44401b58426955c594f3edbca8231660ee8e`) containing
**70 directory entries** and **60 streams** across both MS-CFB versions:

1. **Block 0 — MS-CFB Version 3 (`112,640` bytes / `110.00` KiB, 512-byte sectors):**
   - `219` regular sectors: `2` FAT sectors (multi-sector FAT), `11` directory sectors (`42`
     entries), `4` MiniFAT sectors (multi-sector MiniFAT), `50` MiniStream container sectors
     (`25,408` bytes), and `152` regular stream sectors.
   - `.msi`/`.doc`-style hierarchy: Root + `/Summary`, `/Tables`, `/Binaries`, `/Meta`,
     `/Meta/Nested` + **36 streams** (`24` mini-streams spanning `17 B..3,900 B` + `12` regular
     streams spanning `4,096 B..11,840 B`).
2. **Block 1 — MS-CFB Version 4 (`122,880` bytes / `120.00` KiB, 4096-byte sectors):**
   - `29` regular sectors: `1` FAT sector, `1` directory sector (`28` entries), `1` MiniFAT
     sector, `6` MiniStream container sectors (`21,312` bytes), and `20` regular stream sectors.
   - Hierarchy: Root + `/Docs`, `/Assets`, `/Index` + **24 streams** (`16` mini-streams
     spanning `32 B..3,950 B` + `8` regular streams spanning `4,096 B..13,500 B`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Read 2 `u32 BE`-framed MS-CFB blocks and verify exact byte consumption (`pos == data.len()`).
2. For each block (Block 0 expecting `V3` = `3`, Block 1 expecting `V4` = `4`):
   - Open the compound file, verify version, and fold `ver_num` (`3` or `4`).
   - Traverse all directory entries in canonical preorder (`walk()` order: Root `"/"`, then
     in-order sibling BST with immediate preorder descent into storage children):
     - Fold `ver_num`, `is_stream` (`1` or `0`), `path_utf8.len()`, every byte of `path_utf8`,
       and `stream_len` (for Root Storage, the MiniStream container byte length; for nested
       storages, `0`; for streams, the exact stream byte length).
     - If `is_stream`: read every byte of the stream (whether mini-stream via MiniFAT +
       Root MiniStream or regular stream via FAT), verify exact byte count equals `stream_len`,
       and fold every payload byte into `h`.
   - Fold `entry_count` (`42` / `28`) and `stream_count` (`36` / `24`).
3. Fold `total_entries` (`70`) and `total_streams` (`60`).
4. Guard against `REJECTED`: `if h == REJECTED { h ^ 1 } else { h }`.

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0xe561518ea43c42ae`
- Dec: `16528581780509049518`

## WASM32 Compatibility
- **Blood (`cfb_ole2` `v0.1.0`):** `caps: []`, `0 unsafe`, `0` external dependencies — compiles
  to freestanding `wasm32-unknown-unknown` with **0 host imports** and runs `one_call(fixture.bin)`
  with **0 heap allocations**.
- **Rust (`cfb` `0.17.0`):** Runtime dependencies are `fnv 1.0`, `uuid 1` (default `std` feature
  only — no `v4`/`getrandom`), and `web-time 1` (only referenced by wall-clock timestamp/write
  methods such as `Timestamp::now()`, `Entry::created()`, and `Entry::modified()`, which are
  never called by this read-only traversal & stream-read kernel and are eliminated under
  `lto = "fat"`). If any future toolchain/crate revision leaks a `web-time` JS host import on
  `wasm32-unknown-unknown`, `run-all.mjs` classifies Rust WASM as `wasm_rust_unsupported`
  automatically while completing the full Native x86_64 duel and Blood freestanding WASM32 run.
