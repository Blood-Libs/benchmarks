# 226-java-properties Benchmark Workload (Spring Boot & i18n `java.util.Properties` Streaming Codec)

## Libraries Compared
- **Blood:** `java_properties` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  streams all logical lines directly over the input `[u8]` slice via `PropertiesLineIter` using
  SIMD nibble-table scanners (`std.bytes.find_stop_nibble`, `std.bytes.find_byte2`,
  `std.bytes.find_byte3`), zero-copy borrowing plain ASCII keys/values when `key_needs_unescape` /
  `val_needs_unescape` is `false` and unescaping escapes/continuations/Latin-1 bytes into fixed
  stack scratch buffers (`[u8; 1024]` / `[u8; 4096]`) via `unescape_into` — **0 heap allocations**
  across the entire 266.92 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the
  Blood BIR VM).
- **Rust:** `java-properties` `2.0.0` (`adamcrume/java-properties`, MIT, 6.64M+ downloads;
  dependencies: `encoding_rs 0.8.32`, `lazy_static 1.4.0`, `regex 1.5.5`) — iterates all logical
  lines via `PropertiesIter::new(Cursor::new(data))`, decoding every comment and key/value pair
  in exact file order.

## Fixture (`fixture.bin`)
Deterministic standard ISO-8859-1 `.properties` corpus (**273,325 bytes / 266.92 KiB**, SHA-256
`a1b0fcb22a187f694c6902e428b6bd58277cdaae2d6b76d7c88decf547eaa61e`, verified 2× identical via
`gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **2,708 key/value properties** and **57 `#` / `!` comments** (`max_key_utf8 = 95 bytes`,
  `max_val_utf8 = 161 bytes`), mixing LF (`\n`), CRLF (`\r\n`), and CR (`\r`) line endings:
  - **Spring Boot multi-service cluster configuration** (16 microservices × ~68 properties):
    JDBC URLs, HikariCP pools, Hibernate dialects, Kafka brokers, Resilience4j circuit breakers,
    feature flags, cache TTLs, HTTP client pools, metrics tags, empty values (`key=`, `key:`,
    `key`), escaped keys (`\ `, `\:`, `\=`), standard escapes (`\t`, `\n`, `\r`, `\f`, `\\`),
    preserved trailing spaces, multi-line SQL continuations (`\` + leading spaces/tabs),
    odd-backslash continuation (`\\\`), continuation joining `#`-prefixed tokens into values,
    and `#` comments ending in `\` that must not continue.
  - **i18n ResourceBundle catalog** (PT-BR, DE, JP — 420 blocks):
    BMP `\uXXXX` escapes (Portuguese, German, Japanese, Euro `\u20AC`, BMP symbols/dingbats
    `\u2705`, `\u2728`, `\u26A0`, `\u274C`, `\u2605`, `\u2713`, `\u23F0`, `\u26A1`), raw
    ISO-8859-1 printable bytes (`0xA0..=0xFF`, identical under both ISO-8859-1 and Windows-1252),
    and multi-line wrapped help guides.
  - **Specification edge-case block:** empty keys (`=val`, `=`), `:=` / `=:` separator precedence,
    key continuations before and within keys, non-special backslash escapes (`\b` -> `b`),
    even trailing backslashes (`\\`), and continuation into a blank line.
- **Note on UTF-16 surrogates in parity fixture:** Upstream `java-properties 2.0.0` decodes
  `\uXXXX` via `std::char::from_u32(val as u32)`, which returns `Err` on UTF-16 surrogate code
  units (`\uD800`..`\uDFFF`), and also runs `unescape()` on comments. Accordingly, `fixture.bin`
  restricts `\uXXXX` escapes to valid BMP code points and avoids `\uXXXX` inside comments for
  100% error-free parity with `java-properties 2.0.0`, while Blood `java_properties` additionally
  supports full Java SE UTF-16 surrogate pair decoding and encoding (covered in the Blood library's
  unit and property test suites).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For every logical line in order:
- On `Comment`: increment `comment_count`.
- On `Entry` / `KVPair(key, val)`:
  1. Increment `entry_count`.
  2. Fold `key.len()` and every UTF-8 byte of `key` into `h`.
  3. Fold `val.len()` and every UTF-8 byte of `val` into `h`.

Finally fold `entry_count` and `comment_count` into `h` (flipping bit 0 if `h == REJECTED`).

Independent byte-level JS oracle, exact `java-properties 2.0.0` Rust pipeline simulation, and
full-fixture Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum (`one_call(fixture.bin)`):
- Hex: `0x53c6beeaedcd142f`
- Dec: `6036722266757993519`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `java_properties`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `java-properties 2.0.0`:** Depends only on pure-Rust crates (`encoding_rs`,
  `lazy_static`, `regex`); in-memory parsing via `PropertiesIter::new(Cursor::new(data))` performs
  zero filesystem, clock, env, or network calls and compiles freestanding to
  `wasm32-unknown-unknown` with **0 host imports**.
