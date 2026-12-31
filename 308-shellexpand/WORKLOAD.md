# 308-shellexpand Benchmark Workload (Shell-Like Tilde `~` & Environment Variable `$VAR` / `${VAR:-default}` / `$$` Expansion)

## Libraries Compared
- **Blood:** `shellexpand` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  SIMD `u8x32` `std.bytes.find_byte` `$` scanning, 256-byte ASCII variable-name LUT + Unicode
  `std.text.is_alphanumeric` scalar fallback, single-pass `full_bytes_into` and
  `full_bytes_no_errors_into` writing directly into a reusable stack `[u8; 2048]` buffer with
  zero-allocation error spans (`BytesExpandError.Lookup { var_start, var_end, cause }`) —
  **0 heap allocations** across all `3,000` records (`6,000` full expansions, `210,843` bytes),
  proven under `@budget(max_heap_allocs: 0)` in the Blood BIR VM.
- **Rust:** `shellexpand` `3.1.2` (`ijackson/rust-shellexpand`, MIT/Apache-2.0, VCS SHA-1
  `10086972d2291e2822a5b1040700a387d9b9ff13`, `default-features = false, features = ["base-0"]`,
  **0 external dependencies**) — `shellexpand::full_with_context` and
  `shellexpand::full_with_context_no_errors`.

## Fixture (`fixture.bin`)
Deterministic compact `"SHEX"` binary bundle (**210,843 bytes / 205.90 KiB**, SHA-256
`dc7ce99de12850e68f3e5fbedbd3bc891273d4773e40fcecb0ccf8a3c48bebf0`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG seeded with `0x3080_cafe`):

- **Header (24 bytes):** `"SHEX"` magic, `env_count = 32` (u32 LE), `home_len = 18` (u32 LE),
  `rec_count = 3,000` (u32 LE), `expected_ok = 2,788` (u32 LE), `expected_err = 212` (u32 LE).
- **Home Directory (18 bytes):** `"/home/blood_runner"`.
- **Sorted Environment Table (`32` entries, lexicographically sorted by raw UTF-8 key bytes):**
  - `29` normal key-value entries including long paths (`BUILD_DIR`, `PATH`, `WORK_ROOT`),
    empty value (`EMPTY_VAR = ""`), UTF-8 multi-byte values (`GREETING`, Unicode key `élan = "ἐκθυμία"`),
    single-pass non-recursive value (`NON_RECURSIVE = "$APP_NAME/${DB_HOST:-nope}"`), leading-slash
    value (`SLASH_SUB = "/sub/workspace/bin"`), tilde value (`TILDE_VAL = "~"`), and leading-underscore
    key (`_PRIVATE_KEY_ID`).
  - `3` error-producing entries (`ERR_AUTH` code `11`, `ERR_FORBIDDEN` code `22`, `ERR_SECRET` code `33`).
  - Both Blood and Rust perform identical zero-allocation binary search over the sorted 32-entry slice.
- **Records (`3,000` interleaved UTF-8 strings, max input `228` bytes, max expanded `476` bytes):**
  - `20` pinned edge-case sentinels covering empty input, plain strings, `"~"`, `"~/..."`, `"~otheruser/..."`,
    `"middle/~/..."`, Unix `"~\\..."` passthrough, `"~$SLASH_SUB"`, `"~$APP_NAME"`, `"~$EMPTY_VAR"`,
    `"$EMPTY_VAR~/..."`, `"$TILDE_VAL/..."`, `"${EMPTY_VAR:-...}"`, `"${UNSET_A-...}"`, `"${ERR_AUTH:-...}"`,
    `"$ERR_AUTH"` lookup error, Unicode `$élan`/`${élan}`, emoji `$🚀`, `${}`, `${:-42}`, `$$$`/`$$$$`,
    and unclosed `${open/$USER`.
  - ~20% plain strings without `$` or leading `~` (short and 120–220B SIMD fast-path inputs).
  - ~12% tilde-only paths (`~/...`, `~`, `~user/...`, `.../~/...`, `~\...`).
  - ~25% realistic shell/config/Dockerfile/YAML strings (`$VAR`, `${VAR}`, `${VAR:-default}`, `${VAR-default}`,
    `$$` escapes, `${}`, `${:-99}`, trailing `$`, unclosed `${`).
  - ~15% combined tilde + env strings (including `~$SLASH_SUB`, `~$EMPTY_VAR`, `$TILDE_VAL/...`, `~other/$VAR`).
  - ~10% Unicode, non-recursive, empty-var, and emoji edge cases.
  - ~10% error-triggering and error-suppressed (`${ERR:-anon}`) strings.
  - ~8% long multi-variable command lines (`140–228` input bytes, up to `476` expanded bytes) crossing
    multiple 32-byte SIMD chunks.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_PRIME = 0x0100000001b3`, `FNV_OFFSET = 0xcbf29ce484222325`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `3,000` records in `one_call(fixture.bin)`:
1. **Strict full expansion** (`full_bytes_into` vs `shellexpand::full_with_context`):
   - On `Ok`: increment `ok_count`, fold `1`, fold `len` + expanded UTF-8 bytes.
   - On `Err`: increment `err_count`, fold `2`, fold `err_code`, fold `len` + offending `var_name` bytes.
2. **Infallible full expansion** (`full_bytes_no_errors_into` vs `shellexpand::full_with_context_no_errors`,
   treating error entries as `None`/literal):
   - Fold `3`, fold `len` + expanded UTF-8 bytes.
3. After all `3,000` records, verify `pos == data.len()`, `ok_count == expected_ok` (`2,788`),
   and `err_count == expected_err` (`212`), returning `REJECTED` on any mismatch.
4. Fold `ok_count` and `err_count` into `h`, returning `h` (`h ^ 1` if `h == REJECTED`).

Verified 100% bit-for-bit between the Blood BIR VM (`bench_kernel.run_kernel(fixture.bin, 0, 1)`
under `@budget(max_heap_allocs: 0)`) and the independent JS BigInt oracle matching
`shellexpand 3.1.2`:
- Hex: `0xb9c88a81ce150ce1`
- Dec: `13387102182471699681`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `shellexpand` (`v0.1.0`):** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `shellexpand 3.1.2`:** `default-features = false, features = ["base-0"]` disables
  `dirs` and `path`, giving **0 external dependencies** and compiling 100% freestanding on
  `wasm32-unknown-unknown` with **0 host imports**.
