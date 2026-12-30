# Blood v0.0.26 vs Rust 1.101 — Benchmarks Nativo (x86_64) + WASM32

Gerado em `2026-12-30T02:41:48.293Z` a partir dos JSONs verificados em `_bench/out/results.json` e `_bench/out/native-tests.tsv`.
**14/14 bibliotecas** aprovadas em `blood test --engine native` (**949/949 testes**, 0 falhas) e **14/14 pares de benchmark** concluídos com paridade criptográfica FNV-1a (`Blood Native == Rust Native == Blood WASM == Rust WASM`, liveness gate `5×` aprovado, `0` host imports em WASM).

## Resumo Executivo (sem cherry-picking)

| Métrica | Placar Blood vs Rust | Média geométrica (Blood / Rust) | Leitura honesta |
|---|---|---|---|
| **Testes nativos LLVM (`blood test --engine native`)** | **14/14 repos · 949/949 testes** | — | 0 falhas, 0 refused, 31,0s totais nos 119.854 LOC |
| **Velocidade Nativa Linux x86_64** | **Blood 6/14** · Rust 8/14 | Rust 1.19× mais rápido (Blood/Rust=1.19×) | Blood vence em `sqlparser` (4,20×), `web-feeds` (3,54×), `tantivy` (1,75×), `acp` (1,48×), `cel` (1,35×), `xlsx` (1,03×); Rust domina em `minijinja` (8,68×) e `mail-parser` (3,37×) |
| **Portabilidade `wasm32-unknown-unknown` (0 host imports)** | **Blood 14/14 (100%)** · Rust 9/14 (64%) | — | 5 crates Rust (`jsonschema`, `xlsxwriter`, `feed-rs`, `rrule`, `tantivy`) falham ou exigem `wasm-bindgen`/JS imports; todas as 14 Blood rodam 100% freestanding |
| **Velocidade WASM32 (Node V8, 9 pares em comum)** | **Blood 3/9** · Rust 6/9 | Rust 1.81× mais rápido | Blood vence em `sqlparser` (2,64×), `acp` (1,28×) e `cel` (1,06×); Rust vence nos outros 6 (destaque `minijinja` 11,23×) |
| **Tamanho WASM32 (`speed` gzip `-9 -n`, 9 pares)** | **Blood 9/9 (100%)** | **-50%** (2.00× menor) | Unânime: Blood menor em todos os 9 pares (até −88% em `sqlparser`) |
| **Tamanho WASM32 (`size + wasm-opt -Oz` gzip, 9 pares)** | **Blood 9/9 (100%)** | **-53%** (2.14× menor) | Unânime: de `17,1 KiB` (`geo-rstar`) a `260,7 KiB` (`cel`), até −89% menor |
| **Tamanho Binário Nativo ELF x86_64** | **Blood 14/14 (100%)** | **-65%** (2.86× menor) | Unânime: de `192,9 KiB` (`geo-rstar`) a `1.318,7 KiB` (`jsonschema`), até −88% menor |
| **Peak RSS Nativo (`/usr/bin/time -v`)** | **Blood 12/14 (86%)** | **-25%** | Menor em 12/14; Rust ganha em `oxc-parser` (arena bumpalo: 4,9 vs 12,2 MB) e `xml-encoding` (4,2 vs 6,6 MB) |

## Ambiente e Metodologia

