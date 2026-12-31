# 314-form-urlencoded Benchmark Workload (WHATWG `application/x-www-form-urlencoded` Parsing, Lossy UTF-8 Decoding & Query-String Re-Serialization)

## Libraries Compared
- **Blood:** `form_urlencoded` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  fused `u8x32`/`u8x16` SIMD nibble-LUT (`swizzle`) unreserved byte serializer,
  fused `u8x32`/`u8x16` SIMD ASCII + `'+' -> ' '` decoder, packed 512-byte uppercase
  `HEX_UPPER_PAIR` table, branchless 256-byte `HEX_VAL_LUT`, Keiser-Lemire SIMD UTF-8
  validation + zero-allocation in-place Unicode §3.9 Table 3-7 maximal-subpart `U+FFFD`
  fixer, copyable `ParseBytes` (`parse_bytes_range` + `next_into`), and `SerializerInto`
  writing into reusable stack scratch buffers — **0 heap allocations** across all 1,500
  records (`521,086` bytes, `13,678` pairs, `551,755` re-serialized bytes), proven under
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM.
- **Rust:** `form_urlencoded` `1.2.3` (`servo/rust-url`, `MIT OR Apache-2.0`, VCS SHA-1
  `ad1c66cbff6e318393d872641e30589ff9687b9c`, `#![no_std]` + `alloc` + `percent-encoding`) —
  `form_urlencoded::parse(slice)` paired with `form_urlencoded::Serializer::new(&mut ser_buf)`
  reusing a single preallocated `String` across all 1,500 records.

## Fixture (`fixture.bin`)
Deterministic compact `"FURL"` binary bundle (**521,086 bytes / 508.87 KiB**, SHA-256
`1deec4496cc1d592f5fb02beb0011aae3072197317002428d0bbf8c1863fbf25`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG seeded with `0x3140_cafe`):

- **Header (16 bytes):** `"FURL"` magic, `count = 1,500` (u32 LE),
  `expected_pairs = 13,678` (u32 LE), `expected_out_bytes = 551,755` (u32 LE).
- **Records (`1,500` raw byte payloads, `rlen: u16 LE` + raw bytes, max `465` bytes,
  max decoded component `71` bytes, max re-serialized output `574` bytes):**
  - **OAuth 2.0 / OIDC callbacks & token bodies (25%):** `grant_type`, `client_id`,
    percent-encoded `redirect_uri`, `+`-separated `scope`, long `code`/`state`/`code_verifier`
    tokens exercising 32-byte SIMD fast paths.
  - **E-commerce search & filter queries (25%):** multi-word `+`-space queries, repeated
    `brand` keys, key-only flags (`in_stock`, `free_shipping`), percent-encoded filter
    operators (`%3E%3D`, `%2C`, `%26`).
  - **UTM & analytics tracking URLs (20%):** long 32+ byte unreserved ASCII runs
    (`utm_source`, `utm_campaign`, `utm_content`, `gclid`, `fbclid`, `session_id`).
  - **International multi-byte UTF-8 POST bodies (20%):** accented Latin, CJK (Japanese &
    Simplified Chinese), Korean, Cyrillic, Greek, and 4-byte emoji, mixing both
    percent-encoded UTF-8 (`%C3%89t%C3%A9`, `%F0%9F%94%A5`) and raw UTF-8 bytes.
  - **Edge cases & malformed inputs (10%):** empty segments (`&&`, leading/trailing `&`),
    empty key/value (`=`, `=val`), key-only params, extra `=` in values (`a=b=c`),
    BOM (`%EF%BB%BF`), incomplete/invalid `%` escapes (`%`, `%2`, `%GG`, `%%20`, `%2%20`,
    `%+0`, `%2+`), and malformed UTF-8 lossy sequences (`%FF`, `%FE%FF`, `%C0%AF`,
    `%E0%80%80`, `%ED%A0%80`, `%E0%A0A`, `%F0%90%80`, `%F4%90%80%80`, plus raw invalid
    UTF-8 byte sequences injected directly into the wire bytes).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `1,500` records in `one_call(fixture.bin)`:
1. Initialize a fresh serializer (`SerializerInto.new()` in Blood; `ser_buf.clear();
   Serializer::new(&mut ser_buf)` in Rust).
2. Iterate every parsed `(k, v)` pair (`ParseBytes.next_into` vs `form_urlencoded::parse`):
   - Increment `total_pairs` and per-record `pair_count`.
   - Fold `k` (length-prefixed FNV-1a) and `v` (length-prefixed FNV-1a).
   - Append `(k, v)` to the serializer via `append_pair`.
3. Finish the serializer, add `out_bytes.len()` to `total_out_bytes`, fold `pair_count`,
   and fold `out_bytes` (length-prefixed FNV-1a).
4. After all 1,500 records, verify `pos == data.len()`, `total_pairs == expected_pairs`
   (`13,678`), and `total_out_bytes == expected_out_bytes` (`551,755`), returning `REJECTED`
   on any mismatch.
5. Fold `total_pairs` and `total_out_bytes` into `h`, returning `h` (`h ^ 1` if `h == REJECTED`).

Verified 100% bit-for-bit against the independent WHATWG JS BigInt oracle (`TextDecoder("utf-8",
{ fatal: false, ignoreBOM: true })`) and confirmed zero-allocation under Blood BIR VM
(`@budget(max_heap_allocs: 0)`):
- Full 1,500-record `fixture.bin` oracle checksum (`seed = 0, iters = 1`):
  - Hex: `0xf03fed5706bd184a`
  - Dec: `17311816450666469450`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `form_urlencoded` (`v0.1.0`):** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `form_urlencoded 1.2.3`:** `#![no_std]` + `alloc` + `percent-encoding`
  (`default-features = false, features = ["alloc"]`) — compiles 100% freestanding on
  `wasm32-unknown-unknown` with **0 host imports**.
