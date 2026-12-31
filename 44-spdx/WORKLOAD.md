# 44-spdx Benchmark Workload (SPDX Expression Parse + Policy Evaluate + Requirement Minimization)

## Libraries Compared
- **Blood:** `spdx` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `spdx.Expression.parse`, `spdx.Licensee.parse`, `Expression.evaluate`, `Expression.minimized_requirements`, `LicenseReq.to_str`.
- **Rust:** `spdx` `0.13.8` (`EmbarkStudios/spdx`, `default-features = false`, `#![no_std]` + `alloc`, only `smallvec`) — `spdx::Expression::parse`, `spdx::Licensee::parse`, `Expression::evaluate`, `Expression::minimized_requirements`, `LicenseReq::to_string`.

## Fixture (`fixture.bin`)
320 newline-delimited SPDX expressions (~11 KiB total) modeled on real-world SBOMs:
- Simple permissive, weak-copyleft, and strong-copyleft SPDX 3.29 identifiers.
- Dual/triple `OR`, conjunctive `AND`, mixed operator precedence, and deeply parenthesized expressions.
- `WITH` exceptions (`LLVM-exception`, `Classpath-exception-2.0`, `GCC-exception-3.1`, `Linux-syscall-note`).
- `DocumentRef-...:LicenseRef-...` and `AdditionRef-...` references, plus non-GNU postfix `+`.
- 16 deterministic invalid expressions to validate identical strict parse-error handling.

## Policy Allowlist (Priority Order)
Fixed ordered list of 8 accepted permissive licensees:
`["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Zlib", "CC0-1.0", "Unlicense"]`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

1. Parse the 8 allowlist `Licensee`s once at the start of `one_call`.
2. For each non-empty line in `fixture.bin`:
   - Parse with `Expression::parse` (`ParseMode::STRICT`).
   - If invalid: fold status `0`.
   - If valid: fold status `1`, evaluate `ok = expr.evaluate(|req| accepted.any(|lic| lic.satisfies(req)))`, fold `ok` (`1`/`0`).
   - When `ok == true`: compute `min_reqs = expr.minimized_requirements(accepted)`, fold `min_reqs.len()`, and fold each canonical license string (`req.to_str()` / `req.to_string()`).
   - When `ok == false`: fold `0` (zero minimized requirements).
3. Finalize with `mix(mix(mix(h, valid_count), ok_count), line_count)`.

## WASM32 Compatibility
Both Blood `spdx` (`caps: []`, `0 unsafe`, 0 deps) and Rust `spdx` (`default-features = false`, `#![no_std]` + `alloc`, pure `smallvec`) compile cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