- **Hardware / Container:** Docker `blood-libs-bench:latest` (Ubuntu 24.04 x86_64, Linux 7.0.14-linuxkit) — **AMD Ryzen 9 9950X3D 16-Core** (32 threads visíveis, 15 GiB RAM).
- **Toolchains:** `blood 0.0.26 (#9278c48e, store vintage #33f2e756)` · `rustc 1.101.0 (4fe83d837 2026-12-22)` · `Ubuntu clang 18.1.3` · `Ubuntu LLD / wasm-ld 18.1.3` · `wasm-opt 108` · `Node.js v22.24.0 (V8)` · `gzip 1.12 (-9 -n)`.
- **Flags Blood:** `0 unsafe`, `caps: []` nos kernels, overflow checks padrão da Blood ligados (`@overflow(wrap)` só nos helpers FNV-1a). Nativo: `--release --opt 3 --lto thin`. WASM speed: `--release --opt 3 --emit cdylib --target wasm32-unknown-unknown`. WASM size: `--release --opt z` (+ `wasm-opt -Oz`).
- **Flags Rust:** `opt-level = 3`, `lto = "fat"`, `codegen-units = 1`, `panic = "abort"`, `strip = "symbols"`. WASM32: `+simd128`, `--stack-first`, `-zstack-size=1048576` (mesmo padrão do `bench/wasm` oficial da Blood). Size: `CARGO_PROFILE_RELEASE_OPT_LEVEL=z` (+ `wasm-opt -Oz`). Crates upstream compiladas dos checkouts reais em `_upstream/` com `default-features = false` + apenas features puras equivalentes.
- **Protocolo ABBA & Anti-Cheat (`_bench/run-all.mjs`):**
  1. Mesma `fixture.bin` determinística (SHA-256 verificado) carregada fora do timer.
  2. Checksum FNV-1a 64-bit (`P = 0x0100000001b3`, `FNV0 = 0xcbf29ce484222325`) **exatamente igual** em Blood Native, Rust Native, Blood WASM e Rust WASM (hard fail em 1 bit de diferença).
  3. Calibração automática de `iters` para ≥ 25 ms/amostra; **Liveness gate `5×`** (`T(5·iters)/T(iters) ∈ [3.2, 7.0]`) validado separadamente para cada binário.
  4. **15 amostras ABBA** no nativo (2 warmups internos + medição in-process via `std.perf.now_ns()` vs `Instant::now()`) e **21 amostras ABBA** no WASM32 (5 warmups + Node V8). Reportamos a **mediana** por chamada.

## 1. Velocidade Nativa Linux x86_64, Peak RSS, Binário ELF e Tempo de Build (14/14)

| # | Benchmark | Fixture | Blood ms/call | Rust ms/call | Mais rápido | Blood RSS | Rust RSS | Blood ELF | Rust ELF | Δ ELF | Build B / R |
|---|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---|
| 01 | `01-minijinja` | 10.7 KiB | 3.422 | 0.394 | Rust 8.68× | 3228 KiB | 3500 KiB | 680.5 KiB | 1256.4 KiB | -46% | 6.0s / 18.2s |
| 02 | `02-jsonschema` | 215.3 KiB | 2.025 | 0.822 | Rust 2.46× | 4036 KiB | 7196 KiB | 1318.7 KiB | 5870.7 KiB | -78% | 13.3s / 94.7s |
| 03 | `03-cel` | 16.6 KiB | 4.333 | 5.845 | **Blood 1.35×** | 2972 KiB | 5176 KiB | 1146.7 KiB | 2919.2 KiB | -61% | 8.7s / 24.6s |
| 04 | `04-xlsx` | 33.1 KiB | 2.014 | 2.072 | **Blood 1.03×** | 3732 KiB | 4580 KiB | 881.1 KiB | 2052.6 KiB | -57% | 8.3s / 33.9s |
| 05 | `05-mail-parser` | 557.7 KiB | 2.299 | 0.681 | Rust 3.37× | 2432 KiB | 2792 KiB | 306.6 KiB | 702.0 KiB | -56% | 4.6s / 11.2s |
| 06 | `06-web-feeds` | 247.4 KiB | 1.006 | 3.558 | **Blood 3.54×** | 3780 KiB | 6432 KiB | 702.8 KiB | 2883.9 KiB | -76% | 8.4s / 26.7s |
| 07 | `07-sqlparser` | 99.5 KiB | 1.383 | 5.801 | **Blood 4.20×** | 2164 KiB | 4280 KiB | 405.9 KiB | 2575.5 KiB | -84% | 4.7s / 42.6s |
| 08 | `08-taffy` | 12.9 KiB | 0.431 | 0.329 | Rust 1.31× | 2468 KiB | 2708 KiB | 344.1 KiB | 673.4 KiB | -49% | 4.5s / 12.4s |
| 09 | `09-rrule` | 3.8 KiB | 2.334 | 1.854 | Rust 1.26× | 2212 KiB | 5160 KiB | 396.1 KiB | 3285.4 KiB | -88% | 5.4s / 13.0s |
| 10 | `10-acp` | 153.8 KiB | 1.063 | 1.578 | **Blood 1.48×** | 3004 KiB | 3296 KiB | 1090.3 KiB | 1434.4 KiB | -24% | 5.6s / 46.1s |
| 11 | `11-tantivy` | 120.4 KiB | 2.375 | 4.156 | **Blood 1.75×** | 4224 KiB | 16068 KiB | 783.0 KiB | 4445.4 KiB | -82% | 5.8s / 77.9s |
| 12 | `12-oxc-parser` | 198.8 KiB | 1.709 | 1.080 | Rust 1.58× | 12176 KiB | 4852 KiB | 423.3 KiB | 1285.9 KiB | -67% | 1.9s / 35.5s |
| 13 | `13-geo-rstar` | 147.4 KiB | 3.015 | 1.404 | Rust 2.15× | 2700 KiB | 3236 KiB | 192.9 KiB | 344.9 KiB | -44% | 3.7s / 10.9s |
| 14 | `14-xml-encoding` | 456.2 KiB | 1.784 | 1.249 | Rust 1.43× | 6592 KiB | 4168 KiB | 417.6 KiB | 533.0 KiB | -22% | 2.7s / 6.7s |

