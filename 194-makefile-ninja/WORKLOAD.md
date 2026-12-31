# 194-makefile-ninja Benchmark Workload (Lossless GNU Makefile Parsing & Traversal)

## Libraries Compared
- **Blood:** `makefile_ninja` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  single-pass zero-allocation streaming cursor `makefile_ninja.MakeStreamIter` combined with
  zero-allocation sub-iterators (`MakeWordIter`, `MakeRecipeIter`, `write_raw_value_into`) over
  a fixed stack scratch buffer — **0 heap allocations** across the entire `one_call` on the
  real 184.84 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `makefile-lossless` `0.4` (`jelmer/makefile-lossless`, Apache-2.0, `0.4.9` studied,
  built on pure Rust `rowan ^0.16`) — `str::parse::<Makefile>()` + `mf.variable_definitions()`
  (`var.name()`, `var.assignment_operator()`, `var.raw_value()`) + `mf.rules()`
  (`rule.targets()`, `rule.prerequisites()`, `rule.order_only_prerequisites()`, `rule.recipes()`).

## Fixture (`fixture.bin`)
Deterministic realistic multi-module GNU `Makefile` (**189,273 bytes / 184.84 KiB**, SHA-256
`db8fc50b70f5fb72720dccef6d0ed0451bcb3ab8bee8421dc0b77c52110206a3`, verified 2× identical via
`gen_fixture.mjs` using a deterministic Mulberry32 PRNG) modeling a 100-module C/C++ monorepo
build system:

- **816 variable definitions** covering `=`, `:=`, `::=`, `?=`, `+=`, `export`, `override`,
  `.DEFAULT_GOAL`, multi-line `\\\n\t` continuations, `$(patsubst ...)`, `$(VAR:.o=.d)`,
  `$$ORIGIN` escapes, and trailing `#` comments.
- **457 rules** covering **557 targets**, **1,385 normal prerequisites** (including wrapped
  `\\\n\t` dependency lists), **451 order-only prerequisites** (`|`), and **905 recipes**
  (static pattern rules `$(OBJS): %.o: %.c`, multi-target rules, double-colon `::` rules,
  `.PHONY` / `.SUFFIXES` / `.DELETE_ON_ERROR`, inline `;` recipes, and multi-line tab recipes
  with `@`, `-`, `+` prefixes and `\\\n\t\t` continuations).
- **Directives & conditionals:** `include`, `-include`, `sinclude`, and `ifeq` / `else` / `endif`
  blocks wrapping variable definitions across subsystems.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.
Tags: `TAG_VAR = 0x11`, `TAG_RULE = 0x22`, `TAG_TARGET = 0x31`, `TAG_PREREQ = 0x32`,
`TAG_ORDER_ONLY = 0x33`, `TAG_RECIPE = 0x34`.

Two independent accumulators (`h_vars` and `h_rules`, both initialized to `FNV_OFFSET`) allow
Blood to compute the exact same canonical hash in **1 single zero-allocation streaming pass**
while Rust uses the idiomatic `mf.variable_definitions()` and `mf.rules()` iterators:

1. Validate non-empty input and UTF-8 on `data`.
2. For every variable definition in source order:
   - Fold `TAG_VAR`, `name.len()`, `name`, `op.len()`, `op`, `raw_value.len()`, `raw_value`
     into `h_vars`; increment `var_count`.
3. For every rule in source order:
   - Fold `TAG_RULE` into `h_rules`.
   - For each target `t`: fold `TAG_TARGET`, `t.len()`, `t`; fold `target_count`.
   - For each normal prerequisite `p`: fold `TAG_PREREQ`, `p.len()`, `p`; fold `prereq_count`.
   - For each order-only prerequisite `o`: fold `TAG_ORDER_ONLY`, `o.len()`, `o`; fold `order_only_count`.
   - For each recipe `r` (inline `;` recipe first, then `\t` recipes with one leading `\t`
     stripped on continuation lines): fold `TAG_RECIPE`, `r.len()`, `r`; fold `recipe_count`.
   - Increment `rule_count` and totals.
4. Reject if `var_count == 0 && rule_count == 0`.
5. Final combine:
   `h = mix(FNV_OFFSET, h_vars) -> var_count -> h_rules -> rule_count -> total_targets -> total_prereqs -> total_order_only -> total_recipes`
   (flip bit 0 if `h == REJECTED`).

Independent JS oracle & full-fixture Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified
checksum (`one_call(fixture.bin)`):
- Hex: `0x9ae1af04eea037f2`
- Dec: `11160393787319007218`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `makefile_ninja`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `makefile-lossless 0.4`:** Depends solely on `rowan ^0.16` (100% pure Rust CST);
  parsing via `str::parse::<Makefile>()` executes zero OS/filesystem/clock/network calls and
  compiles to freestanding `wasm32-unknown-unknown` with **0 host imports**.
