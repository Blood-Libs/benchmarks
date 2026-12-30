# 07-sqlparser — Benchmark Workload

Compara a biblioteca Blood `sqlparser` (`07-sqlparser`) contra o upstream Rust `apache/datafusion-sqlparser-rs` `v0.64.0` (`07-sqlparser/_upstream/sqlparser`, `default-features = false, features = ["std"]`).

## O que mede

`fixture.bin` contém **180 queries SQL PostgreSQL reais** separadas por NUL (`\x00`), geradas deterministicamente por `gen_fixture.mjs` em 12 famílias (15 variações parametrizadas cada):

0. `WITH` multi-CTE + `INNER JOIN`/`LEFT JOIN` + `GROUP BY` + `HAVING` + `ORDER BY ... NULLS LAST` + `LIMIT`/`OFFSET`
1. `WITH RECURSIVE` + `UNION ALL` + `FILTER (WHERE ...)` + cast `::NUMERIC(12, 2)` + `RANK() OVER (...)`
2. `WINDOW` nomeada + múltiplos frames (`ROWS BETWEEN`, `RANGE BETWEEN`) + `CASE WHEN`
3. `DISTINCT ON (...)` + subqueries escalares, `IN (SELECT ...)` e `EXISTS (SELECT ...)` + `ILIKE` + placeholders `$1`/`$2`
4. Operadores JSONB (`->`, `->>`, `#>>`, `@>`, `?`) + `ARRAY[...]` + `&&` + `STRING_AGG(... ORDER BY ...)`
5. `UNION ALL` em subquery derivada + `EXTRACT(QUARTER FROM ...)` + `CASE WHEN`
6. `LEFT JOIN LATERAL (...) ON true` + `BETWEEN` + `IS NOT DISTINCT FROM` + `FOR UPDATE SKIP LOCKED`
7. `INSERT INTO ... VALUES (...), (...) ON CONFLICT (...) WHERE ... DO UPDATE SET ... WHERE ... RETURNING ...`
8. `INSERT INTO ... SELECT ... JOIN ... ON CONFLICT (...) DO NOTHING RETURNING ...`
9. `UPDATE ... AS o SET ... CASE WHEN ... FROM ... AS p WHERE ... RETURNING ...`
10. `DELETE FROM ... USING ... WHERE ... IN (SELECT ...) RETURNING ...`
11. `CREATE TABLE IF NOT EXISTS ...` com `BIGSERIAL PRIMARY KEY`, `REFERENCES ... ON DELETE CASCADE`, `CHECK`, `NUMERIC(10, 4)`, `TEXT[]`, `JSONB`, `TIMESTAMP WITH TIME ZONE` e `CONSTRAINT`s de tabela

## Fórmula do checksum (`one_call`)

Inicializa `h = FNV0` (`0xcbf29ce484222325`) e `query_count = 0`. Para cada fatia não-vazia entre bytes `0x00`:

1. Valida UTF-8 e parseia com `PostgreSqlDialect` (`sqlparser.parse_sql(.PostgreSql, sql)` / `Parser::parse_sql(&PostgreSqlDialect {}, sql)`); qualquer erro retorna `REJECTED`.
2. `h = mix(h, stmts.len())`.
3. Para cada `Statement` em `stmts`, dobra a tag discriminante canônica + contagens estruturais:
   - `Query` → tag `1`, `cte_tables.len()`, `count_set_expr(body)` (`Select` → `projection.len()`, `SetOperation` → `left + right`, `Query` → recursivo, `Values` → `rows.len()`)
   - `Insert` → tag `2`, `columns.len()`, `returning.len()`
   - `Update` → tag `3`, `assignments.len()`, `returning.len()`
   - `Delete` → tag `4`, `returning.len()`
   - `CreateTable` → tag `5`, `columns.len()`, `constraints.len()`
   - `CreateIndex` = 6, `AlterTable` = 7, `Drop` = 8, `CreateView` = 9, `StartTransaction` = 10, `Commit` = 11, `Rollback` = 12, `Savepoint` = 13, `ReleaseSavepoint` = 14, `Explain` = 15.
4. Incrementa `query_count`. Ao final: se `query_count == 0` retorna `REJECTED`; senão `h = mix(h, query_count)` (e `h ^ 1` se colidir com `REJECTED`).

## Notas de Features / WASM32

- Rust usa `default-features = false, features = ["std"]`, omitindo `recursive-protection` (que puxa a crate `recursive`/`stacker` com código C incompatível com `wasm32-unknown-unknown` freestanding). A única dependência restante é `log = "0.4"`: **100% compatível com nativo e `wasm32-unknown-unknown` com 0 host imports**.
- Blood usa `caps: []` e `0 unsafe` com guarda explícita `MAX_RECURSION_DEPTH = 128`.
