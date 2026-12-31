# 278-deunicode Benchmark Workload (Multilingual Unicode-to-ASCII Transliteration)

## Libraries Compared
- **Blood:** `deunicode` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  SIMD-accelerated (`u8x32`/`u8x16`) zero-allocation Unicode-to-ASCII transliterator
  (`deunicode_with_tofu_range_into`) backed by a compact 330.8 KiB hybrid O(1) lookup
  table (`U+0000..=U+04FF` direct zero-indirection + deduplicated 128-entry blocks for
  `U+0500..=U+222DD`), writing into a stack `[u8; 1024]` buffer with zero heap
  allocations (`@budget(max_heap_allocs: 0)`).
- **Rust:** `deunicode` `1.6.2` (`kornelski/deunicode`, `BSD-3-Clause`, 92.4M+
  downloads, `default-features = false, features = ["alloc"]`, zero external
  dependencies) — `deunicode::deunicode_with_tofu_cow(s, "[?]")` and
  `deunicode::deunicode_with_tofu_cow(s, "")` (Cow zero-alloc fast path on pure ASCII,
  owned `String` transliteration on non-ASCII).

## Fixture (`fixture.bin`)
Deterministic compact `"DUN1"` binary bundle (**195,494 bytes / 190.91 KiB**, SHA-256
`18b76681b0078ed8c51b2abb52ea11b76848b74bb2f3c8ec3b220f3ac62d71da`, verified 2×
identical via `gen_fixture.mjs` with Mulberry32 PRNG seed `0x278de001`):

- **Header (16 bytes):** `"DUN1"` magic, `count = 2,400` (`u32` LE), `max_rec_len = 129`
  (`u32` LE), `reserved = 0` (`u32` LE).
- **Records (`2,400` length-prefixed UTF-8 strings `[len: u16 LE, utf8_bytes]`):**
  - **35% Pure ASCII (`840` records):** realistic infrastructure/telemetry titles and
    identifiers (16–105 bytes, exercising `u8x32`/`u8x16`/scalar ASCII fast paths).
  - **25% European Accented Latin (`600` records):** Portuguese, Spanish, French,
    German, Polish, Turkish, Vietnamese, Nordic, Czech, Hungarian, Romanian, and
    Lithuanian strings.
  - **15% Cyrillic + Greek (`360` records):** Russian, Ukrainian, Serbian, and Greek
    phrases.
  - **15% CJK (`360` records):** Simplified/Traditional Chinese, Japanese
    (Hiragana/Katakana/Kanji), Korean Hangul, and mixed CJK/ASCII titles.
  - **10% Emojis, Symbols, Private-Use & Combining Marks (`240` records):** SMP emojis
    (`🦄☣🚀🔥💯✨🗼`), math alphanumerics, fractions/currencies, Arabic/Hebrew/Thai/Devanagari,
    Zalgo combining marks, trailing-space CJK/emoji sequences, control/DEL edge cases,
    and unmapped PUA/high-plane scalars (`U+E000`, `U+F8FF`, `U+222DE`, `U+30000`,
    `U+10FFFF`) exercising both default `"[?]"` and empty `""` tofu replacement.
  - All 2,400 records are deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `2,400` records in `one_call(fixture.bin)`:
1. Transliterate with default tofu `"[?]"`:
   - Add output byte length to `total_out_default`.
   - Fold output length (`mix(h, len)`) and exact ASCII output bytes (`fold_bytes`) into `h`.
2. Transliterate with empty tofu `""`:
   - Add output byte length to `total_out_empty`.
   - Fold output length (`mix(h, len)`) and exact ASCII output bytes (`fold_bytes`) into `h`.
3. After all records, verify `pos == data.len()`, fold `total_out_default` (`170,839`)
   and `total_out_empty` (`170,239`) into `h`, and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
195,494-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the independent
`deunicode 1.6.2` JS oracle:
- Hex: `0x7ac93cced3155889`
- Dec: `8847669801948371081`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `deunicode`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `deunicode 1.6.2` (`default-features = false, features = ["alloc"]`):**
  `#![no_std]` crate (only `core` + `alloc`) with **zero external dependencies**.
  Compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.
