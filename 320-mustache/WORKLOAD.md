# 320-mustache Benchmark Workload (Mustache v1.4 Compile + JSON Context + Full HTML Render)

## Libraries Compared
- **Blood:** `mustache` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `mustache.Data.from_json_bytes`, `mustache.compile_str`, `Template.render_data_into` (flat bytecode arena + SIMD HTML escaping + reusable `std.bytes.Bytes`).
- **Rust:** `mustache` `0.9.0` (`nickel-org/rust-mustache`, crates.io `=0.9.0`) + `serde_json` `1` — `serde_json::from_str::<serde_json::Value>`, `mustache::to_data`, `mustache::compile_str`, `Template::render_data` (reusable `Vec<u8>`).

## Fixture (`fixture.bin`)
3 `\0`-delimited UTF-8 sections (`61,625` bytes total; SHA-256 `b573dfc19a6781673cd7300b36f8ba89fda8860ef3a997f59092d0b5a65a1fb6`) generated deterministically by `gen_fixture.mjs`:
1. **Main HTML invoice/dashboard Mustache template (`3,144` B):** Exercises standalone & multi-line comments (`{{! ... }}`), nested sections (`{{#customer}}`, `{{#alerts}}`, `{{#items}}`, `{{#summary.approved}}`), inverted sections (`{{^vip}}`, `{{^tax_exempt}}`, `{{^warnings}}`, `{{^in_stock}}`, `{{^archived}}`), dotted names (`company.address.city`, `company.billing.tax_id`, broken-chain `shipping.missing_field`), implicit iterator `.` (`{{#tags}}...{{.}}...{{/tags}}`), outer-scope resolution (`{{company.currency}}` inside `{{#items}}`), HTML escaping (`&`, `<`, `>`, `"`, `'` -> `&#39;`), triple-mustache raw HTML (`{{{badge_html}}}`, `{{{company.raw_banner}}}`), ampersand unescaped (`{{& raw_note}}`, `{{& raw_link}}`), and custom delimiters (`{{=<% %>=}}` ... `<%={{ }}=%>`).
2. **40 smaller notification/receipt/alert Mustache templates (`11,094` B)** delimited by `0x1F` (`\x1f`), exercising inline/standalone comments, custom delimiters, dotted names, inverted sections, implicit iterators, and raw/escaped tags.
3. **JSON context (`47,329` B):** 150 tabular invoice line items plus nested `company`, `customer`, `summary`, `alerts`, `tags`, empty `warnings`, nulls, booleans, integers, and exact quarter/decimal floats.

Total rendered output per `one_call`: **`84,773` bytes HTML** (`72,606` B main invoice + `12,167` B across 40 notifications) across **41 compiled & rendered Mustache templates**.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.
Verified `one_call(fixture.bin)` checksum: **`4063479613809256851`** (bit-identical between Blood VM and independent `mustache 0.9.0` JS oracle).

1. Split `fixture.bin` into strictly 3 `\0`-delimited sections (`s0` = main template, `s1` = `0x1F`-delimited notifications, `s2` = JSON context).
2. Decode `s2` into `mustache::Data` / `mustache.Data`.
3. Compile `s0` and render into a reusable output buffer; initialize `h = fold_bytes(mix(FNV_OFFSET, main_out.len()), main_out)`.
4. For each `0x1F`-delimited template in `s1`: compile, `clear()` output buffer, render, and fold `h = fold_bytes(mix(h, out.len()), out)`.
5. Return `mix(h, notif_count)` (with `notif_count == 40`).

Blood and Rust produce **100% byte-for-byte identical HTML** across all 41 templates and an exact bit-identical 64-bit FNV-1a checksum.

## WASM32 Compatibility
- **Blood `mustache` (`caps: []`, `0 unsafe`):** Compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `mustache = "=0.9.0"` + `serde_json = "1"`:** Pure Rust (`log 0.3.5` + `serde 1.0`). Because `kernel.rs` uses `mustache::compile_str` with templates containing no filesystem partials (`{{> ...}}`), `std::fs::File::open` is never invoked and compiles on `wasm32-unknown-unknown` with Rust's standard `Unsupported` stub (**0 host imports**; verified in Docker benchmark runner).
