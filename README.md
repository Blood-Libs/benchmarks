# Blood-Libs/benchmarks — Blood `v0.0.26` vs Rust `1.101`

Reproducible, anti-cheat-verified **Native Linux x86_64 + Freestanding `wasm32-unknown-unknown`** benchmark suite comparing all 14 pure-Blood libraries in [`Blood-Libs`](https://github.com/Blood-Libs) against their upstream Rust crates.

*(Versão detalhada em português: [`RELATORIO.pt-BR.md`](./RELATORIO.pt-BR.md).)*

## Summary (No Cherry-Picking)

| Metric | Score (Blood vs Rust) | Geometric Mean | Notes |
|---|---|---|---|
| **Native LLVM Tests (`blood test --engine native`)** | **14/14 repos · 949/949 tests** | — | 0 failed, 0 refused, 31.0s total across 119,854 LOC |
| **Native x86_64 Speed** | **Blood 6/14** · Rust 8/14 | Rust 1.19× faster | Blood wins `sqlparser` (4.20×), `web-feeds` (3.54×), `tantivy` (1.75×), `acp` (1.48×), `cel` (1.35×), `xlsx` (1.03×); Rust wins `minijinja` (8.68×), `mail-parser` (3.37×) |
| **Freestanding `wasm32-unknown-unknown` (0 host imports)** | **Blood 14/14 (100%)** · Rust 9/14 (64%) | — | 5 Rust crates require `wasm-bindgen` / fail freestanding (`uuid`/`getrandom`/`Date.now`/`getTimezoneOffset`) |
| **WASM32 Speed (Node v22 V8, 9 shared pairs)** | **Blood 3/9** · Rust 6/9 | Rust 1.81× faster | Blood wins `sqlparser` (2.64×), `acp` (1.28×), `cel` (1.06×) |
| **WASM32 Size (`size + wasm-opt -Oz` gzip, 9 pairs)** | **Blood 9/9 (100%)** | **-53%** (2.14× smaller) | Unanimous: `17.1 KiB` (`geo-rstar`) to `260.7 KiB` (`cel`), up to −89% |
| **Native ELF Binary Size** | **Blood 14/14 (100%)** | **-65%** (2.86× smaller) | Unanimous: −22% to −88% |
| **Native Peak RSS** | **Blood 12/14 (86%)** | **-25%** | Rust wins `oxc-parser` (bumpalo arena: 4.9 vs 12.2 MB) and `xml-encoding` (4.2 vs 6.6 MB) |

## Hardware, Toolchains & Anti-Cheat Gates

- **CPU / OS:** AMD Ryzen 9 9950X3D (Ubuntu 24.04 x86_64 Docker container, 15 GiB RAM).
- **Toolchains:** `blood 0.0.26 (#9278c48e)` · `rustc 1.101.0 (4fe83d837)` · `clang 18.1.3` · `lld / wasm-ld 18.1.3` · `wasm-opt 108` · `Node.js v22.24.0 (V8)` · `gzip 1.12 (-9 -n)`.
- **Build flags:** Blood uses `0 unsafe`, `caps: []`, default overflow traps enabled (`--release --opt 3 --lto thin` native; `--opt 3` / `--opt z` WASM). Rust uses `opt-level = 3`, `lto = "fat"`, `codegen-units = 1`, `panic = "abort"`, `strip = "symbols"`, and `+simd128 --stack-first -zstack-size=1048576` for WASM32.
- **Hard anti-cheat gates:** deterministic fixture SHA-256; exact FNV-1a 64-bit payload checksum equality (`Blood Native == Rust Native == Blood WASM == Rust WASM`); `imports.length === 0` and stripped `name` section in WASM; `5×` liveness scaling check (`T(5·iters)/T(iters) ∈ [3.2, 7.0]`); 15 ABBA samples (native) and 21 ABBA samples (WASM).

## Native x86_64 Results (14/14)

| # | Library | Blood ms/call | Rust ms/call | Faster | Blood RSS | Rust RSS | Blood ELF | Rust ELF | Δ ELF |
|---|---|---:|---:|---|---:|---:|---:|---:|---:|
| 01 | [`minijinja`](https://github.com/Blood-Libs/minijinja) | 3.422 | 0.394 | Rust 8.68× | 3228 KiB | 3500 KiB | 680.5 KiB | 1256.4 KiB | -46% |
| 02 | [`jsonschema`](https://github.com/Blood-Libs/jsonschema) | 2.025 | 0.822 | Rust 2.46× | 4036 KiB | 7196 KiB | 1318.7 KiB | 5870.7 KiB | -78% |
| 03 | [`cel`](https://github.com/Blood-Libs/cel) | 4.333 | 5.845 | **Blood 1.35×** | 2972 KiB | 5176 KiB | 1146.7 KiB | 2919.2 KiB | -61% |
| 04 | [`xlsx`](https://github.com/Blood-Libs/xlsx) | 2.014 | 2.072 | **Blood 1.03×** | 3732 KiB | 4580 KiB | 881.1 KiB | 2052.6 KiB | -57% |
| 05 | [`mail-parser`](https://github.com/Blood-Libs/mail-parser) | 2.299 | 0.681 | Rust 3.37× | 2432 KiB | 2792 KiB | 306.6 KiB | 702.0 KiB | -56% |
| 06 | [`web-feeds`](https://github.com/Blood-Libs/web-feeds) | 1.006 | 3.558 | **Blood 3.54×** | 3780 KiB | 6432 KiB | 702.8 KiB | 2883.9 KiB | -76% |
| 07 | [`sqlparser`](https://github.com/Blood-Libs/sqlparser) | 1.383 | 5.801 | **Blood 4.20×** | 2164 KiB | 4280 KiB | 405.9 KiB | 2575.5 KiB | -84% |
| 08 | [`taffy`](https://github.com/Blood-Libs/taffy) | 0.431 | 0.329 | Rust 1.31× | 2468 KiB | 2708 KiB | 344.1 KiB | 673.4 KiB | -49% |
| 09 | [`rrule`](https://github.com/Blood-Libs/rrule) | 2.334 | 1.854 | Rust 1.26× | 2212 KiB | 5160 KiB | 396.1 KiB | 3285.4 KiB | -88% |
| 10 | [`acp`](https://github.com/Blood-Libs/acp) | 1.063 | 1.578 | **Blood 1.48×** | 3004 KiB | 3296 KiB | 1090.3 KiB | 1434.4 KiB | -24% |
| 11 | [`tantivy`](https://github.com/Blood-Libs/tantivy) | 2.375 | 4.156 | **Blood 1.75×** | 4224 KiB | 16068 KiB | 783.0 KiB | 4445.4 KiB | -82% |
| 12 | [`oxc-parser`](https://github.com/Blood-Libs/oxc-parser) | 1.709 | 1.080 | Rust 1.58× | 12176 KiB | 4852 KiB | 423.3 KiB | 1285.9 KiB | -67% |
| 13 | [`geo-rstar`](https://github.com/Blood-Libs/geo-rstar) | 3.015 | 1.404 | Rust 2.15× | 2700 KiB | 3236 KiB | 192.9 KiB | 344.9 KiB | -44% |
| 14 | [`xml-encoding`](https://github.com/Blood-Libs/xml-encoding) | 1.784 | 1.249 | Rust 1.43× | 6592 KiB | 4168 KiB | 417.6 KiB | 533.0 KiB | -22% |

## WASM32 Results (`wasm32-unknown-unknown`, Node v22 V8, 0 Host Imports)

| # | Library | Blood ms | Rust ms | Faster | Blood `speed` gz | Rust `speed` gz | Blood `Oz` gz | Rust `Oz` gz | Δ `Oz` gz |
|---|---|---:|---:|---|---:|---:|---:|---:|---:|
| 01 | [`minijinja`](https://github.com/Blood-Libs/minijinja) | 7.646 | 0.681 | Rust 11.23× | 201.0 KiB | 314.4 KiB | **167.0 KiB** | 229.3 KiB | -27% |
| 02 | [`jsonschema`](https://github.com/Blood-Libs/jsonschema) | 5.195 | N/A | **Blood only** | 402.7 KiB | N/A | **289.9 KiB** | N/A | — |
| 03 | [`cel`](https://github.com/Blood-Libs/cel) | 10.427 | 11.025 | **Blood 1.06×** | 334.7 KiB | 584.4 KiB | **260.7 KiB** | 493.5 KiB | -47% |
| 04 | [`xlsx`](https://github.com/Blood-Libs/xlsx) | 3.272 | N/A | **Blood only** | 273.6 KiB | N/A | **213.4 KiB** | N/A | — |
| 05 | [`mail-parser`](https://github.com/Blood-Libs/mail-parser) | 3.413 | 0.958 | Rust 3.56× | 68.9 KiB | 134.0 KiB | **59.2 KiB** | 121.0 KiB | -51% |
| 06 | [`web-feeds`](https://github.com/Blood-Libs/web-feeds) | 1.842 | N/A | **Blood only** | 219.2 KiB | N/A | **167.6 KiB** | N/A | — |
| 07 | [`sqlparser`](https://github.com/Blood-Libs/sqlparser) | 2.705 | 7.135 | **Blood 2.64×** | 88.0 KiB | 729.5 KiB | **51.0 KiB** | 464.2 KiB | -89% |
| 08 | [`taffy`](https://github.com/Blood-Libs/taffy) | 0.829 | 0.499 | Rust 1.66× | 83.8 KiB | 117.3 KiB | **57.3 KiB** | 96.5 KiB | -41% |
| 09 | [`rrule`](https://github.com/Blood-Libs/rrule) | 4.799 | N/A | **Blood only** | 92.5 KiB | N/A | **67.9 KiB** | N/A | — |
| 10 | [`acp`](https://github.com/Blood-Libs/acp) | 1.734 | 2.216 | **Blood 1.28×** | 259.5 KiB | 295.0 KiB | **169.8 KiB** | 222.0 KiB | -24% |
| 11 | [`tantivy`](https://github.com/Blood-Libs/tantivy) | 4.183 | N/A | **Blood only** | 178.1 KiB | N/A | **124.5 KiB** | N/A | — |
| 12 | [`oxc-parser`](https://github.com/Blood-Libs/oxc-parser) | 3.224 | 1.001 | Rust 3.22× | 115.2 KiB | 313.2 KiB | **78.5 KiB** | 217.5 KiB | -64% |
| 13 | [`geo-rstar`](https://github.com/Blood-Libs/geo-rstar) | 3.231 | 2.361 | Rust 1.37× | 21.8 KiB | 29.6 KiB | **17.1 KiB** | 27.9 KiB | -39% |
| 14 | [`xml-encoding`](https://github.com/Blood-Libs/xml-encoding) | 3.509 | 1.395 | Rust 2.51× | 82.4 KiB | 162.8 KiB | **79.0 KiB** | 155.1 KiB | -49% |

## Honest Caveats

- **`minijinja`**: Rust `minijinja` compiles templates into a flat bytecode VM with zero-copy `Cow<str>` slices, whereas this initial Blood port evaluates the AST with per-node string/value allocations (clear future optimization target). Blood produces a 46% smaller native binary and 27–36% smaller gzipped WASM with 0 `unsafe`.
- **`jsonschema`**: Rust `jsonschema` fails the freestanding `wasm32-unknown-unknown` (0 host imports) gate because `ahash`/`getrandom` pulls 6 `wasm-bindgen` imports (`getRandomValues`). Blood runs 100% freestanding with 0 host imports, 78% smaller native ELF, 44% lower Peak RSS, and 7× faster release compile.
- **`cel`**: Blood is faster than Rust on both Native (1.35×) and WASM32 (1.06×), with 43% lower Peak RSS, 61% smaller native binary, and 47% smaller `wasm-opt -Oz` gzipped WASM. (Rust `chrono` feature disabled to keep Rust freestanding in WASM32; workload uses non-timestamp expressions.)
- **`xlsx`**: Blood edges out Rust natively (1.03×) with 57% smaller ELF and 19% lower RSS, and runs 100% freestanding in WASM32 (0 host imports). Rust `rust_xlsxwriter` calls `SystemTime::now()` on `Workbook::new()`, trapping in freestanding WASM unless its `wasm` feature is enabled (which adds 9 `wasm-bindgen`/`Date.now` host imports).
- **`mail-parser`**: Rust `mail-parser` leads on throughput (3.37× native / 3.56× WASM) via mature bitmask-tuned zero-copy scanning. Blood runs with 0 `unsafe`, 56% smaller native ELF, 51% smaller gzipped WASM (`59.2 KiB`), and 13% lower RSS.
- **`web-feeds`**: Blood is 3.54× faster than Rust natively with 76% smaller ELF and 41% lower RSS, and compiles cleanly to freestanding WASM32 (`167.6 KiB` Oz gz, 0 host imports). Upstream `feed-rs` does not compile on freestanding `wasm32-unknown-unknown` because it unconditionally depends on `uuid` v4 (`getrandom`).
- **`sqlparser`**: Blood is 4.20× faster natively and 2.64× faster in WASM32, with an 89% smaller gzipped WASM (`51.0 KiB` vs `464.2 KiB`) and 49% lower RSS. Caveat: `datafusion-sqlparser-rs` carries a much broader >15-dialect AST enum (Snowflake, BigQuery, Hive, DuckDB, etc.), while this package targets PostgreSQL/ANSI/Generic/MySQL/SQLite with a compact AST.
- **`taffy`**: Blood tracks within 1.31× of upstream Rust natively (`0.431 ms` vs `0.329 ms`) and 1.66× in WASM32, while shipping a 49% smaller native binary and 41% smaller gzipped WASM (`57.3 KiB`).
- **`rrule`**: Blood is within 1.26× of Rust natively with 88% smaller binary (`396 KiB` vs `3.28 MB`) and 57% lower RSS, and runs 100% freestanding in WASM32 (`67.9 KiB` Oz gz, 0 host imports). Rust `rrule` pulls 11 `wasm-bindgen` host imports (`Date::getTimezoneOffset`) via `chrono`.
- **`acp`**: Blood beats Rust on both Native (1.48×) and WASM32 (1.28×), with 24% smaller native ELF and `wasm-opt -Oz` gzipped WASM (`169.8 KiB` vs `222.0 KiB`), 9% lower RSS, and 8× faster cold compile.
- **`tantivy`**: Caveat: in this ephemeral in-RAM 400-doc benchmark, Blood is 1.75× faster with 74% lower RSS (`4.2 MB` vs `16.1 MB`) because Rust `tantivy` allocates a 15 MB writer arena engineered for multi-GB persistent disk (`mmap`) indexes where Rust Tantivy excels. Blood also compiles to freestanding WASM32 (`124.5 KiB` Oz gz, 0 host imports), whereas Rust `tantivy` does not compile freestanding (`uuid`/`getrandom`/threads).
- **`oxc-parser`**: With `0 unsafe`, Blood parses at ~119 MB/s natively — within 1.58× of Oxc Rust (~188 MB/s, bumpalo arena + `unsafe`) — while producing a 67% smaller native binary, 64% smaller gzipped WASM (`78.5 KiB` vs `217.5 KiB`), and 18.7× faster build (`1.9s` vs `35.5s`). Oxc Rust wins on Peak RSS (`4.9 MB` vs `12.2 MB`) thanks to its bumpalo arena.
- **`geo-rstar`**: Rust leads 2.15× natively and 1.37× in WASM32. Blood ships a 44% smaller native binary, 17% lower RSS, and a tiny `17.1 KiB` gzipped WASM (`wasm-opt -Oz`, 39% smaller than Rust).
- **`xml-encoding`**: Against Firefox's hand-tuned SIMD `encoding_rs` + `roxmltree`, zero-`unsafe` Blood stays within 1.43× natively (`1.784 ms` vs `1.249 ms`) and 2.51× in WASM32, with a 49% smaller gzipped WASM (`79.0 KiB` vs `155.1 KiB`).

## License

Benchmark harness and scripts are MIT-licensed. Individual Blood libraries keep their respective MIT / Apache-2.0 licenses (see each repository's `LICENSE` and `NOTICE.md`).