## 2. Velocidade WASM32 (`wasm32-unknown-unknown`, Node v22 V8, 0 host imports)

| # | Benchmark | Blood WASM ms/call | Rust WASM ms/call | Mais rápido (WASM) | Status Rust WASM freestanding |
|---|---|---:|---:|---|---|
| 01 | `01-minijinja` | 7.646 | 0.681 | Rust 11.23× | OK (0 host imports) |
| 02 | `02-jsonschema` | 5.195 | N/A | **Só Blood roda** | Falha gate: 6 host imports (`wasm-bindgen` / `getRandomValues`) |
| 03 | `03-cel` | 10.427 | 11.025 | **Blood 1.06×** | OK (0 host imports) |
| 04 | `04-xlsx` | 3.272 | N/A | **Só Blood roda** | Falha gate: 9 host imports (`wasm-bindgen` / `Date.now`) |
| 05 | `05-mail-parser` | 3.413 | 0.958 | Rust 3.56× | OK (0 host imports) |
| 06 | `06-web-feeds` | 1.842 | N/A | **Só Blood roda** | Não compila (`uuid` exige feature `js`/`getrandom`) |
| 07 | `07-sqlparser` | 2.705 | 7.135 | **Blood 2.64×** | OK (0 host imports) |
| 08 | `08-taffy` | 0.829 | 0.499 | Rust 1.66× | OK (0 host imports) |
| 09 | `09-rrule` | 4.799 | N/A | **Só Blood roda** | Falha gate: 11 host imports (`wasm-bindgen` / `getTimezoneOffset`) |
| 10 | `10-acp` | 1.734 | 2.216 | **Blood 1.28×** | OK (0 host imports) |
| 11 | `11-tantivy` | 4.183 | N/A | **Só Blood roda** | Não compila (`uuid` + `getrandom` exigem `wasm_js`) |
| 12 | `12-oxc-parser` | 3.224 | 1.001 | Rust 3.22× | OK (0 host imports) |
| 13 | `13-geo-rstar` | 3.231 | 2.361 | Rust 1.37× | OK (0 host imports) |
| 14 | `14-xml-encoding` | 3.509 | 1.395 | Rust 2.51× | OK (0 host imports) |

## 3. Tamanho de Pacote WASM32 (raw e `gzip -9 -n`)

