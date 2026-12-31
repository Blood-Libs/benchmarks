# 201-pmtiles Benchmark Workload (Protomaps PMTiles v3 Map Tile Archive Codec)

## Libraries Compared
- **Blood:** `pmtiles` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `pmtiles.PmtilesZeroAllocView.parse`, `pmtiles.Header`,
  branchless 64-byte LUT Hilbert curve `zxy_to_tile_id` / `tile_id_to_zxy`, zero-alloc
  `decode_directory_into` into reusable stack buffers (`[DirEntry; 64]` root + `[DirEntry; 4096]`
  lazy leaf directory pool), O(log N) binary search `find_tile_in_entries`, and zero-copy
  `view.tile_slice` — **0 heap allocations** across the entire 228.37 KiB `fixture.bin` and all
  1,500 tile queries (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `pmtiles` `0.28.1` (`stadiamaps/pmtiles-rs`, `MIT OR Apache-2.0`,
  `default-features = false`, plus `bytes = "1.10"`) — synchronous pure-Rust APIs
  `Header::try_from_bytes`, `Directory::try_from`, `Directory::find_tile_id`, `TileCoord::new`,
  `TileId::from`, `TileCoord::from`, and `DirEntry` getters (`offset`, `length`, `is_leaf`),
  lazily caching each decoded leaf `Directory` in a `Vec<(u64, u32, Directory)>` and slicing tile
  payloads directly from `&pm[..]`.

## Fixture (`fixture.bin`)
Deterministic framed **Protomaps PMTiles v3** benchmark fixture (**233,849 bytes / 228.37 KiB**,
SHA-256 `fc1ef2c6fa5856fc8e5120bfe266bf3b7571fb03d6b50f72f6b520e082d2a94f`, verified 2× identical
via `gen_fixture.mjs`):

- **Framing:** `[pmtiles_len: u32 LE][pmtiles_bytes (220,341 B)][num_queries: u32 LE (1,500)][(z: u8, x: u32 LE, y: u32 LE) × 1,500 (13,500 B)]`.
- **Canonical PMTiles v3 Archive (`220,341` bytes):**
  - **Header (`127` bytes):** `spec_version = 3`, `clustered = true`, `internal_compression = None`,
    `tile_compression = None`, `tile_type = Mvt`, `min_zoom = 0`, `max_zoom = 14`, bounds
    `[-47.0, -23.8, -46.2, -23.2]`, center `(10, -46.6333080, -23.5505200)`.
  - **Root Directory (`111` bytes):** 16 leaf directory pointers (`run_length == 0`) with contiguous
    `offset == 0` varint encoding.
  - **JSON Metadata (`261` bytes):** valid TileJSON-compatible UTF-8 metadata object describing
    `roads` and `buildings` vector layers.
  - **Leaf Directories (`27,264` bytes across `16` leaves × `250` entries = `4,000` tile entries):**
    - Spans zooms `0..=14` in strictly ascending Hilbert `tile_id` order (`6,837` addressed tiles).
    - Includes **`948` multi-tile runs (`run_length` in `2..=6`)** alongside single-tile entries,
      mixing contiguous (`offset == 0`) and deduplicated (`offset + 1`) varint offsets.
  - **Tile Data (`192,578` bytes across `256` unique synthetic MVT vector tile payloads, 600–919 B each).**
- **Query Workload (`1,500` deterministic shuffled `(z, x, y)` queries across zooms `0..=14`):**
  - `900` direct entry hits distributed across all 16 leaf directories.
  - `350` interior hits on `run_length > 1` entries (`entry.tile_id + k`, `1 <= k < run_length`).
  - `250` valid `(z, x, y)` gap misses.
  - Every one of the `16` leaf directories is touched and decoded once per call (`decoded_leaves = 16`,
    `found_count = 1,250`, `miss_count = 250`, `total_tile_bytes = 938,930`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Validate framing (`pmtiles_len`, `num_queries`, exact byte length).
2. Parse and validate the 127-byte PMTiles v3 `Header` (`spec_version == 3`, `internal_compression == None`,
   `tile_compression == None`, `tile_type == Mvt`, all sections in bounds) and fold:
   `spec_version`, `root_dir_bytes`, `leaf_dirs_bytes`, `tile_data_bytes`, `n_addressed_tiles`,
   `n_tile_entries`, `n_tile_contents`, `clustered (0|1)`, `min_zoom`, `max_zoom`.
3. Decode the `root_dir` (16 leaf pointers).
4. For each of the `1,500` queries `(z, x, y)`:
   - Compute `tile_id = zxy_to_tile_id(z, x, y)` and verify inverse `tile_id_to_zxy(tile_id) == (z, x, y)`.
   - Fold `tile_id`.
   - Binary-search `root_dir`; on leaf pointer (`run_length == 0`), look up `(offset, length)` in the
     32-slot lazy leaf directory cache (decoding on first touch) and binary-search that `leaf_dir`.
   - On hit: fold `found_flag = 1`, `entry.offset`, `entry.length`, and **every byte of the tile slice**.
   - On miss: fold `found_flag = 0`.
5. Require `found_count > 0`, fold `num_queries` (`1500`), `found_count` (`1250`), `miss_count` (`250`),
   `decoded_leaves` (`16`), and `total_tile_bytes` (`938930`). Guard `if h == REJECTED { h ^ 1 } else { h }`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0xd5592806d8de5fe8`
- Dec: `15373362812879265768`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `pmtiles`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports** (and does not pull `std.compress.gzip`
  into the WASM bundle when using `PmtilesZeroAllocView`).
- **Rust `pmtiles 0.28.1` (`default-features = false` + `bytes = "1.10"`):** Disabling default
  features (`file-async-tokio`, `iter`) removes `tokio`, `rustix`, `reqwest`, `async-stream`, and
  `futures-util`, leaving only pure-Rust dependencies (`bytes`, `fast_hilbert`, `flate2` with pure-Rust
  `zlib-rs`, `integer-encoding`, `thiserror`). Calling synchronous `Header::try_from_bytes`,
  `Directory::try_from`, `Directory::find_tile_id`, `TileCoord`, and `TileId` avoids `PmTilesReader`'s
  `block_on` / `std::thread` waker and compiles cleanly to freestanding `wasm32-unknown-unknown` with
  **0 host imports**.
