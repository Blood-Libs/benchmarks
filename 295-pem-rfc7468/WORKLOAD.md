# 295-pem-rfc7468 Benchmark Workload (RFC 7468 PEM Multi-Block Parse, Decode & Re-Encode)

## Libraries Compared
- **Blood:** `pem_rfc7468` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  SIMD (`u8x32`/`u8x16`) boundary scanners (`find_begin_marker`, `find_end_marker`,
  `find_dashes5`, single-pass `find_header_separator`), zero-allocation `PemStream` +
  `HeaderSpanIter` + single-pass Muła-Lemire SIMD Base64 decoder (`decode_base64_pem_into`,
  64-char line fast path with zero intermediate whitespace-stripping copy) and direct
  SIMD line-wrapped encoder (`encode_pem_into` / `encode_pem_with_raw_headers_into`,
  48B → 64B + EOL fast path) into reusable stack scratch buffers (`4 KiB` DER + `8 KiB`
  encoded) — **0 heap allocations** across all 240 PEM blocks (416,227 bytes), proven
  under `@budget(max_heap_allocs: 0)` in the Blood BIR VM.
- **Rust:** `pem` `4.0.1` (`jcreekmore/pem-rs`, `MIT`, VCS SHA-1
  `f3bcf613b6a923b952f9f70885826ad97716109a`, `default-features = false` so `#![no_std]` +
  `alloc` via `base64 0.23.0`) — `pem::parse_many(data)` + `pem.headers().iter()` +
  `pem::encode_config(p, cfg)` with alternating `LineEnding::LF` / `LineEnding::CRLF`.

## Fixture (`fixture.bin`)
Deterministic realistic multi-PEM trust store & cryptographic bundle (**416,227 bytes /
406.47 KiB**, SHA-256 `e515433d2ab5609b700b67b1455cf35c4bddb9948a8951e317d9bc445fdf4f47`,
verified 2× identical via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG seeded
with `0x2950_7468`):

- **Total blocks:** `240` valid PEM blocks (`282,293` decoded DER bytes, `403,257`
  re-encoded PEM bytes; max block `2,594` DER bytes / `3,620` re-encoded bytes).
- **Line endings & framing mix:**
  - `120` CRLF (`\r\n`) blocks and `120` LF (`\n`) blocks.
  - `101` blocks preceded by realistic OpenSSL-style `Bag Attributes` / `subject=` /
    `issuer=` / `# comment` explanatory prose headers.
  - `33` packed (back-to-back without blank lines) blocks.
  - `46` blocks carrying RFC 1421 / PGP armor headers (`Proc-Type: 4,ENCRYPTED` +
    `DEK-Info: ...` or `Version:` + `Comment:`), including blocks with interior ASCII
    whitespace inside Base64 lines.
- **Label distribution (`11` distinct PEM labels):**
  - `83` `CERTIFICATE` (850–2,000 B DER)
  - `52` `RSA PRIVATE KEY` (unencrypted PKCS#1 + legacy RFC 1421 encrypted)
  - `25` `CERTIFICATE REQUEST` (CSR)
  - `24` `X509 CRL` (1,100–2,600 B DER)
  - `16` `PRIVATE KEY` (PKCS#8)
  - `11` `PGP SIGNATURE` (with `Version` / `Comment` headers)
  - `9` `EC PRIVATE KEY`
  - `8` `PGP PUBLIC KEY BLOCK` (with `Version` / `Comment` headers)
  - `7` `RSA PUBLIC KEY`
  - `3` `PUBLIC KEY`
  - `2` `ENCRYPTED PRIVATE KEY`

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each parsed PEM block `idx = 0..count` in `one_call(fixture.bin)`:
1. Fold label length and UTF-8 bytes (`tag.len()`, `tag`).
2. Iterate all RFC 1421 header `(key, value)` pairs in forward order, folding each trimmed
   `key.len()`, `key`, `value.len()`, `value`, then fold `hdr_count`.
3. Fold decoded DER binary length and bytes (`der.len()`, `der`) and accumulate `total_der`.
4. Re-encode the block with `line_wrap = 64` and alternating line endings (`LF` on even
   `idx`, `CRLF` on odd `idx`), preserving any headers; fold `enc.len()` and `enc` bytes
   and accumulate `total_enc`.
5. After all blocks, verify `count > 0`, fold `count`, `total_der`, and `total_enc` into `h`,
   returning `h` (`h ^ 1` if `h == REJECTED`).

Verified 100% bit-for-bit between the Blood BIR VM (`bench_kernel.run_kernel(fixture.bin, 0, 1)`
under `@budget(max_heap_allocs: 0)`) and the independent JS BigInt oracle matching `pem 4.0.1`:
- Hex: `0x1fc8db3bc73dc2e7`
- Dec: `2290321460310164199`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `pem_rfc7468` (`v0.1.0`):** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `pem 4.0.1`:** Compiled with `default-features = false` (`#![no_std]` + `alloc`,
  depends only on `base64 0.23.0` with `features = ["alloc"]`) — compiles 100% freestanding
  on `wasm32-unknown-unknown` with **0 host imports**.