| # | Benchmark | Blood `speed` raw / gz | Rust `speed` raw / gz | Δ `speed` gz | Blood `size+Oz` raw / gz | Rust `size+Oz` raw / gz | Δ `Oz` gz |
|---|---|---:|---:|---:|---:|---:|---:|
| 01 | `01-minijinja` | 562.1 / **201.0** KiB | 938.3 / 314.4 KiB | -36% | 412.4 / **167.0** KiB | 569.5 / 229.3 KiB | -27% |
| 02 | `02-jsonschema` | 1151.6 / **402.7** KiB | N/A | — | 704.4 / **289.9** KiB | N/A | — |
| 03 | `03-cel` | 919.9 / **334.7** KiB | 1918.8 / 584.4 KiB | -43% | 601.6 / **260.7** KiB | 1386.8 / 493.5 KiB | -47% |
| 04 | `04-xlsx` | 758.1 / **273.6** KiB | N/A | — | 445.0 / **213.4** KiB | N/A | — |
| 05 | `05-mail-parser` | 181.3 / **68.9** KiB | 401.8 / 134.0 KiB | -49% | 135.8 / **59.2** KiB | 334.1 / 121.0 KiB | -51% |
| 06 | `06-web-feeds` | 570.8 / **219.2** KiB | N/A | — | 370.3 / **167.6** KiB | N/A | — |
| 07 | `07-sqlparser` | 340.9 / **88.0** KiB | 2699.8 / 729.5 KiB | -88% | 136.7 / **51.0** KiB | 1345.2 / 464.2 KiB | -89% |
| 08 | `08-taffy` | 205.9 / **83.8** KiB | 344.7 / 117.3 KiB | -29% | 122.7 / **57.3** KiB | 244.6 / 96.5 KiB | -41% |
| 09 | `09-rrule` | 291.4 / **92.5** KiB | N/A | — | 178.0 / **67.9** KiB | N/A | — |
| 10 | `10-acp` | 1091.2 / **259.5** KiB | 1006.7 / 295.0 KiB | -12% | 516.9 / **169.8** KiB | 662.2 / 222.0 KiB | -24% |
| 11 | `11-tantivy` | 536.2 / **178.1** KiB | N/A | — | 302.7 / **124.5** KiB | N/A | — |
| 12 | `12-oxc-parser` | 327.4 / **115.2** KiB | 1023.8 / 313.2 KiB | -63% | 168.5 / **78.5** KiB | 524.4 / 217.5 KiB | -64% |
| 13 | `13-geo-rstar` | 53.4 / **21.8** KiB | 72.1 / 29.6 KiB | -26% | 34.8 / **17.1** KiB | 61.7 / 27.9 KiB | -39% |
| 14 | `14-xml-encoding` | 159.5 / **82.4** KiB | 263.2 / 162.8 KiB | -49% | 135.1 / **79.0** KiB | 225.0 / 155.1 KiB | -49% |

## 4. Stage A — `blood test --engine native` nas 14 Bibliotecas (LLVM x86_64)

| # | Repositório | Exit | Tempo total | Resultado literal |
|---|---|---:|---:|---|
| 01 | `01-minijinja` | 0 | 2.12s | `ok listed=0 picked=38 executed=38 passed=38 failed=0 skipped=0 refused=0` |
| 02 | `02-jsonschema` | 0 | 5.23s | `ok listed=0 picked=286 executed=286 passed=286 failed=0 skipped=0 refused=0` |
| 03 | `03-cel` | 0 | 2.99s | `ok listed=0 picked=25 executed=25 passed=25 failed=0 skipped=0 refused=0` |
| 04 | `04-xlsx` | 0 | 2.48s | `ok listed=0 picked=18 executed=18 passed=18 failed=0 skipped=0 refused=0` |
| 05 | `05-mail-parser` | 0 | 0.92s | `ok listed=0 picked=39 executed=39 passed=39 failed=0 skipped=0 refused=0` |
| 06 | `06-web-feeds` | 0 | 2.31s | `ok listed=0 picked=36 executed=36 passed=36 failed=0 skipped=0 refused=0` |
| 07 | `07-sqlparser` | 0 | 1.70s | `ok listed=0 picked=51 executed=51 passed=51 failed=0 skipped=0 refused=0` |
| 08 | `08-taffy` | 0 | 2.62s | `ok listed=0 picked=235 executed=235 passed=235 failed=0 skipped=0 refused=0` |
| 09 | `09-rrule` | 0 | 2.35s | `ok listed=0 picked=68 executed=68 passed=68 failed=0 skipped=0 refused=0` |
| 10 | `10-acp` | 0 | 3.59s | `ok listed=0 picked=34 executed=34 passed=34 failed=0 skipped=0 refused=0` |
| 11 | `11-tantivy` | 0 | 1.53s | `ok listed=0 picked=28 executed=28 passed=28 failed=0 skipped=0 refused=0` |
| 12 | `12-oxc-parser` | 0 | 0.95s | `ok listed=0 picked=41 executed=41 passed=41 failed=0 skipped=0 refused=0` |
| 13 | `13-geo-rstar` | 0 | 1.34s | `ok listed=0 picked=26 executed=26 passed=26 failed=0 skipped=0 refused=0` |
| 14 | `14-xml-encoding` | 0 | 0.93s | `ok listed=0 picked=24 executed=24 passed=24 failed=0 skipped=0 refused=0` |

