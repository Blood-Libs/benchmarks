# 189-shell-words Benchmark Workload (POSIX Shell Word Splitting & Quoting)

## Libraries Compared
- **Blood:** `shell_words` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` streaming cursor `shell_words.WordIter` (`WordIter.new` /
  `WordIter.shlex` with `next_into`) + zero-allocation `shell_words.quote_into` (exact
  `shell-words 1.1.1` parity) and `shell_words.try_quote_into` (exact `shlex 2.0.1` parity) —
  **0 heap allocations** across the entire `one_call` on the real 217.55 KiB `fixture.bin`
  (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `shell-words` `1.1.1` (`tmiasko/shell-words`, MIT/Apache-2.0, `default-features = false`,
  `#![no_std]` + `alloc`, **0** external dependencies) + `shlex` `2.0.1` (`comex/rust-shlex`,
  MIT OR Apache-2.0, `default-features = false`, `#![no_std]` + `alloc`, **0** external
  dependencies) — `shell_words::split` + `shell_words::quote` and `shlex::split` +
  `shlex::try_quote`.

## Fixture (`fixture.bin`)
Deterministic binary stream (**222,769 bytes / 217.55 KiB**, SHA-256
`dd0827accc6dbf6ee7f6359870dfa7f05f15b32bf9c1af5f8f19273a626ee6f0`, verified 2× identical)
containing **1,200 realistic POSIX shell command lines** (**14,880** total parsed arguments,
`max_word_len = 77`, `max_quoted_len = 85`) framed as `(mode: u8, len: u32_be, line_bytes[len])`:

- **600× `mode = 0` (`shell-words 1.1.1` parity):** POSIX split + `shell-words` single-quote
  quoting (`''` for empty, pass-through when none of the 22 shell special characters appear,
  `'...'` with `'\''` for embedded `'`).
- **600× `mode = 1` (`shlex 2.0.1` parity):** `shlex` split + `shlex::try_quote` chunked
  quoting (NUL rejection, unquoted / single-quoted / double-quoted minimal chunks including
  interactive-safe `^`, `!`, `,`, `{`, `}`, and non-ASCII quoting).

The 1,200 command lines cycle across 8 realistic workload families (150 lines each):
0. `gcc` / `clang` compilation invocations (`-O2`/`-O3`, `-I` paths with spaces, `-D` strings with `\"`/`\\`/`\$`/`\``, `'$ORIGIN/lib'`, `\<LF>` continuations, `''`, `#` comments).
1. `rustc` builds (`--cfg 'feature="simd"'`, `-C` flags, paths with spaces, Unicode filenames `módulo_α`/`café_26`/`日本語_t`/`owl_🦉`, `''`).
2. `ffmpeg` filter graphs (`-filter_complex` with nested `'\''` quotes, `%`, `!`, Unicode metadata, empty args).
3. `docker run` invocations (connection URIs with `@`, `#`, `!`, `?`, `&`, mounts with spaces, quoted labels, `\<LF>` continuations, `sh -c`).
4. `ssh` remote shell invocations (nested quotes, `\$`, `` \` ``, `\"`, `\\`, `#` comments).
5. `curl` API requests (URL query strings with `%20`, base64 `+`/`/`/`=` tokens, JSON payloads with `\"`, Unicode, `^`, `!`, `a,b`).
6. `git commit` commands (mixed single/double quotes, `\\`, `\$`, `#`, author emails, glob patterns `'src/*.blood'`, `''`).
7. Mixed POSIX edge cases (adjacent `pre'mid'"post"`, escaped spaces `my\ f`, `\<LF>` inside double quotes and unquoted words, `'{a,b}'`, `'a,b'`, `'^up'`, `'bang!'`, preserved `"\x"`, literal `'\n'`, empty `''` / `""`, `#` comments).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(mode, len, line_bytes)` record in `fixture.bin`:
1. Validate UTF-8 on `line_bytes`.
2. Fold `mode`, `len`.
3. Split `line_bytes` according to `mode` (`0` = `shell-words`, `1` = `shlex`).
4. For every decoded argument `arg`:
   - Fold `arg.len()` and every byte of `arg`.
   - Quote `arg` according to `mode` (`0` = `shell-words::quote` / `quote_into`, `1` = `shlex::try_quote` / `try_quote_into`).
   - Fold `quoted.len()` and every byte of `quoted`.
5. Fold `arg_count` for the line.
6. At EOF verify `total_lines > 0` and fold `sw_lines` (`600`), `shlex_lines` (`600`),
   `total_lines` (`1200`), and `total_words` (`14880`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x4e55d4dff115d22a`
- Dec: `5644651766266319402`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `shell_words`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `shell-words 1.1.1` + `shlex 2.0.1`:** Both crates support `default-features = false`
  (`#![no_std]` + `alloc`) with **0** external dependencies and no OS/filesystem/clock/RNG
  calls — they compile together to freestanding `wasm32-unknown-unknown` with **0 host imports**.
