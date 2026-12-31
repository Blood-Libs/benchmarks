# Workload — `339-xorf` (Blood `xorf` vs Rust `xorf = "=0.13.0"`)

## What It Measures

End-to-end static approximate membership filter construction and O(1) 3-probe lookup workload on the exact same binary fixture (`fixture.bin`, 524,312 bytes), exercising all four filter families across Native (`x86_64`) and freestanding `wasm32-unknown-unknown`:

1. **Small key set (`4,096` distinct `u64` digests):**
   - Construct `Xor8` and `BinaryFuse8`.
   - Execute `2 × (4,096 present + 4,096 absent) = 16,384` probes per filter (`32,768` probes).
2. **Medium key set (`16,384` distinct `u64` digests):**
   - Construct `Xor16` and `BinaryFuse16`.
   - Execute `2 × (16,384 present + 16,384 absent) = 65,536` probes per filter (`131,072` probes).
3. **Large key set (`32,768` distinct `u64` digests):**
   - Construct `BinaryFuse8` and `Xor8`.
   - Execute `1 × (32,768 present + 32,768 absent) = 65,536` probes per filter (`131,072` probes).

**Total per `one_call`:** 6 complete filter constructions (`4k + 16k + 32k` keys across `Xor8`, `Xor16`, `BinaryFuse8`, `BinaryFuse16`) + **294,912 membership probes** (50% present keys + 50% disjoint absent keys), verifying 0% false negatives on every single present key!

## Deterministic Bit-Exact Parity Contract

Both Blood `xorf` (`caps: []`) and Rust `xorf = { version = "=0.13.0", default-features = false, features = ["binary-fuse"] }`:
- Disable `uniform-random` (`rand`/`getrandom`), initializing unused fingerprint entries deterministically to `0`.
- Start peeling seed progression from SplitMix64 state `rng = 1` (`splitmix64(&mut rng)`).
- Compute identical MurmurHash3 `fmix64` (`mixsplit`), Lemire fast-range reductions (`reduce` / 128-bit `mul_hi`), segment geometry (`segment_length`, `size_factor`), peeling order, winning `seed` / `Descriptor`, every single fingerprint entry (`u8` / `u16`), and every single probe result (including identical false positives on absent keys!).

## Checksum Formula (FNV-1a 64-bit, Wrapping `u64`)

- `P = 0x0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`, `REJECTED = 0xdead_beef_dead_beef`.
- `mix(h, v) = (h ^ v).wrapping_mul(P)`.
- Starting from `h = FNV0`, for each of the 6 filters in order (`Xor8(4k)`, `BinaryFuse8(4k)`, `Xor16(16k)`, `BinaryFuse16(16k)`, `BinaryFuse8(32k)`, `Xor8(32k)`):
  1. Fold metadata: `seed`, `block_length` (Xor) or `segment_length`, `segment_length_mask`, `segment_count_length` (BinaryFuse), and `fingerprints.len()`.
  2. Fold every fingerprint element (`u8` or `u16` widened to `u64`) in index order.
  3. Probe all present keys (immediately returning `REJECTED` on any false negative) and all absent keys, packing probe outcomes into 64-bit bitmask words folded via `mix(h, word)`, followed by `mix(h, present_hits)` and `mix(h, absent_fp_hits)`.
- Outer loop (`run_kernel(data, seed, iters)`):
  - `h = 0`; for `i in 0..iters`: `payload = one_call(data)`; if `payload == REJECTED` return `REJECTED`; `h = h.wrapping_mul(P) ^ (payload ^ seed as u64 ^ i as u64)`.
- Guarantees `Blood Native == Rust Native == Blood WASM == Rust WASM` bit-for-bit.

## Freestanding WASM Note

Both Blood (`caps: []`, `0 unsafe`) and Rust (`xorf = { version = "=0.13.0", default-features = false, features = ["binary-fuse"] }`, `#![no_std]` + `alloc` + `libm`) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
