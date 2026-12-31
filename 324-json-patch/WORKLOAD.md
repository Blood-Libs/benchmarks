# 324-json-patch Benchmark Workload (RFC 6902 Patch + Atomic Rollback + RFC 7396 Merge + Structural Diff)

## Libraries Compared
- **Blood:** `json_patch` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `json_patch.parse_json_bytes`, `json_patch.Patch.parse_bytes`, `json_patch.patch` (atomic undo-stack rollback), `json_patch.merge`, `json_patch.diff`.
- **Rust:** `json-patch` `6.0.0` (`idubrov/json-patch`, crates.io `=6.0.0`, default `diff` feature) + `serde_json` `1` (default `BTreeMap` object representation) — `serde_json::from_slice`, `json_patch::patch`, `json_patch::merge`, `json_patch::diff`.

## Fixture (`fixture.bin`)
Binary framed `"JP6B"` corpus (`307,503` bytes total; SHA-256 `0e432cd029d98a37664eaf1105bc36f3c5ca5dfa784e3fa3fee291fabb604350`) generated deterministically by `gen_fixture.mjs` across four realistic JSON domains (Kubernetes Deployment manifests, OpenAPI 3.1 specs including 72-key schema objects exercising `BTreeMap` promotion, e-commerce order profiles with exact quarter-decimal floats and negative totals, and nested service configuration trees):

1. **Phase 1 — RFC 6902 JSON Patch + Atomic Rollback (`16` cases):**
   - `12` valid multi-op patches (8–12 ops each) covering all 6 RFC 6902 operations (`add`, `remove`, `replace`, `move`, `copy`, `test`), RFC 6901 `~0`/`~1` escaped keys (`kubernetes.io/change-cause`, `platform.example.io/tier~canary`, `~01`, `/v1/catalog~beta/products`), `"-"` array appends, and array index shifts.
   - `4` invalid multi-op patches executing 4–8 mutating operations (including `BTreeMap` schema mutations, `"-"` appends, child-to-parent moves, and root moves) followed by a failing operation (`TestFailed`, `CannotMoveInsideItself`, `InvalidPointer`) that MUST roll back every prior mutation atomically.
2. **Phase 2 — RFC 7396 JSON Merge Patch (`12` cases):**
   - Nested merge overlays across all four domains performing recursive object merges, `null` key deletions (including nested `null` stripping in newly introduced sub-objects), array replacements, and scalar updates.
3. **Phase 3 — Structural JSON Diff + Round-Trip Verify (`12` pairs):**
   - Computes `diff(&left, &right)` on evolved document pairs across all four domains (including 72-key OpenAPI schema diffs and escaped keys), applies the generated patch back to `left` via `patch`, and verifies exact structural equality `left == right`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_PRIME = 0x0100000001b3`, `FNV_OFFSET = 0xcbf29ce484222325`, `REJECTED = 0xdeadbeefdeadbeef`.
Verified `one_call(fixture.bin)` checksum: **`13619724068612278080`** (bit-identical between Blood VM and independent `json-patch 6.0.0` + `serde_json` JS BigInt oracle).

Structural canonical tree hash `hash_value(h, v)` hashes every node of the resulting live JSON tree in deterministic ascending UTF-8 object key order (`serde_json`'s `BTreeMap` == Blood's `JsonObject`):
- `Null`: `mix(h, 1)`
- `Bool(b)`: `mix(h, b ? 3 : 2)`
- `Number(n)`: `as_u64()` -> `mix(mix(h, 4), u)`; else `as_i64()` -> `mix(mix(h, 5), i as u64)`; else `as_f64()` -> `mix(mix(h, 6), f == 0.0 ? 0 : f.to_bits())`
- `String(s)`: `fold_bytes(mix(mix(h, 7), s.len()), s.as_bytes())`
- `Array(xs)`: `mix(mix(h, 8), xs.len())` followed by `hash_value` of each element in order
- `Object(obj)`: `mix(mix(h, 9), obj.len())` followed by `(fold_bytes(mix(h, k.len()), k), hash_value(h, v))` in ascending key order

Outer phase fold:
1. Phase 1 (`expect_ok == 1`): `h = hash_value(mix(h, 1), doc)`.
   Phase 1 (`expect_ok == 0`): verify `patch` fails and `hash_value(FNV_OFFSET, doc) == orig_hash` (proving exact atomic rollback), then `h = mix(mix(mix(h, 0), err.operation), after_hash)`.
2. Phase 2: `h = hash_value(mix(h, 2), doc)`.
3. Phase 3: compute `dp = diff(left, right)`, apply `patch(mut left, dp)`, verify `left == right`, then `h = hash_value(mix(mix(h, 3), 1), left)`.
4. Final: verify exact cursor EOF and return `mix(mix(mix(h, n_patch), n_merge), n_diff)`.

## WASM32 Compatibility
- **Blood `json_patch` (`caps: []`, `0 unsafe`):** Compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `json-patch = "=6.0.0"` + `serde_json = "1"`:** 100% pure Rust (`jsonptr 0.8.2`, `serde 1.0`, `serde_json 1.0`, `thiserror 2`) with zero OS/FS/random/thread dependencies; compiles to freestanding `wasm32-unknown-unknown` with **0 host imports**.
