# 299-unicode-bidi Benchmark Workload (UAX #9 Multilingual Bidirectional Text Layout)

## Libraries Compared
- **Blood:** `unicode_bidi` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  full Unicode 16.0.0 UAX #9 engine with SIMD `u8x32`/`u8x16` ASCII fast paths, compact
  14.2 KiB O(1) split BMP/SMP 2-stage `BidiClass` tables, O(1) ASCII + fast-reject binary
  search `BidiBrackets` table, and a reusable `BidiScratch` buffer pool (`analyze` ->
  `visual_runs_line` -> `reorder_visual_runs_to_out`) eliminating per-record heap churn.
- **Rust:** `unicode-bidi` `0.3.18` (`servo/unicode-bidi`, `MIT OR Apache-2.0`, 679M+
  downloads, `default-features = false, features = ["hardcoded-data"]`, `#![no_std]` +
  `alloc`, zero external dependencies) — `BidiInfo::new(text, default_level)`,
  `info.visual_runs(para, para.range.clone())`, and `info.reorder_line(para, para.range.clone())`.
  Note: upstream `unicode-bidi 0.3.18` keeps its 4-argument `reorder_line(text, line, levels, runs)`
  helper private, so public callers invoke `info.visual_runs` and `info.reorder_line` separately;
  Blood's `BidiScratch` exposes `reorder_visual_runs_to_out` directly after `visual_runs_line`,
  while both sides compute and fold the exact same resolved levels, L1 reordered levels,
  L2 visual runs, and visually reordered UTF-8 bytes into FNV-1a.

## Fixture (`fixture.bin`)
Deterministic compact `"BID1"` binary bundle (**32,861 bytes / 32.09 KiB**, SHA-256
`7dd54bd71be0730a02a193bcdbfcdaf64fc587d1ac3c3206963964864b6f8bb8`, verified 2× identical
via `gen_fixture.mjs` with Mulberry32 PRNG seed `0x299b1d10`):

- **Header (16 bytes):** `"BID1"` magic, `count = 360` (`u32` LE), `max_rec_len = 133`
  (`u32` LE), `reserved = 0` (`u32` LE).
- **Records (`360` records, `514` paragraphs, `2,362` visual runs, `31,765` UTF-8 text bytes;
  each encoded as `[mode: u8, rlen: u16 LE, utf8_bytes]` where `mode = 0` auto `None`,
  `1` forced `LTR_LEVEL`, `2` forced `RTL_LEVEL`):**
  - **25% Pure LTR ASCII & Latin UI/Code/Logs (`90` records):** HTTP requests, SQL, code
    signatures, invoices, multi-paragraph ASCII (`\n`), exercising SIMD `u8x32`/`u8x16`
    pure-LTR fast paths as well as forced-RTL (`mode = 2`) fallback.
  - **25% Arabic + Numbers & Separators (`90` records):** Arabic prose mixed with European
    digits, Arabic-Indic (`U+0660..=U+0669`) and Extended Arabic-Indic (`U+06F0..=U+06F9`)
    digits, currencies (`$`, `€`), Arabic comma (`U+060C`), URLs, and code paths.
  - **20% Hebrew + Code/URLs + BD16 Brackets & NSM (`72` records):** Hebrew mixed with
    file paths, URLs, nested `()`, `[]`, `{}`, fullwidth `（）`, canonical angle brackets
    (`U+2329`..`U+3009`), and Hebrew nikud combining marks (`NSM`).
  - **15% Explicit Isolates & Embeddings/Overrides (`54` records):** nested `LRI`/`RLI`/
    `FSI`/`PDI`, `LRE`/`RLE`/`LRO`/`RLO`/`PDF`, `LRM`/`RLM`/`ALM`, and `BN` controls.
  - **15% Multi-Paragraph + L1 Trailing Whitespace/Tabs + SMP RTL/Emoji (`54` records):**
    `\n`, `\r\n`, `U+2029` paragraph splits, `\t` (`S`) segment separators, trailing spaces
    and isolate controls (Rule L1), SMP Adlam (`U+1E900`), Kharoshthi (`U+10A00`),
    Arabic Mathematical Alphabetic (`U+1EE00`), and 4-byte emoji.
  - All 360 records are deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `360` records in `one_call(fixture.bin)`:
1. Resolve UAX #9 paragraphs and pre-L1 levels for `(text, default_level)`:
   - Fold `paragraphs.len()` (`mix(h, para_count)`) and all `levels[0..rlen]` (`fold_bytes`).
2. For each paragraph `para` in `0..para_count`:
   - Fold `para.range.start`, `para.range.end`, `para.level.number()`.
   - Run `visual_runs` (L1 + L2) on `para.range`:
     - Fold `runs.len()`, all L1-adjusted levels for `para.range`, and every visual run's
       `(start, end)` byte offsets.
   - Run `reorder_line` on `para.range`:
     - Fold reordered UTF-8 byte length and exact reordered UTF-8 bytes (`fold_bytes`),
       accumulating `total_paragraphs`, `total_visual_runs`, and `total_reordered_bytes`.
3. Verify `pos == data.len()`, fold `total_paragraphs` (`514`), `total_visual_runs` (`2362`),
   and `total_reordered_bytes` (`31765`), and return `h` (`h ^ 1` if `h == REJECTED`).

Verified 100% bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
32,861-byte `fixture.bin`) and an independent JS reference transcription of upstream
`unicode-bidi 0.3.18`:
- Hex: `0x89779c1e287d1ff0`
- Dec: `9905557558766936048`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `unicode_bidi`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `unicode-bidi 0.3.18` (`default-features = false, features = ["hardcoded-data"]`):**
  pure `#![no_std]` + `alloc` crate with **zero external dependencies** — compiles 100%
  freestanding on `wasm32-unknown-unknown` with **0 host imports**.
