# 235-codeowners Benchmark Workload (Monorepo CODEOWNERS Parsing & Last-Match-Wins Resolution)

## Libraries Compared
- **Blood:** `codeowners` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  compiles the 227-rule monorepo `CODEOWNERS` file once via `codeowners.index_codeowners_into`
  into cache-aligned 56-byte `@derive(Copy)` `IndexedRule` descriptors (pre-classified into 11
  `PatternKind` fast paths with case-folded FNV tags and 64-bit directory-segment Bloom masks)
  and contiguous `OwnerView`s, then resolves all 1,200 paths in reverse order (last-match-wins)
  via `codeowners.resolve_indexed` — **0 heap allocations** across the entire 49.85 KiB
  `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `codeowners` `0.1.3` (`softprops/codeowners`, MIT license, 290K+ downloads on
  crates.io) — parses the same `CODEOWNERS` bytes in memory via
  `codeowners::from_reader(Cursor::new(cfg_bytes))` and resolves all 1,200 paths via
  `owners.of(path_str)`.

## Fixture (`fixture.bin`)
Deterministic framed binary corpus (**51,050 bytes / 49.85 KiB**, SHA-256
`71cd254028445b5b54776ab3dd05130794f8d53dc7444ba187f53275ff27af6a`, verified 2× identical via
`gen_fixture.mjs` with a fixed-seed Mulberry32 PRNG):

- **Framing:** `[u32 LE cfg_len][codeowners_bytes][u32 LE path_count][u16 LE path_len][path_bytes]...`
- **Monorepo `CODEOWNERS` (`12,056` bytes, `227` rules):**
  - Language/extension defaults (`*.rs`, `*.ts`, `*.tsx`, `*.js`, `*.sql`, `*.proto`, `*.yaml`,
    `*.toml`, `*.go`, `*.py`, `*.tf`, `*.md`, `*.sh`, `*.spec.ts`, `*.test.rs`, etc.)
  - Well-known basenames (`Makefile`, `Dockerfile`, `Cargo.toml`, `package.json`, `buf.yaml`)
  - Unanchored directories (`apps/`, `migrations/`, `fixtures/`, `scripts/`, `charts/`, `e2e/`,
    `**/proto/*.proto`, `**/docs/*`, `**/tests/**`, `**/logs`)
  - Root-anchored subtrees, direct-child rules, character classes, `?`, and middle `/**/`
    (`/docs/`, `/docs/*`, `/build/logs/`, `/config/env-?.yaml`, `/db/migrations/[0-9][0-9]_*.sql`,
    `/services/[a-m]*/src/main.rs`, `/services/[!0-9]*/helm/**`, `/services/**/migrations/**`,
    `/services/<16 services>/**`, `/packages/<8 packages>/**`, `/crates/<6 crates>/**`, `/infra/**`)
  - Explicit unowned resets (`/vendor/`, `/generated/`, `/third_party/**`, `*.lock`, `*.min.js`)
  - Mixed owner kinds (`@username`, `@org/team`, `email@example.org`) and full-line `#` comments.
- **1,200 monorepo file paths:**
  - `1,092` matched paths (including `87` explicit unowned reset hits with `0` owners)
  - `108` genuinely unmatched paths (`None`)
  - `2,241` total resolved owner entries across all 1,200 queries.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the 1,200 paths in order:
- If unmatched (`None`): fold `0u64` (`matched = 0`), then `0u64` (`owner_count = 0`).
- If matched (`Some(owners)`): increment `matched_count`, fold `1u64` (`matched = 1`), fold
  `owners.len() as u64`, and for each owner in rule order increment `total_owners` and fold
  `kind_code` (`1` = `Username`, `2` = `Team`, `3` = `Email`), `text_bytes.len() as u64`, and
  each byte of `text_bytes`.

After all paths, fold `path_count`, `matched_count`, and `total_owners` (flipping bit 0 if
`h == REJECTED`).

Verified bit-exact across dual independent JS oracles (literal `softprops/codeowners 0.1.3` +
`glob 0.2.11` AND strict GitHub spec) and full-fixture Blood BIR VM execution (`bench_kernel.one_call`
under `@budget(max_heap_allocs: 0)`, `Owners.parse` GitHub mode, and `Owners.parse_with` Softprops
mode):
- Hex: `0x6cb87fa002fd4d6f`
- Dec: `7834151877032627567`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `codeowners`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `codeowners 0.1.3`:** Pure-Rust dependencies (`glob 0.2`, `regex 0.2`, `lazy_static 0.2`,
  `aho-corasick 0.6`, `memchr 2`, `regex-syntax 0.5`, `thread_local 0.3`, `utf8-ranges 1.0`).
  In-memory `codeowners::from_reader(Cursor::new(cfg_bytes))` + `owners.of(path)` performs zero
  filesystem, env, clock, or RNG calls and compiles freestanding to `wasm32-unknown-unknown`
  with **0 host imports**.
