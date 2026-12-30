# Workload — `22-fst` (`fst` Blood vs `BurntSushi/fst` 0.4.7)

## What It Measures
End-to-end incremental Finite State Transducer (`FstMap` / `fst::Map`) construction, exact point lookups, lexicographic range streaming, fuzzy automaton search (**Subsequence** and **Levenshtein** edit distance 1–2), and multi-FST streaming set operations (**union** and **intersection**) over a deterministic **`126,432`-byte** binary fixture (`fixture.bin`, SHA-256 `6d30e45f7b47e0903a9c353ce61060c96916fc37f96d4273ebbdf81539f74658`).

### Fixture Format (`fixture.bin`)
Generated deterministically by `gen_fixture.mjs` (Mulberry32 PRNG, seed `0x46535432`, no randomness/timestamps/external files) with 4 NUL-delimited (`\0`) sections:
1. **Section 1 (`79,472` bytes):** `5,000` strictly lexicographically sorted unique lowercase ASCII keys with varied `u64` values (`key\tvalue\n`) — realistic software/dictionary/identifier lexicon with shared prefixes, suffixes, and spelling neighborhoods (`alpha_001`, `analytics_engine`, `cache_layer`, `database_shard`, etc.).
2. **Section 2 (`19,887` bytes):** `2,000` exact point-lookup probes (`key\n`), deterministically interleaved: `1,000` hits across all regions of FST #1 and `1,000` realistic prefix-sharing misses.
3. **Section 3 (`548` bytes):** Three `\x1e`-delimited query sub-sections executed against FST #1:
   - **3a — 20 inclusive range queries (`lo\thi\n`):** `ge(lo).le(hi)` covering narrow, medium, exact-endpoint, non-exact-endpoint, and empty ranges (`1,038` total matched entries).
   - **3b — 20 subsequence queries (`subseq\n`):** 4–5 char lowercase ASCII subsequences (`288` total matched entries, including 1 zero-match query).
   - **3c — 15 Levenshtein queries (`term\tdist\n`):** 9 queries at edit distance `1` and 6 queries at edit distance `2` over 5–6 char terms (`101` total matched entries; max `BurntSushi/fst` DFA state count = `1,009`, safely below its `10,000` state limit).
4. **Section 4 (`26,522` bytes):** `1,500` strictly sorted unique lowercase ASCII keys (`key\tvalue\n`) for FST #2 — `750` keys overlapping with FST #1 (covering `v2 < v1`, `v2 == v1`, and `v2 > v1`) plus `750` fresh keys, yielding `5,750` union entries and `750` intersection entries.

### Per-Call Work & Checksum Parity
Both Blood (`fst.MapBuilder.new()`, `FstMap`, `Bound.included`, `Automaton.subsequence`, `Automaton.levenshtein`, `OpBuilder.union` / `.intersection`) and Rust (`fst::MapBuilder::memory()`, `Map`, `range().ge().le()`, `Subsequence`, `Levenshtein`, `map1.op().add(&map2).union()` / `.intersection()`) perform identical semantic work and fold into 64-bit FNV-1a (`P = 0x0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`):
1. Build FST #1 in memory from Section 1; fold `map1.len()`.
2. Run all `2,000` point lookups from Section 2; fold `Some(v) -> v.wrapping_add(1)` / `None -> 0`, then `probe_count` and `hit_count`.
3. Run all 20 inclusive range queries, 20 subsequence queries, and 15 Levenshtein queries against FST #1; for each match fold `key.len()`, `key` bytes, and `value`, followed by per-query match count and per-category query count.
4. Build FST #2 in memory from Section 4; fold `map2.len()`.
5. Stream `union` and `intersection` over `(map1, map2)`. Because `BurntSushi/fst` ties `BinaryHeap` slots on `(key, output)` whereas `Blood-Libs/fst` ties on `(key, stream_index)`, each emitted `IndexedValue` slice is reduced into an order-independent `(mask, v0, v1)` triple (`mask |= 1` for stream `0`, `mask |= 2` for stream `1`) and folded along with `key.len()`, `key` bytes, and the total stream entry count.

Full fixture reference checksum (`seed = 0, iters = 1`, independently verified against JS `BigInt` oracle): `763457661514701460` (`0x0a9858b2bba25a94`).

## Freestanding WASM32 Notes
- **Blood (`fst`):** `caps: []`, `0 unsafe`, zero external dependencies, pure in-memory buffers — compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust (`BurntSushi/fst` 0.4.7):** configured with `default-features = false, features = ["levenshtein"]`. The only dependency is `utf8-ranges = "1.0.4"` (pure Rust, zero dependencies); no `memmap2`, `std::fs`, `std::thread`, or `getrandom` is used anywhere in the library crate. Compiles cleanly to both `x86_64-unknown-linux-gnu` and freestanding `wasm32-unknown-unknown` with **0 host imports**.
