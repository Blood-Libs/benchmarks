# 249-git-mailmap Benchmark Workload (Git `.mailmap` Parsing, Snapshot Indexing & Batch Signature Resolution)

## Libraries Compared
- **Blood:** `git_mailmap` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) — parses the
  1,207-line `.mailmap` once via `git_mailmap.Snapshot.from_bytes(mailmap_bytes)` into a single
  contiguous `std.bytes.Bytes` arena and two flat power-of-two open-addressing hash tables
  (`email_table`, `name_table`) over 40-byte `@derive(Copy)` records, then resolves all 6,000
  commit signatures via `snap.try_resolve_view(name, email)` with **0 heap allocations across all
  6,000 queries** (proven under `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `gix-mailmap` `0.36.2` (`GitoxideLabs/gitoxide`, MIT OR Apache-2.0, 13.9M+ downloads
  on crates.io) + `gix-actor` `0.45.0` — parses the exact same `.mailmap` bytes via
  `gix_mailmap::Snapshot::from_bytes(mailmap_bytes)` (equivalent to
  `Snapshot::new(gix_mailmap::parse_ignore_errors(mailmap_bytes))`) and resolves all 6,000 commit
  signatures via `snap.try_resolve_ref(SignatureRef { name, email, time: "" })`.

## Fixture (`fixture.bin`)
Deterministic framed binary corpus (**264,801 bytes / 258.59 KiB**, SHA-256
`4ffa9b32b2897fc9479260262e56c8a34799229d0718df514dad9390a7576e4b`, verified 2× identical via
`gen_fixture.mjs` with a fixed-seed Mulberry32 PRNG):

- **Framing (`"GML1"`):**
  `[4B magic "GML1"][u32 LE mailmap_len][mailmap_bytes][u32 LE sig_count][u16 LE name_len][name_bytes][u16 LE email_len][email_bytes]...`
- **Large realistic `.mailmap` (`73,082` bytes / `71.37 KiB`, `1,207` lines -> `844` email buckets, `1,120` active entries):**
  - All 5 valid `gitmailmap(5)` / `gix-mailmap` forms:
    - Form 1 (`220` lines): `Proper Name <commit@domain.example>`
    - Form 2 (`150` lines): `<proper@domain.example> <old@legacy.example>`
    - Form 3 (`450` lines): `Proper Name <proper@domain.example> <old@legacy.example>` (with tabs and inline `#` comments after `>`)
    - Form 4 (`216` lines): `Proper Name <proper@domain.example> Commit Alias <shared@team.example>` across 24 shared team/bug emails (half with email-only fallback, half name-only)
    - Form 5 (`72` lines): `<proper@domain.example> Commit Alias <shared@team.example>`
  - `60` late override lines exercising partial email-only merges (updating name or email without
    erasing the other field), full `(old_name, old_email)` overwrites (including Form 5 clearing
    `new_name` after Form 4), and mixed ASCII casing on override keys
  - Full-line `#` comments, blank lines, mixed LF and CRLF line endings, mixed-case domains,
    UTF-8 accented names (`José`, `François`, `Łukasz`, `Renée`, `Søren`, `Katarína`, `Björn`,
    `Mónica`), and 4 malformed lines skipped identically by `parse_ignore_errors`
  - Uses RFC 2606 `.example` domains exclusively.
- **`6,000` commit signatures `(name, email)`:**
  - `3,831` changed / normalized hits (**63.9%**) spanning all 5 forms, mixed-case queries,
    email-case normalizations, shared-email disambiguations, and late overrides
  - `2,169` unchanged misses (**36.1%**) from unmapped contributors and unmatched names on
    name-only shared emails with exact email casing.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the 6,000 `(name, email)` signatures in order:
- Call `try_resolve_view(name, email)` (Blood) / `try_resolve_ref(SignatureRef)` (Rust).
- If changed (`Some(rv)`): increment `changed_count`, fold `1u64`, resolve effective
  `(rname, remail)` (falling back to original `name` or `email` when the field is `None`),
  then fold `rname.len()`, `rname` bytes, `remail.len()`, `remail` bytes.
- If unchanged (`None`): fold `0u64`, `name.len()`, `name` bytes, `email.len()`, `email` bytes.

After all signatures (verifying `pos == data.len()`), fold `sig_count` (`6000`) and
`changed_count` (`3831`), flipping bit 0 if `h == REJECTED`.

Verified bit-exact across the independent literal `gix-mailmap 0.36.2` JS oracle in
`gen_fixture.mjs` and full-fixture Blood BIR VM execution (`bench_kernel.one_call` +
`@budget(max_heap_allocs: 0)` over all 6,000 resolutions):
- Hex: `0x1d10223861a0aa06`
- Dec: `2094211452278712838`

## Rust Features & WASM32 Compatibility (`0` Host Imports)
- **Blood `git_mailmap`:** `caps: []`, `0 unsafe`, `0` external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `gix-mailmap 0.36.2` + `gix-actor 0.45.0`:**
  - `gix-mailmap = { version = "0.36.2", default-features = false }` (only optional feature is
    `serde`, left disabled; `gix-actor = "0.45.0"` supplies `SignatureRef` and re-exports
    `gix_actor::bstr::BStr`).
  - Both `gix-mailmap 0.36.2`, `gix-actor 0.45.0`, and `gix-date 0.19.0` explicitly list
    `wasm32-unknown-unknown` in `[package.metadata.qa.wasm]`.
  - Transitive runtime dependencies are pure Rust (`bstr` with `["std", "unicode"]` -> `memchr` +
    `regex-automata`, `gix-error`, `itoa`, `jiff 1.0.0` with its `js` feature disabled by default).
    `Snapshot::from_bytes` + `Snapshot::try_resolve_ref` never invokes wall-clock/system-time APIs
    (and `jiff` only pulls `wasm-bindgen`/`js-sys` when its opt-in `js` feature is enabled), so
    `bench_rust` compiles freestanding to `wasm32-unknown-unknown` with **0 host imports** under
    `lto = "fat"`.
