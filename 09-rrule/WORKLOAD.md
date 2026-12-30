# 09-rrule — RFC 5545 Recurrence Rule Parsing & Materialization

## Libraries Compared
- **Blood:** `rrule` (`../09-rrule`, `caps: []`, `0 unsafe`, pure built-in IANA DST database)
- **Rust:** `rrule` `0.14.0` (`../../../09-rrule/_upstream/rrule/rrule`, `default-features = false`, backed by `chrono` 0.4 + `chrono-tz` 0.10 + `regex`)

## Fixture (`fixture.bin`)
Generated deterministically by `gen_fixture.mjs`: **36 RFC 5545 `RRuleSet` blocks** separated by a single NUL byte (`0x00`), covering:
- Frequencies: `DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`, and `HOURLY` (capped at 200)
- Modifiers: `INTERVAL`, `COUNT`, `UNTIL` (UTC), `WKST`, `BYDAY` (plain & ordinal), `BYMONTH`, `BYMONTHDAY` (positive & negative), `BYYEARDAY` (including leap day 366), `BYWEEKNO` (mid-year ISO weeks), `BYSETPOS` (`1`, `-1`), `BYHOUR`, `BYMINUTE`
- Multi-line `RRuleSet` features: multiple disjoint `RRULE`s, `EXDATE` (UTC and zoned), `RDATE` (non-overlapping with `RRULE` occurrences)
- Timezones & DST: UTC (`Z`), `America/New_York` (including a spring-forward gap at `02:22:10`), `Europe/Berlin` (multiple EU DST transitions), and `America/Sao_Paulo` (post-2019 UTC-3)

## Workload (`one_call`)
1. Split `data` on `0x00` into non-empty UTF-8 blocks.
2. Parse each block into an `RRuleSet` (`rrule.RRuleSet.parse` / `str::parse::<rrule::RRuleSet>`).
3. Materialize occurrences with `set.all(200)`.
4. Fold `dates.len()` and every occurrence's UTC Unix timestamp (`dt.timestamp() as u64`) into FNV-1a.

## Checksum Formula
```text
h = FNV0
for each non-empty NUL-separated block:
    dates = parse(block).all(200).dates
    h = mix(h, dates.len() as u64)
    for dt in dates:
        h = mix(h, dt.timestamp() as u64)
h = mix(h, block_count)
if h == REJECTED { h ^ 1 } else { h }
```

## Notes on Parity & `wasm32-unknown-unknown`
- Rules are chosen to stay strictly within the intersection of RFC 5545 behavior agreed upon by both Blood `rrule` and Rust `rrule` 0.14 (avoiding upstream 0.14 bugs such as January `BYWEEKNO=1/53` spillover, mixed plain+ordinal `BYDAY`, duplicate `RDATE`/`RRULE` merging, and pre-2019 historical Brazil DST overrides).
- **WASM32 note:** Blood `rrule` compiles freestanding to `wasm32-unknown-unknown` with 0 host imports. Upstream Rust `rrule` 0.14 declares `chrono = "0.4.39"` without `default-features = false` in its own `Cargo.toml`, which enables `chrono/wasmbind` (`js-sys`/`wasm-bindgen`) for `Tz::Local` on `wasm32-unknown-unknown`. If LLVM/LTO leaves any `wasm-bindgen` host imports reachable in Rust's `.wasm`, `run-all.mjs` records `rust_wasm_unsupported_reason` and completes the native duel plus Blood WASM benchmarks.
