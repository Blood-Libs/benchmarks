# 300-aho-corasick Benchmark Workload (Multi-Pattern Aho-Corasick Search & Replace)

## Libraries Compared
- **Blood:** `aho_corasick` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  byte-equivalence-class dense DFA (`DenseDfa`) paired with a 7-tier portable SIMD
  start-state prefilter (`Memmem`, `StartBytes1..3`, `RareBytes1..3`, `Nibble1`, 8-bucket
  `u8x32`/`u8x16` `Teddy2`/`Teddy3` with greedy bucket assignment and false-positive
  density gating), supporting `Standard`, `LeftmostFirst`, `LeftmostLongest`, overlapping
  search, ASCII case-insensitivity, and zero-allocation search/replacement hot paths.
- **Rust:** `aho-corasick` `1.1.5` (`BurntSushi/aho-corasick`, `Unlicense OR MIT`,
  1.66B+ crates.io downloads, `default-features = false, features = ["perf-literal", "std"]`)
  — BurntSushi's production Aho-Corasick engine with AVX2/SSSE3 Teddy + `memchr` on native
  `x86_64` and `memchr` + DFA/ContiguousNFA on freestanding `wasm32-unknown-unknown`.

## Fixture (`fixture.bin`)
Deterministic compact `"AHC1"` binary bundle (**264,813 bytes / 258.61 KiB**, SHA-256
`7c9150c0f3b2c87277da95171b771ae750266857487b9ff2ea607003c6ad491b`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG, no `Math.random()`, no clock):

- **Header (16 bytes):** `"AHC1"` magic, `num_scenarios = 3` (u32 LE), `flags = 0`
  (u32 LE), `reserved = 0` (u32 LE).
- **3 Sequential Scenario Records (`[mode: u8, ci: u8, has_reps: u8, reserved: u8, num_pats: u32 LE, hay_len: u32 LE]`, length-prefixed patterns, optional length-prefixed replacements, raw haystack bytes):**
  1. **Scenario 0 (`mode = 0`, Security / Log IOC Scan — 32 patterns, 128 KiB HTTP/server log haystack):**
     - `MatchKind::LeftmostFirst`, case-sensitive (`ci = false`), overlapping prefix pair
       (`"/.env.production"` before `"/.env"`) plus near-miss partial prefixes (`"/etc/hosts"`,
       `"jndi:http://..."`, `"wget https://..."`, `"BEGIN CERTIFICATE"`).
     - Runs `build` + `find_iter` (**30** matches) + `replace_all_bytes` (**131,088** output
       bytes). Exercises high-speed sparse SIMD prefilter scanning across 128 KiB.
  2. **Scenario 1 (`mode = 1`, Keyword Dictionary — 120 unique patterns, 64 KiB mixed prose/code haystack):**
     - Rich prefix/suffix/substring compound dictionary (`port`/`transport`/`export`/`import`,
       `buffer`/`ringbuffer`, `parse`/`parser`, `hash`/`hashmap`/`hashtable`, `kernel`/`microkernel`,
       `stream`/`bitstream`/`downstream`/`upstream`, etc.).
     - Builds `MatchKind::Standard` automaton → `find_iter` (**3,188** non-overlapping matches)
       + `find_overlapping_iter` (**3,978** overlapping matches in exact `(end, descending len,
       ascending pid)` order).
     - Builds `MatchKind::LeftmostLongest` automaton → `find_iter` (**3,137** matches).
  3. **Scenario 2 (`mode = 2`, Case-Insensitive PII / SQLi Scan — 24 patterns, 64 KiB mixed-case JSON payload):**
     - `MatchKind::LeftmostFirst`, `ascii_case_insensitive = true`, overlapping prefixes
       (`"union all select"` before `"union select"`) with randomized ASCII casing
       (`"UNION ALL SELECT"`, `"Authorization: Bearer"`, `"X-API-KEY:"`, `"Private_Key"`, etc.)
       and near-misses.
     - Runs `build` + `find_iter` (**43** matches) + `replace_all_bytes` (**65,617** output
       bytes).

Both Blood and Rust build all 4 automata from zero-copy slices of `fixture.bin` and execute
the exact same searches and byte replacements inside `one_call(data)`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each scenario `0..num_scenarios`:
1. Fold `mode`, `num_patterns`, and `haystack_len` into `h`.
2. For `mode == 0` and `mode == 2`:
   - Build `LeftmostFirst` (`ascii_case_insensitive = ci`) automaton.
   - Iterate `find_iter(haystack)`: fold `(pattern_id, start, end)` for every match, then fold
     the match count.
   - Run `replace_all_bytes` (Rust) / `try_replace_all_with_bytes` (Blood), fold output byte
     length, then fold every output byte via `fold_bytes`.
3. For `mode == 1`:
   - Build `Standard` (`ascii_case_insensitive = ci`) automaton: iterate `find_iter` (fold
     every `(pattern_id, start, end)` + count) and `find_overlapping_iter` (fold every
     `(pattern_id, start, end)` + count).
   - Build `LeftmostLongest` (`ascii_case_insensitive = ci`) automaton: iterate `find_iter`
     (fold every `(pattern_id, start, end)` + count).
4. Verify `pos == data.len()` and return `if h == REJECTED { h ^ 1 } else { h }`.

Verified bit-for-bit across all three independent implementations on the complete
264,813-byte `fixture.bin`:
- **Blood BIR VM (`bench_kernel.one_call`):** `0xc7f5dbcdefd20b49` (`14408664260380068681`)
- **Independent JS NFA/failure-link oracle (`gen_fixture.mjs`):** `0xc7f5dbcdefd20b49` (`14408664260380068681`)
- **Independent JS O(N·M) pure brute-force oracle:** `0xc7f5dbcdefd20b49` (`14408664260380068681`)

## WASM32 Compatibility (`0` Host Imports)
- **Blood `aho_corasick`:** `caps: []`, `0 unsafe`, `0` external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports** and full
  `+simd128` portable SIMD acceleration (`u8x32`/`u8x16` Teddy + `std.bytes` scans).
- **Rust `aho-corasick 1.1.5` (`default-features = false, features = ["perf-literal", "std"]`):**
  uses only pure in-memory `AhoCorasickBuilder`, `find_iter`, `find_overlapping_iter`, and
  `replace_all_bytes` (no `std::io` stream routines called in `kernel.rs`), compiling
  natively with AVX2/SSSE3 Teddy + `memchr` and freestanding on `wasm32-unknown-unknown`
  with **0 host imports**.
