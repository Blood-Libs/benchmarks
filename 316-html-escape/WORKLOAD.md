# 316-html-escape Benchmark Workload (SIMD HTML Escaping & Complete HTML5 Entity Decoding)

## Libraries Compared
- **Blood:** `html_escape` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `u8x32` / `u8x16` SIMD byte & zero-false-positive nibble-LUT HTML escapers (`encode_text`,
  `encode_double_quoted_attribute`, `encode_safe`) and complete 2,125-entry WHATWG HTML5
  named + numeric entity decoder (`decode_html_entities`) backed by an `8,192`-slot static
  O(1) open-addressing hash table (`avg 1.138` probes, `max 4`, ~45.4 KiB `.rodata`) with
  a 6-entry inline fast path and zero per-record heap allocations.
- **Rust:** `html-escape` `0.3.1` (`magiclen/html-escape`, MIT, 62.8M+ downloads,
  `default-features = false`) — `#![no_std]` + `alloc` scalar byte-loop HTML escapers
  (`encode_text_to_vec`, `encode_double_quoted_attribute_to_vec`, `encode_safe_to_vec`) and
  SWAR `&`-scan + `O(log 2125)` binary-search entity decoder (`decode_html_entities_to_vec`).

## Fixture (`fixture.bin`)
Deterministic compact `"HTE1"` binary bundle (**202,249 bytes / 197.51 KiB**, SHA-256
`a3279f7d4e58cd208c2e082e6c921ab419864d7d2b049236578a9f38953632ad`, verified 2× identical
via `gen_fixture.mjs` with Mulberry32 PRNG):

- **Header (16 bytes):** `"HTE1"` magic, `count = 1200` (u32 LE), `expected_payload = 198633`
  (u32 LE), `expected_ops = 2250` (u32 LE).
- **Records (`1,200` records encoded as `[kind: u8, rlen: u16 LE, utf8_bytes]`):**
  - **`300` `kind = 0` (`encode_text` + `encode_safe`):** 50% clean plain ASCII/UTF-8 prose
    with zero escapes (exercising SIMD scan fast paths) + 50% article text containing `<>&"'/`.
  - **`300` `kind = 1` (`encode_double_quoted_attribute` + `encode_safe`):** realistic HTML
    attribute values, URLs, and XSS payloads with `<`, `>`, `&`, `"`, `'`, and `/`, plus clean
    attribute tokens.
  - **`450` `kind = 2` (`decode_html_entities`):** common entities (`&amp;`, `&lt;`, `&gt;`,
    `&quot;`, `&apos;`, `&nbsp;`), rich & rare WHATWG named entities (`&mdash;`, `&euro;`,
    `&NotEqualTilde;`, `&acE;`, `&CounterClockwiseContourIntegral;`, plus broad coverage across
    all 2,125 table entries), decimal & hex numeric entities (`&#65;`, `&#0000066;`,
    `&#x1F680;`, `&#X20AC;`, `&#128512;`, `&#128;`), legacy semicolon-less entities (`&copy`,
    `&reg`, `&amp` — left unchanged by `html-escape 0.3.1`), double-encoded (`&amp;lt;`),
    malformed/disallowed (`&unknown;`, `&#99999999;`, `&#0;`, `&#xD800;`, `&#+65;`, `&#;`),
    and plain prose passages with zero `&`.
  - **`150` `kind = 3` (all 4 functions):** combined XSS + entity snippets running
    `encode_text`, `encode_double_quoted_attribute`, `encode_safe`, and `decode_html_entities`.

Total per `one_call`: `2,250` operations across `1,200` UTF-8 records producing `443,873`
output bytes folded into FNV-1a using a single reusable 4,096-byte scratch buffer on both sides
(`std.bytes.Bytes` in Blood, `Vec<u8>` in Rust).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `1,200` records in `one_call(fixture.bin)`:
1. Validate UTF-8 (`std.bytes.is_valid_utf8` in Blood, `str::from_utf8` in Rust).
2. Run the record's assigned function(s) into the cleared 4,096-byte scratch buffer and fold
   each output slice via `h = fold_len_bytes(h, out)`.
3. Verify `pos == data.len()`, `payload_bytes == expected_payload`, and `ops == expected_ops`,
   then fold `count` and `payload_bytes` into `h` and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit across all 1,200 records (443,873 output bytes) between the Blood BIR VM
(`bench_kernel.one_call(fixture.bin)`) and the independent `html-escape 0.3.1` JS oracle
(`gen_fixture.mjs`):
- **Hex:** `0x5941c5e6a2ea9aae`
- **Dec:** `6431639337228212910`

## WASM32 Compatibility
- **Blood `html_escape` (`caps: []`, `0 unsafe`, `0` external deps):** 100% pure, freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `html-escape 0.3.1` (`default-features = false`):** `#![no_std]` + `alloc`, pure Rust
  with zero dependencies, compiles freestanding on `wasm32-unknown-unknown` with **0 host
  imports**. Full Native Linux x86_64 AND freestanding WASM32 duel supported on both sides.
