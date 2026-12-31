# 279-snowball-stemmer Benchmark Workload (6-Language Snowball 3.2.1 Stemming)

## Libraries Compared
- **Blood:** `snowball_stemmer` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external
  dependencies) — zero-allocation in-place Snowball 3.2.1 runtime (`SnowballEnv`)
  and six language stemmers (`English`/Porter2, `Portuguese`, `Spanish`, `French`,
  `German`, `Italian`) with 8-byte zero-relocation packed `Among` tables and
  `stem_into` into a reusable stack `[u8; 256]` buffer, proven under
  `@budget(max_heap_allocs: 0)`.
- **Rust:** `rust-stemmers` `2.0.0` (`CurrySoftware/rust-stemmers`, Snowball 3.2.1,
  `MIT OR BSD-3-Clause`, 51.6M+ downloads, `default-features = false` with `serde`
  disabled so zero external dependencies) — pre-creating all 6 `Stemmer::create`
  handles once outside the hot loop and calling `stemmers[lang_id].stem(word)`
  on each UTF-8 word slice.

## Fixture (`fixture.bin`)
Deterministic compact `"SNW1"` binary bundle (**188,418 bytes / 184.00 KiB**, SHA-256
`13ff230b5a5deaecb3400c058b04b3f867b6d6913f0257499d6f37ad1076d45b`, verified 2×
identical via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"SNW1"` magic, `count = 16,000` (u32 LE),
  `total_word_bytes = 156,402` (u32 LE), `reserved = 0` (u32 LE).
- **Records (`16,000` length-prefixed UTF-8 records `[lang_id: u8, word_len: u8, bytes]`):**
  - `0` = **English (Porter2):** `5,600` words (**35%**, pool of `5,912` distinct forms:
    all 15 `A_11` exceptions, `A_0`/`A_3`/`A_4` exceptions, possessives, double
    consonants, `-ation`/`-ization`/`-fulness`/`-ousness`/`-ingly`/`-edly`).
  - `1` = **Portuguese:** `2,400` words (**15%**, pool of `5,934` distinct forms:
    nasal `ã`/`õ`, `ç`, `-mente`/`-amente`/`-idade`/`-ável`/`-ível`/`-ação`/`-ução`,
    conjugated verbs, `gu`/`ci` cleanup).
  - `2` = **Spanish:** `2,400` words (**15%**, pool of `6,478` distinct forms:
    attached pronouns `-árselo`/`-ándolos`/`-iéndoles`, `y`-verbs, `-ación`/`-ución`,
    `gu` cleanup, acute accents).
  - `3` = **French:** `1,920` words (**12%**, pool of `5,353` distinct forms:
    elisions `l'`/`d'`/`qu'`, diaeresis `ë`/`ï`, `-amment`/`-emment`/`-issement`,
    `-eaux`/`-aux`/`-oux`, `palais`/`mauvais` exceptions, undouble/unaccent).
  - `4` = **German:** `1,920` words (**12%**, pool of `3,991` distinct forms:
    `ß`, umlauts `ä`/`ö`/`ü` and `ae`/`oe`/`ue` digraphs, `qu`, `-erinnen`/`-ln`/`-nis`,
    `-et` exceptions, `-keit`/`-heit`/`-lich`/`-ung`, apostrophe suffixes).
  - `5` = **Italian:** `1,760` words (**11%**, pool of `8,004` distinct forms:
    elisions `dell'`/`all'`/`un'`, `divani`, clitics `-andosi`/`-andogli`/`-erlo`,
    `-azione`/`-ità`/`-amento`, verbs, `ch`/`gh` cleanup).
  - All `16,000` records are deterministically Fisher-Yates shuffled.
  - Total stemmed UTF-8 bytes across all `16,000` records: `102,628` bytes.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `16,000` records in `one_call(fixture.bin)`:
1. Read `lang_id` (`0..=5`) and UTF-8 `word` (`word_len` bytes).
2. Validate UTF-8 and stem with the matching language (`snowball_stemmer.stem_into`
   into stack `[u8; 256]` vs `core::str::from_utf8` + `stemmers[lang_id].stem(word)`).
3. Fold `lang_id`, stem byte length, and exact stem UTF-8 bytes into `h`,
   accumulating `total_word_bytes` and `total_stem_bytes`.
4. After all records, verify `pos == data.len()` and
   `total_word_bytes == expected_word_bytes`, fold `count` and `total_stem_bytes`
   into `h`, and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the
complete 188,418-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the
independent Snowball 3.2.1 JS oracle (itself verified `180,753 / 180,753 = 100%`
against every official Snowball 3.2.1 vocabulary/result file in `rust-stemmers 2.0.0`):
- Hex: `0x209872b2b80a54d3`
- Dec: `2348753317591143635`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `snowball_stemmer`:** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `rust-stemmers 2.0.0` (`default-features = false`):** zero external
  dependencies (`serde` disabled); compiles 100% freestanding on
  `wasm32-unknown-unknown` with **0 host imports**.
