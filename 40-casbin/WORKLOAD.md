# 40-casbin Benchmark Workload (PERM RBAC-with-Domains Model/Policy Load + 200 Enforce Checks)

## Libraries Compared
- **Blood:** `casbin` `v0.1.0` (`caps: []`, `0 unsafe`, single pure dep `regex` from `.Blood`) — `casbin.Enforcer.from_str`, `Enforcer.enforce`.
- **Rust:** `casbin` `3.0.0` (`apache/casbin-rs`, `default-features = false, features = ["runtime-tokio"]`) — `DefaultModel::from_str`, `StringAdapter::new`, `Enforcer::new`, `Enforcer::enforce`.
  - Note: `Enforcer::enforce` is strictly synchronous in `casbin-rs`; only `DefaultModel::from_str` and `Enforcer::new` are `async fn` (operating over in-memory `std::io::Cursor` and `StringAdapter`, both resolving immediately on first poll). The Rust kernel polls them directly with `std::task::Waker::noop()` — zero async runtime / executor overhead.

## Fixture (`fixture.bin`)
3 `\0`-delimited UTF-8 sections (~14 KiB total):
1. Standard PERM RBAC-with-domains `.conf` model (`r = sub, dom, obj, act`, `p = sub, dom, obj, act`, `g = _, _, _`, `e = some(where (p.eft == allow))`, `m = g(r.sub, p.sub, r.dom) && r.dom == p.dom && r.obj == p.obj && r.act == p.act`).
2. Policy CSV containing 120 `p` rules and 64 `g` role-hierarchy / user-role links across 4 tenant domains (`tenant_alpha`..`tenant_delta`) with a 3-level role hierarchy (`admin -> {lead, finance_lead, sre_lead} -> {editor, billing, ops} -> viewer`).
3. 200 newline-delimited enforcement requests (`sub,dom,obj,act`) covering direct allows, 2- and 3-level inherited allows, unauthorized resource/action denies, cross-domain isolation denies, and unknown subjects.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

1. Split `fixture.bin` into the 3 `\0`-delimited UTF-8 sections (`model_conf`, `policy_csv`, `reqs_csv`).
2. Build a fresh `Enforcer` from `model_conf` and `policy_csv` (once per `one_call`).
3. For each non-empty request line `sub,dom,obj,act`, call `enforce((sub, dom, obj, act))`, fold `1` (allow) or `0` (deny) into the running FNV-1a state, and track `allow_count` and `req_count`.
4. Finalize with `mix(mix(h, allow_count), req_count)`. Blood and Rust must agree bit-for-bit on all 200 authorization decisions.

## WASM32 Compatibility
- **Blood (`casbin`):** `caps: []`, `0 unsafe` — compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust (`apache/casbin-rs` 3.0.0):** `wasm_rust_unsupported` expected in freestanding 0-import `wasm32-unknown-unknown`. Upstream `40-casbin/_upstream/casbin-rs/Cargo.toml` unconditionally declares `getrandom = { version = "0.3", features = ["wasm_js"] }` and `wasm-bindgen-test` under `[target.'cfg(target_arch = "wasm32")'.dependencies]`, and `src/config.rs` requires either `runtime-tokio` (`tokio/fs`, `tokio/io-util`) or `runtime-async-std`. Per `HARNESS.md` §1.5, `run-all.mjs` handles this automatically while running the full Native x86_64 Blood vs Rust duel and Blood's freestanding WASM32 benchmarks.
