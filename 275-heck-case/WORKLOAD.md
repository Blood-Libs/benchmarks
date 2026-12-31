# 275-heck-case Benchmark Workload (8-Mode Unicode & ASCII Identifier Case Conversion)

## Libraries Compared
- **Blood:** `heck_case` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  single-pass pure-ASCII fast path + full Unicode `SpecialCasing.txt` / final-sigma engine
  via zero-allocation `to_snake_case_into`, `to_shouty_snake_case_into`, `to_kebab_case_into`,
  `to_shouty_kebab_case_into`, `to_upper_camel_case_into`, `to_lower_camel_case_into`,
  `to_title_case_into`, and `to_train_case_into` writing directly into a reusable stack
  `[u8; 512]` buffer, verified under `@budget(max_heap_allocs: 0)`.
- **Rust:** `heck` `0.5.0` (`withoutboats/heck`, `MIT OR Apache-2.0`, 1.85B+ downloads,
  `#![no_std]` with zero external dependencies) — zero-allocation `core::fmt::Write`
  formatting into a reusable stack `[u8; 512]` buffer via `AsSnakeCase`, `AsShoutySnakeCase`,
  `AsKebabCase`, `AsShoutyKebabCase`, `AsUpperCamelCase`, `AsLowerCamelCase`, `AsTitleCase`,
  and `AsTrainCase`.

## Fixture (`fixture.bin`)
Deterministic compact `"HCK1"` binary bundle (**217,989 bytes / 212.88 KiB**, SHA-256
`9e0219ddd90268364222102ce276d3af60838fd09ab0ed7bd0fad4eaff1692c8`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"HCK1"` magic, `count = 8,000` (u32 LE), `max_rec_len = 70`
  (u32 LE), `reserved = 0` (u32 LE).
- **Records (`8,000` length-prefixed UTF-8 strings `[len: u8, bytes]`, max output `71` bytes):**
  - **6,800 ASCII identifiers (85%):** all upstream `heck 0.5.0` edge cases (`XMLHttpRequest`,
    `ABC123dEEf456FOO`, `ABcDE`, `99BOTTLES`, `FieldNamE11`, `abc123DEf456`) plus realistic
    camelCase/PascalCase with acronyms (`HTTP2ServerConfig`, `getOAuth2AccessToken`,
    `sha256Hash128Bit`, `2DArray`, `v2Beta1`, `IPv4Address`, `UTF8DecoderState`), SQL/env
    `snake_case` & `SHOUTY_SNAKE_CASE`, CLI/HTTP `kebab-case` & `Train-Case`, human titles
    with punctuation, namespaced/URL paths (`std::collections::BTreeMap`,
    `/api/v2/orgs/{org_id}/webhooks`), and repeated/leading/trailing separators.
  - **1,200 Unicode identifiers (15%):** Latin-1 & Latin Extended (`caféCrème`, `überAlles`,
    `naïveApproach`, `sãoPauloRegion`, `ÅngströmUnit`, `ŁódźGateway`, `ÆtherŒuvre`), German
    sharp S (`straßeName`, `GROẞE_STRAẞE`), Turkish dotted/dotless I (`İstanbulCity`,
    `kırmızı_elma`), Greek with final sigma (`XΣXΣ baﬄe`, `ΣΑΜΟΣ_ΝΗΣΟΣ`, `ΟΔΥΣΣΕΥΣ_ΑΒΓ`),
    Cyrillic (`ПриветМир`, `HTTPЗапросV2`, `КИРИЛЛИЦА`), Latin ligatures (`baﬄe`, `ﬁle`,
    `ﬂag`, `oﬃce`), Arabic with diacritics (`لِنَذْهَبْ إِلَى السِّيْنَمَا`), Japanese/Chinese/Korean,
    and ASCII prefixes transitioning into Unicode.
  - All 8,000 records are deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `8,000` records in `one_call(fixture.bin)` (`64,000` total conversions,
`1,646,158` total output bytes):
1. Convert the record in all 8 canonical cases in exact order (`snake_case`,
   `SHOUTY_SNAKE_CASE`, `kebab-case`, `SHOUTY-KEBAB-CASE`, `UpperCamelCase`,
   `lowerCamelCase`, `Title Case`, `Train-Case`) into a reusable stack `[u8; 512]` buffer.
2. For each converted output, add its byte length to `total_bytes_out`, fold its byte length
   with `mix(h, len)`, and fold its exact UTF-8 bytes with `fold_bytes(h, bytes)`.
3. Verify `pos == data.len()`, fold `count` and `total_bytes_out` into `h`, and return `h`
   (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit across all 8,000 records (64,000 conversions) between Blood BIR VM
under `@budget(max_heap_allocs: 0)` and the independent verbatim `heck 0.5.0` JS oracle:
- Hex: `0xc4be511aa53c8dca`
- Dec: `14176857851892108746`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `heck_case`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `heck 0.5.0`:** `#![no_std]` crate (only `core` + `alloc`) with **zero external
  dependencies** — compiles 100% freestanding on `wasm32-unknown-unknown` with
  **0 host imports**.
- **Fairness note:** Both kernels perform zero heap allocations during `one_call`, writing
  directly into a reusable stack `[u8; 512]` buffer (`to_*_into` in Blood; `As*Case` +
  `core::fmt::Write` on `StackBuf` with inline `write_str` + `write_char` in Rust).
