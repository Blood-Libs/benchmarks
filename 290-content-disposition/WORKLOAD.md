# 290-content-disposition Benchmark Workload (HTTP `Content-Disposition` Parsing, RFC 5987/8187/2231 Decoding & Path-Traversal Sanitization)

## Libraries Compared
- **Blood:** `content_disposition` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  256-byte lookup tables (`TCHAR_LUT`, `ATTR_CHAR_LUT`, `HEX_LUT`, `WS_LUT`), zero-allocation
  `parse_bytes_range` + quote-aware `ParamIter` + `extract_filename_full_into` (RFC 6266 /
  RFC 5987 / RFC 8187 / RFC 2231 UTF-8 & ISO-8859-1 decoding) + `sanitize_filename_into`
  into reusable stack buffers — **0 heap allocations** across all 4,000 headers
  (258,761 bytes), proven under `@budget(max_heap_allocs: 0)` in the Blood BIR VM.
- **Rust:** `content_disposition` `0.4.0` (`y0zong/content-disposition`, `MIT OR 0BSD`,
  2.76M+ crates.io downloads, VCS SHA-1 `62330e3d606cbe32219300422f5922f55bedb3a2`) —
  `content_disposition::parse_content_disposition(s)` + `parsed.filename_full()` +
  identical zero-allocation `sanitize_filename_into` post-pass (since upstream `0.4.0`
  returns raw unsanitized filenames).

## Fixture (`fixture.bin`)
Deterministic compact `"CDIS"` binary bundle (**258,761 bytes / 252.70 KiB**, SHA-256
`c77ce1e19c36b08e07202b487e96ab9403c7d743a55c00abfadd9f52207266cc`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG seeded with `0x290c_d150`):

- **Header (16 bytes):** `"CDIS"` magic, `count = 4,000` (u32 LE), `expected_full = 3,728`
  (u32 LE), `expected_san = 3,701` (u32 LE).
- **Records (`4,000` length-prefixed UTF-8 HTTP `Content-Disposition` headers, `u16 LE` length + raw bytes, `0..=165` bytes each, avg `62.7` bytes):**
  - **Disposition mix:** `3,272` `attachment`, `373` `form-data`, `248` `inline`, `107`
    extension / empty tokens (`signal`, `render`, `alert`, `icon`, `x-custom`, `X-PREVIEW`,
    `x-download`, `disposition-ext`, `X-Custom-Disposition`, empty/whitespace).
  - **Filename & parameter mix:**
    - `1,495` standalone RFC 5987 / RFC 8187 `filename*=` headers (`UTF-8`, `utf-8`, `utf8`,
      `iso-8859-1`, `ISO-8859-1`, `latin1`, with & without language tags, accented Latin,
      CJK, Cyrillic, currency symbols, emoji, percent-encoded path/control bytes, plus
      malformed/unknown-charset and lenient `%` edge cases).
    - `1,429` plain quoted & unquoted ASCII `filename=` headers (including mixed-case keys,
      spaced `=`, extra `size`/`creation-date`/`modification-date` params, duplicate
      `filename=` params, literal `%41`/`50%`, and Unix path traversal attempts).
    - `488` dual RFC 6266 `filename="..."` + `filename*=UTF-8''...` headers.
    - `328` RFC 2184 / RFC 2231 multi-segment continuations (`filename*0*`/`filename*1*` in
      UTF-8 and ISO-8859-1, plus plain `filename*0`/`filename*1`).
    - `260` headers without a filename parameter (bare `inline`/`attachment`, `form-data`
      `name`-only, extension headers, empty/malformed segments).
  - **Sanitization totals:** `3,728` headers yield a decoded `filename_full` and `3,701`
    survive anti-path-traversal & control-character sanitization (`27` rejected as empty,
    whitespace-only, `"."`, `".."`, trailing slash, or control-chars-only).
  - **Parity scope note:** All 4,000 headers lie on the shared semantic intersection of
    `content_disposition 0.4.0` and RFC 6266 / RFC 8187 (e.g., ISO-8859-1 non-ASCII bytes in
    `0xA0..=0xFF` where ISO-8859-1 and WHATWG Windows-1252 coincide, Windows backslashes
    percent-encoded via `filename*=` rather than quoted-pair escapes, and dual ASCII
    `filename` + `filename*` pairs carrying matching names).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `4,000` headers in `one_call(fixture.bin)`:
1. Parse the header (`parse_bytes_range` in Blood vs `parse_content_disposition` in Rust)
   and fold disposition code (`1 = Inline`, `2 = Attachment`, `3 = FormData`, `4 = Extension`).
   When `code == 4`, also fold the ASCII-lowercased extension token length and bytes.
2. Extract raw decoded `filename_full` (`extract_filename_full_into` vs `filename_full()`):
   - If present: increment `with_full`, fold `1`, length, and UTF-8 bytes; then run
     `sanitize_filename_into`:
     - If sanitized name survives: increment `with_san`, fold `1`, length, and UTF-8 bytes.
     - Otherwise: fold `0`.
   - If absent: fold `0`, then `0`.
3. After all 4,000 records, verify `pos == data.len()`, `with_full == expected_full`
   (`3,728`), and `with_san == expected_san` (`3,701`), returning `REJECTED` on any mismatch.
4. Fold `with_full` and `with_san` into `h`, returning `h` (`h ^ 1` if `h == REJECTED`).

Verified 100% bit-for-bit between the Blood BIR VM (`bench_kernel.run_kernel(fixture.bin, 0, 1)`
under `@budget(max_heap_allocs: 0)`) and the independent JS BigInt oracle matching
`content_disposition 0.4.0`:
- Hex: `0xae8535f0a90d7fa1`
- Dec: `12575516842246635425`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `content_disposition` (`v0.1.0`):** `caps: []`, `0 unsafe`, zero external
  dependencies — compiles directly to freestanding `wasm32-unknown-unknown` with
  **0 host imports**.
- **Rust `content_disposition 0.4.0`:** Depends only on `charset 0.1.5` (`#![no_std]` +
  `alloc` via `encoding_rs` + `base64`) and `std::collections` (no FS/clock/RNG host
  imports) — compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.
