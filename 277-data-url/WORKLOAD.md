# 277-data-url Benchmark Workload (WHATWG `data:` URL Processing, MIME Parsing & `forgiving-base64` / Percent Decoding)

## Libraries Compared
- **Blood:** `data_url` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation WHATWG Fetch Standard `data:` URL processor (`process_bytes_range` ->
  56-byte `DataUrlView`), AVX2/WASM-SIMD128 + 256B LUT fused 1-pass `decode_body_into`
  (percent-decoding + `\t\n\r` stripping + `#fragment` stopping + `forgiving-base64`),
  zero-copy fast MIME `type`/`subtype` slices with zero-allocation lowercasing/normalization
  fallbacks, and zero-allocation `encode_fragment_into` into reusable stack buffers —
  verified end-to-end under `@budget(max_heap_allocs: 0)`.
- **Rust:** `data-url` `0.3.2` (`servo/rust-url`, `MIT OR Apache-2.0`, 94.9M+ downloads,
  `default-features = false, features = ["alloc"]`, zero external dependencies) —
  `DataUrl::process`, `url.mime_type()` (`type_`, `subtype`, `parameters.len()`),
  `url.decode(|bytes| { out.extend_from_slice(bytes); Ok::<_, ()>(()) })` reusing a single
  pre-allocated `Vec<u8>` via `out.clear()` (zero reallocations across all 500 records),
  and `FragmentIdentifier::to_percent_encoded()`.

## Fixture (`fixture.bin`)
Deterministic compact `"DURL"` binary bundle (**230,707 bytes / 225.30 KiB**, SHA-256
`345a63bc636309ff01f623119da6e6a5f8e0f426af8c96050790523c103e4273`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"DURL"` magic, `count = 500` (u32 LE), `expected_ok = 450`
  (u32 LE), `max_decoded = 717` (u32 LE).
- **Records (`500` length-prefixed UTF-8 strings `[len: u32 LE, bytes]`):**
  - **450 valid `data:` URLs (90%):**
    - Curated WHATWG / WPT edge cases (`data:,`, `data:;base64,`, form-feed header
      `data:text/plain\f,...`, uppercase `IMAGE/GIF;CHARSET=UTF-8`, quoted MIME parameters
      with escaped quotes and semicolons, duplicate parameters, `;BASe64` with spaces,
      `%20`/`%0C` inside base64, query `?` escaping in headers, leading/trailing C0/space).
    - Clean binary PNG/WebP/font/octet-stream base64 payloads (180–717 decoded bytes).
    - Line-wrapped MIME/PEM-style base64 (76-char `\r\n` and 64-char `\n ` wraps).
    - Base64 bodies with percent-encoded `%2B`/`%2F`/`%3D` and embedded `%20%0C`.
    - Realistic inline SVG icons/badges (both base64 and percent-encoded).
    - Percent-encoded UTF-8 JSON, HTML, and CSS documents with quoted MIME parameters.
    - Quoted + duplicate MIME parameter headers with unescaped UTF-8 text bodies and
      optional `#fragment` identifiers (including empty `#` and spaces/`<`/`>`).
  - **50 invalid inputs (10%):**
    - `NotADataUrl` (`https://`, `http://`, `blob:`, `javascript:`, truncated `dat:`, empty/whitespace).
    - `NoComma` (`data:`, `data:text/plain;charset=utf-8`, `data:image/png;base64`, `#comma,in,frag`).
    - `InvalidBase64` covering all 4 WHATWG `InvalidBase64Details` variants
      (`UnexpectedSymbol` including `%23`/`%ZZ`/`\x0B` and mid-SIMD-block errors,
      `AlphabetSymbolAfterPadding`, `LoneAlphabetSymbol`, and `Padding`).
  - Valid and invalid records are deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `500` records in `one_call(fixture.bin)`:
1. Process the `data:` URL (`data_url.process_bytes_range` vs `DataUrl::process`):
   - `Err(NotADataUrl)` -> increment `err_count`, `h = mix(h, 0xE1)`.
   - `Err(NoComma)` -> increment `err_count`, `h = mix(h, 0xE2)`.
   - `Ok(url)` -> decode body into reusable buffer (`decode_body_into` vs `url.decode` into cleared `Vec`):
     - `Err(InvalidBase64)` -> increment `err_count`, `h = mix(h, 0xE3)`.
     - `Ok(body, fragment)` -> increment `ok_count`, fold `1`, fold lowercased `mime.type_`
       (`len` + bytes), fold lowercased `mime.subtype` (`len` + bytes), fold `param_count`,
       fold decoded `body` (`len` + bytes), and fold fragment (`1` + `len` + percent-encoded
       fragment bytes when present, else `0`).
2. After all records, verify `pos == data.len()` and `ok_count == expected_ok`, fold
   `ok_count` and `err_count` into `h`, and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
230,707-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the independent JS
oracle matching `data-url 0.3.2`:
- Hex: `0xb9385592d4214a35`
- Dec: `13346511584825002549`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `data_url`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `data-url 0.3.2` (`default-features = false, features = ["alloc"]`):** `#![no_std]`
  crate (`core` + `alloc` only) with **zero external dependencies**. Compiles 100%
  freestanding on `wasm32-unknown-unknown` with **0 host imports**.
