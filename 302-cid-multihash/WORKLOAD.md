# 302-cid-multihash Benchmark Workload (IPFS / IPLD CIDv0 & CIDv1 Multi-Base + Binary Wire Roundtrip)

## Libraries Compared
- **Blood:** `cid_multihash` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `@derive(Copy)` 64-byte inline `Multihash` & `Cid`, canonical LEB128 varint fast path,
  O(1) 256-byte LUT Base16/Base32/Base64 codecs, `58^5` chunked `u32` limb Base58 codec,
  and zero-allocation `from_str_bytes` / `from_bytes` / `write_bytes_into` /
  `to_string_of_base_into` proven under `@budget(max_heap_allocs: 0)` on the full
  1,200-record fixture.
- **Rust:** `cid` `0.11.4` (`multiformats/rust-cid`, `MIT`, 20.3M+ downloads,
  `default-features = false, features = ["alloc"]`) — official `Cid::from_str`,
  `Cid::read_bytes`, `Cid::to_bytes`, `Cid::into_v1`, and `Cid::to_string_of_base`
  (`multibase 0.9`, `multihash 0.19.5`, `unsigned-varint 0.8.0`).

## Fixture (`fixture.bin`)
Deterministic compact `"CID1"` binary bundle (**64,468 bytes / 62.96 KiB**, SHA-256
`43e580c81b39b57a10cf8cf2361389a2c067cffee29aae0c1145c0ba77f0bf46`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"CID1"` magic, `count = 1,200` (u32 LE), `valid_count = 1,100`
  (u32 LE), `malformed_count = 100` (u32 LE).
- **Records (`1,200` records, each `kind: u8`, `len: u16 LE`, `payload: [u8; len]`):**
  - **`kind = 0` (`400` records):** Valid `CIDv0` Base58Btc (`Qm...`, 32-byte `SHA2_256`),
    including 40 records with `/ipfs/` and `https://ipfs.io/ipfs/` prefixes.
  - **`kind = 1` (`400` records):** Valid `CIDv1` `Base32Lower` (`b...`) across 8 multicodecs
    (`RAW 0x55`, `DAG_PB 0x70`, `DAG_CBOR 0x71`, `LIBP2P_KEY 0x72`, `GIT_RAW 0x78`,
    `ETH_BLOCK 0x90`, `DAG_JSON 0x0129`, `JSON 0x0200`) and 7 multihash profiles
    (`SHA2_256`, `SHA2_512`, `BLAKE3`, `SHA3_256`, `IDENTITY 16B`, `BLAKE2B_256`, `SHA1`).
  - **`kind = 2` (`200` records):** Valid `CIDv1` strings across 11 multibase encodings
    (`Base58Btc`, `Base58Flickr`, `Base16Lower`, `Base16Upper`, `Base64`, `Base64Pad`,
    `Base64Url`, `Base64UrlPad`, `Base32Upper`, `Base32PadLower`, `Base32HexLower`).
  - **`kind = 3` (`100` records):** Valid binary wire CIDs (40 `CIDv0` 34-byte records +
    60 `CIDv1` records including empty 0-byte identity digest and 5-byte `0x1_0000_0000`
    codec varint).
  - **`kind = 4` (`60` records):** Malformed CID strings (empty, 1-char, unknown multibase
    prefix, invalid Base58/Base32/Base16/Base64 characters & padding, explicit CIDv0,
    invalid version 2, non-minimal varint, truncated digest, digest size `65 > 64`).
  - **`kind = 5` (`40` records):** Malformed binary wire CIDs (empty, truncated CIDv0,
    explicit CIDv0, bad version, non-minimal version/codec varints, overflow varint,
    truncated digest, digest size `65 > 64`, upstream `cid 0.11.4` fuzz regression vector).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `1,200` records in `one_call(fixture.bin)`:
1. For `kind <= 3` (valid records):
   - Parse string (`Cid.from_str_bytes` / `Cid::from_str`) for `kind <= 2`, or exact binary
     wire (`Cid.from_bytes` / `Cid::read_bytes` + empty-tail check) for `kind == 3`.
   - Fold `kind`, `version` (`0`/`1`), `codec`, `hash.code()`, `hash.size()`, and exact
     `hash.digest()` bytes into `h`.
   - Encode binary wire (`write_bytes_into` / `to_bytes`), verify `wire.len() == encoded_len()`,
     fold `wire.len()` and `wire` bytes, and re-parse binary wire asserting `cid2 == cid`.
   - If `version == V0`, format `to_string_of_base(Base58Btc)` and fold its length and bytes.
   - Convert via `cid.into_v1()`, format both `to_string_of_base(Base32Lower)` and
     `to_string_of_base(Base58Btc)`, and fold both lengths and UTF-8 bytes into `h`.
2. For `kind == 4` (malformed string) and `kind == 5` (malformed binary):
   - Verify parsing fails (returning `REJECTED` if any malformed input is accepted), and fold
     `0x84` / `0x85` and `rec_len` into `h`.
3. After all records, verify `pos == data.len()`, `valid_seen == expected_valid`, and
   `malformed_seen == expected_malformed`, fold `valid_seen` and `malformed_seen` into `h`,
   and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.run_kernel(fixture.bin, 0, 1)`
under `@budget(max_heap_allocs: 0)`) and the independent JS BigInt oracle matching
`cid 0.11.4`:
- Hex: `0x333d16d53db163a0`
- Dec: `3692132374632555424`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `cid_multihash`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `cid 0.11.4` (`default-features = false, features = ["alloc"]`):** pure `no_std + alloc`
  Rust (`multibase 0.9`, `multihash 0.19.5`, `unsigned-varint 0.8.0`, zero OS/IO/RNG host
  imports) — compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.
