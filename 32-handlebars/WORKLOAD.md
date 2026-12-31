# 32-handlebars Benchmark Workload (Template Compile + JSON Parse + Full HTML Render)

## Libraries Compared
- **Blood:** `handlebars` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `handlebars.Registry`, `register_partial`, `register_template_string`, `Value.parse_json`, `render`.
- **Rust:** `handlebars` `6.4.4` (`sunng87/handlebars-rust`, `default-features = false`, `features = ["no_logging"]`) + `serde_json` `1` — `handlebars::Handlebars`, `register_partial`, `register_template_string`, `serde_json::from_str::<serde_json::Value>`, `render`.

## Fixture (`fixture.bin`)
4 `\0`-delimited UTF-8 sections (~31 KiB total):
1. Main HTML catalog digest template exercising `{{> header}}` and `{{> item_cells}}` partials, `{{#with store}}`, `{{#each items}}` with `@index`/`@first`/`@last`, `{{#if}}`/`{{else}}`, whitespace trimming (`{{~...~}}`), comments (`{{! ... }}`), raw unescaped output (`{{{...}}}`), and HTML-escaped interpolations (`{{...}}`).
2. `header` partial.
3. `item_cells` partial (invoked once per item inside `{{#each items}}`).
4. Rich JSON context containing 120 catalog items with strictly alphabetical keys, integers, exact quarter-unit floats, booleans, raw HTML badges, and strings containing all 7 Handlebars HTML-escaped characters (`&`, `<`, `>`, `"`, `'`, `` ` ``, `=`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

1. Split `fixture.bin` into the 4 `\0`-delimited UTF-8 sections (rejecting if fewer than 4 or extra sections).
2. Create a fresh `Registry`, register partials `"header"` and `"item_cells"`, and compile/register `"main"`.
3. Parse the JSON context and render `"main"` into an HTML string.
4. Fold `output.len()` and every byte of the rendered HTML output into FNV-1a 64-bit. Blood and Rust must produce **100% byte-for-byte identical HTML** (including exact 7-character HTML entity escaping and whitespace trimming).

## WASM32 Compatibility
Both Blood `handlebars` (`caps: []`) and Rust `handlebars` (`default-features = false, features = ["no_logging"]`) + `serde_json` compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
