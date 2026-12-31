# 51-ini Benchmark Workload (Standard INI Parsing & Canonical Section/Key Traversal)

## Libraries Compared
- **Blood:** `ini` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `ini.parse_opt(src, ini.ParseOption.rust_ini())`, iterating all sections (`Ini.iter()`) and properties (`Properties.iter()`).
- **Rust:** `rust-ini` `0.21.3` (`zonyitoo/rust-ini`, path `../../../51-ini/_upstream/rust-ini`, `default-features = false`, imported as crate `ini`) — `ini::Ini::load_from_str(src)`, iterating all sections (`Ini::iter()`) and properties (`Properties::iter()`).

Both parsers run in default `rust-ini` mode: `enabled_quote = true`, `enabled_escape = true`, `=` and `:` key-value delimiters, whole-line `;` and `#` comments, no inline comments, case-sensitive sections and keys, and an empty general (root, `None`) section created by default.

## Fixture (`fixture.bin`)
**20** deterministic, realistic service configuration INI files separated by `\x00` (**68,634 bytes** total, ~3.4 KB/file, SHA-256 `71c640be7f8290fb97629da0b040389c5e9c2fdcfed6d83f0c65cebaa1db25b7`), exercising:
- Non-empty general (root, unnamed) section at the top of every file.
- Whole-line `;` and `#` comments starting at column 1.
- 10–11 uniquely named sections per file (`[telemetry]`, `[network.listener]`, `[auth]`, `[database]`, `[cache.l1]`, `[logging]`, `[limits.ratelimit]`, `[storage.wal]`, `[feature_flags]`, `[alerts]`, plus an empty `[overrides.empty]` section on every 4th file) emitted in intentionally unsorted order.
- Mix of `=` and `:` delimiters (`key = value`, `key : value`).
- Single-quoted (`'...'`) and double-quoted (`"..."`) values containing `\n`, `\t`, `\\`, `\"`, embedded spaces, and `:`/`#` characters, plus unquoted values with internal escapes (`\\`, `\t`, `\n`), URLs, numbers, CIDR lists, and UTF-8 Portuguese text (`São Paulo`, `configuração`, `latência`, `restauração`).
- Zero duplicate section headers and zero duplicate keys within any section, guaranteeing 100% deterministic parity with `Ini::load_from_str`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

Helpers:
- `mix(h, v) = (h ^ v) * FNV_PRIME` (wrapping `u64`).
- `fold_bytes(h, b)` folds each byte via `h = (h ^ byte) * FNV_PRIME`.
- `fold_str(h, s) = fold_bytes(mix(h, s.len()), s.as_bytes())`.

For each `one_call(data)`:
1. Reject empty input (`data.len() == 0`). Initialize `h = FNV_OFFSET`, `doc_count = 0`.
2. For each non-empty `\x00`-delimited UTF-8 document `src` (returning `REJECTED` on invalid UTF-8 or parse error):
   - Parse `src` with `ini.parse_opt(src, ini.ParseOption.rust_ini())` (Blood) / `ini::Ini::load_from_str(src)` (Rust).
   - Sort all sections canonically: general section (`None`) first, then named sections (`Some(name)`) in ascending UTF-8 byte order.
   - Mix `section_count` into `h`.
   - For each section in sorted order:
     - If general (`None`): `h = mix(h, 0)`.
     - If named (`Some(name)`): `h = fold_str(mix(h, 1), name)`.
     - Sort all `(key, value)` pairs in the section in ascending UTF-8 byte order by `(key, value)`.
     - Mix `prop_count` into `h`.
     - For each `(key, value)`: `h = fold_str(fold_str(h, key), value)`.
   - Increment `doc_count`.
3. Reject if `doc_count == 0`, then return `mix(h, doc_count)`.

Verified reference checksum on `fixture.bin` (20 INI files, verified in Blood VM and cross-checked against an independent `rust-ini` spec oracle):
- **`0x7f630a396802a2b9`** (`9179191707185619641`)

## WASM32 Compatibility
Both Blood `ini` (`caps: []`, `0 unsafe`, 0 external deps) and Rust `rust-ini` (`default-features = false`, pulling only `cfg-if` and `ordered-multimap`, with no file I/O invoked in `one_call`) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
