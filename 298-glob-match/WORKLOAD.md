# 298-glob-match Benchmark Workload (Glob & Brace-Expansion Matching + Capture Span Extraction)

## Libraries Compared
- **Blood:** `glob_match` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation linear-time glob & brace matcher (`glob_match_bytes`,
  `glob_match_captures_into` into a stack `[Capture; 32]` buffer) with a register-only
  no-brace fast path, tight literal prefix fast-scan, O(1) trailing `**` short-circuit,
  and SIMD-backed `std.bytes.find_byte` directory/separator jumps — entire `one_call`
  verified under `@budget(max_heap_allocs: 0)`.
- **Rust:** `glob-match` `0.2.1` (`devongovett/glob-match`, `MIT`, 17.7M+ downloads,
  100% pure Rust with `0` dependencies, compiling freestanding on `wasm32-unknown-unknown`
  with `0` host imports) — `glob_match::glob_match` and
  `glob_match::glob_match_with_captures`.

## Fixture (`fixture.bin`)
Deterministic compact `"GLM1"` binary bundle (**17,039 bytes / 16.64 KiB**, SHA-256
`f3694279e9ae1eaf649065d22b6906f07b064e907b807ee51524c14d868fb950`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (24 bytes):** `"GLM1"` magic, `num_globs = 120` (u32 LE), `num_paths = 200`
  (u32 LE), `num_cap_pairs = 2,000` (u32 LE), `expected_matches = 1,972` (u32 LE),
  `expected_cap_hits = 1,000` (u32 LE).
- **120 realistic build / bundler / `.gitignore` / router / stress glob patterns:**
  - Extension & globstar brace bundles (`**/*.{ts,tsx,js,jsx}`, `**/*.test.{ts,tsx,js,jsx}`, `**/*.config.{js,mjs,cjs,ts}`).
  - Scoped source trees, monorepo `packages/*/dist/**` & `apps/{web,admin,docs}/...`, and nested 2–4 level braces (`packages/{core/{io,net,mem},ui/{dom,svg}}/**/*.ts`, `config/{dev,staging,prod}/{db,cache,{queue,worker}}.{toml,json}`, `a/{b/**/y,c/**/d}`).
  - Character classes (`[A-Z]`, `[!A-Z]`, `[^0-9]`, `[a-f0-9]`), `?` single-char wildcards, `\` escapes (`docs/faq\?.md`, `test.{jp\,g,png,webp}`, `configs/\[default\]/settings.json`), leading `!` / `!!` negations, UTF-8 literal+wildcard patterns (`フ*/**/*`, `docs/日本語/**/*.md`), URL/router globs, and pathological linear-time backtracking patterns (`a*a*a*a*a*a*a*b`, `*****??.ts`, `**/*/*/*/*/*.ts`).
- **200 realistic monorepo, router, fixture, UTF-8 & backtracking-stress file paths.**
- **2,000 deterministic capture evaluation pairs** (`[glob_idx: u16 LE, path_idx: u16 LE]`,
  Fisher-Yates shuffled: `1,000` matching pairs yielding `3,504` capture byte spans with max
  `7` captures per match + `1,000` non-matching pairs).

## Workload & Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_PRIME = 0x0100000001b3`, `FNV_OFFSET = 0xcbf29ce484222325`,
`REJECTED = 0xdeadbeefdeadbeef`, `mix(h, v) = (h ^ v).wrapping_mul(FNV_PRIME)`.

In each `one_call(fixture.bin)`:
1. **Phase 1 (`24,000` `glob_match` evaluations — full `120 × 200` matrix):**
   - For each `(gi, pi)` in row-major order:
     - If matched: `match_count += 1`, `h = mix(h, (1 << 32) | (gi << 16) | pi)`.
     - Otherwise: `h = mix(h, 0)`.
2. **Phase 2 (`2,000` capture evaluations):**
   - For each `(cgi, cpi)` pair:
     - Blood: `glob_match.glob_match_captures_into(glob, path, mut cap_buf)` into stack `[Capture; 32]`.
     - Rust: `glob_match::glob_match_with_captures(glob, path)`.
     - If matched (`Some(caps)` with `cnt <= 32`): `cap_hits += 1`, `total_caps += cnt`,
       `h = mix(h, (2 << 32) | cnt)`, then for each capture span `h = mix(h, (start << 32) | end)`.
     - Otherwise (`None`): `h = mix(h, 3 << 32)`.
3. **Verification & finalization:**
   - Assert `match_count == expected_matches` (`1,972`) and `cap_hits == expected_cap_hits` (`1,000`).
   - Fold `h = mix(mix(mix(h, match_count), cap_hits), total_caps)` (`total_caps = 3,504`).
   - Return `h ^ 1` if `h == REJECTED`, else `h`.

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
17,039-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the independent
verbatim upstream `glob-match 0.2.1` JS BigInt oracle:
- Hex: `0xf31c85a8fddc01c7`
- Dec: `17518023611424440775`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `glob_match`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `glob-match 0.2.1`:** 100% pure Rust with zero dependencies — compiles
  freestanding on `wasm32-unknown-unknown` with **0 host imports**.
