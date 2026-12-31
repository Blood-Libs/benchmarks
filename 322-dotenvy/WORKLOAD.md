# Workload `322-dotenvy` — Multi-Document `.env` Parsing, Multiline Quoting, Escapes, Substitution & Error Parity (`dotenvy`)

## What It Measures

End-to-end streaming `.env` parsing (logical-line splitting, multiline single/double-quoted blocks, CRLF & LF endings, `export` prefixes, inline `#` comments, escape sequences, chained `$VAR` / `${VAR}` variable substitution, UTF-8 values, and exact error recovery) comparing pure Blood `dotenvy` (`EnvStream` with `Options.raw()`) against upstream Rust `dotenvy = "=0.15.7"` (`allan2/dotenvy`, `default-features = false`, `dotenvy::from_read_iter(Cursor::new(doc))` — **0 external dependencies**, freestanding `wasm32-unknown-unknown` with **0 host imports**).

### Fixture (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (Mulberry32 seed `0x3220d07e`, zero timestamps or `Math.random()`).

Binary layout:
- **Header (16 bytes):** magic `"ENV1"`, `doc_count: u32 LE` (`120`), `expected_ok: u32 LE` (`2530`), `expected_err: u32 LE` (`80`).
- **120 `.env` documents** (`flags: u8`, `dlen: u32 LE`, `payload: [u8; dlen]`):
  1. **40 Production Microservice `.env` configs** (`flags = 0`, 30 entries each = 1,200 `Ok`): comments, indented comments with quotes, `export` prefix & `export=` literal key, dotted keys, single/double/unquoted values, inline `#` comments (1 and 2 spaces), embedded `#` in values, empty values, `\ ` / `\"` / `\\` / `\$` / `\n` escapes, UTF-8 display strings, key overrides + chained `${DOTENVY_BENCH_*}` substitutions.
  2. **35 Docker Compose / Kubernetes Multiline & CRLF `.env` configs** (`flags = 0`, 11 entries each = 385 `Ok`): CRLF (`\r\n`) endings, multiline double-quoted PEM certificates with embedded `#` lines, multiline SQL & escaped JSON blocks with substitutions, multiline single-quoted literal blocks, adjacent mixed quotes, and 80+ byte SIMD-exercising unquoted & quoted lines.
  3. **25 Substitution-Heavy `.env` configs** (`flags = 0`, 36 entries each = 900 `Ok`): 24 base variables + 12 chained bare `$VAR`, adjacent `$A$B`, separator-terminated `$VAR_suffix`, braced `${VAR}`, undefined variables, escaped `\$`, `$$VAR`, bare `$+literal`, and post-update lookups exercising hash-table promotion.
  4. **20 Malformed & Edge-Case `.env` docs** (`flags = 1`, 45 `Ok`, 80 `Err`): recoverable `LineParse` errors (`.BAD`, `1BAD`, `BAD-HYPHEN`, `=NO_KEY`, missing `=`, invalid `\f`/`\r`/`\t`/`\8` escapes including UTF-8 char-index `café\f`, unquoted spaces, unfinished `${KEY{<`), EOF unclosed quote swallowing lines, raw UTF-8 BOM rejection on line 1 + recovery, double-quoted bare `$VAR` quirk, invalid UTF-8 line recovery (`Error::Io` / `Error.InvalidUtf8`), and trailing single-space at EOF.

## Checksum Formula (Bit-Identical FNV-1a 64-bit)

- Constants: `FNV_PRIME = 0x0100_0000_01b3`, `FNV_OFFSET = 0xcbf2_9ce4_8422_2325`, `REJECTED = 0xdead_beef_dead_beef`.
- `mix(h, v) = (h ^ v).wrapping_mul(FNV_PRIME)`.
- `fold_len_bytes(h, b) = fold_bytes(mix(h, b.len()), b)`.
- For each document:
  - Fold `0xD07E` and `doc.len()`.
  - For every yielded `Ok((key, val))`: increment `ok_entries`, fold tag `1`, `fold_len_bytes(h, key)`, `fold_len_bytes(h, val)`.
  - For every yielded `Err(LineParse(line, pos))`: increment `err_entries`, fold tag `2`, `fold_len_bytes(h, line)`, `mix(h, pos)`.
  - For every yielded `Err(Io(_))` / `Err(InvalidUtf8)`: increment `err_entries`, fold tag `3`.
- Finally, verify `pos == data.len()`, `ok_entries == expected_ok`, and `err_entries == expected_err`, then fold `ok_entries` and `err_entries`.
- Outer loop (`run_kernel`): `h = (h * FNV_PRIME) ^ (payload ^ (seed as u64) ^ i)` for `i in 0..iters`.

## Notes on `wasm32-unknown-unknown` & Determinism

- Both Blood `dotenvy` (`caps: []`, `0 unsafe`, `0` external deps) and Rust `dotenvy = "=0.15.7"` (`default-features = false`) compile 100% freestanding to `wasm32-unknown-unknown` with **0 host imports**.
- All substitution variable names in `fixture.bin` use the unique `DOTENVY_BENCH_` / `DOTENVYBENCH` namespace prefix so `std::env::var` inside Rust `dotenvy::from_read_iter` never collides with any host OS environment variable on Native Linux/macOS/Windows, guaranteeing bit-identical checksums across Blood Native, Rust Native, Blood WASM, and Rust WASM.
- Both kernels iterate with raw `from_read_iter` semantics (`strip_bom: false`), matching `dotenvy::from_read_iter` bit-for-bit on every valid entry, error payload, error character/byte index, and error recovery boundary.
