# 49-jsonnet Benchmark Workload (Google Jsonnet Evaluation & Minified JSON Manifestation)

## Libraries Compared
- **Blood:** `jsonnet` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `jsonnet.Vm.new()` + `vm.eval_to_json(src)` (minified RFC 8259 JSON with alphabetically sorted object keys).
- **Rust:** `jrsonnet-evaluator` + `jrsonnet-stdlib` `0.5.0-pre99` (`CertainLach/jrsonnet`, paths `../../../49-jsonnet/_upstream/jrsonnet/crates/jrsonnet-evaluator` with `default-features = false, features = ["ir-parser"]` and `../../../49-jsonnet/_upstream/jrsonnet/crates/jrsonnet-stdlib` with `default-features = false`) — `State::builder().context_initializer(ContextInitializer::new(PathResolver::Absolute)).build()`, `state.evaluate_snippet("<input>", src)`, `val.manifest(JsonFormat::minify())`.

Both engines initialize the Jsonnet standard library (`std`) once per `one_call`, then parse, lazily evaluate, and manifest all 12 Jsonnet programs to canonical minified JSON (`[]`, `{}`, `,`, `:`, keys sorted alphabetically).

## Fixture (`fixture.bin`)
**12** realistic, deterministic Jsonnet programs separated by `\x00` (**14,760 bytes** input -> **12,372 bytes** total minified JSON output, SHA-256 `dac7ebb33c770b9c8b7bedb5053ce27af3d1f9fd1979c9a8fffc68f042295b10`), exercising:
1. **P01 — Kubernetes Deployment & Service prototype inheritance:** `base + { ... }`, `super.replicas`, `$` outer-object binding, `+:` deep merge, `::` / `+::` hidden fields, `std.format`.
2. **P02 — Multi-environment cloud cluster generator:** `local` functions with default arguments, nested `+:` merges, `self` late binding, conditionals, `std.format`.
3. **P03 — Prometheus alerting rules:** nested `for` array comprehension, object comprehension (`{ [s.name]: ... for s in active }`), `std.filter`, `std.map`, `std.join`, `std.asciiUpper`.
4. **P04 — RBAC permission rollup:** `std.foldl`, `std.set`, `std.uniq`, `std.sort`, `std.flattenArrays`, `std.objectFields`, `std.length`.
5. **P05 — RFC 7396 `std.mergePatch` cascade:** 4-layer config overlay with `null` field deletions, verified with `assert !std.objectHas(...)`.
6. **P06 — Embedded JSON ConfigMap roundtrip:** `std.manifestJsonMinified` -> `std.parseJson` roundtrip with structural equality `assert decoded == payloads`.
7. **P07 — FinOps cost allocation & department rollup:** integer-cent cost arithmetic, `std.mapWithIndex`, `std.mapWithKey`, `std.foldl`, `std.filter`, `std.floor`, `std.round`, `std.slice`.
8. **P08 — API Gateway route table & middleware mixins:** multi-level `baseRoute + withJwt + withRateLimit(...) + withCors` (`self`/`super`), `std.prune`, `std.objectFields`.
9. **P09 — CI/CD DAG pipeline matrix:** nested `for` array comprehensions with `if` guards, `std.filter`, `std.join`, `std.format`.
10. **P10 — Feature-flag rollout & cohorts:** `std.makeArray`, `std.range`, `std.slice`, `std.reverse`, `std.count`, `std.member`, `std.base64`.
11. **P11 — Multi-region DNS & load-balancer pools:** `std.split`, `std.parseInt`, object-level `local` inside object comprehension, `std.set`, `std.mergePatch`.
12. **P12 — Observability SLO report:** `std.mapWithKey`, `std.objectValues`, `std.minArray`, `std.maxArray`, `std.all`, `std.any`, embedded `std.manifestJsonMinified` digest.

All numeric values are exact integers (no floating-point formatting boundary cases), guaranteeing 100% byte-for-byte identical minified JSON output between Blood `jsonnet` and Rust `jrsonnet`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

Helpers:
- `mix(h, v) = (h ^ v) * FNV_PRIME` (wrapping `u64`).
- `fold_bytes(h, b)` folds each byte via `h = (h ^ byte) * FNV_PRIME`.
- `fold_str(h, s) = fold_bytes(mix(h, s.len()), s.as_bytes())`.

For each `one_call(data)`:
1. Reject empty input (`data.len() == 0`). Initialize VM/State with standard library (`std`), `h = FNV_OFFSET`, `prog_count = 0`.
2. For each non-empty `\x00`-delimited UTF-8 program `src` (returning `REJECTED` on invalid UTF-8, parse/evaluation error, manifest error, or empty JSON output):
   - Evaluate and manifest to canonical minified JSON `json_out`.
   - Fold `h = fold_str(h, json_out)`.
   - Increment `prog_count`.
3. Reject if `prog_count == 0`, then return `mix(h, prog_count)`.

Verified reference checksum on `fixture.bin` (12 Jsonnet programs, 12,372 bytes canonical JSON, verified in Blood VM and cross-checked byte-for-byte against an independent Jsonnet-spec oracle):
- **`0x151100f64b1105c8`** (`1517995607221929416`)

## WASM32 Compatibility
- **Blood:** `jsonnet` (`caps: []`, `0 unsafe`, 0 external deps) compiles cleanly to native LLVM and freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust (`CertainLach/jrsonnet`):** In `jrsonnet 0.5.0-pre99`, parsing is built into `jrsonnet-evaluator` via `features = ["ir-parser"]` (internally pulling `jrsonnet-ir-parser`; there is no standalone `jrsonnet-parser` crate). Together with `jrsonnet-stdlib` (`default-features = false`) and `DummyImportResolver` (the default in `State::builder()`), no filesystem, clock, or RNG host imports are invoked, targeting freestanding `wasm32-unknown-unknown` with **0 host imports**.
