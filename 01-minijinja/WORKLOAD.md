# 01-minijinja — Workload & Parity Contract

## What This Measures
End-to-end Jinja2 HTML template compilation (`Environment.add_template("catalog.html", ...)`) and rendering over 120 tabular catalog records parsed identically on both sides:
- HTML autoescaping via `.html` extension (`<`, `>`, `&`, `"`, `'` -> `&#x27;`, `/` -> `&#x2f;`)
- `{% macro badge(label, tone) %}` returning safe HTML fragments
- `{% for %}` loops with `loop.first`, `loop.last`, `loop.index`, plus nested category aggregation loop
- `{% set ns = namespace(...) %}` stateful counters across loop iterations
- `{% if %}` / `{% elif %}` / `{% else %}` branches and integer `//` / `%` arithmetic
- Built-in filters: `upper`, `lower`, `length`, `replace`, `escape`

## Fixture Format (`fixture.bin`)
`<TEMPLATE_UTF8>\x00<120_TSV_RECORDS>` where each record line has 7 `\t`-separated fields:
`id\tname\tcategory\tsku\tprice_cents\tstock\tfeatured`.
Generated deterministically by `gen_fixture.mjs` using xorshift32 (seed `0x1a2b3c4d`).

## Checksum Formula (FNV-1a 64-bit)
- `h = fold_bytes(FNV0, rendered_html_utf8_bytes)`
- `h = mix(h, rendered_html_utf8_bytes.len() as u64)`
- Guard against accidental `REJECTED` collision: `if h == REJECTED { h ^ 1 } else { h }`

## Rust Crate & WASM32 Notes
- Uses upstream `01-minijinja/_upstream/minijinja` (v3.1.0) with default features (`builtins`, `debug`, `macros`, `multi_template`, `adjacent_loop_items`, `std_collections` — zero external dependencies, zero host imports on `wasm32-unknown-unknown`).
- Context is built with `minijinja::context!` and `Value::from_object(Vec<Value>)`, matching Blood's `Value.map()` + `Value.from_seq(...)` without requiring `serde`.
