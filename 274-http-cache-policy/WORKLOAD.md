# 274-http-cache-policy Benchmark Workload (RFC 9111 / RFC 7234 HTTP Cache Policy Engine)

## Libraries Compared
- **Blood:** `http_cache_policy` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external
  dependencies) — reads all `500` RFC 9111 HTTP caching scenarios from the
  `"HCP1"` binary bundle using zero-copy span views (`PolicyView.new_options`,
  `before_request_decision`, `response_headers_into`,
  `revalidation_headers_into`, `after_response_into`) with reusable stack
  scratch buffers, divisionless Gregorian HTTP-date parsing/formatting, and
  bitflag `Cache-Control` parsing, folding every decision, TTL/age/staleness
  metric, filtered header, revalidation validator, and `304 Not Modified` merge
  into FNV-1a 64-bit with **0 heap allocations** across the entire 179,217-byte
  corpus (proven under `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `http-cache-semantics` `3.0.0` (crates.io, BSD-2-Clause License,
  `7.25M+` downloads, Author: Kornel Lesiński, tarball SHA-256
  `0603b99309a1e404c2c0945650c0f775b50bb72ac90ae570cb93f9ff05d9efe7`, VCS SHA-1
  `b2141373103994ac3d6cc215d780b377b8e24be3`, `default-features = false` ->
  `http 1.4.0` + `time 0.3.46`) — reads the exact same `500` scenarios into
  `http::Request<()>` / `http::Response<()>`, invokes
  `CachePolicy::new_options`, `is_storable`, `age`, `time_to_live`, `is_stale`,
  `before_request`, and `after_response`, and folds the exact same deterministic
  outcomes and headers into FNV-1a 64-bit.

## Fixture (`fixture.bin`)
Deterministic `"HCP1"` binary bundle (**179,217 bytes / 175.02 KiB**, SHA-256
`d646d5c0305ef585af95ea45f259496a150ea5a74fc548968c3749507f58a1c8`, verified 2×
identical via `gen_fixture.mjs` with fixed-seed Mulberry32 PRNG `0x274ca11e`):

- **Header (8 bytes):** 4-byte magic `"HCP1"` + `u32 LE` scenario count (`500`).
- **Scenario Record Layout:**
  - `opts_flags: u8` (bit 0 = `shared`, bit 1 = `ignore_cargo_cult`, bit 2 = `has_reval`)
  - `heuristic_code: u8` (`0 => 0.1f32`, `1 => 0.25f32`, `2 => 0.0f32`, `3 => 0.05f32`)
  - `imm_ttl_hours: u16 LE` (`immutable_min_time_to_live = hours * 3600` seconds)
  - `response_time: u64 LE`, `now: u64 LE`, `reval_time: u64 LE` (Unix seconds)
  - `req1` (`method: u8`, `uri_len: u16 LE`, `uri`, `hdr_count: u8`, `(name_len: u8, val_len: u16 LE, name, val)*`)
  - `res1` (`status: u16 LE`, `hdr_count: u8`, headers)
  - `req2` (`method: u8`, `uri_len: u16 LE`, `uri`, `hdr_count: u8`, headers)
  - Optional `res2` (`status: u16 LE`, `hdr_count: u8`, headers) when `has_reval == 1`.
- **Scenario Mix (`500` total — `154` Fresh hits, `346` Stale misses, `113` full `after_response` revalidations [`84` `NotModified`, `29` `Modified`]):**
  - 10 canonical RFC 9111 / `http-cache-semantics 3.0.0` edge cases (`s-maxage` + `Connection` hop-by-hop + `Warning` 1xx stripping, `Last-Modified` heuristic > 24h `Warning: 113`, PHP `ignore_cargo_cult`, `304 Not Modified` excluding `Content-Length`/`Content-Encoding`, `HEAD` revalidating `GET`, duplicate conflicting `max-age` raising `must-revalidate`, `If-Match` stripping weak validators, private browser cache with `Authorization` + `Set-Cookie`, shared `Set-Cookie`, `Vary: *`).
  - Profile A (~26%): Shared CDN fresh hits & stale misses (`s-maxage`, `max-age`, `immutable`, `Age`, `Vary` single/multi, hop-by-hop & `Warning` filtering).
  - Profile B (~16%): Private browser caches (`shared: false`, `private`, `Authorization`, `Set-Cookie`, `s-maxage`/`proxy-revalidate` ignored).
  - Profile C (~16%): `Expires`, clock-skewed `Date`, `Expires: 0`, `Last-Modified` heuristics (`0.1`, `0.25`, `0.0`, `0.05`), `Warning: 113`, `immutable` custom TTLs.
  - Profile D (~12%): Incoming request constraints (`max-age`, `min-fresh`, `max-stale`, `must-revalidate`, `no-cache`, `Pragma: no-cache`, URI/Host mismatches, `HEAD` probes, `ignore_cargo_cult`).
  - Profile E (~8%): Non-storable responses (`no-store`, shared `private`, shared `Authorization`, `206`/`302`/`401`/`403`/`500`/`503`, `POST`/`PUT`/`DELETE`).
  - Profile F (~22%): Full `after_response` revalidation round-trips (`304 Not Modified` strong ETag, weak-to-strong ETag, `Last-Modified`, validatorless 304, excluded body header preservation, ETag mismatch `Modified`, `200 OK` full replacement `Modified`, `Accept-Ranges` / `If-Range` / `If-None-Match` revalidation guards).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`, `mix(h, v) = (h ^ v) * FNV_PRIME` (wrapping `u64`).

1. Validate `"HCP1"` magic, `count > 0`, exact record framing, valid method/heuristic/status codes, and zero trailing bytes (returning `REJECTED` on any container error).
2. Starting from `h = FNV_OFFSET`, for each of the `500` scenarios:
   - Fold `is_storable` (`0`/`1`), `age(now)`, `time_to_live(now)`, `is_stale(now)` (`0`/`1`).
   - Run `before_request(req2, now)`:
     - On `Fresh`: increment `fresh_count`, fold `0x11`, `status`, and deterministically fold response headers `age`, `date[0..25]` (identical 25-byte prefix shared by RFC 9110 IMF-fixdate and `time::Rfc2822`), all `warning` values in order, `etag`, `vary`, `x-keep`, and a 5-bit hop-by-hop presence mask (`connection`, `keep-alive`, `te`, `transfer-encoding`, `x-hop`).
     - On `Stale`: increment `stale_count`, fold `0x22` (`matches=true`) or `0x20` (`matches=false`), and deterministically fold request headers `if-none-match`, `if-modified-since`, presence bits for `if-range`/`connection`/`keep-alive`/`x-hop`, and `x-client`.
   - When `has_reval == 1`, run `after_response(req2, res2, reval_time)`:
     - Increment `reval_not_mod` (fold `0x31`) or `reval_mod` (fold `0x30`), fold resulting `status`, `new_policy.is_storable`, `age(reval_time + 15)`, `time_to_live(reval_time + 15)`, `is_stale(reval_time + 15)`, and response headers `age`, `date[0..25]`, `etag`, `content-length`, `content-encoding`, `x-version`, and all `warning` values.
3. After all scenarios, fold `count` (`500`), `fresh_count` (`154`), `stale_count` (`346`), `reval_not_mod` (`84`), and `reval_mod` (`29`). If `h == REJECTED`, return `h ^ 1`.

Verified bit-exact across:
1. Literal `http-cache-semantics 3.0.0` JS oracle in `gen_fixture.mjs`
2. Full 179,217-byte `fixture.bin` execution of `bench_kernel.one_call` in the Blood BIR VM under `@budget(max_heap_allocs: 0)`

- **Hex:** `0x97e8c42e6400d0ba`
- **Dec:** `10946214597849305274`

## Rust Features & WASM32 Compatibility (`0` Host Imports)
- **Blood `http_cache_policy`:** `caps: []`, `0 unsafe`, `0` external dependencies — compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `http-cache-semantics 3.0.0`:**
  - `http-cache-semantics = { version = "=3.0.0", default-features = false }` + `http = "1.4.0"`.
  - Disabling default features removes `serde` and `http-serde`, leaving only `http 1.4.0` (`bytes`, `itoa`) and `time 0.3.46` (`deranged`, `itoa`, `num-conv`, `powerfmt`, `time-core`, `time-macros`).
  - Calling `CachePolicy::new_options`, `before_request`, and `after_response` with `SystemTime::UNIX_EPOCH + Duration::from_secs(...)` never invokes `SystemTime::now()` (verified directly in `http-cache-semantics-3.0.0/src/lib.rs` and `time-0.3.46/src/interop/offsetdatetime_systemtime.rs`), so it compiles freestanding to `wasm32-unknown-unknown` with **0 host imports** under `lto = "fat"`.
