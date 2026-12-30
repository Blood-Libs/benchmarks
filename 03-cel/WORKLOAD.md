# 03-cel — Workload & Parity Contract

## What This Measures
Compiles 12 realistic CEL policy/scoring expressions once per `one_call` and evaluates all 12 across 150 structured contexts (1,800 evaluations per `one_call`):
- Boolean logic (`&&`, `||`), comparisons, membership (`in`)
- Map field lookup (`user.role`, `req.path`, `limits.max_latency`) and `has(user.tier)` macro
- List indexing (`scores[0]`, `scores[size(scores) - 1]`) and `size()` on strings, lists, and maps
- String operations (`startsWith`, `contains`) and linear-time regex (`matches`, both receiver and global forms)
- Comprehensions: `all`, `exists`, `filter`, `map` (including chained `map(...).filter(...)` and `map(...).all(...)`)
- Integer arithmetic (`+`, `-`, `*`, `/`, `%`) and nested ternaries (`cond ? a : b`)

## Fixture Format (`fixture.bin`)
`<12_CEL_EXPRS_LF>\x00<150_TSV_CONTEXTS_LF>`
Each context line has 11 `\t`-separated fields:
`role\tregion\ttier\tactive\tpath\tmethod\tstatus\tlatency\tquota\tscores_csv\ttags_csv`.
Generated deterministically by `gen_fixture.mjs` using xorshift32 (seed `0x2468ace1`).

## Checksum Formula (FNV-1a 64-bit)
- `h = FNV0`
- For each context `ctx_idx = 0..150` and each compiled program `p_idx = 0..12`:
  - `h = mix(h, ctx_idx)`
  - `h = mix(h, p_idx)`
  - `Bool(b)` -> `mix(mix(h, 1), b ? 1 : 0)`
  - `Int(v)` -> `mix(mix(h, 2), v as u64)` (two's complement 64-bit)
  - `String(s)` -> `mix(fold_bytes(mix(h, 3), s_bytes), s_bytes.len())`
- Finalize: `h = mix(mix(h, num_programs), num_contexts)`, guard `if h == REJECTED { h ^ 1 } else { h }`.

## Rust Crate & WASM32 Notes
- Uses upstream `03-cel/_upstream/cel-rust/cel` (v0.16.0) with `default-features = false, features = ["regex"]`.
- **Why `chrono` is disabled:** `cel`'s `chrono` feature declares `chrono = { features = ["alloc", "serde", "clock"] }` + `chrono-tz`. The `clock` feature depends on `iana-time-zone` / OS clock hooks that do not work freestanding on `wasm32-unknown-unknown` without host imports. Disabling `chrono` (and omitting timestamp/duration expressions from the workload) keeps Rust `cel` 100% freestanding with 0 host imports on `wasm32-unknown-unknown`, matching Blood's `caps: []`.
- Uses `Env::stdlib()` shared via `Arc<Env>` + `Context::with_env(Arc::clone(&env))` so the stdlib registry is initialized once per `one_call` instead of 150×.
