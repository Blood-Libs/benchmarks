# 310-urlpattern Benchmark Workload (WHATWG URLPattern Compilation, `test()` Routing Matrix & `exec()` Group Extraction)

## Libraries Compared
- **Blood:** `urlpattern` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  pure Blood WHATWG URLPattern parser, 4-tier structured component compiler
  (`Literal`, `SingleCapture`, zero-alloc multi-segment `SegmentChain`, and
  linear-time Thompson NFA / PikeVM `FullNfa`), self-contained WHATWG URL parser
  with Punycode/IDNA & RFC 5952 IPv6 canonicalization, zero-alloc `test_parsed`,
  and `exec_parsed` returning `Option<UrlPatternResult>`.
- **Rust:** `urlpattern` `0.6.0` (`denoland/rust-urlpattern`, `MIT`, 61.3M+ downloads,
  `default-features = false`) + `url` `2.5.9` — `quirks::process_construct_pattern_input`,
  `<UrlPattern>::parse`, `Url::parse`, `UrlPattern::test`, and `UrlPattern::exec`.

## Fixture (`fixture.bin`)
Deterministic compact `"UPT1"` binary bundle (**23,508 bytes / 22.96 KiB**, SHA-256
`9fc27a51757d073c63dc50e84500785bc24377552dadb84ef1b5da522c19b805`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (24 bytes):** `"UPT1"` magic, `num_rules = 30` (u32 LE), `num_urls = 400`
  (u32 LE), `expected_matches = 261` (u32 LE), `expected_exec_groups = 1,663` (u32 LE),
  `reserved = 0` (u32 LE).
- **30 realistic HTTP router / CDN / Cloudflare Workers URLPattern rules** (every rule
  matches 2–14 URLs in the corpus; zero dead rules):
  - Wildcard subdomains & multi-tenant hostnames (`https://*.example.com/...`, `https://:tenant.:region.api.example.com/...`, `https://*.edge.example.com/edge/*`).
  - REST API routes with named parameters & optional trailing segments (`/api/:v/orgs/:org/repos/:repo/:tab?`, `/graphql/:op?`, `/u/:username([a-zA-Z0-9_-]+)/:section?`).
  - Static CDN assets with greedy `*` and extension alternation (`/assets/*.:ext(js|css|png|svg)`).
  - Numeric IDs, bounded quantifiers, grouped version segments, hex digests, and scoped packages (`/orders/:id(\d+)/items/:item`, `/:year(\d{4})/:month(\d{2})/:day(\d{2})/:slug([a-z0-9-]+)`, `/v{:major(\d+)}.{:minor(\d+)}/:entity`, `/img/:hash([0-9a-f]{8,16})/:size(thumb|medium|large).:fmt(webp|png|jpg)`, `/@:scope/:pkg/v/:ver([0-9]+\.[0-9]+\.[0-9]+)`).
  - Multi-segment `+` and `*` modifiers (`/:owner/:repo/blob/:branch/:filepath+`, `/pages/:slug*`).
  - Query & hash patterns (`*\\?page=:page#section-*`, `/find?q=:term&page=:page(\d+)#hit-:idx(\d+)`).
  - Relative constructor patterns with `base_url` inheritance (both directory-relative `reports/:year(\d{4})/:slug` and root-anchored `/webhooks/:provider(stripe|github|slack)/events/:event`).
  - Default port elision (`https:443`, `wss:443`, `http:80`), explicit ports (`:8080`, `:9000`, `:8081`), protocol alternation `(http|https)://...`, IDN Punycode (`https://café.example.com/...`), IPv6 hostnames (`http://[\:\:1]:8081/...`), and 3 `ignore_case: true` literal routes.
- **400 realistic HTTP/HTTPS/WS/WSS URLs** mixing targeted hits, near-misses (wrong port,
  extra segment, non-numeric ID, wrong extension, non-hex token), case variants, default
  ports, IDN Punycode, uncompressed IPv6, and unrouted noise traffic.

## Workload & Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_PRIME = 0x0100000001b3`, `FNV_OFFSET = 0xcbf29ce484222325`,
`REJECTED = 0xdeadbeefdeadbeef`, `mix(h, v) = (h ^ v).wrapping_mul(FNV_PRIME)`,
`fold_bytes(h, b)` byte-by-byte FNV-1a.

In each `one_call(fixture.bin)`:
1. **Phase 1 (Parse & Compile 30 `UrlPattern` rules):**
   - Compile each rule with its `base_url` and `ignore_case` option.
   - Fold all 8 canonical `pattern_string`s (each followed by `0xFF`) and `has_regexp_groups()` (`1` or `0`).
2. **URL Parsing (400 URLs):**
   - Parse all 400 URL strings once into `Vec<ParsedUrl>` (Blood) / `Vec<url::Url>` (Rust).
3. **Phase 2 & 3 (`12,000` `test()` evaluations + `261` `exec()` extractions):**
   - For each `(ri, ui)` in row-major order (`30 × 400`):
     - If `test()` returns `true`:
       - `total_matches += 1`, `h = mix(h, (1 << 32) | (ri << 16) | ui)`.
       - Call `exec()` and for each of the 8 components in canonical order
         (`[protocol, username, password, hostname, port, pathname, search, hash]`):
         - Fold `component.input` bytes + `0xFE`.
         - For each `name` in `pattern.<comp>.group_name_list` (deterministic declaration order):
           - `total_exec_groups += 1`.
           - If `Some(val)`: `mix(h, 1)`, fold `val` bytes, `mix(h, 0xFD)`.
           - If `None` (unmatched optional group): `mix(h, 2)`.
     - Else: `h = mix(h, 0)`.
4. **Verification & Finalization:**
   - Assert `total_matches == expected_matches` (`261`) and `total_exec_groups == expected_exec_groups` (`1,663`).
   - Fold `h = mix(mix(h, total_matches), total_exec_groups)`.
   - Return `h ^ 1` if `h == REJECTED`, else `h`.

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
23,508-byte `fixture.bin`) and the independent Node.js WHATWG `URL` + `RegExp` oracle:
- Hex: `0xc8416dae44847318`
- Dec: `14429935276313047832`

## Notes on `ignore_case` & WASM32 Compatibility (`0` Host Imports)
- **Upstream `ignore_case` note:** In `urlpattern 0.6.0`'s `regex::Regex` backend,
  `ignore_case: true` is applied in `InnerMatcher::Literal` (while `regex::Regex::parse`
  ignores the `_flags` parameter). All 3 `ignore_case: true` rules in `fixture.bin` use
  pure literal `pathname`/`search`/`hash` components so Rust `urlpattern 0.6.0`, Blood
  `urlpattern`, and the WHATWG JS oracle match identically.
- **Blood `urlpattern`:** `caps: []`, `0 unsafe`, `0` external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `urlpattern 0.6.0` + `url 2.5.9`:** all runtime dependencies (`regex`, `url`,
  `idna`, `icu_properties`, `icu_normalizer`, `percent-encoding`, `serde`) are pure Rust
  with no `getrandom`/FS/threads — compiles freestanding on `wasm32-unknown-unknown` with
  **0 host imports**.
