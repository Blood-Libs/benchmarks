# 256-logfmt-kv Benchmark Workload (Multi-Line `logfmt` Structured Log Stream Parsing & Unescaping)

## Libraries Compared
- **Blood:** `logfmt_kv` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  validates UTF-8 once via SIMD `std.bytes.is_valid_utf8`, iterates all 1,500 lines via
  `LogfmtLineIter` (SIMD `std.bytes.find_byte`), parses all 18,500 pairs via
  `LogfmtPairIter.next_strict` (SIMD `std.bytes.find_stop_nibble`), decodes escaped quoted
  values in a single pass via `UnescapeIter` / `next_unescaped_segment`, and folds every
  logical `(key, Option<decoded_val>)` pair into FNV-1a 64-bit with **0 heap allocations**
  across the entire 302,275-byte corpus (proven under `@budget(max_heap_allocs: 0)` in the
  Blood BIR VM).
- **Rust:** `logfmt` `0.0.2` (crates.io, MIT License, 455K+ downloads, Author: Brandur
  `<brandur@mutelight.org>`, tarball SHA-256
  `879777f0cc6f3646a044de60e4ab98c75617e3f9580f7a2032e6ad7ea0cd3054`, VCS SHA-1
  `ead34a7b07df3cd9fc356c2a63b370d2bdce82d2`, zero runtime dependencies) — validates UTF-8
  via `std::str::from_utf8(data)`, iterates all 1,500 non-empty lines via `text.lines()`,
  parses each line via `logfmt::parse(line) -> Vec<logfmt::Pair>`, and folds the exact same
  `(key, Option<val>)` pairs into FNV-1a 64-bit.

## Fixture (`fixture.bin`)
Deterministic multi-line UTF-8 `logfmt` log stream (**302,275 bytes / 295.19 KiB**,
SHA-256 `99e7065f35db7e6f887a07012aa3a38aac639ea6e64fea2bd81ddc2969e83073`, verified 2×
identical via `gen_fixture.mjs` with a fixed-seed Mulberry32 PRNG):

- **`1,500` non-empty lines** (`18,500` total pairs: `2,500` bare boolean flags, `1,000`
  explicit empty values across `err=""` and `err=`, `79,750` key bytes, `170,858` decoded
  value bytes), spanning 6 realistic production profiles:
  - Profile 0 (`250` lines): Heroku Router / API Gateway (`ts`, `level`, `svc`, `trace`,
    `method`, quoted `path` with `=` query params, `status`, float `ms`, `bytes`, bare flags
    `retryable cached`, escaped `msg="req \"ok\" via \\gw\\ node"`, trailing `err=""` / `err=`).
  - Profile 1 (`250` lines): Kubernetes / Envoy / Caddy ingress (`host` using RFC 2606
    `.example` domains, quoted `path`, `status`, 3-decimal `ms`, `up`, flag `rate_limited`,
    escaped `msg`, UTF-8 `user="José Müller"` / `"Renée São-Paulo"` / `"Łukasz Kowalski"`).
  - Profile 2 (`250` lines): Prometheus / Grafana Loki / Go `slog` ingester (`chunk`,
    `samples`, `bytes`, flags `flushed compactor_ok`, escaped `query="{app=\"shop\",env=\"prod\"}"`,
    `ms`, escaped `msg`, trailing `err=""` / `err=`).
  - Profile 3 (`250` lines): Auth / DB error events (`trace`, `uid`, `zone`, `try`,
    `backoff_ms`, flag `timeout`, escaped backslash path `msg="key \"bad\": \\etc\\pub.pem"`,
    `code`, `tag`, `err=""`).
  - Profile 4 (`250` lines): Billing / Worker jobs (`queue`, `job`, `items`, decimal `usd`,
    flags `idempotent dry_run`, UTF-8 `user`, escaped `note`, `zone`).
  - Profile 5 (`250` lines): Edge CDN metrics with multiple spaces between fields, mixed
    LF and CRLF (`\r\n` on every 9th line across all profiles), UTF-8 key `ƒ=2h3s` and
    quoted literal tab `r="esc\t"` (matching `logfmt 0.0.2`'s test suite), flags
    `gzip tls13`, escaped `msg`, and trailing `err=""` / `err=`.
- Uses RFC 2606 `.example` domains exclusively.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Reject empty buffers (`data.len() == 0`) or invalid UTF-8 (`REJECTED`).
2. Split into lines matching Rust `str::lines()` (split on `\n`, strip optional single
   preceding `\r`), skipping empty lines.
3. For each non-empty line:
   - For each parsed pair `(key, opt_val)` in order:
     - `h = mix(h, key.len())`
     - `h = fold_bytes(h, key_bytes)`
     - If `Some(val)`:
       - `h = mix(h, 1)`
       - `h = fold_bytes(h, decoded_val_bytes)`
       - `h = mix(h, decoded_val_bytes.len())`
     - If `None` (bare flag):
       - `h = mix(h, 0)`
   - `h = mix(h, line_pair_count)`
4. After all lines (rejecting if `line_count == 0`):
   - `h = mix(h, line_count)` (`1500`)
   - `h = mix(h, total_pair_count)` (`18500`)
   - If `h == REJECTED`, return `h ^ 1`, else `h`.

Verified bit-exact across:
1. Literal Rust `logfmt 0.0.2` JS oracle in `gen_fixture.mjs`
2. Independent standard `go-logfmt` JS oracle in `gen_fixture.mjs`
3. Full 302,275-byte `fixture.bin` execution of `bench_kernel.one_call` in the Blood BIR
   VM under `@budget(max_heap_allocs: 0)`

- **Hex:** `0x60561f6494eec84f`
- **Dec:** `6941770392494065743`

## Rust Features & WASM32 Compatibility (`0` Host Imports)
- **Blood `logfmt_kv`:** `caps: []`, `0 unsafe`, `0` external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `logfmt 0.0.2`:**
  - `logfmt = { version = "0.0.2", default-features = false }`
  - `logfmt 0.0.2` has **zero external dependencies** in `Cargo.toml` (only Rust `std`
    in-memory `Vec`/`String`/`Option`/`str::chars`), zero `unsafe`, and zero OS/FS/clock/RNG
    calls.
  - Compiles freestanding to `wasm32-unknown-unknown` with **0 host imports** under
    `lto = "fat"`.
  - Note on `logfmt 0.0.2` edge cases: empty values (`err=""`, `err=`) are placed at line
    end and quoted `\\` escapes precede non-quote bytes so that `logfmt 0.0.2`'s state
    machine and standard `go-logfmt` / strict `logfmt_kv` agree bit-for-bit on every single
    pair without any workaround in either benchmark kernel.
