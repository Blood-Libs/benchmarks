# Benchmark Workload — `333-blake2` (`blake2` vs `blake2 0.11.0`)

## What It Measures

End-to-end cryptographic hashing and keyed MAC throughput + per-message setup
latency across **5 RFC 7693 modes** and **8 buffer sizes** (`32 B` to `64 KiB`),
mixing one-shot and irregular multi-chunk streaming updates (`1..=7` chunks per
message crossing 64-byte and 128-byte block boundaries):

Each `one_call(fixture.bin)` executes **370 hashing/MAC operations** totaling
**3,515,840 bytes (~3.35 MiB)** with **zero heap allocations** inside `one_call`:

| Buffer Profile | Size | Per Mode | Total Records (5 modes) | Bytes Hashed |
|---|---:|---:|---:|---:|
| Small token / header | 32 B | 10 | 50 | 1,600 B |
| Exact BLAKE2s block | 64 B | 10 | 50 | 3,200 B |
| Exact BLAKE2b block | 128 B | 10 | 50 | 6,400 B |
| Short record | 256 B | 10 | 50 | 12,800 B |
| Medium payload | 1,024 B | 10 | 50 | 51,200 B |
| Disk / DB page | 4,096 B | 8 | 40 | 163,840 B |
| TLS / network chunk | 16,384 B | 8 | 40 | 655,360 B |
| Bulk streaming buffer | 65,536 B | 8 | 40 | 2,621,440 B |
| **Total per `one_call`** | — | **74** | **370** | **3,515,840 B (~3.35 MiB)** |

The 5 modes executed on every size tier are:
- **Mode 0 (`Blake2b512`):** unkeyed 64-byte digest (one-shot when `chunks == 1`, streaming when `chunks > 1`).
- **Mode 1 (`Blake2s256`):** unkeyed 32-byte digest (one-shot when `chunks == 1`, streaming when `chunks > 1`).
- **Mode 2 (`Blake2bMac512`):** keyed 64-byte MAC alternating 32-byte and 64-byte keys across 4 key slots.
- **Mode 3 (`Blake2sMac256`):** keyed 32-byte MAC with 32-byte keys across 4 key slots.
- **Mode 4 (`Blake2bVar(32)` + salt + personalization):** unkeyed 32-byte BLAKE2b with 16-byte salt and 16-byte personalization (using `blake2::Blake2bVar::new_with_params(32, &[], salt, pers)` in Blood and `blake2::Blake2bMac::<U32>::new_with_salt_and_personal(None, salt, pers)` in Rust `blake2 0.11.0`, since `Blake2bVar` was removed in `blake2 0.11.0`).

## Fixture Format (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (zero `Math.random()`, zero timestamps):

- **Size:** `137,528` bytes (`24` B header + `256` B 64-byte keys + `128` B 32-byte keys + `128` B salt/personalization pairs + `5,920` B record table + `131,072` B payload pool)
- **SHA-256:** `b6912e7df5736108147ed87cb60871bbfb624ff15c177caa51b2df1e5f36d50d`
- **Header (24 B):** `"B211"`, `num_keys64 = 4`, `num_keys32 = 4`, `num_params = 4`, `record_count = 370`, `pool_len = 131072`.
- **Tables & Pool:** Deterministic SplitMix64 stream (`seed = 0x534e495045520333`).

## Checksum Formula (FNV-1a 64-bit)

Starting from `h = 0xcbf29ce484222325` (`FNV_OFFSET`) with `P = 0x0100000001b3`:
- `mix(h, v) = (h ^ v).wrapping_mul(P)`
- `fold_bytes(h, digest)`: folds **every single digest byte** (`64` bytes for modes 0 & 2, `32` bytes for modes 1, 3 & 4) via `mix(h, byte as u64)`.
- Per record epilogue: `mix(h, (mode << 24) | (chunks << 16) | msg_len)`.
- Final epilogue: `mix(h, record_count)` → `mix(h, pool_len)`.
- Independent OpenSSL (`node:crypto` `blake2b512` / `blake2s256`) + RFC 7693 JS oracle:
  - `one_call(fixture.bin)`: **`12836807536900477230`** (`0xb22580714702912e`)
  - `one_call(smoke_10rec)`: **`3539908357824914104`** (`0x312047e56d9722b8`)

## Implementation & Fairness Notes

- **Rust (`blake2 = "=0.11.0"`, `default-features = false`):**
  - Pure `#![no_std]` Rust (`0` host imports on `wasm32-unknown-unknown`).
  - Uses upstream `blake2 0.11.0` `Digest`, `KeyInit`, `Update`, `FixedOutput`, and `Blake2bMac::<U32>::new_with_salt_and_personal(None, salt, pers)`.
- **Blood (`blake2 0.1.0`):**
  - `caps: []`, `0 unsafe`, `0` external dependencies, portable `simd<u64, 4>` BLAKE2b and `simd<u32, 4>` BLAKE2s row-vectorized compression with zero-copy streaming and zero heap allocations.
  - Compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.
