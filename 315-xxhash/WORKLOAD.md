# Benchmark Workload — `315-xxhash` (`xxhash` vs `twox-hash 2.1.5`)

## What It Measures

End-to-end throughput and short-input latency across the **entire xxHash family**
(`XXH32`, `XXH64`, `XXH3-64`, and `XXH3-128`) covering **one-shot**, **irregular
chunked streaming**, **seeded**, and **custom-secret** hashing:

Each `one_call(fixture.bin)` hashes **~12.0 MiB** of deterministic binary input
across two balanced passes:

- **Pass A — Large-buffer bulk throughput (8.0 MiB = 16 × 512 KiB):**
  Processes the full 512 KiB payload twice per variant — once **one-shot** and
  once via **zero-allocation irregular chunked streaming** cycling through
  `[1, 3, 7, 15, 31, 63, 64, 127, 255, 256, 513, 1021, 2053, 4099, 8191, 16381]`
  bytes — asserting `stream == oneshot` on every variant (returning `REJECTED` on
  any mismatch):
  1. `XXH32` (seed `0x9e37_79b1`)
  2. `XXH64` (seed `0x9e37_79b1_85eb_ca8d`)
  3. `XXH3-64` (default seed `0`, default secret)
  4. `XXH3-64` (seeded `0x9e37_79b1_85eb_ca8d`, derived secret)
  5. `XXH3-64` (seed + 192-byte custom secret)
  6. `XXH3-128` (default seed `0`, default secret)
  7. `XXH3-128` (seeded `0x9e37_79b1_85eb_ca8d`, derived secret)
  8. `XXH3-128` (seed + 192-byte custom secret)
- **Pass B — Short & medium-slice latency (2,000 slices × 8 variants = 16,000 calls, ~4.0 MiB):**
  For `k in 0..2000`, slices `len = ((k * 37) + (k >> 3)) % 513` bytes (`0..=512` B)
  at unaligned offset `off = (k * 251) % (payload_len - 512)` and hashes each
  slice across all 8 one-shot paths (`XXH32`, `XXH64`, `XXH3-64` default / seeded /
  custom-secret, `XXH3-128` default / seeded / custom-secret), thoroughly exercising
  every XXH3 length bucket (`0`, `1..=3`, `4..=8`, `9..=16`, `17..=128`,
  `129..=240`, `241..=512`).

## Fixture Format (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (zero `Math.random()`, zero
timestamps):

- **Size:** `524,496` bytes (`16`-byte header + `192`-byte custom secret + `524,288`-byte payload)
- **SHA-256:** `a8f0d4fbbb4e6d087af0d50e8214876b6adef0becd0a8b32295502a09ac2529e`
- **Header (16 B):**
  - `0..4`: ASCII magic `"XXH1"`
  - `4..8`: `u32` LE `payload_len` (`524288`)
  - `8..12`: `u32` LE `slice_count` (`2000`)
  - `12..16`: `u32` LE `secret_len` (`192`)
- **Custom secret (`16..208`) + Payload (`208..524496`):** SplitMix64 PRNG seeded
  with `0x534e495045520315`.

## Checksum Formula (FNV-1a 64-bit)

Starting from `h = 0xcbf29ce484222325` (`FNV_OFFSET`) with `P = 0x0100000001b3`:
- `mix(h, v) = (h ^ v).wrapping_mul(P)`
- `mix128(h, d) = mix(mix(h, d.lo), d.hi)` (equivalently `mix(mix(h, d as u64), (d >> 64) as u64)`)
- **Pass A:** fold `(oneshot, stream)` in order for `XXH32`, `XXH64`, `XXH3-64`
  (default, seeded, seed+secret), and `XXH3-128` (default, seeded, seed+secret).
- **Pass B:** for each `k in 0..slice_count`, fold `XXH32`, `XXH64`, `XXH3-64`
  (default, seeded, secret), and `XXH3-128` (default, seeded, secret).
- Finally fold `payload_len` and `slice_count`.
- Independent JS BigInt oracle `one_call(fixture.bin)`:
  **`2855875264741202418`** (`0x27a21b6c15b959f2`).
- Independent JS BigInt oracle `one_call(smoke_2048x32)`:
  **`17759386793085522489`** (`0xf6760431eea05239`).

## Implementation & Fairness Notes

- **Rust (`twox-hash = "=2.1.5"`, `default-features = false`, features `["xxhash32", "xxhash64", "xxhash3_64", "xxhash3_128"]`):**
  - Pure `#![no_std]` with **0** transitive dependencies; compiles 100%
    freestanding on `wasm32-unknown-unknown` with **0 host imports**.
  - Uses `twox_hash::xxhash3_{64,128}::RawHasher` + `SecretBuffer` for zero-alloc
    streaming (no `alloc` feature required, matching Blood's zero-alloc stack
    streaming).
  - Note: in `twox-hash 2.1.5`, runtime AVX2/SSE2/NEON dispatch in `xxhash3` is
    gated behind Cargo's `std` feature (`is_x86_feature_detected!`), and Wasm32
    has no SIMD backend in `twox-hash`. With `default-features = false`, Rust's
    `xxhash3` large-input path runs its scalar loop (autovectorizable by LLVM at
    `opt-level = 3`), while Blood's portable `simd<u64, 4>` / `simd<u32, 4>` runs
    vectorized with `0 unsafe` on both native LLVM and Wasm SIMD128.
- **Blood (`xxhash 0.1.0`):**
  - `caps: []`, `0 unsafe`, `0` external dependencies, proven
    `@budget(max_heap_allocs: 0)` across all one-shot and streaming paths.
  - Compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.
