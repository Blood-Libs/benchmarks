# Benchmark Workload — `340-reed-solomon` (`reed_solomon` vs `reed-solomon-erasure 6.0.0`)

## What It Measures

End-to-end GF(2^8) Reed-Solomon Forward Error Correction (polynomial `0x11D`,
Backblaze Vandermonde systematic encoding matrix) across realistic storage and
network erasure-coding configurations — exercising encoding, incremental
single-shard encoding, parity verification, single-bit corruption detection, and
full multi-shard erasure reconstruction with decode-matrix caching:

Each `one_call(fixture.bin)` executes **54 full erasure-coded stripes** (~39 MiB
of GF(2^8) multiply-accumulate operations):

| Profile | Configuration | Shard Size | Stripes | Operations per Stripe |
|---|---|---:|---:|---|
| 0 — Distributed storage | `RS(10, 4)` | 4 KiB | 16 | `encode` → `verify` → erase 4 (2 data + 2 parity) → `reconstruct` → `verify` |
| 0 — Large object storage | `RS(10, 4)` | 16 KiB | 6 | `encode` → `verify` → erase 4 (2 data + 2 parity) → `reconstruct` → `verify` |
| 1 — Wide cluster + tamper | `RS(16, 4)` | 8 KiB | 8 | `encode` → flip 1 bit → `verify == false` → restore → erase 4 data → `reconstruct` → `verify` |
| 2 — Network FEC streaming | `RS(6, 3)` | 1 KiB | 16 | `encode` → `encode_single` (0..6) → `verify` → erase 3 (mixed) → `reconstruct` → `verify` |
| 2 — Medium streaming block | `RS(6, 3)` | 4 KiB | 8 | `encode` → `encode_single` (0..6) → `verify` → erase 3 (mixed) → `reconstruct` → `verify` |
| **Total per `one_call`** | — | — | **54** | **~39 MiB GF(2^8) multiply-accumulate work** |

Both Blood and Rust pre-allocate codec instances, scratch buffers, and shard
storage **once** outside the stripe loop (zero per-stripe heap allocations) and
reuse their decode-matrix caches across repeated erasure patterns.

## Fixture Format (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (zero `Math.random()`, zero
timestamps):

- **Size:** `263,240` bytes (`16` B header + `1,080` B stripe table + `262,144` B pool)
- **SHA-256:** `f3f66066ddb7a84a20ab3a4b07925ba68d4cd1af53f2a01e30cf1bd56a447673`
- **Header (16 B):**
  - `0..4`: ASCII magic `"RS08"`
  - `4..8`: `u32` LE `stripe_count` (`54`)
  - `8..12`: `u32` LE `pool_len` (`262144`, 256 KiB)
  - `12..16`: `u32` LE `flags` (`0`)
- **Stripe Table (`16..1096`):** 54 × 20-byte descriptors (`profile`,
  `data_shards`, `parity_shards`, `erasure_count`, `shard_len`, `pool_off`,
  `erase_idx[4]`, `corrupt_pos`).
- **Payload Pool (`1096..263240`):** 256 KiB SplitMix64 stream (`seed = 0x534e495045520340`).

## Checksum Formula (FNV-1a 64-bit)

Starting from `h = 0xcbf29ce484222325` (`FNV_OFFSET`) with `P = 0x0100000001b3`:
- `mix(h, v) = (h ^ v).wrapping_mul(P)`
- `fold_words(h, slice)`: folds every 8-byte little-endian `u64` word via `mix`,
  followed by any trailing `< 8` bytes as `u64`.
- Per stripe:
  1. Folds **100% of generated parity bytes** (`k .. k + m`).
  2. Folds profile checkpoint marker (`0x01` clean verify on `RS(10,4)`, `0xF0`
     corrupt-bit rejection on `RS(16,4)`, `0x51` incremental `encode_single`
     parity match on `RS(6,3)`).
  3. Verifies exact byte-for-byte equality of every shard after reconstruction
     against the original pool payload and master parity (returning `REJECTED` on
     any mismatch), and folds **100% of all reconstructed shard bytes** in
     `erase_idx` order.
  4. Folds stripe descriptor metadata `(profile << 24) | (k << 16) | (m << 8) | ecount`
     and `shard_len`.
- Epilogue: `mix(stripe_count)` → `mix(pool_len)`.
- Independent JS GF(2^8) oracle `one_call(fixture.bin)`:
  **`17335378740415035154`** (`0xf093a31e1d4bf712`).
- Independent JS GF(2^8) oracle `one_call(smoke_3str)`:
  **`10996413412784005839`** (`0x989b1bbcc854e2cf`).

## Implementation & Fairness Notes

- **Rust (`reed-solomon-erasure = "=6.0.0"`):**
  - On **native Linux x86-64** (`cfg(not(target_arch = "wasm32"))`), enables
    default `std` (`parking_lot`) **plus** `features = ["simd-accel"]` (Haswell
    AVX2 `vpshufb` C kernel via `cc`), so Rust competes at full native SIMD
    speed and is never handicapped.
  - On **freestanding `wasm32-unknown-unknown`** (`cfg(target_arch = "wasm32")`),
    uses `default-features = false` (`#![no_std]`, `spin::Mutex`, pure-Rust
    unrolled GF table lookup) because `simd-accel` invokes C compilation via `cc`
    and `std` depends on `parking_lot`. Compiles freestanding with **0 host imports**.
  - Reuses codecs (leveraging `LruCache`), pre-allocated shard buffers,
    `verify_with_buffer`, and stack `core::array::from_fn` slice tuples for zero
    per-stripe heap allocations.
- **Blood (`reed_solomon 0.1.0`):**
  - `caps: []`, `0 unsafe`, `0` external dependencies, always-on portable
    `std.simd.u8x32` / `std.simd.u8x16` `.swizzle()` nibble-LUT GF(2^8) kernels
    + L1-tiled 4-row / 3-row fused multi-parity SIMD and zero-allocation
    `ReconstructScratch` bitmask-keyed decode-matrix cache.
  - Compiles freestanding on `wasm32-unknown-unknown` with **0 host imports**
    and full `+simd128` (`i8x16.swizzle`) acceleration.
