# Blood-Libs/benchmarks — Blood `v0.0.26` vs Rust `1.101` (340 Libraries)

Reproducible, anti-cheat-verified **Native Linux x86_64 + Freestanding `wasm32-unknown-unknown`** benchmark suite comparing all **340 pure-Blood libraries** in [`Blood-Libs`](https://github.com/Blood-Libs) against their upstream Rust crates.

## Summary Across All 340 Libraries (No Cherry-Picking)

| Metric | All 340 Libraries (Score) | Geometric Mean (All 340) | Wave 1 Optimized (14 Libs) |
|---|---|---|---|
| **Native LLVM Tests (`--engine native`)** | **340/340 repos · 12,050/12,050 tests** | — | `0 failed, 0 refused` (547.3s across 1,992,720 LOC) |
| **Native x86_64 Speed** | **Blood 315/340** · Rust 25/340 | **Blood 2.52× faster** | **Blood 14/14** (**Blood 2.03× faster**; **2.44×** over `v0.1.0`) |
| **Freestanding `wasm32-unknown-unknown` (0 imports)** | **Blood 340/340 (100%)** · Rust 302/340 (89%) | — | 38 Rust crates require `wasm-bindgen` / fail freestanding |
| **WASM32 Speed (Node v22 V8, 302 shared pairs)** | **Blood 277/302** · Rust 25/302 | **Blood 2.41× faster** | **Blood 6/9** (**Blood 1.46× faster**) |
| **WASM32 Size (`size + wasm-opt -Oz` gz, 302 pairs)** | **Blood 279/302** | **-60%** (2.51× smaller) | Smallest: `2.2 KiB` (`spirv-wire`), `2.3 KiB` (`ntp-wire`), up to -99% |
| **Native ELF Binary Size** | **Blood 336/340** | **-57%** (2.32× smaller) | Up to −87% (`rrule`, `sqlparser`, `tantivy`) |
| **Native Peak RSS** | **Blood 330/340** | **-27%** | Up to −74% (`tantivy`), −69% (`fst`), −63% (`rrule`) |

## Hardware, Toolchains & Anti-Cheat Gates

- **CPU / OS:** AMD Ryzen 9 9950X3D (Ubuntu 24.04 x86_64 Docker container, 15 GiB RAM).
- **Toolchains:** `blood 0.0.26 (#9278c48e)` · `rustc 1.101.0 (4fe83d837)` · `clang 18.1.3` · `lld / wasm-ld 18.1.3` · `wasm-opt 108` · `Node.js v22.24.0 (V8)` · `gzip 1.12 (-9 -n)`.
- **Build flags:** Blood uses `0 unsafe`, `caps: []`, default overflow traps enabled (`--release --opt 3 --lto thin` native; `--opt 3` / `--opt z` WASM). Rust uses `opt-level = 3`, `lto = "fat"`, `codegen-units = 1`, `panic = "abort"`, `strip = "symbols"`, and `+simd128 --stack-first -zstack-size=1048576` for WASM32.
- **Hard anti-cheat gates:** deterministic fixture SHA-256; exact FNV-1a 64-bit payload checksum equality (`Blood Native == Rust Native == Blood WASM == Rust WASM`); `imports.length === 0` and stripped `name` section in WASM; `5×` liveness scaling check (`T(5·iters)/T(iters) ∈ [3.2, 7.0]`); 15 ABBA samples (native) and 21 ABBA samples (WASM).

## Native x86_64 Results (340/340)

| # | Library | Ver | Blood ms/call | Rust ms/call | Faster | Blood RSS | Rust RSS | Blood ELF | Rust ELF | Δ ELF |
|---|---|---|---:|---:|---|---:|---:|---:|---:|---:|
| 01 | [`minijinja`](https://github.com/Blood-Libs/minijinja) | `v0.2.0` | 0.188 | 0.407 | **Blood 2.17×** | 2468 KiB | 3364 KiB | 758.1 KiB | 1256.4 KiB | -40% |
| 02 | [`jsonschema`](https://github.com/Blood-Libs/jsonschema) | `v0.2.0` | 0.453 | 0.803 | **Blood 1.77×** | 3624 KiB | 7632 KiB | 1355.0 KiB | 5870.7 KiB | -77% |
| 03 | [`cel`](https://github.com/Blood-Libs/cel) | `v0.2.0` | 1.666 | 5.815 | **Blood 3.49×** | 2764 KiB | 5060 KiB | 1165.8 KiB | 2919.2 KiB | -60% |
| 04 | [`xlsx`](https://github.com/Blood-Libs/xlsx) | `v0.2.0` | 1.684 | 2.090 | **Blood 1.24×** | 3772 KiB | 4880 KiB | 894.0 KiB | 2052.6 KiB | -56% |
| 05 | [`mail-parser`](https://github.com/Blood-Libs/mail-parser) | `v0.2.4` | 0.645 | 0.664 | **Blood 1.03×** | 2404 KiB | 2788 KiB | 379.8 KiB | 702.0 KiB | -46% |
| 06 | [`web-feeds`](https://github.com/Blood-Libs/web-feeds) | `v0.2.0` | 0.690 | 3.444 | **Blood 4.99×** | 3440 KiB | 6428 KiB | 770.0 KiB | 2883.9 KiB | -73% |
| 07 | [`sqlparser`](https://github.com/Blood-Libs/sqlparser) | `v0.2.0` | 0.852 | 5.560 | **Blood 6.53×** | 2216 KiB | 4588 KiB | 379.1 KiB | 2575.5 KiB | -85% |
| 08 | [`taffy`](https://github.com/Blood-Libs/taffy) | `v0.2.0` | 0.274 | 0.323 | **Blood 1.18×** | 2424 KiB | 2800 KiB | 332.9 KiB | 673.4 KiB | -51% |
| 09 | [`rrule`](https://github.com/Blood-Libs/rrule) | `v0.2.0` | 0.527 | 1.900 | **Blood 3.60×** | 1884 KiB | 5136 KiB | 416.1 KiB | 3285.4 KiB | -87% |
| 10 | [`acp`](https://github.com/Blood-Libs/acp) | `v0.2.0` | 0.867 | 1.569 | **Blood 1.81×** | 3020 KiB | 3300 KiB | 1156.5 KiB | 1434.4 KiB | -19% |
| 11 | [`tantivy`](https://github.com/Blood-Libs/tantivy) | `v0.2.0` | 1.263 | 3.547 | **Blood 2.81×** | 4248 KiB | 16112 KiB | 801.3 KiB | 4445.4 KiB | -82% |
| 12 | [`oxc-parser`](https://github.com/Blood-Libs/oxc-parser) | `v0.2.1` | 0.902 | 1.141 | **Blood 1.26×** | 8328 KiB | 4748 KiB | 452.9 KiB | 1285.9 KiB | -65% |
| 13 | [`geo-rstar`](https://github.com/Blood-Libs/geo-rstar) | `v0.2.1` | 1.231 | 1.397 | **Blood 1.14×** | 2788 KiB | 3276 KiB | 201.1 KiB | 344.9 KiB | -42% |
| 14 | [`xml-encoding`](https://github.com/Blood-Libs/xml-encoding) | `v0.2.0` | 1.097 | 1.281 | **Blood 1.17×** | 3808 KiB | 4220 KiB | 456.6 KiB | 533.0 KiB | -14% |
| 15 | [`jaq`](https://github.com/Blood-Libs/jaq) | `v0.1.0` | 0.594 | 6.680 | **Blood 11.24×** | 4332 KiB | 4704 KiB | 1707.4 KiB | 1235.2 KiB | +38% |
| 16 | [`whatwg-url`](https://github.com/Blood-Libs/whatwg-url) | `v0.2.0` | 0.843 | 1.409 | **Blood 1.67×** | 1888 KiB | 2396 KiB | 276.9 KiB | 525.8 KiB | -47% |
| 17 | [`tiktoken`](https://github.com/Blood-Libs/tiktoken) | `v0.1.0` | 1.121 | 5.112 | **Blood 4.56×** | 2976 KiB | 4796 KiB | 679.8 KiB | 1927.5 KiB | -65% |
| 18 | [`graphql-parser`](https://github.com/Blood-Libs/graphql-parser) | `v0.1.0` | 0.814 | 2.470 | **Blood 3.03×** | 2124 KiB | 2428 KiB | 293.8 KiB | 606.2 KiB | -52% |
| 19 | [`hcl`](https://github.com/Blood-Libs/hcl) | `v0.1.0` | 0.705 | 1.504 | **Blood 2.13×** | 1936 KiB | 2480 KiB | 317.9 KiB | 643.6 KiB | -51% |
| 20 | [`qrcode`](https://github.com/Blood-Libs/qrcode) | `v0.2.0` | 1.278 | 82.451 | **Blood 64.52×** | 1712 KiB | 2224 KiB | 217.1 KiB | 337.8 KiB | -36% |
| 21 | [`wasmparser`](https://github.com/Blood-Libs/wasmparser) | `v0.2.0` | 0.498 | 0.712 | **Blood 1.43×** | 2368 KiB | 2648 KiB | 289.8 KiB | 674.7 KiB | -57% |
| 22 | [`fst`](https://github.com/Blood-Libs/fst) | `v0.2.0` | 3.797 | 8.868 | **Blood 2.34×** | 2684 KiB | 7708 KiB | 287.1 KiB | 394.0 KiB | -27% |
| 23 | [`jsonpath`](https://github.com/Blood-Libs/jsonpath) | `v0.1.0` | 0.305 | 3.210 | **Blood 10.53×** | 3056 KiB | 4088 KiB | 1022.5 KiB | 1933.7 KiB | -47% |
| 24 | [`uuid-ulid`](https://github.com/Blood-Libs/uuid-ulid) | `v0.2.0` | 0.734 | 1.038 | **Blood 1.41×** | 2376 KiB | 2440 KiB | 169.5 KiB | 312.4 KiB | -46% |
| 25 | [`zstd`](https://github.com/Blood-Libs/zstd) | `v0.2.0` | 0.318 | 0.813 | **Blood 2.56×** | 2128 KiB | 3208 KiB | 241.7 KiB | 409.2 KiB | -41% |
| 26 | [`fluent`](https://github.com/Blood-Libs/fluent) | `v0.2.0` | 0.074 | 0.100 | **Blood 1.34×** | 2144 KiB | 2468 KiB | 375.2 KiB | 514.1 KiB | -27% |
| 27 | [`unicode-text`](https://github.com/Blood-Libs/unicode-text) | `v0.2.0` | 0.152 | 0.483 | **Blood 3.19×** | 1968 KiB | 2308 KiB | 365.5 KiB | 537.2 KiB | -32% |
| 28 | [`kdl`](https://github.com/Blood-Libs/kdl) | `v0.1.0` | 0.406 | 10.952 | **Blood 26.99×** | 1972 KiB | 2448 KiB | 293.4 KiB | 592.5 KiB | -50% |
| 29 | [`crdt`](https://github.com/Blood-Libs/crdt) | `v0.2.0` | 0.195 | 1.604 | **Blood 8.21×** | 1900 KiB | 1904 KiB | 221.2 KiB | 380.2 KiB | -42% |
| 30 | [`promql`](https://github.com/Blood-Libs/promql) | `v0.1.0` | 0.695 | 2.657 | **Blood 3.82×** | 2812 KiB | 4716 KiB | 981.9 KiB | 2225.1 KiB | -56% |
| 31 | [`ron`](https://github.com/Blood-Libs/ron) | `v0.1.0` | 0.582 | 1.156 | **Blood 1.99×** | 1900 KiB | 2560 KiB | 362.0 KiB | 470.9 KiB | -23% |
| 32 | [`handlebars`](https://github.com/Blood-Libs/handlebars) | `v0.1.0` | 0.182 | 0.311 | **Blood 1.70×** | 2160 KiB | 2556 KiB | 449.8 KiB | 782.4 KiB | -43% |
| 33 | [`calcard`](https://github.com/Blood-Libs/calcard) | `v0.1.0` | 0.165 | 0.331 | **Blood 2.01×** | 2464 KiB | 2216 KiB | 390.9 KiB | 596.8 KiB | -34% |
| 34 | [`bson`](https://github.com/Blood-Libs/bson) | `v0.1.0` | 0.130 | 0.204 | **Blood 1.57×** | 1676 KiB | 2168 KiB | 212.7 KiB | 366.8 KiB | -42% |
| 35 | [`jmespath`](https://github.com/Blood-Libs/jmespath) | `v0.2.0` | 0.295 | 0.139 | Rust 2.12× | 2460 KiB | 2236 KiB | 585.3 KiB | 501.1 KiB | +17% |
| 36 | [`base58-bech32`](https://github.com/Blood-Libs/base58-bech32) | `v0.1.0` | 0.233 | 1.657 | **Blood 7.10×** | 1636 KiB | 1976 KiB | 190.4 KiB | 336.5 KiB | -43% |
| 37 | [`postcard`](https://github.com/Blood-Libs/postcard) | `v0.1.0` | 0.112 | 0.181 | **Blood 1.62×** | 1660 KiB | 1912 KiB | 168.4 KiB | 311.1 KiB | -46% |
| 38 | [`avro`](https://github.com/Blood-Libs/avro) | `v0.1.0` | 0.066 | 0.187 | **Blood 2.83×** | 1936 KiB | 2824 KiB | 404.1 KiB | 865.1 KiB | -53% |
| 39 | [`liquid`](https://github.com/Blood-Libs/liquid) | `v0.1.0` | 0.203 | 1.155 | **Blood 5.69×** | 2196 KiB | 4104 KiB | 591.1 KiB | 2686.8 KiB | -78% |
| 40 | [`casbin`](https://github.com/Blood-Libs/casbin) | `v0.2.0` | 0.038 | 1.209 | **Blood 31.45×** | 2660 KiB | 5248 KiB | 1238.6 KiB | 2922.3 KiB | -58% |
| 41 | [`prql`](https://github.com/Blood-Libs/prql) | `v0.1.0` | 0.818 | 43.253 | **Blood 52.84×** | 2384 KiB | 9296 KiB | 673.2 KiB | 7472.0 KiB | -91% |
| 42 | [`json5`](https://github.com/Blood-Libs/json5) | `v0.1.0` | 0.098 | 0.285 | **Blood 2.90×** | 1672 KiB | 1988 KiB | 221.1 KiB | 372.0 KiB | -41% |
| 43 | [`textwrap`](https://github.com/Blood-Libs/textwrap) | `v0.1.0` | 1.366 | 1.998 | **Blood 1.46×** | 1920 KiB | 2112 KiB | 215.4 KiB | 344.7 KiB | -38% |
| 44 | [`spdx`](https://github.com/Blood-Libs/spdx) | `v0.1.0` | 0.130 | 0.169 | **Blood 1.29×** | 1688 KiB | 2272 KiB | 219.0 KiB | 447.1 KiB | -51% |
| 45 | [`html5`](https://github.com/Blood-Libs/html5) | `v0.1.0` | 0.908 | 2.546 | **Blood 2.81×** | 2232 KiB | 3384 KiB | 349.8 KiB | 1165.4 KiB | -70% |
| 46 | [`geohash-olc`](https://github.com/Blood-Libs/geohash-olc) | `v0.2.0` | 0.187 | 0.856 | **Blood 4.58×** | 1940 KiB | 2672 KiB | 172.1 KiB | 332.5 KiB | -48% |
| 47 | [`raft`](https://github.com/Blood-Libs/raft) | `v0.1.0` | 0.065 | 0.090 | **Blood 1.39×** | 1656 KiB | 2168 KiB | 244.7 KiB | 575.5 KiB | -57% |
| 48 | [`rego`](https://github.com/Blood-Libs/rego) | `v0.2.0` | 0.216 | 4.338 | **Blood 20.06×** | 3232 KiB | 3812 KiB | 1556.0 KiB | 2124.0 KiB | -27% |
| 49 | [`jsonnet`](https://github.com/Blood-Libs/jsonnet) | `v0.2.0` | 0.317 | 0.969 | **Blood 3.05×** | 4004 KiB | 4236 KiB | 1060.9 KiB | 2403.4 KiB | -56% |
| 50 | [`ion`](https://github.com/Blood-Libs/ion) | `v0.1.0` | 0.488 | 0.997 | **Blood 2.04×** | 2740 KiB | 3596 KiB | 316.8 KiB | 726.2 KiB | -56% |
| 51 | [`ini`](https://github.com/Blood-Libs/ini) | `v0.1.0` | 0.485 | 0.585 | **Blood 1.21×** | 1672 KiB | 2412 KiB | 199.9 KiB | 366.2 KiB | -45% |
| 52 | [`sexpr-edn`](https://github.com/Blood-Libs/sexpr-edn) | `v0.1.0` | 0.323 | 0.675 | **Blood 2.09×** | 1640 KiB | 2032 KiB | 282.1 KiB | 484.6 KiB | -42% |
| 53 | [`uri-template`](https://github.com/Blood-Libs/uri-template) | `v0.1.0` | 0.011 | 0.027 | **Blood 2.55×** | 1896 KiB | 2160 KiB | 226.6 KiB | 400.1 KiB | -43% |
| 54 | [`phf`](https://github.com/Blood-Libs/phf) | `v0.2.0` | 0.052 | 0.071 | **Blood 1.35×** | 1880 KiB | 2220 KiB | 172.9 KiB | 318.4 KiB | -46% |
| 55 | [`wkt-wkb`](https://github.com/Blood-Libs/wkt-wkb) | `v0.1.0` | 0.088 | 0.112 | **Blood 1.27×** | 1656 KiB | 2208 KiB | 201.3 KiB | 340.8 KiB | -41% |
| 56 | [`ssh-key`](https://github.com/Blood-Libs/ssh-key) | `v0.1.0` | 0.039 | 0.069 | **Blood 1.78×** | 1660 KiB | 1928 KiB | 207.0 KiB | 382.9 KiB | -46% |
| 57 | [`cddl`](https://github.com/Blood-Libs/cddl) | `v0.1.0` | 0.367 | 6.785 | **Blood 18.50×** | 2740 KiB | 4024 KiB | 1304.3 KiB | 2367.0 KiB | -45% |
| 58 | [`biblatex`](https://github.com/Blood-Libs/biblatex) | `v0.2.0` | 0.127 | 0.647 | **Blood 5.10×** | 2472 KiB | 2960 KiB | 430.4 KiB | 489.1 KiB | -12% |
| 59 | [`pest`](https://github.com/Blood-Libs/pest) | `v0.1.0` | 2.767 | 4.978 | **Blood 1.80×** | 3260 KiB | 2896 KiB | 300.7 KiB | 1046.5 KiB | -71% |
| 60 | [`capnp`](https://github.com/Blood-Libs/capnp) | `v0.2.0` | 0.113 | 0.147 | **Blood 1.29×** | 1596 KiB | 2156 KiB | 188.0 KiB | 350.9 KiB | -46% |
| 61 | [`purl-cpe`](https://github.com/Blood-Libs/purl-cpe) | `v0.1.0` | 0.345 | 0.765 | **Blood 2.22×** | 1892 KiB | 2236 KiB | 221.3 KiB | 390.2 KiB | -43% |
| 62 | [`jiff`](https://github.com/Blood-Libs/jiff) | `v0.2.0` | 0.067 | 0.092 | **Blood 1.37×** | 1600 KiB | 2240 KiB | 195.2 KiB | 572.9 KiB | -66% |
| 63 | [`wat`](https://github.com/Blood-Libs/wat) | `v0.1.0` | 0.658 | 1.504 | **Blood 2.29×** | 2184 KiB | 2720 KiB | 435.1 KiB | 1022.9 KiB | -57% |
| 64 | [`pep440-pep508`](https://github.com/Blood-Libs/pep440-pep508) | `v0.1.0` | 0.475 | 2.857 | **Blood 6.02×** | 1864 KiB | 3640 KiB | 234.5 KiB | 2081.4 KiB | -89% |
| 65 | [`dockerfile`](https://github.com/Blood-Libs/dockerfile) | `v0.1.0` | 0.702 | 1.644 | **Blood 2.34×** | 2164 KiB | 3236 KiB | 278.2 KiB | 1879.8 KiB | -85% |
| 66 | [`orgize`](https://github.com/Blood-Libs/orgize) | `v0.1.0` | 0.518 | 2.040 | **Blood 3.94×** | 2460 KiB | 2428 KiB | 337.2 KiB | 635.6 KiB | -47% |
| 67 | [`rhai`](https://github.com/Blood-Libs/rhai) | `v0.1.0` | 2.350 | 2.580 | **Blood 1.10×** | 4052 KiB | 4840 KiB | 797.5 KiB | 2553.9 KiB | -69% |
| 68 | [`syslog-cef`](https://github.com/Blood-Libs/syslog-cef) | `v0.1.0` | 0.232 | 0.357 | **Blood 1.54×** | 1908 KiB | 2256 KiB | 167.0 KiB | 669.5 KiB | -75% |
| 69 | [`fin-ids`](https://github.com/Blood-Libs/fin-ids) | `v0.1.0` | 0.135 | 0.193 | **Blood 1.43×** | 1624 KiB | 2164 KiB | 153.0 KiB | 312.8 KiB | -51% |
| 70 | [`bencode-torrent`](https://github.com/Blood-Libs/bencode-torrent) | `v0.1.0` | 0.177 | 0.341 | **Blood 1.93×** | 1816 KiB | 2228 KiB | 158.5 KiB | 325.5 KiB | -51% |
| 71 | [`starlark`](https://github.com/Blood-Libs/starlark) | `v0.1.0` | 1.570 | 1.578 | **Blood 1.01×** | 2704 KiB | 7792 KiB | 720.8 KiB | 5281.5 KiB | -86% |
| 72 | [`http-sfv`](https://github.com/Blood-Libs/http-sfv) | `v0.1.0` | 0.729 | 1.177 | **Blood 1.62×** | 1864 KiB | 2464 KiB | 200.3 KiB | 343.3 KiB | -42% |
| 73 | [`dns-wire`](https://github.com/Blood-Libs/dns-wire) | `v0.1.0` | 0.454 | 0.974 | **Blood 2.15×** | 1888 KiB | 2216 KiB | 252.6 KiB | 626.5 KiB | -60% |
| 74 | [`wit-parser`](https://github.com/Blood-Libs/wit-parser) | `v0.1.0` | 1.595 | 2.423 | **Blood 1.52×** | 2464 KiB | 2704 KiB | 635.8 KiB | 838.7 KiB | -24% |
| 75 | [`cose`](https://github.com/Blood-Libs/cose) | `v0.1.0` | 0.469 | 0.689 | **Blood 1.47×** | 1984 KiB | 2256 KiB | 306.5 KiB | 444.4 KiB | -31% |
| 76 | [`noodles-bio`](https://github.com/Blood-Libs/noodles-bio) | `v0.1.0` | 0.424 | 0.847 | **Blood 2.00×** | 2888 KiB | 3520 KiB | 234.1 KiB | 671.9 KiB | -65% |
| 77 | [`rnix`](https://github.com/Blood-Libs/rnix) | `v0.1.0` | 1.485 | 4.004 | **Blood 2.70×** | 1872 KiB | 2156 KiB | 224.8 KiB | 355.6 KiB | -37% |
| 78 | [`openapi`](https://github.com/Blood-Libs/openapi) | `v0.1.0` | 1.096 | 1.487 | **Blood 1.36×** | 3228 KiB | 3076 KiB | 562.5 KiB | 967.8 KiB | -42% |
| 79 | [`djot`](https://github.com/Blood-Libs/djot) | `v0.2.0` | 0.991 | 1.639 | **Blood 1.65×** | 2204 KiB | 2264 KiB | 345.5 KiB | 453.0 KiB | -24% |
| 80 | [`midly`](https://github.com/Blood-Libs/midly) | `v0.2.0` | 0.305 | 0.317 | **Blood 1.04×** | 1816 KiB | 2436 KiB | 156.3 KiB | 308.2 KiB | -49% |
| 81 | [`flexbuffers`](https://github.com/Blood-Libs/flexbuffers) | `v0.2.0` | 0.057 | 0.061 | **Blood 1.06×** | 1856 KiB | 2024 KiB | 160.2 KiB | 305.9 KiB | -48% |
| 82 | [`json-logic`](https://github.com/Blood-Libs/json-logic) | `v0.2.0` | 0.578 | 0.370 | Rust 1.56× | 3216 KiB | 5316 KiB | 525.6 KiB | 1605.1 KiB | -67% |
| 83 | [`totp-otp`](https://github.com/Blood-Libs/totp-otp) | `v0.2.0` | 0.582 | 0.961 | **Blood 1.65×** | 1864 KiB | 2224 KiB | 291.7 KiB | 579.7 KiB | -50% |
| 84 | [`mvt-polyline`](https://github.com/Blood-Libs/mvt-polyline) | `v0.2.0` | 0.260 | 0.357 | **Blood 1.37×** | 1660 KiB | 2004 KiB | 152.7 KiB | 301.2 KiB | -49% |
| 85 | [`ldap-scim`](https://github.com/Blood-Libs/ldap-scim) | `v0.1.0` | 0.464 | 7.896 | **Blood 17.02×** | 1624 KiB | 3396 KiB | 178.9 KiB | 1202.1 KiB | -85% |
| 86 | [`vtt-srt`](https://github.com/Blood-Libs/vtt-srt) | `v0.2.0` | 0.236 | 0.435 | **Blood 1.84×** | 1888 KiB | 2204 KiB | 184.9 KiB | 311.3 KiB | -41% |
| 87 | [`graphviz-dot`](https://github.com/Blood-Libs/graphviz-dot) | `v0.1.0` | 0.425 | 0.880 | **Blood 2.07×** | 1904 KiB | 2428 KiB | 181.8 KiB | 320.2 KiB | -43% |
| 88 | [`stl-obj-gcode`](https://github.com/Blood-Libs/stl-obj-gcode) | `v0.1.0` | 0.078 | 0.085 | **Blood 1.09×** | 1900 KiB | 2388 KiB | 189.1 KiB | 372.0 KiB | -49% |
| 89 | [`fix-protocol`](https://github.com/Blood-Libs/fix-protocol) | `v0.1.0` | 0.082 | 0.149 | **Blood 1.82×** | 1596 KiB | 1952 KiB | 148.2 KiB | 312.1 KiB | -53% |
| 90 | [`dmarc-spf-dkim`](https://github.com/Blood-Libs/dmarc-spf-dkim) | `v0.2.0` | 0.155 | 0.251 | **Blood 1.61×** | 1632 KiB | 1980 KiB | 168.0 KiB | 319.3 KiB | -47% |
| 91 | [`hl7-v2`](https://github.com/Blood-Libs/hl7-v2) | `v0.1.0` | 1.599 | 2.551 | **Blood 1.60×** | 1896 KiB | 2412 KiB | 162.5 KiB | 322.7 KiB | -50% |
| 92 | [`edi-x12-edifact`](https://github.com/Blood-Libs/edi-x12-edifact) | `v0.2.0` | 0.504 | 0.969 | **Blood 1.92×** | 1924 KiB | 2196 KiB | 199.1 KiB | 367.5 KiB | -46% |
| 93 | [`exif-tiff`](https://github.com/Blood-Libs/exif-tiff) | `v0.1.0` | 0.107 | 0.283 | **Blood 2.65×** | 1664 KiB | 2256 KiB | 161.0 KiB | 354.1 KiB | -55% |
| 94 | [`css-syntax`](https://github.com/Blood-Libs/css-syntax) | `v0.2.0` | 1.035 | 0.536 | Rust 1.93× | 2408 KiB | 2620 KiB | 253.9 KiB | 337.7 KiB | -25% |
| 95 | [`asciidoc`](https://github.com/Blood-Libs/asciidoc) | `v0.1.0` | 1.704 | 2.482 | **Blood 1.46×** | 2188 KiB | 4680 KiB | 488.3 KiB | 2427.4 KiB | -80% |
| 96 | [`mgrs-utm`](https://github.com/Blood-Libs/mgrs-utm) | `v0.2.0` | 1.057 | 2.424 | **Blood 2.29×** | 2104 KiB | 2648 KiB | 181.9 KiB | 347.0 KiB | -48% |
| 97 | [`mqtt-stomp`](https://github.com/Blood-Libs/mqtt-stomp) | `v0.2.1` | 0.123 | 0.108 | Rust 1.13× | 1616 KiB | 2284 KiB | 166.3 KiB | 317.5 KiB | -48% |
| 98 | [`sip-sdp`](https://github.com/Blood-Libs/sip-sdp) | `v0.1.0` | 0.230 | 0.506 | **Blood 2.20×** | 1656 KiB | 1976 KiB | 194.6 KiB | 380.1 KiB | -49% |
| 99 | [`chess-pgn-fen`](https://github.com/Blood-Libs/chess-pgn-fen) | `v0.2.0` | 0.149 | 0.405 | **Blood 2.72×** | 1668 KiB | 2660 KiB | 239.5 KiB | 1085.8 KiB | -78% |
| 100 | [`wasmi`](https://github.com/Blood-Libs/wasmi) | `v0.2.0` | 0.309 | 0.292 | Rust 1.06× | 1892 KiB | 3016 KiB | 490.1 KiB | 1409.5 KiB | -65% |
| 101 | [`bincode`](https://github.com/Blood-Libs/bincode) | `v0.1.0` | 0.248 | 0.323 | **Blood 1.30×** | 1648 KiB | 1872 KiB | 224.9 KiB | 329.6 KiB | -32% |
| 102 | [`hocon`](https://github.com/Blood-Libs/hocon) | `v0.1.0` | 0.551 | 99.049 | **Blood 179.86×** | 2156 KiB | 3600 KiB | 331.5 KiB | 2005.1 KiB | -83% |
| 103 | [`rdf-turtle`](https://github.com/Blood-Libs/rdf-turtle) | `v0.1.0` | 0.622 | 2.952 | **Blood 4.75×** | 2152 KiB | 2420 KiB | 256.7 KiB | 472.2 KiB | -46% |
| 104 | [`sparql-parser`](https://github.com/Blood-Libs/sparql-parser) | `v0.1.0` | 0.686 | 2.551 | **Blood 3.72×** | 2168 KiB | 2432 KiB | 409.8 KiB | 684.7 KiB | -40% |
| 105 | [`nmea-ais`](https://github.com/Blood-Libs/nmea-ais) | `v0.1.0` | 0.226 | 0.500 | **Blood 2.21×** | 1660 KiB | 1968 KiB | 182.8 KiB | 453.6 KiB | -60% |
| 106 | [`gpx-kml`](https://github.com/Blood-Libs/gpx-kml) | `v0.1.0` | 0.340 | 6.748 | **Blood 19.82×** | 2444 KiB | 2676 KiB | 262.6 KiB | 486.1 KiB | -46% |
| 107 | [`openpgp-wire`](https://github.com/Blood-Libs/openpgp-wire) | `v0.1.0` | 0.372 | 1.006 | **Blood 2.70×** | 1920 KiB | 3300 KiB | 258.7 KiB | 1338.2 KiB | -81% |
| 108 | [`pcap-ether`](https://github.com/Blood-Libs/pcap-ether) | `v0.1.0` | 0.042 | 0.039 | Rust 1.06× | 1856 KiB | 2260 KiB | 151.2 KiB | 310.2 KiB | -51% |
| 109 | [`typst-syntax`](https://github.com/Blood-Libs/typst-syntax) | `v0.1.0` | 0.853 | 2.163 | **Blood 2.54×** | 2240 KiB | 2516 KiB | 296.9 KiB | 558.1 KiB | -47% |
| 110 | [`flatbuffers`](https://github.com/Blood-Libs/flatbuffers) | `v0.1.0` | 0.075 | 0.197 | **Blood 2.62×** | 1892 KiB | 2152 KiB | 173.9 KiB | 343.2 KiB | -49% |
| 111 | [`audio-tags`](https://github.com/Blood-Libs/audio-tags) | `v0.1.0` | 0.245 | 0.712 | **Blood 2.91×** | 1848 KiB | 2488 KiB | 191.1 KiB | 508.0 KiB | -62% |
| 112 | [`h3-hex`](https://github.com/Blood-Libs/h3-hex) | `v0.1.0` | 0.178 | 0.724 | **Blood 4.07×** | 1604 KiB | 1940 KiB | 190.3 KiB | 351.8 KiB | -46% |
| 113 | [`imap-smtp-wire`](https://github.com/Blood-Libs/imap-smtp-wire) | `v0.1.0` | 0.343 | 0.530 | **Blood 1.55×** | 2172 KiB | 2508 KiB | 269.0 KiB | 506.6 KiB | -47% |
| 114 | [`thrift-wire`](https://github.com/Blood-Libs/thrift-wire) | `v0.1.0` | 0.255 | 0.439 | **Blood 1.72×** | 2136 KiB | 2188 KiB | 210.6 KiB | 355.5 KiB | -41% |
| 115 | [`java-classfile`](https://github.com/Blood-Libs/java-classfile) | `v0.1.0` | 0.286 | 0.723 | **Blood 2.53×** | 1952 KiB | 2540 KiB | 291.2 KiB | 495.7 KiB | -41% |
| 116 | [`bzip2`](https://github.com/Blood-Libs/bzip2) | `v0.1.0` | 1.842 | 2.239 | **Blood 1.22×** | 2132 KiB | 4536 KiB | 161.6 KiB | 350.8 KiB | -54% |
| 117 | [`python-ast`](https://github.com/Blood-Libs/python-ast) | `v0.1.0` | 0.970 | 4.851 | **Blood 5.00×** | 2496 KiB | 4244 KiB | 384.0 KiB | 2050.9 KiB | -81% |
| 118 | [`shapefile-dbf`](https://github.com/Blood-Libs/shapefile-dbf) | `v0.1.0` | 0.024 | 0.045 | **Blood 1.86×** | 1932 KiB | 2140 KiB | 159.4 KiB | 330.4 KiB | -52% |
| 119 | [`dicom-wire`](https://github.com/Blood-Libs/dicom-wire) | `v0.1.0` | 0.104 | 0.296 | **Blood 2.85×** | 1888 KiB | 3500 KiB | 186.8 KiB | 1084.2 KiB | -83% |
| 120 | [`ttf-opentype`](https://github.com/Blood-Libs/ttf-opentype) | `v0.1.0` | 0.351 | 0.352 | **Blood 1.00×** | 1952 KiB | 2224 KiB | 200.8 KiB | 401.2 KiB | -50% |
| 121 | [`amqp-wire`](https://github.com/Blood-Libs/amqp-wire) | `v0.1.0` | 0.406 | 0.584 | **Blood 1.44×** | 2144 KiB | 2432 KiB | 252.9 KiB | 457.7 KiB | -45% |
| 122 | [`mysql-wire`](https://github.com/Blood-Libs/mysql-wire) | `v0.1.0` | 0.141 | 0.186 | **Blood 1.32×** | 1864 KiB | 2244 KiB | 156.8 KiB | 327.8 KiB | -52% |
| 123 | [`bgp-mrt-wire`](https://github.com/Blood-Libs/bgp-mrt-wire) | `v0.1.0` | 0.158 | 0.359 | **Blood 2.27×** | 1912 KiB | 2320 KiB | 188.2 KiB | 506.1 KiB | -63% |
| 124 | [`socks-proxy-wire`](https://github.com/Blood-Libs/socks-proxy-wire) | `v0.1.0` | 0.172 | 0.312 | **Blood 1.82×** | 1924 KiB | 2200 KiB | 180.9 KiB | 312.8 KiB | -42% |
| 125 | [`sourcemap`](https://github.com/Blood-Libs/sourcemap) | `v0.1.0` | 0.404 | 0.497 | **Blood 1.23×** | 2708 KiB | 2984 KiB | 260.1 KiB | 462.9 KiB | -44% |
| 126 | [`mp4-isobmff`](https://github.com/Blood-Libs/mp4-isobmff) | `v0.1.0` | 0.048 | 0.144 | **Blood 2.98×** | 1912 KiB | 2428 KiB | 224.7 KiB | 407.3 KiB | -45% |
| 127 | [`cedar-policy`](https://github.com/Blood-Libs/cedar-policy) | `v0.1.0` | 0.347 | 5.253 | **Blood 15.16×** | 2208 KiB | 5632 KiB | 526.8 KiB | 3572.9 KiB | -85% |
| 128 | [`gltf-glb`](https://github.com/Blood-Libs/gltf-glb) | `v0.1.0` | 0.108 | 0.163 | **Blood 1.51×** | 2480 KiB | 2464 KiB | 603.5 KiB | 732.8 KiB | -18% |
| 129 | [`rtp-rtcp`](https://github.com/Blood-Libs/rtp-rtcp) | `v0.1.0` | 0.038 | 0.042 | **Blood 1.11×** | 1864 KiB | 2168 KiB | 150.5 KiB | 310.3 KiB | -51% |
| 130 | [`kafka-wire`](https://github.com/Blood-Libs/kafka-wire) | `v0.1.0` | 0.234 | 0.405 | **Blood 1.73×** | 1928 KiB | 2668 KiB | 221.3 KiB | 487.7 KiB | -55% |
| 131 | [`warc-archive`](https://github.com/Blood-Libs/warc-archive) | `v0.1.0` | 0.276 | 0.550 | **Blood 1.99×** | 1876 KiB | 2188 KiB | 160.3 KiB | 357.2 KiB | -55% |
| 132 | [`snmp-ber`](https://github.com/Blood-Libs/snmp-ber) | `v0.1.0` | 0.386 | 0.520 | **Blood 1.35×** | 1848 KiB | 2452 KiB | 187.0 KiB | 327.0 KiB | -43% |
| 133 | [`ihex-srec`](https://github.com/Blood-Libs/ihex-srec) | `v0.1.0` | 0.192 | 1.010 | **Blood 5.26×** | 2088 KiB | 2268 KiB | 155.1 KiB | 311.6 KiB | -50% |
| 134 | [`stun-turn-wire`](https://github.com/Blood-Libs/stun-turn-wire) | `v0.1.0` | 0.250 | 0.300 | **Blood 1.20×** | 1600 KiB | 2168 KiB | 149.8 KiB | 310.9 KiB | -52% |
| 135 | [`can-dbc`](https://github.com/Blood-Libs/can-dbc) | `v0.1.0` | 0.225 | 2.948 | **Blood 13.12×** | 1896 KiB | 3208 KiB | 267.2 KiB | 617.1 KiB | -57% |
| 136 | [`dhcp-wire`](https://github.com/Blood-Libs/dhcp-wire) | `v0.1.0` | 0.058 | 0.190 | **Blood 3.26×** | 1872 KiB | 2432 KiB | 152.2 KiB | 370.5 KiB | -59% |
| 137 | [`coap-wire`](https://github.com/Blood-Libs/coap-wire) | `v0.1.0` | 0.209 | 0.458 | **Blood 2.20×** | 1908 KiB | 2236 KiB | 148.0 KiB | 309.6 KiB | -52% |
| 138 | [`netflow-ipfix`](https://github.com/Blood-Libs/netflow-ipfix) | `v0.1.0` | 0.084 | 0.402 | **Blood 4.77×** | 1900 KiB | 2276 KiB | 189.7 KiB | 464.9 KiB | -59% |
| 139 | [`smtlib2`](https://github.com/Blood-Libs/smtlib2) | `v0.1.0` | 1.023 | 7.903 | **Blood 7.72×** | 2168 KiB | 3512 KiB | 216.5 KiB | 504.1 KiB | -57% |
| 140 | [`vcd-waveform`](https://github.com/Blood-Libs/vcd-waveform) | `v0.1.0` | 0.208 | 0.882 | **Blood 4.24×** | 1912 KiB | 2156 KiB | 205.5 KiB | 343.4 KiB | -40% |
| 141 | [`wasm-encoder`](https://github.com/Blood-Libs/wasm-encoder) | `v0.1.0` | 0.347 | 0.605 | **Blood 1.74×** | 1940 KiB | 2136 KiB | 452.3 KiB | 348.1 KiB | +30% |
| 142 | [`zvariant-dbus`](https://github.com/Blood-Libs/zvariant-dbus) | `v0.1.0` | 0.171 | 0.799 | **Blood 4.67×** | 1880 KiB | 2528 KiB | 176.6 KiB | 658.2 KiB | -73% |
| 143 | [`bcp47-langtag`](https://github.com/Blood-Libs/bcp47-langtag) | `v0.1.0` | 0.425 | 0.702 | **Blood 1.65×** | 1616 KiB | 2324 KiB | 163.8 KiB | 357.3 KiB | -54% |
| 144 | [`ar-cpio-archive`](https://github.com/Blood-Libs/ar-cpio-archive) | `v0.1.0` | 0.177 | 0.196 | **Blood 1.11×** | 1816 KiB | 2212 KiB | 161.2 KiB | 315.6 KiB | -49% |
| 145 | [`ply-mesh`](https://github.com/Blood-Libs/ply-mesh) | `v0.1.0` | 0.122 | 0.827 | **Blood 6.80×** | 1924 KiB | 2184 KiB | 192.4 KiB | 405.5 KiB | -53% |
| 146 | [`las-lidar`](https://github.com/Blood-Libs/las-lidar) | `v0.1.0` | 0.083 | 0.240 | **Blood 2.91×** | 1872 KiB | 2460 KiB | 150.1 KiB | 372.1 KiB | -60% |
| 147 | [`ebml-mkv`](https://github.com/Blood-Libs/ebml-mkv) | `v0.1.0` | 0.156 | 0.186 | **Blood 1.19×** | 1912 KiB | 2136 KiB | 173.5 KiB | 336.3 KiB | -48% |
| 148 | [`modbus-wire`](https://github.com/Blood-Libs/modbus-wire) | `v0.1.0` | 0.400 | 0.863 | **Blood 2.16×** | 1908 KiB | 2224 KiB | 152.0 KiB | 310.3 KiB | -51% |
| 149 | [`cfb-ole2`](https://github.com/Blood-Libs/cfb-ole2) | `v0.1.0` | 0.152 | 0.216 | **Blood 1.42×** | 1868 KiB | 2232 KiB | 162.6 KiB | 378.5 KiB | -57% |
| 150 | [`safetensors`](https://github.com/Blood-Libs/safetensors) | `v0.1.0` | 0.051 | 0.107 | **Blood 2.11×** | 1892 KiB | 2160 KiB | 187.7 KiB | 393.8 KiB | -52% |
| 151 | [`ogg-container`](https://github.com/Blood-Libs/ogg-container) | `v0.1.0` | 0.297 | 0.544 | **Blood 1.83×** | 1876 KiB | 2284 KiB | 163.0 KiB | 314.8 KiB | -48% |
| 152 | [`python-pickle`](https://github.com/Blood-Libs/python-pickle) | `v0.1.0` | 0.768 | 1.585 | **Blood 2.06×** | 1904 KiB | 2496 KiB | 244.2 KiB | 488.1 KiB | -50% |
| 153 | [`npy-tensor`](https://github.com/Blood-Libs/npy-tensor) | `v0.1.0` | 0.042 | 0.105 | **Blood 2.49×** | 1600 KiB | 2868 KiB | 154.8 KiB | 564.4 KiB | -73% |
| 154 | [`cab-archive`](https://github.com/Blood-Libs/cab-archive) | `v0.1.0` | 0.645 | 2.968 | **Blood 4.61×** | 1900 KiB | 2416 KiB | 168.2 KiB | 365.0 KiB | -54% |
| 155 | [`ktx2-dds`](https://github.com/Blood-Libs/ktx2-dds) | `v0.1.0` | 0.185 | 0.186 | **Blood 1.00×** | 1864 KiB | 2164 KiB | 154.3 KiB | 316.1 KiB | -51% |
| 156 | [`pdb-debug`](https://github.com/Blood-Libs/pdb-debug) | `v0.1.0` | 0.130 | 0.204 | **Blood 1.57×** | 1824 KiB | 2508 KiB | 169.9 KiB | 365.2 KiB | -53% |
| 157 | [`rpm-package`](https://github.com/Blood-Libs/rpm-package) | `v0.1.0` | 0.129 | 0.184 | **Blood 1.42×** | 1896 KiB | 2248 KiB | 158.3 KiB | 350.9 KiB | -55% |
| 158 | [`dxf-cad`](https://github.com/Blood-Libs/dxf-cad) | `v0.1.0` | 0.508 | 1.734 | **Blood 3.41×** | 2372 KiB | 5404 KiB | 292.4 KiB | 1059.1 KiB | -72% |
| 159 | [`rtsp-wire`](https://github.com/Blood-Libs/rtsp-wire) | `v0.1.0` | 0.194 | 0.400 | **Blood 2.06×** | 1876 KiB | 2404 KiB | 151.9 KiB | 554.0 KiB | -73% |
| 160 | [`netlink-wire`](https://github.com/Blood-Libs/netlink-wire) | `v0.1.0` | 0.153 | 0.156 | **Blood 1.02×** | 1860 KiB | 2412 KiB | 145.6 KiB | 306.5 KiB | -53% |
| 161 | [`ico-icns`](https://github.com/Blood-Libs/ico-icns) | `v0.1.0` | 0.369 | 0.469 | **Blood 1.27×** | 1832 KiB | 2716 KiB | 179.5 KiB | 455.3 KiB | -61% |
| 162 | [`exr-hdr`](https://github.com/Blood-Libs/exr-hdr) | `v0.1.0` | 0.669 | 0.558 | Rust 1.20× | 1836 KiB | 3252 KiB | 177.7 KiB | 800.6 KiB | -78% |
| 163 | [`mpeg2ts-wire`](https://github.com/Blood-Libs/mpeg2ts-wire) | `v0.1.0` | 0.148 | 0.157 | **Blood 1.06×** | 1880 KiB | 3016 KiB | 159.3 KiB | 321.0 KiB | -50% |
| 164 | [`radius-wire`](https://github.com/Blood-Libs/radius-wire) | `v0.1.0` | 0.443 | 0.983 | **Blood 2.22×** | 1920 KiB | 2464 KiB | 154.1 KiB | 357.7 KiB | -57% |
| 165 | [`x11rb-wire`](https://github.com/Blood-Libs/x11rb-wire) | `v0.1.0` | 0.108 | 0.133 | **Blood 1.23×** | 1900 KiB | 2156 KiB | 171.0 KiB | 374.3 KiB | -54% |
| 166 | [`psd-image`](https://github.com/Blood-Libs/psd-image) | `v0.1.0` | 0.878 | 1.266 | **Blood 1.44×** | 1876 KiB | 2252 KiB | 176.8 KiB | 356.7 KiB | -50% |
| 167 | [`dot-vox`](https://github.com/Blood-Libs/dot-vox) | `v0.1.0` | 0.209 | 0.350 | **Blood 1.68×** | 1908 KiB | 2240 KiB | 160.0 KiB | 339.1 KiB | -53% |
| 168 | [`tiled-tmx`](https://github.com/Blood-Libs/tiled-tmx) | `v0.1.0` | 0.556 | 0.766 | **Blood 1.38×** | 2460 KiB | 2972 KiB | 336.9 KiB | 632.5 KiB | -47% |
| 169 | [`gerber-pcb`](https://github.com/Blood-Libs/gerber-pcb) | `v0.1.0` | 0.420 | 3.001 | **Blood 7.15×** | 1968 KiB | 5600 KiB | 220.8 KiB | 1884.1 KiB | -88% |
| 170 | [`ipp-print`](https://github.com/Blood-Libs/ipp-print) | `v0.1.0` | 0.277 | 0.886 | **Blood 3.19×** | 1860 KiB | 2116 KiB | 153.6 KiB | 330.8 KiB | -54% |
| 171 | [`fits-astro`](https://github.com/Blood-Libs/fits-astro) | `v0.1.0` | 0.106 | 0.248 | **Blood 2.33×** | 1944 KiB | 2544 KiB | 204.4 KiB | 426.0 KiB | -52% |
| 172 | [`ntlm-wire`](https://github.com/Blood-Libs/ntlm-wire) | `v0.1.0` | 0.716 | 1.106 | **Blood 1.55×** | 1828 KiB | 2116 KiB | 169.8 KiB | 339.3 KiB | -50% |
| 173 | [`apple-plist`](https://github.com/Blood-Libs/apple-plist) | `v0.1.0` | 0.367 | 0.962 | **Blood 2.63×** | 1904 KiB | 2672 KiB | 200.8 KiB | 410.4 KiB | -51% |
| 174 | [`hls-m3u8`](https://github.com/Blood-Libs/hls-m3u8) | `v0.1.0` | 0.312 | 1.193 | **Blood 3.83×** | 2100 KiB | 2948 KiB | 279.5 KiB | 418.1 KiB | -33% |
| 175 | [`fatfs-image`](https://github.com/Blood-Libs/fatfs-image) | `v0.1.0` | 0.100 | 0.128 | **Blood 1.28×** | 1880 KiB | 2204 KiB | 157.1 KiB | 321.9 KiB | -51% |
| 176 | [`ext4-image`](https://github.com/Blood-Libs/ext4-image) | `v0.1.0` | 0.192 | 0.905 | **Blood 4.72×** | 2116 KiB | 2428 KiB | 163.6 KiB | 371.9 KiB | -56% |
| 177 | [`squashfs`](https://github.com/Blood-Libs/squashfs) | `v0.1.0` | 0.488 | 0.741 | **Blood 1.52×** | 2380 KiB | 2696 KiB | 293.3 KiB | 474.3 KiB | -38% |
| 178 | [`vdf-keyvalues`](https://github.com/Blood-Libs/vdf-keyvalues) | `v0.1.0` | 0.250 | 4.430 | **Blood 17.69×** | 1876 KiB | 3216 KiB | 151.6 KiB | 362.5 KiB | -58% |
| 179 | [`win-evtx`](https://github.com/Blood-Libs/win-evtx) | `v0.1.0` | 0.665 | 0.358 | Rust 1.86× | 2184 KiB | 3372 KiB | 245.1 KiB | 1026.0 KiB | -76% |
| 180 | [`fbx-3d`](https://github.com/Blood-Libs/fbx-3d) | `v0.1.0` | 0.230 | 1.339 | **Blood 5.82×** | 1916 KiB | 2200 KiB | 208.3 KiB | 359.9 KiB | -42% |
| 181 | [`mcap-robotics`](https://github.com/Blood-Libs/mcap-robotics) | `v0.1.0` | 0.273 | 0.247 | Rust 1.11× | 1880 KiB | 2180 KiB | 158.5 KiB | 410.2 KiB | -61% |
| 182 | [`win-lnk`](https://github.com/Blood-Libs/win-lnk) | `v0.1.0` | 0.144 | 0.388 | **Blood 2.70×** | 1896 KiB | 2440 KiB | 170.2 KiB | 552.6 KiB | -69% |
| 183 | [`dash-mpd`](https://github.com/Blood-Libs/dash-mpd) | `v0.1.0` | 0.349 | 2.699 | **Blood 7.74×** | 2200 KiB | 4264 KiB | 329.3 KiB | 1935.2 KiB | -83% |
| 184 | [`lzfse-lzss`](https://github.com/Blood-Libs/lzfse-lzss) | `v0.1.0` | 0.692 | 0.681 | Rust 1.02× | 1916 KiB | 2432 KiB | 163.6 KiB | 319.7 KiB | -49% |
| 185 | [`grib2-meteo`](https://github.com/Blood-Libs/grib2-meteo) | `v0.1.0` | 0.166 | 0.309 | **Blood 1.87×** | 1836 KiB | 2388 KiB | 179.2 KiB | 348.3 KiB | -49% |
| 186 | [`netcdf-cdf`](https://github.com/Blood-Libs/netcdf-cdf) | `v0.1.0` | 0.061 | 0.088 | **Blood 1.45×** | 1864 KiB | 2516 KiB | 157.3 KiB | 365.3 KiB | -57% |
| 187 | [`iso9660`](https://github.com/Blood-Libs/iso9660) | `v0.1.0` | 0.148 | 0.152 | **Blood 1.03×** | 1908 KiB | 2160 KiB | 153.3 KiB | 314.3 KiB | -51% |
| 188 | [`srt-wire`](https://github.com/Blood-Libs/srt-wire) | `v0.1.0` | 0.185 | 0.202 | **Blood 1.09×** | 1848 KiB | 2136 KiB | 150.6 KiB | 354.6 KiB | -58% |
| 189 | [`shell-words`](https://github.com/Blood-Libs/shell-words) | `v0.1.0` | 0.648 | 1.148 | **Blood 1.77×** | 1864 KiB | 2276 KiB | 152.5 KiB | 309.7 KiB | -51% |
| 190 | [`spirv-wire`](https://github.com/Blood-Libs/spirv-wire) | `v0.1.0` | 0.060 | 1.281 | **Blood 21.44×** | 1848 KiB | 2688 KiB | 145.0 KiB | 657.2 KiB | -78% |
| 191 | [`wayland-wire`](https://github.com/Blood-Libs/wayland-wire) | `v0.1.0` | 0.266 | 0.583 | **Blood 2.19×** | 1916 KiB | 2412 KiB | 197.5 KiB | 383.2 KiB | -48% |
| 192 | [`glsl-ast`](https://github.com/Blood-Libs/glsl-ast) | `v0.1.0` | 8.938 | 105.407 | **Blood 11.79×** | 2128 KiB | 2716 KiB | 294.6 KiB | 516.0 KiB | -43% |
| 193 | [`orc-columnar`](https://github.com/Blood-Libs/orc-columnar) | `v0.1.0` | 0.729 | 1.065 | **Blood 1.46×** | 2148 KiB | 6576 KiB | 182.0 KiB | 7636.5 KiB | -98% |
| 194 | [`makefile-ninja`](https://github.com/Blood-Libs/makefile-ninja) | `v0.1.0` | 0.636 | 6.581 | **Blood 10.35×** | 1888 KiB | 4864 KiB | 168.4 KiB | 647.0 KiB | -74% |
| 195 | [`rdap-wire`](https://github.com/Blood-Libs/rdap-wire) | `v0.1.0` | 0.329 | 1.511 | **Blood 4.60×** | 2164 KiB | 2764 KiB | 373.0 KiB | 939.1 KiB | -60% |
| 196 | [`vobsub-pgs`](https://github.com/Blood-Libs/vobsub-pgs) | `v0.1.0` | 2.240 | 3.055 | **Blood 1.36×** | 1880 KiB | 2408 KiB | 161.3 KiB | 526.0 KiB | -69% |
| 197 | [`cql-wire`](https://github.com/Blood-Libs/cql-wire) | `v0.1.0` | 0.172 | 0.173 | **Blood 1.00×** | 1836 KiB | 2376 KiB | 172.1 KiB | 419.0 KiB | -59% |
| 198 | [`proxy-protocol`](https://github.com/Blood-Libs/proxy-protocol) | `v0.1.0` | 0.205 | 0.240 | **Blood 1.17×** | 1868 KiB | 2212 KiB | 155.6 KiB | 310.7 KiB | -50% |
| 199 | [`sevenz-archive`](https://github.com/Blood-Libs/sevenz-archive) | `v0.1.0` | 4.866 | 3.683 | Rust 1.32× | 2084 KiB | 2940 KiB | 230.3 KiB | 611.2 KiB | -62% |
| 200 | [`ptp-ieee1588`](https://github.com/Blood-Libs/ptp-ieee1588) | `v0.1.0` | 0.072 | 0.071 | Rust 1.02× | 1908 KiB | 2156 KiB | 147.3 KiB | 302.3 KiB | -51% |
| 201 | [`pmtiles`](https://github.com/Blood-Libs/pmtiles) | `v0.1.0` | 0.765 | 0.815 | **Blood 1.07×** | 1964 KiB | 2276 KiB | 151.4 KiB | 310.7 KiB | -51% |
| 202 | [`osmpbf`](https://github.com/Blood-Libs/osmpbf) | `v0.1.0` | 0.701 | 0.903 | **Blood 1.29×** | 2132 KiB | 2664 KiB | 181.6 KiB | 380.1 KiB | -52% |
| 203 | [`rtmp-wire`](https://github.com/Blood-Libs/rtmp-wire) | `v0.1.0` | 0.182 | 0.227 | **Blood 1.25×** | 1872 KiB | 2440 KiB | 162.6 KiB | 332.6 KiB | -51% |
| 204 | [`swf-flash`](https://github.com/Blood-Libs/swf-flash) | `v0.1.0` | 0.334 | 1.091 | **Blood 3.26×** | 1900 KiB | 4456 KiB | 188.7 KiB | 414.6 KiB | -54% |
| 205 | [`gpt-mbr`](https://github.com/Blood-Libs/gpt-mbr) | `v0.1.0` | 0.016 | 0.190 | **Blood 11.83×** | 1884 KiB | 2200 KiB | 160.6 KiB | 306.7 KiB | -48% |
| 206 | [`ntp-wire`](https://github.com/Blood-Libs/ntp-wire) | `v0.1.0` | 0.098 | 0.097 | Rust 1.01× | 2096 KiB | 2240 KiB | 144.6 KiB | 298.4 KiB | -52% |
| 207 | [`aseprite`](https://github.com/Blood-Libs/aseprite) | `v0.1.0` | 4.210 | 6.246 | **Blood 1.48×** | 2404 KiB | 2696 KiB | 256.7 KiB | 414.4 KiB | -38% |
| 208 | [`matlab-mat`](https://github.com/Blood-Libs/matlab-mat) | `v0.1.0` | 0.054 | 0.120 | **Blood 2.21×** | 2108 KiB | 2772 KiB | 160.6 KiB | 367.8 KiB | -56% |
| 209 | [`soundfont-sf2`](https://github.com/Blood-Libs/soundfont-sf2) | `v0.1.0` | 0.094 | 0.120 | **Blood 1.27×** | 1876 KiB | 2232 KiB | 165.8 KiB | 339.9 KiB | -51% |
| 210 | [`beancount`](https://github.com/Blood-Libs/beancount) | `v0.1.0` | 0.389 | 2.301 | **Blood 5.92×** | 1956 KiB | 4428 KiB | 207.0 KiB | 428.8 KiB | -52% |
| 211 | [`android-dex`](https://github.com/Blood-Libs/android-dex) | `v0.1.0` | 0.147 | 0.372 | **Blood 2.52×** | 1888 KiB | 2412 KiB | 171.1 KiB | 377.1 KiB | -55% |
| 212 | [`xdr-rpc`](https://github.com/Blood-Libs/xdr-rpc) | `v0.1.0` | 0.074 | 0.241 | **Blood 3.26×** | 1908 KiB | 2432 KiB | 161.8 KiB | 540.9 KiB | -70% |
| 213 | [`kerberos-wire`](https://github.com/Blood-Libs/kerberos-wire) | `v0.1.0` | 0.232 | 0.962 | **Blood 4.14×** | 1916 KiB | 2372 KiB | 189.7 KiB | 433.7 KiB | -56% |
| 214 | [`editorconfig`](https://github.com/Blood-Libs/editorconfig) | `v0.1.0` | 1.114 | 48.966 | **Blood 43.94×** | 1928 KiB | 2916 KiB | 174.0 KiB | 377.8 KiB | -54% |
| 215 | [`erlang-etf`](https://github.com/Blood-Libs/erlang-etf) | `v0.1.0` | 0.150 | 1.047 | **Blood 6.97×** | 1888 KiB | 2288 KiB | 188.1 KiB | 407.6 KiB | -54% |
| 216 | [`mobi-ebook`](https://github.com/Blood-Libs/mobi-ebook) | `v0.1.0` | 0.621 | 0.895 | **Blood 1.44×** | 1904 KiB | 3196 KiB | 160.8 KiB | 354.2 KiB | -55% |
| 217 | [`ntfs-image`](https://github.com/Blood-Libs/ntfs-image) | `v0.1.0` | 0.128 | 0.140 | **Blood 1.09×** | 1824 KiB | 2176 KiB | 161.3 KiB | 379.1 KiB | -57% |
| 218 | [`rtf-doc`](https://github.com/Blood-Libs/rtf-doc) | `v0.1.0` | 0.508 | 1.260 | **Blood 2.48×** | 2124 KiB | 2384 KiB | 175.3 KiB | 344.9 KiB | -49% |
| 219 | [`ssh-config`](https://github.com/Blood-Libs/ssh-config) | `v0.1.0` | 2.123 | 25.023 | **Blood 11.79×** | 2680 KiB | 3824 KiB | 256.5 KiB | 549.1 KiB | -53% |
| 220 | [`lha-archive`](https://github.com/Blood-Libs/lha-archive) | `v0.1.0` | 1.246 | 2.899 | **Blood 2.33×** | 1900 KiB | 2436 KiB | 184.7 KiB | 326.8 KiB | -43% |
| 221 | [`mp3-audio`](https://github.com/Blood-Libs/mp3-audio) | `v0.1.0` | 10.135 | 16.081 | **Blood 1.59×** | 1912 KiB | 2936 KiB | 245.7 KiB | 376.7 KiB | -35% |
| 222 | [`3mf-cad`](https://github.com/Blood-Libs/3mf-cad) | `v0.1.0` | 0.912 | 5.263 | **Blood 5.77×** | 3752 KiB | 2776 KiB | 325.5 KiB | 714.3 KiB | -54% |
| 223 | [`bvh-mocap`](https://github.com/Blood-Libs/bvh-mocap) | `v0.1.0` | 0.495 | 1.197 | **Blood 2.42×** | 1892 KiB | 2500 KiB | 157.6 KiB | 357.7 KiB | -56% |
| 224 | [`diameter-wire`](https://github.com/Blood-Libs/diameter-wire) | `v0.1.0` | 0.110 | 0.474 | **Blood 4.30×** | 1880 KiB | 2520 KiB | 152.4 KiB | 567.7 KiB | -73% |
| 225 | [`vpk-wad`](https://github.com/Blood-Libs/vpk-wad) | `v0.1.0` | 0.199 | 0.197 | Rust 1.01× | 2108 KiB | 2168 KiB | 159.5 KiB | 334.9 KiB | -52% |
| 226 | [`java-properties`](https://github.com/Blood-Libs/java-properties) | `v0.1.0` | 0.261 | 5.557 | **Blood 21.30×** | 1908 KiB | 3804 KiB | 163.9 KiB | 1829.7 KiB | -91% |
| 227 | [`gettext-po-mo`](https://github.com/Blood-Libs/gettext-po-mo) | `v0.1.0` | 0.288 | 1.898 | **Blood 6.59×** | 1912 KiB | 3320 KiB | 176.7 KiB | 389.3 KiB | -55% |
| 228 | [`cyclonedx-sbom`](https://github.com/Blood-Libs/cyclonedx-sbom) | `v0.1.0` | 0.619 | 1.876 | **Blood 3.03×** | 3452 KiB | 8084 KiB | 302.0 KiB | 3699.4 KiB | -92% |
| 229 | [`sarif-report`](https://github.com/Blood-Libs/sarif-report) | `v0.1.0` | 0.367 | 1.309 | **Blood 3.56×** | 2200 KiB | 6016 KiB | 267.5 KiB | 962.8 KiB | -72% |
| 230 | [`msi-installer`](https://github.com/Blood-Libs/msi-installer) | `v0.1.0` | 0.296 | 0.464 | **Blood 1.57×** | 1852 KiB | 2876 KiB | 189.8 KiB | 649.8 KiB | -71% |
| 231 | [`docx-ooxml`](https://github.com/Blood-Libs/docx-ooxml) | `v0.1.0` | 0.886 | 4.445 | **Blood 5.02×** | 4504 KiB | 9616 KiB | 310.9 KiB | 1125.1 KiB | -72% |
| 232 | [`git-conventional`](https://github.com/Blood-Libs/git-conventional) | `v0.1.0` | 0.318 | 0.714 | **Blood 2.25×** | 1896 KiB | 2224 KiB | 161.6 KiB | 316.9 KiB | -49% |
| 233 | [`har-archive`](https://github.com/Blood-Libs/har-archive) | `v0.1.0` | 0.443 | 1.840 | **Blood 4.15×** | 1932 KiB | 9460 KiB | 245.3 KiB | 610.3 KiB | -60% |
| 234 | [`fstab-table`](https://github.com/Blood-Libs/fstab-table) | `v0.1.0` | 0.387 | 2.669 | **Blood 6.89×** | 1816 KiB | 4184 KiB | 160.8 KiB | 319.6 KiB | -50% |
| 235 | [`codeowners`](https://github.com/Blood-Libs/codeowners) | `v0.1.0` | 0.499 | 10.414 | **Blood 20.86×** | 1832 KiB | 3320 KiB | 171.6 KiB | 1037.9 KiB | -83% |
| 236 | [`ods-spreadsheet`](https://github.com/Blood-Libs/ods-spreadsheet) | `v0.1.0` | 0.980 | 2.677 | **Blood 2.73×** | 4000 KiB | 5084 KiB | 326.8 KiB | 1135.1 KiB | -71% |
| 237 | [`opml-outline`](https://github.com/Blood-Libs/opml-outline) | `v0.1.0` | 0.325 | 0.953 | **Blood 2.93×** | 1932 KiB | 3264 KiB | 190.9 KiB | 380.7 KiB | -50% |
| 238 | [`nifti-neuro`](https://github.com/Blood-Libs/nifti-neuro) | `v0.1.0` | 0.056 | 0.184 | **Blood 3.29×** | 1896 KiB | 2732 KiB | 151.0 KiB | 316.4 KiB | -52% |
| 239 | [`bacnet-wire`](https://github.com/Blood-Libs/bacnet-wire) | `v0.1.0` | 0.282 | 0.485 | **Blood 1.72×** | 1888 KiB | 2384 KiB | 166.0 KiB | 356.0 KiB | -53% |
| 240 | [`android-abxml`](https://github.com/Blood-Libs/android-abxml) | `v0.1.0` | 0.678 | 1.195 | **Blood 1.76×** | 1920 KiB | 2928 KiB | 214.1 KiB | 720.2 KiB | -70% |
| 241 | [`sgf-go`](https://github.com/Blood-Libs/sgf-go) | `v0.1.0` | 0.456 | 4.514 | **Blood 9.91×** | 1904 KiB | 13448 KiB | 201.7 KiB | 391.6 KiB | -48% |
| 242 | [`fastcgi-wire`](https://github.com/Blood-Libs/fastcgi-wire) | `v0.1.0` | 0.239 | 0.313 | **Blood 1.31×** | 1872 KiB | 2396 KiB | 147.1 KiB | 300.4 KiB | -51% |
| 243 | [`nginx-config`](https://github.com/Blood-Libs/nginx-config) | `v0.1.0` | 0.255 | 4.493 | **Blood 17.61×** | 1896 KiB | 4512 KiB | 156.5 KiB | 666.6 KiB | -77% |
| 244 | [`magic-infer`](https://github.com/Blood-Libs/magic-infer) | `v0.1.0` | 0.085 | 0.257 | **Blood 3.00×** | 1832 KiB | 2260 KiB | 174.1 KiB | 326.2 KiB | -47% |
| 245 | [`resolv-conf`](https://github.com/Blood-Libs/resolv-conf) | `v0.1.0` | 0.179 | 0.452 | **Blood 2.53×** | 1828 KiB | 2208 KiB | 164.8 KiB | 323.2 KiB | -49% |
| 246 | [`cobs-framing`](https://github.com/Blood-Libs/cobs-framing) | `v0.1.0` | 0.920 | 1.187 | **Blood 1.29×** | 1904 KiB | 2416 KiB | 149.8 KiB | 302.0 KiB | -50% |
| 247 | [`public-suffix`](https://github.com/Blood-Libs/public-suffix) | `v0.1.0` | 0.786 | 1.342 | **Blood 1.71×** | 1856 KiB | 2700 KiB | 154.0 KiB | 323.7 KiB | -52% |
| 248 | [`oci-spec`](https://github.com/Blood-Libs/oci-spec) | `v0.1.0` | 0.542 | 0.649 | **Blood 1.20×** | 2188 KiB | 3556 KiB | 254.6 KiB | 2179.1 KiB | -88% |
| 249 | [`git-mailmap`](https://github.com/Blood-Libs/git-mailmap) | `v0.1.0` | 0.430 | 0.812 | **Blood 1.89×** | 2368 KiB | 2748 KiB | 159.6 KiB | 409.4 KiB | -61% |
| 250 | [`proguard-map`](https://github.com/Blood-Libs/proguard-map) | `v0.1.0` | 0.688 | 2.037 | **Blood 2.96×** | 3172 KiB | 5008 KiB | 343.2 KiB | 430.3 KiB | -20% |
| 251 | [`grok-patterns`](https://github.com/Blood-Libs/grok-patterns) | `v0.1.0` | 5.015 | 2.485 | Rust 2.02× | 2684 KiB | 4044 KiB | 797.3 KiB | 1828.5 KiB | -56% |
| 252 | [`devicetree-fdt`](https://github.com/Blood-Libs/devicetree-fdt) | `v0.1.0` | 0.420 | 0.547 | **Blood 1.30×** | 1916 KiB | 2136 KiB | 173.3 KiB | 334.8 KiB | -48% |
| 253 | [`smbios-dmi`](https://github.com/Blood-Libs/smbios-dmi) | `v0.1.0` | 0.170 | 0.706 | **Blood 4.16×** | 1908 KiB | 2244 KiB | 186.6 KiB | 318.0 KiB | -41% |
| 254 | [`netrc-auth`](https://github.com/Blood-Libs/netrc-auth) | `v0.1.0` | 0.201 | 1.142 | **Blood 5.67×** | 1868 KiB | 2224 KiB | 156.1 KiB | 310.4 KiB | -50% |
| 255 | [`mavlink-wire`](https://github.com/Blood-Libs/mavlink-wire) | `v0.1.0` | 0.268 | 0.383 | **Blood 1.43×** | 1860 KiB | 2412 KiB | 152.0 KiB | 382.6 KiB | -60% |
| 256 | [`logfmt-kv`](https://github.com/Blood-Libs/logfmt-kv) | `v0.1.0` | 0.270 | 1.304 | **Blood 4.82×** | 1864 KiB | 2264 KiB | 152.8 KiB | 301.4 KiB | -49% |
| 257 | [`deb822-dpkg`](https://github.com/Blood-Libs/deb822-dpkg) | `v0.1.0` | 0.282 | 1.943 | **Blood 6.88×** | 1888 KiB | 4756 KiB | 164.2 KiB | 1707.6 KiB | -90% |
| 258 | [`ublox-ubx`](https://github.com/Blood-Libs/ublox-ubx) | `v0.1.0` | 0.124 | 0.159 | **Blood 1.28×** | 1856 KiB | 2240 KiB | 147.8 KiB | 327.2 KiB | -55% |
| 259 | [`edid-display`](https://github.com/Blood-Libs/edid-display) | `v0.1.0` | 0.083 | 0.204 | **Blood 2.44×** | 1896 KiB | 2276 KiB | 146.5 KiB | 310.1 KiB | -53% |
| 260 | [`someip-wire`](https://github.com/Blood-Libs/someip-wire) | `v0.1.0` | 0.193 | 0.210 | **Blood 1.09×** | 1896 KiB | 2184 KiB | 151.3 KiB | 311.8 KiB | -51% |
| 261 | [`fb2-ebook`](https://github.com/Blood-Libs/fb2-ebook) | `v0.1.0` | 0.331 | 1.679 | **Blood 5.08×** | 2188 KiB | 2972 KiB | 244.4 KiB | 942.3 KiB | -74% |
| 262 | [`alpm-pkg`](https://github.com/Blood-Libs/alpm-pkg) | `v0.1.0` | 0.266 | 6.792 | **Blood 25.57×** | 1900 KiB | 3328 KiB | 178.7 KiB | 1236.5 KiB | -86% |
| 263 | [`mt940-swift`](https://github.com/Blood-Libs/mt940-swift) | `v0.1.0` | 0.506 | 11.627 | **Blood 23.00×** | 1888 KiB | 3920 KiB | 174.8 KiB | 503.0 KiB | -65% |
| 264 | [`musicxml`](https://github.com/Blood-Libs/musicxml) | `v0.1.0` | 0.345 | 1.802 | **Blood 5.23×** | 1860 KiB | 11596 KiB | 222.0 KiB | 1998.4 KiB | -89% |
| 265 | [`ipnet-cidr`](https://github.com/Blood-Libs/ipnet-cidr) | `v0.1.0` | 0.599 | 1.068 | **Blood 1.78×** | 2104 KiB | 2372 KiB | 210.0 KiB | 334.5 KiB | -37% |
| 266 | [`humantime`](https://github.com/Blood-Libs/humantime) | `v0.1.0` | 0.300 | 0.838 | **Blood 2.79×** | 1872 KiB | 2156 KiB | 156.3 KiB | 316.0 KiB | -51% |
| 267 | [`borsh-codec`](https://github.com/Blood-Libs/borsh-codec) | `v0.1.0` | 0.335 | 0.520 | **Blood 1.55×** | 1860 KiB | 2224 KiB | 154.3 KiB | 321.0 KiB | -52% |
| 268 | [`http-range`](https://github.com/Blood-Libs/http-range) | `v0.1.0` | 0.212 | 0.401 | **Blood 1.89×** | 1872 KiB | 2204 KiB | 150.9 KiB | 307.9 KiB | -51% |
| 269 | [`bytesize`](https://github.com/Blood-Libs/bytesize) | `v0.1.0` | 0.779 | 2.910 | **Blood 3.74×** | 1912 KiB | 2120 KiB | 150.8 KiB | 331.5 KiB | -55% |
| 270 | [`scale-codec`](https://github.com/Blood-Libs/scale-codec) | `v0.1.0` | 0.326 | 0.516 | **Blood 1.59×** | 1880 KiB | 2196 KiB | 157.1 KiB | 314.4 KiB | -50% |
| 271 | [`eth-rlp`](https://github.com/Blood-Libs/eth-rlp) | `v0.1.0` | 0.544 | 0.528 | Rust 1.03× | 1864 KiB | 2144 KiB | 209.0 KiB | 338.4 KiB | -38% |
| 272 | [`bip39-mnemonic`](https://github.com/Blood-Libs/bip39-mnemonic) | `v0.1.0` | 5.492 | 9.120 | **Blood 1.66×** | 1600 KiB | 2164 KiB | 200.0 KiB | 432.8 KiB | -54% |
| 273 | [`woothee-ua`](https://github.com/Blood-Libs/woothee-ua) | `v0.1.0` | 0.329 | 1.778 | **Blood 5.41×** | 1936 KiB | 4968 KiB | 200.4 KiB | 1758.7 KiB | -89% |
| 274 | [`http-cache-policy`](https://github.com/Blood-Libs/http-cache-policy) | `v0.1.0` | 0.214 | 1.247 | **Blood 5.84×** | 2164 KiB | 2456 KiB | 239.9 KiB | 452.8 KiB | -47% |
| 275 | [`heck-case`](https://github.com/Blood-Libs/heck-case) | `v0.1.0` | 6.218 | 20.564 | **Blood 3.31×** | 2128 KiB | 2124 KiB | 178.6 KiB | 333.0 KiB | -46% |
| 276 | [`email-address`](https://github.com/Blood-Libs/email-address) | `v0.1.0` | 0.779 | 2.418 | **Blood 3.10×** | 1884 KiB | 2184 KiB | 155.7 KiB | 310.9 KiB | -50% |
| 277 | [`data-url`](https://github.com/Blood-Libs/data-url) | `v0.1.0` | 0.191 | 0.411 | **Blood 2.15×** | 1892 KiB | 2424 KiB | 170.8 KiB | 316.3 KiB | -46% |
| 278 | [`deunicode`](https://github.com/Blood-Libs/deunicode) | `v0.1.0` | 0.478 | 0.858 | **Blood 1.79×** | 2228 KiB | 2484 KiB | 471.5 KiB | 765.5 KiB | -38% |
| 279 | [`snowball-stemmer`](https://github.com/Blood-Libs/snowball-stemmer) | `v0.1.0` | 3.911 | 3.722 | Rust 1.05× | 1880 KiB | 2180 KiB | 217.8 KiB | 401.7 KiB | -46% |
| 280 | [`cvss-score`](https://github.com/Blood-Libs/cvss-score) | `v0.1.0` | 0.700 | 7.177 | **Blood 10.25×** | 1900 KiB | 2836 KiB | 183.4 KiB | 389.2 KiB | -53% |
| 281 | [`whatlang`](https://github.com/Blood-Libs/whatlang) | `v0.1.0` | 5.319 | 35.084 | **Blood 6.60×** | 2204 KiB | 2664 KiB | 268.9 KiB | 556.6 KiB | -52% |
| 282 | [`ssri-integrity`](https://github.com/Blood-Libs/ssri-integrity) | `v0.1.0` | 0.887 | 1.135 | **Blood 1.28×** | 1872 KiB | 2488 KiB | 274.1 KiB | 389.2 KiB | -30% |
| 283 | [`eui48-mac`](https://github.com/Blood-Libs/eui48-mac) | `v0.1.0` | 0.024 | 8.976 | **Blood 369.28×** | 1608 KiB | 3212 KiB | 147.1 KiB | 1657.2 KiB | -91% |
| 284 | [`osc-wire`](https://github.com/Blood-Libs/osc-wire) | `v0.1.0` | 0.394 | 1.334 | **Blood 3.38×** | 1912 KiB | 2236 KiB | 156.3 KiB | 315.5 KiB | -50% |
| 285 | [`sqids`](https://github.com/Blood-Libs/sqids) | `v0.1.0` | 10.293 | 36.674 | **Blood 3.56×** | 1892 KiB | 2152 KiB | 168.6 KiB | 396.4 KiB | -57% |
| 286 | [`eth-ssz`](https://github.com/Blood-Libs/eth-ssz) | `v0.1.0` | 1.081 | 5.641 | **Blood 5.22×** | 1888 KiB | 2212 KiB | 183.6 KiB | 349.3 KiB | -47% |
| 287 | [`garmin-fit`](https://github.com/Blood-Libs/garmin-fit) | `v0.1.0` | 0.859 | 11.022 | **Blood 12.83×** | 1896 KiB | 19164 KiB | 169.0 KiB | 1792.9 KiB | -91% |
| 288 | [`zxcvbn`](https://github.com/Blood-Libs/zxcvbn) | `v0.1.0` | 6.191 | 32.421 | **Blood 5.24×** | 2760 KiB | 10620 KiB | 1182.9 KiB | 2924.1 KiB | -60% |
| 289 | [`eth-abi`](https://github.com/Blood-Libs/eth-abi) | `v0.1.0` | 0.282 | 0.640 | **Blood 2.27×** | 1852 KiB | 2192 KiB | 191.7 KiB | 342.2 KiB | -44% |
| 290 | [`content-disposition`](https://github.com/Blood-Libs/content-disposition) | `v0.1.0` | 0.404 | 1.296 | **Blood 3.21×** | 1868 KiB | 2460 KiB | 166.8 KiB | 552.2 KiB | -70% |
| 291 | [`bip32-hd`](https://github.com/Blood-Libs/bip32-hd) | `v0.1.0` | 1.073 | 3.907 | **Blood 3.64×** | 1960 KiB | 2144 KiB | 282.4 KiB | 464.4 KiB | -39% |
| 292 | [`git-url-parse`](https://github.com/Blood-Libs/git-url-parse) | `v0.1.0` | 0.070 | 0.823 | **Blood 11.71×** | 1692 KiB | 2224 KiB | 163.4 KiB | 564.1 KiB | -71% |
| 293 | [`cookie`](https://github.com/Blood-Libs/cookie) | `v0.1.0` | 0.421 | 0.918 | **Blood 2.18×** | 2152 KiB | 2200 KiB | 226.2 KiB | 421.4 KiB | -46% |
| 294 | [`mediatype`](https://github.com/Blood-Libs/mediatype) | `v0.1.0` | 1.064 | 2.554 | **Blood 2.40×** | 2000 KiB | 2540 KiB | 175.4 KiB | 317.3 KiB | -45% |
| 295 | [`pem-rfc7468`](https://github.com/Blood-Libs/pem-rfc7468) | `v0.1.0` | 0.580 | 1.756 | **Blood 3.03×** | 2176 KiB | 2736 KiB | 169.2 KiB | 322.3 KiB | -48% |
| 296 | [`asn1-der`](https://github.com/Blood-Libs/asn1-der) | `v0.1.0` | 0.463 | 0.764 | **Blood 1.65×** | 1924 KiB | 2388 KiB | 198.2 KiB | 411.4 KiB | -52% |
| 297 | [`strsim`](https://github.com/Blood-Libs/strsim) | `v0.1.0` | 6.312 | 20.997 | **Blood 3.33×** | 1624 KiB | 2232 KiB | 217.0 KiB | 326.9 KiB | -34% |
| 298 | [`glob-match`](https://github.com/Blood-Libs/glob-match) | `v0.1.0` | 0.649 | 1.325 | **Blood 2.04×** | 1628 KiB | 1972 KiB | 172.9 KiB | 305.6 KiB | -43% |
| 299 | [`unicode-bidi`](https://github.com/Blood-Libs/unicode-bidi) | `v0.1.0` | 0.443 | 1.116 | **Blood 2.52×** | 1656 KiB | 1936 KiB | 204.3 KiB | 351.4 KiB | -42% |
| 300 | [`aho-corasick`](https://github.com/Blood-Libs/aho-corasick) | `v0.1.0` | 0.835 | 1.127 | **Blood 1.35×** | 2408 KiB | 2780 KiB | 202.5 KiB | 543.3 KiB | -63% |
| 301 | [`x509-parser`](https://github.com/Blood-Libs/x509-parser) | `v0.1.0` | 0.441 | 0.834 | **Blood 1.89×** | 1904 KiB | 2508 KiB | 181.8 KiB | 447.9 KiB | -59% |
| 302 | [`cid-multihash`](https://github.com/Blood-Libs/cid-multihash) | `v0.1.0` | 0.465 | 0.813 | **Blood 1.75×** | 1688 KiB | 2008 KiB | 194.6 KiB | 387.8 KiB | -50% |
| 303 | [`crc-catalog`](https://github.com/Blood-Libs/crc-catalog) | `v0.1.0` | 0.416 | 3.223 | **Blood 7.76×** | 2132 KiB | 2216 KiB | 397.1 KiB | 311.0 KiB | +28% |
| 304 | [`data-encoding`](https://github.com/Blood-Libs/data-encoding) | `v0.1.0` | 0.494 | 0.615 | **Blood 1.24×** | 1860 KiB | 2448 KiB | 205.5 KiB | 380.7 KiB | -46% |
| 305 | [`weezl-lzw`](https://github.com/Blood-Libs/weezl-lzw) | `v0.1.0` | 2.648 | 4.021 | **Blood 1.52×** | 2616 KiB | 3164 KiB | 194.6 KiB | 339.6 KiB | -43% |
| 306 | [`scrypt`](https://github.com/Blood-Libs/scrypt) | `v0.1.0` | 6.398 | 6.516 | **Blood 1.02×** | 2652 KiB | 3696 KiB | 186.8 KiB | 317.5 KiB | -41% |
| 307 | [`bcrypt`](https://github.com/Blood-Libs/bcrypt) | `v0.1.0` | 16.450 | 19.349 | **Blood 1.18×** | 1664 KiB | 1924 KiB | 165.0 KiB | 320.6 KiB | -49% |
| 308 | [`shellexpand`](https://github.com/Blood-Libs/shellexpand) | `v0.1.0` | 0.847 | 1.283 | **Blood 1.51×** | 1820 KiB | 2180 KiB | 160.6 KiB | 315.1 KiB | -49% |
| 309 | [`mime-guess`](https://github.com/Blood-Libs/mime-guess) | `v0.1.0` | 0.418 | 0.970 | **Blood 2.32×** | 1916 KiB | 2428 KiB | 237.8 KiB | 615.3 KiB | -61% |
| 310 | [`urlpattern`](https://github.com/Blood-Libs/urlpattern) | `v0.1.0` | 0.597 | 7.448 | **Blood 12.47×** | 2200 KiB | 8016 KiB | 333.8 KiB | 2057.4 KiB | -84% |
| 311 | [`ryu`](https://github.com/Blood-Libs/ryu) | `v0.1.0` | 0.651 | 0.686 | **Blood 1.05×** | 1856 KiB | 1972 KiB | 166.0 KiB | 316.2 KiB | -48% |
| 312 | [`fast-float`](https://github.com/Blood-Libs/fast-float) | `v0.1.0` | 1.721 | 1.702 | Rust 1.01× | 1820 KiB | 2176 KiB | 163.6 KiB | 319.0 KiB | -49% |
| 313 | [`num-bigint`](https://github.com/Blood-Libs/num-bigint) | `v0.1.0` | 0.715 | 0.996 | **Blood 1.39×** | 1848 KiB | 2040 KiB | 221.9 KiB | 402.1 KiB | -45% |
| 314 | [`form-urlencoded`](https://github.com/Blood-Libs/form-urlencoded) | `v0.1.0` | 1.112 | 2.114 | **Blood 1.90×** | 2140 KiB | 2564 KiB | 161.6 KiB | 304.5 KiB | -47% |
| 315 | [`xxhash`](https://github.com/Blood-Libs/xxhash) | `v0.1.0` | 0.561 | 0.528 | Rust 1.06× | 2176 KiB | 2384 KiB | 181.3 KiB | 336.5 KiB | -46% |
| 316 | [`html-escape`](https://github.com/Blood-Libs/html-escape) | `v0.1.0` | 0.500 | 0.663 | **Blood 1.33×** | 1932 KiB | 2544 KiB | 211.3 KiB | 493.7 KiB | -57% |
| 317 | [`node-semver`](https://github.com/Blood-Libs/node-semver) | `v0.1.0` | 0.815 | 1.281 | **Blood 1.57×** | 1872 KiB | 2272 KiB | 215.8 KiB | 373.8 KiB | -42% |
| 318 | [`serde-qs`](https://github.com/Blood-Libs/serde-qs) | `v0.1.0` | 0.845 | 1.318 | **Blood 1.56×** | 1608 KiB | 2512 KiB | 221.1 KiB | 506.0 KiB | -56% |
| 319 | [`pkcs8-spki`](https://github.com/Blood-Libs/pkcs8-spki) | `v0.1.0` | 0.270 | 0.579 | **Blood 2.15×** | 1928 KiB | 2404 KiB | 187.9 KiB | 393.0 KiB | -52% |
| 320 | [`mustache`](https://github.com/Blood-Libs/mustache) | `v0.1.0` | 0.295 | 0.674 | **Blood 2.29×** | 2664 KiB | 3232 KiB | 303.1 KiB | 404.9 KiB | -25% |
| 321 | [`miniz-oxide`](https://github.com/Blood-Libs/miniz-oxide) | `v0.1.0` | 0.376 | 0.386 | **Blood 1.03×** | 2120 KiB | 3528 KiB | 210.1 KiB | 347.2 KiB | -39% |
| 322 | [`dotenvy`](https://github.com/Blood-Libs/dotenvy) | `v0.1.0` | 0.205 | 1.002 | **Blood 4.88×** | 1932 KiB | 2224 KiB | 179.6 KiB | 325.9 KiB | -45% |
| 323 | [`aws-sigv4`](https://github.com/Blood-Libs/aws-sigv4) | `v0.1.0` | 0.581 | 1.009 | **Blood 1.74×** | 2140 KiB | 2420 KiB | 254.6 KiB | 499.2 KiB | -49% |
| 324 | [`json-patch`](https://github.com/Blood-Libs/json-patch) | `v0.1.0` | 1.183 | 1.855 | **Blood 1.57×** | 2700 KiB | 3388 KiB | 300.1 KiB | 450.5 KiB | -33% |
| 325 | [`chacha20poly1305`](https://github.com/Blood-Libs/chacha20poly1305) | `v0.1.0` | 4.074 | 3.881 | Rust 1.05× | 1888 KiB | 2228 KiB | 159.3 KiB | 330.4 KiB | -52% |
| 326 | [`typed-path`](https://github.com/Blood-Libs/typed-path) | `v0.1.0` | 2.649 | 5.545 | **Blood 2.09×** | 1856 KiB | 2220 KiB | 199.5 KiB | 330.6 KiB | -40% |
| 327 | [`kurbo`](https://github.com/Blood-Libs/kurbo) | `v0.1.0` | 0.871 | 0.765 | Rust 1.14× | 2180 KiB | 2180 KiB | 244.1 KiB | 410.9 KiB | -41% |
| 328 | [`statrs`](https://github.com/Blood-Libs/statrs) | `v0.1.0` | 1.228 | 1.235 | **Blood 1.01×** | 1920 KiB | 2860 KiB | 228.7 KiB | 391.9 KiB | -42% |
| 329 | [`rustfft`](https://github.com/Blood-Libs/rustfft) | `v0.1.0` | 4.383 | 1.971 | Rust 2.22× | 2940 KiB | 3900 KiB | 270.8 KiB | 1144.3 KiB | -76% |
| 330 | [`multiaddr`](https://github.com/Blood-Libs/multiaddr) | `v0.1.0` | 0.835 | 2.208 | **Blood 2.64×** | 1916 KiB | 2240 KiB | 258.7 KiB | 459.1 KiB | -44% |
| 331 | [`memchr`](https://github.com/Blood-Libs/memchr) | `v0.1.0` | 0.908 | 1.643 | **Blood 1.81×** | 3208 KiB | 3520 KiB | 176.9 KiB | 328.3 KiB | -46% |
| 332 | [`sha3`](https://github.com/Blood-Libs/sha3) | `v0.1.0` | 1.887 | 2.008 | **Blood 1.06×** | 1640 KiB | 1896 KiB | 161.0 KiB | 330.3 KiB | -51% |
| 333 | [`blake2`](https://github.com/Blood-Libs/blake2) | `v0.1.0` | 4.947 | 2.417 | Rust 2.05× | 1656 KiB | 2160 KiB | 189.0 KiB | 323.2 KiB | -42% |
| 334 | [`aes-gcm-siv`](https://github.com/Blood-Libs/aes-gcm-siv) | `v0.1.0` | 2.411 | 0.515 | Rust 4.68× | 1636 KiB | 1956 KiB | 169.6 KiB | 363.9 KiB | -53% |
| 335 | [`spade`](https://github.com/Blood-Libs/spade) | `v0.1.0` | 1.671 | 0.749 | Rust 2.23× | 2172 KiB | 2436 KiB | 213.0 KiB | 470.1 KiB | -55% |
| 336 | [`ammonia`](https://github.com/Blood-Libs/ammonia) | `v0.1.0` | 0.611 | 1.891 | **Blood 3.09×** | 2368 KiB | 3824 KiB | 496.3 KiB | 1632.6 KiB | -70% |
| 337 | [`phonenumber`](https://github.com/Blood-Libs/phonenumber) | `v0.1.0` | 0.541 | 933.717 | **Blood 1725.59×** | 1704 KiB | 23572 KiB | 302.8 KiB | 2943.2 KiB | -90% |
| 338 | [`linkify`](https://github.com/Blood-Libs/linkify) | `v0.1.0` | 0.323 | 0.521 | **Blood 1.61×** | 1908 KiB | 2392 KiB | 156.1 KiB | 313.0 KiB | -50% |
| 339 | [`xorf`](https://github.com/Blood-Libs/xorf) | `v0.1.0` | 2.827 | 3.447 | **Blood 1.22×** | 4680 KiB | 6420 KiB | 168.7 KiB | 327.0 KiB | -48% |
| 340 | [`reed-solomon`](https://github.com/Blood-Libs/reed-solomon) | `v0.1.0` | 1.121 | 1.162 | **Blood 1.04×** | 2168 KiB | 2992 KiB | 210.1 KiB | 449.9 KiB | -53% |

## WASM32 Results (`wasm32-unknown-unknown`, Node v22 V8, 0 Host Imports)

| # | Library | Blood ms | Rust ms | Faster | Blood `speed` gz | Rust `speed` gz | Blood `Oz` gz | Rust `Oz` gz | Δ `Oz` gz |
|---|---|---:|---:|---|---:|---:|---:|---:|---:|
| 01 | [`minijinja`](https://github.com/Blood-Libs/minijinja) | 0.303 | 0.678 | **Blood 2.23×** | 230.9 KiB | 314.4 KiB | **182.1 KiB** | 229.3 KiB | -21% |
| 02 | [`jsonschema`](https://github.com/Blood-Libs/jsonschema) | 0.971 | N/A | **Blood only** | 401.8 KiB | N/A | **292.8 KiB** | N/A | — |
| 03 | [`cel`](https://github.com/Blood-Libs/cel) | 3.698 | 10.977 | **Blood 2.97×** | 340.9 KiB | 584.4 KiB | **264.9 KiB** | 493.5 KiB | -46% |
| 04 | [`xlsx`](https://github.com/Blood-Libs/xlsx) | 2.380 | N/A | **Blood only** | 277.6 KiB | N/A | **214.3 KiB** | N/A | — |
| 05 | [`mail-parser`](https://github.com/Blood-Libs/mail-parser) | 1.056 | 0.945 | Rust 1.12× | 101.3 KiB | 134.0 KiB | **83.6 KiB** | 121.0 KiB | -31% |
| 06 | [`web-feeds`](https://github.com/Blood-Libs/web-feeds) | 1.301 | N/A | **Blood only** | 230.8 KiB | N/A | **177.4 KiB** | N/A | — |
| 07 | [`sqlparser`](https://github.com/Blood-Libs/sqlparser) | 1.563 | 6.746 | **Blood 4.32×** | 89.5 KiB | 729.5 KiB | **56.8 KiB** | 464.2 KiB | -88% |
| 08 | [`taffy`](https://github.com/Blood-Libs/taffy) | 0.470 | 0.506 | **Blood 1.08×** | 69.6 KiB | 117.3 KiB | **49.7 KiB** | 96.5 KiB | -48% |
| 09 | [`rrule`](https://github.com/Blood-Libs/rrule) | 1.044 | N/A | **Blood only** | 93.1 KiB | N/A | **68.2 KiB** | N/A | — |
| 10 | [`acp`](https://github.com/Blood-Libs/acp) | 1.464 | 2.321 | **Blood 1.59×** | 269.4 KiB | 295.0 KiB | **169.3 KiB** | 222.0 KiB | -24% |
| 11 | [`tantivy`](https://github.com/Blood-Libs/tantivy) | 2.122 | N/A | **Blood only** | 179.0 KiB | N/A | **130.2 KiB** | N/A | — |
| 12 | [`oxc-parser`](https://github.com/Blood-Libs/oxc-parser) | 1.615 | 0.954 | Rust 1.69× | 112.7 KiB | 313.2 KiB | **80.6 KiB** | 217.5 KiB | -63% |
| 13 | [`geo-rstar`](https://github.com/Blood-Libs/geo-rstar) | 1.561 | 2.399 | **Blood 1.54×** | 23.3 KiB | 29.6 KiB | **19.2 KiB** | 27.9 KiB | -31% |
| 14 | [`xml-encoding`](https://github.com/Blood-Libs/xml-encoding) | 1.825 | 1.389 | Rust 1.31× | 91.2 KiB | 162.8 KiB | **87.7 KiB** | 155.1 KiB | -43% |
| 15 | [`jaq`](https://github.com/Blood-Libs/jaq) | 0.967 | 13.462 | **Blood 13.91×** | 550.4 KiB | 298.7 KiB | **423.3 KiB** | 221.8 KiB | +91% |
| 16 | [`whatwg-url`](https://github.com/Blood-Libs/whatwg-url) | 1.556 | 2.142 | **Blood 1.38×** | 53.2 KiB | 90.4 KiB | **41.9 KiB** | 83.3 KiB | -50% |
| 17 | [`tiktoken`](https://github.com/Blood-Libs/tiktoken) | 1.663 | 8.588 | **Blood 5.16×** | 56.9 KiB | 412.2 KiB | **50.8 KiB** | 345.5 KiB | -85% |
| 18 | [`graphql-parser`](https://github.com/Blood-Libs/graphql-parser) | 1.352 | 3.427 | **Blood 2.54×** | 65.8 KiB | 102.6 KiB | **55.1 KiB** | 87.7 KiB | -37% |
| 19 | [`hcl`](https://github.com/Blood-Libs/hcl) | 1.427 | 2.123 | **Blood 1.49×** | 80.5 KiB | 132.6 KiB | **65.0 KiB** | 108.7 KiB | -40% |
| 20 | [`qrcode`](https://github.com/Blood-Libs/qrcode) | 1.625 | 126.742 | **Blood 77.98×** | 21.6 KiB | 21.8 KiB | **18.3 KiB** | 21.0 KiB | -13% |
| 21 | [`wasmparser`](https://github.com/Blood-Libs/wasmparser) | 0.906 | 1.416 | **Blood 1.56×** | 53.1 KiB | 119.8 KiB | **39.8 KiB** | 102.5 KiB | -61% |
| 22 | [`fst`](https://github.com/Blood-Libs/fst) | 5.101 | 11.786 | **Blood 2.31×** | 71.0 KiB | 56.5 KiB | **60.7 KiB** | 52.4 KiB | +16% |
| 23 | [`jsonpath`](https://github.com/Blood-Libs/jsonpath) | 0.830 | 4.340 | **Blood 5.23×** | 290.0 KiB | 424.2 KiB | **222.3 KiB** | 351.7 KiB | -37% |
| 24 | [`uuid-ulid`](https://github.com/Blood-Libs/uuid-ulid) | 1.013 | 1.202 | **Blood 1.19×** | 11.5 KiB | 13.3 KiB | **9.5 KiB** | 12.7 KiB | -25% |
| 25 | [`zstd`](https://github.com/Blood-Libs/zstd) | 0.419 | 1.021 | **Blood 2.44×** | 35.3 KiB | 53.1 KiB | **24.7 KiB** | 46.3 KiB | -47% |
| 26 | [`fluent`](https://github.com/Blood-Libs/fluent) | 0.137 | 0.147 | **Blood 1.07×** | 103.6 KiB | 84.3 KiB | **84.2 KiB** | 69.3 KiB | +21% |
| 27 | [`unicode-text`](https://github.com/Blood-Libs/unicode-text) | 0.223 | 0.762 | **Blood 3.42×** | 88.5 KiB | 115.0 KiB | **85.8 KiB** | 112.5 KiB | -24% |
| 28 | [`kdl`](https://github.com/Blood-Libs/kdl) | 0.893 | 20.030 | **Blood 22.44×** | 67.0 KiB | 116.5 KiB | **57.7 KiB** | 84.6 KiB | -32% |
| 29 | [`crdt`](https://github.com/Blood-Libs/crdt) | 0.409 | 2.376 | **Blood 5.81×** | 28.2 KiB | 32.0 KiB | **19.9 KiB** | 25.9 KiB | -23% |
| 30 | [`promql`](https://github.com/Blood-Libs/promql) | 1.527 | N/A | **Blood only** | 262.7 KiB | N/A | **215.6 KiB** | N/A | — |
| 31 | [`ron`](https://github.com/Blood-Libs/ron) | 1.046 | 2.039 | **Blood 1.95×** | 73.9 KiB | 79.0 KiB | **57.3 KiB** | 74.0 KiB | -23% |
| 32 | [`handlebars`](https://github.com/Blood-Libs/handlebars) | 0.390 | 0.456 | **Blood 1.17×** | 116.1 KiB | 147.0 KiB | **98.8 KiB** | 100.9 KiB | -2% |
| 33 | [`calcard`](https://github.com/Blood-Libs/calcard) | 0.284 | N/A | **Blood only** | 92.3 KiB | N/A | **75.9 KiB** | N/A | — |
| 34 | [`bson`](https://github.com/Blood-Libs/bson) | 0.262 | N/A | **Blood only** | 29.6 KiB | N/A | **25.1 KiB** | N/A | — |
| 35 | [`jmespath`](https://github.com/Blood-Libs/jmespath) | 0.416 | 0.215 | Rust 1.93× | 179.2 KiB | 81.2 KiB | **136.3 KiB** | 56.5 KiB | +141% |
| 36 | [`base58-bech32`](https://github.com/Blood-Libs/base58-bech32) | 0.547 | 1.890 | **Blood 3.45×** | 16.5 KiB | 23.6 KiB | **14.8 KiB** | 22.5 KiB | -34% |
| 37 | [`postcard`](https://github.com/Blood-Libs/postcard) | 0.230 | 0.248 | **Blood 1.08×** | 17.1 KiB | 12.9 KiB | **13.9 KiB** | 11.4 KiB | +21% |
| 38 | [`avro`](https://github.com/Blood-Libs/avro) | 0.120 | 0.322 | **Blood 2.69×** | 103.0 KiB | 217.4 KiB | **79.7 KiB** | 160.8 KiB | -50% |
| 39 | [`liquid`](https://github.com/Blood-Libs/liquid) | 0.462 | 2.157 | **Blood 4.66×** | 170.6 KiB | 614.5 KiB | **138.0 KiB** | 477.3 KiB | -71% |
| 40 | [`casbin`](https://github.com/Blood-Libs/casbin) | 0.068 | N/A | **Blood only** | 364.0 KiB | N/A | **283.9 KiB** | N/A | — |
| 41 | [`prql`](https://github.com/Blood-Libs/prql) | 1.678 | N/A | **Blood only** | 195.4 KiB | N/A | **147.2 KiB** | N/A | — |
| 42 | [`json5`](https://github.com/Blood-Libs/json5) | 0.175 | 0.480 | **Blood 2.74×** | 41.4 KiB | 41.4 KiB | **37.5 KiB** | 40.7 KiB | -8% |
| 43 | [`textwrap`](https://github.com/Blood-Libs/textwrap) | 3.006 | 2.757 | Rust 1.09× | 28.6 KiB | 28.0 KiB | **23.7 KiB** | 25.3 KiB | -7% |
| 44 | [`spdx`](https://github.com/Blood-Libs/spdx) | 0.287 | 0.217 | Rust 1.32× | 30.2 KiB | 43.1 KiB | **28.5 KiB** | 40.0 KiB | -29% |
| 45 | [`html5`](https://github.com/Blood-Libs/html5) | 2.040 | 3.733 | **Blood 1.83×** | 83.0 KiB | 187.7 KiB | **71.4 KiB** | 189.9 KiB | -62% |
| 46 | [`geohash-olc`](https://github.com/Blood-Libs/geohash-olc) | 0.238 | 1.403 | **Blood 5.90×** | 14.3 KiB | 26.5 KiB | **12.1 KiB** | 23.8 KiB | -49% |
| 47 | [`raft`](https://github.com/Blood-Libs/raft) | 0.137 | N/A | **Blood only** | 37.1 KiB | N/A | **30.4 KiB** | N/A | — |
| 48 | [`rego`](https://github.com/Blood-Libs/rego) | 0.426 | 7.667 | **Blood 18.00×** | 485.4 KiB | 577.1 KiB | **370.4 KiB** | 403.9 KiB | -8% |
| 49 | [`jsonnet`](https://github.com/Blood-Libs/jsonnet) | 0.521 | 1.431 | **Blood 2.74×** | 319.3 KiB | 583.0 KiB | **256.4 KiB** | 439.2 KiB | -42% |
| 50 | [`ion`](https://github.com/Blood-Libs/ion) | 0.878 | 1.256 | **Blood 1.43×** | 78.5 KiB | 161.4 KiB | **65.6 KiB** | 142.3 KiB | -54% |
| 51 | [`ini`](https://github.com/Blood-Libs/ini) | 1.096 | 0.786 | Rust 1.39× | 19.8 KiB | 32.7 KiB | **16.7 KiB** | 27.0 KiB | -38% |
| 52 | [`sexpr-edn`](https://github.com/Blood-Libs/sexpr-edn) | 0.566 | 0.920 | **Blood 1.63×** | 55.7 KiB | 85.5 KiB | **47.5 KiB** | 74.9 KiB | -37% |
| 53 | [`uri-template`](https://github.com/Blood-Libs/uri-template) | 0.023 | 0.061 | **Blood 2.70×** | 37.8 KiB | 53.1 KiB | **27.7 KiB** | 40.2 KiB | -31% |
| 54 | [`phf`](https://github.com/Blood-Libs/phf) | 0.088 | 0.180 | **Blood 2.05×** | 18.0 KiB | 15.7 KiB | **15.9 KiB** | 12.2 KiB | +31% |
| 55 | [`wkt-wkb`](https://github.com/Blood-Libs/wkt-wkb) | 0.172 | 0.193 | **Blood 1.12×** | 30.4 KiB | 33.0 KiB | **28.0 KiB** | 32.7 KiB | -14% |
| 56 | [`ssh-key`](https://github.com/Blood-Libs/ssh-key) | 0.092 | 0.108 | **Blood 1.18×** | 20.7 KiB | 42.2 KiB | **19.8 KiB** | 40.2 KiB | -51% |
| 57 | [`cddl`](https://github.com/Blood-Libs/cddl) | 0.895 | N/A | **Blood only** | 419.9 KiB | N/A | **322.2 KiB** | N/A | — |
| 58 | [`biblatex`](https://github.com/Blood-Libs/biblatex) | 0.235 | 0.877 | **Blood 3.73×** | 108.1 KiB | 81.7 KiB | **82.6 KiB** | 65.8 KiB | +25% |
| 59 | [`pest`](https://github.com/Blood-Libs/pest) | 5.025 | 8.600 | **Blood 1.71×** | 64.6 KiB | 150.0 KiB | **55.5 KiB** | 127.4 KiB | -56% |
| 60 | [`capnp`](https://github.com/Blood-Libs/capnp) | 0.137 | 0.210 | **Blood 1.53×** | 19.9 KiB | 29.6 KiB | **17.9 KiB** | 28.3 KiB | -37% |
| 61 | [`purl-cpe`](https://github.com/Blood-Libs/purl-cpe) | 0.731 | 1.078 | **Blood 1.47×** | 35.9 KiB | 44.2 KiB | **27.7 KiB** | 39.0 KiB | -29% |
| 62 | [`jiff`](https://github.com/Blood-Libs/jiff) | 0.091 | 0.166 | **Blood 1.83×** | 23.2 KiB | 84.8 KiB | **20.0 KiB** | 80.1 KiB | -75% |
| 63 | [`wat`](https://github.com/Blood-Libs/wat) | 1.355 | 2.006 | **Blood 1.48×** | 113.5 KiB | 169.4 KiB | **85.7 KiB** | 139.3 KiB | -39% |
| 64 | [`pep440-pep508`](https://github.com/Blood-Libs/pep440-pep508) | 0.907 | 3.778 | **Blood 4.17×** | 40.9 KiB | 466.4 KiB | **34.1 KiB** | 400.9 KiB | -92% |
| 65 | [`dockerfile`](https://github.com/Blood-Libs/dockerfile) | 2.167 | 2.779 | **Blood 1.28×** | 54.9 KiB | 370.7 KiB | **42.6 KiB** | 314.7 KiB | -86% |
| 66 | [`orgize`](https://github.com/Blood-Libs/orgize) | 1.003 | 3.413 | **Blood 3.40×** | 82.5 KiB | 90.4 KiB | **66.5 KiB** | 81.4 KiB | -18% |
| 67 | [`rhai`](https://github.com/Blood-Libs/rhai) | 5.647 | 4.794 | Rust 1.18× | 237.6 KiB | 486.8 KiB | **182.0 KiB** | 347.4 KiB | -48% |
| 68 | [`syslog-cef`](https://github.com/Blood-Libs/syslog-cef) | 0.464 | 0.507 | **Blood 1.09×** | 14.7 KiB | 133.4 KiB | **13.2 KiB** | 132.0 KiB | -90% |
| 69 | [`fin-ids`](https://github.com/Blood-Libs/fin-ids) | 0.202 | 0.234 | **Blood 1.16×** | 5.4 KiB | 16.8 KiB | **4.1 KiB** | 16.0 KiB | -74% |
| 70 | [`bencode-torrent`](https://github.com/Blood-Libs/bencode-torrent) | 0.346 | 0.465 | **Blood 1.34×** | 9.9 KiB | 19.9 KiB | **8.0 KiB** | 18.7 KiB | -57% |
| 71 | [`starlark`](https://github.com/Blood-Libs/starlark) | 3.725 | N/A | **Blood only** | 229.8 KiB | N/A | **181.6 KiB** | N/A | — |
| 72 | [`http-sfv`](https://github.com/Blood-Libs/http-sfv) | 1.303 | 1.477 | **Blood 1.13×** | 28.5 KiB | 26.3 KiB | **22.9 KiB** | 26.0 KiB | -12% |
| 73 | [`dns-wire`](https://github.com/Blood-Libs/dns-wire) | 1.224 | 1.513 | **Blood 1.24×** | 37.6 KiB | 122.1 KiB | **26.2 KiB** | 112.3 KiB | -77% |
| 74 | [`wit-parser`](https://github.com/Blood-Libs/wit-parser) | 3.856 | 3.851 | Rust 1.00× | 169.7 KiB | 170.8 KiB | **109.4 KiB** | 132.8 KiB | -18% |
| 75 | [`cose`](https://github.com/Blood-Libs/cose) | 0.971 | 0.944 | Rust 1.03× | 52.6 KiB | 60.4 KiB | **33.9 KiB** | 53.1 KiB | -36% |
| 76 | [`noodles-bio`](https://github.com/Blood-Libs/noodles-bio) | 0.813 | 0.886 | **Blood 1.09×** | 47.5 KiB | 114.4 KiB | **42.9 KiB** | 105.7 KiB | -59% |
| 77 | [`rnix`](https://github.com/Blood-Libs/rnix) | 2.984 | 6.775 | **Blood 2.27×** | 36.3 KiB | 30.0 KiB | **28.8 KiB** | 25.6 KiB | +12% |
| 78 | [`openapi`](https://github.com/Blood-Libs/openapi) | 2.372 | 2.020 | Rust 1.17× | 135.8 KiB | 223.2 KiB | **116.2 KiB** | 162.3 KiB | -28% |
| 79 | [`djot`](https://github.com/Blood-Libs/djot) | 1.467 | 2.183 | **Blood 1.49×** | 77.2 KiB | 61.8 KiB | **60.1 KiB** | 52.2 KiB | +15% |
| 80 | [`midly`](https://github.com/Blood-Libs/midly) | 0.448 | 0.467 | **Blood 1.04×** | 7.5 KiB | 11.4 KiB | **6.8 KiB** | 11.2 KiB | -39% |
| 81 | [`flexbuffers`](https://github.com/Blood-Libs/flexbuffers) | 0.082 | 0.112 | **Blood 1.35×** | 13.8 KiB | 10.8 KiB | **11.8 KiB** | 10.7 KiB | +10% |
| 82 | [`json-logic`](https://github.com/Blood-Libs/json-logic) | 0.892 | 0.513 | Rust 1.74× | 155.4 KiB | 281.3 KiB | **118.5 KiB** | 306.3 KiB | -61% |
| 83 | [`totp-otp`](https://github.com/Blood-Libs/totp-otp) | 1.328 | 1.814 | **Blood 1.37×** | 47.2 KiB | 100.7 KiB | **35.3 KiB** | 92.7 KiB | -62% |
| 84 | [`mvt-polyline`](https://github.com/Blood-Libs/mvt-polyline) | 0.336 | 0.477 | **Blood 1.42×** | 9.4 KiB | 8.9 KiB | **9.0 KiB** | 8.8 KiB | +1% |
| 85 | [`ldap-scim`](https://github.com/Blood-Libs/ldap-scim) | 0.834 | 11.992 | **Blood 14.39×** | 18.9 KiB | 246.3 KiB | **14.8 KiB** | 205.3 KiB | -93% |
| 86 | [`vtt-srt`](https://github.com/Blood-Libs/vtt-srt) | 0.347 | 0.654 | **Blood 1.88×** | 22.7 KiB | 17.4 KiB | **18.3 KiB** | 16.4 KiB | +12% |
| 87 | [`graphviz-dot`](https://github.com/Blood-Libs/graphviz-dot) | 0.959 | 1.275 | **Blood 1.33×** | 22.7 KiB | 14.2 KiB | **18.2 KiB** | 12.2 KiB | +50% |
| 88 | [`stl-obj-gcode`](https://github.com/Blood-Libs/stl-obj-gcode) | 0.078 | 0.112 | **Blood 1.43×** | 30.2 KiB | 48.8 KiB | **28.2 KiB** | 46.2 KiB | -39% |
| 89 | [`fix-protocol`](https://github.com/Blood-Libs/fix-protocol) | 0.132 | 0.228 | **Blood 1.74×** | 3.8 KiB | 12.2 KiB | **3.0 KiB** | 12.2 KiB | -75% |
| 90 | [`dmarc-spf-dkim`](https://github.com/Blood-Libs/dmarc-spf-dkim) | 0.244 | 0.353 | **Blood 1.45×** | 15.2 KiB | 20.1 KiB | **12.9 KiB** | 19.4 KiB | -33% |
| 91 | [`hl7-v2`](https://github.com/Blood-Libs/hl7-v2) | 3.089 | 3.114 | **Blood 1.01×** | 14.3 KiB | 21.6 KiB | **12.3 KiB** | 18.8 KiB | -34% |
| 92 | [`edi-x12-edifact`](https://github.com/Blood-Libs/edi-x12-edifact) | 0.855 | 1.326 | **Blood 1.55×** | 22.9 KiB | 37.6 KiB | **18.3 KiB** | 36.2 KiB | -50% |
| 93 | [`exif-tiff`](https://github.com/Blood-Libs/exif-tiff) | 0.280 | 0.385 | **Blood 1.37×** | 12.3 KiB | 30.5 KiB | **11.5 KiB** | 29.0 KiB | -60% |
| 94 | [`css-syntax`](https://github.com/Blood-Libs/css-syntax) | 1.380 | 0.779 | Rust 1.77× | 56.4 KiB | 25.5 KiB | **46.7 KiB** | 23.5 KiB | +98% |
| 95 | [`asciidoc`](https://github.com/Blood-Libs/asciidoc) | 4.500 | 3.003 | Rust 1.50× | 136.6 KiB | 568.3 KiB | **108.6 KiB** | 437.2 KiB | -75% |
| 96 | [`mgrs-utm`](https://github.com/Blood-Libs/mgrs-utm) | 1.135 | 4.730 | **Blood 4.17×** | 14.6 KiB | 39.5 KiB | **11.9 KiB** | 38.8 KiB | -69% |
| 97 | [`mqtt-stomp`](https://github.com/Blood-Libs/mqtt-stomp) | 0.205 | 0.168 | Rust 1.22× | 14.3 KiB | 13.4 KiB | **13.6 KiB** | 13.0 KiB | +4% |
| 98 | [`sip-sdp`](https://github.com/Blood-Libs/sip-sdp) | 0.442 | 0.715 | **Blood 1.62×** | 24.0 KiB | 36.7 KiB | **18.8 KiB** | 30.3 KiB | -38% |
| 99 | [`chess-pgn-fen`](https://github.com/Blood-Libs/chess-pgn-fen) | 0.175 | 0.517 | **Blood 2.96×** | 23.4 KiB | 102.6 KiB | **21.7 KiB** | 144.2 KiB | -85% |
| 100 | [`wasmi`](https://github.com/Blood-Libs/wasmi) | 0.365 | 2.279 | **Blood 6.24×** | 98.0 KiB | 275.8 KiB | **74.9 KiB** | 245.9 KiB | -70% |
| 101 | [`bincode`](https://github.com/Blood-Libs/bincode) | 0.529 | 0.556 | **Blood 1.05×** | 35.3 KiB | 18.0 KiB | **18.3 KiB** | 15.7 KiB | +16% |
| 102 | [`hocon`](https://github.com/Blood-Libs/hocon) | 1.156 | N/A | **Blood only** | 89.5 KiB | N/A | **73.4 KiB** | N/A | — |
| 103 | [`rdf-turtle`](https://github.com/Blood-Libs/rdf-turtle) | 1.192 | N/A | **Blood only** | 43.9 KiB | N/A | **36.6 KiB** | N/A | — |
| 104 | [`sparql-parser`](https://github.com/Blood-Libs/sparql-parser) | 1.478 | N/A | **Blood only** | 91.4 KiB | N/A | **64.4 KiB** | N/A | — |
| 105 | [`nmea-ais`](https://github.com/Blood-Libs/nmea-ais) | 0.391 | 0.826 | **Blood 2.11×** | 17.4 KiB | 70.1 KiB | **13.0 KiB** | 65.7 KiB | -80% |
| 106 | [`gpx-kml`](https://github.com/Blood-Libs/gpx-kml) | 0.468 | 6.695 | **Blood 14.31×** | 57.6 KiB | 81.2 KiB | **46.8 KiB** | 69.8 KiB | -33% |
| 107 | [`openpgp-wire`](https://github.com/Blood-Libs/openpgp-wire) | 0.510 | 1.534 | **Blood 3.01×** | 39.9 KiB | 378.1 KiB | **31.3 KiB** | 265.3 KiB | -88% |
| 108 | [`pcap-ether`](https://github.com/Blood-Libs/pcap-ether) | 0.058 | 0.070 | **Blood 1.22×** | 5.6 KiB | 11.3 KiB | **5.1 KiB** | 11.4 KiB | -55% |
| 109 | [`typst-syntax`](https://github.com/Blood-Libs/typst-syntax) | 1.232 | 2.685 | **Blood 2.18×** | 52.3 KiB | 108.3 KiB | **38.2 KiB** | 90.5 KiB | -58% |
| 110 | [`flatbuffers`](https://github.com/Blood-Libs/flatbuffers) | 0.102 | 0.301 | **Blood 2.94×** | 17.5 KiB | 17.8 KiB | **12.1 KiB** | 16.0 KiB | -24% |
| 111 | [`audio-tags`](https://github.com/Blood-Libs/audio-tags) | 0.355 | 0.859 | **Blood 2.42×** | 22.0 KiB | 72.9 KiB | **18.7 KiB** | 55.6 KiB | -66% |
| 112 | [`h3-hex`](https://github.com/Blood-Libs/h3-hex) | 0.289 | 1.005 | **Blood 3.48×** | 19.5 KiB | 34.0 KiB | **15.1 KiB** | 32.4 KiB | -53% |
| 113 | [`imap-smtp-wire`](https://github.com/Blood-Libs/imap-smtp-wire) | 0.554 | 0.780 | **Blood 1.41×** | 45.6 KiB | 75.0 KiB | **35.7 KiB** | 73.6 KiB | -52% |
| 114 | [`thrift-wire`](https://github.com/Blood-Libs/thrift-wire) | 0.419 | 0.755 | **Blood 1.80×** | 26.4 KiB | 30.8 KiB | **14.0 KiB** | 26.3 KiB | -47% |
| 115 | [`java-classfile`](https://github.com/Blood-Libs/java-classfile) | 0.533 | 0.732 | **Blood 1.37×** | 49.4 KiB | 60.4 KiB | **34.6 KiB** | 45.8 KiB | -24% |
| 116 | [`bzip2`](https://github.com/Blood-Libs/bzip2) | 2.240 | 2.844 | **Blood 1.27×** | 11.9 KiB | 41.5 KiB | **9.8 KiB** | 40.6 KiB | -76% |
| 117 | [`python-ast`](https://github.com/Blood-Libs/python-ast) | 1.708 | 8.821 | **Blood 5.16×** | 95.9 KiB | 583.5 KiB | **75.5 KiB** | 550.6 KiB | -86% |
| 118 | [`shapefile-dbf`](https://github.com/Blood-Libs/shapefile-dbf) | 0.055 | 0.095 | **Blood 1.74×** | 8.4 KiB | 19.1 KiB | **6.8 KiB** | 16.5 KiB | -59% |
| 119 | [`dicom-wire`](https://github.com/Blood-Libs/dicom-wire) | 0.152 | 0.410 | **Blood 2.71×** | 20.4 KiB | 279.6 KiB | **17.8 KiB** | 280.9 KiB | -94% |
| 120 | [`ttf-opentype`](https://github.com/Blood-Libs/ttf-opentype) | 0.698 | 0.733 | **Blood 1.05×** | 24.4 KiB | 48.4 KiB | **21.1 KiB** | 48.4 KiB | -56% |
| 121 | [`amqp-wire`](https://github.com/Blood-Libs/amqp-wire) | 0.571 | 0.933 | **Blood 1.64×** | 34.9 KiB | 46.2 KiB | **22.2 KiB** | 46.1 KiB | -52% |
| 122 | [`mysql-wire`](https://github.com/Blood-Libs/mysql-wire) | 0.145 | 0.276 | **Blood 1.90×** | 8.1 KiB | 23.1 KiB | **6.7 KiB** | 22.1 KiB | -70% |
| 123 | [`bgp-mrt-wire`](https://github.com/Blood-Libs/bgp-mrt-wire) | 0.383 | 0.533 | **Blood 1.39×** | 22.2 KiB | 77.6 KiB | **17.9 KiB** | 66.9 KiB | -73% |
| 124 | [`socks-proxy-wire`](https://github.com/Blood-Libs/socks-proxy-wire) | 0.200 | 0.424 | **Blood 2.13×** | 33.0 KiB | 14.8 KiB | **33.5 KiB** | 13.8 KiB | +142% |
| 125 | [`sourcemap`](https://github.com/Blood-Libs/sourcemap) | 0.568 | 0.728 | **Blood 1.28×** | 41.4 KiB | 84.5 KiB | **32.4 KiB** | 69.8 KiB | -54% |
| 126 | [`mp4-isobmff`](https://github.com/Blood-Libs/mp4-isobmff) | 0.075 | 0.208 | **Blood 2.75×** | 36.2 KiB | 54.2 KiB | **28.8 KiB** | 49.8 KiB | -42% |
| 127 | [`cedar-policy`](https://github.com/Blood-Libs/cedar-policy) | 0.608 | 9.235 | **Blood 15.18×** | 146.8 KiB | 824.6 KiB | **106.5 KiB** | 595.2 KiB | -82% |
| 128 | [`gltf-glb`](https://github.com/Blood-Libs/gltf-glb) | 0.264 | 0.432 | **Blood 1.64×** | 118.9 KiB | 110.2 KiB | **62.9 KiB** | 102.3 KiB | -39% |
| 129 | [`rtp-rtcp`](https://github.com/Blood-Libs/rtp-rtcp) | 0.043 | 0.079 | **Blood 1.84×** | 5.0 KiB | 14.8 KiB | **4.5 KiB** | 15.4 KiB | -71% |
| 130 | [`kafka-wire`](https://github.com/Blood-Libs/kafka-wire) | 0.360 | 0.606 | **Blood 1.68×** | 47.9 KiB | 654.9 KiB | **42.4 KiB** | 650.3 KiB | -93% |
| 131 | [`warc-archive`](https://github.com/Blood-Libs/warc-archive) | 0.345 | N/A | **Blood only** | 7.3 KiB | N/A | **6.4 KiB** | N/A | — |
| 132 | [`snmp-ber`](https://github.com/Blood-Libs/snmp-ber) | 0.595 | 0.827 | **Blood 1.39×** | 21.4 KiB | 17.2 KiB | **11.9 KiB** | 17.9 KiB | -34% |
| 133 | [`ihex-srec`](https://github.com/Blood-Libs/ihex-srec) | 0.228 | 1.566 | **Blood 6.86×** | 4.3 KiB | 16.2 KiB | **3.8 KiB** | 15.5 KiB | -75% |
| 134 | [`stun-turn-wire`](https://github.com/Blood-Libs/stun-turn-wire) | 0.278 | 0.499 | **Blood 1.79×** | 7.5 KiB | 18.2 KiB | **7.5 KiB** | 18.8 KiB | -60% |
| 135 | [`can-dbc`](https://github.com/Blood-Libs/can-dbc) | 0.339 | 4.953 | **Blood 14.62×** | 51.1 KiB | 78.4 KiB | **37.7 KiB** | 67.0 KiB | -44% |
| 136 | [`dhcp-wire`](https://github.com/Blood-Libs/dhcp-wire) | 0.064 | 0.389 | **Blood 6.09×** | 6.4 KiB | 31.5 KiB | **6.3 KiB** | 31.0 KiB | -80% |
| 137 | [`coap-wire`](https://github.com/Blood-Libs/coap-wire) | 0.246 | 0.804 | **Blood 3.27×** | 3.8 KiB | 12.0 KiB | **3.2 KiB** | 11.9 KiB | -73% |
| 138 | [`netflow-ipfix`](https://github.com/Blood-Libs/netflow-ipfix) | 0.090 | 0.542 | **Blood 6.01×** | 17.8 KiB | 63.8 KiB | **13.1 KiB** | 55.0 KiB | -76% |
| 139 | [`smtlib2`](https://github.com/Blood-Libs/smtlib2) | 1.172 | N/A | **Blood only** | 28.3 KiB | N/A | **21.0 KiB** | N/A | — |
| 140 | [`vcd-waveform`](https://github.com/Blood-Libs/vcd-waveform) | 0.259 | 1.406 | **Blood 5.44×** | 38.2 KiB | 37.1 KiB | **33.2 KiB** | 36.8 KiB | -10% |
| 141 | [`wasm-encoder`](https://github.com/Blood-Libs/wasm-encoder) | 0.549 | 0.965 | **Blood 1.76×** | 52.1 KiB | 18.8 KiB | **15.3 KiB** | 16.2 KiB | -6% |
| 142 | [`zvariant-dbus`](https://github.com/Blood-Libs/zvariant-dbus) | 0.225 | 1.236 | **Blood 5.49×** | 14.0 KiB | 102.7 KiB | **10.0 KiB** | 83.6 KiB | -88% |
| 143 | [`bcp47-langtag`](https://github.com/Blood-Libs/bcp47-langtag) | 0.451 | 1.093 | **Blood 2.42×** | 7.5 KiB | 30.5 KiB | **5.5 KiB** | 18.5 KiB | -70% |
| 144 | [`ar-cpio-archive`](https://github.com/Blood-Libs/ar-cpio-archive) | 0.183 | 0.208 | **Blood 1.14×** | 8.2 KiB | 20.5 KiB | **4.6 KiB** | 20.3 KiB | -77% |
| 145 | [`ply-mesh`](https://github.com/Blood-Libs/ply-mesh) | 0.162 | 1.748 | **Blood 10.77×** | 32.8 KiB | 57.5 KiB | **30.2 KiB** | 51.9 KiB | -42% |
| 146 | [`las-lidar`](https://github.com/Blood-Libs/las-lidar) | 0.092 | N/A | **Blood only** | 4.1 KiB | N/A | **3.6 KiB** | N/A | — |
| 147 | [`ebml-mkv`](https://github.com/Blood-Libs/ebml-mkv) | 0.158 | 0.218 | **Blood 1.38×** | 8.4 KiB | 26.7 KiB | **6.5 KiB** | 27.3 KiB | -76% |
| 148 | [`modbus-wire`](https://github.com/Blood-Libs/modbus-wire) | 0.441 | 0.955 | **Blood 2.17×** | 6.2 KiB | 10.7 KiB | **5.1 KiB** | 10.5 KiB | -51% |
| 149 | [`cfb-ole2`](https://github.com/Blood-Libs/cfb-ole2) | 0.155 | N/A | **Blood only** | 9.0 KiB | N/A | **7.3 KiB** | N/A | — |
| 150 | [`safetensors`](https://github.com/Blood-Libs/safetensors) | 0.064 | 0.133 | **Blood 2.08×** | 21.7 KiB | 66.5 KiB | **17.5 KiB** | 51.1 KiB | -66% |
| 151 | [`ogg-container`](https://github.com/Blood-Libs/ogg-container) | 0.322 | 0.596 | **Blood 1.85×** | 12.5 KiB | 15.1 KiB | **11.0 KiB** | 20.5 KiB | -47% |
| 152 | [`python-pickle`](https://github.com/Blood-Libs/python-pickle) | 1.356 | 2.067 | **Blood 1.53×** | 49.3 KiB | 87.8 KiB | **46.2 KiB** | 75.9 KiB | -39% |
| 153 | [`npy-tensor`](https://github.com/Blood-Libs/npy-tensor) | 0.046 | 0.193 | **Blood 4.21×** | 8.2 KiB | 84.0 KiB | **8.0 KiB** | 75.0 KiB | -89% |
| 154 | [`cab-archive`](https://github.com/Blood-Libs/cab-archive) | 0.717 | 3.783 | **Blood 5.27×** | 12.9 KiB | 42.3 KiB | **9.6 KiB** | 38.1 KiB | -75% |
| 155 | [`ktx2-dds`](https://github.com/Blood-Libs/ktx2-dds) | 0.187 | 0.189 | **Blood 1.01×** | 6.3 KiB | 14.8 KiB | **5.7 KiB** | 16.7 KiB | -66% |
| 156 | [`pdb-debug`](https://github.com/Blood-Libs/pdb-debug) | 0.142 | 0.236 | **Blood 1.66×** | 11.0 KiB | 37.6 KiB | **9.0 KiB** | 36.5 KiB | -75% |
| 157 | [`rpm-package`](https://github.com/Blood-Libs/rpm-package) | 0.135 | 0.243 | **Blood 1.80×** | 6.9 KiB | 28.3 KiB | **5.5 KiB** | 25.9 KiB | -79% |
| 158 | [`dxf-cad`](https://github.com/Blood-Libs/dxf-cad) | 0.764 | N/A | **Blood only** | 57.3 KiB | N/A | **42.0 KiB** | N/A | — |
| 159 | [`rtsp-wire`](https://github.com/Blood-Libs/rtsp-wire) | 0.222 | 0.544 | **Blood 2.45×** | 4.7 KiB | 100.2 KiB | **3.9 KiB** | 93.6 KiB | -96% |
| 160 | [`netlink-wire`](https://github.com/Blood-Libs/netlink-wire) | 0.160 | 0.204 | **Blood 1.28×** | 2.9 KiB | 16.0 KiB | **2.4 KiB** | 15.7 KiB | -85% |
| 161 | [`ico-icns`](https://github.com/Blood-Libs/ico-icns) | 0.404 | 0.507 | **Blood 1.25×** | 12.0 KiB | 79.9 KiB | **9.6 KiB** | 73.2 KiB | -87% |
| 162 | [`exr-hdr`](https://github.com/Blood-Libs/exr-hdr) | 0.768 | 0.648 | Rust 1.18× | 17.6 KiB | 121.5 KiB | **13.5 KiB** | 112.2 KiB | -88% |
| 163 | [`mpeg2ts-wire`](https://github.com/Blood-Libs/mpeg2ts-wire) | 0.153 | 0.167 | **Blood 1.09×** | 10.3 KiB | 26.0 KiB | **9.6 KiB** | 25.9 KiB | -63% |
| 164 | [`radius-wire`](https://github.com/Blood-Libs/radius-wire) | 0.477 | N/A | **Blood only** | 7.7 KiB | N/A | **7.1 KiB** | N/A | — |
| 165 | [`x11rb-wire`](https://github.com/Blood-Libs/x11rb-wire) | 0.113 | 0.154 | **Blood 1.37×** | 9.5 KiB | 31.9 KiB | **9.2 KiB** | 34.2 KiB | -73% |
| 166 | [`psd-image`](https://github.com/Blood-Libs/psd-image) | 0.946 | 1.323 | **Blood 1.40×** | 14.8 KiB | 28.7 KiB | **9.7 KiB** | 28.4 KiB | -66% |
| 167 | [`dot-vox`](https://github.com/Blood-Libs/dot-vox) | 0.078 | 0.837 | **Blood 10.77×** | 8.7 KiB | 27.8 KiB | **8.2 KiB** | 29.0 KiB | -72% |
| 168 | [`tiled-tmx`](https://github.com/Blood-Libs/tiled-tmx) | 0.791 | 0.890 | **Blood 1.13×** | 87.2 KiB | 147.1 KiB | **63.6 KiB** | 129.2 KiB | -51% |
| 169 | [`gerber-pcb`](https://github.com/Blood-Libs/gerber-pcb) | 0.576 | N/A | **Blood only** | 36.9 KiB | N/A | **32.5 KiB** | N/A | — |
| 170 | [`ipp-print`](https://github.com/Blood-Libs/ipp-print) | 0.371 | 1.252 | **Blood 3.37×** | 5.2 KiB | 18.1 KiB | **4.0 KiB** | 25.7 KiB | -85% |
| 171 | [`fits-astro`](https://github.com/Blood-Libs/fits-astro) | 0.118 | 0.363 | **Blood 3.09×** | 31.7 KiB | 69.8 KiB | **26.3 KiB** | 66.2 KiB | -60% |
| 172 | [`ntlm-wire`](https://github.com/Blood-Libs/ntlm-wire) | 0.767 | N/A | **Blood only** | 11.1 KiB | N/A | **8.1 KiB** | N/A | — |
| 173 | [`apple-plist`](https://github.com/Blood-Libs/apple-plist) | 0.552 | 1.152 | **Blood 2.09×** | 32.9 KiB | 64.3 KiB | **29.4 KiB** | 62.1 KiB | -53% |
| 174 | [`hls-m3u8`](https://github.com/Blood-Libs/hls-m3u8) | 0.374 | 1.338 | **Blood 3.58×** | 55.1 KiB | 58.5 KiB | **39.2 KiB** | 59.4 KiB | -34% |
| 175 | [`fatfs-image`](https://github.com/Blood-Libs/fatfs-image) | 0.107 | 0.159 | **Blood 1.48×** | 8.1 KiB | 29.8 KiB | **6.7 KiB** | 28.0 KiB | -76% |
| 176 | [`ext4-image`](https://github.com/Blood-Libs/ext4-image) | 0.196 | 0.947 | **Blood 4.84×** | 11.2 KiB | 39.4 KiB | **9.4 KiB** | 35.5 KiB | -74% |
| 177 | [`squashfs`](https://github.com/Blood-Libs/squashfs) | 0.573 | N/A | **Blood only** | 51.7 KiB | N/A | **35.9 KiB** | N/A | — |
| 178 | [`vdf-keyvalues`](https://github.com/Blood-Libs/vdf-keyvalues) | 0.320 | 7.448 | **Blood 23.26×** | 6.3 KiB | 30.3 KiB | **6.7 KiB** | 31.5 KiB | -79% |
| 179 | [`win-evtx`](https://github.com/Blood-Libs/win-evtx) | 0.975 | N/A | **Blood only** | 56.5 KiB | N/A | **46.0 KiB** | N/A | — |
| 180 | [`fbx-3d`](https://github.com/Blood-Libs/fbx-3d) | 0.297 | 2.295 | **Blood 7.73×** | 29.4 KiB | 39.1 KiB | **26.7 KiB** | 36.2 KiB | -26% |
| 181 | [`mcap-robotics`](https://github.com/Blood-Libs/mcap-robotics) | 0.288 | 0.374 | **Blood 1.30×** | 9.6 KiB | 61.2 KiB | **9.4 KiB** | 58.6 KiB | -84% |
| 182 | [`win-lnk`](https://github.com/Blood-Libs/win-lnk) | 0.184 | 0.567 | **Blood 3.09×** | 8.7 KiB | 167.1 KiB | **8.5 KiB** | 159.9 KiB | -95% |
| 183 | [`dash-mpd`](https://github.com/Blood-Libs/dash-mpd) | 0.450 | N/A | **Blood only** | 76.9 KiB | N/A | **54.4 KiB** | N/A | — |
| 184 | [`lzfse-lzss`](https://github.com/Blood-Libs/lzfse-lzss) | 0.817 | 0.842 | **Blood 1.03×** | 11.3 KiB | 15.0 KiB | **9.3 KiB** | 14.1 KiB | -34% |
| 185 | [`grib2-meteo`](https://github.com/Blood-Libs/grib2-meteo) | 0.214 | 0.778 | **Blood 3.63×** | 14.1 KiB | 30.1 KiB | **10.7 KiB** | 29.5 KiB | -64% |
| 186 | [`netcdf-cdf`](https://github.com/Blood-Libs/netcdf-cdf) | 0.073 | 0.097 | **Blood 1.33×** | 7.5 KiB | 30.5 KiB | **5.9 KiB** | 30.8 KiB | -81% |
| 187 | [`iso9660`](https://github.com/Blood-Libs/iso9660) | 0.148 | 0.156 | **Blood 1.05×** | 5.9 KiB | 18.0 KiB | **5.4 KiB** | 19.2 KiB | -72% |
| 188 | [`srt-wire`](https://github.com/Blood-Libs/srt-wire) | 0.187 | N/A | **Blood only** | 5.2 KiB | N/A | **4.5 KiB** | N/A | — |
| 189 | [`shell-words`](https://github.com/Blood-Libs/shell-words) | 0.888 | 1.583 | **Blood 1.78×** | 6.1 KiB | 11.6 KiB | **5.9 KiB** | 10.5 KiB | -44% |
| 190 | [`spirv-wire`](https://github.com/Blood-Libs/spirv-wire) | 0.068 | 2.193 | **Blood 32.33×** | 2.7 KiB | 70.1 KiB | **2.2 KiB** | 68.9 KiB | -97% |
| 191 | [`wayland-wire`](https://github.com/Blood-Libs/wayland-wire) | 0.415 | 0.774 | **Blood 1.86×** | 25.5 KiB | 42.6 KiB | **20.1 KiB** | 38.2 KiB | -47% |
| 192 | [`glsl-ast`](https://github.com/Blood-Libs/glsl-ast) | 8.235 | 126.012 | **Blood 15.30×** | 65.2 KiB | 86.8 KiB | **51.1 KiB** | 82.2 KiB | -38% |
| 193 | [`orc-columnar`](https://github.com/Blood-Libs/orc-columnar) | 0.867 | 1.657 | **Blood 1.91×** | 16.6 KiB | 1140.0 KiB | **13.5 KiB** | 762.6 KiB | -98% |
| 194 | [`makefile-ninja`](https://github.com/Blood-Libs/makefile-ninja) | 0.866 | 11.007 | **Blood 12.72×** | 11.0 KiB | 136.5 KiB | **10.0 KiB** | 95.2 KiB | -89% |
| 195 | [`rdap-wire`](https://github.com/Blood-Libs/rdap-wire) | 0.613 | 1.661 | **Blood 2.71×** | 62.2 KiB | 204.3 KiB | **41.4 KiB** | 147.3 KiB | -72% |
| 196 | [`vobsub-pgs`](https://github.com/Blood-Libs/vobsub-pgs) | 2.481 | 3.311 | **Blood 1.33×** | 10.6 KiB | 32.3 KiB | **5.9 KiB** | 31.3 KiB | -81% |
| 197 | [`cql-wire`](https://github.com/Blood-Libs/cql-wire) | 0.175 | 0.254 | **Blood 1.45×** | 15.7 KiB | 58.7 KiB | **11.5 KiB** | 50.6 KiB | -77% |
| 198 | [`proxy-protocol`](https://github.com/Blood-Libs/proxy-protocol) | 0.227 | 0.345 | **Blood 1.52×** | 8.2 KiB | 13.2 KiB | **7.8 KiB** | 12.3 KiB | -37% |
| 199 | [`sevenz-archive`](https://github.com/Blood-Libs/sevenz-archive) | 5.357 | N/A | **Blood only** | 39.7 KiB | N/A | **30.5 KiB** | N/A | — |
| 200 | [`ptp-ieee1588`](https://github.com/Blood-Libs/ptp-ieee1588) | 0.088 | 0.127 | **Blood 1.45×** | 3.7 KiB | 10.2 KiB | **3.7 KiB** | 9.6 KiB | -61% |
| 201 | [`pmtiles`](https://github.com/Blood-Libs/pmtiles) | 0.815 | 0.835 | **Blood 1.02×** | 4.8 KiB | 12.1 KiB | **4.1 KiB** | 12.5 KiB | -67% |
| 202 | [`osmpbf`](https://github.com/Blood-Libs/osmpbf) | 0.962 | 1.635 | **Blood 1.70×** | 17.3 KiB | 41.9 KiB | **13.8 KiB** | 37.4 KiB | -63% |
| 203 | [`rtmp-wire`](https://github.com/Blood-Libs/rtmp-wire) | 0.183 | 0.247 | **Blood 1.35×** | 12.1 KiB | 19.4 KiB | **10.6 KiB** | 19.1 KiB | -44% |
| 204 | [`swf-flash`](https://github.com/Blood-Libs/swf-flash) | 0.456 | 1.010 | **Blood 2.21×** | 17.8 KiB | 51.7 KiB | **12.2 KiB** | 48.9 KiB | -75% |
| 205 | [`gpt-mbr`](https://github.com/Blood-Libs/gpt-mbr) | 0.073 | 0.225 | **Blood 3.08×** | 9.8 KiB | 11.6 KiB | **9.0 KiB** | 11.7 KiB | -23% |
| 206 | [`ntp-wire`](https://github.com/Blood-Libs/ntp-wire) | 0.101 | 0.106 | **Blood 1.05×** | 2.6 KiB | 8.0 KiB | **2.3 KiB** | 7.3 KiB | -69% |
| 207 | [`aseprite`](https://github.com/Blood-Libs/aseprite) | 4.704 | 8.343 | **Blood 1.77×** | 47.5 KiB | 56.5 KiB | **41.4 KiB** | 47.4 KiB | -13% |
| 208 | [`matlab-mat`](https://github.com/Blood-Libs/matlab-mat) | 0.058 | 0.234 | **Blood 4.02×** | 7.7 KiB | 40.3 KiB | **6.4 KiB** | 37.2 KiB | -83% |
| 209 | [`soundfont-sf2`](https://github.com/Blood-Libs/soundfont-sf2) | 0.096 | 0.124 | **Blood 1.29×** | 8.0 KiB | 25.2 KiB | **6.8 KiB** | 24.2 KiB | -72% |
| 210 | [`beancount`](https://github.com/Blood-Libs/beancount) | 0.521 | 3.250 | **Blood 6.24×** | 23.1 KiB | 57.1 KiB | **18.8 KiB** | 57.2 KiB | -67% |
| 211 | [`android-dex`](https://github.com/Blood-Libs/android-dex) | 0.168 | 0.464 | **Blood 2.76×** | 10.0 KiB | 40.9 KiB | **7.0 KiB** | 38.6 KiB | -82% |
| 212 | [`xdr-rpc`](https://github.com/Blood-Libs/xdr-rpc) | 0.108 | 0.441 | **Blood 4.07×** | 11.0 KiB | 44.1 KiB | **8.3 KiB** | 37.9 KiB | -78% |
| 213 | [`kerberos-wire`](https://github.com/Blood-Libs/kerberos-wire) | 0.286 | 1.384 | **Blood 4.84×** | 17.4 KiB | 53.9 KiB | **12.6 KiB** | 53.8 KiB | -77% |
| 214 | [`editorconfig`](https://github.com/Blood-Libs/editorconfig) | 1.591 | 48.238 | **Blood 30.32×** | 13.2 KiB | 43.0 KiB | **11.0 KiB** | 39.5 KiB | -72% |
| 215 | [`erlang-etf`](https://github.com/Blood-Libs/erlang-etf) | 0.228 | 1.460 | **Blood 6.39×** | 27.7 KiB | 56.7 KiB | **25.2 KiB** | 50.3 KiB | -50% |
| 216 | [`mobi-ebook`](https://github.com/Blood-Libs/mobi-ebook) | 0.732 | 1.063 | **Blood 1.45×** | 12.1 KiB | 34.9 KiB | **11.9 KiB** | 32.5 KiB | -63% |
| 217 | [`ntfs-image`](https://github.com/Blood-Libs/ntfs-image) | 0.135 | 0.164 | **Blood 1.22×** | 10.7 KiB | 38.6 KiB | **9.5 KiB** | 35.1 KiB | -73% |
| 218 | [`rtf-doc`](https://github.com/Blood-Libs/rtf-doc) | 0.756 | 1.995 | **Blood 2.64×** | 14.9 KiB | 29.1 KiB | **14.0 KiB** | 28.0 KiB | -50% |
| 219 | [`ssh-config`](https://github.com/Blood-Libs/ssh-config) | 3.077 | N/A | **Blood only** | 41.4 KiB | N/A | **32.9 KiB** | N/A | — |
| 220 | [`lha-archive`](https://github.com/Blood-Libs/lha-archive) | 1.378 | 3.940 | **Blood 2.86×** | 18.5 KiB | 16.4 KiB | **12.5 KiB** | 15.8 KiB | -21% |
| 221 | [`mp3-audio`](https://github.com/Blood-Libs/mp3-audio) | 15.062 | 23.505 | **Blood 1.56×** | 32.5 KiB | 39.1 KiB | **22.9 KiB** | 32.8 KiB | -30% |
| 222 | [`3mf-cad`](https://github.com/Blood-Libs/3mf-cad) | 1.409 | N/A | **Blood only** | 88.5 KiB | N/A | **82.4 KiB** | N/A | — |
| 223 | [`bvh-mocap`](https://github.com/Blood-Libs/bvh-mocap) | 0.998 | 1.641 | **Blood 1.64×** | 7.0 KiB | 57.6 KiB | **5.8 KiB** | 49.8 KiB | -88% |
| 224 | [`diameter-wire`](https://github.com/Blood-Libs/diameter-wire) | 0.138 | N/A | **Blood only** | 6.6 KiB | N/A | **6.4 KiB** | N/A | — |
| 225 | [`vpk-wad`](https://github.com/Blood-Libs/vpk-wad) | 0.254 | 0.264 | **Blood 1.04×** | 27.5 KiB | 30.3 KiB | **28.5 KiB** | 30.5 KiB | -7% |
| 226 | [`java-properties`](https://github.com/Blood-Libs/java-properties) | 0.395 | 7.886 | **Blood 19.96×** | 8.1 KiB | 457.6 KiB | **6.5 KiB** | 414.9 KiB | -98% |
| 227 | [`gettext-po-mo`](https://github.com/Blood-Libs/gettext-po-mo) | 0.379 | 3.457 | **Blood 9.11×** | 13.1 KiB | 42.9 KiB | **11.1 KiB** | 37.4 KiB | -70% |
| 228 | [`cyclonedx-sbom`](https://github.com/Blood-Libs/cyclonedx-sbom) | 0.857 | 2.697 | **Blood 3.15×** | 51.3 KiB | 666.3 KiB | **37.9 KiB** | 389.5 KiB | -90% |
| 229 | [`sarif-report`](https://github.com/Blood-Libs/sarif-report) | 0.718 | 1.139 | **Blood 1.58×** | 42.6 KiB | 176.8 KiB | **36.4 KiB** | 142.3 KiB | -74% |
| 230 | [`msi-installer`](https://github.com/Blood-Libs/msi-installer) | 0.430 | N/A | **Blood only** | 21.1 KiB | N/A | **16.5 KiB** | N/A | — |
| 231 | [`docx-ooxml`](https://github.com/Blood-Libs/docx-ooxml) | 1.378 | 7.422 | **Blood 5.39×** | 82.0 KiB | 352.8 KiB | **72.6 KiB** | 306.6 KiB | -76% |
| 232 | [`git-conventional`](https://github.com/Blood-Libs/git-conventional) | 0.366 | 0.995 | **Blood 2.72×** | 7.3 KiB | 18.4 KiB | **5.7 KiB** | 18.6 KiB | -69% |
| 233 | [`har-archive`](https://github.com/Blood-Libs/har-archive) | 0.587 | 2.074 | **Blood 3.53×** | 48.1 KiB | 96.0 KiB | **36.7 KiB** | 63.1 KiB | -42% |
| 234 | [`fstab-table`](https://github.com/Blood-Libs/fstab-table) | 0.574 | 2.837 | **Blood 4.95×** | 9.3 KiB | 20.0 KiB | **8.7 KiB** | 18.6 KiB | -53% |
| 235 | [`codeowners`](https://github.com/Blood-Libs/codeowners) | 0.559 | 16.095 | **Blood 28.81×** | 8.6 KiB | 184.8 KiB | **6.6 KiB** | 157.0 KiB | -96% |
| 236 | [`ods-spreadsheet`](https://github.com/Blood-Libs/ods-spreadsheet) | 1.710 | 3.885 | **Blood 2.27×** | 95.2 KiB | 344.8 KiB | **84.4 KiB** | 322.7 KiB | -74% |
| 237 | [`opml-outline`](https://github.com/Blood-Libs/opml-outline) | 0.442 | 1.206 | **Blood 2.73×** | 18.7 KiB | 38.1 KiB | **15.0 KiB** | 31.5 KiB | -52% |
| 238 | [`nifti-neuro`](https://github.com/Blood-Libs/nifti-neuro) | 0.058 | 0.064 | **Blood 1.11×** | 5.1 KiB | 14.6 KiB | **3.7 KiB** | 13.8 KiB | -73% |
| 239 | [`bacnet-wire`](https://github.com/Blood-Libs/bacnet-wire) | 0.378 | 0.664 | **Blood 1.75×** | 9.7 KiB | 28.0 KiB | **8.1 KiB** | 31.2 KiB | -74% |
| 240 | [`android-abxml`](https://github.com/Blood-Libs/android-abxml) | 0.859 | 1.521 | **Blood 1.77×** | 39.6 KiB | 101.5 KiB | **35.5 KiB** | 96.9 KiB | -63% |
| 241 | [`sgf-go`](https://github.com/Blood-Libs/sgf-go) | 0.570 | 6.470 | **Blood 11.35×** | 32.5 KiB | 45.8 KiB | **29.1 KiB** | 44.9 KiB | -35% |
| 242 | [`fastcgi-wire`](https://github.com/Blood-Libs/fastcgi-wire) | 0.240 | 0.397 | **Blood 1.65×** | 2.7 KiB | 8.1 KiB | **2.4 KiB** | 8.4 KiB | -71% |
| 243 | [`nginx-config`](https://github.com/Blood-Libs/nginx-config) | 0.336 | 5.371 | **Blood 15.99×** | 8.3 KiB | 102.7 KiB | **8.0 KiB** | 82.6 KiB | -90% |
| 244 | [`magic-infer`](https://github.com/Blood-Libs/magic-infer) | 0.106 | 0.362 | **Blood 3.43×** | 14.5 KiB | 13.8 KiB | **11.9 KiB** | 13.2 KiB | -10% |
| 245 | [`resolv-conf`](https://github.com/Blood-Libs/resolv-conf) | 0.275 | 0.640 | **Blood 2.33×** | 11.0 KiB | 16.5 KiB | **10.3 KiB** | 15.4 KiB | -33% |
| 246 | [`cobs-framing`](https://github.com/Blood-Libs/cobs-framing) | 1.010 | 1.391 | **Blood 1.38×** | 4.3 KiB | 9.0 KiB | **3.7 KiB** | 8.3 KiB | -56% |
| 247 | [`public-suffix`](https://github.com/Blood-Libs/public-suffix) | 0.908 | 1.658 | **Blood 1.82×** | 8.2 KiB | 21.6 KiB | **6.2 KiB** | 20.2 KiB | -69% |
| 248 | [`oci-spec`](https://github.com/Blood-Libs/oci-spec) | 0.658 | 1.123 | **Blood 1.71×** | 37.2 KiB | 460.4 KiB | **22.9 KiB** | 396.4 KiB | -94% |
| 249 | [`git-mailmap`](https://github.com/Blood-Libs/git-mailmap) | 0.480 | 1.034 | **Blood 2.15×** | 9.3 KiB | 48.6 KiB | **8.5 KiB** | 46.4 KiB | -82% |
| 250 | [`proguard-map`](https://github.com/Blood-Libs/proguard-map) | 0.935 | 2.864 | **Blood 3.06×** | 60.3 KiB | 71.9 KiB | **36.1 KiB** | 56.2 KiB | -36% |
| 251 | [`grok-patterns`](https://github.com/Blood-Libs/grok-patterns) | 7.749 | 3.074 | Rust 2.52× | 203.5 KiB | 405.3 KiB | **159.5 KiB** | 330.7 KiB | -52% |
| 252 | [`devicetree-fdt`](https://github.com/Blood-Libs/devicetree-fdt) | 0.490 | 0.749 | **Blood 1.53×** | 17.0 KiB | 25.7 KiB | **13.8 KiB** | 24.6 KiB | -44% |
| 253 | [`smbios-dmi`](https://github.com/Blood-Libs/smbios-dmi) | 0.211 | 0.933 | **Blood 4.43×** | 6.5 KiB | 21.2 KiB | **5.7 KiB** | 21.4 KiB | -73% |
| 254 | [`netrc-auth`](https://github.com/Blood-Libs/netrc-auth) | 0.285 | 1.660 | **Blood 5.83×** | 7.7 KiB | 11.6 KiB | **7.8 KiB** | 10.8 KiB | -28% |
| 255 | [`mavlink-wire`](https://github.com/Blood-Libs/mavlink-wire) | 0.307 | 0.412 | **Blood 1.34×** | 7.7 KiB | 28.8 KiB | **5.3 KiB** | 52.3 KiB | -90% |
| 256 | [`logfmt-kv`](https://github.com/Blood-Libs/logfmt-kv) | 0.391 | 1.683 | **Blood 4.30×** | 6.5 KiB | 8.2 KiB | **7.1 KiB** | 7.7 KiB | -9% |
| 257 | [`deb822-dpkg`](https://github.com/Blood-Libs/deb822-dpkg) | 0.317 | 3.193 | **Blood 10.08×** | 10.2 KiB | 344.9 KiB | **9.0 KiB** | 300.4 KiB | -97% |
| 258 | [`ublox-ubx`](https://github.com/Blood-Libs/ublox-ubx) | 0.146 | 0.210 | **Blood 1.43×** | 5.3 KiB | 17.6 KiB | **5.9 KiB** | 16.7 KiB | -65% |
| 259 | [`edid-display`](https://github.com/Blood-Libs/edid-display) | 0.094 | N/A | **Blood only** | 3.3 KiB | N/A | **3.6 KiB** | N/A | — |
| 260 | [`someip-wire`](https://github.com/Blood-Libs/someip-wire) | 0.210 | 0.266 | **Blood 1.26×** | 5.1 KiB | 13.3 KiB | **5.0 KiB** | 12.6 KiB | -60% |
| 261 | [`fb2-ebook`](https://github.com/Blood-Libs/fb2-ebook) | 0.464 | N/A | **Blood only** | 29.7 KiB | N/A | **22.4 KiB** | N/A | — |
| 262 | [`alpm-pkg`](https://github.com/Blood-Libs/alpm-pkg) | 0.372 | 14.017 | **Blood 37.69×** | 15.9 KiB | 291.8 KiB | **12.8 KiB** | 247.7 KiB | -95% |
| 263 | [`mt940-swift`](https://github.com/Blood-Libs/mt940-swift) | 0.717 | N/A | **Blood only** | 14.0 KiB | N/A | **12.5 KiB** | N/A | — |
| 264 | [`musicxml`](https://github.com/Blood-Libs/musicxml) | 0.492 | 2.297 | **Blood 4.67×** | 27.9 KiB | 398.5 KiB | **24.2 KiB** | 322.6 KiB | -92% |
| 265 | [`ipnet-cidr`](https://github.com/Blood-Libs/ipnet-cidr) | 0.814 | 1.630 | **Blood 2.00×** | 21.2 KiB | 24.6 KiB | **16.2 KiB** | 19.2 KiB | -16% |
| 266 | [`humantime`](https://github.com/Blood-Libs/humantime) | 0.356 | 1.429 | **Blood 4.01×** | 7.3 KiB | 19.9 KiB | **6.7 KiB** | 18.9 KiB | -65% |
| 267 | [`borsh-codec`](https://github.com/Blood-Libs/borsh-codec) | 0.354 | 0.773 | **Blood 2.18×** | 7.3 KiB | 14.3 KiB | **6.6 KiB** | 13.5 KiB | -51% |
| 268 | [`http-range`](https://github.com/Blood-Libs/http-range) | 0.495 | 0.567 | **Blood 1.15×** | 6.3 KiB | 12.5 KiB | **6.0 KiB** | 12.1 KiB | -50% |
| 269 | [`bytesize`](https://github.com/Blood-Libs/bytesize) | 0.979 | 5.182 | **Blood 5.29×** | 4.3 KiB | 25.9 KiB | **4.0 KiB** | 24.7 KiB | -84% |
| 270 | [`scale-codec`](https://github.com/Blood-Libs/scale-codec) | 0.358 | 1.154 | **Blood 3.22×** | 8.9 KiB | 12.8 KiB | **8.4 KiB** | 13.1 KiB | -36% |
| 271 | [`eth-rlp`](https://github.com/Blood-Libs/eth-rlp) | 0.627 | 0.839 | **Blood 1.34×** | 17.0 KiB | 17.2 KiB | **7.0 KiB** | 14.7 KiB | -53% |
| 272 | [`bip39-mnemonic`](https://github.com/Blood-Libs/bip39-mnemonic) | 5.817 | 15.583 | **Blood 2.68×** | 21.9 KiB | 31.0 KiB | **20.0 KiB** | 30.1 KiB | -34% |
| 273 | [`woothee-ua`](https://github.com/Blood-Libs/woothee-ua) | 0.624 | 7.475 | **Blood 11.99×** | 24.8 KiB | 352.0 KiB | **20.3 KiB** | 301.9 KiB | -93% |
| 274 | [`http-cache-policy`](https://github.com/Blood-Libs/http-cache-policy) | 0.327 | 1.892 | **Blood 5.78×** | 28.1 KiB | 69.4 KiB | **19.1 KiB** | 55.4 KiB | -66% |
| 275 | [`heck-case`](https://github.com/Blood-Libs/heck-case) | 7.564 | 41.181 | **Blood 5.44×** | 10.5 KiB | 19.8 KiB | **9.9 KiB** | 18.5 KiB | -46% |
| 276 | [`email-address`](https://github.com/Blood-Libs/email-address) | 0.956 | 3.794 | **Blood 3.97×** | 7.1 KiB | 17.5 KiB | **6.7 KiB** | 17.4 KiB | -61% |
| 277 | [`data-url`](https://github.com/Blood-Libs/data-url) | 0.244 | 0.574 | **Blood 2.36×** | 10.9 KiB | 17.4 KiB | **10.0 KiB** | 16.3 KiB | -38% |
| 278 | [`deunicode`](https://github.com/Blood-Libs/deunicode) | 0.570 | 1.465 | **Blood 2.57×** | 166.0 KiB | 169.4 KiB | **165.8 KiB** | 168.4 KiB | -2% |
| 279 | [`snowball-stemmer`](https://github.com/Blood-Libs/snowball-stemmer) | 5.447 | 5.062 | Rust 1.08× | 25.4 KiB | 29.3 KiB | **17.4 KiB** | 26.6 KiB | -35% |
| 280 | [`cvss-score`](https://github.com/Blood-Libs/cvss-score) | 0.825 | 11.394 | **Blood 13.81×** | 13.2 KiB | 33.8 KiB | **13.8 KiB** | 31.9 KiB | -57% |
| 281 | [`whatlang`](https://github.com/Blood-Libs/whatlang) | 6.101 | 50.791 | **Blood 8.32×** | 65.8 KiB | 76.4 KiB | **62.5 KiB** | 72.1 KiB | -13% |
| 282 | [`ssri-integrity`](https://github.com/Blood-Libs/ssri-integrity) | 1.259 | 2.265 | **Blood 1.80×** | 36.1 KiB | 42.0 KiB | **24.6 KiB** | 38.4 KiB | -36% |
| 283 | [`eui48-mac`](https://github.com/Blood-Libs/eui48-mac) | 0.024 | 12.651 | **Blood 517.08×** | 3.4 KiB | 326.4 KiB | **3.7 KiB** | 286.4 KiB | -99% |
| 284 | [`osc-wire`](https://github.com/Blood-Libs/osc-wire) | 0.487 | 1.910 | **Blood 3.92×** | 8.6 KiB | 13.9 KiB | **8.9 KiB** | 14.2 KiB | -37% |
| 285 | [`sqids`](https://github.com/Blood-Libs/sqids) | 10.078 | 81.544 | **Blood 8.09×** | 10.6 KiB | 63.5 KiB | **9.0 KiB** | 49.6 KiB | -82% |
| 286 | [`eth-ssz`](https://github.com/Blood-Libs/eth-ssz) | 5.077 | 10.693 | **Blood 2.11×** | 11.8 KiB | 25.4 KiB | **10.8 KiB** | 28.0 KiB | -62% |
| 287 | [`garmin-fit`](https://github.com/Blood-Libs/garmin-fit) | 1.086 | N/A | **Blood only** | 11.7 KiB | N/A | **9.6 KiB** | N/A | — |
| 288 | [`zxcvbn`](https://github.com/Blood-Libs/zxcvbn) | 9.436 | N/A | **Blood only** | 556.5 KiB | N/A | **552.9 KiB** | N/A | — |
| 289 | [`eth-abi`](https://github.com/Blood-Libs/eth-abi) | 0.409 | 1.042 | **Blood 2.55×** | 19.9 KiB | 28.6 KiB | **14.7 KiB** | 25.4 KiB | -42% |
| 290 | [`content-disposition`](https://github.com/Blood-Libs/content-disposition) | 0.511 | 2.362 | **Blood 4.62×** | 12.2 KiB | 165.2 KiB | **10.0 KiB** | 161.6 KiB | -94% |
| 291 | [`bip32-hd`](https://github.com/Blood-Libs/bip32-hd) | 6.136 | 21.112 | **Blood 3.44×** | 62.5 KiB | 63.1 KiB | **49.7 KiB** | 59.4 KiB | -16% |
| 292 | [`git-url-parse`](https://github.com/Blood-Libs/git-url-parse) | 0.098 | 1.450 | **Blood 14.74×** | 8.0 KiB | 105.0 KiB | **6.1 KiB** | 101.1 KiB | -94% |
| 293 | [`cookie`](https://github.com/Blood-Libs/cookie) | 0.621 | 1.280 | **Blood 2.06×** | 33.8 KiB | 48.1 KiB | **27.1 KiB** | 39.5 KiB | -31% |
| 294 | [`mediatype`](https://github.com/Blood-Libs/mediatype) | 1.397 | 3.865 | **Blood 2.77×** | 10.4 KiB | 19.1 KiB | **7.4 KiB** | 17.9 KiB | -59% |
| 295 | [`pem-rfc7468`](https://github.com/Blood-Libs/pem-rfc7468) | 0.708 | 2.119 | **Blood 2.99×** | 11.6 KiB | 17.0 KiB | **10.1 KiB** | 16.5 KiB | -39% |
| 296 | [`asn1-der`](https://github.com/Blood-Libs/asn1-der) | 0.701 | 1.717 | **Blood 2.45×** | 21.7 KiB | 44.9 KiB | **18.4 KiB** | 45.5 KiB | -60% |
| 297 | [`strsim`](https://github.com/Blood-Libs/strsim) | 8.087 | 28.990 | **Blood 3.58×** | 27.3 KiB | 15.5 KiB | **22.7 KiB** | 13.7 KiB | +66% |
| 298 | [`glob-match`](https://github.com/Blood-Libs/glob-match) | 0.807 | 1.711 | **Blood 2.12×** | 10.4 KiB | 11.0 KiB | **7.8 KiB** | 10.0 KiB | -22% |
| 299 | [`unicode-bidi`](https://github.com/Blood-Libs/unicode-bidi) | 0.623 | 1.618 | **Blood 2.60×** | 20.8 KiB | 32.7 KiB | **15.7 KiB** | 33.1 KiB | -53% |
| 300 | [`aho-corasick`](https://github.com/Blood-Libs/aho-corasick) | 1.031 | 1.614 | **Blood 1.57×** | 27.2 KiB | 59.6 KiB | **21.6 KiB** | 51.7 KiB | -58% |
| 301 | [`x509-parser`](https://github.com/Blood-Libs/x509-parser) | 0.585 | 1.246 | **Blood 2.13×** | 17.2 KiB | 53.6 KiB | **15.4 KiB** | 56.9 KiB | -73% |
| 302 | [`cid-multihash`](https://github.com/Blood-Libs/cid-multihash) | 0.617 | 1.125 | **Blood 1.82×** | 23.3 KiB | 42.2 KiB | **16.0 KiB** | 37.7 KiB | -58% |
| 303 | [`crc-catalog`](https://github.com/Blood-Libs/crc-catalog) | 0.717 | 3.475 | **Blood 4.85×** | 176.3 KiB | 17.6 KiB | **173.6 KiB** | 16.1 KiB | +977% |
| 304 | [`data-encoding`](https://github.com/Blood-Libs/data-encoding) | 0.572 | 0.791 | **Blood 1.38×** | 21.5 KiB | 23.6 KiB | **18.4 KiB** | 19.3 KiB | -5% |
| 305 | [`weezl-lzw`](https://github.com/Blood-Libs/weezl-lzw) | 3.020 | 4.564 | **Blood 1.51×** | 16.6 KiB | 19.1 KiB | **8.5 KiB** | 15.4 KiB | -45% |
| 306 | [`scrypt`](https://github.com/Blood-Libs/scrypt) | 6.481 | 6.549 | **Blood 1.01×** | 10.4 KiB | 11.2 KiB | **9.6 KiB** | 11.8 KiB | -18% |
| 307 | [`bcrypt`](https://github.com/Blood-Libs/bcrypt) | 19.423 | 22.069 | **Blood 1.14×** | 10.9 KiB | 23.5 KiB | **9.3 KiB** | 23.5 KiB | -60% |
| 308 | [`shellexpand`](https://github.com/Blood-Libs/shellexpand) | 1.113 | 1.738 | **Blood 1.56×** | 9.6 KiB | 18.1 KiB | **8.5 KiB** | 17.1 KiB | -50% |
| 309 | [`mime-guess`](https://github.com/Blood-Libs/mime-guess) | 0.541 | 1.260 | **Blood 2.33×** | 34.4 KiB | 53.8 KiB | **33.6 KiB** | 52.6 KiB | -36% |
| 310 | [`urlpattern`](https://github.com/Blood-Libs/urlpattern) | 1.392 | 9.151 | **Blood 6.57×** | 72.5 KiB | 448.9 KiB | **56.1 KiB** | 384.7 KiB | -85% |
| 311 | [`ryu`](https://github.com/Blood-Libs/ryu) | 0.837 | 1.008 | **Blood 1.20×** | 16.5 KiB | 21.7 KiB | **16.0 KiB** | 20.4 KiB | -21% |
| 312 | [`fast-float`](https://github.com/Blood-Libs/fast-float) | 2.131 | 2.081 | Rust 1.02× | 17.4 KiB | 24.1 KiB | **17.0 KiB** | 22.9 KiB | -26% |
| 313 | [`num-bigint`](https://github.com/Blood-Libs/num-bigint) | 3.038 | 4.719 | **Blood 1.55×** | 37.7 KiB | 41.2 KiB | **30.0 KiB** | 28.2 KiB | +6% |
| 314 | [`form-urlencoded`](https://github.com/Blood-Libs/form-urlencoded) | 1.296 | 2.809 | **Blood 2.17×** | 8.6 KiB | 10.4 KiB | **8.9 KiB** | 10.1 KiB | -12% |
| 315 | [`xxhash`](https://github.com/Blood-Libs/xxhash) | 1.068 | 1.083 | **Blood 1.01×** | 17.4 KiB | 24.5 KiB | **9.1 KiB** | 18.6 KiB | -51% |
| 316 | [`html-escape`](https://github.com/Blood-Libs/html-escape) | 0.658 | 0.786 | **Blood 1.20×** | 38.4 KiB | 34.8 KiB | **37.1 KiB** | 34.1 KiB | +9% |
| 317 | [`node-semver`](https://github.com/Blood-Libs/node-semver) | 1.445 | 2.007 | **Blood 1.39×** | 32.0 KiB | 36.7 KiB | **24.4 KiB** | 31.5 KiB | -22% |
| 318 | [`serde-qs`](https://github.com/Blood-Libs/serde-qs) | 1.328 | 2.013 | **Blood 1.52×** | 35.3 KiB | 67.5 KiB | **27.7 KiB** | 60.1 KiB | -54% |
| 319 | [`pkcs8-spki`](https://github.com/Blood-Libs/pkcs8-spki) | 0.388 | 1.071 | **Blood 2.76×** | 17.5 KiB | 41.0 KiB | **15.7 KiB** | 45.7 KiB | -66% |
| 320 | [`mustache`](https://github.com/Blood-Libs/mustache) | 0.411 | 0.771 | **Blood 1.88×** | 76.8 KiB | 51.3 KiB | **63.7 KiB** | 46.4 KiB | +37% |
| 321 | [`miniz-oxide`](https://github.com/Blood-Libs/miniz-oxide) | 0.435 | 0.517 | **Blood 1.19×** | 22.9 KiB | 26.4 KiB | **15.6 KiB** | 24.6 KiB | -36% |
| 322 | [`dotenvy`](https://github.com/Blood-Libs/dotenvy) | 0.309 | 1.521 | **Blood 4.93×** | 18.6 KiB | 20.8 KiB | **16.0 KiB** | 20.1 KiB | -20% |
| 323 | [`aws-sigv4`](https://github.com/Blood-Libs/aws-sigv4) | 1.813 | 2.076 | **Blood 1.14×** | 36.3 KiB | 80.6 KiB | **26.4 KiB** | 71.8 KiB | -63% |
| 324 | [`json-patch`](https://github.com/Blood-Libs/json-patch) | 1.745 | 2.345 | **Blood 1.34×** | 72.5 KiB | 75.1 KiB | **59.8 KiB** | 55.1 KiB | +8% |
| 325 | [`chacha20poly1305`](https://github.com/Blood-Libs/chacha20poly1305) | 9.141 | 7.145 | Rust 1.28× | 8.2 KiB | 12.5 KiB | **6.2 KiB** | 13.9 KiB | -56% |
| 326 | [`typed-path`](https://github.com/Blood-Libs/typed-path) | 3.310 | 6.683 | **Blood 2.02×** | 23.6 KiB | 18.2 KiB | **14.4 KiB** | 17.8 KiB | -19% |
| 327 | [`kurbo`](https://github.com/Blood-Libs/kurbo) | 1.092 | 1.948 | **Blood 1.78×** | 51.6 KiB | 57.0 KiB | **45.0 KiB** | 52.5 KiB | -14% |
| 328 | [`statrs`](https://github.com/Blood-Libs/statrs) | 1.353 | 1.821 | **Blood 1.35×** | 27.4 KiB | 44.2 KiB | **22.5 KiB** | 40.4 KiB | -44% |
| 329 | [`rustfft`](https://github.com/Blood-Libs/rustfft) | 8.224 | 4.532 | Rust 1.81× | 47.3 KiB | 134.1 KiB | **35.1 KiB** | 117.5 KiB | -70% |
| 330 | [`multiaddr`](https://github.com/Blood-Libs/multiaddr) | 1.300 | 3.350 | **Blood 2.58×** | 38.0 KiB | 71.7 KiB | **27.9 KiB** | 62.5 KiB | -55% |
| 331 | [`memchr`](https://github.com/Blood-Libs/memchr) | 1.401 | 2.134 | **Blood 1.52×** | 16.5 KiB | 20.9 KiB | **11.4 KiB** | 16.2 KiB | -30% |
| 332 | [`sha3`](https://github.com/Blood-Libs/sha3) | 2.828 | 2.581 | Rust 1.10× | 5.9 KiB | 10.7 KiB | **4.5 KiB** | 11.7 KiB | -61% |
| 333 | [`blake2`](https://github.com/Blood-Libs/blake2) | 5.956 | 2.446 | Rust 2.44× | 16.1 KiB | 13.0 KiB | **7.8 KiB** | 14.2 KiB | -45% |
| 334 | [`aes-gcm-siv`](https://github.com/Blood-Libs/aes-gcm-siv) | 4.542 | 9.351 | **Blood 2.06×** | 14.0 KiB | 18.1 KiB | **9.6 KiB** | 18.0 KiB | -47% |
| 335 | [`spade`](https://github.com/Blood-Libs/spade) | 1.839 | 0.946 | Rust 1.94× | 28.0 KiB | 55.9 KiB | **20.5 KiB** | 49.7 KiB | -59% |
| 336 | [`ammonia`](https://github.com/Blood-Libs/ammonia) | 1.373 | 2.955 | **Blood 2.15×** | 90.7 KiB | 345.7 KiB | **77.6 KiB** | 312.2 KiB | -75% |
| 337 | [`phonenumber`](https://github.com/Blood-Libs/phonenumber) | 1.043 | 1221.180 | **Blood 1170.27×** | 75.6 KiB | 582.1 KiB | **71.8 KiB** | 500.3 KiB | -86% |
| 338 | [`linkify`](https://github.com/Blood-Libs/linkify) | 0.465 | 0.746 | **Blood 1.61×** | 8.3 KiB | 15.5 KiB | **7.9 KiB** | 14.6 KiB | -46% |
| 339 | [`xorf`](https://github.com/Blood-Libs/xorf) | 5.154 | 4.008 | Rust 1.29× | 11.1 KiB | 14.5 KiB | **8.7 KiB** | 15.0 KiB | -42% |
| 340 | [`reed-solomon`](https://github.com/Blood-Libs/reed-solomon) | 2.668 | 19.557 | **Blood 7.33×** | 25.6 KiB | 89.9 KiB | **20.9 KiB** | 85.7 KiB | -76% |

## Wave 1 Optimization Evolution (`v0.1.0` → `v0.2.0`)

| # | Library | `v0.1.0` Native | `v0.2.0` Native | Native Speedup | `v0.1.0` WASM | `v0.2.0` WASM | WASM Speedup | `v0.1.0 → v0.2.0` RSS |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 01 | [`minijinja`](https://github.com/Blood-Libs/minijinja) | 3.422 ms | **0.188 ms** | **18.20×** | 7.646 ms | **0.303 ms** | **25.21×** | 3228 → 2468 KiB |
| 02 | [`jsonschema`](https://github.com/Blood-Libs/jsonschema) | 2.025 ms | **0.453 ms** | **4.47×** | 5.195 ms | **0.971 ms** | **5.35×** | 4036 → 3624 KiB |
| 03 | [`cel`](https://github.com/Blood-Libs/cel) | 4.333 ms | **1.666 ms** | **2.60×** | 10.427 ms | **3.698 ms** | **2.82×** | 2972 → 2764 KiB |
| 04 | [`xlsx`](https://github.com/Blood-Libs/xlsx) | 2.014 ms | **1.684 ms** | **1.20×** | 3.272 ms | **2.380 ms** | **1.37×** | 3732 → 3772 KiB |
| 05 | [`mail-parser`](https://github.com/Blood-Libs/mail-parser) | 2.299 ms | **0.645 ms** | **3.57×** | 3.413 ms | **1.056 ms** | **3.23×** | 2432 → 2404 KiB |
| 06 | [`web-feeds`](https://github.com/Blood-Libs/web-feeds) | 1.006 ms | **0.690 ms** | **1.46×** | 1.842 ms | **1.301 ms** | **1.42×** | 3780 → 3440 KiB |
| 07 | [`sqlparser`](https://github.com/Blood-Libs/sqlparser) | 1.383 ms | **0.852 ms** | **1.62×** | 2.705 ms | **1.563 ms** | **1.73×** | 2164 → 2216 KiB |
| 08 | [`taffy`](https://github.com/Blood-Libs/taffy) | 0.431 ms | **0.274 ms** | **1.57×** | 0.829 ms | **0.470 ms** | **1.76×** | 2468 → 2424 KiB |
| 09 | [`rrule`](https://github.com/Blood-Libs/rrule) | 2.334 ms | **0.527 ms** | **4.43×** | 4.799 ms | **1.044 ms** | **4.60×** | 2212 → 1884 KiB |
| 10 | [`acp`](https://github.com/Blood-Libs/acp) | 1.063 ms | **0.867 ms** | **1.23×** | 1.734 ms | **1.464 ms** | **1.18×** | 3004 → 3020 KiB |
| 11 | [`tantivy`](https://github.com/Blood-Libs/tantivy) | 2.375 ms | **1.263 ms** | **1.88×** | 4.183 ms | **2.122 ms** | **1.97×** | 4224 → 4248 KiB |
| 12 | [`oxc-parser`](https://github.com/Blood-Libs/oxc-parser) | 1.709 ms | **0.902 ms** | **1.89×** | 3.224 ms | **1.615 ms** | **2.00×** | 12176 → 8328 KiB |
| 13 | [`geo-rstar`](https://github.com/Blood-Libs/geo-rstar) | 3.015 ms | **1.231 ms** | **2.45×** | 3.231 ms | **1.561 ms** | **2.07×** | 2700 → 2788 KiB |
| 14 | [`xml-encoding`](https://github.com/Blood-Libs/xml-encoding) | 1.784 ms | **1.097 ms** | **1.63×** | 3.509 ms | **1.825 ms** | **1.92×** | 6592 → 3808 KiB |

## Honest Caveats & Notes

- **`minijinja`**: In `v0.2.0`, zero-copy template/context borrowing, reusable loop/macro frames, and chunked `std.text.Builder` output delivered an **18.2× speedup** over `v0.1.0` (`3.422 ms` → `0.188 ms`), making zero-`unsafe` Blood **2.17× faster natively** and **2.23× faster in WASM32** than Rust `minijinja`, with 27% lower RSS and 40% smaller native ELF.
- **`jsonschema`**: In `v0.2.0`, static `needs_annotations` analysis and a zero-allocation boolean `is_valid()` fast path (proven with `@budget(max_heap_allocs: 0)`) delivered a **4.47× speedup** (`2.025 ms` → `0.453 ms`), beating Rust by **1.77×** with 53% lower RSS and 77% smaller ELF. Rust `jsonschema` still fails freestanding `wasm32-unknown-unknown` (6 `wasm-bindgen`/`getRandomValues` host imports), while Blood runs 100% freestanding (`0` imports) at `0.971 ms`.
- **`cel`**: In `v0.2.0`, comprehension/evaluator optimizations and compiled-regex caching delivered a **2.60× speedup** (`4.333 ms` → `1.666 ms`), putting Blood **3.49× faster natively** and **2.97× faster in WASM32**, with 45% lower RSS, 60% smaller ELF, and 46% smaller `Oz` gzipped WASM. (Rust `chrono` feature disabled to keep Rust freestanding in WASM32; workload uses non-timestamp expressions.)
- **`xlsx`**: In `v0.2.0`, SIMD XML escaping and shared-string optimizations improved throughput by 20% (`2.014 ms` → `1.684 ms`), putting Blood **1.24× faster natively** with 56% smaller ELF and 23% lower RSS. Blood runs 100% freestanding in WASM32 (`0` host imports), whereas Rust `rust_xlsxwriter` traps on `SystemTime::now()` unless its `wasm` feature adds 9 `wasm-bindgen` host imports.
- **`mail-parser`**: Across `v0.2.0`→`v0.2.4`, SIMD Base64, `u8x16` Quoted-Printable (0 traps), single-pass streaming `Received` parsing, 256B LUT address/header scanners, straight-line RFC 5322 date parsing, and `@overflow(wrap)` delivered a **3.57× speedup** over `v0.1.0` (`2.299 ms` → `0.645 ms`), flipping the lead to **Blood 1.03× faster natively** while Rust `mail-parser` still leads **1.12×** in WASM32, with `0 unsafe`, -46% ELF, -31% `Oz` gzipped WASM, and -14% Peak RSS.
- **`web-feeds`**: In `v0.2.0`, streaming `std.json.Pull`, SIMD XML/robots scanning, static namespace interning, and zero-alloc RFC 2822/3339 date parsing sped up Blood to `0.690 ms` — **4.99× faster than Rust natively**, with 73% smaller ELF and 46% lower RSS, plus freestanding WASM32 (`0` host imports; upstream `feed-rs` fails freestanding WASM due to `uuid`/`getrandom`).
- **`sqlparser`**: In `v0.2.0`, packed SWAR `& 0xDF` matching for all 226 keywords, a 256-byte LUT + SIMD lexer, and a zero-clone parser pushed Blood to `0.852 ms` — **6.53× faster natively** and **4.32× faster in WASM32**, with 88% smaller `Oz` gzipped WASM (`56.8 KiB` vs `464.2 KiB`) and 52% lower RSS. Caveat: `datafusion-sqlparser-rs` supports >15 dialects (Snowflake, BigQuery, Hive, DuckDB, etc.), while this package targets PostgreSQL/ANSI/Generic/MySQL/SQLite with a compact AST.
- **`taffy`**: In `v0.2.0`, flat scratch reuse and layout fast paths delivered a **1.57× speedup** (`0.431 ms` → `0.274 ms`), flipping the lead to **Blood 1.18× faster natively** and **1.08× faster in WASM32**, with 51% smaller ELF, 49% smaller `Oz` gzipped WASM (`49.7 KiB`), and 13% lower RSS.
- **`rrule`**: In `v0.2.0`, zero-alloc `TzKind.Builtin(u8)`, a 32-byte `Copy` `TzYearCache`, and stack `BitSet384` delivered a **4.43× speedup** (`2.334 ms` → `0.527 ms`), putting Blood **3.60× faster than Rust natively** with 87% smaller ELF (`416 KiB` vs `3.28 MB`) and 63% lower RSS, plus freestanding WASM32 (`68.2 KiB` Oz gz, `0` imports vs Rust's 11 `wasm-bindgen` imports).
- **`acp`**: In `v0.2.0`, in-place tagged object encoding (`encode_*_typed_into`) and zero-copy `LineFramer` widened Blood's lead to **1.81× faster natively** and **1.59× faster in WASM32**, with 19% smaller ELF, 24% smaller `Oz` gzipped WASM, and 8% lower RSS.
- **`tantivy`**: In `v0.2.0`, `term_to_slot` postings, a fused ASCII tokenizer, and streaming BM25 achieved a **1.88× speedup** (`2.375 ms` → `1.263 ms`, **2.81× faster than Rust**). Caveat: this is an ephemeral 400-doc in-RAM workload where Rust `tantivy` pays a 15 MB writer arena designed for multi-GB persistent `mmap` indexes (where Rust Tantivy excels). Blood also runs 100% freestanding in WASM32 (`130.2 KiB` Oz gz), whereas Rust `tantivy` does not compile freestanding (`uuid`/`getrandom`/threads).
- **`oxc-parser`**: In `v0.2.0`, a zero-clone lazy lexer, 256B `ASCII_CLASS`, SWAR 85-keyword matching, and pre-sized `AstArena` delivered a **1.89× speedup** (`1.709 ms` → `0.902 ms`, **~226 MB/s** with `0 unsafe`!), beating Oxc Rust (**1.26× faster natively**) while cutting Blood RSS by 32% (`12.2 MB` → `8.3 MB`) and producing a 65% smaller ELF and 63% smaller `Oz` gzipped WASM (`80.6 KiB` vs `217.5 KiB`). Oxc Rust still leads in WASM32 speed (**1.69×**) and Peak RSS (`4.7 MB` via bumpalo arena).
- **`geo-rstar`**: Across `v0.2.0`→`v0.2.1`, a flat `child_pool` arena, 40B `ChildRef`, in-place STR quickselect, 4-wide unrolled point-in-polygon, zero-heap stack kNN (`k <= 32`), and `@overflow(wrap)` achieved a **2.45× speedup** over `v0.1.0` (`3.015 ms` → `1.231 ms`), beating Rust `georust` by **1.14× natively** and **1.54× in WASM32**, in just **`19.2 KiB`** `Oz` gzipped WASM (-31%), -42% ELF, and -15% RSS.
- **`xml-encoding`**: In `v0.2.0`, compacting `NodeRecord` (280B → 72B) and `AttrRecord` (120B → 40B `Copy`) plus SIMD `from_windows_1252` and `Bytes.write_spare` delivered a **1.63× speedup** and **−42% Peak RSS** (`6.6 MB` → `3.8 MB`), beating Firefox's hand-tuned SIMD `encoding_rs` + `roxmltree` natively by **1.17×** with `0 unsafe` and 10% lower RSS! Rust still leads in WASM32 speed (**1.31×**), while Blood ships a 43% smaller `Oz` gzipped WASM (`87.7 KiB` vs `155.1 KiB`).
- **`jaq`**: With a zero-copy direct fast-path evaluator, in-place `|=` updates, and a single-pass JSON parser/encoder, zero-`unsafe` Blood `jaq` runs **11.24× faster than Rust `jaq` natively** (`0.594 ms` vs `6.680 ms`) and **13.91× faster in WASM32** (`0.967 ms` vs `13.462 ms`) with lower Peak RSS (`4332` vs `4704 KiB`), bit-identical JSON outputs, and fatal `EvalLimits` DoS guards. Trade-off: the dual direct + continuation evaluator produces a larger binary than Rust `jaq` (`1,707` vs `1,235 KiB` ELF; `423` vs `222 KiB` `Oz` gz WASM).
- **`whatwg-url`**: In `v0.2.0`, single-pass canonical ASCII fast paths, stack IPv4/IPv6 & IDNA decoding, SIMD percent-encoding LUTs, and single-allocation mutators flipped the lead against Servo's mature `rust-url` to **Blood 1.67× faster natively** (`0.843 ms` vs `1.409 ms`) and **1.38× faster in WASM32** — while passing 1,143/1,143 WPT tests with 19 `@budget(max_heap_allocs: 0)` getters, -47% ELF, -50% `Oz` gzipped WASM, and -21% RSS.
- **`tiktoken`**: Blood is **4.56× faster natively** and **5.16× faster in WASM32**, with **65% smaller ELF**, **85% smaller `Oz` gzipped WASM** (`50.8 KiB` vs `345.5 KiB`, 6.8× smaller!), and 38% lower RSS — with `0 unsafe`. Honest caveat: `one_call` includes `CoreBPE` construction from the `.tiktoken` table; Blood uses a dedicated zero-alloc UCD 16.0.0 pre-tokenizer scanner, whereas upstream Rust `tiktoken` compiles the PCRE `cl100k_base` regex with backtracking `fancy-regex` and clones it 128× per `CoreBPE::new` for thread-local slots (steady-state throughput gap is smaller when `CoreBPE` is reused across many requests).
- **`graphql-parser`**: Hand-written byte-sliced lexer and recursive-descent parser make Blood **3.03× faster natively** and **2.54× faster in WASM32** than `combine`-based Rust `graphql-parser`, with 52% smaller ELF, 37% smaller `Oz` gzipped WASM (`55.1 KiB`), 13% lower RSS, and full October 2021 Spec + DoS-proof static validator included.
- **`hcl`**: Blood's single-pass lexer/Pratt parser is **2.13× faster natively** and **1.49× faster in WASM32** than `hcl-rs`, with 51% smaller ELF, 40% smaller `Oz` gzipped WASM (`65.0 KiB`), 22% lower RSS, and 6.3× faster cold build (`1.9s` vs `11.9s`).
- **`qrcode`**: With exact ISO/IEC 18004 pixel-for-pixel matrix parity across all 80 payloads, Blood is **64.52× faster natively** and **77.98× faster in WASM32**, while compiling a full QR + Reed-Solomon encoder into just **`13.3 KiB`** `Oz` gzipped WASM (−37% vs Rust), 42% smaller ELF, and 27% lower RSS.
- **`wasmparser`**: In `v0.2.0`, fusing binary decode + operand-stack validation into a single pass with a 128-byte inline operand stack, 16-byte `Copy` control frames, and opcode LUTs achieved a **3.07× speedup** (`1.53 ms` → `0.498 ms`, **~432 MB/s** with `0 unsafe`!), beating Bytecode Alliance's `wasmparser` by **1.43× natively** and **1.56× in WASM32**, with -57% ELF, -61% `Oz` gzipped WASM (`39.8 KiB`), and -11% RSS.
- **`fst`**: In `v0.2.0`, an inline `Copy` registry, direct byte-level zero-struct lookups, 2-bit register-packed Levenshtein DP with De Bruijn `ctz` suffix walks, DAG `dead_bound` subsequence pruning, and heapless 2-way set ops flipped the lead against Andrew Gallant's `BurntSushi/fst` to **Blood 2.34× faster natively** (`3.797 ms` vs `8.868 ms`) and **2.31× faster in WASM32**, while using **-65% Peak RSS** (`2684` vs `7708 KiB`) and -27% ELF.
- **`jsonpath`**: Zero-DOM-duplication borrowed `view std.json.Value` evaluation, parse-time I-Regexp pre-compilation, and direct atomic RFC 6902 patching make Blood **10.53× faster natively** (`0.305 ms` vs `3.210 ms`) and **5.23× faster in WASM32**, with -47% ELF, -37% `Oz` gzipped WASM, and -25% RSS.
- **`uuid-ulid`**: With `0 unsafe`, `0` external deps, and `@budget(max_heap_allocs: 0)` zero-alloc hot paths, Blood beats Rust `uuid` + `ulid` by **1.41× natively** (`0.734 ms` vs `1.038 ms`) and **1.19× faster in WASM32**, compiling down to **`9.5 KiB`** `Oz` gzipped WASM (-25%), -46% ELF, and -3% RSS.
- **`zstd`**: Pure-Blood RFC 8878 Zstandard encoder+decoder (with repeat-offset encoding, Huff0 4-stream, FSE, formatted dictionaries, and anti-zip-bomb limits) reaches **Blood 2.56× faster natively** with **-47% smaller `Oz` gzipped WASM** (`24.7 KiB` vs `46.3 KiB`), **-41% smaller ELF**, and **-34% lower RSS**.
- **`fluent`**: With small-map linear `FluentArgs` (`<= 8` entries, auto-promoting to `SecureMap`), zero-alloc inline `Scope`, cached CLDR `PluralRules`, and zero-clone variable/select resolution, Blood beats Mozilla's `fluent-rs` by **1.34× natively** (`0.074 ms` vs `0.100 ms`) and **1.07× faster in WASM32**, with -27% ELF and -13% RSS.
- **`unicode-text`**: Combining all three Unicode 18.0.0 standards (UAX #29, UAX #15 O(1) MPH, UAX #11 3-level width trie + `WidthInfo` state machine) in one zero-dep package beats the canonical `unicode-rs` trio by **3.19× natively** (`0.152 ms` vs `0.483 ms`) and **3.42× in WASM32**, with **-32% ELF**, **-24% `Oz` gzipped WASM**, and -15% RSS.
- **`kdl`**: Direct byte-level scanning with a 256B LUT and format-preserving AST makes Blood **26.99× faster than `kdl-rs` natively** (`0.406 ms` vs `10.952 ms`) and **22.44× faster in WASM32** — while passing 321/321 official KDL v2.0.0 spec tests + v1.0.0 + KQL, with -50% ELF, -32% `Oz` gzipped WASM, and -19% RSS.
- **`crdt`**: Sorted-vector `VClock`s, 128-bit integer counters (no heap `BigInt`), and arena `BTreeMap` `Orswot`s make Blood **8.21× faster natively** (`0.195 ms` vs `1.604 ms`) and **5.81× faster in WASM32**, with -42% ELF and 0% RSS. Also includes `ORMap`, `LWWMap`, collaborative `RgaText`, and a deterministic binary codec.
- **`promql`**: Hand-written 256B-LUT lexer + Pratt parser beats GreptimeDB's LR `promql-parser` by **3.82× natively** (`0.695 ms` vs `2.657 ms`) with **-56% smaller ELF** and **-40% lower RSS** — and compiles 100% freestanding to `wasm32-unknown-unknown` (`215.6 KiB` `Oz` gz, `0` imports), whereas Rust `promql-parser` fails freestanding WASM with 7 `wasm-bindgen` imports (`chrono`). Also includes an in-memory instant evaluator (`InMemoryStore` + `eval_instant`).
- **`ron`**: **Blood is 1.99× faster natively** (`0.582 ms` vs `1.156 ms`) and **Blood is 1.95× faster in WASM32** (-23% `Oz` gz), with `0 unsafe`, `caps: []`, -23% native ELF, and -26% Peak RSS.
- **`handlebars`**: **Blood is 1.70× faster natively** (`0.182 ms` vs `0.311 ms`) and **Blood is 1.17× faster in WASM32** (-2% `Oz` gz), with `0 unsafe`, `caps: []`, -43% native ELF, and -15% Peak RSS.
- **`calcard`**: **Blood is 2.01× faster natively** (`0.165 ms` vs `0.331 ms`) and Blood runs **100% freestanding in WASM32** (`0.284 ms`, `75.9 KiB` `Oz` gz, `0` host imports), whereas upstream Rust crate fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -34% native ELF, and +11% Peak RSS.
- **`bson`**: **Blood is 1.57× faster natively** (`0.130 ms` vs `0.204 ms`) and Blood runs **100% freestanding in WASM32** (`0.262 ms`, `25.1 KiB` `Oz` gz, `0` host imports), whereas upstream Rust crate fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -42% native ELF, and -23% Peak RSS.
- **`jmespath`**: Rust leads **2.12×** natively (`0.295 ms` vs `0.139 ms`) and Rust leads **1.93×** in WASM32 (+141% `Oz` gz), with `0 unsafe`, `caps: []`, +17% native ELF, and +10% Peak RSS.
- **`base58-bech32`**: **Blood is 7.10× faster natively** (`0.233 ms` vs `1.657 ms`) and **Blood is 3.45× faster in WASM32** (-34% `Oz` gz), with `0 unsafe`, `caps: []`, -43% native ELF, and -17% Peak RSS.
- **`postcard`**: **Blood is 1.62× faster natively** (`0.112 ms` vs `0.181 ms`) and **Blood is 1.08× faster in WASM32** (+21% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -13% Peak RSS.
- **`avro`**: **Blood is 2.83× faster natively** (`0.066 ms` vs `0.187 ms`) and **Blood is 2.69× faster in WASM32** (-50% `Oz` gz), with `0 unsafe`, `caps: []`, -53% native ELF, and -31% Peak RSS.
- **`liquid`**: **Blood is 5.69× faster natively** (`0.203 ms` vs `1.155 ms`) and **Blood is 4.66× faster in WASM32** (-71% `Oz` gz), with `0 unsafe`, `caps: []`, -78% native ELF, and -46% Peak RSS.
- **`casbin`**: **Blood is 31.45× faster natively** (`0.038 ms` vs `1.209 ms`) and Blood runs **100% freestanding in WASM32** (`0.068 ms`, `283.9 KiB` `Oz` gz, `0` host imports), whereas upstream Rust crate fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -58% native ELF, and -49% Peak RSS.
- **`prql`**: **Blood is 52.84× faster natively** (`0.818 ms` vs `43.253 ms`) and Blood runs **100% freestanding in WASM32** (`1.678 ms`, `147.2 KiB` `Oz` gz, `0` host imports), whereas upstream Rust crate fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -91% native ELF, and -74% Peak RSS.
- **`json5`**: **Blood is 2.90× faster natively** (`0.098 ms` vs `0.285 ms`) and **Blood is 2.74× faster in WASM32** (-8% `Oz` gz), with `0 unsafe`, `caps: []`, -41% native ELF, and -16% Peak RSS.
- **`textwrap`**: **Blood is 1.46× faster natively** (`1.366 ms` vs `1.998 ms`) and Rust leads **1.09×** in WASM32 (-7% `Oz` gz), with `0 unsafe`, `caps: []`, -38% native ELF, and -9% Peak RSS.
- **`spdx`**: **Blood is 1.29× faster natively** (`0.130 ms` vs `0.169 ms`) and Rust leads **1.32×** in WASM32 (-29% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -26% Peak RSS.
- **`html5`**: **Blood is 2.81× faster natively** (`0.908 ms` vs `2.546 ms`) and **Blood is 1.83× faster in WASM32** (-62% `Oz` gz), with `0 unsafe`, `caps: []`, -70% native ELF, and -34% Peak RSS.
- **`geohash-olc`**: **Blood is 4.58× faster natively** (`0.187 ms` vs `0.856 ms`) and **Blood is 5.90× faster in WASM32** (-49% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -27% Peak RSS.
- **`raft`**: **Blood is 1.39× faster natively** (`0.065 ms` vs `0.090 ms`) and Blood runs **100% freestanding in WASM32** (`0.137 ms`, `30.4 KiB` `Oz` gz, `0` host imports), whereas `slog` 2 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -57% native ELF, and -24% Peak RSS.
- **`rego`**: **Blood is 20.06× faster natively** (`0.216 ms` vs `4.338 ms`) and **Blood is 18.00× faster in WASM32** (-8% `Oz` gz), with `0 unsafe`, `caps: []`, -27% native ELF, and -15% Peak RSS.
- **`jsonnet`**: **Blood is 3.05× faster natively** (`0.317 ms` vs `0.969 ms`) and **Blood is 2.74× faster in WASM32** (-42% `Oz` gz), with `0 unsafe`, `caps: []`, -56% native ELF, and -5% Peak RSS.
- **`ion`**: **Blood is 2.04× faster natively** (`0.488 ms` vs `0.997 ms`) and **Blood is 1.43× faster in WASM32** (-54% `Oz` gz), with `0 unsafe`, `caps: []`, -56% native ELF, and -24% Peak RSS.
- **`ini`**: **Blood is 1.21× faster natively** (`0.485 ms` vs `0.585 ms`) and Rust leads **1.39×** in WASM32 (-38% `Oz` gz), with `0 unsafe`, `caps: []`, -45% native ELF, and -31% Peak RSS.
- **`sexpr-edn`**: **Blood is 2.09× faster natively** (`0.323 ms` vs `0.675 ms`) and **Blood is 1.63× faster in WASM32** (-37% `Oz` gz), with `0 unsafe`, `caps: []`, -42% native ELF, and -19% Peak RSS.
- **`uri-template`**: **Blood is 2.55× faster natively** (`0.011 ms` vs `0.027 ms`) and **Blood is 2.70× faster in WASM32** (-31% `Oz` gz), with `0 unsafe`, `caps: []`, -43% native ELF, and -12% Peak RSS.
- **`phf`**: **Blood is 1.35× faster natively** (`0.052 ms` vs `0.071 ms`) and **Blood is 2.05× faster in WASM32** (+31% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -15% Peak RSS.
- **`wkt-wkb`**: **Blood is 1.27× faster natively** (`0.088 ms` vs `0.112 ms`) and **Blood is 1.12× faster in WASM32** (-14% `Oz` gz), with `0 unsafe`, `caps: []`, -41% native ELF, and -25% Peak RSS.
- **`ssh-key`**: **Blood is 1.78× faster natively** (`0.039 ms` vs `0.069 ms`) and **Blood is 1.18× faster in WASM32** (-51% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -14% Peak RSS.
- **`cddl`**: **Blood is 18.50× faster natively** (`0.367 ms` vs `6.785 ms`) and Blood runs **100% freestanding in WASM32** (`0.895 ms`, `322.2 KiB` `Oz` gz, `0` host imports), whereas `serde_json` 1.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -45% native ELF, and -32% Peak RSS.
- **`biblatex`**: **Blood is 5.10× faster natively** (`0.127 ms` vs `0.647 ms`) and **Blood is 3.73× faster in WASM32** (+25% `Oz` gz), with `0 unsafe`, `caps: []`, -12% native ELF, and -16% Peak RSS.
- **`pest`**: **Blood is 1.80× faster natively** (`2.767 ms` vs `4.978 ms`) and **Blood is 1.71× faster in WASM32** (-56% `Oz` gz), with `0 unsafe`, `caps: []`, -71% native ELF, and +13% Peak RSS.
- **`capnp`**: **Blood is 1.29× faster natively** (`0.113 ms` vs `0.147 ms`) and **Blood is 1.53× faster in WASM32** (-37% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -26% Peak RSS.
- **`purl-cpe`**: **Blood is 2.22× faster natively** (`0.345 ms` vs `0.765 ms`) and **Blood is 1.47× faster in WASM32** (-29% `Oz` gz), with `0 unsafe`, `caps: []`, -43% native ELF, and -15% Peak RSS.
- **`jiff`**: **Blood is 1.37× faster natively** (`0.067 ms` vs `0.092 ms`) and **Blood is 1.83× faster in WASM32** (-75% `Oz` gz), with `0 unsafe`, `caps: []`, -66% native ELF, and -29% Peak RSS.
- **`wat`**: **Blood is 2.29× faster natively** (`0.658 ms` vs `1.504 ms`) and **Blood is 1.48× faster in WASM32** (-39% `Oz` gz), with `0 unsafe`, `caps: []`, -57% native ELF, and -20% Peak RSS.
- **`pep440-pep508`**: **Blood is 6.02× faster natively** (`0.475 ms` vs `2.857 ms`) and **Blood is 4.17× faster in WASM32** (-92% `Oz` gz), with `0 unsafe`, `caps: []`, -89% native ELF, and -49% Peak RSS.
- **`dockerfile`**: **Blood is 2.34× faster natively** (`0.702 ms` vs `1.644 ms`) and **Blood is 1.28× faster in WASM32** (-86% `Oz` gz), with `0 unsafe`, `caps: []`, -85% native ELF, and -33% Peak RSS.
- **`orgize`**: **Blood is 3.94× faster natively** (`0.518 ms` vs `2.040 ms`) and **Blood is 3.40× faster in WASM32** (-18% `Oz` gz), with `0 unsafe`, `caps: []`, -47% native ELF, and +1% Peak RSS.
- **`rhai`**: **Blood is 1.10× faster natively** (`2.350 ms` vs `2.580 ms`) and Rust leads **1.18×** in WASM32 (-48% `Oz` gz), with `0 unsafe`, `caps: []`, -69% native ELF, and -16% Peak RSS.
- **`syslog-cef`**: **Blood is 1.54× faster natively** (`0.232 ms` vs `0.357 ms`) and **Blood is 1.09× faster in WASM32** (-90% `Oz` gz), with `0 unsafe`, `caps: []`, -75% native ELF, and -15% Peak RSS.
- **`fin-ids`**: **Blood is 1.43× faster natively** (`0.135 ms` vs `0.193 ms`) and **Blood is 1.16× faster in WASM32** (-74% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -25% Peak RSS.
- **`bencode-torrent`**: **Blood is 1.93× faster natively** (`0.177 ms` vs `0.341 ms`) and **Blood is 1.34× faster in WASM32** (-57% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -18% Peak RSS.
- **`starlark`**: **Blood is 1.01× faster natively** (`1.570 ms` vs `1.578 ms`) and Blood runs **100% freestanding in WASM32** (`3.725 ms`, `181.6 KiB` `Oz` gz, `0` host imports), whereas `starlark` 0.14.3 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -86% native ELF, and -65% Peak RSS.
- **`http-sfv`**: **Blood is 1.62× faster natively** (`0.729 ms` vs `1.177 ms`) and **Blood is 1.13× faster in WASM32** (-12% `Oz` gz), with `0 unsafe`, `caps: []`, -42% native ELF, and -24% Peak RSS.
- **`dns-wire`**: **Blood is 2.15× faster natively** (`0.454 ms` vs `0.974 ms`) and **Blood is 1.24× faster in WASM32** (-77% `Oz` gz), with `0 unsafe`, `caps: []`, -60% native ELF, and -15% Peak RSS.
- **`wit-parser`**: **Blood is 1.52× faster natively** (`1.595 ms` vs `2.423 ms`) and Rust leads **1.00×** in WASM32 (-18% `Oz` gz), with `0 unsafe`, `caps: []`, -24% native ELF, and -9% Peak RSS.
- **`cose`**: **Blood is 1.47× faster natively** (`0.469 ms` vs `0.689 ms`) and Rust leads **1.03×** in WASM32 (-36% `Oz` gz), with `0 unsafe`, `caps: []`, -31% native ELF, and -12% Peak RSS.
- **`noodles-bio`**: **Blood is 2.00× faster natively** (`0.424 ms` vs `0.847 ms`) and **Blood is 1.09× faster in WASM32** (-59% `Oz` gz), with `0 unsafe`, `caps: []`, -65% native ELF, and -18% Peak RSS.
- **`rnix`**: **Blood is 2.70× faster natively** (`1.485 ms` vs `4.004 ms`) and **Blood is 2.27× faster in WASM32** (+12% `Oz` gz), with `0 unsafe`, `caps: []`, -37% native ELF, and -13% Peak RSS.
- **`openapi`**: **Blood is 1.36× faster natively** (`1.096 ms` vs `1.487 ms`) and Rust leads **1.17×** in WASM32 (-28% `Oz` gz), with `0 unsafe`, `caps: []`, -42% native ELF, and +5% Peak RSS.
- **`djot`**: **Blood is 1.65× faster natively** (`0.991 ms` vs `1.639 ms`) and **Blood is 1.49× faster in WASM32** (+15% `Oz` gz), with `0 unsafe`, `caps: []`, -24% native ELF, and -3% Peak RSS.
- **`midly`**: **Blood is 1.04× faster natively** (`0.305 ms` vs `0.317 ms`) and **Blood is 1.04× faster in WASM32** (-39% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -25% Peak RSS.
- **`flexbuffers`**: **Blood is 1.06× faster natively** (`0.057 ms` vs `0.061 ms`) and **Blood is 1.35× faster in WASM32** (+10% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -8% Peak RSS.
- **`json-logic`**: Rust leads **1.56×** natively (`0.578 ms` vs `0.370 ms`) and Rust leads **1.74×** in WASM32 (-61% `Oz` gz), with `0 unsafe`, `caps: []`, -67% native ELF, and -40% Peak RSS.
- **`totp-otp`**: **Blood is 1.65× faster natively** (`0.582 ms` vs `0.961 ms`) and **Blood is 1.37× faster in WASM32** (-62% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -16% Peak RSS.
- **`mvt-polyline`**: **Blood is 1.37× faster natively** (`0.260 ms` vs `0.357 ms`) and **Blood is 1.42× faster in WASM32** (+1% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -17% Peak RSS.
- **`ldap-scim`**: **Blood is 17.02× faster natively** (`0.464 ms` vs `7.896 ms`) and **Blood is 14.39× faster in WASM32** (-93% `Oz` gz), with `0 unsafe`, `caps: []`, -85% native ELF, and -52% Peak RSS.
- **`vtt-srt`**: **Blood is 1.84× faster natively** (`0.236 ms` vs `0.435 ms`) and **Blood is 1.88× faster in WASM32** (+12% `Oz` gz), with `0 unsafe`, `caps: []`, -41% native ELF, and -14% Peak RSS.
- **`graphviz-dot`**: **Blood is 2.07× faster natively** (`0.425 ms` vs `0.880 ms`) and **Blood is 1.33× faster in WASM32** (+50% `Oz` gz), with `0 unsafe`, `caps: []`, -43% native ELF, and -22% Peak RSS.
- **`stl-obj-gcode`**: **Blood is 1.09× faster natively** (`0.078 ms` vs `0.085 ms`) and **Blood is 1.43× faster in WASM32** (-39% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -20% Peak RSS.
- **`fix-protocol`**: **Blood is 1.82× faster natively** (`0.082 ms` vs `0.149 ms`) and **Blood is 1.74× faster in WASM32** (-75% `Oz` gz), with `0 unsafe`, `caps: []`, -53% native ELF, and -18% Peak RSS.
- **`dmarc-spf-dkim`**: **Blood is 1.61× faster natively** (`0.155 ms` vs `0.251 ms`) and **Blood is 1.45× faster in WASM32** (-33% `Oz` gz), with `0 unsafe`, `caps: []`, -47% native ELF, and -18% Peak RSS.
- **`hl7-v2`**: **Blood is 1.60× faster natively** (`1.599 ms` vs `2.551 ms`) and **Blood is 1.01× faster in WASM32** (-34% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -21% Peak RSS.
- **`edi-x12-edifact`**: **Blood is 1.92× faster natively** (`0.504 ms` vs `0.969 ms`) and **Blood is 1.55× faster in WASM32** (-50% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -12% Peak RSS.
- **`exif-tiff`**: **Blood is 2.65× faster natively** (`0.107 ms` vs `0.283 ms`) and **Blood is 1.37× faster in WASM32** (-60% `Oz` gz), with `0 unsafe`, `caps: []`, -55% native ELF, and -26% Peak RSS.
- **`css-syntax`**: Rust leads **1.93×** natively (`1.035 ms` vs `0.536 ms`) and Rust leads **1.77×** in WASM32 (+98% `Oz` gz), with `0 unsafe`, `caps: []`, -25% native ELF, and -8% Peak RSS.
- **`asciidoc`**: **Blood is 1.46× faster natively** (`1.704 ms` vs `2.482 ms`) and Rust leads **1.50×** in WASM32 (-75% `Oz` gz), with `0 unsafe`, `caps: []`, -80% native ELF, and -53% Peak RSS.
- **`mgrs-utm`**: **Blood is 2.29× faster natively** (`1.057 ms` vs `2.424 ms`) and **Blood is 4.17× faster in WASM32** (-69% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -21% Peak RSS.
- **`mqtt-stomp`**: Rust leads **1.13×** natively (`0.123 ms` vs `0.108 ms`) and Rust leads **1.22×** in WASM32 (+4% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -29% Peak RSS.
- **`sip-sdp`**: **Blood is 2.20× faster natively** (`0.230 ms` vs `0.506 ms`) and **Blood is 1.62× faster in WASM32** (-38% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -16% Peak RSS.
- **`chess-pgn-fen`**: **Blood is 2.72× faster natively** (`0.149 ms` vs `0.405 ms`) and **Blood is 2.96× faster in WASM32** (-85% `Oz` gz), with `0 unsafe`, `caps: []`, -78% native ELF, and -37% Peak RSS.
- **`wasmi`**: Rust leads **1.06×** natively (`0.309 ms` vs `0.292 ms`) and **Blood is 6.24× faster in WASM32** (-70% `Oz` gz), with `0 unsafe`, `caps: []`, -65% native ELF, and -37% Peak RSS.
- **`bincode`**: **Blood is 1.30× faster natively** (`0.248 ms` vs `0.323 ms`) and **Blood is 1.05× faster in WASM32** (+16% `Oz` gz), with `0 unsafe`, `caps: []`, -32% native ELF, and -12% Peak RSS.
- **`hocon`**: **Blood is 179.86× faster natively** (`0.551 ms` vs `99.049 ms`) and Blood runs **100% freestanding in WASM32** (`1.156 ms`, `73.4 KiB` `Oz` gz, `0` host imports), whereas `hocon` 0.9.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -83% native ELF, and -40% Peak RSS.
- **`rdf-turtle`**: **Blood is 4.75× faster natively** (`0.622 ms` vs `2.952 ms`) and Blood runs **100% freestanding in WASM32** (`1.192 ms`, `36.6 KiB` `Oz` gz, `0` host imports), whereas `oxrdf` 0.3.6 + `oxttl` 0.2.6 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -46% native ELF, and -11% Peak RSS.
- **`sparql-parser`**: **Blood is 3.72× faster natively** (`0.686 ms` vs `2.551 ms`) and Blood runs **100% freestanding in WASM32** (`1.478 ms`, `64.4 KiB` `Oz` gz, `0` host imports), whereas `spargebra` 0.4.9 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -40% native ELF, and -11% Peak RSS.
- **`nmea-ais`**: **Blood is 2.21× faster natively** (`0.226 ms` vs `0.500 ms`) and **Blood is 2.11× faster in WASM32** (-80% `Oz` gz), with `0 unsafe`, `caps: []`, -60% native ELF, and -16% Peak RSS.
- **`gpx-kml`**: **Blood is 19.82× faster natively** (`0.340 ms` vs `6.748 ms`) and **Blood is 14.31× faster in WASM32** (-33% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -9% Peak RSS.
- **`openpgp-wire`**: **Blood is 2.70× faster natively** (`0.372 ms` vs `1.006 ms`) and **Blood is 3.01× faster in WASM32** (-88% `Oz` gz), with `0 unsafe`, `caps: []`, -81% native ELF, and -42% Peak RSS.
- **`pcap-ether`**: Rust leads **1.06×** natively (`0.042 ms` vs `0.039 ms`) and **Blood is 1.22× faster in WASM32** (-55% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -18% Peak RSS.
- **`typst-syntax`**: **Blood is 2.54× faster natively** (`0.853 ms` vs `2.163 ms`) and **Blood is 2.18× faster in WASM32** (-58% `Oz` gz), with `0 unsafe`, `caps: []`, -47% native ELF, and -11% Peak RSS.
- **`flatbuffers`**: **Blood is 2.62× faster natively** (`0.075 ms` vs `0.197 ms`) and **Blood is 2.94× faster in WASM32** (-24% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -12% Peak RSS.
- **`audio-tags`**: **Blood is 2.91× faster natively** (`0.245 ms` vs `0.712 ms`) and **Blood is 2.42× faster in WASM32** (-66% `Oz` gz), with `0 unsafe`, `caps: []`, -62% native ELF, and -26% Peak RSS.
- **`h3-hex`**: **Blood is 4.07× faster natively** (`0.178 ms` vs `0.724 ms`) and **Blood is 3.48× faster in WASM32** (-53% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -17% Peak RSS.
- **`imap-smtp-wire`**: **Blood is 1.55× faster natively** (`0.343 ms` vs `0.530 ms`) and **Blood is 1.41× faster in WASM32** (-52% `Oz` gz), with `0 unsafe`, `caps: []`, -47% native ELF, and -13% Peak RSS.
- **`thrift-wire`**: **Blood is 1.72× faster natively** (`0.255 ms` vs `0.439 ms`) and **Blood is 1.80× faster in WASM32** (-47% `Oz` gz), with `0 unsafe`, `caps: []`, -41% native ELF, and -2% Peak RSS.
- **`java-classfile`**: **Blood is 2.53× faster natively** (`0.286 ms` vs `0.723 ms`) and **Blood is 1.37× faster in WASM32** (-24% `Oz` gz), with `0 unsafe`, `caps: []`, -41% native ELF, and -23% Peak RSS.
- **`bzip2`**: **Blood is 1.22× faster natively** (`1.842 ms` vs `2.239 ms`) and **Blood is 1.27× faster in WASM32** (-76% `Oz` gz), with `0 unsafe`, `caps: []`, -54% native ELF, and -53% Peak RSS.
- **`python-ast`**: **Blood is 5.00× faster natively** (`0.970 ms` vs `4.851 ms`) and **Blood is 5.16× faster in WASM32** (-86% `Oz` gz), with `0 unsafe`, `caps: []`, -81% native ELF, and -41% Peak RSS.
- **`shapefile-dbf`**: **Blood is 1.86× faster natively** (`0.024 ms` vs `0.045 ms`) and **Blood is 1.74× faster in WASM32** (-59% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -10% Peak RSS.
- **`dicom-wire`**: **Blood is 2.85× faster natively** (`0.104 ms` vs `0.296 ms`) and **Blood is 2.71× faster in WASM32** (-94% `Oz` gz), with `0 unsafe`, `caps: []`, -83% native ELF, and -46% Peak RSS.
- **`ttf-opentype`**: **Blood is 1.00× faster natively** (`0.351 ms` vs `0.352 ms`) and **Blood is 1.05× faster in WASM32** (-56% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -12% Peak RSS.
- **`amqp-wire`**: **Blood is 1.44× faster natively** (`0.406 ms` vs `0.584 ms`) and **Blood is 1.64× faster in WASM32** (-52% `Oz` gz), with `0 unsafe`, `caps: []`, -45% native ELF, and -12% Peak RSS.
- **`mysql-wire`**: **Blood is 1.32× faster natively** (`0.141 ms` vs `0.186 ms`) and **Blood is 1.90× faster in WASM32** (-70% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -17% Peak RSS.
- **`bgp-mrt-wire`**: **Blood is 2.27× faster natively** (`0.158 ms` vs `0.359 ms`) and **Blood is 1.39× faster in WASM32** (-73% `Oz` gz), with `0 unsafe`, `caps: []`, -63% native ELF, and -18% Peak RSS.
- **`socks-proxy-wire`**: **Blood is 1.82× faster natively** (`0.172 ms` vs `0.312 ms`) and **Blood is 2.13× faster in WASM32** (+142% `Oz` gz), with `0 unsafe`, `caps: []`, -42% native ELF, and -13% Peak RSS.
- **`sourcemap`**: **Blood is 1.23× faster natively** (`0.404 ms` vs `0.497 ms`) and **Blood is 1.28× faster in WASM32** (-54% `Oz` gz), with `0 unsafe`, `caps: []`, -44% native ELF, and -9% Peak RSS.
- **`mp4-isobmff`**: **Blood is 2.98× faster natively** (`0.048 ms` vs `0.144 ms`) and **Blood is 2.75× faster in WASM32** (-42% `Oz` gz), with `0 unsafe`, `caps: []`, -45% native ELF, and -21% Peak RSS.
- **`cedar-policy`**: **Blood is 15.16× faster natively** (`0.347 ms` vs `5.253 ms`) and **Blood is 15.18× faster in WASM32** (-82% `Oz` gz), with `0 unsafe`, `caps: []`, -85% native ELF, and -61% Peak RSS.
- **`gltf-glb`**: **Blood is 1.51× faster natively** (`0.108 ms` vs `0.163 ms`) and **Blood is 1.64× faster in WASM32** (-39% `Oz` gz), with `0 unsafe`, `caps: []`, -18% native ELF, and +1% Peak RSS.
- **`rtp-rtcp`**: **Blood is 1.11× faster natively** (`0.038 ms` vs `0.042 ms`) and **Blood is 1.84× faster in WASM32** (-71% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -14% Peak RSS.
- **`kafka-wire`**: **Blood is 1.73× faster natively** (`0.234 ms` vs `0.405 ms`) and **Blood is 1.68× faster in WASM32** (-93% `Oz` gz), with `0 unsafe`, `caps: []`, -55% native ELF, and -28% Peak RSS.
- **`warc-archive`**: **Blood is 1.99× faster natively** (`0.276 ms` vs `0.550 ms`) and Blood runs **100% freestanding in WASM32** (`0.345 ms`, `6.4 KiB` `Oz` gz, `0` host imports), whereas `warc` 0.4.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -55% native ELF, and -14% Peak RSS.
- **`snmp-ber`**: **Blood is 1.35× faster natively** (`0.386 ms` vs `0.520 ms`) and **Blood is 1.39× faster in WASM32** (-34% `Oz` gz), with `0 unsafe`, `caps: []`, -43% native ELF, and -25% Peak RSS.
- **`ihex-srec`**: **Blood is 5.26× faster natively** (`0.192 ms` vs `1.010 ms`) and **Blood is 6.86× faster in WASM32** (-75% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -8% Peak RSS.
- **`stun-turn-wire`**: **Blood is 1.20× faster natively** (`0.250 ms` vs `0.300 ms`) and **Blood is 1.79× faster in WASM32** (-60% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -26% Peak RSS.
- **`can-dbc`**: **Blood is 13.12× faster natively** (`0.225 ms` vs `2.948 ms`) and **Blood is 14.62× faster in WASM32** (-44% `Oz` gz), with `0 unsafe`, `caps: []`, -57% native ELF, and -41% Peak RSS.
- **`dhcp-wire`**: **Blood is 3.26× faster natively** (`0.058 ms` vs `0.190 ms`) and **Blood is 6.09× faster in WASM32** (-80% `Oz` gz), with `0 unsafe`, `caps: []`, -59% native ELF, and -23% Peak RSS.
- **`coap-wire`**: **Blood is 2.20× faster natively** (`0.209 ms` vs `0.458 ms`) and **Blood is 3.27× faster in WASM32** (-73% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -15% Peak RSS.
- **`netflow-ipfix`**: **Blood is 4.77× faster natively** (`0.084 ms` vs `0.402 ms`) and **Blood is 6.01× faster in WASM32** (-76% `Oz` gz), with `0 unsafe`, `caps: []`, -59% native ELF, and -17% Peak RSS.
- **`smtlib2`**: **Blood is 7.72× faster natively** (`1.023 ms` vs `7.903 ms`) and Blood runs **100% freestanding in WASM32** (`1.172 ms`, `21.0 KiB` `Oz` gz, `0` host imports), whereas `smt2parser` 0.6.1 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -57% native ELF, and -38% Peak RSS.
- **`vcd-waveform`**: **Blood is 4.24× faster natively** (`0.208 ms` vs `0.882 ms`) and **Blood is 5.44× faster in WASM32** (-10% `Oz` gz), with `0 unsafe`, `caps: []`, -40% native ELF, and -11% Peak RSS.
- **`wasm-encoder`**: **Blood is 1.74× faster natively** (`0.347 ms` vs `0.605 ms`) and **Blood is 1.76× faster in WASM32** (-6% `Oz` gz), with `0 unsafe`, `caps: []`, +30% native ELF, and -9% Peak RSS.
- **`zvariant-dbus`**: **Blood is 4.67× faster natively** (`0.171 ms` vs `0.799 ms`) and **Blood is 5.49× faster in WASM32** (-88% `Oz` gz), with `0 unsafe`, `caps: []`, -73% native ELF, and -26% Peak RSS.
- **`bcp47-langtag`**: **Blood is 1.65× faster natively** (`0.425 ms` vs `0.702 ms`) and **Blood is 2.42× faster in WASM32** (-70% `Oz` gz), with `0 unsafe`, `caps: []`, -54% native ELF, and -30% Peak RSS.
- **`ar-cpio-archive`**: **Blood is 1.11× faster natively** (`0.177 ms` vs `0.196 ms`) and **Blood is 1.14× faster in WASM32** (-77% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -18% Peak RSS.
- **`ply-mesh`**: **Blood is 6.80× faster natively** (`0.122 ms` vs `0.827 ms`) and **Blood is 10.77× faster in WASM32** (-42% `Oz` gz), with `0 unsafe`, `caps: []`, -53% native ELF, and -12% Peak RSS.
- **`las-lidar`**: **Blood is 2.91× faster natively** (`0.083 ms` vs `0.240 ms`) and Blood runs **100% freestanding in WASM32** (`0.092 ms`, `3.6 KiB` `Oz` gz, `0` host imports), whereas `las` 0.11.3 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -60% native ELF, and -24% Peak RSS.
- **`ebml-mkv`**: **Blood is 1.19× faster natively** (`0.156 ms` vs `0.186 ms`) and **Blood is 1.38× faster in WASM32** (-76% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -10% Peak RSS.
- **`modbus-wire`**: **Blood is 2.16× faster natively** (`0.400 ms` vs `0.863 ms`) and **Blood is 2.17× faster in WASM32** (-51% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -14% Peak RSS.
- **`cfb-ole2`**: **Blood is 1.42× faster natively** (`0.152 ms` vs `0.216 ms`) and Blood runs **100% freestanding in WASM32** (`0.155 ms`, `7.3 KiB` `Oz` gz, `0` host imports), whereas `cfb` 0.17.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -57% native ELF, and -16% Peak RSS.
- **`safetensors`**: **Blood is 2.11× faster natively** (`0.051 ms` vs `0.107 ms`) and **Blood is 2.08× faster in WASM32** (-66% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -12% Peak RSS.
- **`ogg-container`**: **Blood is 1.83× faster natively** (`0.297 ms` vs `0.544 ms`) and **Blood is 1.85× faster in WASM32** (-47% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -18% Peak RSS.
- **`python-pickle`**: **Blood is 2.06× faster natively** (`0.768 ms` vs `1.585 ms`) and **Blood is 1.53× faster in WASM32** (-39% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -24% Peak RSS.
- **`npy-tensor`**: **Blood is 2.49× faster natively** (`0.042 ms` vs `0.105 ms`) and **Blood is 4.21× faster in WASM32** (-89% `Oz` gz), with `0 unsafe`, `caps: []`, -73% native ELF, and -44% Peak RSS.
- **`cab-archive`**: **Blood is 4.61× faster natively** (`0.645 ms` vs `2.968 ms`) and **Blood is 5.27× faster in WASM32** (-75% `Oz` gz), with `0 unsafe`, `caps: []`, -54% native ELF, and -21% Peak RSS.
- **`ktx2-dds`**: **Blood is 1.00× faster natively** (`0.185 ms` vs `0.186 ms`) and **Blood is 1.01× faster in WASM32** (-66% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -14% Peak RSS.
- **`pdb-debug`**: **Blood is 1.57× faster natively** (`0.130 ms` vs `0.204 ms`) and **Blood is 1.66× faster in WASM32** (-75% `Oz` gz), with `0 unsafe`, `caps: []`, -53% native ELF, and -27% Peak RSS.
- **`rpm-package`**: **Blood is 1.42× faster natively** (`0.129 ms` vs `0.184 ms`) and **Blood is 1.80× faster in WASM32** (-79% `Oz` gz), with `0 unsafe`, `caps: []`, -55% native ELF, and -16% Peak RSS.
- **`dxf-cad`**: **Blood is 3.41× faster natively** (`0.508 ms` vs `1.734 ms`) and Blood runs **100% freestanding in WASM32** (`0.764 ms`, `42.0 KiB` `Oz` gz, `0` host imports), whereas `dxf` 0.6.2 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -72% native ELF, and -56% Peak RSS.
- **`rtsp-wire`**: **Blood is 2.06× faster natively** (`0.194 ms` vs `0.400 ms`) and **Blood is 2.45× faster in WASM32** (-96% `Oz` gz), with `0 unsafe`, `caps: []`, -73% native ELF, and -22% Peak RSS.
- **`netlink-wire`**: **Blood is 1.02× faster natively** (`0.153 ms` vs `0.156 ms`) and **Blood is 1.28× faster in WASM32** (-85% `Oz` gz), with `0 unsafe`, `caps: []`, -53% native ELF, and -23% Peak RSS.
- **`ico-icns`**: **Blood is 1.27× faster natively** (`0.369 ms` vs `0.469 ms`) and **Blood is 1.25× faster in WASM32** (-87% `Oz` gz), with `0 unsafe`, `caps: []`, -61% native ELF, and -33% Peak RSS.
- **`exr-hdr`**: Rust leads **1.20×** natively (`0.669 ms` vs `0.558 ms`) and Rust leads **1.18×** in WASM32 (-88% `Oz` gz), with `0 unsafe`, `caps: []`, -78% native ELF, and -44% Peak RSS.
- **`mpeg2ts-wire`**: **Blood is 1.06× faster natively** (`0.148 ms` vs `0.157 ms`) and **Blood is 1.09× faster in WASM32** (-63% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -38% Peak RSS.
- **`radius-wire`**: **Blood is 2.22× faster natively** (`0.443 ms` vs `0.983 ms`) and Blood runs **100% freestanding in WASM32** (`0.477 ms`, `7.1 KiB` `Oz` gz, `0` host imports), whereas `radius` 0.4.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -57% native ELF, and -22% Peak RSS.
- **`x11rb-wire`**: **Blood is 1.23× faster natively** (`0.108 ms` vs `0.133 ms`) and **Blood is 1.37× faster in WASM32** (-73% `Oz` gz), with `0 unsafe`, `caps: []`, -54% native ELF, and -12% Peak RSS.
- **`psd-image`**: **Blood is 1.44× faster natively** (`0.878 ms` vs `1.266 ms`) and **Blood is 1.40× faster in WASM32** (-66% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -17% Peak RSS.
- **`dot-vox`**: **Blood is 1.68× faster natively** (`0.209 ms` vs `0.350 ms`) and **Blood is 10.77× faster in WASM32** (-72% `Oz` gz), with `0 unsafe`, `caps: []`, -53% native ELF, and -15% Peak RSS.
- **`tiled-tmx`**: **Blood is 1.38× faster natively** (`0.556 ms` vs `0.766 ms`) and **Blood is 1.13× faster in WASM32** (-51% `Oz` gz), with `0 unsafe`, `caps: []`, -47% native ELF, and -17% Peak RSS.
- **`gerber-pcb`**: **Blood is 7.15× faster natively** (`0.420 ms` vs `3.001 ms`) and Blood runs **100% freestanding in WASM32** (`0.576 ms`, `32.5 KiB` `Oz` gz, `0` host imports), whereas `gerber_parser` 0.5.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -88% native ELF, and -65% Peak RSS.
- **`ipp-print`**: **Blood is 3.19× faster natively** (`0.277 ms` vs `0.886 ms`) and **Blood is 3.37× faster in WASM32** (-85% `Oz` gz), with `0 unsafe`, `caps: []`, -54% native ELF, and -12% Peak RSS.
- **`fits-astro`**: **Blood is 2.33× faster natively** (`0.106 ms` vs `0.248 ms`) and **Blood is 3.09× faster in WASM32** (-60% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -24% Peak RSS.
- **`ntlm-wire`**: **Blood is 1.55× faster natively** (`0.716 ms` vs `1.106 ms`) and Blood runs **100% freestanding in WASM32** (`0.767 ms`, `8.1 KiB` `Oz` gz, `0` host imports), whereas `ntlmclient` 0.2.0 + `hmac` 0.12 + `md-5` 0.10 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -50% native ELF, and -14% Peak RSS.
- **`apple-plist`**: **Blood is 2.63× faster natively** (`0.367 ms` vs `0.962 ms`) and **Blood is 2.09× faster in WASM32** (-53% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -29% Peak RSS.
- **`hls-m3u8`**: **Blood is 3.83× faster natively** (`0.312 ms` vs `1.193 ms`) and **Blood is 3.58× faster in WASM32** (-34% `Oz` gz), with `0 unsafe`, `caps: []`, -33% native ELF, and -29% Peak RSS.
- **`fatfs-image`**: **Blood is 1.28× faster natively** (`0.100 ms` vs `0.128 ms`) and **Blood is 1.48× faster in WASM32** (-76% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -15% Peak RSS.
- **`ext4-image`**: **Blood is 4.72× faster natively** (`0.192 ms` vs `0.905 ms`) and **Blood is 4.84× faster in WASM32** (-74% `Oz` gz), with `0 unsafe`, `caps: []`, -56% native ELF, and -13% Peak RSS.
- **`squashfs`**: **Blood is 1.52× faster natively** (`0.488 ms` vs `0.741 ms`) and Blood runs **100% freestanding in WASM32** (`0.573 ms`, `35.9 KiB` `Oz` gz, `0` host imports), whereas `backhand` 0.25.5 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -38% native ELF, and -12% Peak RSS.
- **`vdf-keyvalues`**: **Blood is 17.69× faster natively** (`0.250 ms` vs `4.430 ms`) and **Blood is 23.26× faster in WASM32** (-79% `Oz` gz), with `0 unsafe`, `caps: []`, -58% native ELF, and -42% Peak RSS.
- **`win-evtx`**: Rust leads **1.86×** natively (`0.665 ms` vs `0.358 ms`) and Blood runs **100% freestanding in WASM32** (`0.975 ms`, `46.0 KiB` `Oz` gz, `0` host imports), whereas `evtx` 0.18.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -76% native ELF, and -35% Peak RSS.
- **`fbx-3d`**: **Blood is 5.82× faster natively** (`0.230 ms` vs `1.339 ms`) and **Blood is 7.73× faster in WASM32** (-26% `Oz` gz), with `0 unsafe`, `caps: []`, -42% native ELF, and -13% Peak RSS.
- **`mcap-robotics`**: Rust leads **1.11×** natively (`0.273 ms` vs `0.247 ms`) and **Blood is 1.30× faster in WASM32** (-84% `Oz` gz), with `0 unsafe`, `caps: []`, -61% native ELF, and -14% Peak RSS.
- **`win-lnk`**: **Blood is 2.70× faster natively** (`0.144 ms` vs `0.388 ms`) and **Blood is 3.09× faster in WASM32** (-95% `Oz` gz), with `0 unsafe`, `caps: []`, -69% native ELF, and -22% Peak RSS.
- **`dash-mpd`**: **Blood is 7.74× faster natively** (`0.349 ms` vs `2.699 ms`) and Blood runs **100% freestanding in WASM32** (`0.450 ms`, `54.4 KiB` `Oz` gz, `0` host imports), whereas `dash-mpd-core` 0.1.1 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -83% native ELF, and -48% Peak RSS.
- **`lzfse-lzss`**: Rust leads **1.02×** natively (`0.692 ms` vs `0.681 ms`) and **Blood is 1.03× faster in WASM32** (-34% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -21% Peak RSS.
- **`grib2-meteo`**: **Blood is 1.87× faster natively** (`0.166 ms` vs `0.309 ms`) and **Blood is 3.63× faster in WASM32** (-64% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -23% Peak RSS.
- **`netcdf-cdf`**: **Blood is 1.45× faster natively** (`0.061 ms` vs `0.088 ms`) and **Blood is 1.33× faster in WASM32** (-81% `Oz` gz), with `0 unsafe`, `caps: []`, -57% native ELF, and -26% Peak RSS.
- **`iso9660`**: **Blood is 1.03× faster natively** (`0.148 ms` vs `0.152 ms`) and **Blood is 1.05× faster in WASM32** (-72% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -12% Peak RSS.
- **`srt-wire`**: **Blood is 1.09× faster natively** (`0.185 ms` vs `0.202 ms`) and Blood runs **100% freestanding in WASM32** (`0.187 ms`, `4.5 KiB` `Oz` gz, `0` host imports), whereas `srt-protocol` 0.5.1 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -58% native ELF, and -13% Peak RSS.
- **`shell-words`**: **Blood is 1.77× faster natively** (`0.648 ms` vs `1.148 ms`) and **Blood is 1.78× faster in WASM32** (-44% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -18% Peak RSS.
- **`spirv-wire`**: **Blood is 21.44× faster natively** (`0.060 ms` vs `1.281 ms`) and **Blood is 32.33× faster in WASM32** (-97% `Oz` gz), with `0 unsafe`, `caps: []`, -78% native ELF, and -31% Peak RSS.
- **`wayland-wire`**: **Blood is 2.19× faster natively** (`0.266 ms` vs `0.583 ms`) and **Blood is 1.86× faster in WASM32** (-47% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -21% Peak RSS.
- **`glsl-ast`**: **Blood is 11.79× faster natively** (`8.938 ms` vs `105.407 ms`) and **Blood is 15.30× faster in WASM32** (-38% `Oz` gz), with `0 unsafe`, `caps: []`, -43% native ELF, and -22% Peak RSS.
- **`orc-columnar`**: **Blood is 1.46× faster natively** (`0.729 ms` vs `1.065 ms`) and **Blood is 1.91× faster in WASM32** (-98% `Oz` gz), with `0 unsafe`, `caps: []`, -98% native ELF, and -67% Peak RSS.
- **`makefile-ninja`**: **Blood is 10.35× faster natively** (`0.636 ms` vs `6.581 ms`) and **Blood is 12.72× faster in WASM32** (-89% `Oz` gz), with `0 unsafe`, `caps: []`, -74% native ELF, and -61% Peak RSS.
- **`rdap-wire`**: **Blood is 4.60× faster natively** (`0.329 ms` vs `1.511 ms`) and **Blood is 2.71× faster in WASM32** (-72% `Oz` gz), with `0 unsafe`, `caps: []`, -60% native ELF, and -22% Peak RSS.
- **`vobsub-pgs`**: **Blood is 1.36× faster natively** (`2.240 ms` vs `3.055 ms`) and **Blood is 1.33× faster in WASM32** (-81% `Oz` gz), with `0 unsafe`, `caps: []`, -69% native ELF, and -22% Peak RSS.
- **`cql-wire`**: **Blood is 1.00× faster natively** (`0.172 ms` vs `0.173 ms`) and **Blood is 1.45× faster in WASM32** (-77% `Oz` gz), with `0 unsafe`, `caps: []`, -59% native ELF, and -23% Peak RSS.
- **`proxy-protocol`**: **Blood is 1.17× faster natively** (`0.205 ms` vs `0.240 ms`) and **Blood is 1.52× faster in WASM32** (-37% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -16% Peak RSS.
- **`sevenz-archive`**: Rust leads **1.32×** natively (`4.866 ms` vs `3.683 ms`) and Blood runs **100% freestanding in WASM32** (`5.357 ms`, `30.5 KiB` `Oz` gz, `0` host imports), whereas `sevenz-rust2` 0.30.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -62% native ELF, and -29% Peak RSS.
- **`ptp-ieee1588`**: Rust leads **1.02×** natively (`0.072 ms` vs `0.071 ms`) and **Blood is 1.45× faster in WASM32** (-61% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -12% Peak RSS.
- **`pmtiles`**: **Blood is 1.07× faster natively** (`0.765 ms` vs `0.815 ms`) and **Blood is 1.02× faster in WASM32** (-67% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -14% Peak RSS.
- **`osmpbf`**: **Blood is 1.29× faster natively** (`0.701 ms` vs `0.903 ms`) and **Blood is 1.70× faster in WASM32** (-63% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -20% Peak RSS.
- **`rtmp-wire`**: **Blood is 1.25× faster natively** (`0.182 ms` vs `0.227 ms`) and **Blood is 1.35× faster in WASM32** (-44% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -23% Peak RSS.
- **`swf-flash`**: **Blood is 3.26× faster natively** (`0.334 ms` vs `1.091 ms`) and **Blood is 2.21× faster in WASM32** (-75% `Oz` gz), with `0 unsafe`, `caps: []`, -54% native ELF, and -57% Peak RSS.
- **`gpt-mbr`**: **Blood is 11.83× faster natively** (`0.016 ms` vs `0.190 ms`) and **Blood is 3.08× faster in WASM32** (-23% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -14% Peak RSS.
- **`ntp-wire`**: Rust leads **1.01×** natively (`0.098 ms` vs `0.097 ms`) and **Blood is 1.05× faster in WASM32** (-69% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -6% Peak RSS.
- **`aseprite`**: **Blood is 1.48× faster natively** (`4.210 ms` vs `6.246 ms`) and **Blood is 1.77× faster in WASM32** (-13% `Oz` gz), with `0 unsafe`, `caps: []`, -38% native ELF, and -11% Peak RSS.
- **`matlab-mat`**: **Blood is 2.21× faster natively** (`0.054 ms` vs `0.120 ms`) and **Blood is 4.02× faster in WASM32** (-83% `Oz` gz), with `0 unsafe`, `caps: []`, -56% native ELF, and -24% Peak RSS.
- **`soundfont-sf2`**: **Blood is 1.27× faster natively** (`0.094 ms` vs `0.120 ms`) and **Blood is 1.29× faster in WASM32** (-72% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -16% Peak RSS.
- **`beancount`**: **Blood is 5.92× faster natively** (`0.389 ms` vs `2.301 ms`) and **Blood is 6.24× faster in WASM32** (-67% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -56% Peak RSS.
- **`android-dex`**: **Blood is 2.52× faster natively** (`0.147 ms` vs `0.372 ms`) and **Blood is 2.76× faster in WASM32** (-82% `Oz` gz), with `0 unsafe`, `caps: []`, -55% native ELF, and -22% Peak RSS.
- **`xdr-rpc`**: **Blood is 3.26× faster natively** (`0.074 ms` vs `0.241 ms`) and **Blood is 4.07× faster in WASM32** (-78% `Oz` gz), with `0 unsafe`, `caps: []`, -70% native ELF, and -22% Peak RSS.
- **`kerberos-wire`**: **Blood is 4.14× faster natively** (`0.232 ms` vs `0.962 ms`) and **Blood is 4.84× faster in WASM32** (-77% `Oz` gz), with `0 unsafe`, `caps: []`, -56% native ELF, and -19% Peak RSS.
- **`editorconfig`**: **Blood is 43.94× faster natively** (`1.114 ms` vs `48.966 ms`) and **Blood is 30.32× faster in WASM32** (-72% `Oz` gz), with `0 unsafe`, `caps: []`, -54% native ELF, and -34% Peak RSS.
- **`erlang-etf`**: **Blood is 6.97× faster natively** (`0.150 ms` vs `1.047 ms`) and **Blood is 6.39× faster in WASM32** (-50% `Oz` gz), with `0 unsafe`, `caps: []`, -54% native ELF, and -17% Peak RSS.
- **`mobi-ebook`**: **Blood is 1.44× faster natively** (`0.621 ms` vs `0.895 ms`) and **Blood is 1.45× faster in WASM32** (-63% `Oz` gz), with `0 unsafe`, `caps: []`, -55% native ELF, and -40% Peak RSS.
- **`ntfs-image`**: **Blood is 1.09× faster natively** (`0.128 ms` vs `0.140 ms`) and **Blood is 1.22× faster in WASM32** (-73% `Oz` gz), with `0 unsafe`, `caps: []`, -57% native ELF, and -16% Peak RSS.
- **`rtf-doc`**: **Blood is 2.48× faster natively** (`0.508 ms` vs `1.260 ms`) and **Blood is 2.64× faster in WASM32** (-50% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -11% Peak RSS.
- **`ssh-config`**: **Blood is 11.79× faster natively** (`2.123 ms` vs `25.023 ms`) and Blood runs **100% freestanding in WASM32** (`3.077 ms`, `32.9 KiB` `Oz` gz, `0` host imports), whereas `ssh2-config` 0.10.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -53% native ELF, and -30% Peak RSS.
- **`lha-archive`**: **Blood is 2.33× faster natively** (`1.246 ms` vs `2.899 ms`) and **Blood is 2.86× faster in WASM32** (-21% `Oz` gz), with `0 unsafe`, `caps: []`, -43% native ELF, and -22% Peak RSS.
- **`mp3-audio`**: **Blood is 1.59× faster natively** (`10.135 ms` vs `16.081 ms`) and **Blood is 1.56× faster in WASM32** (-30% `Oz` gz), with `0 unsafe`, `caps: []`, -35% native ELF, and -35% Peak RSS.
- **`3mf-cad`**: **Blood is 5.77× faster natively** (`0.912 ms` vs `5.263 ms`) and Blood runs **100% freestanding in WASM32** (`1.409 ms`, `82.4 KiB` `Oz` gz, `0` host imports), whereas `threemf` 0.8.2 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -54% native ELF, and +35% Peak RSS.
- **`bvh-mocap`**: **Blood is 2.42× faster natively** (`0.495 ms` vs `1.197 ms`) and **Blood is 1.64× faster in WASM32** (-88% `Oz` gz), with `0 unsafe`, `caps: []`, -56% native ELF, and -24% Peak RSS.
- **`diameter-wire`**: **Blood is 4.30× faster natively** (`0.110 ms` vs `0.474 ms`) and Blood runs **100% freestanding in WASM32** (`0.138 ms`, `6.4 KiB` `Oz` gz, `0` host imports), whereas `diameter` 0.7.1 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -73% native ELF, and -25% Peak RSS.
- **`vpk-wad`**: Rust leads **1.01×** natively (`0.199 ms` vs `0.197 ms`) and **Blood is 1.04× faster in WASM32** (-7% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -3% Peak RSS.
- **`java-properties`**: **Blood is 21.30× faster natively** (`0.261 ms` vs `5.557 ms`) and **Blood is 19.96× faster in WASM32** (-98% `Oz` gz), with `0 unsafe`, `caps: []`, -91% native ELF, and -50% Peak RSS.
- **`gettext-po-mo`**: **Blood is 6.59× faster natively** (`0.288 ms` vs `1.898 ms`) and **Blood is 9.11× faster in WASM32** (-70% `Oz` gz), with `0 unsafe`, `caps: []`, -55% native ELF, and -42% Peak RSS.
- **`cyclonedx-sbom`**: **Blood is 3.03× faster natively** (`0.619 ms` vs `1.876 ms`) and **Blood is 3.15× faster in WASM32** (-90% `Oz` gz), with `0 unsafe`, `caps: []`, -92% native ELF, and -57% Peak RSS.
- **`sarif-report`**: **Blood is 3.56× faster natively** (`0.367 ms` vs `1.309 ms`) and **Blood is 1.58× faster in WASM32** (-74% `Oz` gz), with `0 unsafe`, `caps: []`, -72% native ELF, and -63% Peak RSS.
- **`msi-installer`**: **Blood is 1.57× faster natively** (`0.296 ms` vs `0.464 ms`) and Blood runs **100% freestanding in WASM32** (`0.430 ms`, `16.5 KiB` `Oz` gz, `0` host imports), whereas `msi` 0.11.1 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -71% native ELF, and -36% Peak RSS.
- **`docx-ooxml`**: **Blood is 5.02× faster natively** (`0.886 ms` vs `4.445 ms`) and **Blood is 5.39× faster in WASM32** (-76% `Oz` gz), with `0 unsafe`, `caps: []`, -72% native ELF, and -53% Peak RSS.
- **`git-conventional`**: **Blood is 2.25× faster natively** (`0.318 ms` vs `0.714 ms`) and **Blood is 2.72× faster in WASM32** (-69% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -15% Peak RSS.
- **`har-archive`**: **Blood is 4.15× faster natively** (`0.443 ms` vs `1.840 ms`) and **Blood is 3.53× faster in WASM32** (-42% `Oz` gz), with `0 unsafe`, `caps: []`, -60% native ELF, and -80% Peak RSS.
- **`fstab-table`**: **Blood is 6.89× faster natively** (`0.387 ms` vs `2.669 ms`) and **Blood is 4.95× faster in WASM32** (-53% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -57% Peak RSS.
- **`codeowners`**: **Blood is 20.86× faster natively** (`0.499 ms` vs `10.414 ms`) and **Blood is 28.81× faster in WASM32** (-96% `Oz` gz), with `0 unsafe`, `caps: []`, -83% native ELF, and -45% Peak RSS.
- **`ods-spreadsheet`**: **Blood is 2.73× faster natively** (`0.980 ms` vs `2.677 ms`) and **Blood is 2.27× faster in WASM32** (-74% `Oz` gz), with `0 unsafe`, `caps: []`, -71% native ELF, and -21% Peak RSS.
- **`opml-outline`**: **Blood is 2.93× faster natively** (`0.325 ms` vs `0.953 ms`) and **Blood is 2.73× faster in WASM32** (-52% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -41% Peak RSS.
- **`nifti-neuro`**: **Blood is 3.29× faster natively** (`0.056 ms` vs `0.184 ms`) and **Blood is 1.11× faster in WASM32** (-73% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -31% Peak RSS.
- **`bacnet-wire`**: **Blood is 1.72× faster natively** (`0.282 ms` vs `0.485 ms`) and **Blood is 1.75× faster in WASM32** (-74% `Oz` gz), with `0 unsafe`, `caps: []`, -53% native ELF, and -21% Peak RSS.
- **`android-abxml`**: **Blood is 1.76× faster natively** (`0.678 ms` vs `1.195 ms`) and **Blood is 1.77× faster in WASM32** (-63% `Oz` gz), with `0 unsafe`, `caps: []`, -70% native ELF, and -34% Peak RSS.
- **`sgf-go`**: **Blood is 9.91× faster natively** (`0.456 ms` vs `4.514 ms`) and **Blood is 11.35× faster in WASM32** (-35% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -86% Peak RSS.
- **`fastcgi-wire`**: **Blood is 1.31× faster natively** (`0.239 ms` vs `0.313 ms`) and **Blood is 1.65× faster in WASM32** (-71% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -22% Peak RSS.
- **`nginx-config`**: **Blood is 17.61× faster natively** (`0.255 ms` vs `4.493 ms`) and **Blood is 15.99× faster in WASM32** (-90% `Oz` gz), with `0 unsafe`, `caps: []`, -77% native ELF, and -58% Peak RSS.
- **`magic-infer`**: **Blood is 3.00× faster natively** (`0.085 ms` vs `0.257 ms`) and **Blood is 3.43× faster in WASM32** (-10% `Oz` gz), with `0 unsafe`, `caps: []`, -47% native ELF, and -19% Peak RSS.
- **`resolv-conf`**: **Blood is 2.53× faster natively** (`0.179 ms` vs `0.452 ms`) and **Blood is 2.33× faster in WASM32** (-33% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -17% Peak RSS.
- **`cobs-framing`**: **Blood is 1.29× faster natively** (`0.920 ms` vs `1.187 ms`) and **Blood is 1.38× faster in WASM32** (-56% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -21% Peak RSS.
- **`public-suffix`**: **Blood is 1.71× faster natively** (`0.786 ms` vs `1.342 ms`) and **Blood is 1.82× faster in WASM32** (-69% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -31% Peak RSS.
- **`oci-spec`**: **Blood is 1.20× faster natively** (`0.542 ms` vs `0.649 ms`) and **Blood is 1.71× faster in WASM32** (-94% `Oz` gz), with `0 unsafe`, `caps: []`, -88% native ELF, and -38% Peak RSS.
- **`git-mailmap`**: **Blood is 1.89× faster natively** (`0.430 ms` vs `0.812 ms`) and **Blood is 2.15× faster in WASM32** (-82% `Oz` gz), with `0 unsafe`, `caps: []`, -61% native ELF, and -14% Peak RSS.
- **`proguard-map`**: **Blood is 2.96× faster natively** (`0.688 ms` vs `2.037 ms`) and **Blood is 3.06× faster in WASM32** (-36% `Oz` gz), with `0 unsafe`, `caps: []`, -20% native ELF, and -37% Peak RSS.
- **`grok-patterns`**: Rust leads **2.02×** natively (`5.015 ms` vs `2.485 ms`) and Rust leads **2.52×** in WASM32 (-52% `Oz` gz), with `0 unsafe`, `caps: []`, -56% native ELF, and -34% Peak RSS.
- **`devicetree-fdt`**: **Blood is 1.30× faster natively** (`0.420 ms` vs `0.547 ms`) and **Blood is 1.53× faster in WASM32** (-44% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -10% Peak RSS.
- **`smbios-dmi`**: **Blood is 4.16× faster natively** (`0.170 ms` vs `0.706 ms`) and **Blood is 4.43× faster in WASM32** (-73% `Oz` gz), with `0 unsafe`, `caps: []`, -41% native ELF, and -15% Peak RSS.
- **`netrc-auth`**: **Blood is 5.67× faster natively** (`0.201 ms` vs `1.142 ms`) and **Blood is 5.83× faster in WASM32** (-28% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -16% Peak RSS.
- **`mavlink-wire`**: **Blood is 1.43× faster natively** (`0.268 ms` vs `0.383 ms`) and **Blood is 1.34× faster in WASM32** (-90% `Oz` gz), with `0 unsafe`, `caps: []`, -60% native ELF, and -23% Peak RSS.
- **`logfmt-kv`**: **Blood is 4.82× faster natively** (`0.270 ms` vs `1.304 ms`) and **Blood is 4.30× faster in WASM32** (-9% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -18% Peak RSS.
- **`deb822-dpkg`**: **Blood is 6.88× faster natively** (`0.282 ms` vs `1.943 ms`) and **Blood is 10.08× faster in WASM32** (-97% `Oz` gz), with `0 unsafe`, `caps: []`, -90% native ELF, and -60% Peak RSS.
- **`ublox-ubx`**: **Blood is 1.28× faster natively** (`0.124 ms` vs `0.159 ms`) and **Blood is 1.43× faster in WASM32** (-65% `Oz` gz), with `0 unsafe`, `caps: []`, -55% native ELF, and -17% Peak RSS.
- **`edid-display`**: **Blood is 2.44× faster natively** (`0.083 ms` vs `0.204 ms`) and Blood runs **100% freestanding in WASM32** (`0.094 ms`, `3.6 KiB` `Oz` gz, `0` host imports), whereas `edid` 0.3.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -53% native ELF, and -17% Peak RSS.
- **`someip-wire`**: **Blood is 1.09× faster natively** (`0.193 ms` vs `0.210 ms`) and **Blood is 1.26× faster in WASM32** (-60% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -13% Peak RSS.
- **`fb2-ebook`**: **Blood is 5.08× faster natively** (`0.331 ms` vs `1.679 ms`) and Blood runs **100% freestanding in WASM32** (`0.464 ms`, `22.4 KiB` `Oz` gz, `0` host imports), whereas `fb2` 0.4.4 + `quick-xml` 0.30 + `chrono` 0.4 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -74% native ELF, and -26% Peak RSS.
- **`alpm-pkg`**: **Blood is 25.57× faster natively** (`0.266 ms` vs `6.792 ms`) and **Blood is 37.69× faster in WASM32** (-95% `Oz` gz), with `0 unsafe`, `caps: []`, -86% native ELF, and -43% Peak RSS.
- **`mt940-swift`**: **Blood is 23.00× faster natively** (`0.506 ms` vs `11.627 ms`) and Blood runs **100% freestanding in WASM32** (`0.717 ms`, `12.5 KiB` `Oz` gz, `0` host imports), whereas `mt940` 1.1.1 + `chrono` 0.4 + `rust_decimal` 1.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -65% native ELF, and -52% Peak RSS.
- **`musicxml`**: **Blood is 5.23× faster natively** (`0.345 ms` vs `1.802 ms`) and **Blood is 4.67× faster in WASM32** (-92% `Oz` gz), with `0 unsafe`, `caps: []`, -89% native ELF, and -84% Peak RSS.
- **`ipnet-cidr`**: **Blood is 1.78× faster natively** (`0.599 ms` vs `1.068 ms`) and **Blood is 2.00× faster in WASM32** (-16% `Oz` gz), with `0 unsafe`, `caps: []`, -37% native ELF, and -11% Peak RSS.
- **`humantime`**: **Blood is 2.79× faster natively** (`0.300 ms` vs `0.838 ms`) and **Blood is 4.01× faster in WASM32** (-65% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -13% Peak RSS.
- **`borsh-codec`**: **Blood is 1.55× faster natively** (`0.335 ms` vs `0.520 ms`) and **Blood is 2.18× faster in WASM32** (-51% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -16% Peak RSS.
- **`http-range`**: **Blood is 1.89× faster natively** (`0.212 ms` vs `0.401 ms`) and **Blood is 1.15× faster in WASM32** (-50% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -15% Peak RSS.
- **`bytesize`**: **Blood is 3.74× faster natively** (`0.779 ms` vs `2.910 ms`) and **Blood is 5.29× faster in WASM32** (-84% `Oz` gz), with `0 unsafe`, `caps: []`, -55% native ELF, and -10% Peak RSS.
- **`scale-codec`**: **Blood is 1.59× faster natively** (`0.326 ms` vs `0.516 ms`) and **Blood is 3.22× faster in WASM32** (-36% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -14% Peak RSS.
- **`eth-rlp`**: Rust leads **1.03×** natively (`0.544 ms` vs `0.528 ms`) and **Blood is 1.34× faster in WASM32** (-53% `Oz` gz), with `0 unsafe`, `caps: []`, -38% native ELF, and -13% Peak RSS.
- **`bip39-mnemonic`**: **Blood is 1.66× faster natively** (`5.492 ms` vs `9.120 ms`) and **Blood is 2.68× faster in WASM32** (-34% `Oz` gz), with `0 unsafe`, `caps: []`, -54% native ELF, and -26% Peak RSS.
- **`woothee-ua`**: **Blood is 5.41× faster natively** (`0.329 ms` vs `1.778 ms`) and **Blood is 11.99× faster in WASM32** (-93% `Oz` gz), with `0 unsafe`, `caps: []`, -89% native ELF, and -61% Peak RSS.
- **`http-cache-policy`**: **Blood is 5.84× faster natively** (`0.214 ms` vs `1.247 ms`) and **Blood is 5.78× faster in WASM32** (-66% `Oz` gz), with `0 unsafe`, `caps: []`, -47% native ELF, and -12% Peak RSS.
- **`heck-case`**: **Blood is 3.31× faster natively** (`6.218 ms` vs `20.564 ms`) and **Blood is 5.44× faster in WASM32** (-46% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and 0% Peak RSS.
- **`email-address`**: **Blood is 3.10× faster natively** (`0.779 ms` vs `2.418 ms`) and **Blood is 3.97× faster in WASM32** (-61% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -14% Peak RSS.
- **`data-url`**: **Blood is 2.15× faster natively** (`0.191 ms` vs `0.411 ms`) and **Blood is 2.36× faster in WASM32** (-38% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -22% Peak RSS.
- **`deunicode`**: **Blood is 1.79× faster natively** (`0.478 ms` vs `0.858 ms`) and **Blood is 2.57× faster in WASM32** (-2% `Oz` gz), with `0 unsafe`, `caps: []`, -38% native ELF, and -10% Peak RSS.
- **`snowball-stemmer`**: Rust leads **1.05×** natively (`3.911 ms` vs `3.722 ms`) and Rust leads **1.08×** in WASM32 (-35% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -14% Peak RSS.
- **`cvss-score`**: **Blood is 10.25× faster natively** (`0.700 ms` vs `7.177 ms`) and **Blood is 13.81× faster in WASM32** (-57% `Oz` gz), with `0 unsafe`, `caps: []`, -53% native ELF, and -33% Peak RSS.
- **`whatlang`**: **Blood is 6.60× faster natively** (`5.319 ms` vs `35.084 ms`) and **Blood is 8.32× faster in WASM32** (-13% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -17% Peak RSS.
- **`ssri-integrity`**: **Blood is 1.28× faster natively** (`0.887 ms` vs `1.135 ms`) and **Blood is 1.80× faster in WASM32** (-36% `Oz` gz), with `0 unsafe`, `caps: []`, -30% native ELF, and -25% Peak RSS.
- **`eui48-mac`**: **Blood is 369.28× faster natively** (`0.024 ms` vs `8.976 ms`) and **Blood is 517.08× faster in WASM32** (-99% `Oz` gz), with `0 unsafe`, `caps: []`, -91% native ELF, and -50% Peak RSS.
- **`osc-wire`**: **Blood is 3.38× faster natively** (`0.394 ms` vs `1.334 ms`) and **Blood is 3.92× faster in WASM32** (-37% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -14% Peak RSS.
- **`sqids`**: **Blood is 3.56× faster natively** (`10.293 ms` vs `36.674 ms`) and **Blood is 8.09× faster in WASM32** (-82% `Oz` gz), with `0 unsafe`, `caps: []`, -57% native ELF, and -12% Peak RSS.
- **`eth-ssz`**: **Blood is 5.22× faster natively** (`1.081 ms` vs `5.641 ms`) and **Blood is 2.11× faster in WASM32** (-62% `Oz` gz), with `0 unsafe`, `caps: []`, -47% native ELF, and -15% Peak RSS.
- **`garmin-fit`**: **Blood is 12.83× faster natively** (`0.859 ms` vs `11.022 ms`) and Blood runs **100% freestanding in WASM32** (`1.086 ms`, `9.6 KiB` `Oz` gz, `0` host imports), whereas `fitparser` 0.12.0 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -91% native ELF, and -90% Peak RSS.
- **`zxcvbn`**: **Blood is 5.24× faster natively** (`6.191 ms` vs `32.421 ms`) and Blood runs **100% freestanding in WASM32** (`9.436 ms`, `552.9 KiB` `Oz` gz, `0` host imports), whereas `zxcvbn` 3.1.2 fails freestanding `wasm32-unknown-unknown`, with `0 unsafe`, `caps: []`, -60% native ELF, and -74% Peak RSS.
- **`eth-abi`**: **Blood is 2.27× faster natively** (`0.282 ms` vs `0.640 ms`) and **Blood is 2.55× faster in WASM32** (-42% `Oz` gz), with `0 unsafe`, `caps: []`, -44% native ELF, and -16% Peak RSS.
- **`content-disposition`**: **Blood is 3.21× faster natively** (`0.404 ms` vs `1.296 ms`) and **Blood is 4.62× faster in WASM32** (-94% `Oz` gz), with `0 unsafe`, `caps: []`, -70% native ELF, and -24% Peak RSS.
- **`bip32-hd`**: **Blood is 3.64× faster natively** (`1.073 ms` vs `3.907 ms`) and **Blood is 3.44× faster in WASM32** (-16% `Oz` gz), with `0 unsafe`, `caps: []`, -39% native ELF, and -9% Peak RSS.
- **`git-url-parse`**: **Blood is 11.71× faster natively** (`0.070 ms` vs `0.823 ms`) and **Blood is 14.74× faster in WASM32** (-94% `Oz` gz), with `0 unsafe`, `caps: []`, -71% native ELF, and -24% Peak RSS.
- **`cookie`**: **Blood is 2.18× faster natively** (`0.421 ms` vs `0.918 ms`) and **Blood is 2.06× faster in WASM32** (-31% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -2% Peak RSS.
- **`mediatype`**: **Blood is 2.40× faster natively** (`1.064 ms` vs `2.554 ms`) and **Blood is 2.77× faster in WASM32** (-59% `Oz` gz), with `0 unsafe`, `caps: []`, -45% native ELF, and -21% Peak RSS.
- **`pem-rfc7468`**: **Blood is 3.03× faster natively** (`0.580 ms` vs `1.756 ms`) and **Blood is 2.99× faster in WASM32** (-39% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -20% Peak RSS.
- **`asn1-der`**: **Blood is 1.65× faster natively** (`0.463 ms` vs `0.764 ms`) and **Blood is 2.45× faster in WASM32** (-60% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -19% Peak RSS.
- **`strsim`**: **Blood is 3.33× faster natively** (`6.312 ms` vs `20.997 ms`) and **Blood is 3.58× faster in WASM32** (+66% `Oz` gz), with `0 unsafe`, `caps: []`, -34% native ELF, and -27% Peak RSS.
- **`glob-match`**: **Blood is 2.04× faster natively** (`0.649 ms` vs `1.325 ms`) and **Blood is 2.12× faster in WASM32** (-22% `Oz` gz), with `0 unsafe`, `caps: []`, -43% native ELF, and -17% Peak RSS.
- **`unicode-bidi`**: **Blood is 2.52× faster natively** (`0.443 ms` vs `1.116 ms`) and **Blood is 2.60× faster in WASM32** (-53% `Oz` gz), with `0 unsafe`, `caps: []`, -42% native ELF, and -14% Peak RSS.
- **`aho-corasick`**: **Blood is 1.35× faster natively** (`0.835 ms` vs `1.127 ms`) and **Blood is 1.57× faster in WASM32** (-58% `Oz` gz), with `0 unsafe`, `caps: []`, -63% native ELF, and -13% Peak RSS.
- **`x509-parser`**: **Blood is 1.89× faster natively** (`0.441 ms` vs `0.834 ms`) and **Blood is 2.13× faster in WASM32** (-73% `Oz` gz), with `0 unsafe`, `caps: []`, -59% native ELF, and -24% Peak RSS.
- **`cid-multihash`**: **Blood is 1.75× faster natively** (`0.465 ms` vs `0.813 ms`) and **Blood is 1.82× faster in WASM32** (-58% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -16% Peak RSS.
- **`crc-catalog`**: **Blood is 7.76× faster natively** (`0.416 ms` vs `3.223 ms`) and **Blood is 4.85× faster in WASM32** (+977% `Oz` gz), with `0 unsafe`, `caps: []`, +28% native ELF, and -4% Peak RSS.
- **`data-encoding`**: **Blood is 1.24× faster natively** (`0.494 ms` vs `0.615 ms`) and **Blood is 1.38× faster in WASM32** (-5% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -24% Peak RSS.
- **`weezl-lzw`**: **Blood is 1.52× faster natively** (`2.648 ms` vs `4.021 ms`) and **Blood is 1.51× faster in WASM32** (-45% `Oz` gz), with `0 unsafe`, `caps: []`, -43% native ELF, and -17% Peak RSS.
- **`scrypt`**: **Blood is 1.02× faster natively** (`6.398 ms` vs `6.516 ms`) and **Blood is 1.01× faster in WASM32** (-18% `Oz` gz), with `0 unsafe`, `caps: []`, -41% native ELF, and -28% Peak RSS.
- **`bcrypt`**: **Blood is 1.18× faster natively** (`16.450 ms` vs `19.349 ms`) and **Blood is 1.14× faster in WASM32** (-60% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -14% Peak RSS.
- **`shellexpand`**: **Blood is 1.51× faster natively** (`0.847 ms` vs `1.283 ms`) and **Blood is 1.56× faster in WASM32** (-50% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -17% Peak RSS.
- **`mime-guess`**: **Blood is 2.32× faster natively** (`0.418 ms` vs `0.970 ms`) and **Blood is 2.33× faster in WASM32** (-36% `Oz` gz), with `0 unsafe`, `caps: []`, -61% native ELF, and -21% Peak RSS.
- **`urlpattern`**: **Blood is 12.47× faster natively** (`0.597 ms` vs `7.448 ms`) and **Blood is 6.57× faster in WASM32** (-85% `Oz` gz), with `0 unsafe`, `caps: []`, -84% native ELF, and -73% Peak RSS.
- **`ryu`**: **Blood is 1.05× faster natively** (`0.651 ms` vs `0.686 ms`) and **Blood is 1.20× faster in WASM32** (-21% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -6% Peak RSS.
- **`fast-float`**: Rust leads **1.01×** natively (`1.721 ms` vs `1.702 ms`) and Rust leads **1.02×** in WASM32 (-26% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -16% Peak RSS.
- **`num-bigint`**: **Blood is 1.39× faster natively** (`0.715 ms` vs `0.996 ms`) and **Blood is 1.55× faster in WASM32** (+6% `Oz` gz), with `0 unsafe`, `caps: []`, -45% native ELF, and -9% Peak RSS.
- **`form-urlencoded`**: **Blood is 1.90× faster natively** (`1.112 ms` vs `2.114 ms`) and **Blood is 2.17× faster in WASM32** (-12% `Oz` gz), with `0 unsafe`, `caps: []`, -47% native ELF, and -17% Peak RSS.
- **`xxhash`**: Rust leads **1.06×** natively (`0.561 ms` vs `0.528 ms`) and **Blood is 1.01× faster in WASM32** (-51% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -9% Peak RSS.
- **`html-escape`**: **Blood is 1.33× faster natively** (`0.500 ms` vs `0.663 ms`) and **Blood is 1.20× faster in WASM32** (+9% `Oz` gz), with `0 unsafe`, `caps: []`, -57% native ELF, and -24% Peak RSS.
- **`node-semver`**: **Blood is 1.57× faster natively** (`0.815 ms` vs `1.281 ms`) and **Blood is 1.39× faster in WASM32** (-22% `Oz` gz), with `0 unsafe`, `caps: []`, -42% native ELF, and -18% Peak RSS.
- **`serde-qs`**: **Blood is 1.56× faster natively** (`0.845 ms` vs `1.318 ms`) and **Blood is 1.52× faster in WASM32** (-54% `Oz` gz), with `0 unsafe`, `caps: []`, -56% native ELF, and -36% Peak RSS.
- **`pkcs8-spki`**: **Blood is 2.15× faster natively** (`0.270 ms` vs `0.579 ms`) and **Blood is 2.76× faster in WASM32** (-66% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -20% Peak RSS.
- **`mustache`**: **Blood is 2.29× faster natively** (`0.295 ms` vs `0.674 ms`) and **Blood is 1.88× faster in WASM32** (+37% `Oz` gz), with `0 unsafe`, `caps: []`, -25% native ELF, and -18% Peak RSS.
- **`miniz-oxide`**: **Blood is 1.03× faster natively** (`0.376 ms` vs `0.386 ms`) and **Blood is 1.19× faster in WASM32** (-36% `Oz` gz), with `0 unsafe`, `caps: []`, -39% native ELF, and -40% Peak RSS.
- **`dotenvy`**: **Blood is 4.88× faster natively** (`0.205 ms` vs `1.002 ms`) and **Blood is 4.93× faster in WASM32** (-20% `Oz` gz), with `0 unsafe`, `caps: []`, -45% native ELF, and -13% Peak RSS.
- **`aws-sigv4`**: **Blood is 1.74× faster natively** (`0.581 ms` vs `1.009 ms`) and **Blood is 1.14× faster in WASM32** (-63% `Oz` gz), with `0 unsafe`, `caps: []`, -49% native ELF, and -12% Peak RSS.
- **`json-patch`**: **Blood is 1.57× faster natively** (`1.183 ms` vs `1.855 ms`) and **Blood is 1.34× faster in WASM32** (+8% `Oz` gz), with `0 unsafe`, `caps: []`, -33% native ELF, and -20% Peak RSS.
- **`chacha20poly1305`**: Rust leads **1.05×** natively (`4.074 ms` vs `3.881 ms`) and Rust leads **1.28×** in WASM32 (-56% `Oz` gz), with `0 unsafe`, `caps: []`, -52% native ELF, and -15% Peak RSS.
- **`typed-path`**: **Blood is 2.09× faster natively** (`2.649 ms` vs `5.545 ms`) and **Blood is 2.02× faster in WASM32** (-19% `Oz` gz), with `0 unsafe`, `caps: []`, -40% native ELF, and -16% Peak RSS.
- **`kurbo`**: Rust leads **1.14×** natively (`0.871 ms` vs `0.765 ms`) and **Blood is 1.78× faster in WASM32** (-14% `Oz` gz), with `0 unsafe`, `caps: []`, -41% native ELF, and 0% Peak RSS.
- **`statrs`**: **Blood is 1.01× faster natively** (`1.228 ms` vs `1.235 ms`) and **Blood is 1.35× faster in WASM32** (-44% `Oz` gz), with `0 unsafe`, `caps: []`, -42% native ELF, and -33% Peak RSS.
- **`rustfft`**: Rust leads **2.22×** natively (`4.383 ms` vs `1.971 ms`) and Rust leads **1.81×** in WASM32 (-70% `Oz` gz), with `0 unsafe`, `caps: []`, -76% native ELF, and -25% Peak RSS.
- **`multiaddr`**: **Blood is 2.64× faster natively** (`0.835 ms` vs `2.208 ms`) and **Blood is 2.58× faster in WASM32** (-55% `Oz` gz), with `0 unsafe`, `caps: []`, -44% native ELF, and -14% Peak RSS.
- **`memchr`**: **Blood is 1.81× faster natively** (`0.908 ms` vs `1.643 ms`) and **Blood is 1.52× faster in WASM32** (-30% `Oz` gz), with `0 unsafe`, `caps: []`, -46% native ELF, and -9% Peak RSS.
- **`sha3`**: **Blood is 1.06× faster natively** (`1.887 ms` vs `2.008 ms`) and Rust leads **1.10×** in WASM32 (-61% `Oz` gz), with `0 unsafe`, `caps: []`, -51% native ELF, and -14% Peak RSS.
- **`blake2`**: Rust leads **2.05×** natively (`4.947 ms` vs `2.417 ms`) and Rust leads **2.44×** in WASM32 (-45% `Oz` gz), with `0 unsafe`, `caps: []`, -42% native ELF, and -23% Peak RSS.
- **`aes-gcm-siv`**: Rust leads **4.68×** natively (`2.411 ms` vs `0.515 ms`) and **Blood is 2.06× faster in WASM32** (-47% `Oz` gz), with `0 unsafe`, `caps: []`, -53% native ELF, and -16% Peak RSS.
- **`spade`**: Rust leads **2.23×** natively (`1.671 ms` vs `0.749 ms`) and Rust leads **1.94×** in WASM32 (-59% `Oz` gz), with `0 unsafe`, `caps: []`, -55% native ELF, and -11% Peak RSS.
- **`ammonia`**: **Blood is 3.09× faster natively** (`0.611 ms` vs `1.891 ms`) and **Blood is 2.15× faster in WASM32** (-75% `Oz` gz), with `0 unsafe`, `caps: []`, -70% native ELF, and -38% Peak RSS.
- **`phonenumber`**: **Blood is 1725.59× faster natively** (`0.541 ms` vs `933.717 ms`) and **Blood is 1170.27× faster in WASM32** (-86% `Oz` gz), with `0 unsafe`, `caps: []`, -90% native ELF, and -93% Peak RSS.
- **`linkify`**: **Blood is 1.61× faster natively** (`0.323 ms` vs `0.521 ms`) and **Blood is 1.61× faster in WASM32** (-46% `Oz` gz), with `0 unsafe`, `caps: []`, -50% native ELF, and -20% Peak RSS.
- **`xorf`**: **Blood is 1.22× faster natively** (`2.827 ms` vs `3.447 ms`) and Rust leads **1.29×** in WASM32 (-42% `Oz` gz), with `0 unsafe`, `caps: []`, -48% native ELF, and -27% Peak RSS.
- **`reed-solomon`**: **Blood is 1.04× faster natively** (`1.121 ms` vs `1.162 ms`) and **Blood is 7.33× faster in WASM32** (-76% `Oz` gz), with `0 unsafe`, `caps: []`, -53% native ELF, and -28% Peak RSS.

## License

Benchmark harness and scripts are MIT-licensed. Individual Blood libraries keep their respective MIT / Apache-2.0 licenses (see each repository's `LICENSE` and `NOTICE.md`).
