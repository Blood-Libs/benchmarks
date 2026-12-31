# 286-eth-ssz Benchmark Workload (Ethereum Consensus SSZ Decode, SHA-256 Merkleization & Re-Encode)

## Libraries Compared
- **Blood:** `eth_ssz` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation canonical SSZ wire reader (`SszReader`), stack in-place writer
  (`SliceSszWriter`), streaming `O(log N)` SHA-256 Merkleization (`MerkleHasher`,
  `merkleize_2`..`merkleize_6`, `ZERO_HASHES`), and Ethereum Consensus containers
  (`BeaconBlockHeader`, `Checkpoint`, `AttestationData`, `AttestationView`,
  `DepositChunk`), verified end-to-end on the full `fixture.bin` under
  `@budget(max_heap_allocs: 0)`.
- **Rust:** `ssz_rs` `0.9.0` (`ralexstokes/ssz-rs`, `MIT OR Apache-2.0`, 4.63M+ downloads,
  `default-features = false`: `#![no_std]` + `alloc` with `sha2`, `bitvec`, `num-bigint`,
  and `ssz_rs_derive`) — derived `SimpleSerialize` (`Deserialize::deserialize`,
  `Merkleized::hash_tree_root`, and `Serialize::serialize` into a reusable `Vec<u8>`
  buffer).

## Fixture (`fixture.bin`)
Deterministic compact `"SSZ1"` binary bundle (**216,162 bytes / 211.10 KiB**, SHA-256
`c153384ef67eaa0687165785b2ef5499f5d57e4574e9ae2e8b5b1a7435a8fadb`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"SSZ1"` magic, `count = 400` (u32 LE), `reserved0 = 0` (u32 LE),
  `reserved1 = 0` (u32 LE).
- **Records (`400` length-prefixed canonical SSZ `ConsensusBundle` frames `[wire_len: u32 LE, ssz_bytes]`, sizes `394..=1,722` bytes):**
  Each record encodes a mixed fixed+variable Ethereum Consensus SSZ container:
  ```text
  ConsensusBundle {
      header: BeaconBlockHeader,         // fixed 112 B (slot, proposer_index, 3x Root)
      finalized: Checkpoint,             // fixed 40 B (epoch, Root)
      attestation: Attestation,          // variable nested container: Bitlist<2048> + AttestationData (128 B) + Vector<u8, 96>
      validator_indices: List<u64, 64>,  // variable basic list (0..=64 u64s)
      deposits: List<DepositChunk, 16>,  // variable composite list (0..=16 x 81 B DepositChunk)
      slashed: bool,                     // fixed 1 B placed after variable offsets
  }
  ```
  Curated boundary records at indices `0..=5` cover empty variable fields (`0` bits / `0`
  validators / `0` deposits), exact byte boundary (`8` bits), exact 1-chunk `Bitlist`
  (`256` bits) + max `List<u64, 64>`, max `Bitlist<2048>` (`2,048` bits = `257` wire bytes),
  max `List<DepositChunk, 16>` (`16` deposits = `1,296` bytes), and chunk-crossing `257`-bit
  `Bitlist`, followed by `394` deterministic mainnet-shaped bundles.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `400` SSZ records in `one_call(fixture.bin)`:
1. **Decode** the canonical SSZ wire slice into `ConsensusBundle` (strict validation of
   fixed sizes, monotonic container offsets with `first_offset == 165`, nested `Attestation`
   offset `== 228`, `Bitlist<2048>` terminating sentinel bit and bound, `List<u64, 64>` and
   `List<DepositChunk, 16>` bounds and canonical `bool` bytes).
2. **Merkleize** via full SHA-256 `hash_tree_root()` across all nested fixed/variable
   structures (`BeaconBlockHeader`, `Checkpoint`, `Attestation`, `List<u64, 64>`,
   `List<DepositChunk, 16>`, `bool`).
3. **Re-encode** into a reusable buffer (`[u8; 4096]` stack buffer in Blood, `Vec::with_capacity(4096)`
   cleared per record in Rust) and verify exact length + byte-for-byte equality with the
   original wire slice.
4. **Fold** all 32 bytes of `hash_tree_root` and the re-encoded byte length into `h`.
5. After all records, verify `pos == data.len()`, fold `count` into `h`, and return `h`
   (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
216,162-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the independent
Node.js `crypto` SHA-256 SSZ oracle in `gen_fixture.mjs`:
- Hex: `0xdb2a96dcf374b6bd`
- Dec: `15792600919049549501`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `eth_ssz`:** `caps: []`, `0 unsafe`, zero external dependencies, pure Blood
  `std.crypto.sha256_into` — compiles directly to freestanding `wasm32-unknown-unknown`
  with **0 host imports**.
- **Rust `ssz_rs 0.9.0` (`default-features = false`):** `#![no_std]` + `alloc` crate
  (`serde`, `hex`, and `std` disabled) — compiles 100% freestanding on
  `wasm32-unknown-unknown` with **0 host imports**.
