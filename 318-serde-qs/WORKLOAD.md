# Workload `318-serde-qs` — Nested Query-String Parsing, Structured Extraction & Serialization (`serde_qs`)

## What It Measures

End-to-end nested query-string parsing, typed field extraction, error handling, and canonical re-serialization comparing pure Blood `serde_qs` (`QsDoc` + `QsSerializer`) against upstream Rust `serde_qs = "=1.1.3"` (`samscott89/serde_qs`, `default-features = false`, pure Rust with `serde`, `percent-encoding`, `itoa`, `ryu` — freestanding `wasm32-unknown-unknown` with **0 host imports**).

### Fixture (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (Mulberry32 seed `0x31805e1d`, zero timestamps or `Math.random()`).

Binary layout:
- **Header (16 bytes):** magic `"SQS1"`, `count: u32 LE` (`600`), `expected_valid: u32 LE` (`540`), `expected_errors: u32 LE` (`60`).
- **600 records** (`kind: u8`, `rlen: u16 LE`, `payload: [u8; rlen]`):
  - **Kind `0` (300 records: 275 valid, 25 malformed):** E-commerce / Stripe-style REST filter & pagination queries (`SearchQuery`: `q`, nested `filter[category|in_stock|price[gte|lte|currency]|tags]`, out-of-order indexed struct array `sort[1]..sort[0]`, `page[limit|offset|cursor]`, dynamic `meta[...]` map, percent-encoded UTF-8, bare flags, `Null` vs `NoValue` optionals, duplicate scalar `TakeLast`, ignored non-UTF-8 fields) parsed and re-serialized under `Config::new()` (`max_depth = 5`, `use_form_encoding = false`, `ArrayFormat::Indexed`).
  - **Kind `1` (140 records: 130 valid, 10 malformed):** HTML form-encoded payloads (`FormPayload`: `user%5Bname|email|age|active%5D`, `roles%5B%5D` / `roles%5B0%5D`, `prefs%5B...%5D`) parsed under `Config::new().use_form_encoding(true)` and re-serialized under `Config::new().use_form_encoding(true).array_format(ArrayFormat::EmptyIndexed)`.
  - **Kind `2` (80 records: 75 valid, 5 malformed):** 3-level dynamic nested maps (`BTreeMap<String, BTreeMap<String, BTreeMap<String, String>>>`) parsed with `Config::new().max_depth(1)` (exercising depth-capping `[deep][sub]` literal keys), re-serialized with `Config::new().max_depth(2)` (exercising `%5B`/`%5D` escaping in keys), and verified to fail with `MaxSerializationDepthExceeded` under `Config::new().max_depth(1)`.
  - **Kind `3` (80 records: 60 valid, 20 duplicate-key errors):** `StrictQuery` (`id`, `token`, `flags: Vec<String>`) parsed under `Config::new().duplicate_key_behavior(DuplicateKeyBehavior::Error)` (rejecting duplicate scalar keys while accepting repeated sequence values) and re-serialized with `ArrayFormat::Unindexed`.

## Checksum Formula (Bit-Identical FNV-1a 64-bit)

- Constants: `FNV_PRIME = 0x0100_0000_01b3`, `FNV_OFFSET = 0xcbf2_9ce4_8422_2325`, `REJECTED = 0xdead_beef_dead_beef`.
- `mix(h, v) = (h ^ v).wrapping_mul(FNV_PRIME)`.
- `fold_len_bytes(h, b) = fold_bytes(mix(h, b.len()), b)`.
- For every valid record, both Rust and Blood fold:
  - Kind discriminant (`1`, `2`, `3`, or `4`),
  - Every parsed field / collection length / element in deterministic declaration or sorted key order,
  - The complete re-serialized query string (`fold_len_bytes(h, wire)`),
  - Plus `0x22` on Kind `2` after confirming `max_depth(1)` serialization fails.
- For every malformed record, both sides increment `err_count` and fold `0x10 + kind`.
- Finally, both verify `pos == data.len()`, `valid_count == expected_valid`, and `err_count == expected_errors`, then fold `valid_count` and `err_count`.
- Outer loop (`run_kernel`): `h = (h * FNV_PRIME) ^ (payload ^ (seed as u64) ^ i)` for `i in 0..iters`.

## Notes on `wasm32-unknown-unknown` & Determinism

- Both Blood `serde_qs` (`caps: []`, `0 unsafe`, `0` external deps) and Rust `serde_qs = "=1.1.3"` (`default-features = false`) compile 100% freestanding to `wasm32-unknown-unknown` with **0 host imports**.
- All map types use deterministic sorted key ordering (Rust `BTreeMap<String, ...>`, Blood `QsDoc` AVL map with non-numeric string keys on `meta`/`prefs`/Kind `2` maps so key ordering is strictly identical).
- No floating-point serialization is included in the checksummed workload, avoiding `ryu` vs Dragonbox formatting differences.
