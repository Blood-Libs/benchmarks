# 281-whatlang Benchmark Workload (Multilingual Natural Language & Script Identification)

## Libraries Compared
- **Blood:** `whatlang` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  SIMD-accelerated 25-script detector, compact static 5-script inverted trigram index
  (`89.65 KiB` total including alphabet bitmasks and Unicode 16.0 lowercase runs), fused
  single-pass UTF-8 decoding + lowercasing + alphabet + trigram counting with stack
  open-addressing hash tables (Tier 1 `<= 256B` and Tier 2 `<= 1024B`), running the
  entire benchmark fixture with `@budget(max_heap_allocs: 0)`.
- **Rust:** `whatlang` `0.18.0` (`greyblake/whatlang-rs`, `MIT`, 6.92M+ downloads,
  `default-features = false`) — `whatlang::detect(text)` running the full combined
  alphabet + trigram + Mandarin/Japanese heuristic pipeline across all 70 languages and
  25 scripts.

## Fixture (`fixture.bin`)
Deterministic compact `"WTL1"` binary bundle (**205,314 bytes / 200.50 KiB**, SHA-256
`f78225aeef5cbcd241c8574cb1b21b9ca0c2b2e23e0924715ad068921ef7a660`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"WTL1"` magic, `count = 1,410` (u32 LE), `expected_some = 1,326`
  (u32 LE), `reserved = 0` (u32 LE).
- **Records (`1,410` length-prefixed UTF-8 strings `[len: u16 LE, bytes]`):**
  - **1,326 natural-language & mixed-script snippets** spanning **29 curated language banks**
    (32 distinct ISO 639-3 languages detected across 11+ Unicode scripts):
    - **Latin (16 banks):** English (`eng`), Portuguese (`por`), Spanish (`spa`), French
      (`fra`), German (`deu`), Italian (`ita`), Dutch (`nld`), Polish (`pol`), Turkish
      (`tur`, including `U+0130` `'İ'`), Vietnamese (`vie`), Swedish (`swe`), Romanian
      (`ron`), Czech (`ces`), Indonesian (`ind`), Finnish (`fin`), Esperanto (`epo`).
    - **Cyrillic (4 banks):** Russian (`rus`), Ukrainian (`ukr`), Bulgarian (`bul`),
      Serbian (`srp`).
    - **Arabic (2 banks):** Arabic (`ara`), Persian (`pes`).
    - **Devanagari (1 bank):** Hindi (`hin`).
    - **Greek (1 bank):** Greek (`ell`).
    - **Hebrew (1 bank):** Hebrew (`heb`).
    - **CJK / Kana / Hangul (3 banks):** Mandarin (`cmn`), Japanese (`jpn` across Hiragana,
      Katakana, and Kanji+Kana Mandarin-script mix), Korean (`kor`).
    - **Thai (1 bank):** Thai (`tha`).
    - **Mixed-script & short snippets** (16 curated multilingual/technical phrases) plus
      1-, 2-, and 3-clause combinations (`maxLen = 730` bytes, exercising both Tier 1
      `<= 256B` and Tier 2 `257..1024B` paths) and occasional uppercase/numeric prefixes.
  - **84 `None` records (~6%):** empty strings, whitespace-only, pure digits/timestamps,
    punctuation/math operators, and emoji-only sequences.
  - All 1,410 records are deterministically Fisher-Yates shuffled and verified to have
    **0 script ties**, **0 language score ties**, and **0 borderline confidences** within
    `1e-4` of `RELIABLE_CONFIDENCE_THRESHOLD = 0.9`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `1,410` records in `one_call(fixture.bin)`:
1. Run `whatlang.detect_bytes(slice)` (Blood) / `whatlang::detect(str)` (Rust):
   - If `Some(info)`: increment `some_count`, fold `1`, fold the 3 ASCII bytes of
     `info.lang.code()`, fold canonical alphabetical `script_id` (`0..=24`), and fold
     `if info.is_reliable() { 1 } else { 0 }`.
   - If `None`: increment `none_count` and fold `0`.
2. After all records, verify `pos == data.len()` and `some_count == expected_some`, fold
   `some_count` and `none_count` into `h`, and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
205,314-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the independent
verbatim `whatlang 0.18.0` JS oracle:
- Hex: `0xcce3e157ce78a8c0`
- Dec: `14763891770693036224`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `whatlang`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `whatlang 0.18.0` (`default-features = false`):** pure Rust with only
  `hashbrown 0.15` (default `foldhash` seeded with constant/deterministic state on
  `wasm32-unknown-unknown` without OS/IO/RNG imports), compiling freestanding on
  `wasm32-unknown-unknown` with **0 host imports**.
