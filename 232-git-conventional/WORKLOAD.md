# 232-git-conventional Benchmark Workload (Conventional Commits v1.0.0 Batch Stream Parser)

## Libraries Compared
- **Blood:** `git_conventional` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  parses every commit record directly over the caller's `[u8]` slice via `parse_commit_view`
  into a compact 52-byte `@derive(Copy)` `CommitView` (single CPU cache line) + zero-copy
  `FooterIter`, accelerated with SIMD scanners (`std.bytes.find_byte`, `std.bytes.find_byte2`,
  `std.bytes.find_stop_nibble`) — **0 heap allocations** across the entire 318.12 KiB
  `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `git-conventional` `1.1.0` (`crate-ci/git-conventional`, `MIT OR Apache-2.0`,
  1.40M+ downloads; runtime dependencies: `winnow 1.0.0` + `memchr 2.8.0`, `unicase 2.6.0`) —
  decodes every commit message via `std::str::from_utf8(msg)` + `git_conventional::Commit::parse(s)`.

## Fixture (`fixture.bin`)
Deterministic `u32 LE` length-prefixed UTF-8 commit stream (**325,754 bytes / 318.12 KiB**,
SHA-256 `9b529d56f01e84034ab8432b1a4a6c6cc5f5d0b3bb4d0df605f12db3746a7d89`, verified 2×
identical via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **1,360 commit messages total:**
  - **1,216 valid Conventional Commits (89.4%):**
    - Realistic distribution across `feat`, `fix`, `perf`, `refactor`, `docs`, `ci`, `chore`,
      `build`, `test`, `style`, `revert`, and mixed-case (`FEAT`, `Fix`).
    - **69.2%** with `(scope)` (simple, slash-delimited `net/tls`, space-delimited `api v2`,
      Unicode `i18n/pt-BR`, `i18n/日本語`).
    - **265 breaking commits** (combination of `!` in header and `BREAKING CHANGE:` /
      `BREAKING-CHANGE:` footers, including multi-line folded breaking explanations and
      multiple breaking footers).
    - **46.3%** with multi-paragraph bodies (1–3 paragraphs, indented code blocks, inline
      non-footer `NOTE:` / `IMPORTANT:` lines, UTF-8 / emoji, and **20.3%** CRLF `\r\n`).
    - **39.3%** with 1–4 footers (**1,230 footers total**): `Reviewed-by:`, `Signed-off-by:`,
      `Co-authored-by:`, `Acked-by:`, `Fixes: #a, #b`, `Refs #1234`, `Closes #567`,
      `BREAKING CHANGE:` (multi-line folded), and `BREAKING-CHANGE:`.
    - Curated upstream `git-conventional 1.1.0` edge-case block (trailing 1/2/3 newlines,
      CRLF + extra blank lines, fake footers inside body, indented code block, `💃🏽` emoji,
      Unicode whitespace `\u00A0` / `\u3000`, lowercase `breaking-change:` trailer, whitespace-only
      separator line).
  - **144 non-conventional / invalid commit messages (10.6%)** rejected identically by both
    Blood and Rust: merge commits, reverts, free-form messages, empty/whitespace-only inputs,
    empty/unclosed scopes, missing descriptions, multi-line summaries without blank line,
    empty footer values, and bare `\r` line endings.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For every `u32 LE` length-prefixed record in stream order:
- On **valid** commit:
  1. Increment `valid_count`; fold tag `1`.
  2. Fold `type` bytes (`len`, then bytes).
  3. Fold optional `scope` (`0` if absent; `1`, `len`, bytes if present).
  4. Fold `breaking` (`1` or `0`), incrementing `breaking_count` when `true`.
  5. Fold `description` (`len`, bytes).
  6. Fold optional `body` (`0` if absent; `1`, `len`, bytes if present).
  7. Fold `footer_count`, then for each footer in order: increment global `footer_count`,
     fold `token` (`len`, bytes), separator tag (`1` for `ColonSpace`/`Value`, `2` for
     `SpaceHash`/`Ref`), and `value` (`len`, bytes).
  8. Fold optional `breaking_description` (`0` if absent; `1`, `len`, bytes if present).
- On **invalid** commit:
  1. Increment `invalid_count`; fold tag `0` and `msg.len()`.

Finally fold `valid_count`, `invalid_count`, `breaking_count`, and `footer_count` into `h`
(flipping bit 0 if `h == REJECTED`).

Independent JS reference oracle (`git-conventional 1.1.0` grammar) and full-fixture Blood BIR
VM (`@budget(max_heap_allocs: 0)`) verified checksum (`one_call(fixture.bin)`):
- Hex: `0x51c51c8e27a4759f`
- Dec: `5892147084360185247`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `git_conventional`:** `caps: []`, `0 unsafe`, `0 extern service`, zero external
  dependencies — compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `git-conventional 1.1.0`:** Depends only on pure-Rust crates (`winnow 1.0.0` + `memchr`,
  `unicase 2.6.0`; `serde` is optional and disabled by default); in-memory `Commit::parse(s)`
  performs zero filesystem, clock, env, or network calls and compiles freestanding to
  `wasm32-unknown-unknown` with **0 host imports**.
