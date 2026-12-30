# Workload — `19-hcl` (`hcl` Blood vs `martinohmann/hcl-rs` 0.20.4)

## What It Measures
Full HCL2 / Terraform configuration lexing, parsing into typed AST (`Body`), and deep recursive AST traversal across 40 realistic multi-resource infrastructure documents (`\x1e`-separated, ~85 KiB total):

- **Blocks:** `terraform`, `required_providers`, `backend`, `provider`, `default_tags`, `variable` + `validation`, `locals`, `data` + `filter`, `resource` (`aws_vpc`, `aws_subnet`, `aws_security_group`, `aws_launch_template`), `ingress`/`egress`/`dynamic`/`content`/`lifecycle`/`timeouts` (one-line block), `module`, `check` (bare identifier + quoted string block labels), and `output`, plus `#`, `//`, and `/* ... */` comments.
- **Expressions:** `null`, booleans, signed integers and exact dyadic floating-point literals, plain strings, quoted string templates (`${...}` and `%{ if ... }`), standard (`<<EOF`) and indented (`<<-SCRIPT`) heredocs with template loops, tuples, objects (bare identifier, quoted string, colon-assigned, and parenthesized expression keys), variables, traversals (`.attr`, `[idx]`, legacy `.0`, attribute splat `.*`, full splat `[*]`), function calls (including `...` expand-final and `provider::aws::...` namespaced calls), parenthesized expressions, ternary conditionals, unary (`-`, `!`) and binary (`+`, `-`, `*`, `/`, `%`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `||`) operators, and tuple/object/grouping `for` comprehensions with `if` filters.
- **AST Folding:** Recursively walks every `Body`, `Attribute`, `Block`, label, and `Expr`/`Expression` node, folding item counts, attribute/block counts, identifiers, labels, keys, expression kind tags, operator tags, numeric values/bits, string literals, heredoc delimiters/strip modes, and nested expressions into 64-bit FNV-1a.

## Checksum Parity
Exact 64-bit FNV-1a (`P = 0x0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`) across Blood and Rust (Native + WASM32). Numbers in the fixture use integers within `i64` and exact binary fractional floats (`0.25`, `0.5`, `0.75`, `1.25`, `1.5`, `2.5`, `3.75`) so `hcl_primitives::Number` and Blood `Expr.Int`/`Expr.Float` map identically bit-for-bit.

## Freestanding WASM32 Notes
Both Blood (`hcl`, `caps: []`, `0 unsafe`, 0 external deps) and Rust (`hcl-rs` 0.20.4 workspace member at `crates/hcl-rs`, pure Rust deps: `hcl-edit`, `hcl-primitives`, `winnow`, `pratt`, `indexmap`, `vecmap-rs`, `serde`, `unicode-normalization`, `itoa`, `ryu`) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