## 5. Notas Técnicas Honestas & Nuances de Cada Resultado

Para evitar qualquer interpretação enganosa ou hype ao publicar esses números:

- **Por que Blood venceu com folga em `07-sqlparser` (4,20×), `06-web-feeds` (3,54×), `11-tantivy` (1,75×), `10-acp` (1,48×), `03-cel` (1,35×) e `04-xlsx` (1,03×)?**
  - `07-sqlparser`: `apache/datafusion-sqlparser-rs` carrega enum AST gigantesco cobrindo >15 dialetos completos (Snowflake, BigQuery, Hive, DuckDB, ClickHouse, MSSQL...), causando alto footprint de pilha/alocação e binário 6,3× maior; nossa implementação cobre PostgreSQL/Generic/MySQL/SQLite com AST compacto.
  - `06-web-feeds`: `feed-rs` usa parser XML baseado em eventos com alocações intermediárias e `uuid`/`chrono`; nossa `web_feeds` usa `pkg/xml` oficial da Blood diretamente com menos alocações.
  - `11-tantivy`: **ressalva importante** — o workload cria um `RamDirectory`, indexa 400 documentos, faz `commit()` e executa 30 queries por chamada. O `IndexWriter` do Tantivy Rust reserva uma arena fixa de 15 MB + infraestrutura de segmentos/colunar pensada para índices multi-GB em disco (`mmap`), o que domina no cenário efêmero/embarcado (4,2 MB vs 16,1 MB RSS); em índices gigantes persistentes em disco com SIMD bitpacking, o Tantivy Rust tende a liderar.
  - `10-acp` e `03-cel`: `std.json` + `pkg/regex` da Blood são bem enxutos, enquanto `cel-rust` usa `Arc`/alocações pesadas por expressão e `serde_json` + enum tagged do ACP faz mais cópias.
- **Por que Rust venceu com folga em `01-minijinja` (8,68× nat / 11,23× WASM) e `05-mail-parser` (3,37× / 3,56×)?**
  - `01-minijinja`: `mitsuhiko/minijinja` compila templates para uma VM de bytecode flat com saída em buffer único e `Cow<str>` zero-copy; nosso port em Blood hoje interpreta a AST diretamente com alocações de `str`/`Value` por nó. Há espaço óbvio para otimização futura (compilador de bytecode + buffer compartilhado) se virar prioridade.
  - `05-mail-parser`: `stalwartlabs/mail-parser` usa tabelas bitmask zero-copy sobre `&[u8]` altamente tunadas; nosso port ainda materializa strings em mais etapas.
  - `12-oxc-parser` (1,58× nat / 3,22× WASM) e `14-xml-encoding` (1,43× / 2,51×): ficar dentro de ~1,4×–1,6× no nativo contra `oxc_parser` (arena bumpalo + `unsafe`) e `encoding_rs` (SIMD do Firefox + `unsafe`), usando **`0 unsafe`** e gerando WASM 49%–64% menor, é um resultado excelente.
