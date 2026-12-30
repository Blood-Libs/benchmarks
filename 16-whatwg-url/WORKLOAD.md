# Workload — `16-whatwg-url` (`whatwg_url` Blood vs `servo/rust-url` `url` 2.x)

## What It Measures
Deterministic, real-world WHATWG URL parsing, IDNA/Punycode host canonicalization, IPv4/IPv6 normalization, relative resolution (`join`), `application/x-www-form-urlencoded` query decoding (`query_pairs`), and component mutation (`set_path`, `set_fragment`):

1. **Section 1 (1,500 absolute URLs):**
   - Mix of HTTP/HTTPS ASCII URLs (auth, default/explicit ports, dot segments, percent-encoded paths/queries/fragments), Unicode/IDNA domains (`café.example`, `bücher.example`, `münchen.example`, `faß.example`, etc.), IPv4 (decimal + octal/hex shorthand), IPv6 (compressed + embedded IPv4), `ws://`, `ftp://`, `mailto:`, and `data:`.
   - Parses each URL (`Url.parse` / `Url::parse`) and folds `as_str()`, `scheme()`, `host_str()`, `port_or_known_default()`, `path()`, `query()`, and `fragment()` into FNV-1a.
2. **Section 2 (800 relative resolution + query decoding + mutation pairs):**
   - Parses `base`, resolves `rel` via `base.join(rel)`, iterates all decoded `(key, value)` pairs from `query_pairs()`, calls `set_fragment(None)` and `set_path("/bench/updated")`, and folds every decoded pair plus the final mutated `as_str()` into FNV-1a.

## Checksum Parity
Both Blood and Rust use identical 64-bit FNV-1a (`P = 0x0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`) over the exact same UTF-8 bytes and port numbers.

## Freestanding WASM32 Notes
Both Blood (`whatwg_url`, `caps: []`, `0 unsafe`) and Rust (`url` with `default-features = false`, `idna/compiled_data`) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
