# Blood-Libs/benchmarks — Blood `v0.0.26` vs Rust `1.101` (30 Libraries)

Reproducible, anti-cheat-verified **Native Linux x86_64 + Freestanding `wasm32-unknown-unknown`** benchmark suite comparing all **30 pure-Blood libraries** in [`Blood-Libs`](https://github.com/Blood-Libs) against their upstream Rust crates.

## Summary Across All 30 Libraries (No Cherry-Picking)

| Metric | All 30 Libraries (Score) | Geometric Mean (All 30) | Wave 1 Optimized (14 Libs) |
|---|---|---|---|
| **Native LLVM Tests (`--engine native`)** | **30/30 repos · 1,516/1,516 tests** | — | `0 failed, 0 refused` (123.4s across 252,746 LOC) |
| **Native x86_64 Speed** | **Blood 27/30** · Rust 3/30 | **Blood 2.33× faster** | **Blood 13/14** (**Blood 2.01× faster**; **2.41×** over `v0.1.0`) |
| **Freestanding `wasm32-unknown-unknown` (0 imports)** | **Blood 30/30 (100%)** · Rust 24/30 (80%) | — | 6 Rust crates require `wasm-bindgen` / fail freestanding |
| **WASM32 Speed (Node v22 V8, 24 shared pairs)** | **Blood 16/24** · Rust 8/24 | **Blood 1.88× faster** | **Blood 6/9** (**Blood 1.43× faster**) |
| **WASM32 Size (`size + wasm-opt -Oz` gz, 24 pairs)** | **Blood 20/24** | **-40%** (1.66× smaller) | Smallest: `10.1 KiB` (`uuid-ulid`), `13.3 KiB` (`qrcode`), up to −88% |
| **Native ELF Binary Size** | **Blood 29/30** | **-54%** (2.15× smaller) | Up to −87% (`rrule`, `sqlparser`, `tantivy`) |
| **Native Peak RSS** | **Blood 29/30** | **-29%** | Up to −74% (`tantivy`), −69% (`fst`), −63% (`rrule`) |

## Hardware, Toolchains & Anti-Cheat Gates

- **CPU / OS:** AMD Ryzen 9 9950X3D (Ubuntu 24.04 x86_64 Docker container, 15 GiB RAM).
- **Toolchains:** `blood 0.0.26 (#9278c48e)` · `rustc 1.101.0 (4fe83d837)` · `clang 18.1.3` · `lld / wasm-ld 18.1.3` · `wasm-opt 108` · `Node.js v22.24.0 (V8)` · `gzip 1.12 (-9 -n)`.
- **Build flags:** Blood uses `0 unsafe`, `caps: []`, default overflow traps enabled (`--release --opt 3 --lto thin` native; `--opt 3` / `--opt z` WASM). Rust uses `opt-level = 3`, `lto = "fat"`, `codegen-units = 1`, `panic = "abort"`, `strip = "symbols"`, and `+simd128 --stack-first -zstack-size=1048576` for WASM32.
- **Hard anti-cheat gates:** deterministic fixture SHA-256; exact FNV-1a 64-bit payload checksum equality (`Blood Native == Rust Native == Blood WASM == Rust WASM`); `imports.length === 0` and stripped `name` section in WASM; `5×` liveness scaling check (`T(5·iters)/T(iters) ∈ [3.2, 7.0]`); 15 ABBA samples (native) and 21 ABBA samples (WASM).

## Native x86_64 Results (30/30)

| # | Library | Ver | Blood ms/call | Rust ms/call | Faster | Blood RSS | Rust RSS | Blood ELF | Rust ELF | Δ ELF |
|---|---|---|---:|---:|---|---:|---:|---:|---:|---:|
| 01 | [`minijinja`](https://github.com/Blood-Libs/minijinja) | `v0.2.0` | 0.188 | 0.407 | **Blood 2.17×** | 2468 KiB | 3364 KiB | 758.1 KiB | 1256.4 KiB | -40% |
| 02 | [`jsonschema`](https://github.com/Blood-Libs/jsonschema) | `v0.2.0` | 0.453 | 0.803 | **Blood 1.77×** | 3624 KiB | 7632 KiB | 1355.0 KiB | 5870.7 KiB | -77% |
| 03 | [`cel`](https://github.com/Blood-Libs/cel) | `v0.2.0` | 1.666 | 5.815 | **Blood 3.49×** | 2764 KiB | 5060 KiB | 1165.8 KiB | 2919.2 KiB | -60% |
| 04 | [`xlsx`](https://github.com/Blood-Libs/xlsx) | `v0.2.0` | 1.684 | 2.090 | **Blood 1.24×** | 3772 KiB | 4880 KiB | 894.0 KiB | 2052.6 KiB | -56% |
| 05 | [`mail-parser`](https://github.com/Blood-Libs/mail-parser) | `v0.2.1` | 0.746 | 0.673 | Rust 1.11× | 2448 KiB | 2792 KiB | 373.1 KiB | 702.0 KiB | -47% |
| 06 | [`web-feeds`](https://github.com/Blood-Libs/web-feeds) | `v0.2.0` | 0.690 | 3.444 | **Blood 4.99×** | 3440 KiB | 6428 KiB | 770.0 KiB | 2883.9 KiB | -73% |
| 07 | [`sqlparser`](https://github.com/Blood-Libs/sqlparser) | `v0.2.0` | 0.852 | 5.560 | **Blood 6.53×** | 2216 KiB | 4588 KiB | 379.1 KiB | 2575.5 KiB | -85% |
| 08 | [`taffy`](https://github.com/Blood-Libs/taffy) | `v0.2.0` | 0.274 | 0.323 | **Blood 1.18×** | 2424 KiB | 2800 KiB | 332.9 KiB | 673.4 KiB | -51% |
| 09 | [`rrule`](https://github.com/Blood-Libs/rrule) | `v0.2.0` | 0.527 | 1.900 | **Blood 3.60×** | 1884 KiB | 5136 KiB | 416.1 KiB | 3285.4 KiB | -87% |
| 10 | [`acp`](https://github.com/Blood-Libs/acp) | `v0.2.0` | 0.867 | 1.569 | **Blood 1.81×** | 3020 KiB | 3300 KiB | 1156.5 KiB | 1434.4 KiB | -19% |
| 11 | [`tantivy`](https://github.com/Blood-Libs/tantivy) | `v0.2.0` | 1.263 | 3.547 | **Blood 2.81×** | 4248 KiB | 16112 KiB | 801.3 KiB | 4445.4 KiB | -82% |
| 12 | [`oxc-parser`](https://github.com/Blood-Libs/oxc-parser) | `v0.2.1` | 0.902 | 1.141 | **Blood 1.26×** | 8328 KiB | 4748 KiB | 452.9 KiB | 1285.9 KiB | -65% |
| 13 | [`geo-rstar`](https://github.com/Blood-Libs/geo-rstar) | `v0.2.1` | 1.231 | 1.397 | **Blood 1.14×** | 2788 KiB | 3276 KiB | 201.1 KiB | 344.9 KiB | -42% |
| 14 | [`xml-encoding`](https://github.com/Blood-Libs/xml-encoding) | `v0.2.0` | 1.097 | 1.281 | **Blood 1.17×** | 3808 KiB | 4220 KiB | 456.6 KiB | 533.0 KiB | -14% |
| 15 | [`jaq`](https://github.com/Blood-Libs/jaq) | `v0.1.0` | 0.594 | 6.680 | **Blood 11.24×** | 4332 KiB | 4704 KiB | 1707.4 KiB | 1235.2 KiB | 38% |
| 16 | [`whatwg-url`](https://github.com/Blood-Libs/whatwg-url) | `v0.2.0` | 0.843 | 1.409 | **Blood 1.67×** | 1888 KiB | 2396 KiB | 276.9 KiB | 525.8 KiB | -47% |
| 17 | [`tiktoken`](https://github.com/Blood-Libs/tiktoken) | `v0.1.0` | 1.121 | 5.112 | **Blood 4.56×** | 2976 KiB | 4796 KiB | 679.8 KiB | 1927.5 KiB | -65% |
| 18 | [`graphql-parser`](https://github.com/Blood-Libs/graphql-parser) | `v0.1.0` | 0.814 | 2.470 | **Blood 3.03×** | 2124 KiB | 2428 KiB | 293.8 KiB | 606.2 KiB | -52% |
| 19 | [`hcl`](https://github.com/Blood-Libs/hcl) | `v0.1.0` | 0.705 | 1.504 | **Blood 2.13×** | 1936 KiB | 2480 KiB | 317.9 KiB | 643.6 KiB | -51% |
| 20 | [`qrcode`](https://github.com/Blood-Libs/qrcode) | `v0.1.0` | 41.310 | 81.476 | **Blood 1.97×** | 1596 KiB | 2184 KiB | 196.6 KiB | 337.8 KiB | -42% |
| 21 | [`wasmparser`](https://github.com/Blood-Libs/wasmparser) | `v0.2.0` | 0.498 | 0.712 | **Blood 1.43×** | 2368 KiB | 2648 KiB | 289.8 KiB | 674.7 KiB | -57% |
| 22 | [`fst`](https://github.com/Blood-Libs/fst) | `v0.2.0` | 3.797 | 8.868 | **Blood 2.34×** | 2684 KiB | 7708 KiB | 287.1 KiB | 394.0 KiB | -27% |
| 23 | [`jsonpath`](https://github.com/Blood-Libs/jsonpath) | `v0.1.0` | 0.305 | 3.210 | **Blood 10.53×** | 3056 KiB | 4088 KiB | 1022.5 KiB | 1933.7 KiB | -47% |
| 24 | [`uuid-ulid`](https://github.com/Blood-Libs/uuid-ulid) | `v0.1.0` | 0.830 | 1.049 | **Blood 1.26×** | 2152 KiB | 2440 KiB | 170.0 KiB | 312.4 KiB | -46% |
| 25 | [`zstd`](https://github.com/Blood-Libs/zstd) | `v0.1.0` | 0.937 | 0.902 | Rust 1.04× | 1952 KiB | 2964 KiB | 234.0 KiB | 409.2 KiB | -43% |
| 26 | [`fluent`](https://github.com/Blood-Libs/fluent) | `v0.1.0` | 0.095 | 0.107 | **Blood 1.12×** | 2248 KiB | 2496 KiB | 361.7 KiB | 514.1 KiB | -30% |
| 27 | [`unicode-text`](https://github.com/Blood-Libs/unicode-text) | `v0.1.0` | 0.579 | 0.515 | Rust 1.12× | 1976 KiB | 2140 KiB | 350.0 KiB | 537.2 KiB | -35% |
| 28 | [`kdl`](https://github.com/Blood-Libs/kdl) | `v0.1.0` | 0.406 | 10.952 | **Blood 26.99×** | 1972 KiB | 2448 KiB | 293.4 KiB | 592.5 KiB | -50% |
| 29 | [`crdt`](https://github.com/Blood-Libs/crdt) | `v0.1.0` | 1.410 | 1.815 | **Blood 1.29×** | 1936 KiB | 2032 KiB | 257.5 KiB | 380.2 KiB | -32% |
| 30 | [`promql`](https://github.com/Blood-Libs/promql) | `v0.1.0` | 0.695 | 2.657 | **Blood 3.82×** | 2812 KiB | 4716 KiB | 981.9 KiB | 2225.1 KiB | -56% |

## WASM32 Results (`wasm32-unknown-unknown`, Node v22 V8, 0 Host Imports)

| # | Library | Blood ms | Rust ms | Faster | Blood `speed` gz | Rust `speed` gz | Blood `Oz` gz | Rust `Oz` gz | Δ `Oz` gz |
|---|---|---:|---:|---|---:|---:|---:|---:|---:|
| 01 | [`minijinja`](https://github.com/Blood-Libs/minijinja) | 0.303 | 0.678 | **Blood 2.23×** | 230.9 KiB | 314.4 KiB | **182.1 KiB** | 229.3 KiB | -21% |
| 02 | [`jsonschema`](https://github.com/Blood-Libs/jsonschema) | 0.971 | N/A | **Blood only** | 401.8 KiB | N/A | **292.8 KiB** | N/A | — |
| 03 | [`cel`](https://github.com/Blood-Libs/cel) | 3.698 | 10.977 | **Blood 2.97×** | 340.9 KiB | 584.4 KiB | **264.9 KiB** | 493.5 KiB | -46% |
| 04 | [`xlsx`](https://github.com/Blood-Libs/xlsx) | 2.380 | N/A | **Blood only** | 277.6 KiB | N/A | **214.3 KiB** | N/A | — |
| 05 | [`mail-parser`](https://github.com/Blood-Libs/mail-parser) | 1.285 | 0.948 | Rust 1.36× | 94.1 KiB | 134.0 KiB | **77.9 KiB** | 121.0 KiB | -36% |
| 06 | [`web-feeds`](https://github.com/Blood-Libs/web-feeds) | 1.301 | N/A | **Blood only** | 230.8 KiB | N/A | **177.4 KiB** | N/A | — |
| 07 | [`sqlparser`](https://github.com/Blood-Libs/sqlparser) | 1.563 | 6.746 | **Blood 4.32×** | 89.5 KiB | 729.5 KiB | **56.8 KiB** | 464.2 KiB | -88% |
| 08 | [`taffy`](https://github.com/Blood-Libs/taffy) | 0.470 | 0.506 | **Blood 1.08×** | 69.6 KiB | 117.3 KiB | **49.7 KiB** | 96.5 KiB | -48% |
| 09 | [`rrule`](https://github.com/Blood-Libs/rrule) | 1.044 | N/A | **Blood only** | 93.1 KiB | N/A | **68.2 KiB** | N/A | — |
| 10 | [`acp`](https://github.com/Blood-Libs/acp) | 1.464 | 2.321 | **Blood 1.59×** | 269.4 KiB | 295.0 KiB | **169.3 KiB** | 222.0 KiB | -24% |
| 11 | [`tantivy`](https://github.com/Blood-Libs/tantivy) | 2.122 | N/A | **Blood only** | 179.0 KiB | N/A | **130.2 KiB** | N/A | — |
| 12 | [`oxc-parser`](https://github.com/Blood-Libs/oxc-parser) | 1.615 | 0.954 | Rust 1.69× | 112.7 KiB | 313.2 KiB | **80.6 KiB** | 217.5 KiB | -63% |
| 13 | [`geo-rstar`](https://github.com/Blood-Libs/geo-rstar) | 1.561 | 2.399 | **Blood 1.54×** | 23.3 KiB | 29.6 KiB | **19.2 KiB** | 27.9 KiB | -31% |
| 14 | [`xml-encoding`](https://github.com/Blood-Libs/xml-encoding) | 1.825 | 1.389 | Rust 1.31× | 91.2 KiB | 162.8 KiB | **87.7 KiB** | 155.1 KiB | -43% |
| 15 | [`jaq`](https://github.com/Blood-Libs/jaq) | 0.967 | 13.462 | **Blood 13.91×** | 550.4 KiB | 298.7 KiB | **423.3 KiB** | 221.8 KiB | 91% |
| 16 | [`whatwg-url`](https://github.com/Blood-Libs/whatwg-url) | 1.556 | 2.142 | **Blood 1.38×** | 53.2 KiB | 90.4 KiB | **41.9 KiB** | 83.3 KiB | -50% |
| 17 | [`tiktoken`](https://github.com/Blood-Libs/tiktoken) | 1.663 | 8.588 | **Blood 5.16×** | 56.9 KiB | 412.2 KiB | **50.8 KiB** | 345.5 KiB | -85% |
| 18 | [`graphql-parser`](https://github.com/Blood-Libs/graphql-parser) | 1.352 | 3.427 | **Blood 2.54×** | 65.8 KiB | 102.6 KiB | **55.1 KiB** | 87.7 KiB | -37% |
| 19 | [`hcl`](https://github.com/Blood-Libs/hcl) | 1.427 | 2.123 | **Blood 1.49×** | 80.5 KiB | 132.6 KiB | **65.0 KiB** | 108.7 KiB | -40% |
| 20 | [`qrcode`](https://github.com/Blood-Libs/qrcode) | 52.238 | 124.044 | **Blood 2.37×** | 18.2 KiB | 21.8 KiB | **13.3 KiB** | 21.0 KiB | -37% |
| 21 | [`wasmparser`](https://github.com/Blood-Libs/wasmparser) | 0.906 | 1.416 | **Blood 1.56×** | 53.1 KiB | 119.8 KiB | **39.8 KiB** | 102.5 KiB | -61% |
| 22 | [`fst`](https://github.com/Blood-Libs/fst) | 5.101 | 11.786 | **Blood 2.31×** | 71.0 KiB | 56.5 KiB | **60.7 KiB** | 52.4 KiB | 16% |
| 23 | [`jsonpath`](https://github.com/Blood-Libs/jsonpath) | 0.830 | 4.340 | **Blood 5.23×** | 290.0 KiB | 424.2 KiB | **222.3 KiB** | 351.7 KiB | -37% |
| 24 | [`uuid-ulid`](https://github.com/Blood-Libs/uuid-ulid) | 1.398 | 1.380 | Rust 1.01× | 12.9 KiB | 13.3 KiB | **10.1 KiB** | 12.7 KiB | -21% |
| 25 | [`zstd`](https://github.com/Blood-Libs/zstd) | 1.281 | 1.209 | Rust 1.06× | 35.1 KiB | 53.1 KiB | **23.2 KiB** | 46.3 KiB | -50% |
| 26 | [`fluent`](https://github.com/Blood-Libs/fluent) | 0.211 | 0.154 | Rust 1.38× | 97.9 KiB | 84.3 KiB | **78.5 KiB** | 69.3 KiB | 13% |
| 27 | [`unicode-text`](https://github.com/Blood-Libs/unicode-text) | 0.955 | 0.841 | Rust 1.14× | 102.6 KiB | 115.0 KiB | **99.5 KiB** | 112.5 KiB | -12% |
| 28 | [`kdl`](https://github.com/Blood-Libs/kdl) | 0.893 | 20.030 | **Blood 22.44×** | 67.0 KiB | 116.5 KiB | **57.7 KiB** | 84.6 KiB | -32% |
| 29 | [`crdt`](https://github.com/Blood-Libs/crdt) | 3.711 | 2.693 | Rust 1.38× | 41.7 KiB | 32.0 KiB | **26.6 KiB** | 25.9 KiB | 3% |
| 30 | [`promql`](https://github.com/Blood-Libs/promql) | 1.527 | N/A | **Blood only** | 262.7 KiB | N/A | **215.6 KiB** | N/A | — |

## Wave 1 Optimization Evolution (`v0.1.0` → `v0.2.0`)

| # | Library | `v0.1.0` Native | `v0.2.0` Native | Native Speedup | `v0.1.0` WASM | `v0.2.0` WASM | WASM Speedup | `v0.1.0 → v0.2.0` RSS |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 01 | [`minijinja`](https://github.com/Blood-Libs/minijinja) | 3.422 ms | **0.188 ms** | **18.20×** | 7.646 ms | **0.303 ms** | **25.21×** | 3228 → 2468 KiB |
| 02 | [`jsonschema`](https://github.com/Blood-Libs/jsonschema) | 2.025 ms | **0.453 ms** | **4.47×** | 5.195 ms | **0.971 ms** | **5.35×** | 4036 → 3624 KiB |
| 03 | [`cel`](https://github.com/Blood-Libs/cel) | 4.333 ms | **1.666 ms** | **2.60×** | 10.427 ms | **3.698 ms** | **2.82×** | 2972 → 2764 KiB |
| 04 | [`xlsx`](https://github.com/Blood-Libs/xlsx) | 2.014 ms | **1.684 ms** | **1.20×** | 3.272 ms | **2.380 ms** | **1.37×** | 3732 → 3772 KiB |
| 05 | [`mail-parser`](https://github.com/Blood-Libs/mail-parser) | 2.299 ms | **0.746 ms** | **3.08×** | 3.413 ms | **1.285 ms** | **2.66×** | 2432 → 2448 KiB |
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
- **`mail-parser`**: Across `v0.2.0`→`v0.2.1`, SIMD Base64 (`std.enc.base64_decode_into`), single-pass streaming `Received` parsing, 256B LUT address/header scanners, straight-line RFC 5322 date parsing, and `@overflow(wrap)` delivered a **3.08× speedup** over `v0.1.0` (`2.299 ms` → `0.746 ms`), narrowing the gap to just **1.11×** natively while Rust `mail-parser` still leads **1.36×** in WASM32, with `0 unsafe`, -47% ELF, -36% `Oz` gzipped WASM, and -12% Peak RSS.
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
- **`qrcode`**: With exact ISO/IEC 18004 pixel-for-pixel matrix parity across all 80 payloads, Blood is **1.97× faster natively** and **2.37× faster in WASM32**, while compiling a full QR + Reed-Solomon encoder into just **`13.3 KiB`** `Oz` gzipped WASM (−37% vs Rust), 42% smaller ELF, and 27% lower RSS.
- **`wasmparser`**: In `v0.2.0`, fusing binary decode + operand-stack validation into a single pass with a 128-byte inline operand stack, 16-byte `Copy` control frames, and opcode LUTs achieved a **3.07× speedup** (`1.53 ms` → `0.498 ms`, **~432 MB/s** with `0 unsafe`!), beating Bytecode Alliance's `wasmparser` by **1.43× natively** and **1.56× in WASM32**, with -57% ELF, -61% `Oz` gzipped WASM (`39.8 KiB`), and -11% RSS.
- **`fst`**: In `v0.2.0`, an inline `Copy` registry, direct byte-level zero-struct lookups, 2-bit register-packed Levenshtein DP with De Bruijn `ctz` suffix walks, DAG `dead_bound` subsequence pruning, and heapless 2-way set ops flipped the lead against Andrew Gallant's `BurntSushi/fst` to **Blood 2.34× faster natively** (`3.797 ms` vs `8.868 ms`) and **2.31× faster in WASM32**, while using **-65% Peak RSS** (`2684` vs `7708 KiB`) and -27% ELF.
- **`jsonpath`**: Zero-DOM-duplication borrowed `view std.json.Value` evaluation, parse-time I-Regexp pre-compilation, and direct atomic RFC 6902 patching make Blood **10.53× faster natively** (`0.305 ms` vs `3.210 ms`) and **5.23× faster in WASM32**, with -47% ELF, -37% `Oz` gzipped WASM, and -25% RSS.
- **`uuid-ulid`**: With `0 unsafe`, `0` external deps, and `@budget(max_heap_allocs: 0)` zero-alloc hot paths, Blood beats Rust `uuid` + `ulid` by **1.26× natively** (`0.830 ms` vs `1.049 ms`), ties in WASM32 (`1.398 ms` vs `1.380 ms`), and compiles down to **`10.1 KiB`** `Oz` gzipped WASM (smallest in the entire org, -21%), -46% ELF, and -12% RSS.
- **`zstd`**: Pure-Blood RFC 8878 Zstandard encoder+decoder (with repeat-offset encoding, Huff0 4-stream, FSE, formatted dictionaries, and anti-zip-bomb limits) reaches a near-tie natively (Rust `ruzstd` **1.04×**, `0.937 ms` vs `0.902 ms`) with **-50% smaller `Oz` gzipped WASM** (`23.2 KiB` vs `46.3 KiB`), **-43% smaller ELF**, and **-34% lower RSS**.
- **`fluent`**: With small-map linear `FluentArgs` (`<= 8` entries, auto-promoting to `SecureMap`), zero-alloc inline `Scope`, cached CLDR `PluralRules`, and zero-clone variable/select resolution, Blood beats Mozilla's `fluent-rs` by **1.12× natively** (`0.095 ms` vs `0.107 ms`) with -30% ELF and -10% RSS (Rust `fluent-rs` still leads **1.38×** in WASM32).
- **`unicode-text`**: Combining all three Unicode 18.0.0 standards (UAX #29, UAX #15 O(1) MPH, UAX #11 3-level width trie + `WidthInfo` state machine) in one zero-dep package stays within **1.12×** of the canonical `unicode-rs` trio natively (`0.579 ms` vs `0.515 ms`) and **1.14×** in WASM32, with **-35% smaller ELF**, **-12% smaller `Oz` gzipped WASM**, and -8% RSS.
- **`kdl`**: Direct byte-level scanning with a 256B LUT and format-preserving AST makes Blood **26.99× faster than `kdl-rs` natively** (`0.406 ms` vs `10.952 ms`) and **22.44× faster in WASM32** — while passing 321/321 official KDL v2.0.0 spec tests + v1.0.0 + KQL, with -50% ELF, -32% `Oz` gzipped WASM, and -19% RSS.
- **`crdt`**: Sorted-vector `VClock`s, 128-bit integer counters (no heap `BigInt`), and arena `BTreeMap` `Orswot`s make Blood **1.29× faster natively** (`1.410 ms` vs `1.815 ms`) with -32% ELF and -5% RSS (Rust `crdts` leads **1.38×** in WASM32). Also includes `ORMap`, `LWWMap`, collaborative `RgaText`, and a deterministic binary codec.
- **`promql`**: Hand-written 256B-LUT lexer + Pratt parser beats GreptimeDB's LR `promql-parser` by **3.82× natively** (`0.695 ms` vs `2.657 ms`) with **-56% smaller ELF** and **-40% lower RSS** — and compiles 100% freestanding to `wasm32-unknown-unknown` (`215.6 KiB` `Oz` gz, `0` imports), whereas Rust `promql-parser` fails freestanding WASM with 7 `wasm-bindgen` imports (`chrono`). Also includes an in-memory instant evaluator (`InMemoryStore` + `eval_instant`).

## License

Benchmark harness and scripts are MIT-licensed. Individual Blood libraries keep their respective MIT / Apache-2.0 licenses (see each repository's `LICENSE` and `NOTICE.md`).
