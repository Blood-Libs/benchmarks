# 309-mime-guess Benchmark Workload (Forward Path/Extension + Reverse MIME Lookups)

## Libraries Compared
- **Blood:** `mime_guess` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  full `mime_guess 2.0.5` database (`1,408` extensions, `954` unique MIME strings, `1,417`
  forward/reverse mappings across `12` top-level types) backed by O(1) static open-addressing
  hash tables (`4,096`-slot `EXT_HT`, avg `1.21` probes; `2,048`-slot `REV_HT`, avg `1.34`
  probes), O(1) top-level dispatch, chunked static `view str` string tables, and backward
  path-extension scanning with **0 heap allocations** (proven under `@budget(max_heap_allocs: 0)`).
- **Rust:** `mime_guess` `2.0.5` (`abonander/mime_guess`, MIT, 419.7M+ downloads,
  `default-features = false, features = ["rev-mappings"]`) — `mime_guess::from_path`,
  `mime_guess::from_ext`, `MimeGuess::iter_raw`, and `mime_guess::get_mime_extensions_str`
  backed by `UniCase` binary search over sorted static tables (`impl_bin_search.rs`).

## Fixture (`fixture.bin`)
Deterministic compact `"MGS1"` binary bundle (**180,201 bytes / 175.98 KiB**, SHA-256
`872185c7de7464cd487edd25d1d337b14977ad3905d7b18b8ec55affb83b5202`, verified 2× identical
via `gen_fixture.mjs` with Mulberry32 PRNG):

- **Header (16 bytes):** `"MGS1"` magic, `count = 8400` (u32 LE), `expected_hits = 6897`
  (u32 LE), `expected_misses = 1503` (u32 LE).
- **Records (`8,400` records encoded as `[kind: u8, rlen: u16 LE, utf8_bytes]`):**
  - **`4,000` `kind = 0` (`from_path`):** realistic deep POSIX paths, mixed-case extensions,
    multi-dot filenames (`archive.tar.gz`, `app.bundle.JS`), dotfiles with and without
    extensions (`.bashrc`, `/home/alice/.config.json`, `..hidden.png`), trailing slashes
    and `/.` / `..` components, UTF-8 multibyte paths (`/dados/relatórios/2026/`,
    `/日本語/メディア/`), all 8 multi-MIME extensions (`dcr`, `erf`, `gz`, `md`, `mp2`,
    `parquet`, `srf`, `ttf`), broad full-table extension coverage, and unknown/extensionless
    paths.
  - **`4,000` `kind = 1` (`from_ext`):** hot web/media extensions, full-table single-segment
    extension coverage, mixed-case inputs (`HTML`, `Json`, `PDF`, `TTF`, `PSC1`, `DocM`),
    all 8 multi-MIME extensions, dotted extensions (`dll.config`, `exe.config`), empty string,
    and unknown extensions.
  - **`400` `kind = 2` (`get_mime_extensions_str`):** exact `"type/subtype"` lookups
    (including mixed-case and `; charset=utf-8` / `; version=1` parameters and surrounding
    whitespace), broad coverage across all 954 unique MIME types, top-level wildcards
    (`image/*`, `audio/*`, `text/*`, `video/*`, `font/*`, `model/*`, `message/*`,
    `chemical/*`, `drawing/*`, `x-world/*`, `x-conference/*`, `application/*`), global
    wildcard (`*/*` = 1,417 entries in exact `build.rs` order), and malformed/unknown
    queries (including `"text/plain ; charset=utf-8"` with space before `;`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `8,400` records in `one_call(fixture.bin)`:
1. **`kind == 0` (`from_path`) / `kind == 1` (`from_ext`):**
   - Look up `MimeGuess`, increment `hits` if `count > 0` else `misses`.
   - Fold `count` via `h = mix(h, count)`.
   - Iterate all MIME strings via `iter_raw()` in exact priority order, folding length + bytes:
     `h = fold_len_bytes(h, mt_bytes)` (`7,678` forward MIME strings folded total).
2. **`kind == 2` (`get_mime_extensions_str`):**
   - On `Some(exts)`: increment `hits`, fold `1` and `exts.len()`, and iterate all extensions
     in exact `build.rs` sorted order, folding length + bytes (`12,597` extensions folded total).
   - On `None`: increment `misses`, fold `0`.
3. Verify `pos == data.len()`, `hits == expected_hits`, `misses == expected_misses`, fold
   `hits` and `misses` into `h`, and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit across all 8,400 records between the Blood BIR VM
(`bench_kernel.one_call`, proven under `@budget(max_heap_allocs: 0)`) and the independent
`mime_guess 2.0.5` oracle (`gen_fixture.mjs`):
- **Hex:** `0x176a0dc6f0d488a5`
- **Dec:** `1687176158498818213`

## WASM32 Compatibility
- **Blood `mime_guess` (`caps: []`, `0 unsafe`, `0` external deps):** 100% pure, freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `mime_guess 2.0.5` (`default-features = false, features = ["rev-mappings"]`):**
  pure Rust (`unicase` + `mime`), compiles freestanding on `wasm32-unknown-unknown` with
  **0 host imports**. Full Native Linux x86_64 AND freestanding WASM32 duel supported on both
  sides.
