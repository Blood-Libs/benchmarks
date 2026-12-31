# 294-mediatype Benchmark Workload (RFC 6838 / RFC 9110 MIME Media Type Parsing, Canonicalization, Parameter Unquoting & `Accept` Header List Scanning)

## Libraries Compared
- **Blood:** `mediatype` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  256-byte lookup tables (`RESTRICTED_CHAR_LUT`, `RESTRICTED_FIRST_LUT`, `OWS_LUT`,
  `ASCII_LOWER_LUT`) + exact 16+16-byte SIMD nibble tables (`find_stop_nibble_not` /
  `find_stop_nibble`) + `u8x16` SIMD ASCII lowercasing, 24-byte `@derive(Copy)`
  `MediaTypeView` (`parse_bytes_range`), `ParamSpanIter`, `MediaTypeListBytes`,
  `canonicalize_into`, and `unquote_bytes_into` into reusable stack buffers — **0 heap
  allocations** across all 4,000 records (`313,101` bytes, `5,848` valid media types + `512`
  errors), proven under `@budget(max_heap_allocs: 0)` in the Blood BIR VM.
- **Rust:** `mediatype` `0.23.0` (`picoHz/mediatype`, MIT, VCS SHA-1
  `527706e30e249b8a00b358809379db6774446be6`, `#![no_std]` + `alloc`, 0 non-optional
  dependencies) — `MediaTypeBuf::from_str` + `.canonicalize()` + `.params()` +
  `Value::unquoted_str()` for single media types, and `MediaTypeList::new` + `.essence()` +
  `.get_param(names::Q)` + `.params()` + `Value::unquoted_str()` for `Accept` headers.

## Fixture (`fixture.bin`)
Deterministic compact `"MTYP"` binary bundle (**313,101 bytes / 305.76 KiB**, SHA-256
`a93a6f5bfe59fd4a9a8a83ba3cc80d24f15807818a7e71c58de05456856c2635`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG seeded with `0x2940_cafe`):

- **Header (16 bytes):** `"MTYP"` magic, `count = 4,000` (u32 LE), `expected_valid = 5,848`
  (u32 LE), `expected_errors = 512` (u32 LE).
- **Records (`4,000` interleaved UTF-8 records, `kind: u8` + `rlen: u16 LE` + raw UTF-8 bytes, max `342` bytes):**
  - **Kind `0` (`3,200` single media-type headers):**
    - Common IANA types (`text/plain`, `application/json`, `multipart/form-data`, wildcards `*/*`, `image/*`).
    - Structured syntax `+suffix` types (`image/svg+xml`, `application/ld+json`, `application/problem+json`, `application/vnd.openstreetmap.data+xml`, multi-plus `application/a+b+json`).
    - Long vendor subtypes (`application/vnd.openxmlformats-officedocument.*`, `vnd.oasis.opendocument.*`) exercising 16/32/64-byte SIMD lanes.
    - Mixed-case names, extra OWS around `;`, trailing `;`, duplicate parameter names (`charset=...; charset=...`), and quoted parameter values with commas, semicolons, tabs, `\"`/`\\` `quoted-pair` escapes, UTF-8 escapes, and empty `""`.
    - ~10% invalid inputs covering all 6 `MediaTypeError` variants (`InvalidTypeName`, `InvalidSubtypeName`, `InvalidSuffix`, `InvalidParams`, `InvalidParamName`, `InvalidParamValue`, including raw `\r`/`\n` CRLF-injection cases, unclosed quotes, trailing `+`, `;;`, `==`, and `>127`-byte names).
  - **Kind `1` (`800` HTTP `Accept` header `MediaTypeList` strings, 2–6 entries each):**
    - Realistic browser & API `Accept` headers with quality parameters (`q` / `Q`), quoted commas & escaped quotes inside parameter values, leading/trailing OWS, and interspersed malformed items (`bad_entry`, `,,,`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `4,000` records in `one_call(fixture.bin)`:
1. **Kind `0` (single media type):**
   - On `Ok`: increment `valid_count`, fold `1`, fold `ty`, `subty`, optional `suffix` (`1` + bytes or `0`), fold full canonicalized string (`canonicalize_into` vs `MediaTypeBuf::canonicalize().as_str()`), then iterate all parameters folding each raw `name` and unquoted `value` (`unquote_bytes_into` vs `value.unquoted_str()`), and fold parameter count.
   - On `Err(e)`: increment `err_count`, fold `0`, and fold `error_code(e)` (`1..=6`).
2. **Kind `1` (`Accept` header `MediaTypeList`):**
   - Iterate all comma-separated entries (`MediaTypeListBytes` vs `MediaTypeList`):
     - On `Ok`: increment `valid_count`, fold `2`, fold `essence()` (`ty`, `subty`, optional `suffix`), look up last `q` parameter (`1` + unquoted bytes or `0`), iterate all parameters folding raw `name` and unquoted `value`, and fold parameter count.
     - On `Err(e)`: increment `err_count`, fold `3`, and fold `error_code(e)` (`1..=6`).
   - Fold total entry count yielded by the list.
3. After all 4,000 records, verify `pos == data.len()`, `valid_count == expected_valid`
   (`5,848`), and `err_count == expected_errors` (`512`), returning `REJECTED` on any mismatch.
4. Fold `valid_count` and `err_count` into `h`, returning `h` (`h ^ 1` if `h == REJECTED`).

Verified 100% bit-for-bit between the Blood BIR VM (`bench_kernel.run_kernel(fixture.bin, 0, 1)`
under `@budget(max_heap_allocs: 0)`) and the independent JS BigInt oracle matching
`mediatype 0.23.0`:
- Hex: `0x2af2c0c6c2b88403`
- Dec: `3094747853859881987`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `mediatype` (`v0.1.0`):** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `mediatype 0.23.0`:** `#![no_std]` + `alloc` with zero non-optional dependencies
  (`default-features = false`) — compiles 100% freestanding on `wasm32-unknown-unknown` with
  **0 host imports**.
