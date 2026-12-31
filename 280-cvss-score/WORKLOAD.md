# 280-cvss-score Benchmark Workload (CVSS v2.0 / v3.0 / v3.1 / v4.0 Parse, Score, Severity & Canonical Formatting)

## Libraries Compared
- **Blood:** `cvss_score` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  single-pass zero-allocation CVSS parser (`parse_bytes_range`), exact FIRST v2.0 / v3.0 /
  v3.1 / v4.0 scoring (including O(1) flat 324-entry MacroVector lookup + decomposed
  disjoint-group EQ1..EQ6 distance interpolation with zero allocations), qualitative
  `severity()`, and zero-allocation canonical `format_into` into a reusable stack
  `[u8; 256]` buffer, verified under `@budget(max_heap_allocs: 0)`.
- **Rust:** `cvss` `3.0.0` (`RustSec/rustsec`, `Apache-2.0 OR MIT`, 19.1M+ downloads,
  `default-features = false, features = ["std", "v2", "v3", "v4"]`, zero external crate
  dependencies) — `Cvss::from_str` (`s.parse::<Cvss>()`) + `score()` + `severity()` +
  zero-allocation `core::fmt::Write` canonical serialization into a `[u8; 256]` stack
  buffer.

## Fixture (`fixture.bin`)
Deterministic compact `"CVS1"` binary bundle (**190,391 bytes / 185.93 KiB**, SHA-256
`a4e99c878950f0cb883894baa95f05c4527209a8a154af13a0246fc1878e71d6`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"CVS1"` magic, `count = 3,200` (u32 LE), `expected_ok = 2,880`
  (u32 LE), `reserved = 0` (u32 LE).
- **Records (`3,200` length-prefixed UTF-8 strings `[len: u8, bytes]`):**
  - **2,880 valid CVSS vectors (90%):**
    - `1,167` CVSS v3.1 + `266` CVSS v3.0 vectors (Base-only, Base+Temporal, and full
      Base+Temporal+Environmental vectors including curated official FIRST CVE examples,
      `Scope::Unchanged` and `Scope::Changed`, out-of-order and lowercase metrics).
    - `1,107` CVSS v4.0 vectors (Base-only, Base+Threat, Base+Environmental, and full
      Base+Threat+Environmental+Supplemental vectors covering all EQ1..EQ6 classes,
      `MSI:S`/`MSA:S` safety, zero-impact shortcut, and `U:Clear/Green/Amber/Red`).
    - `340` CVSS v2.0 vectors (Base-only and Base+Temporal+Environmental vectors covering
      worked FIRST examples, tie rounding, and zero-impact vectors).
    - Full qualitative severity distribution: `none=56`, `low=602`, `medium=1,544`,
      `high=609`, `critical=69`.
  - **320 malformed / invalid vectors (10%):** bad prefix (`"CSS:3.1/..."`,
    `"cvss:3.1/..."`), unsupported version (`"CVSS:5.0/..."`, `"CVSS:3.2/..."`,
    `"CVSS:2.0/..."`, `"CVSS:4.1/..."`), malformed components (`""`, `"garbage"`,
    `"CVSS:3.1"`, trailing `/`, missing `:`, extra `:`), unknown metrics, invalid metric
    values, duplicate metrics across v2/v3/v4, case-sensitive `AU` rejection in v2, and
    missing mandatory metrics in v2 and v4.
  - Valid and invalid records are deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `3,200` records in `one_call(fixture.bin)`:
1. Parse the record (`cvss_score.parse_bytes_range` vs `Cvss::from_str`):
   - If `Ok(vec)`: increment `ok_count`, fold `1`, score tenths (`0..=100`), and severity
     code (`0=None, 1=Low, 2=Medium, 3=High, 4=Critical`) into `h`, format the vector in
     canonical FIRST/RustSec order into a reusable `[u8; 256]` stack buffer, and fold the
     formatted length and exact UTF-8 bytes into `h`.
   - If `Err(_)`: increment `err_count` and fold `0` into `h`.
2. After all records, verify `pos == data.len()` and `ok_count == expected_ok`, fold
   `ok_count` and `err_count` into `h`, and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
190,391-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the independent JS
oracle matching `cvss 3.0.0`:
- Hex: `0x2bbcd259b428f62f`
- Dec: `3151625121969010223`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `cvss_score`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `cvss 3.0.0` (`default-features = false, features = ["std", "v2", "v3", "v4"]`):**
  zero external crate dependencies (optional `serde` disabled); uses `std` solely for
  pure IEEE-754 `f64` math (`ceil`/`floor`/`round`/`powf`/`abs`), `alloc`, and
  `std::error::Error` — zero OS/WASI/JS host imports on `wasm32-unknown-unknown`.
