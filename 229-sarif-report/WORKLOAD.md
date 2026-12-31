# 229-sarif-report Benchmark Workload (OASIS SARIF v2.1.0 Static Analysis Report Parsing & Digester)

## Libraries Compared
- **Blood:** `sarif_report` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  single-pass zero-allocation streaming SARIF v2.1.0 JSON parser and canonical digester
  `sarif_report.scan_sarif_summary` backed by 32-byte SIMD (`std.simd.u8x32`) whitespace
  skipping and string stop scanning, full RFC 8259 escape/surrogate decoding directly into
  FNV-1a 64-bit accumulators, required-field & enum validation, and iterative zero-alloc
  unknown-value validation — **0 heap allocations** across the entire 354.00 KiB
  `fixture.bin` (proven under `@budget(max_heap_allocs: 0)` in the Blood BIR VM), while also
  shipping the full owned DOM parser (`parse_bytes` -> `SarifLog`), semantic validator
  (`validate_sarif`), aggregators, baseline differ, and canonical JSON writer.
- **Rust:** `serde-sarif` `0.8.0` (`psastras/sarif-rs`, MIT, 3.72M+ crates.io downloads,
  `default-features = false`) + `serde_json 1` — `serde_json::from_slice::<serde_sarif::sarif::Sarif>(data)`
  materializing the full OASIS SARIF v2.1.0 tree (`Sarif`, `Run`, `Tool`, `ToolComponent`,
  `ReportingDescriptor`, `Result`, `Location`, `PhysicalLocation`, `ArtifactLocation`,
  `Region`, `ArtifactContent`, `Fix`, `ArtifactChange`, `Replacement`, `BTreeMap`
  fingerprints, `Invocation`, `Artifact`, `Suppression`).

## Fixture (`fixture.bin`)
Deterministic realistic CI static-analysis OASIS SARIF v2.1.0 JSON report
(**362,498 bytes / 354.00 KiB**, SHA-256
`833f413048e2e39350611aff2f408a7e98d40ee1124bce950b53970936079f1e`, verified 2× bit-exact
via `gen_fixture.mjs` using a deterministic Mulberry32 PRNG and validated 100% against the
`serde-sarif 0.8.0` `schema.json`):

- **2 `runs`** from distinct analysis tools:
  - Run 1: `StaticGuard` `3.8.2` (`utf16CodeUnits`, 22 security/memory rules, 20 artifacts, 1 invocation, 220 results).
  - Run 2: `CodeLint` `2.4.0` (`unicodeCodePoints`, 18 correctness/concurrency rules, 20 artifacts, 1 invocation, 200 results).
- **Totals:** **40 `rules`** (with `id`, `name`, `shortDescription`, `fullDescription`,
  `helpUri`, `defaultConfiguration.level`, `properties.tags`), **420 `results`** across all
  severity levels (`error`/`warning`/`note`/`none`) and evaluation kinds (`fail`, `review`,
  `open`, `informational`, `pass`), **504 `locations`** (each with `artifactLocation.uri`,
  1-based `region` coordinates, and `snippet.text`), **141 `fixes`** (with
  `artifactChanges`, `replacements`, `deletedRegion`, and `insertedContent.text`),
  **945 fingerprint entries** (`partialFingerprints` + `fingerprints`), plus `suppressions`,
  `rank`, and escaped quotes/tabs/newlines/UTF-8 text.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.
Domain tags: `TAG_LOG = 0x01`, `TAG_RUN = 0x02`, `TAG_RULE = 0x03`, `TAG_RESULT = 0x04`,
`TAG_LOC = 0x05`, `TAG_FP = 0x06`, `TAG_FIX = 0x07`.

Both Blood (`sarif_report.scan_sarif_summary` and `sarif_report.digest_log(parse_bytes(...))`)
and Rust (`serde_json::from_slice::<serde_sarif::sarif::Sarif>`) parse and validate the
entire SARIF v2.1.0 document (`version == "2.1.0"`, `runs.len() > 0`, `total_results > 0`)
and fold in canonical JSON-key-order-invariant order:
1. Each `ReportingDescriptor` (`rule` in `tool.driver.rules`):
   `TAG_RULE -> id -> name -> shortDescription.text -> helpUri -> (tags.len(), tags[])`.
2. Each `Location` (`loc` in `result.locations`):
   `TAG_LOC -> artifactLocation.uri -> startLine -> startColumn -> endLine -> endColumn -> snippet.text`.
3. Each `Fix` (`fix` in `result.fixes`):
   `TAG_FIX -> description.text -> (artifactChanges.len(), [artifactLocation.uri -> (replacements.len(), [deletedRegion.{startLine, startColumn, endLine, endColumn} -> insertedContent.text])])`.
4. `partialFingerprints` and `fingerprints` maps:
   folded commutatively via `(count, wrapping_sum, xor)` of avalanched `TAG_FP -> key -> value`
   entry hashes (order-independent across `BTreeMap` / `HashMap` / streaming order).
5. Each `Result` (`res` in `run.results`):
   `TAG_RESULT -> ruleId -> ruleIndex -> level_code (0..=4) -> kind_code (0..=6) -> message.text -> locations -> fixes -> partialFingerprints -> fingerprints`.
6. Each `Run`:
   `TAG_RUN -> driver.name -> driver.version -> (rules.len(), rules_hash) -> (results.len(), results_hash)`.
7. Root `SarifLog`:
   `TAG_LOG -> version -> (runs.len(), runs_hash)` (flip bit 0 if equal to `REJECTED`).

Verified bit-for-bit parity checksum (`one_call(fixture.bin)` across the independent JS
oracle, Blood zero-alloc streaming `@budget(max_heap_allocs: 0)` in the BIR VM, and Blood
owned DOM `parse_bytes` + `validate_sarif` + `digest_log`):
- Hex: `0x0c3a3b8cec5107cb`
- Dec: `881082153550546891`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `sarif_report`:** `caps: []`, `0 unsafe`, `0` external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `serde-sarif 0.8.0` (`default-features = false`) + `serde_json 1`:**
  Runtime dependencies are strictly `serde`, `serde_json` (`memchr`, `itoa`, `ryu`), `strum`,
  and `thiserror` (`strum_macros` and `typed-builder` are compile-time proc-macros only;
  `schemafy_lib`/`syn`/`quote`/`prettyplease`/`anyhow` are host `build.rs` build-deps only).
  All maps in generated `serde_sarif::sarif` structs and default `serde_json::Map` use
  `std::collections::BTreeMap` (zero `HashMap`/`getrandom`/`wasm-bindgen`/OS calls) ->
  compiles freestanding to `wasm32-unknown-unknown` with **0 host imports**.
