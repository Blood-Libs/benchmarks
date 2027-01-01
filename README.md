<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/hero-benchmarks-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./assets/hero-benchmarks-light.svg">
    <img alt="Blood-Libs / benchmarks: Blood v0.0.26 vs Rust 1.101" src="./assets/hero-benchmarks-light.svg" width="100%">
  </picture>
</p>

<p align="center">
  <a href="./results/results.json"><strong>Raw `results.json`</strong></a> ·
  <a href="./results/native-tests-all340.tsv">LLVM Test Ledger</a> ·
  <a href="#reproduce">Reproduce in Docker</a> ·
  <a href="https://github.com/Blood-Libs/.github/blob/main/CATALOG.md">Full Catalog (347)</a> ·
  <a href="https://github.com/Blood-Libs">Blood-Libs Org</a>
</p>

<!-- blood-libs:sponsor-badge:start -->
<p align="center"><a href="https://nerdofertas.com/"><img src="./assets/badges/sponsor-nerd-ofertas.svg" alt="sponsor: Nerd Ofertas"></a></p>
<!-- blood-libs:sponsor-badge:end -->

---

Reproducible, anti-cheat-verified **Native Linux x86_64** and **Freestanding `wasm32-unknown-unknown`** benchmark suite comparing all **340 benchmarked pure-Blood libraries** in [`Blood-Libs`](https://github.com/Blood-Libs) against their upstream Rust `1.101` crates.

## Summary (No Cherry-Picking)

| Metric | All 340 Libraries | Geometric Mean | Wave 1 `v0.2.0` (14 libs) |
|---|---|---|---|
| **Native LLVM Tests** | **340/340 repos · 12,050/12,050 pass** | 547.3s total | 0 failed, 0 refused |
| **Native x86_64 Speed** | **Blood 315/340** · Rust 25/340 | **Blood 2.52× faster** | **Blood 14/14** (2.03×; 2.44× vs `v0.1.0`) |
| **Freestanding WASM32 (0 imports)** | **Blood 340/340** · Rust 302/340 | 38 Rust crates fail freestanding | Requires `wasm-bindgen` / `getrandom` |
| **WASM32 Speed (Node v22 V8)** | **Blood 277/302** · Rust 25/302 | **Blood 2.41× faster** | **257/302** faster AND smaller |
| **WASM32 `Oz` gzip Size** | **Blood smaller 279/302** | **-60.1%** | Smallest: `2.2 KiB` (`spirv-wire`) |
| **Native ELF Binary Size** | **Blood smaller 336/340** | **-56.9%** | Up to `-91%` |
| **Native Peak RSS** | **Blood lower 330/340** | **-27.0%** | Up to `-93%` |
| **Cold Native Release Build** | **Blood faster 320/340** | **2.73× faster** | vs `cargo build --release` |

## Visual Distributions

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/chart-native-dist-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./assets/chart-native-dist-light.svg">
    <img alt="Native x86_64 speed distribution across 340 libraries" src="./assets/chart-native-dist-light.svg" width="100%">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/chart-wasm-quadrant-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./assets/chart-wasm-quadrant-light.svg">
    <img alt="WASM32 speed vs Oz gzipped size quadrant across 302 shared pairs" src="./assets/chart-wasm-quadrant-light.svg" width="100%">
  </picture>
</p>

## Wave 1 Optimization (`v0.1.0` to `v0.2.0`)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/chart-wave1-evolution-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./assets/chart-wave1-evolution-light.svg">
    <img alt="Wave 1 optimization v0.1.0 to v0.2.0 dumbbell chart" src="./assets/chart-wave1-evolution-light.svg" width="100%">
  </picture>
</p>

| Library | `v0.1.0` Native | `v0.2.0` Native | Native Gain | WASM Gain | vs Rust `1.101` |
|---|---:|---:|---:|---:|---|
| [`minijinja`](https://github.com/Blood-Libs/minijinja) | 3.422 ms | **0.188 ms** | **18.20×** | 25.21× | **Blood 2.17×** |
| [`jsonschema`](https://github.com/Blood-Libs/jsonschema) | 2.025 ms | **0.453 ms** | **4.47×** | 5.35× | **Blood 1.77×** |
| [`rrule`](https://github.com/Blood-Libs/rrule) | 2.334 ms | **0.527 ms** | **4.43×** | 4.60× | **Blood 3.60×** |
| [`mail-parser`](https://github.com/Blood-Libs/mail-parser) | 2.299 ms | **0.645 ms** | **3.57×** | 3.23× | **Blood 1.03×** |
| [`cel`](https://github.com/Blood-Libs/cel) | 4.333 ms | **1.666 ms** | **2.60×** | 2.82× | **Blood 3.49×** |
| [`geo-rstar`](https://github.com/Blood-Libs/geo-rstar) | 3.015 ms | **1.231 ms** | **2.45×** | 2.07× | **Blood 1.14×** |
| [`oxc-parser`](https://github.com/Blood-Libs/oxc-parser) | 1.709 ms | **0.902 ms** | **1.89×** | 2.00× | **Blood 1.26×** |
| [`tantivy`](https://github.com/Blood-Libs/tantivy) | 2.375 ms | **1.263 ms** | **1.88×** | 1.97× | **Blood 2.81×** |
| [`xml-encoding`](https://github.com/Blood-Libs/xml-encoding) | 1.784 ms | **1.097 ms** | **1.63×** | 1.92× | **Blood 1.17×** |
| [`sqlparser`](https://github.com/Blood-Libs/sqlparser) | 1.383 ms | **0.852 ms** | **1.62×** | 1.73× | **Blood 6.53×** |
| [`taffy`](https://github.com/Blood-Libs/taffy) | 0.431 ms | **0.274 ms** | **1.57×** | 1.76× | **Blood 1.18×** |
| [`web-feeds`](https://github.com/Blood-Libs/web-feeds) | 1.006 ms | **0.690 ms** | **1.46×** | 1.42× | **Blood 4.99×** |
| [`acp`](https://github.com/Blood-Libs/acp) | 1.063 ms | **0.867 ms** | **1.23×** | 1.18× | **Blood 1.81×** |
| [`xlsx`](https://github.com/Blood-Libs/xlsx) | 2.014 ms | **1.684 ms** | **1.20×** | 1.37× | **Blood 1.24×** |

## Where Blood Leads Most & Where Rust Still Wins

Publishing the full losing tail alongside the wins keeps the suite honest. Most Rust wins are SIMD-intrinsic cryptography (`aes-gcm-siv`, `blake2`, `chacha20poly1305`), tuned DSP (`rustfft`), or mature geometry/regex crates (`spade`, `grok-patterns`). Extreme Blood outliers (`phonenumber`, `eui48-mac`, `hocon`) stem from compilation/allocation overhead inside the upstream Rust crate on single-call fixtures (see caveats below).

### Top 10 Blood Native Speedups

| Library | Blood | Rust | Ratio | WASM `Oz` gz |
|---|---:|---:|---|---:|
| [`phonenumber`](https://github.com/Blood-Libs/phonenumber) | 0.541 ms | 933.717 ms | **Blood 1725.59×** | 71.8 KiB |
| [`eui48-mac`](https://github.com/Blood-Libs/eui48-mac) | 0.024 ms | 8.976 ms | **Blood 369.28×** | 3.7 KiB |
| [`hocon`](https://github.com/Blood-Libs/hocon) | 0.551 ms | 99.049 ms | **Blood 179.86×** | 73.4 KiB |
| [`qrcode`](https://github.com/Blood-Libs/qrcode) | 1.278 ms | 82.451 ms | **Blood 64.52×** | 18.3 KiB |
| [`prql`](https://github.com/Blood-Libs/prql) | 0.818 ms | 43.253 ms | **Blood 52.84×** | 147.2 KiB |
| [`editorconfig`](https://github.com/Blood-Libs/editorconfig) | 1.114 ms | 48.966 ms | **Blood 43.94×** | 11.0 KiB |
| [`casbin`](https://github.com/Blood-Libs/casbin) | 0.038 ms | 1.209 ms | **Blood 31.45×** | 283.9 KiB |
| [`kdl`](https://github.com/Blood-Libs/kdl) | 0.406 ms | 10.952 ms | **Blood 26.99×** | 57.7 KiB |
| [`alpm-pkg`](https://github.com/Blood-Libs/alpm-pkg) | 0.266 ms | 6.792 ms | **Blood 25.57×** | 12.8 KiB |
| [`mt940-swift`](https://github.com/Blood-Libs/mt940-swift) | 0.506 ms | 11.627 ms | **Blood 23.00×** | 12.5 KiB |

### All 25 Libraries Where Rust Leads Natively

| Library | Blood | Rust | Ratio | ELF Delta |
|---|---:|---:|---|---:|
| [`aes-gcm-siv`](https://github.com/Blood-Libs/aes-gcm-siv) | 2.411 ms | 0.515 ms | Rust 4.68× | -53% ELF |
| [`spade`](https://github.com/Blood-Libs/spade) | 1.671 ms | 0.749 ms | Rust 2.23× | -55% ELF |
| [`rustfft`](https://github.com/Blood-Libs/rustfft) | 4.383 ms | 1.971 ms | Rust 2.22× | -76% ELF |
| [`jmespath`](https://github.com/Blood-Libs/jmespath) | 0.295 ms | 0.139 ms | Rust 2.12× | +17% ELF |
| [`blake2`](https://github.com/Blood-Libs/blake2) | 4.947 ms | 2.417 ms | Rust 2.05× | -42% ELF |
| [`grok-patterns`](https://github.com/Blood-Libs/grok-patterns) | 5.015 ms | 2.485 ms | Rust 2.02× | -56% ELF |
| [`css-syntax`](https://github.com/Blood-Libs/css-syntax) | 1.035 ms | 0.536 ms | Rust 1.93× | -25% ELF |
| [`win-evtx`](https://github.com/Blood-Libs/win-evtx) | 0.665 ms | 0.358 ms | Rust 1.86× | -76% ELF |
| [`json-logic`](https://github.com/Blood-Libs/json-logic) | 0.578 ms | 0.370 ms | Rust 1.56× | -67% ELF |
| [`sevenz-archive`](https://github.com/Blood-Libs/sevenz-archive) | 4.866 ms | 3.683 ms | Rust 1.32× | -62% ELF |
| [`exr-hdr`](https://github.com/Blood-Libs/exr-hdr) | 0.669 ms | 0.558 ms | Rust 1.20× | -78% ELF |
| [`kurbo`](https://github.com/Blood-Libs/kurbo) | 0.871 ms | 0.765 ms | Rust 1.14× | -41% ELF |
| [`mqtt-stomp`](https://github.com/Blood-Libs/mqtt-stomp) | 0.123 ms | 0.108 ms | Rust 1.13× | -48% ELF |
| [`mcap-robotics`](https://github.com/Blood-Libs/mcap-robotics) | 0.273 ms | 0.247 ms | Rust 1.11× | -61% ELF |
| [`xxhash`](https://github.com/Blood-Libs/xxhash) | 0.561 ms | 0.528 ms | Rust 1.06× | -46% ELF |
| [`pcap-ether`](https://github.com/Blood-Libs/pcap-ether) | 0.042 ms | 0.039 ms | Rust 1.06× | -51% ELF |
| [`wasmi`](https://github.com/Blood-Libs/wasmi) | 0.309 ms | 0.292 ms | Rust 1.06× | -65% ELF |
| [`snowball-stemmer`](https://github.com/Blood-Libs/snowball-stemmer) | 3.911 ms | 3.722 ms | Rust 1.05× | -46% ELF |
| [`chacha20poly1305`](https://github.com/Blood-Libs/chacha20poly1305) | 4.074 ms | 3.881 ms | Rust 1.05× | -52% ELF |
| [`eth-rlp`](https://github.com/Blood-Libs/eth-rlp) | 0.544 ms | 0.528 ms | Rust 1.03× | -38% ELF |
| [`ptp-ieee1588`](https://github.com/Blood-Libs/ptp-ieee1588) | 0.072 ms | 0.071 ms | Rust 1.02× | -51% ELF |
| [`lzfse-lzss`](https://github.com/Blood-Libs/lzfse-lzss) | 0.692 ms | 0.681 ms | Rust 1.02× | -49% ELF |
| [`vpk-wad`](https://github.com/Blood-Libs/vpk-wad) | 0.199 ms | 0.197 ms | Rust 1.01× | -52% ELF |
| [`fast-float`](https://github.com/Blood-Libs/fast-float) | 1.721 ms | 1.702 ms | Rust 1.01× | -49% ELF |
| [`ntp-wire`](https://github.com/Blood-Libs/ntp-wire) | 0.098 ms | 0.097 ms | Rust 1.01× | -52% ELF |

## Hardware, Toolchains & Anti-Cheat Gates

- **Host:** AMD Ryzen 9 9950X3D (Ubuntu 24.04 x86_64 Docker container, 15 GiB RAM).
- **Toolchains:** `blood 0.0.26 (#9278c48e)` · `rustc 1.101.0 (4fe83d837)` · `clang 18.1.3` · `lld / wasm-ld 18.1.3` · `wasm-opt 108` · `Node.js v22.24.0 (V8)` · `gzip 1.12 (-9 -n)`.
- **Flags:** Blood compiles with `0 unsafe`, `caps: []`, default overflow traps enabled (`--release --opt 3 --lto thin` native; `--opt 3` / `--opt z` WASM). Rust uses `opt-level = 3`, `lto = "fat"`, `codegen-units = 1`, `panic = "abort"`, `strip = "symbols"`, and `+simd128 --stack-first -zstack-size=1048576` for WASM32.
- **Anti-cheat gates:** deterministic fixture SHA-256; exact FNV-1a 64-bit output parity (`Blood Native == Rust Native == Blood WASM == Rust WASM`); `imports.length === 0` and stripped `name` section on WASM; `5×` liveness scaling (`T(5·n)/T(n) ∈ [3.2, 7.0]`); 15 ABBA samples (native) and 21 ABBA samples (WASM).

## Selected Caveats

- **`tiktoken`:** `one_call` includes `CoreBPE` construction. Rust clones a backtracking `fancy-regex` 128× per `CoreBPE::new`; steady-state gaps narrow when reusing `CoreBPE`.
- **`tantivy`:** Ephemeral 400-doc in-RAM fixture where Rust Tantivy pays a 15 MB writer arena tuned for multi-GB persistent `mmap` indexes.
- **`sqlparser`:** Upstream `datafusion-sqlparser-rs` supports >15 dialects; Blood `sqlparser` focuses on PostgreSQL/ANSI/Generic/MySQL/SQLite.
- **`phonenumber` / `eui48-mac`:** Single-call harnesses expose heavy metadata/regex initialization in upstream Rust crates; Blood compiles compact static tables.

## Full Results Tables (340 Libraries)

For raw machine-readable data, see [`results/results.json`](./results/results.json) and [`results/native-tests-all340.tsv`](./results/native-tests-all340.tsv).

<details>
<summary><strong>Expand all 340 Native x86_64 results</strong></summary>

| # | Library | Ver | Blood ms | Rust ms | Faster | Blood RSS (KiB) | Rust RSS (KiB) | Blood ELF (KiB) | Rust ELF (KiB) | Δ ELF |
|---:|---|---|---:|---:|---|---:|---:|---:|---:|---:|
| 01 | [`minijinja`](https://github.com/Blood-Libs/minijinja) | `v0.2.0` | 0.188 | 0.407 | **Blood 2.17×** | 2468 | 3364 | 758.1 | 1256.4 | -40% |
| 02 | [`jsonschema`](https://github.com/Blood-Libs/jsonschema) | `v0.2.0` | 0.453 | 0.803 | **Blood 1.77×** | 3624 | 7632 | 1355.0 | 5870.7 | -77% |
| 03 | [`cel`](https://github.com/Blood-Libs/cel) | `v0.2.0` | 1.666 | 5.815 | **Blood 3.49×** | 2764 | 5060 | 1165.8 | 2919.2 | -60% |
| 04 | [`xlsx`](https://github.com/Blood-Libs/xlsx) | `v0.2.0` | 1.684 | 2.090 | **Blood 1.24×** | 3772 | 4880 | 894.0 | 2052.6 | -56% |
| 05 | [`mail-parser`](https://github.com/Blood-Libs/mail-parser) | `v0.2.4` | 0.645 | 0.664 | **Blood 1.03×** | 2404 | 2788 | 379.8 | 702.0 | -46% |
| 06 | [`web-feeds`](https://github.com/Blood-Libs/web-feeds) | `v0.2.0` | 0.690 | 3.444 | **Blood 4.99×** | 3440 | 6428 | 770.0 | 2883.9 | -73% |
| 07 | [`sqlparser`](https://github.com/Blood-Libs/sqlparser) | `v0.2.0` | 0.852 | 5.560 | **Blood 6.53×** | 2216 | 4588 | 379.1 | 2575.5 | -85% |
| 08 | [`taffy`](https://github.com/Blood-Libs/taffy) | `v0.2.0` | 0.274 | 0.323 | **Blood 1.18×** | 2424 | 2800 | 332.9 | 673.4 | -51% |
| 09 | [`rrule`](https://github.com/Blood-Libs/rrule) | `v0.2.0` | 0.527 | 1.900 | **Blood 3.60×** | 1884 | 5136 | 416.1 | 3285.4 | -87% |
| 10 | [`acp`](https://github.com/Blood-Libs/acp) | `v0.2.0` | 0.867 | 1.569 | **Blood 1.81×** | 3020 | 3300 | 1156.5 | 1434.4 | -19% |
| 11 | [`tantivy`](https://github.com/Blood-Libs/tantivy) | `v0.2.0` | 1.263 | 3.547 | **Blood 2.81×** | 4248 | 16112 | 801.3 | 4445.4 | -82% |
| 12 | [`oxc-parser`](https://github.com/Blood-Libs/oxc-parser) | `v0.2.1` | 0.902 | 1.141 | **Blood 1.26×** | 8328 | 4748 | 452.9 | 1285.9 | -65% |
| 13 | [`geo-rstar`](https://github.com/Blood-Libs/geo-rstar) | `v0.2.1` | 1.231 | 1.397 | **Blood 1.14×** | 2788 | 3276 | 201.1 | 344.9 | -42% |
| 14 | [`xml-encoding`](https://github.com/Blood-Libs/xml-encoding) | `v0.2.0` | 1.097 | 1.281 | **Blood 1.17×** | 3808 | 4220 | 456.6 | 533.0 | -14% |
| 15 | [`jaq`](https://github.com/Blood-Libs/jaq) | `v0.1.0` | 0.594 | 6.680 | **Blood 11.24×** | 4332 | 4704 | 1707.4 | 1235.2 | +38% |
| 16 | [`whatwg-url`](https://github.com/Blood-Libs/whatwg-url) | `v0.2.0` | 0.843 | 1.409 | **Blood 1.67×** | 1888 | 2396 | 276.9 | 525.8 | -47% |
| 17 | [`tiktoken`](https://github.com/Blood-Libs/tiktoken) | `v0.1.0` | 1.121 | 5.112 | **Blood 4.56×** | 2976 | 4796 | 679.8 | 1927.5 | -65% |
| 18 | [`graphql-parser`](https://github.com/Blood-Libs/graphql-parser) | `v0.1.0` | 0.814 | 2.470 | **Blood 3.03×** | 2124 | 2428 | 293.8 | 606.2 | -52% |
| 19 | [`hcl`](https://github.com/Blood-Libs/hcl) | `v0.1.0` | 0.705 | 1.504 | **Blood 2.13×** | 1936 | 2480 | 317.9 | 643.6 | -51% |
| 20 | [`qrcode`](https://github.com/Blood-Libs/qrcode) | `v0.2.0` | 1.278 | 82.451 | **Blood 64.52×** | 1712 | 2224 | 217.1 | 337.8 | -36% |
| 21 | [`wasmparser`](https://github.com/Blood-Libs/wasmparser) | `v0.2.0` | 0.498 | 0.712 | **Blood 1.43×** | 2368 | 2648 | 289.8 | 674.7 | -57% |
| 22 | [`fst`](https://github.com/Blood-Libs/fst) | `v0.2.0` | 3.797 | 8.868 | **Blood 2.34×** | 2684 | 7708 | 287.1 | 394.0 | -27% |
| 23 | [`jsonpath`](https://github.com/Blood-Libs/jsonpath) | `v0.1.0` | 0.305 | 3.210 | **Blood 10.53×** | 3056 | 4088 | 1022.5 | 1933.7 | -47% |
| 24 | [`uuid-ulid`](https://github.com/Blood-Libs/uuid-ulid) | `v0.2.0` | 0.734 | 1.038 | **Blood 1.41×** | 2376 | 2440 | 169.5 | 312.4 | -46% |
| 25 | [`zstd`](https://github.com/Blood-Libs/zstd) | `v0.2.0` | 0.318 | 0.813 | **Blood 2.56×** | 2128 | 3208 | 241.7 | 409.2 | -41% |
| 26 | [`fluent`](https://github.com/Blood-Libs/fluent) | `v0.2.0` | 0.074 | 0.100 | **Blood 1.34×** | 2144 | 2468 | 375.2 | 514.1 | -27% |
| 27 | [`unicode-text`](https://github.com/Blood-Libs/unicode-text) | `v0.2.0` | 0.152 | 0.483 | **Blood 3.19×** | 1968 | 2308 | 365.5 | 537.2 | -32% |
| 28 | [`kdl`](https://github.com/Blood-Libs/kdl) | `v0.1.0` | 0.406 | 10.952 | **Blood 26.99×** | 1972 | 2448 | 293.4 | 592.5 | -50% |
| 29 | [`crdt`](https://github.com/Blood-Libs/crdt) | `v0.2.0` | 0.195 | 1.604 | **Blood 8.21×** | 1900 | 1904 | 221.2 | 380.2 | -42% |
| 30 | [`promql`](https://github.com/Blood-Libs/promql) | `v0.1.0` | 0.695 | 2.657 | **Blood 3.82×** | 2812 | 4716 | 981.9 | 2225.1 | -56% |
| 31 | [`ron`](https://github.com/Blood-Libs/ron) | `v0.1.0` | 0.582 | 1.156 | **Blood 1.99×** | 1900 | 2560 | 362.0 | 470.9 | -23% |
| 32 | [`handlebars`](https://github.com/Blood-Libs/handlebars) | `v0.1.0` | 0.182 | 0.311 | **Blood 1.70×** | 2160 | 2556 | 449.8 | 782.4 | -43% |
| 33 | [`calcard`](https://github.com/Blood-Libs/calcard) | `v0.1.0` | 0.165 | 0.331 | **Blood 2.01×** | 2464 | 2216 | 390.9 | 596.8 | -34% |
| 34 | [`bson`](https://github.com/Blood-Libs/bson) | `v0.1.0` | 0.130 | 0.204 | **Blood 1.57×** | 1676 | 2168 | 212.7 | 366.8 | -42% |
| 35 | [`jmespath`](https://github.com/Blood-Libs/jmespath) | `v0.2.0` | 0.295 | 0.139 | Rust 2.12× | 2460 | 2236 | 585.3 | 501.1 | +17% |
| 36 | [`base58-bech32`](https://github.com/Blood-Libs/base58-bech32) | `v0.1.0` | 0.233 | 1.657 | **Blood 7.10×** | 1636 | 1976 | 190.4 | 336.5 | -43% |
| 37 | [`postcard`](https://github.com/Blood-Libs/postcard) | `v0.1.0` | 0.112 | 0.181 | **Blood 1.62×** | 1660 | 1912 | 168.4 | 311.1 | -46% |
| 38 | [`avro`](https://github.com/Blood-Libs/avro) | `v0.1.0` | 0.066 | 0.187 | **Blood 2.83×** | 1936 | 2824 | 404.1 | 865.1 | -53% |
| 39 | [`liquid`](https://github.com/Blood-Libs/liquid) | `v0.1.0` | 0.203 | 1.155 | **Blood 5.69×** | 2196 | 4104 | 591.1 | 2686.8 | -78% |
| 40 | [`casbin`](https://github.com/Blood-Libs/casbin) | `v0.2.0` | 0.038 | 1.209 | **Blood 31.45×** | 2660 | 5248 | 1238.6 | 2922.3 | -58% |
| 41 | [`prql`](https://github.com/Blood-Libs/prql) | `v0.1.0` | 0.818 | 43.253 | **Blood 52.84×** | 2384 | 9296 | 673.2 | 7472.0 | -91% |
| 42 | [`json5`](https://github.com/Blood-Libs/json5) | `v0.1.0` | 0.098 | 0.285 | **Blood 2.90×** | 1672 | 1988 | 221.1 | 372.0 | -41% |
| 43 | [`textwrap`](https://github.com/Blood-Libs/textwrap) | `v0.1.0` | 1.366 | 1.998 | **Blood 1.46×** | 1920 | 2112 | 215.4 | 344.7 | -38% |
| 44 | [`spdx`](https://github.com/Blood-Libs/spdx) | `v0.1.0` | 0.130 | 0.169 | **Blood 1.29×** | 1688 | 2272 | 219.0 | 447.1 | -51% |
| 45 | [`html5`](https://github.com/Blood-Libs/html5) | `v0.1.0` | 0.908 | 2.546 | **Blood 2.81×** | 2232 | 3384 | 349.8 | 1165.4 | -70% |
| 46 | [`geohash-olc`](https://github.com/Blood-Libs/geohash-olc) | `v0.2.0` | 0.187 | 0.856 | **Blood 4.58×** | 1940 | 2672 | 172.1 | 332.5 | -48% |
| 47 | [`raft`](https://github.com/Blood-Libs/raft) | `v0.1.0` | 0.065 | 0.090 | **Blood 1.39×** | 1656 | 2168 | 244.7 | 575.5 | -57% |
| 48 | [`rego`](https://github.com/Blood-Libs/rego) | `v0.2.0` | 0.216 | 4.338 | **Blood 20.06×** | 3232 | 3812 | 1556.0 | 2124.0 | -27% |
| 49 | [`jsonnet`](https://github.com/Blood-Libs/jsonnet) | `v0.2.0` | 0.317 | 0.969 | **Blood 3.05×** | 4004 | 4236 | 1060.9 | 2403.4 | -56% |
| 50 | [`ion`](https://github.com/Blood-Libs/ion) | `v0.1.0` | 0.488 | 0.997 | **Blood 2.04×** | 2740 | 3596 | 316.8 | 726.2 | -56% |
| 51 | [`ini`](https://github.com/Blood-Libs/ini) | `v0.1.0` | 0.485 | 0.585 | **Blood 1.21×** | 1672 | 2412 | 199.9 | 366.2 | -45% |
| 52 | [`sexpr-edn`](https://github.com/Blood-Libs/sexpr-edn) | `v0.1.0` | 0.323 | 0.675 | **Blood 2.09×** | 1640 | 2032 | 282.1 | 484.6 | -42% |
| 53 | [`uri-template`](https://github.com/Blood-Libs/uri-template) | `v0.1.0` | 0.011 | 0.027 | **Blood 2.55×** | 1896 | 2160 | 226.6 | 400.1 | -43% |
| 54 | [`phf`](https://github.com/Blood-Libs/phf) | `v0.2.0` | 0.052 | 0.071 | **Blood 1.35×** | 1880 | 2220 | 172.9 | 318.4 | -46% |
| 55 | [`wkt-wkb`](https://github.com/Blood-Libs/wkt-wkb) | `v0.1.0` | 0.088 | 0.112 | **Blood 1.27×** | 1656 | 2208 | 201.3 | 340.8 | -41% |
| 56 | [`ssh-key`](https://github.com/Blood-Libs/ssh-key) | `v0.1.0` | 0.039 | 0.069 | **Blood 1.78×** | 1660 | 1928 | 207.0 | 382.9 | -46% |
| 57 | [`cddl`](https://github.com/Blood-Libs/cddl) | `v0.1.0` | 0.367 | 6.785 | **Blood 18.50×** | 2740 | 4024 | 1304.3 | 2367.0 | -45% |
| 58 | [`biblatex`](https://github.com/Blood-Libs/biblatex) | `v0.2.0` | 0.127 | 0.647 | **Blood 5.10×** | 2472 | 2960 | 430.4 | 489.1 | -12% |
| 59 | [`pest`](https://github.com/Blood-Libs/pest) | `v0.1.0` | 2.767 | 4.978 | **Blood 1.80×** | 3260 | 2896 | 300.7 | 1046.5 | -71% |
| 60 | [`capnp`](https://github.com/Blood-Libs/capnp) | `v0.2.0` | 0.113 | 0.147 | **Blood 1.29×** | 1596 | 2156 | 188.0 | 350.9 | -46% |
| 61 | [`purl-cpe`](https://github.com/Blood-Libs/purl-cpe) | `v0.1.0` | 0.345 | 0.765 | **Blood 2.22×** | 1892 | 2236 | 221.3 | 390.2 | -43% |
| 62 | [`jiff`](https://github.com/Blood-Libs/jiff) | `v0.2.0` | 0.067 | 0.092 | **Blood 1.37×** | 1600 | 2240 | 195.2 | 572.9 | -66% |
| 63 | [`wat`](https://github.com/Blood-Libs/wat) | `v0.1.0` | 0.658 | 1.504 | **Blood 2.29×** | 2184 | 2720 | 435.1 | 1022.9 | -57% |
| 64 | [`pep440-pep508`](https://github.com/Blood-Libs/pep440-pep508) | `v0.1.0` | 0.475 | 2.857 | **Blood 6.02×** | 1864 | 3640 | 234.5 | 2081.4 | -89% |
| 65 | [`dockerfile`](https://github.com/Blood-Libs/dockerfile) | `v0.1.0` | 0.702 | 1.644 | **Blood 2.34×** | 2164 | 3236 | 278.2 | 1879.8 | -85% |
| 66 | [`orgize`](https://github.com/Blood-Libs/orgize) | `v0.1.0` | 0.518 | 2.040 | **Blood 3.94×** | 2460 | 2428 | 337.2 | 635.6 | -47% |
| 67 | [`rhai`](https://github.com/Blood-Libs/rhai) | `v0.1.0` | 2.350 | 2.580 | **Blood 1.10×** | 4052 | 4840 | 797.5 | 2553.9 | -69% |
| 68 | [`syslog-cef`](https://github.com/Blood-Libs/syslog-cef) | `v0.1.0` | 0.232 | 0.357 | **Blood 1.54×** | 1908 | 2256 | 167.0 | 669.5 | -75% |
| 69 | [`fin-ids`](https://github.com/Blood-Libs/fin-ids) | `v0.1.0` | 0.135 | 0.193 | **Blood 1.43×** | 1624 | 2164 | 153.0 | 312.8 | -51% |
| 70 | [`bencode-torrent`](https://github.com/Blood-Libs/bencode-torrent) | `v0.1.0` | 0.177 | 0.341 | **Blood 1.93×** | 1816 | 2228 | 158.5 | 325.5 | -51% |
| 71 | [`starlark`](https://github.com/Blood-Libs/starlark) | `v0.1.0` | 1.570 | 1.578 | **Blood 1.01×** | 2704 | 7792 | 720.8 | 5281.5 | -86% |
| 72 | [`http-sfv`](https://github.com/Blood-Libs/http-sfv) | `v0.1.0` | 0.729 | 1.177 | **Blood 1.62×** | 1864 | 2464 | 200.3 | 343.3 | -42% |
| 73 | [`dns-wire`](https://github.com/Blood-Libs/dns-wire) | `v0.1.0` | 0.454 | 0.974 | **Blood 2.15×** | 1888 | 2216 | 252.6 | 626.5 | -60% |
| 74 | [`wit-parser`](https://github.com/Blood-Libs/wit-parser) | `v0.1.0` | 1.595 | 2.423 | **Blood 1.52×** | 2464 | 2704 | 635.8 | 838.7 | -24% |
| 75 | [`cose`](https://github.com/Blood-Libs/cose) | `v0.1.0` | 0.469 | 0.689 | **Blood 1.47×** | 1984 | 2256 | 306.5 | 444.4 | -31% |
| 76 | [`noodles-bio`](https://github.com/Blood-Libs/noodles-bio) | `v0.1.0` | 0.424 | 0.847 | **Blood 2.00×** | 2888 | 3520 | 234.1 | 671.9 | -65% |
| 77 | [`rnix`](https://github.com/Blood-Libs/rnix) | `v0.1.0` | 1.485 | 4.004 | **Blood 2.70×** | 1872 | 2156 | 224.8 | 355.6 | -37% |
| 78 | [`openapi`](https://github.com/Blood-Libs/openapi) | `v0.1.0` | 1.096 | 1.487 | **Blood 1.36×** | 3228 | 3076 | 562.5 | 967.8 | -42% |
| 79 | [`djot`](https://github.com/Blood-Libs/djot) | `v0.2.0` | 0.991 | 1.639 | **Blood 1.65×** | 2204 | 2264 | 345.5 | 453.0 | -24% |
| 80 | [`midly`](https://github.com/Blood-Libs/midly) | `v0.2.0` | 0.305 | 0.317 | **Blood 1.04×** | 1816 | 2436 | 156.3 | 308.2 | -49% |
| 81 | [`flexbuffers`](https://github.com/Blood-Libs/flexbuffers) | `v0.2.0` | 0.057 | 0.061 | **Blood 1.06×** | 1856 | 2024 | 160.2 | 305.9 | -48% |
| 82 | [`json-logic`](https://github.com/Blood-Libs/json-logic) | `v0.2.0` | 0.578 | 0.370 | Rust 1.56× | 3216 | 5316 | 525.6 | 1605.1 | -67% |
| 83 | [`totp-otp`](https://github.com/Blood-Libs/totp-otp) | `v0.2.0` | 0.582 | 0.961 | **Blood 1.65×** | 1864 | 2224 | 291.7 | 579.7 | -50% |
| 84 | [`mvt-polyline`](https://github.com/Blood-Libs/mvt-polyline) | `v0.2.0` | 0.260 | 0.357 | **Blood 1.37×** | 1660 | 2004 | 152.7 | 301.2 | -49% |
| 85 | [`ldap-scim`](https://github.com/Blood-Libs/ldap-scim) | `v0.1.0` | 0.464 | 7.896 | **Blood 17.02×** | 1624 | 3396 | 178.9 | 1202.1 | -85% |
| 86 | [`vtt-srt`](https://github.com/Blood-Libs/vtt-srt) | `v0.2.0` | 0.236 | 0.435 | **Blood 1.84×** | 1888 | 2204 | 184.9 | 311.3 | -41% |
| 87 | [`graphviz-dot`](https://github.com/Blood-Libs/graphviz-dot) | `v0.1.0` | 0.425 | 0.880 | **Blood 2.07×** | 1904 | 2428 | 181.8 | 320.2 | -43% |
| 88 | [`stl-obj-gcode`](https://github.com/Blood-Libs/stl-obj-gcode) | `v0.1.0` | 0.078 | 0.085 | **Blood 1.09×** | 1900 | 2388 | 189.1 | 372.0 | -49% |
| 89 | [`fix-protocol`](https://github.com/Blood-Libs/fix-protocol) | `v0.1.0` | 0.082 | 0.149 | **Blood 1.82×** | 1596 | 1952 | 148.2 | 312.1 | -53% |
| 90 | [`dmarc-spf-dkim`](https://github.com/Blood-Libs/dmarc-spf-dkim) | `v0.2.0` | 0.155 | 0.251 | **Blood 1.61×** | 1632 | 1980 | 168.0 | 319.3 | -47% |
| 91 | [`hl7-v2`](https://github.com/Blood-Libs/hl7-v2) | `v0.1.0` | 1.599 | 2.551 | **Blood 1.60×** | 1896 | 2412 | 162.5 | 322.7 | -50% |
| 92 | [`edi-x12-edifact`](https://github.com/Blood-Libs/edi-x12-edifact) | `v0.2.0` | 0.504 | 0.969 | **Blood 1.92×** | 1924 | 2196 | 199.1 | 367.5 | -46% |
| 93 | [`exif-tiff`](https://github.com/Blood-Libs/exif-tiff) | `v0.1.0` | 0.107 | 0.283 | **Blood 2.65×** | 1664 | 2256 | 161.0 | 354.1 | -55% |
| 94 | [`css-syntax`](https://github.com/Blood-Libs/css-syntax) | `v0.2.0` | 1.035 | 0.536 | Rust 1.93× | 2408 | 2620 | 253.9 | 337.7 | -25% |
| 95 | [`asciidoc`](https://github.com/Blood-Libs/asciidoc) | `v0.1.0` | 1.704 | 2.482 | **Blood 1.46×** | 2188 | 4680 | 488.3 | 2427.4 | -80% |
| 96 | [`mgrs-utm`](https://github.com/Blood-Libs/mgrs-utm) | `v0.2.0` | 1.057 | 2.424 | **Blood 2.29×** | 2104 | 2648 | 181.9 | 347.0 | -48% |
| 97 | [`mqtt-stomp`](https://github.com/Blood-Libs/mqtt-stomp) | `v0.2.1` | 0.123 | 0.108 | Rust 1.13× | 1616 | 2284 | 166.3 | 317.5 | -48% |
| 98 | [`sip-sdp`](https://github.com/Blood-Libs/sip-sdp) | `v0.1.0` | 0.230 | 0.506 | **Blood 2.20×** | 1656 | 1976 | 194.6 | 380.1 | -49% |
| 99 | [`chess-pgn-fen`](https://github.com/Blood-Libs/chess-pgn-fen) | `v0.2.0` | 0.149 | 0.405 | **Blood 2.72×** | 1668 | 2660 | 239.5 | 1085.8 | -78% |
| 100 | [`wasmi`](https://github.com/Blood-Libs/wasmi) | `v0.2.0` | 0.309 | 0.292 | Rust 1.06× | 1892 | 3016 | 490.1 | 1409.5 | -65% |
| 101 | [`bincode`](https://github.com/Blood-Libs/bincode) | `v0.1.0` | 0.248 | 0.323 | **Blood 1.30×** | 1648 | 1872 | 224.9 | 329.6 | -32% |
| 102 | [`hocon`](https://github.com/Blood-Libs/hocon) | `v0.1.0` | 0.551 | 99.049 | **Blood 179.86×** | 2156 | 3600 | 331.5 | 2005.1 | -83% |
| 103 | [`rdf-turtle`](https://github.com/Blood-Libs/rdf-turtle) | `v0.1.0` | 0.622 | 2.952 | **Blood 4.75×** | 2152 | 2420 | 256.7 | 472.2 | -46% |
| 104 | [`sparql-parser`](https://github.com/Blood-Libs/sparql-parser) | `v0.1.0` | 0.686 | 2.551 | **Blood 3.72×** | 2168 | 2432 | 409.8 | 684.7 | -40% |
| 105 | [`nmea-ais`](https://github.com/Blood-Libs/nmea-ais) | `v0.1.0` | 0.226 | 0.500 | **Blood 2.21×** | 1660 | 1968 | 182.8 | 453.6 | -60% |
| 106 | [`gpx-kml`](https://github.com/Blood-Libs/gpx-kml) | `v0.1.0` | 0.340 | 6.748 | **Blood 19.82×** | 2444 | 2676 | 262.6 | 486.1 | -46% |
| 107 | [`openpgp-wire`](https://github.com/Blood-Libs/openpgp-wire) | `v0.1.0` | 0.372 | 1.006 | **Blood 2.70×** | 1920 | 3300 | 258.7 | 1338.2 | -81% |
| 108 | [`pcap-ether`](https://github.com/Blood-Libs/pcap-ether) | `v0.1.0` | 0.042 | 0.039 | Rust 1.06× | 1856 | 2260 | 151.2 | 310.2 | -51% |
| 109 | [`typst-syntax`](https://github.com/Blood-Libs/typst-syntax) | `v0.1.0` | 0.853 | 2.163 | **Blood 2.54×** | 2240 | 2516 | 296.9 | 558.1 | -47% |
| 110 | [`flatbuffers`](https://github.com/Blood-Libs/flatbuffers) | `v0.1.0` | 0.075 | 0.197 | **Blood 2.62×** | 1892 | 2152 | 173.9 | 343.2 | -49% |
| 111 | [`audio-tags`](https://github.com/Blood-Libs/audio-tags) | `v0.1.0` | 0.245 | 0.712 | **Blood 2.91×** | 1848 | 2488 | 191.1 | 508.0 | -62% |
| 112 | [`h3-hex`](https://github.com/Blood-Libs/h3-hex) | `v0.1.0` | 0.178 | 0.724 | **Blood 4.07×** | 1604 | 1940 | 190.3 | 351.8 | -46% |
| 113 | [`imap-smtp-wire`](https://github.com/Blood-Libs/imap-smtp-wire) | `v0.1.0` | 0.343 | 0.530 | **Blood 1.55×** | 2172 | 2508 | 269.0 | 506.6 | -47% |
| 114 | [`thrift-wire`](https://github.com/Blood-Libs/thrift-wire) | `v0.1.0` | 0.255 | 0.439 | **Blood 1.72×** | 2136 | 2188 | 210.6 | 355.5 | -41% |
| 115 | [`java-classfile`](https://github.com/Blood-Libs/java-classfile) | `v0.1.0` | 0.286 | 0.723 | **Blood 2.53×** | 1952 | 2540 | 291.2 | 495.7 | -41% |
| 116 | [`bzip2`](https://github.com/Blood-Libs/bzip2) | `v0.1.0` | 1.842 | 2.239 | **Blood 1.22×** | 2132 | 4536 | 161.6 | 350.8 | -54% |
| 117 | [`python-ast`](https://github.com/Blood-Libs/python-ast) | `v0.1.0` | 0.970 | 4.851 | **Blood 5.00×** | 2496 | 4244 | 384.0 | 2050.9 | -81% |
| 118 | [`shapefile-dbf`](https://github.com/Blood-Libs/shapefile-dbf) | `v0.1.0` | 0.024 | 0.045 | **Blood 1.86×** | 1932 | 2140 | 159.4 | 330.4 | -52% |
| 119 | [`dicom-wire`](https://github.com/Blood-Libs/dicom-wire) | `v0.1.0` | 0.104 | 0.296 | **Blood 2.85×** | 1888 | 3500 | 186.8 | 1084.2 | -83% |
| 120 | [`ttf-opentype`](https://github.com/Blood-Libs/ttf-opentype) | `v0.1.0` | 0.351 | 0.352 | **Blood 1.00×** | 1952 | 2224 | 200.8 | 401.2 | -50% |
| 121 | [`amqp-wire`](https://github.com/Blood-Libs/amqp-wire) | `v0.1.0` | 0.406 | 0.584 | **Blood 1.44×** | 2144 | 2432 | 252.9 | 457.7 | -45% |
| 122 | [`mysql-wire`](https://github.com/Blood-Libs/mysql-wire) | `v0.1.0` | 0.141 | 0.186 | **Blood 1.32×** | 1864 | 2244 | 156.8 | 327.8 | -52% |
| 123 | [`bgp-mrt-wire`](https://github.com/Blood-Libs/bgp-mrt-wire) | `v0.1.0` | 0.158 | 0.359 | **Blood 2.27×** | 1912 | 2320 | 188.2 | 506.1 | -63% |
| 124 | [`socks-proxy-wire`](https://github.com/Blood-Libs/socks-proxy-wire) | `v0.1.0` | 0.172 | 0.312 | **Blood 1.82×** | 1924 | 2200 | 180.9 | 312.8 | -42% |
| 125 | [`sourcemap`](https://github.com/Blood-Libs/sourcemap) | `v0.1.0` | 0.404 | 0.497 | **Blood 1.23×** | 2708 | 2984 | 260.1 | 462.9 | -44% |
| 126 | [`mp4-isobmff`](https://github.com/Blood-Libs/mp4-isobmff) | `v0.1.0` | 0.048 | 0.144 | **Blood 2.98×** | 1912 | 2428 | 224.7 | 407.3 | -45% |
| 127 | [`cedar-policy`](https://github.com/Blood-Libs/cedar-policy) | `v0.1.0` | 0.347 | 5.253 | **Blood 15.16×** | 2208 | 5632 | 526.8 | 3572.9 | -85% |
| 128 | [`gltf-glb`](https://github.com/Blood-Libs/gltf-glb) | `v0.1.0` | 0.108 | 0.163 | **Blood 1.51×** | 2480 | 2464 | 603.5 | 732.8 | -18% |
| 129 | [`rtp-rtcp`](https://github.com/Blood-Libs/rtp-rtcp) | `v0.1.0` | 0.038 | 0.042 | **Blood 1.11×** | 1864 | 2168 | 150.5 | 310.3 | -51% |
| 130 | [`kafka-wire`](https://github.com/Blood-Libs/kafka-wire) | `v0.1.0` | 0.234 | 0.405 | **Blood 1.73×** | 1928 | 2668 | 221.3 | 487.7 | -55% |
| 131 | [`warc-archive`](https://github.com/Blood-Libs/warc-archive) | `v0.1.0` | 0.276 | 0.550 | **Blood 1.99×** | 1876 | 2188 | 160.3 | 357.2 | -55% |
| 132 | [`snmp-ber`](https://github.com/Blood-Libs/snmp-ber) | `v0.1.0` | 0.386 | 0.520 | **Blood 1.35×** | 1848 | 2452 | 187.0 | 327.0 | -43% |
| 133 | [`ihex-srec`](https://github.com/Blood-Libs/ihex-srec) | `v0.1.0` | 0.192 | 1.010 | **Blood 5.26×** | 2088 | 2268 | 155.1 | 311.6 | -50% |
| 134 | [`stun-turn-wire`](https://github.com/Blood-Libs/stun-turn-wire) | `v0.1.0` | 0.250 | 0.300 | **Blood 1.20×** | 1600 | 2168 | 149.8 | 310.9 | -52% |
| 135 | [`can-dbc`](https://github.com/Blood-Libs/can-dbc) | `v0.1.0` | 0.225 | 2.948 | **Blood 13.12×** | 1896 | 3208 | 267.2 | 617.1 | -57% |
| 136 | [`dhcp-wire`](https://github.com/Blood-Libs/dhcp-wire) | `v0.1.0` | 0.058 | 0.190 | **Blood 3.26×** | 1872 | 2432 | 152.2 | 370.5 | -59% |
| 137 | [`coap-wire`](https://github.com/Blood-Libs/coap-wire) | `v0.1.0` | 0.209 | 0.458 | **Blood 2.20×** | 1908 | 2236 | 148.0 | 309.6 | -52% |
| 138 | [`netflow-ipfix`](https://github.com/Blood-Libs/netflow-ipfix) | `v0.1.0` | 0.084 | 0.402 | **Blood 4.77×** | 1900 | 2276 | 189.7 | 464.9 | -59% |
| 139 | [`smtlib2`](https://github.com/Blood-Libs/smtlib2) | `v0.1.0` | 1.023 | 7.903 | **Blood 7.72×** | 2168 | 3512 | 216.5 | 504.1 | -57% |
| 140 | [`vcd-waveform`](https://github.com/Blood-Libs/vcd-waveform) | `v0.1.0` | 0.208 | 0.882 | **Blood 4.24×** | 1912 | 2156 | 205.5 | 343.4 | -40% |
| 141 | [`wasm-encoder`](https://github.com/Blood-Libs/wasm-encoder) | `v0.1.0` | 0.347 | 0.605 | **Blood 1.74×** | 1940 | 2136 | 452.3 | 348.1 | +30% |
| 142 | [`zvariant-dbus`](https://github.com/Blood-Libs/zvariant-dbus) | `v0.1.0` | 0.171 | 0.799 | **Blood 4.67×** | 1880 | 2528 | 176.6 | 658.2 | -73% |
| 143 | [`bcp47-langtag`](https://github.com/Blood-Libs/bcp47-langtag) | `v0.1.0` | 0.425 | 0.702 | **Blood 1.65×** | 1616 | 2324 | 163.8 | 357.3 | -54% |
| 144 | [`ar-cpio-archive`](https://github.com/Blood-Libs/ar-cpio-archive) | `v0.1.0` | 0.177 | 0.196 | **Blood 1.11×** | 1816 | 2212 | 161.2 | 315.6 | -49% |
| 145 | [`ply-mesh`](https://github.com/Blood-Libs/ply-mesh) | `v0.1.0` | 0.122 | 0.827 | **Blood 6.80×** | 1924 | 2184 | 192.4 | 405.5 | -53% |
| 146 | [`las-lidar`](https://github.com/Blood-Libs/las-lidar) | `v0.1.0` | 0.083 | 0.240 | **Blood 2.91×** | 1872 | 2460 | 150.1 | 372.1 | -60% |
| 147 | [`ebml-mkv`](https://github.com/Blood-Libs/ebml-mkv) | `v0.1.0` | 0.156 | 0.186 | **Blood 1.19×** | 1912 | 2136 | 173.5 | 336.3 | -48% |
| 148 | [`modbus-wire`](https://github.com/Blood-Libs/modbus-wire) | `v0.1.0` | 0.400 | 0.863 | **Blood 2.16×** | 1908 | 2224 | 152.0 | 310.3 | -51% |
| 149 | [`cfb-ole2`](https://github.com/Blood-Libs/cfb-ole2) | `v0.1.0` | 0.152 | 0.216 | **Blood 1.42×** | 1868 | 2232 | 162.6 | 378.5 | -57% |
| 150 | [`safetensors`](https://github.com/Blood-Libs/safetensors) | `v0.1.0` | 0.051 | 0.107 | **Blood 2.11×** | 1892 | 2160 | 187.7 | 393.8 | -52% |
| 151 | [`ogg-container`](https://github.com/Blood-Libs/ogg-container) | `v0.1.0` | 0.297 | 0.544 | **Blood 1.83×** | 1876 | 2284 | 163.0 | 314.8 | -48% |
| 152 | [`python-pickle`](https://github.com/Blood-Libs/python-pickle) | `v0.1.0` | 0.768 | 1.585 | **Blood 2.06×** | 1904 | 2496 | 244.2 | 488.1 | -50% |
| 153 | [`npy-tensor`](https://github.com/Blood-Libs/npy-tensor) | `v0.1.0` | 0.042 | 0.105 | **Blood 2.49×** | 1600 | 2868 | 154.8 | 564.4 | -73% |
| 154 | [`cab-archive`](https://github.com/Blood-Libs/cab-archive) | `v0.1.0` | 0.645 | 2.968 | **Blood 4.61×** | 1900 | 2416 | 168.2 | 365.0 | -54% |
| 155 | [`ktx2-dds`](https://github.com/Blood-Libs/ktx2-dds) | `v0.1.0` | 0.185 | 0.186 | **Blood 1.00×** | 1864 | 2164 | 154.3 | 316.1 | -51% |
| 156 | [`pdb-debug`](https://github.com/Blood-Libs/pdb-debug) | `v0.1.0` | 0.130 | 0.204 | **Blood 1.57×** | 1824 | 2508 | 169.9 | 365.2 | -53% |
| 157 | [`rpm-package`](https://github.com/Blood-Libs/rpm-package) | `v0.1.0` | 0.129 | 0.184 | **Blood 1.42×** | 1896 | 2248 | 158.3 | 350.9 | -55% |
| 158 | [`dxf-cad`](https://github.com/Blood-Libs/dxf-cad) | `v0.1.0` | 0.508 | 1.734 | **Blood 3.41×** | 2372 | 5404 | 292.4 | 1059.1 | -72% |
| 159 | [`rtsp-wire`](https://github.com/Blood-Libs/rtsp-wire) | `v0.1.0` | 0.194 | 0.400 | **Blood 2.06×** | 1876 | 2404 | 151.9 | 554.0 | -73% |
| 160 | [`netlink-wire`](https://github.com/Blood-Libs/netlink-wire) | `v0.1.0` | 0.153 | 0.156 | **Blood 1.02×** | 1860 | 2412 | 145.6 | 306.5 | -53% |
| 161 | [`ico-icns`](https://github.com/Blood-Libs/ico-icns) | `v0.1.0` | 0.369 | 0.469 | **Blood 1.27×** | 1832 | 2716 | 179.5 | 455.3 | -61% |
| 162 | [`exr-hdr`](https://github.com/Blood-Libs/exr-hdr) | `v0.1.0` | 0.669 | 0.558 | Rust 1.20× | 1836 | 3252 | 177.7 | 800.6 | -78% |
| 163 | [`mpeg2ts-wire`](https://github.com/Blood-Libs/mpeg2ts-wire) | `v0.1.0` | 0.148 | 0.157 | **Blood 1.06×** | 1880 | 3016 | 159.3 | 321.0 | -50% |
| 164 | [`radius-wire`](https://github.com/Blood-Libs/radius-wire) | `v0.1.0` | 0.443 | 0.983 | **Blood 2.22×** | 1920 | 2464 | 154.1 | 357.7 | -57% |
| 165 | [`x11rb-wire`](https://github.com/Blood-Libs/x11rb-wire) | `v0.1.0` | 0.108 | 0.133 | **Blood 1.23×** | 1900 | 2156 | 171.0 | 374.3 | -54% |
| 166 | [`psd-image`](https://github.com/Blood-Libs/psd-image) | `v0.1.0` | 0.878 | 1.266 | **Blood 1.44×** | 1876 | 2252 | 176.8 | 356.7 | -50% |
| 167 | [`dot-vox`](https://github.com/Blood-Libs/dot-vox) | `v0.1.0` | 0.209 | 0.350 | **Blood 1.68×** | 1908 | 2240 | 160.0 | 339.1 | -53% |
| 168 | [`tiled-tmx`](https://github.com/Blood-Libs/tiled-tmx) | `v0.1.0` | 0.556 | 0.766 | **Blood 1.38×** | 2460 | 2972 | 336.9 | 632.5 | -47% |
| 169 | [`gerber-pcb`](https://github.com/Blood-Libs/gerber-pcb) | `v0.1.0` | 0.420 | 3.001 | **Blood 7.15×** | 1968 | 5600 | 220.8 | 1884.1 | -88% |
| 170 | [`ipp-print`](https://github.com/Blood-Libs/ipp-print) | `v0.1.0` | 0.277 | 0.886 | **Blood 3.19×** | 1860 | 2116 | 153.6 | 330.8 | -54% |
| 171 | [`fits-astro`](https://github.com/Blood-Libs/fits-astro) | `v0.1.0` | 0.106 | 0.248 | **Blood 2.33×** | 1944 | 2544 | 204.4 | 426.0 | -52% |
| 172 | [`ntlm-wire`](https://github.com/Blood-Libs/ntlm-wire) | `v0.1.0` | 0.716 | 1.106 | **Blood 1.55×** | 1828 | 2116 | 169.8 | 339.3 | -50% |
| 173 | [`apple-plist`](https://github.com/Blood-Libs/apple-plist) | `v0.1.0` | 0.367 | 0.962 | **Blood 2.63×** | 1904 | 2672 | 200.8 | 410.4 | -51% |
| 174 | [`hls-m3u8`](https://github.com/Blood-Libs/hls-m3u8) | `v0.1.0` | 0.312 | 1.193 | **Blood 3.83×** | 2100 | 2948 | 279.5 | 418.1 | -33% |
| 175 | [`fatfs-image`](https://github.com/Blood-Libs/fatfs-image) | `v0.1.0` | 0.100 | 0.128 | **Blood 1.28×** | 1880 | 2204 | 157.1 | 321.9 | -51% |
| 176 | [`ext4-image`](https://github.com/Blood-Libs/ext4-image) | `v0.1.0` | 0.192 | 0.905 | **Blood 4.72×** | 2116 | 2428 | 163.6 | 371.9 | -56% |
| 177 | [`squashfs`](https://github.com/Blood-Libs/squashfs) | `v0.1.0` | 0.488 | 0.741 | **Blood 1.52×** | 2380 | 2696 | 293.3 | 474.3 | -38% |
| 178 | [`vdf-keyvalues`](https://github.com/Blood-Libs/vdf-keyvalues) | `v0.1.0` | 0.250 | 4.430 | **Blood 17.69×** | 1876 | 3216 | 151.6 | 362.5 | -58% |
| 179 | [`win-evtx`](https://github.com/Blood-Libs/win-evtx) | `v0.1.0` | 0.665 | 0.358 | Rust 1.86× | 2184 | 3372 | 245.1 | 1026.0 | -76% |
| 180 | [`fbx-3d`](https://github.com/Blood-Libs/fbx-3d) | `v0.1.0` | 0.230 | 1.339 | **Blood 5.82×** | 1916 | 2200 | 208.3 | 359.9 | -42% |
| 181 | [`mcap-robotics`](https://github.com/Blood-Libs/mcap-robotics) | `v0.1.0` | 0.273 | 0.247 | Rust 1.11× | 1880 | 2180 | 158.5 | 410.2 | -61% |
| 182 | [`win-lnk`](https://github.com/Blood-Libs/win-lnk) | `v0.1.0` | 0.144 | 0.388 | **Blood 2.70×** | 1896 | 2440 | 170.2 | 552.6 | -69% |
| 183 | [`dash-mpd`](https://github.com/Blood-Libs/dash-mpd) | `v0.1.0` | 0.349 | 2.699 | **Blood 7.74×** | 2200 | 4264 | 329.3 | 1935.2 | -83% |
| 184 | [`lzfse-lzss`](https://github.com/Blood-Libs/lzfse-lzss) | `v0.1.0` | 0.692 | 0.681 | Rust 1.02× | 1916 | 2432 | 163.6 | 319.7 | -49% |
| 185 | [`grib2-meteo`](https://github.com/Blood-Libs/grib2-meteo) | `v0.1.0` | 0.166 | 0.309 | **Blood 1.87×** | 1836 | 2388 | 179.2 | 348.3 | -49% |
| 186 | [`netcdf-cdf`](https://github.com/Blood-Libs/netcdf-cdf) | `v0.1.0` | 0.061 | 0.088 | **Blood 1.45×** | 1864 | 2516 | 157.3 | 365.3 | -57% |
| 187 | [`iso9660`](https://github.com/Blood-Libs/iso9660) | `v0.1.0` | 0.148 | 0.152 | **Blood 1.03×** | 1908 | 2160 | 153.3 | 314.3 | -51% |
| 188 | [`srt-wire`](https://github.com/Blood-Libs/srt-wire) | `v0.1.0` | 0.185 | 0.202 | **Blood 1.09×** | 1848 | 2136 | 150.6 | 354.6 | -58% |
| 189 | [`shell-words`](https://github.com/Blood-Libs/shell-words) | `v0.1.0` | 0.648 | 1.148 | **Blood 1.77×** | 1864 | 2276 | 152.5 | 309.7 | -51% |
| 190 | [`spirv-wire`](https://github.com/Blood-Libs/spirv-wire) | `v0.1.0` | 0.060 | 1.281 | **Blood 21.44×** | 1848 | 2688 | 145.0 | 657.2 | -78% |
| 191 | [`wayland-wire`](https://github.com/Blood-Libs/wayland-wire) | `v0.1.0` | 0.266 | 0.583 | **Blood 2.19×** | 1916 | 2412 | 197.5 | 383.2 | -48% |
| 192 | [`glsl-ast`](https://github.com/Blood-Libs/glsl-ast) | `v0.1.0` | 8.938 | 105.407 | **Blood 11.79×** | 2128 | 2716 | 294.6 | 516.0 | -43% |
| 193 | [`orc-columnar`](https://github.com/Blood-Libs/orc-columnar) | `v0.1.0` | 0.729 | 1.065 | **Blood 1.46×** | 2148 | 6576 | 182.0 | 7636.5 | -98% |
| 194 | [`makefile-ninja`](https://github.com/Blood-Libs/makefile-ninja) | `v0.1.0` | 0.636 | 6.581 | **Blood 10.35×** | 1888 | 4864 | 168.4 | 647.0 | -74% |
| 195 | [`rdap-wire`](https://github.com/Blood-Libs/rdap-wire) | `v0.1.0` | 0.329 | 1.511 | **Blood 4.60×** | 2164 | 2764 | 373.0 | 939.1 | -60% |
| 196 | [`vobsub-pgs`](https://github.com/Blood-Libs/vobsub-pgs) | `v0.1.0` | 2.240 | 3.055 | **Blood 1.36×** | 1880 | 2408 | 161.3 | 526.0 | -69% |
| 197 | [`cql-wire`](https://github.com/Blood-Libs/cql-wire) | `v0.1.0` | 0.172 | 0.173 | **Blood 1.00×** | 1836 | 2376 | 172.1 | 419.0 | -59% |
| 198 | [`proxy-protocol`](https://github.com/Blood-Libs/proxy-protocol) | `v0.1.0` | 0.205 | 0.240 | **Blood 1.17×** | 1868 | 2212 | 155.6 | 310.7 | -50% |
| 199 | [`sevenz-archive`](https://github.com/Blood-Libs/sevenz-archive) | `v0.1.0` | 4.866 | 3.683 | Rust 1.32× | 2084 | 2940 | 230.3 | 611.2 | -62% |
| 200 | [`ptp-ieee1588`](https://github.com/Blood-Libs/ptp-ieee1588) | `v0.1.0` | 0.072 | 0.071 | Rust 1.02× | 1908 | 2156 | 147.3 | 302.3 | -51% |
| 201 | [`pmtiles`](https://github.com/Blood-Libs/pmtiles) | `v0.1.0` | 0.765 | 0.815 | **Blood 1.07×** | 1964 | 2276 | 151.4 | 310.7 | -51% |
| 202 | [`osmpbf`](https://github.com/Blood-Libs/osmpbf) | `v0.1.0` | 0.701 | 0.903 | **Blood 1.29×** | 2132 | 2664 | 181.6 | 380.1 | -52% |
| 203 | [`rtmp-wire`](https://github.com/Blood-Libs/rtmp-wire) | `v0.1.0` | 0.182 | 0.227 | **Blood 1.25×** | 1872 | 2440 | 162.6 | 332.6 | -51% |
| 204 | [`swf-flash`](https://github.com/Blood-Libs/swf-flash) | `v0.1.0` | 0.334 | 1.091 | **Blood 3.26×** | 1900 | 4456 | 188.7 | 414.6 | -54% |
| 205 | [`gpt-mbr`](https://github.com/Blood-Libs/gpt-mbr) | `v0.1.0` | 0.016 | 0.190 | **Blood 11.83×** | 1884 | 2200 | 160.6 | 306.7 | -48% |
| 206 | [`ntp-wire`](https://github.com/Blood-Libs/ntp-wire) | `v0.1.0` | 0.098 | 0.097 | Rust 1.01× | 2096 | 2240 | 144.6 | 298.4 | -52% |
| 207 | [`aseprite`](https://github.com/Blood-Libs/aseprite) | `v0.1.0` | 4.210 | 6.246 | **Blood 1.48×** | 2404 | 2696 | 256.7 | 414.4 | -38% |
| 208 | [`matlab-mat`](https://github.com/Blood-Libs/matlab-mat) | `v0.1.0` | 0.054 | 0.120 | **Blood 2.21×** | 2108 | 2772 | 160.6 | 367.8 | -56% |
| 209 | [`soundfont-sf2`](https://github.com/Blood-Libs/soundfont-sf2) | `v0.1.0` | 0.094 | 0.120 | **Blood 1.27×** | 1876 | 2232 | 165.8 | 339.9 | -51% |
| 210 | [`beancount`](https://github.com/Blood-Libs/beancount) | `v0.1.0` | 0.389 | 2.301 | **Blood 5.92×** | 1956 | 4428 | 207.0 | 428.8 | -52% |
| 211 | [`android-dex`](https://github.com/Blood-Libs/android-dex) | `v0.1.0` | 0.147 | 0.372 | **Blood 2.52×** | 1888 | 2412 | 171.1 | 377.1 | -55% |
| 212 | [`xdr-rpc`](https://github.com/Blood-Libs/xdr-rpc) | `v0.1.0` | 0.074 | 0.241 | **Blood 3.26×** | 1908 | 2432 | 161.8 | 540.9 | -70% |
| 213 | [`kerberos-wire`](https://github.com/Blood-Libs/kerberos-wire) | `v0.1.0` | 0.232 | 0.962 | **Blood 4.14×** | 1916 | 2372 | 189.7 | 433.7 | -56% |
| 214 | [`editorconfig`](https://github.com/Blood-Libs/editorconfig) | `v0.1.0` | 1.114 | 48.966 | **Blood 43.94×** | 1928 | 2916 | 174.0 | 377.8 | -54% |
| 215 | [`erlang-etf`](https://github.com/Blood-Libs/erlang-etf) | `v0.1.0` | 0.150 | 1.047 | **Blood 6.97×** | 1888 | 2288 | 188.1 | 407.6 | -54% |
| 216 | [`mobi-ebook`](https://github.com/Blood-Libs/mobi-ebook) | `v0.1.0` | 0.621 | 0.895 | **Blood 1.44×** | 1904 | 3196 | 160.8 | 354.2 | -55% |
| 217 | [`ntfs-image`](https://github.com/Blood-Libs/ntfs-image) | `v0.1.0` | 0.128 | 0.140 | **Blood 1.09×** | 1824 | 2176 | 161.3 | 379.1 | -57% |
| 218 | [`rtf-doc`](https://github.com/Blood-Libs/rtf-doc) | `v0.1.0` | 0.508 | 1.260 | **Blood 2.48×** | 2124 | 2384 | 175.3 | 344.9 | -49% |
| 219 | [`ssh-config`](https://github.com/Blood-Libs/ssh-config) | `v0.1.0` | 2.123 | 25.023 | **Blood 11.79×** | 2680 | 3824 | 256.5 | 549.1 | -53% |
| 220 | [`lha-archive`](https://github.com/Blood-Libs/lha-archive) | `v0.1.0` | 1.246 | 2.899 | **Blood 2.33×** | 1900 | 2436 | 184.7 | 326.8 | -43% |
| 221 | [`mp3-audio`](https://github.com/Blood-Libs/mp3-audio) | `v0.1.0` | 10.135 | 16.081 | **Blood 1.59×** | 1912 | 2936 | 245.7 | 376.7 | -35% |
| 222 | [`3mf-cad`](https://github.com/Blood-Libs/3mf-cad) | `v0.1.0` | 0.912 | 5.263 | **Blood 5.77×** | 3752 | 2776 | 325.5 | 714.3 | -54% |
| 223 | [`bvh-mocap`](https://github.com/Blood-Libs/bvh-mocap) | `v0.1.0` | 0.495 | 1.197 | **Blood 2.42×** | 1892 | 2500 | 157.6 | 357.7 | -56% |
| 224 | [`diameter-wire`](https://github.com/Blood-Libs/diameter-wire) | `v0.1.0` | 0.110 | 0.474 | **Blood 4.30×** | 1880 | 2520 | 152.4 | 567.7 | -73% |
| 225 | [`vpk-wad`](https://github.com/Blood-Libs/vpk-wad) | `v0.1.0` | 0.199 | 0.197 | Rust 1.01× | 2108 | 2168 | 159.5 | 334.9 | -52% |
| 226 | [`java-properties`](https://github.com/Blood-Libs/java-properties) | `v0.1.0` | 0.261 | 5.557 | **Blood 21.30×** | 1908 | 3804 | 163.9 | 1829.7 | -91% |
| 227 | [`gettext-po-mo`](https://github.com/Blood-Libs/gettext-po-mo) | `v0.1.0` | 0.288 | 1.898 | **Blood 6.59×** | 1912 | 3320 | 176.7 | 389.3 | -55% |
| 228 | [`cyclonedx-sbom`](https://github.com/Blood-Libs/cyclonedx-sbom) | `v0.1.0` | 0.619 | 1.876 | **Blood 3.03×** | 3452 | 8084 | 302.0 | 3699.4 | -92% |
| 229 | [`sarif-report`](https://github.com/Blood-Libs/sarif-report) | `v0.1.0` | 0.367 | 1.309 | **Blood 3.56×** | 2200 | 6016 | 267.5 | 962.8 | -72% |
| 230 | [`msi-installer`](https://github.com/Blood-Libs/msi-installer) | `v0.1.0` | 0.296 | 0.464 | **Blood 1.57×** | 1852 | 2876 | 189.8 | 649.8 | -71% |
| 231 | [`docx-ooxml`](https://github.com/Blood-Libs/docx-ooxml) | `v0.1.0` | 0.886 | 4.445 | **Blood 5.02×** | 4504 | 9616 | 310.9 | 1125.1 | -72% |
| 232 | [`git-conventional`](https://github.com/Blood-Libs/git-conventional) | `v0.1.0` | 0.318 | 0.714 | **Blood 2.25×** | 1896 | 2224 | 161.6 | 316.9 | -49% |
| 233 | [`har-archive`](https://github.com/Blood-Libs/har-archive) | `v0.1.0` | 0.443 | 1.840 | **Blood 4.15×** | 1932 | 9460 | 245.3 | 610.3 | -60% |
| 234 | [`fstab-table`](https://github.com/Blood-Libs/fstab-table) | `v0.1.0` | 0.387 | 2.669 | **Blood 6.89×** | 1816 | 4184 | 160.8 | 319.6 | -50% |
| 235 | [`codeowners`](https://github.com/Blood-Libs/codeowners) | `v0.1.0` | 0.499 | 10.414 | **Blood 20.86×** | 1832 | 3320 | 171.6 | 1037.9 | -83% |
| 236 | [`ods-spreadsheet`](https://github.com/Blood-Libs/ods-spreadsheet) | `v0.1.0` | 0.980 | 2.677 | **Blood 2.73×** | 4000 | 5084 | 326.8 | 1135.1 | -71% |
| 237 | [`opml-outline`](https://github.com/Blood-Libs/opml-outline) | `v0.1.0` | 0.325 | 0.953 | **Blood 2.93×** | 1932 | 3264 | 190.9 | 380.7 | -50% |
| 238 | [`nifti-neuro`](https://github.com/Blood-Libs/nifti-neuro) | `v0.1.0` | 0.056 | 0.184 | **Blood 3.29×** | 1896 | 2732 | 151.0 | 316.4 | -52% |
| 239 | [`bacnet-wire`](https://github.com/Blood-Libs/bacnet-wire) | `v0.1.0` | 0.282 | 0.485 | **Blood 1.72×** | 1888 | 2384 | 166.0 | 356.0 | -53% |
| 240 | [`android-abxml`](https://github.com/Blood-Libs/android-abxml) | `v0.1.0` | 0.678 | 1.195 | **Blood 1.76×** | 1920 | 2928 | 214.1 | 720.2 | -70% |
| 241 | [`sgf-go`](https://github.com/Blood-Libs/sgf-go) | `v0.1.0` | 0.456 | 4.514 | **Blood 9.91×** | 1904 | 13448 | 201.7 | 391.6 | -48% |
| 242 | [`fastcgi-wire`](https://github.com/Blood-Libs/fastcgi-wire) | `v0.1.0` | 0.239 | 0.313 | **Blood 1.31×** | 1872 | 2396 | 147.1 | 300.4 | -51% |
| 243 | [`nginx-config`](https://github.com/Blood-Libs/nginx-config) | `v0.1.0` | 0.255 | 4.493 | **Blood 17.61×** | 1896 | 4512 | 156.5 | 666.6 | -77% |
| 244 | [`magic-infer`](https://github.com/Blood-Libs/magic-infer) | `v0.1.0` | 0.085 | 0.257 | **Blood 3.00×** | 1832 | 2260 | 174.1 | 326.2 | -47% |
| 245 | [`resolv-conf`](https://github.com/Blood-Libs/resolv-conf) | `v0.1.0` | 0.179 | 0.452 | **Blood 2.53×** | 1828 | 2208 | 164.8 | 323.2 | -49% |
| 246 | [`cobs-framing`](https://github.com/Blood-Libs/cobs-framing) | `v0.1.0` | 0.920 | 1.187 | **Blood 1.29×** | 1904 | 2416 | 149.8 | 302.0 | -50% |
| 247 | [`public-suffix`](https://github.com/Blood-Libs/public-suffix) | `v0.1.0` | 0.786 | 1.342 | **Blood 1.71×** | 1856 | 2700 | 154.0 | 323.7 | -52% |
| 248 | [`oci-spec`](https://github.com/Blood-Libs/oci-spec) | `v0.1.0` | 0.542 | 0.649 | **Blood 1.20×** | 2188 | 3556 | 254.6 | 2179.1 | -88% |
| 249 | [`git-mailmap`](https://github.com/Blood-Libs/git-mailmap) | `v0.1.0` | 0.430 | 0.812 | **Blood 1.89×** | 2368 | 2748 | 159.6 | 409.4 | -61% |
| 250 | [`proguard-map`](https://github.com/Blood-Libs/proguard-map) | `v0.1.0` | 0.688 | 2.037 | **Blood 2.96×** | 3172 | 5008 | 343.2 | 430.3 | -20% |
| 251 | [`grok-patterns`](https://github.com/Blood-Libs/grok-patterns) | `v0.1.0` | 5.015 | 2.485 | Rust 2.02× | 2684 | 4044 | 797.3 | 1828.5 | -56% |
| 252 | [`devicetree-fdt`](https://github.com/Blood-Libs/devicetree-fdt) | `v0.1.0` | 0.420 | 0.547 | **Blood 1.30×** | 1916 | 2136 | 173.3 | 334.8 | -48% |
| 253 | [`smbios-dmi`](https://github.com/Blood-Libs/smbios-dmi) | `v0.1.0` | 0.170 | 0.706 | **Blood 4.16×** | 1908 | 2244 | 186.6 | 318.0 | -41% |
| 254 | [`netrc-auth`](https://github.com/Blood-Libs/netrc-auth) | `v0.1.0` | 0.201 | 1.142 | **Blood 5.67×** | 1868 | 2224 | 156.1 | 310.4 | -50% |
| 255 | [`mavlink-wire`](https://github.com/Blood-Libs/mavlink-wire) | `v0.1.0` | 0.268 | 0.383 | **Blood 1.43×** | 1860 | 2412 | 152.0 | 382.6 | -60% |
| 256 | [`logfmt-kv`](https://github.com/Blood-Libs/logfmt-kv) | `v0.1.0` | 0.270 | 1.304 | **Blood 4.82×** | 1864 | 2264 | 152.8 | 301.4 | -49% |
| 257 | [`deb822-dpkg`](https://github.com/Blood-Libs/deb822-dpkg) | `v0.1.0` | 0.282 | 1.943 | **Blood 6.88×** | 1888 | 4756 | 164.2 | 1707.6 | -90% |
| 258 | [`ublox-ubx`](https://github.com/Blood-Libs/ublox-ubx) | `v0.1.0` | 0.124 | 0.159 | **Blood 1.28×** | 1856 | 2240 | 147.8 | 327.2 | -55% |
| 259 | [`edid-display`](https://github.com/Blood-Libs/edid-display) | `v0.1.0` | 0.083 | 0.204 | **Blood 2.44×** | 1896 | 2276 | 146.5 | 310.1 | -53% |
| 260 | [`someip-wire`](https://github.com/Blood-Libs/someip-wire) | `v0.1.0` | 0.193 | 0.210 | **Blood 1.09×** | 1896 | 2184 | 151.3 | 311.8 | -51% |
| 261 | [`fb2-ebook`](https://github.com/Blood-Libs/fb2-ebook) | `v0.1.0` | 0.331 | 1.679 | **Blood 5.08×** | 2188 | 2972 | 244.4 | 942.3 | -74% |
| 262 | [`alpm-pkg`](https://github.com/Blood-Libs/alpm-pkg) | `v0.1.0` | 0.266 | 6.792 | **Blood 25.57×** | 1900 | 3328 | 178.7 | 1236.5 | -86% |
| 263 | [`mt940-swift`](https://github.com/Blood-Libs/mt940-swift) | `v0.1.0` | 0.506 | 11.627 | **Blood 23.00×** | 1888 | 3920 | 174.8 | 503.0 | -65% |
| 264 | [`musicxml`](https://github.com/Blood-Libs/musicxml) | `v0.1.0` | 0.345 | 1.802 | **Blood 5.23×** | 1860 | 11596 | 222.0 | 1998.4 | -89% |
| 265 | [`ipnet-cidr`](https://github.com/Blood-Libs/ipnet-cidr) | `v0.1.0` | 0.599 | 1.068 | **Blood 1.78×** | 2104 | 2372 | 210.0 | 334.5 | -37% |
| 266 | [`humantime`](https://github.com/Blood-Libs/humantime) | `v0.1.0` | 0.300 | 0.838 | **Blood 2.79×** | 1872 | 2156 | 156.3 | 316.0 | -51% |
| 267 | [`borsh-codec`](https://github.com/Blood-Libs/borsh-codec) | `v0.1.0` | 0.335 | 0.520 | **Blood 1.55×** | 1860 | 2224 | 154.3 | 321.0 | -52% |
| 268 | [`http-range`](https://github.com/Blood-Libs/http-range) | `v0.1.0` | 0.212 | 0.401 | **Blood 1.89×** | 1872 | 2204 | 150.9 | 307.9 | -51% |
| 269 | [`bytesize`](https://github.com/Blood-Libs/bytesize) | `v0.1.0` | 0.779 | 2.910 | **Blood 3.74×** | 1912 | 2120 | 150.8 | 331.5 | -55% |
| 270 | [`scale-codec`](https://github.com/Blood-Libs/scale-codec) | `v0.1.0` | 0.326 | 0.516 | **Blood 1.59×** | 1880 | 2196 | 157.1 | 314.4 | -50% |
| 271 | [`eth-rlp`](https://github.com/Blood-Libs/eth-rlp) | `v0.1.0` | 0.544 | 0.528 | Rust 1.03× | 1864 | 2144 | 209.0 | 338.4 | -38% |
| 272 | [`bip39-mnemonic`](https://github.com/Blood-Libs/bip39-mnemonic) | `v0.1.0` | 5.492 | 9.120 | **Blood 1.66×** | 1600 | 2164 | 200.0 | 432.8 | -54% |
| 273 | [`woothee-ua`](https://github.com/Blood-Libs/woothee-ua) | `v0.1.0` | 0.329 | 1.778 | **Blood 5.41×** | 1936 | 4968 | 200.4 | 1758.7 | -89% |
| 274 | [`http-cache-policy`](https://github.com/Blood-Libs/http-cache-policy) | `v0.1.0` | 0.214 | 1.247 | **Blood 5.84×** | 2164 | 2456 | 239.9 | 452.8 | -47% |
| 275 | [`heck-case`](https://github.com/Blood-Libs/heck-case) | `v0.1.0` | 6.218 | 20.564 | **Blood 3.31×** | 2128 | 2124 | 178.6 | 333.0 | -46% |
| 276 | [`email-address`](https://github.com/Blood-Libs/email-address) | `v0.1.0` | 0.779 | 2.418 | **Blood 3.10×** | 1884 | 2184 | 155.7 | 310.9 | -50% |
| 277 | [`data-url`](https://github.com/Blood-Libs/data-url) | `v0.1.0` | 0.191 | 0.411 | **Blood 2.15×** | 1892 | 2424 | 170.8 | 316.3 | -46% |
| 278 | [`deunicode`](https://github.com/Blood-Libs/deunicode) | `v0.1.0` | 0.478 | 0.858 | **Blood 1.79×** | 2228 | 2484 | 471.5 | 765.5 | -38% |
| 279 | [`snowball-stemmer`](https://github.com/Blood-Libs/snowball-stemmer) | `v0.1.0` | 3.911 | 3.722 | Rust 1.05× | 1880 | 2180 | 217.8 | 401.7 | -46% |
| 280 | [`cvss-score`](https://github.com/Blood-Libs/cvss-score) | `v0.1.0` | 0.700 | 7.177 | **Blood 10.25×** | 1900 | 2836 | 183.4 | 389.2 | -53% |
| 281 | [`whatlang`](https://github.com/Blood-Libs/whatlang) | `v0.1.0` | 5.319 | 35.084 | **Blood 6.60×** | 2204 | 2664 | 268.9 | 556.6 | -52% |
| 282 | [`ssri-integrity`](https://github.com/Blood-Libs/ssri-integrity) | `v0.1.0` | 0.887 | 1.135 | **Blood 1.28×** | 1872 | 2488 | 274.1 | 389.2 | -30% |
| 283 | [`eui48-mac`](https://github.com/Blood-Libs/eui48-mac) | `v0.1.0` | 0.024 | 8.976 | **Blood 369.28×** | 1608 | 3212 | 147.1 | 1657.2 | -91% |
| 284 | [`osc-wire`](https://github.com/Blood-Libs/osc-wire) | `v0.1.0` | 0.394 | 1.334 | **Blood 3.38×** | 1912 | 2236 | 156.3 | 315.5 | -50% |
| 285 | [`sqids`](https://github.com/Blood-Libs/sqids) | `v0.1.0` | 10.293 | 36.674 | **Blood 3.56×** | 1892 | 2152 | 168.6 | 396.4 | -57% |
| 286 | [`eth-ssz`](https://github.com/Blood-Libs/eth-ssz) | `v0.1.0` | 1.081 | 5.641 | **Blood 5.22×** | 1888 | 2212 | 183.6 | 349.3 | -47% |
| 287 | [`garmin-fit`](https://github.com/Blood-Libs/garmin-fit) | `v0.1.0` | 0.859 | 11.022 | **Blood 12.83×** | 1896 | 19164 | 169.0 | 1792.9 | -91% |
| 288 | [`zxcvbn`](https://github.com/Blood-Libs/zxcvbn) | `v0.1.0` | 6.191 | 32.421 | **Blood 5.24×** | 2760 | 10620 | 1182.9 | 2924.1 | -60% |
| 289 | [`eth-abi`](https://github.com/Blood-Libs/eth-abi) | `v0.1.0` | 0.282 | 0.640 | **Blood 2.27×** | 1852 | 2192 | 191.7 | 342.2 | -44% |
| 290 | [`content-disposition`](https://github.com/Blood-Libs/content-disposition) | `v0.1.0` | 0.404 | 1.296 | **Blood 3.21×** | 1868 | 2460 | 166.8 | 552.2 | -70% |
| 291 | [`bip32-hd`](https://github.com/Blood-Libs/bip32-hd) | `v0.1.0` | 1.073 | 3.907 | **Blood 3.64×** | 1960 | 2144 | 282.4 | 464.4 | -39% |
| 292 | [`git-url-parse`](https://github.com/Blood-Libs/git-url-parse) | `v0.1.0` | 0.070 | 0.823 | **Blood 11.71×** | 1692 | 2224 | 163.4 | 564.1 | -71% |
| 293 | [`cookie`](https://github.com/Blood-Libs/cookie) | `v0.1.0` | 0.421 | 0.918 | **Blood 2.18×** | 2152 | 2200 | 226.2 | 421.4 | -46% |
| 294 | [`mediatype`](https://github.com/Blood-Libs/mediatype) | `v0.1.0` | 1.064 | 2.554 | **Blood 2.40×** | 2000 | 2540 | 175.4 | 317.3 | -45% |
| 295 | [`pem-rfc7468`](https://github.com/Blood-Libs/pem-rfc7468) | `v0.1.0` | 0.580 | 1.756 | **Blood 3.03×** | 2176 | 2736 | 169.2 | 322.3 | -48% |
| 296 | [`asn1-der`](https://github.com/Blood-Libs/asn1-der) | `v0.1.0` | 0.463 | 0.764 | **Blood 1.65×** | 1924 | 2388 | 198.2 | 411.4 | -52% |
| 297 | [`strsim`](https://github.com/Blood-Libs/strsim) | `v0.1.0` | 6.312 | 20.997 | **Blood 3.33×** | 1624 | 2232 | 217.0 | 326.9 | -34% |
| 298 | [`glob-match`](https://github.com/Blood-Libs/glob-match) | `v0.1.0` | 0.649 | 1.325 | **Blood 2.04×** | 1628 | 1972 | 172.9 | 305.6 | -43% |
| 299 | [`unicode-bidi`](https://github.com/Blood-Libs/unicode-bidi) | `v0.1.0` | 0.443 | 1.116 | **Blood 2.52×** | 1656 | 1936 | 204.3 | 351.4 | -42% |
| 300 | [`aho-corasick`](https://github.com/Blood-Libs/aho-corasick) | `v0.1.0` | 0.835 | 1.127 | **Blood 1.35×** | 2408 | 2780 | 202.5 | 543.3 | -63% |
| 301 | [`x509-parser`](https://github.com/Blood-Libs/x509-parser) | `v0.1.0` | 0.441 | 0.834 | **Blood 1.89×** | 1904 | 2508 | 181.8 | 447.9 | -59% |
| 302 | [`cid-multihash`](https://github.com/Blood-Libs/cid-multihash) | `v0.1.0` | 0.465 | 0.813 | **Blood 1.75×** | 1688 | 2008 | 194.6 | 387.8 | -50% |
| 303 | [`crc-catalog`](https://github.com/Blood-Libs/crc-catalog) | `v0.1.0` | 0.416 | 3.223 | **Blood 7.76×** | 2132 | 2216 | 397.1 | 311.0 | +28% |
| 304 | [`data-encoding`](https://github.com/Blood-Libs/data-encoding) | `v0.1.0` | 0.494 | 0.615 | **Blood 1.24×** | 1860 | 2448 | 205.5 | 380.7 | -46% |
| 305 | [`weezl-lzw`](https://github.com/Blood-Libs/weezl-lzw) | `v0.1.0` | 2.648 | 4.021 | **Blood 1.52×** | 2616 | 3164 | 194.6 | 339.6 | -43% |
| 306 | [`scrypt`](https://github.com/Blood-Libs/scrypt) | `v0.1.0` | 6.398 | 6.516 | **Blood 1.02×** | 2652 | 3696 | 186.8 | 317.5 | -41% |
| 307 | [`bcrypt`](https://github.com/Blood-Libs/bcrypt) | `v0.1.0` | 16.450 | 19.349 | **Blood 1.18×** | 1664 | 1924 | 165.0 | 320.6 | -49% |
| 308 | [`shellexpand`](https://github.com/Blood-Libs/shellexpand) | `v0.1.0` | 0.847 | 1.283 | **Blood 1.51×** | 1820 | 2180 | 160.6 | 315.1 | -49% |
| 309 | [`mime-guess`](https://github.com/Blood-Libs/mime-guess) | `v0.1.0` | 0.418 | 0.970 | **Blood 2.32×** | 1916 | 2428 | 237.8 | 615.3 | -61% |
| 310 | [`urlpattern`](https://github.com/Blood-Libs/urlpattern) | `v0.1.0` | 0.597 | 7.448 | **Blood 12.47×** | 2200 | 8016 | 333.8 | 2057.4 | -84% |
| 311 | [`ryu`](https://github.com/Blood-Libs/ryu) | `v0.1.0` | 0.651 | 0.686 | **Blood 1.05×** | 1856 | 1972 | 166.0 | 316.2 | -48% |
| 312 | [`fast-float`](https://github.com/Blood-Libs/fast-float) | `v0.1.0` | 1.721 | 1.702 | Rust 1.01× | 1820 | 2176 | 163.6 | 319.0 | -49% |
| 313 | [`num-bigint`](https://github.com/Blood-Libs/num-bigint) | `v0.1.0` | 0.715 | 0.996 | **Blood 1.39×** | 1848 | 2040 | 221.9 | 402.1 | -45% |
| 314 | [`form-urlencoded`](https://github.com/Blood-Libs/form-urlencoded) | `v0.1.0` | 1.112 | 2.114 | **Blood 1.90×** | 2140 | 2564 | 161.6 | 304.5 | -47% |
| 315 | [`xxhash`](https://github.com/Blood-Libs/xxhash) | `v0.1.0` | 0.561 | 0.528 | Rust 1.06× | 2176 | 2384 | 181.3 | 336.5 | -46% |
| 316 | [`html-escape`](https://github.com/Blood-Libs/html-escape) | `v0.1.0` | 0.500 | 0.663 | **Blood 1.33×** | 1932 | 2544 | 211.3 | 493.7 | -57% |
| 317 | [`node-semver`](https://github.com/Blood-Libs/node-semver) | `v0.1.0` | 0.815 | 1.281 | **Blood 1.57×** | 1872 | 2272 | 215.8 | 373.8 | -42% |
| 318 | [`serde-qs`](https://github.com/Blood-Libs/serde-qs) | `v0.1.0` | 0.845 | 1.318 | **Blood 1.56×** | 1608 | 2512 | 221.1 | 506.0 | -56% |
| 319 | [`pkcs8-spki`](https://github.com/Blood-Libs/pkcs8-spki) | `v0.1.0` | 0.270 | 0.579 | **Blood 2.15×** | 1928 | 2404 | 187.9 | 393.0 | -52% |
| 320 | [`mustache`](https://github.com/Blood-Libs/mustache) | `v0.1.0` | 0.295 | 0.674 | **Blood 2.29×** | 2664 | 3232 | 303.1 | 404.9 | -25% |
| 321 | [`miniz-oxide`](https://github.com/Blood-Libs/miniz-oxide) | `v0.1.0` | 0.376 | 0.386 | **Blood 1.03×** | 2120 | 3528 | 210.1 | 347.2 | -39% |
| 322 | [`dotenvy`](https://github.com/Blood-Libs/dotenvy) | `v0.1.0` | 0.205 | 1.002 | **Blood 4.88×** | 1932 | 2224 | 179.6 | 325.9 | -45% |
| 323 | [`aws-sigv4`](https://github.com/Blood-Libs/aws-sigv4) | `v0.1.0` | 0.581 | 1.009 | **Blood 1.74×** | 2140 | 2420 | 254.6 | 499.2 | -49% |
| 324 | [`json-patch`](https://github.com/Blood-Libs/json-patch) | `v0.1.0` | 1.183 | 1.855 | **Blood 1.57×** | 2700 | 3388 | 300.1 | 450.5 | -33% |
| 325 | [`chacha20poly1305`](https://github.com/Blood-Libs/chacha20poly1305) | `v0.1.0` | 4.074 | 3.881 | Rust 1.05× | 1888 | 2228 | 159.3 | 330.4 | -52% |
| 326 | [`typed-path`](https://github.com/Blood-Libs/typed-path) | `v0.1.0` | 2.649 | 5.545 | **Blood 2.09×** | 1856 | 2220 | 199.5 | 330.6 | -40% |
| 327 | [`kurbo`](https://github.com/Blood-Libs/kurbo) | `v0.1.0` | 0.871 | 0.765 | Rust 1.14× | 2180 | 2180 | 244.1 | 410.9 | -41% |
| 328 | [`statrs`](https://github.com/Blood-Libs/statrs) | `v0.1.0` | 1.228 | 1.235 | **Blood 1.01×** | 1920 | 2860 | 228.7 | 391.9 | -42% |
| 329 | [`rustfft`](https://github.com/Blood-Libs/rustfft) | `v0.1.0` | 4.383 | 1.971 | Rust 2.22× | 2940 | 3900 | 270.8 | 1144.3 | -76% |
| 330 | [`multiaddr`](https://github.com/Blood-Libs/multiaddr) | `v0.1.0` | 0.835 | 2.208 | **Blood 2.64×** | 1916 | 2240 | 258.7 | 459.1 | -44% |
| 331 | [`memchr`](https://github.com/Blood-Libs/memchr) | `v0.1.0` | 0.908 | 1.643 | **Blood 1.81×** | 3208 | 3520 | 176.9 | 328.3 | -46% |
| 332 | [`sha3`](https://github.com/Blood-Libs/sha3) | `v0.1.0` | 1.887 | 2.008 | **Blood 1.06×** | 1640 | 1896 | 161.0 | 330.3 | -51% |
| 333 | [`blake2`](https://github.com/Blood-Libs/blake2) | `v0.1.0` | 4.947 | 2.417 | Rust 2.05× | 1656 | 2160 | 189.0 | 323.2 | -42% |
| 334 | [`aes-gcm-siv`](https://github.com/Blood-Libs/aes-gcm-siv) | `v0.1.0` | 2.411 | 0.515 | Rust 4.68× | 1636 | 1956 | 169.6 | 363.9 | -53% |
| 335 | [`spade`](https://github.com/Blood-Libs/spade) | `v0.1.0` | 1.671 | 0.749 | Rust 2.23× | 2172 | 2436 | 213.0 | 470.1 | -55% |
| 336 | [`ammonia`](https://github.com/Blood-Libs/ammonia) | `v0.1.0` | 0.611 | 1.891 | **Blood 3.09×** | 2368 | 3824 | 496.3 | 1632.6 | -70% |
| 337 | [`phonenumber`](https://github.com/Blood-Libs/phonenumber) | `v0.1.0` | 0.541 | 933.717 | **Blood 1725.59×** | 1704 | 23572 | 302.8 | 2943.2 | -90% |
| 338 | [`linkify`](https://github.com/Blood-Libs/linkify) | `v0.1.0` | 0.323 | 0.521 | **Blood 1.61×** | 1908 | 2392 | 156.1 | 313.0 | -50% |
| 339 | [`xorf`](https://github.com/Blood-Libs/xorf) | `v0.1.0` | 2.827 | 3.447 | **Blood 1.22×** | 4680 | 6420 | 168.7 | 327.0 | -48% |
| 340 | [`reed-solomon`](https://github.com/Blood-Libs/reed-solomon) | `v0.1.0` | 1.121 | 1.162 | **Blood 1.04×** | 2168 | 2992 | 210.1 | 449.9 | -53% |

</details>

<details>
<summary><strong>Expand all 340 WASM32 freestanding results</strong></summary>

| # | Library | Blood ms | Rust ms | Faster | Blood `Oz` gz | Rust `Oz` gz | Δ `Oz` gz |
|---:|---|---:|---:|---|---:|---:|---:|
| 01 | [`minijinja`](https://github.com/Blood-Libs/minijinja) | 0.303 | 0.678 | **Blood 2.23×** | **182.1 KiB** | 229.3 KiB | -21% |
| 02 | [`jsonschema`](https://github.com/Blood-Libs/jsonschema) | 0.971 | N/A | **Blood only** | **292.8 KiB** | N/A | N/A |
| 03 | [`cel`](https://github.com/Blood-Libs/cel) | 3.698 | 10.977 | **Blood 2.97×** | **264.9 KiB** | 493.5 KiB | -46% |
| 04 | [`xlsx`](https://github.com/Blood-Libs/xlsx) | 2.380 | N/A | **Blood only** | **214.3 KiB** | N/A | N/A |
| 05 | [`mail-parser`](https://github.com/Blood-Libs/mail-parser) | 1.056 | 0.945 | Rust 1.12× | **83.6 KiB** | 121.0 KiB | -31% |
| 06 | [`web-feeds`](https://github.com/Blood-Libs/web-feeds) | 1.301 | N/A | **Blood only** | **177.4 KiB** | N/A | N/A |
| 07 | [`sqlparser`](https://github.com/Blood-Libs/sqlparser) | 1.563 | 6.746 | **Blood 4.32×** | **56.8 KiB** | 464.2 KiB | -88% |
| 08 | [`taffy`](https://github.com/Blood-Libs/taffy) | 0.470 | 0.506 | **Blood 1.08×** | **49.7 KiB** | 96.5 KiB | -48% |
| 09 | [`rrule`](https://github.com/Blood-Libs/rrule) | 1.044 | N/A | **Blood only** | **68.2 KiB** | N/A | N/A |
| 10 | [`acp`](https://github.com/Blood-Libs/acp) | 1.464 | 2.321 | **Blood 1.59×** | **169.3 KiB** | 222.0 KiB | -24% |
| 11 | [`tantivy`](https://github.com/Blood-Libs/tantivy) | 2.122 | N/A | **Blood only** | **130.2 KiB** | N/A | N/A |
| 12 | [`oxc-parser`](https://github.com/Blood-Libs/oxc-parser) | 1.615 | 0.954 | Rust 1.69× | **80.6 KiB** | 217.5 KiB | -63% |
| 13 | [`geo-rstar`](https://github.com/Blood-Libs/geo-rstar) | 1.561 | 2.399 | **Blood 1.54×** | **19.2 KiB** | 27.9 KiB | -31% |
| 14 | [`xml-encoding`](https://github.com/Blood-Libs/xml-encoding) | 1.825 | 1.389 | Rust 1.31× | **87.7 KiB** | 155.1 KiB | -43% |
| 15 | [`jaq`](https://github.com/Blood-Libs/jaq) | 0.967 | 13.462 | **Blood 13.91×** | **423.3 KiB** | 221.8 KiB | +91% |
| 16 | [`whatwg-url`](https://github.com/Blood-Libs/whatwg-url) | 1.556 | 2.142 | **Blood 1.38×** | **41.9 KiB** | 83.3 KiB | -50% |
| 17 | [`tiktoken`](https://github.com/Blood-Libs/tiktoken) | 1.663 | 8.588 | **Blood 5.16×** | **50.8 KiB** | 345.5 KiB | -85% |
| 18 | [`graphql-parser`](https://github.com/Blood-Libs/graphql-parser) | 1.352 | 3.427 | **Blood 2.54×** | **55.1 KiB** | 87.7 KiB | -37% |
| 19 | [`hcl`](https://github.com/Blood-Libs/hcl) | 1.427 | 2.123 | **Blood 1.49×** | **65.0 KiB** | 108.7 KiB | -40% |
| 20 | [`qrcode`](https://github.com/Blood-Libs/qrcode) | 1.625 | 126.742 | **Blood 77.98×** | **18.3 KiB** | 21.0 KiB | -13% |
| 21 | [`wasmparser`](https://github.com/Blood-Libs/wasmparser) | 0.906 | 1.416 | **Blood 1.56×** | **39.8 KiB** | 102.5 KiB | -61% |
| 22 | [`fst`](https://github.com/Blood-Libs/fst) | 5.101 | 11.786 | **Blood 2.31×** | **60.7 KiB** | 52.4 KiB | +16% |
| 23 | [`jsonpath`](https://github.com/Blood-Libs/jsonpath) | 0.830 | 4.340 | **Blood 5.23×** | **222.3 KiB** | 351.7 KiB | -37% |
| 24 | [`uuid-ulid`](https://github.com/Blood-Libs/uuid-ulid) | 1.013 | 1.202 | **Blood 1.19×** | **9.5 KiB** | 12.7 KiB | -25% |
| 25 | [`zstd`](https://github.com/Blood-Libs/zstd) | 0.419 | 1.021 | **Blood 2.44×** | **24.7 KiB** | 46.3 KiB | -47% |
| 26 | [`fluent`](https://github.com/Blood-Libs/fluent) | 0.137 | 0.147 | **Blood 1.07×** | **84.2 KiB** | 69.3 KiB | +21% |
| 27 | [`unicode-text`](https://github.com/Blood-Libs/unicode-text) | 0.223 | 0.762 | **Blood 3.42×** | **85.8 KiB** | 112.5 KiB | -24% |
| 28 | [`kdl`](https://github.com/Blood-Libs/kdl) | 0.893 | 20.030 | **Blood 22.44×** | **57.7 KiB** | 84.6 KiB | -32% |
| 29 | [`crdt`](https://github.com/Blood-Libs/crdt) | 0.409 | 2.376 | **Blood 5.81×** | **19.9 KiB** | 25.9 KiB | -23% |
| 30 | [`promql`](https://github.com/Blood-Libs/promql) | 1.527 | N/A | **Blood only** | **215.6 KiB** | N/A | N/A |
| 31 | [`ron`](https://github.com/Blood-Libs/ron) | 1.046 | 2.039 | **Blood 1.95×** | **57.3 KiB** | 74.0 KiB | -23% |
| 32 | [`handlebars`](https://github.com/Blood-Libs/handlebars) | 0.390 | 0.456 | **Blood 1.17×** | **98.8 KiB** | 100.9 KiB | -2% |
| 33 | [`calcard`](https://github.com/Blood-Libs/calcard) | 0.284 | N/A | **Blood only** | **75.9 KiB** | N/A | N/A |
| 34 | [`bson`](https://github.com/Blood-Libs/bson) | 0.262 | N/A | **Blood only** | **25.1 KiB** | N/A | N/A |
| 35 | [`jmespath`](https://github.com/Blood-Libs/jmespath) | 0.416 | 0.215 | Rust 1.93× | **136.3 KiB** | 56.5 KiB | +141% |
| 36 | [`base58-bech32`](https://github.com/Blood-Libs/base58-bech32) | 0.547 | 1.890 | **Blood 3.45×** | **14.8 KiB** | 22.5 KiB | -34% |
| 37 | [`postcard`](https://github.com/Blood-Libs/postcard) | 0.230 | 0.248 | **Blood 1.08×** | **13.9 KiB** | 11.4 KiB | +21% |
| 38 | [`avro`](https://github.com/Blood-Libs/avro) | 0.120 | 0.322 | **Blood 2.69×** | **79.7 KiB** | 160.8 KiB | -50% |
| 39 | [`liquid`](https://github.com/Blood-Libs/liquid) | 0.462 | 2.157 | **Blood 4.66×** | **138.0 KiB** | 477.3 KiB | -71% |
| 40 | [`casbin`](https://github.com/Blood-Libs/casbin) | 0.068 | N/A | **Blood only** | **283.9 KiB** | N/A | N/A |
| 41 | [`prql`](https://github.com/Blood-Libs/prql) | 1.678 | N/A | **Blood only** | **147.2 KiB** | N/A | N/A |
| 42 | [`json5`](https://github.com/Blood-Libs/json5) | 0.175 | 0.480 | **Blood 2.74×** | **37.5 KiB** | 40.7 KiB | -8% |
| 43 | [`textwrap`](https://github.com/Blood-Libs/textwrap) | 3.006 | 2.757 | Rust 1.09× | **23.7 KiB** | 25.3 KiB | -7% |
| 44 | [`spdx`](https://github.com/Blood-Libs/spdx) | 0.287 | 0.217 | Rust 1.32× | **28.5 KiB** | 40.0 KiB | -29% |
| 45 | [`html5`](https://github.com/Blood-Libs/html5) | 2.040 | 3.733 | **Blood 1.83×** | **71.4 KiB** | 189.9 KiB | -62% |
| 46 | [`geohash-olc`](https://github.com/Blood-Libs/geohash-olc) | 0.238 | 1.403 | **Blood 5.90×** | **12.1 KiB** | 23.8 KiB | -49% |
| 47 | [`raft`](https://github.com/Blood-Libs/raft) | 0.137 | N/A | **Blood only** | **30.4 KiB** | N/A | N/A |
| 48 | [`rego`](https://github.com/Blood-Libs/rego) | 0.426 | 7.667 | **Blood 18.00×** | **370.4 KiB** | 403.9 KiB | -8% |
| 49 | [`jsonnet`](https://github.com/Blood-Libs/jsonnet) | 0.521 | 1.431 | **Blood 2.74×** | **256.4 KiB** | 439.2 KiB | -42% |
| 50 | [`ion`](https://github.com/Blood-Libs/ion) | 0.878 | 1.256 | **Blood 1.43×** | **65.6 KiB** | 142.3 KiB | -54% |
| 51 | [`ini`](https://github.com/Blood-Libs/ini) | 1.096 | 0.786 | Rust 1.39× | **16.7 KiB** | 27.0 KiB | -38% |
| 52 | [`sexpr-edn`](https://github.com/Blood-Libs/sexpr-edn) | 0.566 | 0.920 | **Blood 1.63×** | **47.5 KiB** | 74.9 KiB | -37% |
| 53 | [`uri-template`](https://github.com/Blood-Libs/uri-template) | 0.023 | 0.061 | **Blood 2.70×** | **27.7 KiB** | 40.2 KiB | -31% |
| 54 | [`phf`](https://github.com/Blood-Libs/phf) | 0.088 | 0.180 | **Blood 2.05×** | **15.9 KiB** | 12.2 KiB | +31% |
| 55 | [`wkt-wkb`](https://github.com/Blood-Libs/wkt-wkb) | 0.172 | 0.193 | **Blood 1.12×** | **28.0 KiB** | 32.7 KiB | -14% |
| 56 | [`ssh-key`](https://github.com/Blood-Libs/ssh-key) | 0.092 | 0.108 | **Blood 1.18×** | **19.8 KiB** | 40.2 KiB | -51% |
| 57 | [`cddl`](https://github.com/Blood-Libs/cddl) | 0.895 | N/A | **Blood only** | **322.2 KiB** | N/A | N/A |
| 58 | [`biblatex`](https://github.com/Blood-Libs/biblatex) | 0.235 | 0.877 | **Blood 3.73×** | **82.6 KiB** | 65.8 KiB | +25% |
| 59 | [`pest`](https://github.com/Blood-Libs/pest) | 5.025 | 8.600 | **Blood 1.71×** | **55.5 KiB** | 127.4 KiB | -56% |
| 60 | [`capnp`](https://github.com/Blood-Libs/capnp) | 0.137 | 0.210 | **Blood 1.53×** | **17.9 KiB** | 28.3 KiB | -37% |
| 61 | [`purl-cpe`](https://github.com/Blood-Libs/purl-cpe) | 0.731 | 1.078 | **Blood 1.47×** | **27.7 KiB** | 39.0 KiB | -29% |
| 62 | [`jiff`](https://github.com/Blood-Libs/jiff) | 0.091 | 0.166 | **Blood 1.83×** | **20.0 KiB** | 80.1 KiB | -75% |
| 63 | [`wat`](https://github.com/Blood-Libs/wat) | 1.355 | 2.006 | **Blood 1.48×** | **85.7 KiB** | 139.3 KiB | -39% |
| 64 | [`pep440-pep508`](https://github.com/Blood-Libs/pep440-pep508) | 0.907 | 3.778 | **Blood 4.17×** | **34.1 KiB** | 400.9 KiB | -92% |
| 65 | [`dockerfile`](https://github.com/Blood-Libs/dockerfile) | 2.167 | 2.779 | **Blood 1.28×** | **42.6 KiB** | 314.7 KiB | -86% |
| 66 | [`orgize`](https://github.com/Blood-Libs/orgize) | 1.003 | 3.413 | **Blood 3.40×** | **66.5 KiB** | 81.4 KiB | -18% |
| 67 | [`rhai`](https://github.com/Blood-Libs/rhai) | 5.647 | 4.794 | Rust 1.18× | **182.0 KiB** | 347.4 KiB | -48% |
| 68 | [`syslog-cef`](https://github.com/Blood-Libs/syslog-cef) | 0.464 | 0.507 | **Blood 1.09×** | **13.2 KiB** | 132.0 KiB | -90% |
| 69 | [`fin-ids`](https://github.com/Blood-Libs/fin-ids) | 0.202 | 0.234 | **Blood 1.16×** | **4.1 KiB** | 16.0 KiB | -74% |
| 70 | [`bencode-torrent`](https://github.com/Blood-Libs/bencode-torrent) | 0.346 | 0.465 | **Blood 1.34×** | **8.0 KiB** | 18.7 KiB | -57% |
| 71 | [`starlark`](https://github.com/Blood-Libs/starlark) | 3.725 | N/A | **Blood only** | **181.6 KiB** | N/A | N/A |
| 72 | [`http-sfv`](https://github.com/Blood-Libs/http-sfv) | 1.303 | 1.477 | **Blood 1.13×** | **22.9 KiB** | 26.0 KiB | -12% |
| 73 | [`dns-wire`](https://github.com/Blood-Libs/dns-wire) | 1.224 | 1.513 | **Blood 1.24×** | **26.2 KiB** | 112.3 KiB | -77% |
| 74 | [`wit-parser`](https://github.com/Blood-Libs/wit-parser) | 3.856 | 3.851 | Rust 1.00× | **109.4 KiB** | 132.8 KiB | -18% |
| 75 | [`cose`](https://github.com/Blood-Libs/cose) | 0.971 | 0.944 | Rust 1.03× | **33.9 KiB** | 53.1 KiB | -36% |
| 76 | [`noodles-bio`](https://github.com/Blood-Libs/noodles-bio) | 0.813 | 0.886 | **Blood 1.09×** | **42.9 KiB** | 105.7 KiB | -59% |
| 77 | [`rnix`](https://github.com/Blood-Libs/rnix) | 2.984 | 6.775 | **Blood 2.27×** | **28.8 KiB** | 25.6 KiB | +12% |
| 78 | [`openapi`](https://github.com/Blood-Libs/openapi) | 2.372 | 2.020 | Rust 1.17× | **116.2 KiB** | 162.3 KiB | -28% |
| 79 | [`djot`](https://github.com/Blood-Libs/djot) | 1.467 | 2.183 | **Blood 1.49×** | **60.1 KiB** | 52.2 KiB | +15% |
| 80 | [`midly`](https://github.com/Blood-Libs/midly) | 0.448 | 0.467 | **Blood 1.04×** | **6.8 KiB** | 11.2 KiB | -39% |
| 81 | [`flexbuffers`](https://github.com/Blood-Libs/flexbuffers) | 0.082 | 0.112 | **Blood 1.35×** | **11.8 KiB** | 10.7 KiB | +10% |
| 82 | [`json-logic`](https://github.com/Blood-Libs/json-logic) | 0.892 | 0.513 | Rust 1.74× | **118.5 KiB** | 306.3 KiB | -61% |
| 83 | [`totp-otp`](https://github.com/Blood-Libs/totp-otp) | 1.328 | 1.814 | **Blood 1.37×** | **35.3 KiB** | 92.7 KiB | -62% |
| 84 | [`mvt-polyline`](https://github.com/Blood-Libs/mvt-polyline) | 0.336 | 0.477 | **Blood 1.42×** | **9.0 KiB** | 8.8 KiB | +1% |
| 85 | [`ldap-scim`](https://github.com/Blood-Libs/ldap-scim) | 0.834 | 11.992 | **Blood 14.39×** | **14.8 KiB** | 205.3 KiB | -93% |
| 86 | [`vtt-srt`](https://github.com/Blood-Libs/vtt-srt) | 0.347 | 0.654 | **Blood 1.88×** | **18.3 KiB** | 16.4 KiB | +12% |
| 87 | [`graphviz-dot`](https://github.com/Blood-Libs/graphviz-dot) | 0.959 | 1.275 | **Blood 1.33×** | **18.2 KiB** | 12.2 KiB | +50% |
| 88 | [`stl-obj-gcode`](https://github.com/Blood-Libs/stl-obj-gcode) | 0.078 | 0.112 | **Blood 1.43×** | **28.2 KiB** | 46.2 KiB | -39% |
| 89 | [`fix-protocol`](https://github.com/Blood-Libs/fix-protocol) | 0.132 | 0.228 | **Blood 1.74×** | **3.0 KiB** | 12.2 KiB | -75% |
| 90 | [`dmarc-spf-dkim`](https://github.com/Blood-Libs/dmarc-spf-dkim) | 0.244 | 0.353 | **Blood 1.45×** | **12.9 KiB** | 19.4 KiB | -33% |
| 91 | [`hl7-v2`](https://github.com/Blood-Libs/hl7-v2) | 3.089 | 3.114 | **Blood 1.01×** | **12.3 KiB** | 18.8 KiB | -34% |
| 92 | [`edi-x12-edifact`](https://github.com/Blood-Libs/edi-x12-edifact) | 0.855 | 1.326 | **Blood 1.55×** | **18.3 KiB** | 36.2 KiB | -50% |
| 93 | [`exif-tiff`](https://github.com/Blood-Libs/exif-tiff) | 0.280 | 0.385 | **Blood 1.37×** | **11.5 KiB** | 29.0 KiB | -60% |
| 94 | [`css-syntax`](https://github.com/Blood-Libs/css-syntax) | 1.380 | 0.779 | Rust 1.77× | **46.7 KiB** | 23.5 KiB | +98% |
| 95 | [`asciidoc`](https://github.com/Blood-Libs/asciidoc) | 4.500 | 3.003 | Rust 1.50× | **108.6 KiB** | 437.2 KiB | -75% |
| 96 | [`mgrs-utm`](https://github.com/Blood-Libs/mgrs-utm) | 1.135 | 4.730 | **Blood 4.17×** | **11.9 KiB** | 38.8 KiB | -69% |
| 97 | [`mqtt-stomp`](https://github.com/Blood-Libs/mqtt-stomp) | 0.205 | 0.168 | Rust 1.22× | **13.6 KiB** | 13.0 KiB | +4% |
| 98 | [`sip-sdp`](https://github.com/Blood-Libs/sip-sdp) | 0.442 | 0.715 | **Blood 1.62×** | **18.8 KiB** | 30.3 KiB | -38% |
| 99 | [`chess-pgn-fen`](https://github.com/Blood-Libs/chess-pgn-fen) | 0.175 | 0.517 | **Blood 2.96×** | **21.7 KiB** | 144.2 KiB | -85% |
| 100 | [`wasmi`](https://github.com/Blood-Libs/wasmi) | 0.365 | 2.279 | **Blood 6.24×** | **74.9 KiB** | 245.9 KiB | -70% |
| 101 | [`bincode`](https://github.com/Blood-Libs/bincode) | 0.529 | 0.556 | **Blood 1.05×** | **18.3 KiB** | 15.7 KiB | +16% |
| 102 | [`hocon`](https://github.com/Blood-Libs/hocon) | 1.156 | N/A | **Blood only** | **73.4 KiB** | N/A | N/A |
| 103 | [`rdf-turtle`](https://github.com/Blood-Libs/rdf-turtle) | 1.192 | N/A | **Blood only** | **36.6 KiB** | N/A | N/A |
| 104 | [`sparql-parser`](https://github.com/Blood-Libs/sparql-parser) | 1.478 | N/A | **Blood only** | **64.4 KiB** | N/A | N/A |
| 105 | [`nmea-ais`](https://github.com/Blood-Libs/nmea-ais) | 0.391 | 0.826 | **Blood 2.11×** | **13.0 KiB** | 65.7 KiB | -80% |
| 106 | [`gpx-kml`](https://github.com/Blood-Libs/gpx-kml) | 0.468 | 6.695 | **Blood 14.31×** | **46.8 KiB** | 69.8 KiB | -33% |
| 107 | [`openpgp-wire`](https://github.com/Blood-Libs/openpgp-wire) | 0.510 | 1.534 | **Blood 3.01×** | **31.3 KiB** | 265.3 KiB | -88% |
| 108 | [`pcap-ether`](https://github.com/Blood-Libs/pcap-ether) | 0.058 | 0.070 | **Blood 1.22×** | **5.1 KiB** | 11.4 KiB | -55% |
| 109 | [`typst-syntax`](https://github.com/Blood-Libs/typst-syntax) | 1.232 | 2.685 | **Blood 2.18×** | **38.2 KiB** | 90.5 KiB | -58% |
| 110 | [`flatbuffers`](https://github.com/Blood-Libs/flatbuffers) | 0.102 | 0.301 | **Blood 2.94×** | **12.1 KiB** | 16.0 KiB | -24% |
| 111 | [`audio-tags`](https://github.com/Blood-Libs/audio-tags) | 0.355 | 0.859 | **Blood 2.42×** | **18.7 KiB** | 55.6 KiB | -66% |
| 112 | [`h3-hex`](https://github.com/Blood-Libs/h3-hex) | 0.289 | 1.005 | **Blood 3.48×** | **15.1 KiB** | 32.4 KiB | -53% |
| 113 | [`imap-smtp-wire`](https://github.com/Blood-Libs/imap-smtp-wire) | 0.554 | 0.780 | **Blood 1.41×** | **35.7 KiB** | 73.6 KiB | -52% |
| 114 | [`thrift-wire`](https://github.com/Blood-Libs/thrift-wire) | 0.419 | 0.755 | **Blood 1.80×** | **14.0 KiB** | 26.3 KiB | -47% |
| 115 | [`java-classfile`](https://github.com/Blood-Libs/java-classfile) | 0.533 | 0.732 | **Blood 1.37×** | **34.6 KiB** | 45.8 KiB | -24% |
| 116 | [`bzip2`](https://github.com/Blood-Libs/bzip2) | 2.240 | 2.844 | **Blood 1.27×** | **9.8 KiB** | 40.6 KiB | -76% |
| 117 | [`python-ast`](https://github.com/Blood-Libs/python-ast) | 1.708 | 8.821 | **Blood 5.16×** | **75.5 KiB** | 550.6 KiB | -86% |
| 118 | [`shapefile-dbf`](https://github.com/Blood-Libs/shapefile-dbf) | 0.055 | 0.095 | **Blood 1.74×** | **6.8 KiB** | 16.5 KiB | -59% |
| 119 | [`dicom-wire`](https://github.com/Blood-Libs/dicom-wire) | 0.152 | 0.410 | **Blood 2.71×** | **17.8 KiB** | 280.9 KiB | -94% |
| 120 | [`ttf-opentype`](https://github.com/Blood-Libs/ttf-opentype) | 0.698 | 0.733 | **Blood 1.05×** | **21.1 KiB** | 48.4 KiB | -56% |
| 121 | [`amqp-wire`](https://github.com/Blood-Libs/amqp-wire) | 0.571 | 0.933 | **Blood 1.64×** | **22.2 KiB** | 46.1 KiB | -52% |
| 122 | [`mysql-wire`](https://github.com/Blood-Libs/mysql-wire) | 0.145 | 0.276 | **Blood 1.90×** | **6.7 KiB** | 22.1 KiB | -70% |
| 123 | [`bgp-mrt-wire`](https://github.com/Blood-Libs/bgp-mrt-wire) | 0.383 | 0.533 | **Blood 1.39×** | **17.9 KiB** | 66.9 KiB | -73% |
| 124 | [`socks-proxy-wire`](https://github.com/Blood-Libs/socks-proxy-wire) | 0.200 | 0.424 | **Blood 2.13×** | **33.5 KiB** | 13.8 KiB | +142% |
| 125 | [`sourcemap`](https://github.com/Blood-Libs/sourcemap) | 0.568 | 0.728 | **Blood 1.28×** | **32.4 KiB** | 69.8 KiB | -54% |
| 126 | [`mp4-isobmff`](https://github.com/Blood-Libs/mp4-isobmff) | 0.075 | 0.208 | **Blood 2.75×** | **28.8 KiB** | 49.8 KiB | -42% |
| 127 | [`cedar-policy`](https://github.com/Blood-Libs/cedar-policy) | 0.608 | 9.235 | **Blood 15.18×** | **106.5 KiB** | 595.2 KiB | -82% |
| 128 | [`gltf-glb`](https://github.com/Blood-Libs/gltf-glb) | 0.264 | 0.432 | **Blood 1.64×** | **62.9 KiB** | 102.3 KiB | -39% |
| 129 | [`rtp-rtcp`](https://github.com/Blood-Libs/rtp-rtcp) | 0.043 | 0.079 | **Blood 1.84×** | **4.5 KiB** | 15.4 KiB | -71% |
| 130 | [`kafka-wire`](https://github.com/Blood-Libs/kafka-wire) | 0.360 | 0.606 | **Blood 1.68×** | **42.4 KiB** | 650.3 KiB | -93% |
| 131 | [`warc-archive`](https://github.com/Blood-Libs/warc-archive) | 0.345 | N/A | **Blood only** | **6.4 KiB** | N/A | N/A |
| 132 | [`snmp-ber`](https://github.com/Blood-Libs/snmp-ber) | 0.595 | 0.827 | **Blood 1.39×** | **11.9 KiB** | 17.9 KiB | -34% |
| 133 | [`ihex-srec`](https://github.com/Blood-Libs/ihex-srec) | 0.228 | 1.566 | **Blood 6.86×** | **3.8 KiB** | 15.5 KiB | -75% |
| 134 | [`stun-turn-wire`](https://github.com/Blood-Libs/stun-turn-wire) | 0.278 | 0.499 | **Blood 1.79×** | **7.5 KiB** | 18.8 KiB | -60% |
| 135 | [`can-dbc`](https://github.com/Blood-Libs/can-dbc) | 0.339 | 4.953 | **Blood 14.62×** | **37.7 KiB** | 67.0 KiB | -44% |
| 136 | [`dhcp-wire`](https://github.com/Blood-Libs/dhcp-wire) | 0.064 | 0.389 | **Blood 6.09×** | **6.3 KiB** | 31.0 KiB | -80% |
| 137 | [`coap-wire`](https://github.com/Blood-Libs/coap-wire) | 0.246 | 0.804 | **Blood 3.27×** | **3.2 KiB** | 11.9 KiB | -73% |
| 138 | [`netflow-ipfix`](https://github.com/Blood-Libs/netflow-ipfix) | 0.090 | 0.542 | **Blood 6.01×** | **13.1 KiB** | 55.0 KiB | -76% |
| 139 | [`smtlib2`](https://github.com/Blood-Libs/smtlib2) | 1.172 | N/A | **Blood only** | **21.0 KiB** | N/A | N/A |
| 140 | [`vcd-waveform`](https://github.com/Blood-Libs/vcd-waveform) | 0.259 | 1.406 | **Blood 5.44×** | **33.2 KiB** | 36.8 KiB | -10% |
| 141 | [`wasm-encoder`](https://github.com/Blood-Libs/wasm-encoder) | 0.549 | 0.965 | **Blood 1.76×** | **15.3 KiB** | 16.2 KiB | -6% |
| 142 | [`zvariant-dbus`](https://github.com/Blood-Libs/zvariant-dbus) | 0.225 | 1.236 | **Blood 5.49×** | **10.0 KiB** | 83.6 KiB | -88% |
| 143 | [`bcp47-langtag`](https://github.com/Blood-Libs/bcp47-langtag) | 0.451 | 1.093 | **Blood 2.42×** | **5.5 KiB** | 18.5 KiB | -70% |
| 144 | [`ar-cpio-archive`](https://github.com/Blood-Libs/ar-cpio-archive) | 0.183 | 0.208 | **Blood 1.14×** | **4.6 KiB** | 20.3 KiB | -77% |
| 145 | [`ply-mesh`](https://github.com/Blood-Libs/ply-mesh) | 0.162 | 1.748 | **Blood 10.77×** | **30.2 KiB** | 51.9 KiB | -42% |
| 146 | [`las-lidar`](https://github.com/Blood-Libs/las-lidar) | 0.092 | N/A | **Blood only** | **3.6 KiB** | N/A | N/A |
| 147 | [`ebml-mkv`](https://github.com/Blood-Libs/ebml-mkv) | 0.158 | 0.218 | **Blood 1.38×** | **6.5 KiB** | 27.3 KiB | -76% |
| 148 | [`modbus-wire`](https://github.com/Blood-Libs/modbus-wire) | 0.441 | 0.955 | **Blood 2.17×** | **5.1 KiB** | 10.5 KiB | -51% |
| 149 | [`cfb-ole2`](https://github.com/Blood-Libs/cfb-ole2) | 0.155 | N/A | **Blood only** | **7.3 KiB** | N/A | N/A |
| 150 | [`safetensors`](https://github.com/Blood-Libs/safetensors) | 0.064 | 0.133 | **Blood 2.08×** | **17.5 KiB** | 51.1 KiB | -66% |
| 151 | [`ogg-container`](https://github.com/Blood-Libs/ogg-container) | 0.322 | 0.596 | **Blood 1.85×** | **11.0 KiB** | 20.5 KiB | -47% |
| 152 | [`python-pickle`](https://github.com/Blood-Libs/python-pickle) | 1.356 | 2.067 | **Blood 1.53×** | **46.2 KiB** | 75.9 KiB | -39% |
| 153 | [`npy-tensor`](https://github.com/Blood-Libs/npy-tensor) | 0.046 | 0.193 | **Blood 4.21×** | **8.0 KiB** | 75.0 KiB | -89% |
| 154 | [`cab-archive`](https://github.com/Blood-Libs/cab-archive) | 0.717 | 3.783 | **Blood 5.27×** | **9.6 KiB** | 38.1 KiB | -75% |
| 155 | [`ktx2-dds`](https://github.com/Blood-Libs/ktx2-dds) | 0.187 | 0.189 | **Blood 1.01×** | **5.7 KiB** | 16.7 KiB | -66% |
| 156 | [`pdb-debug`](https://github.com/Blood-Libs/pdb-debug) | 0.142 | 0.236 | **Blood 1.66×** | **9.0 KiB** | 36.5 KiB | -75% |
| 157 | [`rpm-package`](https://github.com/Blood-Libs/rpm-package) | 0.135 | 0.243 | **Blood 1.80×** | **5.5 KiB** | 25.9 KiB | -79% |
| 158 | [`dxf-cad`](https://github.com/Blood-Libs/dxf-cad) | 0.764 | N/A | **Blood only** | **42.0 KiB** | N/A | N/A |
| 159 | [`rtsp-wire`](https://github.com/Blood-Libs/rtsp-wire) | 0.222 | 0.544 | **Blood 2.45×** | **3.9 KiB** | 93.6 KiB | -96% |
| 160 | [`netlink-wire`](https://github.com/Blood-Libs/netlink-wire) | 0.160 | 0.204 | **Blood 1.28×** | **2.4 KiB** | 15.7 KiB | -85% |
| 161 | [`ico-icns`](https://github.com/Blood-Libs/ico-icns) | 0.404 | 0.507 | **Blood 1.25×** | **9.6 KiB** | 73.2 KiB | -87% |
| 162 | [`exr-hdr`](https://github.com/Blood-Libs/exr-hdr) | 0.768 | 0.648 | Rust 1.18× | **13.5 KiB** | 112.2 KiB | -88% |
| 163 | [`mpeg2ts-wire`](https://github.com/Blood-Libs/mpeg2ts-wire) | 0.153 | 0.167 | **Blood 1.09×** | **9.6 KiB** | 25.9 KiB | -63% |
| 164 | [`radius-wire`](https://github.com/Blood-Libs/radius-wire) | 0.477 | N/A | **Blood only** | **7.1 KiB** | N/A | N/A |
| 165 | [`x11rb-wire`](https://github.com/Blood-Libs/x11rb-wire) | 0.113 | 0.154 | **Blood 1.37×** | **9.2 KiB** | 34.2 KiB | -73% |
| 166 | [`psd-image`](https://github.com/Blood-Libs/psd-image) | 0.946 | 1.323 | **Blood 1.40×** | **9.7 KiB** | 28.4 KiB | -66% |
| 167 | [`dot-vox`](https://github.com/Blood-Libs/dot-vox) | 0.078 | 0.837 | **Blood 10.77×** | **8.2 KiB** | 29.0 KiB | -72% |
| 168 | [`tiled-tmx`](https://github.com/Blood-Libs/tiled-tmx) | 0.791 | 0.890 | **Blood 1.13×** | **63.6 KiB** | 129.2 KiB | -51% |
| 169 | [`gerber-pcb`](https://github.com/Blood-Libs/gerber-pcb) | 0.576 | N/A | **Blood only** | **32.5 KiB** | N/A | N/A |
| 170 | [`ipp-print`](https://github.com/Blood-Libs/ipp-print) | 0.371 | 1.252 | **Blood 3.37×** | **4.0 KiB** | 25.7 KiB | -85% |
| 171 | [`fits-astro`](https://github.com/Blood-Libs/fits-astro) | 0.118 | 0.363 | **Blood 3.09×** | **26.3 KiB** | 66.2 KiB | -60% |
| 172 | [`ntlm-wire`](https://github.com/Blood-Libs/ntlm-wire) | 0.767 | N/A | **Blood only** | **8.1 KiB** | N/A | N/A |
| 173 | [`apple-plist`](https://github.com/Blood-Libs/apple-plist) | 0.552 | 1.152 | **Blood 2.09×** | **29.4 KiB** | 62.1 KiB | -53% |
| 174 | [`hls-m3u8`](https://github.com/Blood-Libs/hls-m3u8) | 0.374 | 1.338 | **Blood 3.58×** | **39.2 KiB** | 59.4 KiB | -34% |
| 175 | [`fatfs-image`](https://github.com/Blood-Libs/fatfs-image) | 0.107 | 0.159 | **Blood 1.48×** | **6.7 KiB** | 28.0 KiB | -76% |
| 176 | [`ext4-image`](https://github.com/Blood-Libs/ext4-image) | 0.196 | 0.947 | **Blood 4.84×** | **9.4 KiB** | 35.5 KiB | -74% |
| 177 | [`squashfs`](https://github.com/Blood-Libs/squashfs) | 0.573 | N/A | **Blood only** | **35.9 KiB** | N/A | N/A |
| 178 | [`vdf-keyvalues`](https://github.com/Blood-Libs/vdf-keyvalues) | 0.320 | 7.448 | **Blood 23.26×** | **6.7 KiB** | 31.5 KiB | -79% |
| 179 | [`win-evtx`](https://github.com/Blood-Libs/win-evtx) | 0.975 | N/A | **Blood only** | **46.0 KiB** | N/A | N/A |
| 180 | [`fbx-3d`](https://github.com/Blood-Libs/fbx-3d) | 0.297 | 2.295 | **Blood 7.73×** | **26.7 KiB** | 36.2 KiB | -26% |
| 181 | [`mcap-robotics`](https://github.com/Blood-Libs/mcap-robotics) | 0.288 | 0.374 | **Blood 1.30×** | **9.4 KiB** | 58.6 KiB | -84% |
| 182 | [`win-lnk`](https://github.com/Blood-Libs/win-lnk) | 0.184 | 0.567 | **Blood 3.09×** | **8.5 KiB** | 159.9 KiB | -95% |
| 183 | [`dash-mpd`](https://github.com/Blood-Libs/dash-mpd) | 0.450 | N/A | **Blood only** | **54.4 KiB** | N/A | N/A |
| 184 | [`lzfse-lzss`](https://github.com/Blood-Libs/lzfse-lzss) | 0.817 | 0.842 | **Blood 1.03×** | **9.3 KiB** | 14.1 KiB | -34% |
| 185 | [`grib2-meteo`](https://github.com/Blood-Libs/grib2-meteo) | 0.214 | 0.778 | **Blood 3.63×** | **10.7 KiB** | 29.5 KiB | -64% |
| 186 | [`netcdf-cdf`](https://github.com/Blood-Libs/netcdf-cdf) | 0.073 | 0.097 | **Blood 1.33×** | **5.9 KiB** | 30.8 KiB | -81% |
| 187 | [`iso9660`](https://github.com/Blood-Libs/iso9660) | 0.148 | 0.156 | **Blood 1.05×** | **5.4 KiB** | 19.2 KiB | -72% |
| 188 | [`srt-wire`](https://github.com/Blood-Libs/srt-wire) | 0.187 | N/A | **Blood only** | **4.5 KiB** | N/A | N/A |
| 189 | [`shell-words`](https://github.com/Blood-Libs/shell-words) | 0.888 | 1.583 | **Blood 1.78×** | **5.9 KiB** | 10.5 KiB | -44% |
| 190 | [`spirv-wire`](https://github.com/Blood-Libs/spirv-wire) | 0.068 | 2.193 | **Blood 32.33×** | **2.2 KiB** | 68.9 KiB | -97% |
| 191 | [`wayland-wire`](https://github.com/Blood-Libs/wayland-wire) | 0.415 | 0.774 | **Blood 1.86×** | **20.1 KiB** | 38.2 KiB | -47% |
| 192 | [`glsl-ast`](https://github.com/Blood-Libs/glsl-ast) | 8.235 | 126.012 | **Blood 15.30×** | **51.1 KiB** | 82.2 KiB | -38% |
| 193 | [`orc-columnar`](https://github.com/Blood-Libs/orc-columnar) | 0.867 | 1.657 | **Blood 1.91×** | **13.5 KiB** | 762.6 KiB | -98% |
| 194 | [`makefile-ninja`](https://github.com/Blood-Libs/makefile-ninja) | 0.866 | 11.007 | **Blood 12.72×** | **10.0 KiB** | 95.2 KiB | -89% |
| 195 | [`rdap-wire`](https://github.com/Blood-Libs/rdap-wire) | 0.613 | 1.661 | **Blood 2.71×** | **41.4 KiB** | 147.3 KiB | -72% |
| 196 | [`vobsub-pgs`](https://github.com/Blood-Libs/vobsub-pgs) | 2.481 | 3.311 | **Blood 1.33×** | **5.9 KiB** | 31.3 KiB | -81% |
| 197 | [`cql-wire`](https://github.com/Blood-Libs/cql-wire) | 0.175 | 0.254 | **Blood 1.45×** | **11.5 KiB** | 50.6 KiB | -77% |
| 198 | [`proxy-protocol`](https://github.com/Blood-Libs/proxy-protocol) | 0.227 | 0.345 | **Blood 1.52×** | **7.8 KiB** | 12.3 KiB | -37% |
| 199 | [`sevenz-archive`](https://github.com/Blood-Libs/sevenz-archive) | 5.357 | N/A | **Blood only** | **30.5 KiB** | N/A | N/A |
| 200 | [`ptp-ieee1588`](https://github.com/Blood-Libs/ptp-ieee1588) | 0.088 | 0.127 | **Blood 1.45×** | **3.7 KiB** | 9.6 KiB | -61% |
| 201 | [`pmtiles`](https://github.com/Blood-Libs/pmtiles) | 0.815 | 0.835 | **Blood 1.02×** | **4.1 KiB** | 12.5 KiB | -67% |
| 202 | [`osmpbf`](https://github.com/Blood-Libs/osmpbf) | 0.962 | 1.635 | **Blood 1.70×** | **13.8 KiB** | 37.4 KiB | -63% |
| 203 | [`rtmp-wire`](https://github.com/Blood-Libs/rtmp-wire) | 0.183 | 0.247 | **Blood 1.35×** | **10.6 KiB** | 19.1 KiB | -44% |
| 204 | [`swf-flash`](https://github.com/Blood-Libs/swf-flash) | 0.456 | 1.010 | **Blood 2.21×** | **12.2 KiB** | 48.9 KiB | -75% |
| 205 | [`gpt-mbr`](https://github.com/Blood-Libs/gpt-mbr) | 0.073 | 0.225 | **Blood 3.08×** | **9.0 KiB** | 11.7 KiB | -23% |
| 206 | [`ntp-wire`](https://github.com/Blood-Libs/ntp-wire) | 0.101 | 0.106 | **Blood 1.05×** | **2.3 KiB** | 7.3 KiB | -69% |
| 207 | [`aseprite`](https://github.com/Blood-Libs/aseprite) | 4.704 | 8.343 | **Blood 1.77×** | **41.4 KiB** | 47.4 KiB | -13% |
| 208 | [`matlab-mat`](https://github.com/Blood-Libs/matlab-mat) | 0.058 | 0.234 | **Blood 4.02×** | **6.4 KiB** | 37.2 KiB | -83% |
| 209 | [`soundfont-sf2`](https://github.com/Blood-Libs/soundfont-sf2) | 0.096 | 0.124 | **Blood 1.29×** | **6.8 KiB** | 24.2 KiB | -72% |
| 210 | [`beancount`](https://github.com/Blood-Libs/beancount) | 0.521 | 3.250 | **Blood 6.24×** | **18.8 KiB** | 57.2 KiB | -67% |
| 211 | [`android-dex`](https://github.com/Blood-Libs/android-dex) | 0.168 | 0.464 | **Blood 2.76×** | **7.0 KiB** | 38.6 KiB | -82% |
| 212 | [`xdr-rpc`](https://github.com/Blood-Libs/xdr-rpc) | 0.108 | 0.441 | **Blood 4.07×** | **8.3 KiB** | 37.9 KiB | -78% |
| 213 | [`kerberos-wire`](https://github.com/Blood-Libs/kerberos-wire) | 0.286 | 1.384 | **Blood 4.84×** | **12.6 KiB** | 53.8 KiB | -77% |
| 214 | [`editorconfig`](https://github.com/Blood-Libs/editorconfig) | 1.591 | 48.238 | **Blood 30.32×** | **11.0 KiB** | 39.5 KiB | -72% |
| 215 | [`erlang-etf`](https://github.com/Blood-Libs/erlang-etf) | 0.228 | 1.460 | **Blood 6.39×** | **25.2 KiB** | 50.3 KiB | -50% |
| 216 | [`mobi-ebook`](https://github.com/Blood-Libs/mobi-ebook) | 0.732 | 1.063 | **Blood 1.45×** | **11.9 KiB** | 32.5 KiB | -63% |
| 217 | [`ntfs-image`](https://github.com/Blood-Libs/ntfs-image) | 0.135 | 0.164 | **Blood 1.22×** | **9.5 KiB** | 35.1 KiB | -73% |
| 218 | [`rtf-doc`](https://github.com/Blood-Libs/rtf-doc) | 0.756 | 1.995 | **Blood 2.64×** | **14.0 KiB** | 28.0 KiB | -50% |
| 219 | [`ssh-config`](https://github.com/Blood-Libs/ssh-config) | 3.077 | N/A | **Blood only** | **32.9 KiB** | N/A | N/A |
| 220 | [`lha-archive`](https://github.com/Blood-Libs/lha-archive) | 1.378 | 3.940 | **Blood 2.86×** | **12.5 KiB** | 15.8 KiB | -21% |
| 221 | [`mp3-audio`](https://github.com/Blood-Libs/mp3-audio) | 15.062 | 23.505 | **Blood 1.56×** | **22.9 KiB** | 32.8 KiB | -30% |
| 222 | [`3mf-cad`](https://github.com/Blood-Libs/3mf-cad) | 1.409 | N/A | **Blood only** | **82.4 KiB** | N/A | N/A |
| 223 | [`bvh-mocap`](https://github.com/Blood-Libs/bvh-mocap) | 0.998 | 1.641 | **Blood 1.64×** | **5.8 KiB** | 49.8 KiB | -88% |
| 224 | [`diameter-wire`](https://github.com/Blood-Libs/diameter-wire) | 0.138 | N/A | **Blood only** | **6.4 KiB** | N/A | N/A |
| 225 | [`vpk-wad`](https://github.com/Blood-Libs/vpk-wad) | 0.254 | 0.264 | **Blood 1.04×** | **28.5 KiB** | 30.5 KiB | -7% |
| 226 | [`java-properties`](https://github.com/Blood-Libs/java-properties) | 0.395 | 7.886 | **Blood 19.96×** | **6.5 KiB** | 414.9 KiB | -98% |
| 227 | [`gettext-po-mo`](https://github.com/Blood-Libs/gettext-po-mo) | 0.379 | 3.457 | **Blood 9.11×** | **11.1 KiB** | 37.4 KiB | -70% |
| 228 | [`cyclonedx-sbom`](https://github.com/Blood-Libs/cyclonedx-sbom) | 0.857 | 2.697 | **Blood 3.15×** | **37.9 KiB** | 389.5 KiB | -90% |
| 229 | [`sarif-report`](https://github.com/Blood-Libs/sarif-report) | 0.718 | 1.139 | **Blood 1.58×** | **36.4 KiB** | 142.3 KiB | -74% |
| 230 | [`msi-installer`](https://github.com/Blood-Libs/msi-installer) | 0.430 | N/A | **Blood only** | **16.5 KiB** | N/A | N/A |
| 231 | [`docx-ooxml`](https://github.com/Blood-Libs/docx-ooxml) | 1.378 | 7.422 | **Blood 5.39×** | **72.6 KiB** | 306.6 KiB | -76% |
| 232 | [`git-conventional`](https://github.com/Blood-Libs/git-conventional) | 0.366 | 0.995 | **Blood 2.72×** | **5.7 KiB** | 18.6 KiB | -69% |
| 233 | [`har-archive`](https://github.com/Blood-Libs/har-archive) | 0.587 | 2.074 | **Blood 3.53×** | **36.7 KiB** | 63.1 KiB | -42% |
| 234 | [`fstab-table`](https://github.com/Blood-Libs/fstab-table) | 0.574 | 2.837 | **Blood 4.95×** | **8.7 KiB** | 18.6 KiB | -53% |
| 235 | [`codeowners`](https://github.com/Blood-Libs/codeowners) | 0.559 | 16.095 | **Blood 28.81×** | **6.6 KiB** | 157.0 KiB | -96% |
| 236 | [`ods-spreadsheet`](https://github.com/Blood-Libs/ods-spreadsheet) | 1.710 | 3.885 | **Blood 2.27×** | **84.4 KiB** | 322.7 KiB | -74% |
| 237 | [`opml-outline`](https://github.com/Blood-Libs/opml-outline) | 0.442 | 1.206 | **Blood 2.73×** | **15.0 KiB** | 31.5 KiB | -52% |
| 238 | [`nifti-neuro`](https://github.com/Blood-Libs/nifti-neuro) | 0.058 | 0.064 | **Blood 1.11×** | **3.7 KiB** | 13.8 KiB | -73% |
| 239 | [`bacnet-wire`](https://github.com/Blood-Libs/bacnet-wire) | 0.378 | 0.664 | **Blood 1.75×** | **8.1 KiB** | 31.2 KiB | -74% |
| 240 | [`android-abxml`](https://github.com/Blood-Libs/android-abxml) | 0.859 | 1.521 | **Blood 1.77×** | **35.5 KiB** | 96.9 KiB | -63% |
| 241 | [`sgf-go`](https://github.com/Blood-Libs/sgf-go) | 0.570 | 6.470 | **Blood 11.35×** | **29.1 KiB** | 44.9 KiB | -35% |
| 242 | [`fastcgi-wire`](https://github.com/Blood-Libs/fastcgi-wire) | 0.240 | 0.397 | **Blood 1.65×** | **2.4 KiB** | 8.4 KiB | -71% |
| 243 | [`nginx-config`](https://github.com/Blood-Libs/nginx-config) | 0.336 | 5.371 | **Blood 15.99×** | **8.0 KiB** | 82.6 KiB | -90% |
| 244 | [`magic-infer`](https://github.com/Blood-Libs/magic-infer) | 0.106 | 0.362 | **Blood 3.43×** | **11.9 KiB** | 13.2 KiB | -10% |
| 245 | [`resolv-conf`](https://github.com/Blood-Libs/resolv-conf) | 0.275 | 0.640 | **Blood 2.33×** | **10.3 KiB** | 15.4 KiB | -33% |
| 246 | [`cobs-framing`](https://github.com/Blood-Libs/cobs-framing) | 1.010 | 1.391 | **Blood 1.38×** | **3.7 KiB** | 8.3 KiB | -56% |
| 247 | [`public-suffix`](https://github.com/Blood-Libs/public-suffix) | 0.908 | 1.658 | **Blood 1.82×** | **6.2 KiB** | 20.2 KiB | -69% |
| 248 | [`oci-spec`](https://github.com/Blood-Libs/oci-spec) | 0.658 | 1.123 | **Blood 1.71×** | **22.9 KiB** | 396.4 KiB | -94% |
| 249 | [`git-mailmap`](https://github.com/Blood-Libs/git-mailmap) | 0.480 | 1.034 | **Blood 2.15×** | **8.5 KiB** | 46.4 KiB | -82% |
| 250 | [`proguard-map`](https://github.com/Blood-Libs/proguard-map) | 0.935 | 2.864 | **Blood 3.06×** | **36.1 KiB** | 56.2 KiB | -36% |
| 251 | [`grok-patterns`](https://github.com/Blood-Libs/grok-patterns) | 7.749 | 3.074 | Rust 2.52× | **159.5 KiB** | 330.7 KiB | -52% |
| 252 | [`devicetree-fdt`](https://github.com/Blood-Libs/devicetree-fdt) | 0.490 | 0.749 | **Blood 1.53×** | **13.8 KiB** | 24.6 KiB | -44% |
| 253 | [`smbios-dmi`](https://github.com/Blood-Libs/smbios-dmi) | 0.211 | 0.933 | **Blood 4.43×** | **5.7 KiB** | 21.4 KiB | -73% |
| 254 | [`netrc-auth`](https://github.com/Blood-Libs/netrc-auth) | 0.285 | 1.660 | **Blood 5.83×** | **7.8 KiB** | 10.8 KiB | -28% |
| 255 | [`mavlink-wire`](https://github.com/Blood-Libs/mavlink-wire) | 0.307 | 0.412 | **Blood 1.34×** | **5.3 KiB** | 52.3 KiB | -90% |
| 256 | [`logfmt-kv`](https://github.com/Blood-Libs/logfmt-kv) | 0.391 | 1.683 | **Blood 4.30×** | **7.1 KiB** | 7.7 KiB | -9% |
| 257 | [`deb822-dpkg`](https://github.com/Blood-Libs/deb822-dpkg) | 0.317 | 3.193 | **Blood 10.08×** | **9.0 KiB** | 300.4 KiB | -97% |
| 258 | [`ublox-ubx`](https://github.com/Blood-Libs/ublox-ubx) | 0.146 | 0.210 | **Blood 1.43×** | **5.9 KiB** | 16.7 KiB | -65% |
| 259 | [`edid-display`](https://github.com/Blood-Libs/edid-display) | 0.094 | N/A | **Blood only** | **3.6 KiB** | N/A | N/A |
| 260 | [`someip-wire`](https://github.com/Blood-Libs/someip-wire) | 0.210 | 0.266 | **Blood 1.26×** | **5.0 KiB** | 12.6 KiB | -60% |
| 261 | [`fb2-ebook`](https://github.com/Blood-Libs/fb2-ebook) | 0.464 | N/A | **Blood only** | **22.4 KiB** | N/A | N/A |
| 262 | [`alpm-pkg`](https://github.com/Blood-Libs/alpm-pkg) | 0.372 | 14.017 | **Blood 37.69×** | **12.8 KiB** | 247.7 KiB | -95% |
| 263 | [`mt940-swift`](https://github.com/Blood-Libs/mt940-swift) | 0.717 | N/A | **Blood only** | **12.5 KiB** | N/A | N/A |
| 264 | [`musicxml`](https://github.com/Blood-Libs/musicxml) | 0.492 | 2.297 | **Blood 4.67×** | **24.2 KiB** | 322.6 KiB | -92% |
| 265 | [`ipnet-cidr`](https://github.com/Blood-Libs/ipnet-cidr) | 0.814 | 1.630 | **Blood 2.00×** | **16.2 KiB** | 19.2 KiB | -16% |
| 266 | [`humantime`](https://github.com/Blood-Libs/humantime) | 0.356 | 1.429 | **Blood 4.01×** | **6.7 KiB** | 18.9 KiB | -65% |
| 267 | [`borsh-codec`](https://github.com/Blood-Libs/borsh-codec) | 0.354 | 0.773 | **Blood 2.18×** | **6.6 KiB** | 13.5 KiB | -51% |
| 268 | [`http-range`](https://github.com/Blood-Libs/http-range) | 0.495 | 0.567 | **Blood 1.15×** | **6.0 KiB** | 12.1 KiB | -50% |
| 269 | [`bytesize`](https://github.com/Blood-Libs/bytesize) | 0.979 | 5.182 | **Blood 5.29×** | **4.0 KiB** | 24.7 KiB | -84% |
| 270 | [`scale-codec`](https://github.com/Blood-Libs/scale-codec) | 0.358 | 1.154 | **Blood 3.22×** | **8.4 KiB** | 13.1 KiB | -36% |
| 271 | [`eth-rlp`](https://github.com/Blood-Libs/eth-rlp) | 0.627 | 0.839 | **Blood 1.34×** | **7.0 KiB** | 14.7 KiB | -53% |
| 272 | [`bip39-mnemonic`](https://github.com/Blood-Libs/bip39-mnemonic) | 5.817 | 15.583 | **Blood 2.68×** | **20.0 KiB** | 30.1 KiB | -34% |
| 273 | [`woothee-ua`](https://github.com/Blood-Libs/woothee-ua) | 0.624 | 7.475 | **Blood 11.99×** | **20.3 KiB** | 301.9 KiB | -93% |
| 274 | [`http-cache-policy`](https://github.com/Blood-Libs/http-cache-policy) | 0.327 | 1.892 | **Blood 5.78×** | **19.1 KiB** | 55.4 KiB | -66% |
| 275 | [`heck-case`](https://github.com/Blood-Libs/heck-case) | 7.564 | 41.181 | **Blood 5.44×** | **9.9 KiB** | 18.5 KiB | -46% |
| 276 | [`email-address`](https://github.com/Blood-Libs/email-address) | 0.956 | 3.794 | **Blood 3.97×** | **6.7 KiB** | 17.4 KiB | -61% |
| 277 | [`data-url`](https://github.com/Blood-Libs/data-url) | 0.244 | 0.574 | **Blood 2.36×** | **10.0 KiB** | 16.3 KiB | -38% |
| 278 | [`deunicode`](https://github.com/Blood-Libs/deunicode) | 0.570 | 1.465 | **Blood 2.57×** | **165.8 KiB** | 168.4 KiB | -2% |
| 279 | [`snowball-stemmer`](https://github.com/Blood-Libs/snowball-stemmer) | 5.447 | 5.062 | Rust 1.08× | **17.4 KiB** | 26.6 KiB | -35% |
| 280 | [`cvss-score`](https://github.com/Blood-Libs/cvss-score) | 0.825 | 11.394 | **Blood 13.81×** | **13.8 KiB** | 31.9 KiB | -57% |
| 281 | [`whatlang`](https://github.com/Blood-Libs/whatlang) | 6.101 | 50.791 | **Blood 8.32×** | **62.5 KiB** | 72.1 KiB | -13% |
| 282 | [`ssri-integrity`](https://github.com/Blood-Libs/ssri-integrity) | 1.259 | 2.265 | **Blood 1.80×** | **24.6 KiB** | 38.4 KiB | -36% |
| 283 | [`eui48-mac`](https://github.com/Blood-Libs/eui48-mac) | 0.024 | 12.651 | **Blood 517.08×** | **3.7 KiB** | 286.4 KiB | -99% |
| 284 | [`osc-wire`](https://github.com/Blood-Libs/osc-wire) | 0.487 | 1.910 | **Blood 3.92×** | **8.9 KiB** | 14.2 KiB | -37% |
| 285 | [`sqids`](https://github.com/Blood-Libs/sqids) | 10.078 | 81.544 | **Blood 8.09×** | **9.0 KiB** | 49.6 KiB | -82% |
| 286 | [`eth-ssz`](https://github.com/Blood-Libs/eth-ssz) | 5.077 | 10.693 | **Blood 2.11×** | **10.8 KiB** | 28.0 KiB | -62% |
| 287 | [`garmin-fit`](https://github.com/Blood-Libs/garmin-fit) | 1.086 | N/A | **Blood only** | **9.6 KiB** | N/A | N/A |
| 288 | [`zxcvbn`](https://github.com/Blood-Libs/zxcvbn) | 9.436 | N/A | **Blood only** | **552.9 KiB** | N/A | N/A |
| 289 | [`eth-abi`](https://github.com/Blood-Libs/eth-abi) | 0.409 | 1.042 | **Blood 2.55×** | **14.7 KiB** | 25.4 KiB | -42% |
| 290 | [`content-disposition`](https://github.com/Blood-Libs/content-disposition) | 0.511 | 2.362 | **Blood 4.62×** | **10.0 KiB** | 161.6 KiB | -94% |
| 291 | [`bip32-hd`](https://github.com/Blood-Libs/bip32-hd) | 6.136 | 21.112 | **Blood 3.44×** | **49.7 KiB** | 59.4 KiB | -16% |
| 292 | [`git-url-parse`](https://github.com/Blood-Libs/git-url-parse) | 0.098 | 1.450 | **Blood 14.74×** | **6.1 KiB** | 101.1 KiB | -94% |
| 293 | [`cookie`](https://github.com/Blood-Libs/cookie) | 0.621 | 1.280 | **Blood 2.06×** | **27.1 KiB** | 39.5 KiB | -31% |
| 294 | [`mediatype`](https://github.com/Blood-Libs/mediatype) | 1.397 | 3.865 | **Blood 2.77×** | **7.4 KiB** | 17.9 KiB | -59% |
| 295 | [`pem-rfc7468`](https://github.com/Blood-Libs/pem-rfc7468) | 0.708 | 2.119 | **Blood 2.99×** | **10.1 KiB** | 16.5 KiB | -39% |
| 296 | [`asn1-der`](https://github.com/Blood-Libs/asn1-der) | 0.701 | 1.717 | **Blood 2.45×** | **18.4 KiB** | 45.5 KiB | -60% |
| 297 | [`strsim`](https://github.com/Blood-Libs/strsim) | 8.087 | 28.990 | **Blood 3.58×** | **22.7 KiB** | 13.7 KiB | +66% |
| 298 | [`glob-match`](https://github.com/Blood-Libs/glob-match) | 0.807 | 1.711 | **Blood 2.12×** | **7.8 KiB** | 10.0 KiB | -22% |
| 299 | [`unicode-bidi`](https://github.com/Blood-Libs/unicode-bidi) | 0.623 | 1.618 | **Blood 2.60×** | **15.7 KiB** | 33.1 KiB | -53% |
| 300 | [`aho-corasick`](https://github.com/Blood-Libs/aho-corasick) | 1.031 | 1.614 | **Blood 1.57×** | **21.6 KiB** | 51.7 KiB | -58% |
| 301 | [`x509-parser`](https://github.com/Blood-Libs/x509-parser) | 0.585 | 1.246 | **Blood 2.13×** | **15.4 KiB** | 56.9 KiB | -73% |
| 302 | [`cid-multihash`](https://github.com/Blood-Libs/cid-multihash) | 0.617 | 1.125 | **Blood 1.82×** | **16.0 KiB** | 37.7 KiB | -58% |
| 303 | [`crc-catalog`](https://github.com/Blood-Libs/crc-catalog) | 0.717 | 3.475 | **Blood 4.85×** | **173.6 KiB** | 16.1 KiB | +977% |
| 304 | [`data-encoding`](https://github.com/Blood-Libs/data-encoding) | 0.572 | 0.791 | **Blood 1.38×** | **18.4 KiB** | 19.3 KiB | -5% |
| 305 | [`weezl-lzw`](https://github.com/Blood-Libs/weezl-lzw) | 3.020 | 4.564 | **Blood 1.51×** | **8.5 KiB** | 15.4 KiB | -45% |
| 306 | [`scrypt`](https://github.com/Blood-Libs/scrypt) | 6.481 | 6.549 | **Blood 1.01×** | **9.6 KiB** | 11.8 KiB | -18% |
| 307 | [`bcrypt`](https://github.com/Blood-Libs/bcrypt) | 19.423 | 22.069 | **Blood 1.14×** | **9.3 KiB** | 23.5 KiB | -60% |
| 308 | [`shellexpand`](https://github.com/Blood-Libs/shellexpand) | 1.113 | 1.738 | **Blood 1.56×** | **8.5 KiB** | 17.1 KiB | -50% |
| 309 | [`mime-guess`](https://github.com/Blood-Libs/mime-guess) | 0.541 | 1.260 | **Blood 2.33×** | **33.6 KiB** | 52.6 KiB | -36% |
| 310 | [`urlpattern`](https://github.com/Blood-Libs/urlpattern) | 1.392 | 9.151 | **Blood 6.57×** | **56.1 KiB** | 384.7 KiB | -85% |
| 311 | [`ryu`](https://github.com/Blood-Libs/ryu) | 0.837 | 1.008 | **Blood 1.20×** | **16.0 KiB** | 20.4 KiB | -21% |
| 312 | [`fast-float`](https://github.com/Blood-Libs/fast-float) | 2.131 | 2.081 | Rust 1.02× | **17.0 KiB** | 22.9 KiB | -26% |
| 313 | [`num-bigint`](https://github.com/Blood-Libs/num-bigint) | 3.038 | 4.719 | **Blood 1.55×** | **30.0 KiB** | 28.2 KiB | +6% |
| 314 | [`form-urlencoded`](https://github.com/Blood-Libs/form-urlencoded) | 1.296 | 2.809 | **Blood 2.17×** | **8.9 KiB** | 10.1 KiB | -12% |
| 315 | [`xxhash`](https://github.com/Blood-Libs/xxhash) | 1.068 | 1.083 | **Blood 1.01×** | **9.1 KiB** | 18.6 KiB | -51% |
| 316 | [`html-escape`](https://github.com/Blood-Libs/html-escape) | 0.658 | 0.786 | **Blood 1.20×** | **37.1 KiB** | 34.1 KiB | +9% |
| 317 | [`node-semver`](https://github.com/Blood-Libs/node-semver) | 1.445 | 2.007 | **Blood 1.39×** | **24.4 KiB** | 31.5 KiB | -22% |
| 318 | [`serde-qs`](https://github.com/Blood-Libs/serde-qs) | 1.328 | 2.013 | **Blood 1.52×** | **27.7 KiB** | 60.1 KiB | -54% |
| 319 | [`pkcs8-spki`](https://github.com/Blood-Libs/pkcs8-spki) | 0.388 | 1.071 | **Blood 2.76×** | **15.7 KiB** | 45.7 KiB | -66% |
| 320 | [`mustache`](https://github.com/Blood-Libs/mustache) | 0.411 | 0.771 | **Blood 1.88×** | **63.7 KiB** | 46.4 KiB | +37% |
| 321 | [`miniz-oxide`](https://github.com/Blood-Libs/miniz-oxide) | 0.435 | 0.517 | **Blood 1.19×** | **15.6 KiB** | 24.6 KiB | -36% |
| 322 | [`dotenvy`](https://github.com/Blood-Libs/dotenvy) | 0.309 | 1.521 | **Blood 4.93×** | **16.0 KiB** | 20.1 KiB | -20% |
| 323 | [`aws-sigv4`](https://github.com/Blood-Libs/aws-sigv4) | 1.813 | 2.076 | **Blood 1.14×** | **26.4 KiB** | 71.8 KiB | -63% |
| 324 | [`json-patch`](https://github.com/Blood-Libs/json-patch) | 1.745 | 2.345 | **Blood 1.34×** | **59.8 KiB** | 55.1 KiB | +8% |
| 325 | [`chacha20poly1305`](https://github.com/Blood-Libs/chacha20poly1305) | 9.141 | 7.145 | Rust 1.28× | **6.2 KiB** | 13.9 KiB | -56% |
| 326 | [`typed-path`](https://github.com/Blood-Libs/typed-path) | 3.310 | 6.683 | **Blood 2.02×** | **14.4 KiB** | 17.8 KiB | -19% |
| 327 | [`kurbo`](https://github.com/Blood-Libs/kurbo) | 1.092 | 1.948 | **Blood 1.78×** | **45.0 KiB** | 52.5 KiB | -14% |
| 328 | [`statrs`](https://github.com/Blood-Libs/statrs) | 1.353 | 1.821 | **Blood 1.35×** | **22.5 KiB** | 40.4 KiB | -44% |
| 329 | [`rustfft`](https://github.com/Blood-Libs/rustfft) | 8.224 | 4.532 | Rust 1.81× | **35.1 KiB** | 117.5 KiB | -70% |
| 330 | [`multiaddr`](https://github.com/Blood-Libs/multiaddr) | 1.300 | 3.350 | **Blood 2.58×** | **27.9 KiB** | 62.5 KiB | -55% |
| 331 | [`memchr`](https://github.com/Blood-Libs/memchr) | 1.401 | 2.134 | **Blood 1.52×** | **11.4 KiB** | 16.2 KiB | -30% |
| 332 | [`sha3`](https://github.com/Blood-Libs/sha3) | 2.828 | 2.581 | Rust 1.10× | **4.5 KiB** | 11.7 KiB | -61% |
| 333 | [`blake2`](https://github.com/Blood-Libs/blake2) | 5.956 | 2.446 | Rust 2.44× | **7.8 KiB** | 14.2 KiB | -45% |
| 334 | [`aes-gcm-siv`](https://github.com/Blood-Libs/aes-gcm-siv) | 4.542 | 9.351 | **Blood 2.06×** | **9.6 KiB** | 18.0 KiB | -47% |
| 335 | [`spade`](https://github.com/Blood-Libs/spade) | 1.839 | 0.946 | Rust 1.94× | **20.5 KiB** | 49.7 KiB | -59% |
| 336 | [`ammonia`](https://github.com/Blood-Libs/ammonia) | 1.373 | 2.955 | **Blood 2.15×** | **77.6 KiB** | 312.2 KiB | -75% |
| 337 | [`phonenumber`](https://github.com/Blood-Libs/phonenumber) | 1.043 | 1221.180 | **Blood 1170.27×** | **71.8 KiB** | 500.3 KiB | -86% |
| 338 | [`linkify`](https://github.com/Blood-Libs/linkify) | 0.465 | 0.746 | **Blood 1.61×** | **7.9 KiB** | 14.6 KiB | -46% |
| 339 | [`xorf`](https://github.com/Blood-Libs/xorf) | 5.154 | 4.008 | Rust 1.29× | **8.7 KiB** | 15.0 KiB | -42% |
| 340 | [`reed-solomon`](https://github.com/Blood-Libs/reed-solomon) | 2.668 | 19.557 | **Blood 7.33×** | **20.9 KiB** | 85.7 KiB | -76% |

</details>

<a id="reproduce"></a>

## Reproduce in Docker

```sh
docker build -t blood-libs-bench .
docker run --rm -v "$PWD/results:/out" blood-libs-bench node run-all.mjs
```

Run the full native LLVM test ledger across all repositories:

```sh
bash run-native-tests.sh
```

<!-- blood-libs:sponsor:start -->
## Sponsor

<p align="center">
  <a href="https://nerdofertas.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./assets/sponsor-card-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="./assets/sponsor-card-light.svg">
      <img alt="Sponsor and Maintainer: Nerd Ofertas (nerdofertas.com)" src="./assets/sponsor-card-light.svg" width="100%">
    </picture>
  </a>
</p>

Benchmarks and infrastructure for Blood-Libs are sponsored by [Nerd Ofertas](https://nerdofertas.com/) ([about the maintainer](https://nerdofertas.com/sobre)).
<!-- blood-libs:sponsor:end -->

## License

Benchmark harness and scripts are MIT-licensed. Individual Blood libraries keep their respective `MIT`, `Apache-2.0`, or `Unlicense` licenses (see each repository's `LICENSE` and `NOTICE.md`).
