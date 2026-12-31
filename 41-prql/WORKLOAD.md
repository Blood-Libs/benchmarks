# 41-prql Benchmark Workload (PRQL 0.13+ to Multi-Dialect SQL Compilation)

## Libraries Compared
- **Blood:** `prql` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `prql.compile_with(src, prql.Options.default().with_format(false).with_signature(false))`.
- **Rust:** `prqlc` `0.13.15` (`PRQL/prql`, path `../../../41-prql/_upstream/prql/prqlc/prqlc`, `default-features = false` to disable CLI/clap/notify/walkdir/minijinja/serde_yaml) — `prqlc::compile(src, &prqlc::Options::default().no_format().no_signature())`.

Both compilers use `Target::Sql(None)` (`format: false`, `signature_comment: false`) so each query's `prql target:sql.<dialect>` header selects its SQL target dialect during both semantic resolution and code generation.

## Fixture (`fixture.bin`)
**35** realistic analytics/BI PRQL queries separated by `\x00` (`12,956` bytes total, SHA-256 `2a95f593339dd18ac28fe129d90c171ac1b10f8a0dc07eac0e466166a4329495`), covering:
- **23 `sql.postgres` queries (Q01–Q23):**
  - Core pipelines: `from`, compound `filter` (`==`, `!=`, `>`, `>=`, `<`, `<=`, `&&`, `||`, `== null`, `!= null`, `in [...]`, `in a..b` -> `BETWEEN`), chained `derive` arithmetic (`+`, `-`, `*`, `%`, `//` -> `TRUNC`, `math.round` -> `::numeric`, `math.abs`, `math.floor`, `math.ceil`, `math.sqrt`, `**` -> `POW`), explicit `select`, multi-column `sort` (`+`/`-`), `take N` & `take a..b` (`LIMIT`/`OFFSET`), `$1`/`$2` query params, `as REAL` (`CAST`).
  - Grouping & aggregation: multi-key `group` + `aggregate` (`count`, `count_distinct`, `sum`, `average`, `min`, `max`, `stddev`, `all`, `any`, `concat_array`), post-aggregate `filter` (`HAVING`), conditional pivot `sum (case [...])`.
  - Joins: `join side:inner` (self-equality `==col` and explicit `a.k == b.k`), `join side:left` anti-join (`IS NULL`), 3-table star-schema (`INNER` + `LEFT OUTER`).
  - CTEs & set ops: single `let` CTE, two `let` CTEs joined with `LEFT OUTER JOIN`, `into` CTE funnel, inline `append` (`UNION ALL`).
  - User-defined functions: scalar `let` constants, positional & named-default functions (`rate:0.08`), piped text/math helpers, and partial-application transform wrappers (`let top_n = n -> take n`).
  - Conditionals & nulls: multi-branch `case [...]` (with explicit `true =>` default and implicit `ELSE NULL`), chained `??` (`COALESCE`), `f"..."` (`CONCAT`), `text.trim`/`lower`/`upper`/`starts_with`/`extract` (`SUBSTR`)/`length` (`CHAR_LENGTH`).
  - Window & deduplication: global ordered `row_number`/`rank`/`rank_dense`/`lag`/`lead`, partitioned `window expanding:true` (`sum`/`count`), `window rolling:7` / `rows:-2..2` / `range:-7..0`, partitioned top-3 via named CTE + `row_number`, and Postgres native `SELECT DISTINCT ON (...)`.
  - Dates/intervals/regex: `DATE`, `TIMESTAMPTZ`, `CURRENT_TIMESTAMP` (`date.now`), `INTERVAL '7 DAY'`, `DATE_TRUNC`, `TO_CHAR` (`date.to_text`), `~` regex (`~=`).
- **4 `sql.sqlite` queries (Q24–Q27):** `||` string concat (`f"..."`, `LIKE '%' || ... || '%'`), `REGEXP`, `LENGTH`, `SUBSTRING`, `DATE()`/`DATETIME()`/`DATETIME(col, '+N days')`, unbounded `take 51..` (`LIMIT 9223372036854775807 OFFSET 50`), `GROUP_CONCAT`, `MIN(...) > 0` (`all`), `MAX(...) > 0` (`any`), `LEFT OUTER JOIN`, `COALESCE`, integer division `//` (`CAST(ABS(... * 1.0 / 12) AS INTEGER) * SIGN(...) * SIGN(12)`), `CASE`.
- **4 `sql.mysql` queries (Q28–Q31):** backtick quoting (`` `order` ``, `` `my col` ``), `NOW()`, `REGEXP_LIKE(..., 'c')`, `MOD`, `CHAR_LENGTH`, `DATE_FORMAT`, `TIMESTAMPDIFF`, `INTERVAL 30 DAY`, unbounded `take 101..`, `INNER JOIN` + `group`/`aggregate` + `ROUND(..., 2)` + `HAVING`, `let` CTE + `CASE` + partitioned expanding window `SUM`.
- **4 `sql.duckdb` queries (Q32–Q35):** `DATE_TRUNC`, `strftime`, `datediff`, `INTERVAL 14 DAY`, `REGEXP_MATCHES`, `LENGTH`, `TRUNC` (`//`), `INNER JOIN` + native `SELECT DISTINCT ON (...)`, `let` CTE + partitioned expanding window (`sum`/`row_number`/`lag`), `SELECT DISTINCT` in named CTE + user-defined function + outer `sort`/`take`.

