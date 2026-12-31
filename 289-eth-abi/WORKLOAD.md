# 289-eth-abi Benchmark Workload (Ethereum Contract ABI Decode, Keccak-256 Signature Hashing & Re-Encode)

## Libraries Compared
- **Blood:** `eth_abi` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation streaming Keccak-256 function/event signature hashing
  (`eth_abi.short_signature`, `eth_abi.long_signature`), `@derive(Copy)` zero-copy
  wire cursor (`eth_abi.AbiCursor`), and stack in-place offset-patching encoder
  (`eth_abi.SliceAbiWriter` into a reusable `[u8; 4096]` stack buffer), with the
  entire 600-record `process_records` loop proven under `@budget(max_heap_allocs: 0)`.
- **Rust:** `ethabi` `18.0.0` (`rust-ethereum/ethabi`, `Apache-2.0`, crates.io VCS
  commit `beb208bf24df9c3d7639fa661e6a1ac87dee7886`, `default-features = false`:
  `#![no_std]` + `alloc` with `ethereum-types 0.14`, `hex 0.4`, and `sha3 0.10`) —
  `ethabi::short_signature`, `ethabi::long_signature`, `ethabi::decode`, and
  `ethabi::encode`.

## Fixture (`fixture.bin`)
Deterministic compact `"ABI1"` binary bundle (**250,344 bytes / 244.48 KiB**, SHA-256
`3806e4bead1fc480ebe0017f92ef34c67eb37ba25e8a6a9e59fd4ddf62506d06`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG and an independent pure-JS
legacy Keccak-256 + ABI encoder oracle):

- **Header (16 bytes):** `"ABI1"` magic, `count = 600` (u32 LE), `reserved0 = 0` (u32 LE),
  `reserved1 = 0` (u32 LE).
- **Records (`600` records, `100` each of `6` Ethereum contract call profiles, sizes `68..=996` bytes):**
  Each record is framed as `[kind: u8, rlen: u32 LE, calldata: [u8; rlen]]` (4-byte
  selector + canonical Ethereum ABI-encoded arguments), covering all 10 Solidity ABI
  `ParamType` variants (`address`, `uintN`, `intN`, `bool`, `bytesM`, `bytes`, `string`,
  static & dynamic `FixedArray`, dynamic `Array`, static & dynamic `Tuple`):
  - **Kind `0` (`transfer`, `0xa9059cbb`):** ERC-20 `transfer(address,uint256)` plus
    `Transfer(address,address,uint256)` 32-byte event topic0 (`long_signature`).
  - **Kind `1` (`safeTransferFrom`, `0xb88d4fde`):** ERC-721
    `safeTransferFrom(address,address,uint256,bytes)` with empty, sub-word, exact-word,
    and multi-word `bytes` payloads (`0..=128` bytes).
  - **Kind `2` (`exactInputSingle`, `0x414bf389`):** Uniswap V3 static 8-field tuple
    `exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))`
    (260-byte calldata).
  - **Kind `3` (`multicall`, `0x5ae401dc`):** SwapRouter02 `multicall(uint256,bytes[])`
    with `0..=6` nested dynamic `bytes` sub-calls (`0..=123` bytes each) exercising
    nested relative offset tables.
  - **Kind `4` (`batchOrder`, `0x4768d2ce`):** DeFi
    `batchOrder(string,(address,int256,bytes32,bool)[],bytes16,bytes)` with ASCII &
    multibyte UTF-8 strings, `0..=5` order tuples carrying full 256-bit negative/positive
    two's-complement `int256` values (`0`, `-1`, `±1e18`, `I256::MIN`, `I256::MAX`),
    right-padded `bytes16`, and variable ECDSA/hook `bytes`.
  - **Kind `5` (`settleVault`, `0xf3c540a5`):** Nested dynamic tuple + dynamic fixed array
    `settleVault((address,string,uint256[3],int24,bytes4),string[2],uint256[])` covering
    dynamic `Tuple` frames, inline static `uint256[3]`, sign-extended negative `int24`
    ticks (`-887272`, `-8388608`), right-padded `bytes4`, dynamic `FixedArray`
    (`string[2]`), and dynamic `uint256[]`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `600` records in `one_call(fixture.bin)`:
1. Mix `kind` (`u8` as `u64`).
2. Compute canonical 4-byte selector via `short_signature(fn_name, schema_params)` (and
   32-byte `Transfer` topic0 via `long_signature` on kind `0`), verify `calldata[0..4] == sel`,
   and fold selector (+ topic0 on kind `0`) bytes into `h`.
3. **Decode** every parameter from `calldata[4..]` and fold every decoded value in canonical
   field order (`address` as 20B, `uintN`/`intN` as 32B big-endian two's complement, `bool`
   as `0`/`1`, `bytes`/`string`/`bytesM` via `mix(h, len)` + raw bytes, array lengths via
   `mix(h, len)` + element fields).
4. **Re-encode** the decoded values back into canonical ABI calldata, assert exact length
   and byte-for-byte equality with the original `calldata`, and mix `written` (`calldata.len()`)
   into `h`.
5. After all records, verify `pos == data.len()`, mix `count` (`600`) into `h`, and return
   `h` (`h ^ 1` if `h == REJECTED`).

Verified 100% bit-for-bit between the Blood BIR VM (`bench_kernel.one_call` on the
complete 250,344-byte `fixture.bin`, with `process_records` under `@budget(max_heap_allocs: 0)`)
and the independent pure-JS Keccak-256 + ABI encoder oracle in `gen_fixture.mjs`:
- Hex: `0xbd5fe2b24f469c97`
- Dec: `13645874651417975959`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `eth_abi` (`v0.1.0`):** `caps: []`, `0 unsafe`, zero external dependencies,
  pure Blood `std.crypto.Keccak256` — compiles directly to freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `ethabi 18.0.0` (`default-features = false`):** `#![no_std]` + `alloc` crate
  depending only on `ethereum-types 0.14` (`default-features = false`), `hex 0.4`
  (`alloc`, `default-features = false`), and `sha3 0.10` (`default-features = false`) —
  compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.
