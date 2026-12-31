# 214-editorconfig Benchmark Workload (Multi-File EditorConfig Cascade & Glob Resolution)

## Libraries Compared
- **Blood:** `editorconfig` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  pre-scans all 12 `.editorconfig` files once via `editorconfig.index_sections_into` under
  `ParseOptions.ec4rs()` into fixed-size stack `IndexedSection` descriptors (`GlobHint` +
  compact 24-byte `StandardProps`), then resolves all 1,200 paths top-down across ancestor
  layers (truncating at the deepest `root = true`) via `apply_indexed_sections` +
  `StandardProps.apply_fallbacks()` — **0 heap allocations** across the entire 173.37 KiB
  `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `ec4rs` `1.2.0` (`TheDaemoness/ec4rs`, Apache-2.0, `default-features = false`,
  1.39M+ downloads, zero external crate dependencies) — parses all 12 `.editorconfig` files
  once via `ConfigParser::new(Cursor::new(cfg_bytes))` into `Vec<Section>`, then resolves all
  1,200 paths top-down across ancestor layers (truncating at the deepest `parser.is_root`)
  via `Section::apply_to(&mut props, rel)` + `props.use_fallbacks()` and reads all 8 standard
  properties via `props.get::<T>()`.

## Fixture (`fixture.bin`)
Deterministic framed binary corpus (**177,534 bytes / 173.37 KiB**, SHA-256
`00aee77dcf5269e1036b7d5362ca2084e8f53d1c848ac82e8f7299f809ea17ce`, verified 2× identical via
`gen_fixture.mjs` using a deterministic Mulberry32 PRNG):

- **Framing:** `[num_configs: u32 LE] ([dir_len: u32 LE][dir_bytes][cfg_len: u32 LE][cfg_bytes])... [num_paths: u32 LE] ([path_len: u32 LE][path_bytes])...`
- **12 realistic monorepo `.editorconfig` files** (**188 sections** total, 144 unique glob
  patterns, realistic `#`/`;` comments, all 8 standard properties, `spelling_language`,
  explicit `unset` overrides, and enterprise IDE custom properties):
  - `""` (repo root, `root = true`, 28 sections)
  - `packages/web` (18 sections), `packages/web/legacy` (12 sections), `packages/ui` (15 sections)
  - `crates/core` (18 sections), `crates/net` (14 sections)
  - `services/api` (16 sections), `services/worker` (14 sections), `services/billing` (14 sections)
  - `docs` (13 sections), `tools` (12 sections)
  - `third_party/isolated` (**nested `root = true`** isolation boundary stopping inheritance from
    monorepo root, 14 sections — hit by 99 paths!)
- **Rich glob coverage:** `*`, `*.{rs,blood,ts,tsx,js,mjs}`, `*.{json,yml,yaml,toml}`,
  `*.{spec,test}.{ts,tsx}`, `*.{tar.{gz,zst},zip}` (nested braces), `{a{bc,cd},e}*.cfg`,
  `**/tests/**`, `**/fixtures/**`, `**/generated/**`, `**/migrations/**`, `Makefile`, `Dockerfile`,
  `Cargo.toml`, `package.blood`, `/*.md`, `docs/**`, `src/[a-m]*_mod/*.rs`, `src/[n-z]*_mod/*.rs`,
  `config/[!0-9]*.{ts,js,mjs}`, `?[!0-9]-*.log`, `migrations/{01..12}-*.sql`, `{-5..10}-*.txt`.
- **1,200 monorepo file paths** exercising 1-, 2-, and 3-level `.editorconfig` inheritance,
  99 nested `root = true` isolations, and 137 explicit `unset` property overrides.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the 1,200 paths in order, resolve effective properties across applicable ancestor
configs (sorted by ascending directory depth, truncated at deepest `is_root == true`), run
`apply_fallbacks()` / `use_fallbacks()`, and fold all 8 resolved standard properties into `h`:
1. `indent_style`: `0` (none/unset), `1` (`tab`), `2` (`space`)
2. `indent_size`: `0` (none/unset), `1` (`tab`), `2 + width` (numeric)
3. `tab_width`: `0` (none/unset), `1 + width` (numeric)
4. `end_of_line`: `0` (none/unset), `1` (`lf`), `2` (`cr`), `3` (`crlf`)
5. `charset`: `0` (none/unset), `1` (`latin1`), `2` (`utf-8`), `3` (`utf-8-bom`), `4` (`utf-16be`), `5` (`utf-16le`)
6. `trim_trailing_whitespace`: `0` (none/unset), `1` (`false`), `2` (`true`)
7. `insert_final_newline`: `0` (none/unset), `1` (`false`), `2` (`true`)
8. `max_line_length`: `0` (none/unset), `1` (`off`), `2 + columns` (numeric)

Finally fold `num_configs`, `total_sections`, and `num_paths` (flipping bit 0 if `h == REJECTED`).

Independent JS oracle & full-fixture Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified
checksum (`one_call(fixture.bin)`):
- Hex: `0x1dec353b5a297765`
- Dec: `2156156850635634533`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `editorconfig`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `ec4rs 1.2.0` (`default-features = false`):** Zero external crate dependencies (only
  `std`); in-memory parsing via `ConfigParser::new(Cursor::new(...))` + `Section::apply_to` +
  `Properties::use_fallbacks()` uses zero filesystem/env/clock/network calls (`OsStr::to_str()`
  on non-Unix/non-WASI targets) and compiles freestanding to `wasm32-unknown-unknown` with
  **0 host imports**.
