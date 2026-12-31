# 35-jmespath Benchmark Workload (JSON Parse + 20 JMESPath Queries + Canonical Result Fold)

## Libraries Compared
- **Blood:** `jmespath` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `std.json.Value.parse`, `jmespath.compile`, `Expression.search`, canonical sorted-key FNV-1a fold over `std.json.Value`.
- **Rust:** `jmespath` `0.5.0` (`jmespath/jmespath.rs`, default features, `std::sync::LazyLock` + `serde_json`) — `Variable::from_json`, `jmespath::compile`, `jmespath::interpret` over shared `Rcvar`, canonical FNV-1a fold over `jmespath::Variable`.

> **Fairness note (`jmespath::interpret`):** Without nightly `specialized`, `Expression::search(&rcvar)` in `jmespath` 0.5.0 round-trips the entire input DOM through `ToJmespath` / `serde::Serialize` on every query. Calling `jmespath::interpret(&doc, compiled.as_ast(), &mut Context::new(compiled.as_str(), &DEFAULT_RUNTIME))` avoids re-serializing the parsed JSON document 20× per call, matching Blood's single-parse borrow-first `Expression.search(doc)` semantics.

## Fixture (`fixture.bin`)
Single `\x00`-delimited binary blob containing:
1. One AWS-style cloud service inventory JSON document (141 nested objects: 64 service instances with nested `metrics`, 4 clusters, 4 region descriptors, `account.owner`, and `quotas`). All JSON object keys are emitted in strictly alphabetical ASCII order; all numbers are integers or exact dyadic fractions (`.25` / `.5` / `.75`); all `sort_by` / `max_by` keys (`score`, `latency_ms`, `metrics.rps`, `capacity`) are strictly unique.
2. 20 realistic JMESPath expressions separated by `\x00`, covering:
   - Deep, indexed, and quoted-identifier path navigation
   - Wildcard projections (`[*]`, `.*`), array flattening (`[]`), and pipes (`|`)
   - Compound filters (`[?...]`, `&&`, `||`, `!`, numeric and string predicates)
   - Slices (`[0:24]`, `[4:44:2]`, `[::-1]`, `[:12]`, `[:20]`)
   - Multiselect list (`[...]`) and multiselect hash (`{...}`)
   - Built-ins: `sort_by`, `max_by`, `length`, `join`, `keys`, `values`, `not_null`, `sum`, `avg`, `contains`, `starts_with`, `map`

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Parse the JSON document once.
2. For each of the 20 `\x00`-separated expressions, compile and evaluate against the parsed document, then recursively fold the resulting JSON value into the running FNV-1a digest:
   - Tag `1`: `null`
   - Tag `2`: `bool` (`0` / `1`)
   - Tag `3`: `number` normalized to `f64` and quantized as `round(fv * 1000.0)` (`i64` two's-complement bits, unifying integer/float representations produced by `sum`/`avg`)
   - Tag `4`: `string` (`byte_len` + UTF-8 bytes)
   - Tag `5`: `array` (`len` + elements in order)
   - Tag `6`: `object` (`len` + `(key, value)` pairs sorted in ascending UTF-8 lexicographical key order — matching Rust's `BTreeMap<String, Rcvar>`)
3. Finally mix `expr_count` into the digest.

## WASM32 Compatibility
Both Blood `jmespath` (`caps: []`) and Rust `jmespath` `0.5.0` (uses `LazyLock` and `HashMap` without OS entropy / syscalls on `wasm32-unknown-unknown`) target freestanding `wasm32-unknown-unknown` with **0 host imports**.
