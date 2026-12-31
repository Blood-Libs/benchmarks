# 285-sqids Benchmark Workload (Deterministic Multi-Profile Sqids Encode + Blocklist + Decode)

## Libraries Compared
- **Blood:** `sqids` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  inline `[u8; 128]` shuffled alphabet + `[u8; 128]` O(1) inverse ASCII LUT, compact
  zero-heap 560-word static `DEFAULT_BLOCKLIST` with O(1) prefix/suffix/digram
  pre-filtering, and zero-allocation `encode_into`/`decode_into` into stack buffers,
  verified under `@budget(max_heap_allocs: 0)` for the full 4,000-tuple fixture.
- **Rust:** `sqids` `0.4.2` (`sqids/sqids-rust`, `MIT`, 543K+ downloads,
  `default-features = false`) — official `Sqids::default()`, `Sqids::builder()`,
  `encode`, and `decode` with the full 560-word `blocklist.json`.

## Fixture (`fixture.bin`)
Deterministic compact `"SQD1"` binary bundle (**166,080 bytes / 162.19 KiB**, SHA-256
`057f21d6d33cbd21996a3e7f29c85689376bb2f89453cda4343d5ea689095288`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"SQD1"` magic, `count = 4,000` (u32 LE), `total_numbers = 19,758`
  (u32 LE), `reserved = 0` (u32 LE).
- **Records (`4,000` tuples, arity `1..=6` `u64` LE values):**
  - **Profile 0 (`1,799` tuples):** `DEFAULT_ALPHABET` (`62` chars), `min_length = 0`,
    complete 560-word `DEFAULT_BLOCKLIST`.
  - **Profile 1 (`1,247` tuples):** `DEFAULT_ALPHABET` (`62` chars), `min_length = 8`,
    complete 560-word `DEFAULT_BLOCKLIST`.
  - **Profile 2 (`954` tuples):** custom 64-character URL-safe alphabet
    (`"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_"`), `min_length = 0`,
    complete 560-word `DEFAULT_BLOCKLIST`.
  - **Value mix:** small IDs (`0..=1,000`), Unix second & millisecond timestamps, 64-bit
    random hashes/snowflakes, `u64::MAX` / `i64::MAX` / `2^53 - 1` boundary values, plus
    **60 explicit `DEFAULT_BLOCKLIST` collision records** (30 distinct blocklist-triggering
    tuples across profiles 0 and 1, including `[4_572_721]` → `"aho1e"` → `"JExTR"`).
  - **Cross-target parity note (`x86_64` vs `wasm32`):** Upstream `sqids 0.4.2` computes
    `self.alphabet[v as usize % self.alphabet.len()]` in `encode_numbers`, which truncates
    `v` to 32 bits on `wasm32` whenever `v > u32::MAX` and `alphabet.len()` does not divide
    `2^32`. To guarantee identical bit-for-bit output across all four targets (Blood x86_64,
    Blood wasm32, Rust x86_64, Rust wasm32), profiles 0 and 1 (`L = 62`) use 64-bit values
    satisfying `(v >> 32) % 31 == 0` (covering all `u32` IDs, realistic ms timestamps, and
    64-bit values up to `0xFFFF_FFFC_FFFF_FFFF`), while profile 2 (`L = 64`, dividing `2^32`)
    exercises arbitrary full-range 64-bit values including `u64::MAX`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `4,000` tuples in `one_call(fixture.bin)`:
1. Construct the three `Sqids` profiles once at the start of `one_call`.
2. Encode the tuple (`sq.encode_into` in Blood vs `sq.encode` in Rust) and fold
   `profile`, `id.len()`, and the exact UTF-8 bytes of `id` into `h`.
3. Decode `id` back (`sq.decode_into` vs `sq.decode`), verify exact length and element-wise
   equality with the input tuple (returning `REJECTED` on any mismatch), and fold
   `dec.len()` and each decoded `u64` into `h`.
4. After all tuples, verify `pos == data.len()` and `total_numbers == expected_numbers`,
   fold `count` and `total_numbers` into `h`, and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.run_kernel(fixture.bin, 0, 1)`
under `@budget(max_heap_allocs: 0)`) and the independent JS BigInt oracle matching
`sqids 0.4.2` on both 64-bit and 32-bit targets:
- Hex: `0x3578017b8e3c8c5b`
- Dec: `3852831111394397275`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `sqids`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `sqids 0.4.2` (`default-features = false`):** pure Rust (`std` + `serde_json` +
  proc-macros `derive_builder`/`thiserror`, zero OS/IO/RNG host imports) — compiles
  100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.