- **Nota sobre `wasm32-unknown-unknown` nos 5 crates Rust `N/A`:**
  - As 5 falhas do Rust são **restrições reais do ecossistema Rust em freestanding `wasm32-unknown-unknown` (0 host imports)**: `jsonschema` puxa `getrandom`/`wasm-bindgen` via `ahash`, `rust_xlsxwriter` puxa `js_sys::Date::now` na feature `wasm` (timestamp ZIP), `feed-rs` puxa `uuid` v4, `rrule` puxa `chrono` `Date::getTimezoneOffset`, e `tantivy` puxa `uuid`/`getrandom`/`threads`. Todos rodam em browser **se** acompanhados de glue JS (`wasm-bindgen`), mas **não** como módulo WASM puro sem imports de host (ex.: Cloudflare Workers / Wasmtime / sandbox puro). Todas as 14 bibliotecas Blood rodam com **`0` host imports** por causa do sistema de capacidades (`caps: []`).

## 6. Auditoria Anti-Cheat (Checksums & Liveness)

| # | Benchmark | Checksum FNV-1a (Blood == Rust) | Nativo `iters` | Liveness `5×` (B / R) | WASM `iters` | Liveness `5×` (B / R) | Fixture SHA-256 (16 hex) |
|---|---|---|---:|---|---:|---|---|
| 01 | `01-minijinja` | `4073554972409097289` | 85 | 4.90× / 5.00× | 33 | 5.01× / 5.03× | `d89f72f8912b175e` |
| 02 | `02-jsonschema` | `9158523795230749171` | 41 | 5.06× / 4.88× | 5 | 6.19× / N/A | `40d3a6f97fa92515` |
| 03 | `03-cel` | `4899110383177890573` | 9 | 5.01× / 5.09× | 4 | 5.02× / 4.90× | `d090b049476e21ab` |
| 04 | `04-xlsx` | `9039308389520123502` | 17 | 5.06× / 5.01× | 7 | 4.70× / N/A | `888d5ccaad856e1c` |
| 05 | `05-mail-parser` | `1339984523120199110` | 56 | 5.08× / 5.04× | 21 | 4.96× / 4.94× | `1548ed2f0a7ab82d` |
| 06 | `06-web-feeds` | `11895379030403205374` | 36 | 4.89× / 4.90× | 11 | 4.72× / N/A | `77a90a5796aebdae` |
| 07 | `07-sqlparser` | `3399852600299746296` | 24 | 4.95× / 4.38× | 11 | 4.64× / 5.02× | `2d224a8f750f7a31` |
| 08 | `08-taffy` | `12743746392953004823` | 85 | 5.24× / 5.25× | 46 | 4.90× / 4.98× | `d36498e9dc9f89e3` |
| 09 | `09-rrule` | `18275278854181473741` | 20 | 5.23× / 5.06× | 8 | 5.18× / N/A | `fbd77d2619102801` |
| 10 | `10-acp` | `1982380804412112049` | 35 | 5.09× / 5.01× | 16 | 5.13× / 4.94× | `796847a35eb92ae6` |
| 11 | `11-tantivy` | `14535089998324763215` | 16 | 5.24× / 5.52× | 8 | 4.84× / N/A | `1f7ec87b962b57a1` |
| 12 | `12-oxc-parser` | `14394244225588053360` | 34 | 5.11× / 5.05× | 25 | 4.79× / 4.97× | `2ccbad5eb4dedb3e` |
| 13 | `13-geo-rstar` | `18269501684986241359` | 24 | 4.67× / 4.72× | 13 | 4.95× / 4.94× | `2c56b4dc9bc71e2a` |
| 14 | `14-xml-encoding` | `16524075912614515572` | 24 | 4.71× / 4.85× | 30 | 4.82× / 4.96× | `fd97decd2b725422` |

## Como Reproduzir

```bash
# 1. Buildar a imagem Docker (Ubuntu 24.04 + Clang 18 + LLD/wasm-ld + Rust 1.101 + Node 22 + wasm-opt)
docker build -t blood-libs-bench:latest _bench

# 2. Rodar Stage A (blood test --engine native nos 14 repositórios)
docker run --rm -v "$(pwd):/work" blood-libs-bench:latest bash /work/_bench/run-native-tests.sh

# 3. Rodar os 14 benchmarks Blood vs Rust (Nativo + WASM32 + size + RSS + anti-cheat)
docker run --rm -v "$(pwd):/work" -v blood-bench-cargo:/usr/local/cargo/registry -v blood-bench-target:/tmp/cargo-target blood-libs-bench:latest node /work/_bench/run-all.mjs
```
