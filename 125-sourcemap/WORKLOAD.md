# 125-sourcemap Benchmark Workload (ECMA-426 / Source Map v3 Decode + Index Flatten + `lookup_token`)

## Libraries Compared
- **Blood:** `sourcemap` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `sourcemap.decode_slice`, `sourcemap.SourceMap`, `sourcemap.SourceMapIndex`,
  `SourceMapIndex.flatten`, `SourceMap.lookup_token`, `SourceMapIndex.lookup_token`.
- **Rust:** official Sentry crate `sourcemap` `9.3.2` (`getsentry/rust-sourcemap`,
  `default-features = false`) — `sourcemap::decode_slice`, `DecodedMap`, `SourceMap`,
  `SourceMapIndex::flatten`, `SourceMap::lookup_token`, `SourceMapIndex::lookup_token`.

## Fixture (`fixture.bin`)
Deterministic binary bundle (**158,865 bytes / 155.14 KiB**, SHA-256
`9de92ed939182b045814326ee72360cce86e3e680467b26348636386bce0fd92`) with layout:
- Header: ASCII magic `"SMAP"` (`4` B) + `map_count: u32 LE` (`3`)
- Three `u32 LE` length-prefixed ECMA-426 Source Map v3 JSON payloads:
  1. **Map 0 (`67,432` B):** Regular Source Map v3 with leading anti-XSSI prefix `)]}'\n`,
     `sourceRoot: "webpack:///app/"` (mixing relative, `/node_modules/...`, and `https://...`
     sources), `24` sources with `sourcesContent`, `220` names, `ignoreList`, camelCase `debugId`,
     and **`5,000` VLQ tokens** across `230` generated lines (including empty line 0 and periodic
     empty lines, plus 1-field unmapped, 4-field, and 5-field segments).
  2. **Map 1 (`44,750` B):** Regular Source Map v3 with `18` vendor sources and `sourcesContent`,
     `160` names, `ignoreList`, legacy snake_case `debug_id` (32 compact hex normalized to 36-char
     canonical UUID), and **`3,258` VLQ tokens** across `170` lines.
  3. **Map 2 (`28,659` B):** Indexed Source Map (`sections`) with **4 embedded sections**
     at offsets `(0, 0)`, `(42, 12)`, `(86, 0)`, `(130, 8)` (exercising column-shifted first-line
     adjustment, `sourceRoot`, shared source deduplication, and `ignoreList`) and camelCase
     `debugId`, flattening to **`3,000` VLQ tokens**, `28` deduplicated sources, and `260` names.
- Total decoded VLQ tokens per call: **`11,258`**.
- Query trailer: `query_count: u32 LE` (`1500`) followed by `1,500` `(target, line, col)` triples
  (`3 × u32 LE` each = `18,000` B):
  - `450` lookups on Map 0 (`target = 0`)
  - `450` lookups on Map 1 (`target = 1`)
  - `450` lookups on Map 2 flattened (`target = 2`)
  - `150` direct indexed lookups on Map 2 (`target = 3`, `SourceMapIndex::lookup_token`)
  - Covers exact hits, between-column gaps, columns before first token on a line, empty lines,
    past-end-of-line columns, beyond-EOF lines, and `None` misses (`1,469` hits, `31` misses).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Validate `"SMAP"` magic, `map_count == 3`, exact map frame lengths, and exact query trailer length.
2. Decode Map 0 (`Regular`), Map 1 (`Regular`), and Map 2 (`Index`) via `decode_slice`, then call
   `idx2.flatten()` to build `flat2`.
3. Fold decoded metadata into FNV-1a:
   - Regular maps: kind (`1`), `token_count`, `source_count`, `name_count`, `file` (presence + UTF-8 bytes),
     canonical `debugId` (presence + 36-byte lowercase UUID string).
   - Indexed map: kind (`2`), `section_count`, `file`, canonical `debugId`, then flattened
     `token_count`, `source_count`, `name_count`.
4. Execute all `1,500` `lookup_token(line, col)` queries on the selected target (`0..=3`):
   - `None` folds `0`.
   - `Some(tok)` folds `1`, `dst_line`, `dst_col`, `src_line`, `src_col`, resolved `source_name`
     (`len` + UTF-8 bytes, or `0xffffffff` if unmapped), and `name` (`len` + UTF-8 bytes, or
     `0xfffffffe` if unnamed).
5. Mix `query_count` (`1500`) and return the final 64-bit checksum.

Independent JS oracle expected checksum (`one_call(fixture.bin)`):
- Hex: `0x9eda4da26285d289`
- Dec: `11446546762748514953`

## WASM32 Compatibility
Both Blood `sourcemap` (`caps: []`, `0 unsafe`, zero external dependencies) and Rust `sourcemap`
`9.3.2` (`default-features = false`, omitting the optional `ram_bundle` feature and relying only
on pure Rust `serde`/`serde_json`/`base64-simd`/`bitvec`/`debugid`/`rustc-hash`/`hashbrown`)
target freestanding `wasm32-unknown-unknown` with **0 host imports**.
