# 276-email-address Benchmark Workload (RFC 5321/5322/6531 Email Validation & Component Parsing)

## Libraries Compared
- **Blood:** `email_address` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  LUT-accelerated zero-allocation parser (`parse_bytes_with_options`) returning
  `EmailParts` offsets directly over `[u8]` with single-pass ASCII fast path and exact
  general path, verified under `@budget(max_heap_allocs: 0)`.
- **Rust:** `email_address` `0.3.1` (`johnstonskj/rust-email_address`, `MIT OR Apache-2.0`,
  144.4M+ downloads, `default-features = false`, zero external dependencies) —
  `EmailAddress::parse_with_options` (the fastest public API in `0.3.1` supporting
  `Options`, error variants, and `local_part()`/`domain()` extraction).

## Fixture (`fixture.bin`)
Deterministic compact `"EML1"` binary bundle (**240,263 bytes / 234.63 KiB**, SHA-256
`134afcd1a19867aaaa8ec83897acc74f55d3fc3ceb2822183e391dcb6bab42be`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"EML1"` magic, `count = 7,000` (u32 LE),
  `expected_ok_default = 4,550` (u32 LE), `expected_ok_tld = 4,210` (u32 LE).
- **Records (`7,000` length-prefixed UTF-8 strings `[len: u16 LE, bytes]`):**
  - **4,550 valid candidates (65.0% under default `Options`; 4,210 under `minimum_sub_domains = 2`):**
    curated `email_address 0.3.1` `core_tests.rs` & `validator_tests.rs` seeds plus
    synthetic corporate/multi-subdomain emails, `+tag` and `atext` symbol addresses,
    quoted local-parts with spaces/double-dots/`@`/VCHAR escapes, display-name addresses
    (`Name <addr>`, `"Quoted" <addr>`, padded whitespace), IPv4 & IPv6 domain literals
    (`[127.0.0.1]`, `[IPv6:2001:db8::1]`, `[::ffff:...]`), dotless internal hosts
    (`@localhost`, `@mailserver1`), and RFC 6531 internationalized UTF-8 / IDN addresses
    (Chinese, Hindi/Devanagari, Ukrainian, Greek, German, Russian, Japanese, Spanish,
    French, Swedish).
  - **2,450 invalid candidates (35.0%):** consecutive dots, leading/trailing dots in local
    or domain, missing `@`, multiple `@` outside quotes, invalid domain labels
    (leading/trailing hyphen, underscore, special chars, >63 B label, >254 B domain),
    local-parts >64 B, empty local/domain/quotes, unquoted whitespace & specials, ASCII
    control chars (`\n`, `\r`, `\0`, `\x7f`), malformed IPv4/IPv6 domain literals,
    malformed display names (`MissingDisplayName`, `MissingEndBracket`), invalid quoted
    escapes, and non-alphanumeric Unicode label edges.
  - Valid and invalid records are deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `7,000` records in `one_call(fixture.bin)`:
1. Parse with `Options::default()`:
   - If `Ok`: increment `ok_def`, fold `1`, `local_part.len()`, `domain.len()` into `h`.
   - If `Err(e)`: increment `err_def`, fold `0`, `err_code(e)` (`0..=16`) into `h`.
2. Parse with `Options::default().with_minimum_sub_domains(2)`:
   - If `Ok`: increment `ok_tld`, fold `1`, `local_part.len()`, `domain.len()` into `h`.
   - If `Err(e)`: increment `err_tld`, fold `0`, `err_code(e)` (`0..=16`) into `h`.
3. After all records, verify `pos == data.len()`, `ok_def == expected_ok_default`, and
   `ok_tld == expected_ok_tld`, fold `(ok_def, err_def, ok_tld, err_tld)` into `h`, and
   return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
240,263-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the independent JS
oracle matching `email_address 0.3.1`:
- Hex: `0xbe87b9053f44da9d`
- Dec: `13729145421249698461`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `email_address`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `email_address 0.3.1` (`default-features = false`):** `#![no_std]` + `alloc` crate
  with **zero external dependencies** (all optional deps `serde`, `sqlx`, `diesel`,
  `utoipa`, `zeroize` and `std` disabled). Compiles 100% freestanding on
  `wasm32-unknown-unknown` with **0 host imports**.