## Parity Strategy & Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

### Structural Parity Guarantees (Zero Auto-CTE or Dialect-Paren Drift)
All 35 queries were audited against upstream `prqlc` snapshots (`tests/integration/snapshots/`, `tests/integration/sql.rs`, `src/sql/std.sql.prql`, `src/sql/pq/anchor.rs`, `src/sql/pq/postprocess.rs`) and Blood `prql` (`resolve.blood`, `sql.blood`) so both compilers emit **100% structurally identical SQL**:
1. Lowercase ASCII non-keyword identifiers (plus explicit backtick-quoted `` `order` `` / `` `my col` `` on MySQL where both compilers quote identically).
2. Explicit named `let` / `into` CTEs whenever splitting pipelines (preventing anonymous `table_0`/`table_1` numbering or column-pruning divergence), with `group` keys listed first in `select` (matching `prqlc`'s `[by, all_except(by)]` frame order) and without `sort` inside CTEs.
3. Canonical transform ordering (`from` -> `join` -> `filter` -> `derive`/`group`/`aggregate` -> `HAVING filter` -> `select` -> `sort` -> `take`), keeping every `sort` key inside `select` and avoiding non-aggregate derived sort aliases.
4. No dialect-specific outer-parenthesized `/` (`div_f`) or MySQL `DIV` (`prqlc`'s `std.sql.prql` wraps `({l} * 1.0 / {r:12})` in extra outer parens whereas Blood `prql` emits `{l} * 1.0 / {r}`); integer division `//` is exercised on Postgres/DuckDB (`TRUNC(a / b)`) and SQLite (`CAST(ABS(...) AS INTEGER) * SIGN(...) * SIGN(...)`), and `%` on Postgres/MySQL (`MOD`).
5. Explicit parentheses on chained `??` (`(a ?? b) ?? c`) and no non-upstream extensions (e.g., `sort nulls:last`).

### Canonical SQL Token Fold (`fold_sql_canonical`)
To eliminate harmless whitespace and keyword/boolean-casing differences (e.g., `COALESCE(BOOL_AND(...), TRUE)` in `prqlc`'s `std.sql.prql` vs lowercase `true` in Blood `prql`) while preserving full sensitivity to every SQL keyword, identifier, dialect function, literal, quote style, operator, and grouping token:

For each `\x00`-delimited query in `data`:
1. Decode UTF-8 and compile with `format: false`, `signature_comment: false`; return `REJECTED` on any decode error, compilation error, or empty SQL output.
2. Tokenize the emitted SQL bytes in a single zero-allocation pass (skipping ASCII whitespace `' '`, `'\t'`, `'\n'`, `'\r'`):
   - Tag `1`: single-quoted string literal (`'...'` with `''` escapes) — length + exact bytes (case & spaces preserved).
   - Tag `2`: quoted identifier (`"..."` or `` `...` `` with doubled-quote escapes) — length + exact bytes (quote delimiter preserved).
   - Tag `3`: SQL keyword or unquoted identifier (`[A-Za-z_][A-Za-z0-9_]*`) — length + ASCII-uppercased bytes.
   - Tag `4`: numeric literal (`[0-9][0-9.]*`) — length + exact bytes.
   - Tag `5`: single SQL operator / punctuation byte — exact byte.
   - Mix `tok_count` into `h`.
3. Reject if `query_count == 0`, then return `mix(h, query_count)`.

Verified reference checksum on `fixture.bin` (35 queries, verified in Blood VM and against independent `prqlc` 0.13.15 oracle):
- **`0x21b108b0b5149d8e`** (`2427731229174701454`)

## WASM32 Compatibility
- **Blood:** `prql` (`caps: []`, `0 unsafe`, 0 external deps) compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust:** `prqlc` `0.13.15` with `default-features = false` disables the `cli` feature (omitting `clap`, `clio`, `notify`, `walkdir`, `minijinja`, `serde_yaml`, `anyhow`, `color-eyre`) — the exact configuration used by upstream `prqlc/bindings/js`. Note that `prqlc` depends unconditionally on `chrono` (`0.4.46` in upstream `Cargo.lock`), whose default features include `wasmbind` (`js-sys`/`wasm-bindgen`) on `wasm32`, though `prqlc` only uses `chrono::format` (no wall-clock calls). If fat LTO eliminates all JS imports, both freestanding WASM32 builds run head-to-head with 0 host imports; otherwise `run-all.mjs` automatically classifies Rust WASM as `wasm_rust_unsupported` while running the native duel and Blood freestanding WASM measurement normally.
