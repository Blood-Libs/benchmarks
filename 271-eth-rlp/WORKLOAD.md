# 271-eth-rlp Benchmark Workload (Ethereum Yellow Paper Appendix B RLP — Decode + Re-Encode Round-Trip)

## Libraries Compared
- **Blood:** `eth_rlp` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `eth_rlp.RlpReader`, `eth_rlp.U128`, `eth_rlp.SliceRlpWriter`,
  and `eth_rlp.encoded_len_*` — **0 heap allocations** across the entire `one_call` decode +
  re-encode + byte-exact verification workload on the real 264.57 KiB `fixture.bin` (proven by
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `alloy-rlp` `0.3.17` (`alloy-rs/rlp`, `MIT OR Apache-2.0`, 38.7M+ downloads;
  `default-features = false, features = ["derive"]`, `#![no_std]` + `alloc` with `bytes` and
  `alloy-rlp-derive` proc-macros) — `#[derive(RlpEncodable, RlpDecodable)]`
  `Decodable::decode(&mut cursor)` and `Encodable::encode(&env, &mut out_buf)` into a reused
  `Vec<u8>` (`out_buf.clear()`).

## Fixture (`fixture.bin`)
Deterministic concatenated stream of **700 canonical Ethereum RLP `EthBlockEnvelope` records**
(**270,924 bytes / 264.57 KiB**, SHA-256
`4ee75e35009eb3b59d979c27d93d57c7b4c24a59e41e42194636c898c11b95bd`, verified 2× byte-identical).

Each `EthBlockEnvelope` is a canonical RLP list `[BlockHeader, Vec<Eip1559Tx>]`:

| Structure | Fields | Wire Coverage Highlights |
|---|---|---|
| `BlockHeader` (700) | `parent_hash[32]`, `ommers_hash[32]`, `beneficiary[20]`, `state_root[32]`, `tx_root[32]`, `receipts_root[32]`, `number: u64`, `gas_limit: u64`, `gas_used: u64`, `timestamp: u64`, `extra_data: Bytes`, `base_fee: u128` | Fixed `0xA0`/`0x94` headers, `0x80` zero & `<0x80` single-byte integers, empty/1B/short/60B `0xB8` long `extra_data`, `0xF8` long lists |
| `Eip1559Tx` (980) | `chain_id: u64`, `nonce: u64`, `max_priority_fee: u128`, `max_fee: u128`, `gas_limit: u64`, `to[20]`, `value: u128`, `input: Bytes`, `access_list: Vec<AccessListItem>` | Full `u128` wei range (`0`, `<128`, `>u64::MAX`), empty/1B `<0x80`/1B `>=0x80`/4B/28B/60B (`0xB8`)/260B (`0xB9`) calldata |
| `AccessListItem` (735) | `address[20]`, `storage_keys: Vec<[u8; 32]>` (455 keys total) | Nested lists exercising `0xC0` empty lists, short lists (`0xC0..=0xF7`), and multi-level `0xF8`/`0xF9` long lists |

## Workload & Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`. `mix_u128(h, v)` folds `(v >> 64) as u64` then `v as u64`.

1. Reject empty input (`REJECTED`).
2. For each of the 700 `EthBlockEnvelope` records in `fixture.bin`:
   - Decode every field strictly (`RlpReader` zero-alloc in Blood vs
     `EthBlockEnvelope::decode` via `#[derive(RlpDecodable)]` in Rust).
   - Fold all decoded `BlockHeader` fields, `txs.len()`, all `Eip1559Tx` fields (including
     `input.len()` + bytes), and all `AccessListItem` addresses + storage keys into `h`.
   - Re-encode the decoded envelope into a reused buffer (`SliceRlpWriter` into stack
     `[u8; 4096]` in Blood vs `out_buf.clear(); env.encode(&mut out_buf)` in Rust).
   - Assert exact byte-for-byte equality with the original wire record (`REJECTED` on mismatch).
   - Fold `reencoded.len()` and every re-encoded wire byte into `h`.
3. Fold `env_count` (`700`), `tx_count` (`980`), `al_item_count` (`735`), and `slot_count` (`455`);
   if `h == REJECTED`, return `h ^ 1`.

Independent JS canonical RLP oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified
checksum (`one_call(fixture.bin)`):
- Hex: `0x627a28b5c80462de`
- Dec: `7096028924085560030`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `eth_rlp`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports** and **0 heap allocations**
  across the entire decode + re-encode round-trip workload.
- **Rust `alloy-rlp 0.3.17`:** Declares `#![cfg_attr(not(feature = "std"), no_std)]` with
  unconditional `extern crate alloc;`. With `default-features = false, features = ["derive"]`,
  only `core`, `alloc`, `bytes` (`default-features = false`), and compile-time proc-macro
  `alloy-rlp-derive 0.3.17` are used (no `std::net`, I/O, clock, or entropy), so both native
  Linux x86_64 and freestanding `wasm32-unknown-unknown` compile cleanly with **0 host imports**.
