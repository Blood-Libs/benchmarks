# 30-promql Benchmark Workload (Prometheus PromQL Parse + Validate + Format + Prettify)

## Libraries Compared
- **Blood:** `promql` `v0.1.0` (`caps: []`, `0 unsafe`, official `regex` dep only) — `promql.parse`, `expr.value_type()`, `promql.format`, `promql.prettify`.
- **Rust:** `promql-parser` `0.11.2` (`GreptimeTeam/promql-parser`) — `promql_parser::parser::parse`, `expr.value_type()`, `expr.to_string()`, `expr.prettify()`.

## Fixture (`fixture.bin`)
180 realistic production PromQL queries (~21 KiB) covering `histogram_quantile`, `rate`/`irate`/`increase`/`deriv`/`predict_linear`/`changes`, `label_replace`, subqueries (`[15m:30s]`, `[30m:1m]`), `@ start()`/`@ end()`/`offset`, binary vector matching (`on`/`ignoring`/`group_left`/`bool`/`unless`/`and`/`or`), all major aggregations (`sum`/`topk`/`quantile`/`count_values` with `by`/`without`), regex matchers (`=~`), and arithmetic precedence (`-2 ^ 3`).

## Parity Checksum (FNV-1a 64-bit)
For every query:
1. Parse and semantically validate into a typed PromQL AST.
2. Mix `expr.value_type()` (`Vector=1`, `Matrix=2`, `Scalar=3`, `String=4`).
3. Format canonically (`format(expr)` / `expr.to_string()`) and fold every UTF-8 byte into FNV-1a (`0x0100_0000_01b3`).
4. Prettify (`prettify(expr)` / `expr.prettify()`) and fold every UTF-8 byte into FNV-1a.
