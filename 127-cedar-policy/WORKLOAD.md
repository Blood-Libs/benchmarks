# 127-cedar-policy Benchmark Workload (AWS Cedar v4 PolicySet + Entity Store + 200 Authorizations)

## Libraries Compared
- **Blood:** `cedar_policy` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `cedar_policy.PolicySet.parse`, `cedar_policy.Entities.from_json_bytes`,
  `cedar_policy.parse_entity_uid`, `cedar_policy.parse_context_json_bytes`,
  `cedar_policy.Authorizer.is_authorized`.
- **Rust:** official AWS Cedar crate `cedar-policy` `4.16.0`
  (`default-features = false, features = ["ipaddr", "decimal"]`) —
  `PolicySet::from_str`, `Entities::from_json_str`, `EntityUid::from_str`,
  `Context::from_json_str`, `Request::new`, `Authorizer::is_authorized`.

## Fixture (`fixture.bin`)
Deterministic binary container (`CDR4` v1, **65,923 bytes**, SHA-256
`c2a8c3c008d48f22f9a9089b89040cce41b8e76ba54a83c9d73be178724de907`):
1. **PolicySet (`5,120` B):** 24 realistic AWS Cedar v4 policies (**17 `permit` + 7 `forbid`**)
   exercising:
   - Scope headers: unconstrained (`principal`, `action`, `resource`), `==`, `in`, `in [...]`,
     `is Type`, `is Type in Entity`.
   - Multiple `when { ... }` and `unless { ... }` clauses.
   - Operators: `||`, `&&`, `!`, `if ... then ... else ...`, `==`, `!=`, `<`, `<=`, `>`, `>=`,
     `+`, `*`, `has` (including RFC 62 `principal has meta.tier`), `like` (`*@corp.example`,
     `*@partner.ext`), set methods (`.contains`, `.containsAll`, `.containsAny`, `.isEmpty`).
   - Built-in extensions: `ip(...)` (IPv4 & IPv6 CIDR, `.isIpv4`, `.isIpv6`, `.isLoopback`,
     `.isMulticast`, variadic RFC 99 `.isInRange(a, b)`), `decimal(...)` (`.lessThan`,
     `.lessThanOrEqual`, `.greaterThan`).
   - Skip-on-error semantics (`policy23` evaluates missing `context.override_code` on high-risk
     `write_ops` in `Account::"acme"`).
2. **Entity Store JSON (`19,949` B):** 80 entities across 3-level hierarchies:
   - `24 User` -> `6 Group` -> `3 Role`
   - `16 Document` + `12 Photo` -> `6 Folder` -> `3 Account`
   - `7 Action` -> `3 Action` (parent action groups `read_ops`, `write_ops`, `admin_ops`)
   - Attributes covering `bool`, `i64`, `str`, sets, nested records, `__entity` refs, and
     `__extn` `ip` / `decimal` values.
3. **200 Authorization Requests:** deterministic SplitMix64 mix of users, actions, resources,
   and JSON contexts yielding:
   - `20` `Allow`
   - `77` `Deny` (explicit `forbid` overrides)
   - `103` `Deny` (default-deny)
   - `19` requests with `>= 2` determining policies
   - `3` skip-on-error policy diagnostics (`policy23`)

## Binary Container Format
```
[0..4]   magic    = "CDR4"
[4..8]   version  = 1u32 (LE)
[8..12]  pol_len  = u32 LE
[12..16] ent_len  = u32 LE
[16..20] req_cnt  = 200u32 (LE)
[20..]   policies_utf8 ([u8; pol_len])
         entities_json ([u8; ent_len])
         requests[0..req_cnt]:
           p_len: u16 LE, a_len: u16 LE, r_len: u16 LE, c_len: u32 LE,
           principal_uid_utf8, action_uid_utf8, resource_uid_utf8, context_json_utf8
```

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Validate `CDR4` v1 header and parse `PolicySet` + `Entities` (computing transitive closure).
2. Fold `policies.len()` (`24`) and `entities.len()` (`80`) into `h = FNV_OFFSET`.
3. For each of the 200 requests:
   - Parse `principal`, `action`, `resource` `EntityUid`s and JSON `context`.
   - Authorize via `Authorizer.is_authorized`.
   - Fold `decision` (`1` = `Allow`, `0` = `Deny`).
   - Sort `determining_policies` lexicographically by ASCII policy ID (`"policy0"`, ..., `"policy23"`),
     fold `determining_policies.len()`, then each ID's byte length and UTF-8 bytes.
   - Fold `errors.len()`.
4. Verify exact stream consumption (`pos == data.len()`) and fold `req_cnt` (`200`).

Independent JS oracle expected checksum (`one_call(fixture.bin)`):
- Hex: `0x850bacbfe963a980`
- Dec: `9586946172042586496`

## WASM32 Compatibility
- **Blood `cedar_policy`:** `caps: []`, `0 unsafe`, zero external dependencies, freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `cedar-policy` `4.16.0`:** configured with `default-features = false, features = ["ipaddr", "decimal"]`
  (omitting `wasm`/`wasm-bindgen` and `datetime`); `cedar-policy-core` uses `stacker` as a no-op
  stub on `wasm32-unknown-unknown` and pulls neither `getrandom` nor `wasm-bindgen`, targeting
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
