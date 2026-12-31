# 297-strsim Benchmark Workload (All 9 String Similarity & Edit-Distance Metrics)

## Libraries Compared
- **Blood:** `strsim` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  SIMD `u8x32`/`u8x16` Hamming, Myers' 64-bit single-word & multi-word block
  bit-parallel Levenshtein, Hyyrö's 64-bit bit-parallel OSA, zero-copy ping-pong
  stack Zhao-Sahni unrestricted Damerau-Levenshtein, bit-parallel `peq[128]` +
  `TZCNT` Jaro/Jaro-Winkler, and zero-alloc stack open-addressed bigram multiset
  Sørensen-Dice, executing the entire 1,200-pair fixture (10,800 metric calls +
  UTF-8 validation) under `@budget(max_heap_allocs: 0)`.
- **Rust:** `strsim` `0.11.1` (`rapidfuzz/strsim-rs`, `MIT`, 1.48B+ downloads,
  0 dependencies, `#![forbid(unsafe_code)]`) — official `hamming`, `levenshtein`,
  `normalized_levenshtein`, `osa_distance`, `damerau_levenshtein`,
  `normalized_damerau_levenshtein`, `jaro`, `jaro_winkler`, and `sorensen_dice`.

## Fixture (`fixture.bin`)
Deterministic compact `"STR1"` binary bundle (**97,995 bytes / 95.70 KiB**,
SHA-256 `6f363014c2e2301fec10208119d03fbcdeeedd5eb8d2e9148b3b317dfd8e1308`,
verified 2× identical via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"STR1"` magic, `count = 1,200` (`u32` LE),
  `total_utf8_bytes = 93,179` (`u32` LE), `reserved = 0` (`u32` LE).
- **Records (`1,200` UTF-8 string pairs across 6 categories, `len_a: u16 LE`,
  `len_b: u16 LE`, `bytes_a`, `bytes_b`):**
  - **Category 0 (`200` pairs):** short/medium ASCII identifiers, CLI flags, and
    typos (`0..=28` chars), including empty/identical/single-char edge cases and
    canonical `strsim` pairs (`"kitten"`/`"sitting"`, `"dixon"`/`"dicksonx"`,
    `"cheeseburger"`/`"cheese fries"`, `"Friedrich Nietzsche"`/`"Jean-Paul Sartre"`).
  - **Category 1 (`200` pairs):** equal-length ASCII Hamming pairs (`12..=64`
    chars: DNA sequences, hex hashes, fixed-width identifiers).
  - **Category 2 (`200` pairs):** transposition-heavy and unrestricted
    Damerau-Levenshtein pairs (`6..=44` chars), including `16` pairs where true
    unrestricted `damerau_levenshtein < osa_distance` (`"ca"`/`"abc"`,
    `"a cat"`/`"an abct"`, etc.).
  - **Category 3 (`200` pairs):** medium/long ASCII URLs, paths, and log keys
    (`30..=96` chars), exercising prefix/suffix stripping, Myers-64, and 2-word
    block Myers (`65..=96`).
  - **Category 4 (`200` pairs):** multi-word phrases with varied whitespace
    (`15..=80` chars) exercising Sørensen-Dice bigram multiset intersection and
    whitespace stripping.
  - **Category 5 (`200` pairs):** rich multilingual UTF-8 & emoji pairs
    (`4..=48` scalars: accented Latin, Cyrillic, Bengali, CJK, emoji, Unicode
    `White_Space` `U+00A0`/`U+3000`, non-whitespace `U+200B`, and equal-scalar
    unequal-byte-length Hamming pairs like `"hamming"`/`"h香mmüng"`).
- Overall corpus summary: `521` equal-scalar-length pairs (returning `Ok` from
  `hamming`) and `679` unequal-length pairs (returning `DifferentLengthArgs`);
  `0` quantized float scores within `1e-6` of a `.5` rounding tie boundary.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`, `HAMMING_ERR = 0xffffffffffffffff`.

For each of the `1,200` pairs `(a, b)` in `one_call(fixture.bin)`:
1. Validate both byte slices as valid UTF-8 (`std.bytes.validate_utf8` in Blood,
   `std::str::from_utf8` in Rust — zero heap allocations on both sides).
2. Run all 9 core metrics and fold into `h` in fixed order using
   `quant(x) = round(x * 1_000_000.0) as u64` for floating-point similarities:
   1. `hamming(a, b)` (`d` on `Ok(d)`, `u64::MAX` on `DifferentLengthArgs`)
   2. `levenshtein(a, b)`
   3. `quant(normalized_levenshtein(a, b))`
   4. `osa_distance(a, b)`
   5. `damerau_levenshtein(a, b)`
   6. `quant(normalized_damerau_levenshtein(a, b))`
   7. `quant(jaro(a, b))`
   8. `quant(jaro_winkler(a, b))`
   9. `quant(sorensen_dice(a, b))`
3. After all pairs, verify `pos == data.len()` and
   `total_bytes == expected_bytes`, fold `count` and `total_bytes` into `h`, and
   return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit across all 1,200 pairs (24 × 50-pair zero-alloc BIR VM
batches) between Blood `strsim` `v0.1.0` and the independent JS `strsim 0.11.1`
oracle (`0` near-half rounding ties across all 6,000 float evaluations):
- Full 1,200-pair fixture checksum (Hex): `0x077a0a25c061d482`
- Full 1,200-pair fixture checksum (Dec): `538754262681900162`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `strsim`:** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `strsim 0.11.1`:** 100% pure Rust (`std` only, 0 dependencies,
  `#![forbid(unsafe_code)]`) — compiles freestanding on `wasm32-unknown-unknown`
  with **0 host imports**.
