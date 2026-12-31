# 282-ssri-integrity Benchmark Workload (W3C SRI Multi-Hash Parsing, Verification & Generation)

## Libraries Compared
- **Blood:** `ssri_integrity` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation multi-hash SRI parser/sorter (`parse_views`), zero-allocation `to_hex_into`
  and `format_views_into`, zero-allocation constant-time end-to-end verifier (`check_bytes`),
  and zero-allocation streaming multi-algorithm generator (`IntegrityOpts.finish_into_wipe`)
  backed by hardware-accelerated `std.crypto.Sha256` and SIMD `std.crypto.Sha512`/`Sha384`,
  verified under `@budget(max_heap_allocs: 0)` on the entire fixture.
- **Rust:** `ssri` `9.2.0` (`zkat/ssri-rs`, `Apache-2.0`, 6.32M+ downloads,
  `default-features = false`, omitting optional `serde`) — `Integrity::from_str`,
  `pick_algorithm()`, `to_hex()`, `Display` (`to_string()`), `Integrity::check()`, and
  `IntegrityOpts::new().algorithm(Sha256).algorithm(Sha512).chain(payload).result()`.

## Fixture (`fixture.bin`)
Deterministic compact `"SRI1"` binary bundle (**253,210 bytes / 247.28 KiB**, SHA-256
`f5cda38eb0cfb1747d3a348894881cf4fb6ce4d08e14e418faa672587975719b`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (24 bytes):** `"SRI1"` magic, `p1_count = 2,000` (u32 LE),
  `p1_expected_ok = 1,700` (u32 LE), `p2_count = 120` (u32 LE),
  `p2_expected_ok = 96` (u32 LE), `reserved = 0` (u32 LE).
- **Phase 1 (`2,000` records, `[len: u16 LE, utf8 bytes]`):**
  - **1,700 valid SRI strings:** realistic npm lockfile `sha512-...` hashes, `<script
    integrity="sha384-...">` and `sha256-...` tags, unsorted multi-hash combinations
    (`sha256` + `sha384` + `sha512`, `sha1` + `sha256`, `xxh3` + `sha256`), W3C `?ct=...`
    / `?foo=bar` options on secondary hashes, and ASCII whitespace variations (`' '`,
    `'\t'`, `'\n'`).
  - **300 invalid SRI strings:** unknown/unsupported algorithms (`md5`, `sha224`, `sha7`,
    `blake2b`, `blake3`, `crc32`, `xxh64`, uppercase `SHA256`/`SHA512`), missing `'-'`
    separators, partially corrupted multi-hash strings, and empty/whitespace-only strings.
  - Deterministically Fisher-Yates shuffled.
- **Phase 2 (`120` records, `[sri_len: u16 LE, payload_len: u16 LE, sri_bytes, payload_bytes]`):**
  - **120 realistic JS/module payloads** spanning **256 B .. 4,096 B** (including exact
    256 B, 512 B, 1 KiB, 2 KiB, 3 KiB, and 4 KiB boundaries), each paired with a
    multi-algorithm SRI header (`sha256` + `sha512`, `sha256` + `sha384`, `sha256` +
    `sha384` + `sha512`, and multi-`sha256`).
  - **96 valid (`80%`)** and **24 tampered (`20%`)**: half flip 1 bit in the payload and
    half corrupt the strongest (`sha512`/`sha384`) digest while leaving a weaker `sha256`
    digest valid, verifying W3C SRI §3.3.5 strongest-algorithm-only enforcement.
  - Deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

In `one_call(fixture.bin)`:
1. **Phase 1 (2,000 records):** Parse each SRI string; if valid and non-empty, increment
   `p1_ok`, run `pick_algorithm()`, `to_hex()`, and canonical sorted re-serialization,
   folding `1`, algorithm codes (`Sha512=512, Sha384=384, Sha256=256, Sha1=1, Xxh3=3`),
   hex length + bytes, and canonical SRI length + bytes into `h`; otherwise increment
   `p1_err` and fold `0`.
2. **Phase 2 (120 records):** Verify `payload` against `sri` (`check_bytes` vs
   `Integrity::check`), folding `1` + matched algorithm code on success or `0` on
   mismatch; then generate a fresh multi-algorithm `sha256` + `sha512` SRI via
   `IntegrityOpts` and fold the generated canonical string's length + bytes into `h`.
3. Verify `pos == data.len()`, `p1_ok == p1_expected_ok`, and `p2_ok == p2_expected_ok`,
   fold `p1_ok`, `p1_err`, `p2_ok`, `p2_fail` into `h`, and return `h` (`h ^ 1` if
   `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
253,210-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the independent
Node.js `node:crypto` parity oracle matching `ssri 9.2.0`:
- Hex: `0x25f5c003e8bd2a1b`
- Dec: `2735303471719590427`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `ssri_integrity`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `ssri 9.2.0` (`default-features = false`):** omits optional `serde`; all remaining
  dependencies (`sha2`, `sha-1`, `xxhash-rust`, `base64`, `hex`, `digest`, `thiserror`,
  `miette` with default empty features) are pure Rust and compile freestanding on
  `wasm32-unknown-unknown` with **0 host imports**.
