# 39-liquid Benchmark Workload (Template Parse + JSON Context Decode + Full HTML Render)

## Libraries Compared
- **Blood:** `liquid` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `liquid.parse`, `liquid.Object.from_json`, `Template.render`.
- **Rust:** `liquid` `0.26.11` (`cobalt-org/liquid-rust`, default `stdlib` feature) + `serde_json` `1` — `liquid::ParserBuilder::with_stdlib().build()`, `Parser::parse`, `serde_json::from_str::<liquid::Object>`, `Template::render`.

## Fixture (`fixture.bin`)
2 `\0`-delimited UTF-8 sections (~25 KiB total):
1. Shopify Liquid HTML storefront catalog template exercising `{% assign %}`, `{% for %}` (`forloop.index`, `forloop.first`, `forloop.last`), `{% if %}`/`{% elsif %}`/`{% else %}`, `{% case %}`/`{% when %}`/`{% else %}`, whitespace control (`{{- ... -}}`, `{%- ... -%}`), and standard filters (`upcase`, `downcase`, `escape`, `replace`, `join`, `plus`, `times`, `truncate`, `default`).
2. JSON context with storefront metadata and 100 catalog products using pure ASCII text (so `liquid-rust`'s byte-length threshold in `truncate` matches Blood's grapheme count identically), exact integers, and dyadic floats whose arithmetic results have exact non-zero fractional parts (`.25` / `.75`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

1. Split `fixture.bin` into the 2 `\0`-delimited UTF-8 sections (rejecting empty sections or extra `\0` delimiters).
2. Compile the Liquid template, decode the JSON context into a Liquid `Object`, and render the full HTML output.
3. Fold `output.len()` and every byte of the rendered HTML into FNV-1a 64-bit. Blood and Rust must produce **100% byte-for-byte identical HTML**.

## WASM32 Compatibility
Both Blood `liquid` (`caps: []`, `0 unsafe`, 0 deps) and Rust `liquid` (`0.26.11` + `serde_json`, `time` with `default-features = false` and no `date`/`now` invocation) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
