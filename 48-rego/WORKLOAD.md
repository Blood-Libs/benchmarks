# 48-rego Benchmark Workload (OPA Rego v1 RBAC + ABAC Policy Evaluation)

## Libraries Compared
- **Blood:** `rego` `v0.1.0` (`caps: []`, `0 unsafe`, single pure `.Blood` dep `regex`) — `rego.Engine.new()`, `add_policy`, `add_data_json`, `set_input_json`, `eval_rule`.
- **Rust:** `regorus` `0.15.0` (`microsoft/regorus`, path `../../../48-rego/_upstream/regorus`, `default-features = false`, target-gated features `["std", "arc", "regex"]` on native and `["no_std", "arc", "regex"]` on `wasm32`) — `regorus::Engine::new()`, `add_policy`, `add_data_json`, `set_input_json`, `eval_rule`.

Both engines load the Rego v1 policy and base `data` JSON document **once** per `one_call`, then evaluate `data.authz.allow` and `data.authz.matched_roles` across all 80 JSON `input` requests.

## Fixture (`fixture.bin`)
**27,281 bytes** total (SHA-256 `d90e79bb48fad883d648dca7476b28886cac3ca07d3496b1336da541ad37b85d`), consisting of **82** `\x00`-separated UTF-8 parts:
- **Part 0:** Realistic Rego v1 (`import rego.v1`) RBAC + ABAC authorization policy (`package authz`):
  - `default allow := false` and multi-branch `allow if { ... }` rules (standard vs sensitive path requiring MFA + `corp-cli/` client agent).
  - Multi-clause partial sets `user_roles contains role if { ... }` (direct roles, group-inherited roles, conditional SRE `oncall_responder`) and `matched_roles contains role if { ... }` (permission matching + `resource_owner`).
  - Set comprehension (`norm_tags := {lower(t) | some t in input.resource.tags}`) and array comprehension (`blocked_tags := [tag | some tag in norm_tags; tag in data.restricted_tags]`).
  - Built-ins: `count`, `startswith`, `contains`, `lower`, plus `in`, `some ... in`, `not`, and numeric clearance comparisons.
- **Part 1:** Base JSON `data` document with 10 users (including 1 suspended user across 3 tenants), 5 group-to-role mappings, 15 role permission sets, 4 restricted tags, and 3 sensitive path prefixes.
- **Parts 2..81:** **80** deterministic JSON `input` authorization requests yielding `15` allowed and `65` denied decisions, with `39` inputs matching `51` total roles across all RBAC/ABAC paths (direct/group/on-call/owner roles, cross-tenant denial vs `superadmin` override, clearance denial, restricted-tag denial vs `security_auditor` read override, sensitive-path MFA + client agent enforcement, suspended user, and unknown user).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

Helpers:
- `mix(h, v) = (h ^ v) * FNV_PRIME` (wrapping `u64`).
- `fold_bytes(h, b)` folds each byte via `h = (h ^ byte) * FNV_PRIME`.
- `fold_str(h, s) = fold_bytes(mix(h, s.len()), s.as_bytes())`.

For each `one_call(data)`:
1. Split `data` on `\x00`. Reject if fewer than 3 parts (policy, data, at least 1 input) or invalid UTF-8.
2. Create `Engine`, call `add_policy("authz.rego", policy_src)` and `add_data_json(data_json)` once (return `REJECTED` on error).
3. Initialize `h = FNV_OFFSET`, `input_count = 0`.
4. For each non-empty `input_json`:
   - Call `set_input_json(input_json)`.
   - Evaluate `data.authz.allow` (must be `Bool(b)`): `h = mix(h, if b { 1 } else { 0 })`.
   - Evaluate `data.authz.matched_roles` (must be `Set` of `String`):
     - `h = mix(h, roles.len())`.
     - Iterate elements in canonical ascending UTF-8 order (`rego.Value.Set` is canonically sorted; `regorus::value::Set::iter_sorted()` iterates its `BTreeSet` in ascending UTF-8 order), folding `h = fold_str(h, role_name)`.
   - Increment `input_count`.
5. Reject if `input_count == 0`, then return `mix(h, input_count)`.

Verified reference checksum on `fixture.bin` (80 inputs, verified in Blood VM and cross-checked against an independent OPA Rego v1 spec oracle):
- **`0x54bef3bf1d225ac1`** (`6106586146914065089`)

## WASM32 Compatibility
- **Blood:** `rego` (`caps: []`, `0 unsafe`, single pure `.Blood` dep `regex`) compiles cleanly to native LLVM and freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust (`microsoft/regorus`):** `regorus`'s `std` feature activates `rand/std` (which pulls `getrandom 0.4` and breaks freestanding `wasm32-unknown-unknown`) plus `parking_lot`. Using Cargo target-gated dependencies (`features = ["std", "arc", "regex"]` on non-`wasm32`, `features = ["no_std", "arc", "regex"]` on `wasm32`, matching `regorus`'s official `no_std` CI configuration using `lazy_static/spin_no_std` and `alloc::collections::BTreeMap`) enables full `std` speed on native x86_64 AND freestanding `wasm32-unknown-unknown` with **0 host imports**.
