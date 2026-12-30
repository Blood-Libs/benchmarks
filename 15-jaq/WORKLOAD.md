# Workload — `15-jaq` (`jaq` Blood vs `01mf02/jaq` `jaq-core` 3.1.2 + `jaq-std` 3.0.4 + `jaq-json` 2.0.3)

## What It Measures
Deterministic, real-world `jq` JSON query compilation, evaluation, transformation, and compact JSON serialization on a ~75 KiB e-commerce orders document (`200` nested orders with `2–4` line items each, exact integer prices/quantities/IDs, UTF-8 customer names, tags, and booleans) followed by `\0` and `10` varied `jq` filters:

1. **Filter + projection + arithmetic (`select`, `map`, `add`, `*`):** paid express orders with subtotal `>= 15000`.
2. **Multi-key sorting + slicing (`sort_by`, `.[:25]`, `map`):** sort by `[.priority, .shipping_cents, .id]` (unique tie-breaker) and project top 25.
3. **Grouping + aggregation (`group_by`, `length`, `add`):** order counts and shipping totals per `.status`.
4. **Nested grouping + `reduce` (`group_by`, `reduce`):** per-country order counts, total item quantities, and gross integer revenue.
5. **Deduplication (`unique`, `length`):** unique sorted tags, unique sorted categories, and total tag occurrences across all orders.
6. **Object introspection & entries (`keys`, `to_entries`, `from_entries`, `ascii_upcase`):** sorted root/order keys and transformed discount table.
7. **Dynamic map reduction (`reduce`, `//`, `to_entries`, `sort_by`, `from_entries`):** per-category item quantity totals normalized in sorted key order.
8. **In-place path updates (`|=`, `select`):** increment `.tax_bps` and express order `.shipping_cents` in place without key deletion.
9. **String operations (`startswith`, `split`, `join`, `ascii_downcase`, `ltrimstr`, `utf8bytelength`):** code normalization, SKU stripping, and UTF-8 byte lengths.
10. **Multi-output streaming (`select`, `%`, `all`, `max_by`, `tostring`):** stream all orders with `id % 5 == 0`, selecting highest-priced SKU per order.

## Checksum Parity
- Parses the JSON document once per `one_call`, compiles and evaluates all 10 filters, and serializes every emitted value to compact RFC 8259 JSON (`v.to_json_str()` in Blood; `jaq_json::write::write(&mut buf, &Pp::default(), 0, &val)` in Rust).
- Folds every output JSON byte stream, output byte length, per-filter output count, and total filter count into 64-bit FNV-1a (`P = 0x0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`).
- All numeric inputs and operations are exact integers well within 32-bit `isize` range (no floats, no `/` division, no object key deletion via `del`), guaranteeing bit-exact serialization parity across 64-bit Native and 32-bit WASM.

## Freestanding WASM32 Notes
- Blood (`jaq`, `caps: []`, `0 unsafe`) compiles to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- Rust uses `jaq-core` (`default-features = false`), `jaq-std` (`default-features = false`, using `jaq_std::base_funs()` and the matching pure subset of `jaq_std::defs()`), and `jaq-json` (`default-features = false, features = ["std"]` for `write::write` without pulling `jiff`, `regex-bites`, `aho-corasick`, `log`, `libm`, `base64`, or `urlencoding`), avoiding `unwrap_valr` (`std::process::exit`) so `wasm32-unknown-unknown` builds freestanding with **0 host imports**.
