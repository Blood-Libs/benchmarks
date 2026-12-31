# 273-woothee-ua Benchmark Workload (Woothee User-Agent Classification)

## Libraries Compared
- **Blood:** `woothee_ua` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  reads all 2,000 length-prefixed User-Agent strings from the `"WTH1"` binary
  bundle, validates UTF-8 via SIMD `std.bytes.is_valid_utf8`, runs
  `woothee_ua.is_crawler(ua)` and `parser.parse_view(ua)` (backed by a
  single-pass `u8x32`/`u8x16` SIMD 2-byte Teddy prefilter + 39 hand-written
  `[u8]` scanners + zero-`HashMap` enum dataset tables), and folds every
  `(some/none, name, category, os, version, os_version, vendor, is_crawler)`
  outcome into FNV-1a 64-bit with **0 heap allocations** across the entire
  215,496-byte corpus (proven under `@budget(max_heap_allocs: 0)` in the Blood
  BIR VM, including macOS/iOS `'_'` -> `'.'` OS version normalization).
- **Rust:** `woothee` `0.13.0` (crates.io, Apache-2.0 License, 16.9M+ downloads,
  Author: Hideo Hattori, tarball SHA-256
  `896174c6a4779d4d7d4523dd27aef7d46609eda2497e370f6c998325c6bf6971`, VCS SHA-1
  `2c839f5e75cd4130e5d60c0677c3e7b692e7be56`, runtime dependencies
  `lazy_static 1.3+` and `regex 1`) — reads the exact same 2,000 entries,
  validates UTF-8 via `std::str::from_utf8`, calls `woothee::is_crawler(ua)`
  and `woothee::parser::Parser::new().parse(ua)`, and folds the exact same
  `(some/none, name, category, os, version, os_version, vendor, is_crawler)`
  outcomes into FNV-1a 64-bit.

## Fixture (`fixture.bin`)
Deterministic `"WTH1"` binary bundle (**215,496 bytes / 210.45 KiB**, SHA-256
`c239f9c93bb116c1861695ec5d5806d3705328fa79bfd98c66dd8278fffd48d7`, verified 2×
identical via `gen_fixture.mjs` with a fixed-seed Mulberry32 PRNG):

- **Header:** 4-byte magic `"WTH1"` + `u32 LE` record count (`2,000`).
- **Records (`2,000` total — `1,957` `Some`, `43` `None`, `153` `is_crawler == true`):**
  - `pc`: `1,184` (Chrome/Windows 10/8.1/7, Chrome/macOS, Chrome/Linux,
    Chrome/ChromeOS, Edge/Windows 10, Safari/macOS, Firefox/Windows/Linux/FreeBSD,
    Opera OPR & Presto, Vivaldi, Yandex Browser, IE11 & MSIE 8/10)
  - `smartphone`: `499` (Chrome/Android, SamsungBrowser/Android, WebView Android,
    Safari/iPhone, Safari/iPad, CriOS, FxiOS, GSA, iOS WebView)
  - `crawler`: `174` (Googlebot, Googlebot Mobile, AdsBot-Google, Bingbot,
    msnbot, Baiduspider, Yahoo! Slurp, Naver Yeti, AhrefsBot, YandexBot,
    Applebot, FacebookExternalHit, Twitterbot, FeedBurner, Apple-PubSub,
    Hatena, Mixi, livedoor FeedFetcher)
  - `appliance`: `43` (PlayStation 4, PlayStation 3, PlayStation Vita,
    Nintendo Wii U, Nintendo 3DS, Xbox One)
  - `misc`: `34` (`curl`, `Wget`, `Python-urllib`, `Apache-HttpClient`, `Ruby`)
  - `mobilephone`: `14` (docomo, au/KDDI)
  - `UNKNOWN` (blank `""` / `"-"`): `9`
  - `None` (unclassified / short / `Go-http-client` / `python-requests`): `43`

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`, `mix(h, v) = (h ^ v) * FNV_PRIME` (wrapping
`u64`), `fold_str(h, s) = fold_bytes(mix(h, s.len()), s)`.

1. Validate `"WTH1"` magic, `count > 0`, exact `u16 LE` record framing, valid
   UTF-8 on every User-Agent slice, and zero trailing bytes (returning
   `REJECTED` on any container error).
2. Starting from `h = FNV_OFFSET`, for each of the `2,000` User-Agents `ua`:
   - `crawl = if is_crawler(ua) { crawler_count += 1; 1 } else { 0 }`
   - On `Some(r)`:
     - `some_count += 1`
     - `h = mix(h, 1)`
     - `h = fold_str(h, r.name)`
     - `h = fold_str(h, r.category)`
     - `h = fold_str(h, r.os)`
     - `h = fold_str(h, r.version)`
     - `h = fold_str(h, r.os_version)`
     - `h = fold_str(h, r.vendor)`
   - On `None`:
     - `none_count += 1`
     - `h = mix(h, 0)`
   - `h = mix(h, crawl)`
3. After all records:
   - `h = mix(h, count)` (`2000`)
   - `h = mix(h, some_count)` (`1957`)
   - `h = mix(h, none_count)` (`43`)
   - `h = mix(h, crawler_count)` (`153`)
   - If `h == REJECTED`, return `h ^ 1`, else `h`.

Verified bit-exact across:
1. Literal `woothee 0.13.0` JS oracle in `gen_fixture.mjs`
2. Full 215,496-byte `fixture.bin` execution of `bench_kernel.one_call` in the
   Blood BIR VM under `@budget(max_heap_allocs: 0)`

- **Hex:** `0x35b258c5b568e459`
- **Dec:** `3869252636040029273`

## Rust Features & WASM32 Compatibility (`0` Host Imports)
- **Blood `woothee_ua`:** `caps: []`, `0 unsafe`, `0` external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host
  imports**.
- **Rust `woothee 0.13.0`:**
  - `woothee = { version = "0.13.0", default-features = false }`
  - `Cargo.toml` defines `default = []` and a single optional build feature
    `generate` (disabled by default; `build.rs` compiles to an empty
    `fn main() {}` when `generate` is off).
  - Runtime dependencies are pure-Rust `lazy_static = "1.3.0"` and
    `regex = "1"` (`regex-automata`, `regex-syntax`, `aho-corasick`, `memchr`).
  - `woothee` uses `std::sync::Once` (via `lazy_static`) and `regex`'s internal
    `Pool`, both of which lower to single-threaded in-memory state on
    `wasm32-unknown-unknown` with **0 OS/FS/clock/RNG syscalls**, compiling
    freestanding to `wasm32-unknown-unknown` with **0 host imports** under
    `lto = "fat"`.
