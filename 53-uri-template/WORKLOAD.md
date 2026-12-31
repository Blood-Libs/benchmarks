# 53-uri-template Benchmark Workload (RFC 6570 Levels 1–4 Parse + Expand)

## Libraries Compared
- **Blood:** `uri_template` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `uri_template.Vars.from_json` + `uri_template.expand_into` (direct expansion into reusable `std.bytes.Bytes` sink, 256-byte LUT percent-encoder).
- **Rust:** `iri-string` `0.7.17` (`MIT OR Apache-2.0`, `default-features = false, features = ["alloc"]`, 0 runtime deps) + `serde_json` `1` (`MIT OR Apache-2.0`) — `UriTemplateStr::new` + `expand::<UriSpec, _>(&SimpleContext)` streaming directly into a reusable `String` buffer via `core::fmt::Write`.
  - *Crate selection note:* `uritemplate 0.1.2` on crates.io is `BSD-3-Clause` (not MIT/Apache-2.0) and depends on legacy `regex ^0.1.69` (2016). `iri-string 0.7.17` is actively maintained, dual-licensed `MIT OR Apache-2.0`, `no_std + alloc` with 0 required dependencies, implements full RFC 6570 Levels 1–4 + Errata 6937, preserves `Value::Assoc(Vec<(String, String)>)` entry order, and compiles cleanly to freestanding `wasm32-unknown-unknown`.

## Fixture (`fixture.bin`)
1 deterministic `\0`-delimited UTF-8 payload (**1,833 bytes**, SHA-256 `b834caefa09f1ea82e865f48630b3910efa93de966ebe656ad9299f67ecba678`):
- **Segment 0 (407 bytes JSON):** 18 RFC 6570 variables covering every value class:
  - ASCII scalars (`var`, `who`, `base`, `path`, `hello`, `half`), integers (`x: 1024`, `y: 768`), pre-encoded `%XX` scalar (`encoded: "100%20ok%2Fyes"`), multibyte UTF-8 scalars (`word: "drücken"`, `city: "São Paulo"`), defined empty string (`empty: ""`), explicit undefined (`undef: null`).
  - Lists (`dom`, `list`, `empty_list: []`).
  - Associative arrays with strictly ASCII-lexicographically sorted keys (`keys: {"comma": ",", "dot": ".", "semi": ";"}` and `params: {"color": "blue", "lang": "pt-BR", "region": "sa-east-1"}`).
- **Segments 1..60 (60 RFC 6570 Level 1–4 templates, expanding to 2,366 ASCII bytes total):**
  - All 8 RFC 6570 operators: `{var}`, `{+var}`, `{#var}`, `{.var}`, `{/var}`, `{;var}`, `{?var}`, `{&var}`.
  - Prefix modifiers `:N` on both ASCII and multibyte UTF-8 values (`{var:3}`, `{var:30}`, `{word:3}`, `{city:4}`, `{+path:6}`, `{#path:8}`).
  - Explode modifiers `*` and non-exploded forms on lists and associative arrays across every operator.
  - Undefined, missing, empty-list, and empty-string `ifemp` edge cases, plus `%XX` preservation in `{+encoded}` / `{#encoded}` and 6 realistic multi-expression API/CDN/OAuth URLs.

## Parity & Correctness Guarantees
- **Sorted associative keys:** Every JSON object variable in `fixture.bin` has keys in strict ASCII lexicographical order so Blood `Vars.from_json` (JSON insertion order) and Rust `serde_json::Map` (`BTreeMap` order) produce identical `Assoc` sequences without requiring `preserve_order`.
- **Pure ASCII literals & unambiguous prefixes:** All template literals are pure ASCII (multibyte UTF-8 lives in variable values and expands to uppercase `%XX` under both Blood and `iri-string`'s `UriSpec`), non-empty lists/assocs contain only non-empty entries, and `:N` prefixes are never combined with pre-encoded `%XX` strings inside `{+...}`/`{#...}` — guaranteeing **100% byte-for-byte RFC 6570 parity** across all 60 templates.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Reject empty input or missing `\0` delimiter. Parse segment 0 as the JSON variable map (`Vars.from_json` vs `serde_json::from_str` -> `SimpleContext`).
2. For each subsequent non-empty `\0`-delimited UTF-8 template:
   - Parse and expand against the variable context into a reusable output buffer (`uri_template.expand_into` vs `UriTemplateStr::new` + `expand::<UriSpec, _>` + `write!`).
   - Fold `mix(h, uri.len())` followed by every expanded ASCII byte into `h`.
   - Increment `tmpl_count`.
3. Reject if `tmpl_count == 0`, then return `mix(h, tmpl_count)`.
   - Verified reference checksum on `fixture.bin` (Blood VM & independent RFC 6570 oracle): **`0xfe9c776f9a0fc69d`** (`18346670303210358429`).

## WASM32 Compatibility
Both Blood `uri_template` (`caps: []`, `0 unsafe`, 0 external deps) and Rust `iri-string` (`default-features = false, features = ["alloc"]`, 0 deps) + `serde_json` compile cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
