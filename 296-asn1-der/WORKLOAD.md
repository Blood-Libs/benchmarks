# 296-asn1-der Benchmark Workload (ITU-T X.690 ASN.1 DER Streaming Decode, Validation & Canonical Re-Encode)

## Libraries Compared
- **Blood:** `asn1_der` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` streaming `SliceReader` (`NestedGuard` in-place
  framing, `begin_set_of_verified`, `EXPLICIT`/`IMPLICIT` context-specific tagging),
  64-byte stack `ObjectIdentifier`, Gregorian `UtcTime`/`GeneralizedTime`, and
  single-pass auto-length `SliceWriter` writing into a reusable `[u8; 2048]` stack
  buffer, with the entire 800-record `process_records` loop proven under
  `@budget(max_heap_allocs: 0)`.
- **Rust:** `der` `0.8.3` (`RustCrypto/formats`, `Apache-2.0 OR MIT`, crates.io VCS
  commit `ea3b305a38f96c03b49a54c9ec54ef2a2ca04629`, `default-features = false`,
  `features = ["oid", "alloc"]`: `#![no_std]` + `alloc` with `const-oid 0.10`) —
  zero-copy `SliceReader`, `SetOfRef<AnyRef>`, `ContextSpecific` / `ContextSpecificRef`,
  `ObjectIdentifier`, `UtcTime`, `GeneralizedTime`, `UintRef`, `BitStringRef`,
  `OctetStringRef`, and stack `SliceWriter` into `[u8; 2048]`.

## Fixture (`fixture.bin`)
Deterministic compact `"DER1"` binary bundle (**233,912 bytes / 228.43 KiB**, SHA-256
`e937630273671e1f398d5d2ce17b7d82fdc204daa28f8386b2c872e05029f1bc`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG and an independent pure-JS
DER encoder + FNV-1a oracle):

- **Header (16 bytes):** `"DER1"` magic, `count = 800` (u32 LE), `reserved0 = 0` (u32 LE),
  `reserved1 = 0` (u32 LE).
- **Records (`800` records, `200` each of `4` PKI & canonical-rejection profiles):**
  Each record is framed as `[kind: u8, sub: u8, rlen: u32 LE, payload: [u8; rlen]]`:
  - **Kind `0` (200 records — X.509 v3 Certificate):** 5-level nested `SEQUENCE` with
    `[0] EXPLICIT` version (`u8`), 16–20 byte `UintRef` serials (forcing leading `0x00`
    sign octets on half), `AlgorithmIdentifier` (`OID` + `NULL`), Issuer & Subject
    canonical multi-valued RDN `SET OF` (`PrintableString` + multibyte `UTF8String`,
    X.690 §11.6 sorted), `Validity` (`UTCTime` 1995–2045 + `GeneralizedTime` 2050–2095),
    `SubjectPublicKeyInfo` (`OID`s + 65/97-byte `BIT STRING`), `[3] EXPLICIT` Extensions
    (nested BasicConstraints `OCTET STRING` decoded & re-encoded, KeyUsage `BIT STRING`
    with `1..=7` unused bits and zero trailing pad bits, SAN `[2] IMPLICIT IA5String`),
    and outer signature `AlgorithmIdentifier` + 64–128 byte `BIT STRING` (crossing `0x82`
    multi-byte DER lengths).
  - **Kind `1` (200 records — PKCS#8 v2 AsymmetricKeyPackage):** `INTEGER` version,
    `AlgorithmIdentifier` (`OID` + `OID`/`NULL`), 32–270 byte `OCTET STRING` private key
    (crossing `0x81` and `0x82` lengths), `[0] IMPLICIT SET OF` canonical 2-attribute
    collection (`SEQUENCE { OID, UTF8String }`), and RFC 8410 `[1] IMPLICIT BIT STRING`
    public key.
  - **Kind `2` (200 records — X.509 CRL + Signed Integers + High-Tag `[35]`):** signed
    `i64` version (including `-129`), `AlgorithmIdentifier`, `UTCTime` + `GeneralizedTime`,
    3–6 revoked certificate entries (`UintRef` serial, `UTCTime`, signed `i64` reason
    spanning `0`, `-1`, `-128`, `-32768`, `100000`, `IA5String` comment), and `[0] EXPLICIT`
    CRL extensions with `u64` CRL number, signed negative/positive `i64` delta base, and
    high-tag-number `[35] EXPLICIT UTF8String` (`0xBF 0x23`).
  - **Kind `3` (200 records — Malformed & Non-Canonical DER Rejection Suite):** 20 each
    of 10 distinct X.690 DER violations that MUST fail strictly: indefinite length (`0x80`),
    non-minimal long length (`0x81 0x03`), non-canonical `BOOLEAN` (`0x01..0xFE`, empty,
    2-byte), non-canonical/empty `INTEGER` (`02 00`, `00 <0x80`, `FF >=0x80`), invalid
    `BIT STRING` (empty, `unused > 0` on empty, `unused >= 8`), malformed `OID` (empty,
    leading `0x80`, unterminated), invalid `PrintableString` (`'@'`), invalid UTF-8
    (`0xFF 0xFE`), invalid `UTCTime`/`GeneralizedTime` (month 13, non-leap Feb 29, missing
    `'Z'`), invalid/non-minimal tags (`9F 05`, `5F 80 20`, constructed `BOOLEAN` `0x21`),
    unsorted `SET OF`, truncated `SEQUENCE`, and trailing bytes.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `800` records in `one_call(fixture.bin)`:
1. Mix `kind` and `sub` (`u8` as `u64`).
2. For valid records (`kind` `0`, `1`, `2`):
   - Stream-decode every field via `SliceReader`, folding all decoded values in canonical
     field order (`OID` DER value bytes, `UintRef` magnitude bytes, signed/unsigned
     integers as `u64`, `UTCTime`/`GeneralizedTime` Unix seconds, `BitStringRef`
     `unused_bits`/`bit_len`/`raw_bytes`, string/octet bytes via `mix(h, len)` + bytes).
   - Re-encode all decoded values canonically into a `[u8; 2048]` stack buffer via
     `SliceWriter`, assert exact byte-for-byte equality with the original DER payload,
     and mix `re_encoded.len()` into `h`.
3. For malformed records (`kind == 3`):
   - Attempt strict DER decoding; if decoding succeeds (`Ok`), immediately return `REJECTED`.
   - On strict rejection (`Err`), mix `0x52_45_4A_00 | sub` and `payload.len()` into `h`.
4. After all records, verify `pos == data.len()`, mix `count` (`800`) into `h`, and return
   `h` (`h ^ 1` if `h == REJECTED`).

Verified 100% bit-for-bit between the Blood BIR VM (`bench_kernel.one_call` on the
complete 233,912-byte `fixture.bin`, with `process_records` under `@budget(max_heap_allocs: 0)`)
and the independent pure-JS DER encoder & FNV-1a oracle in `gen_fixture.mjs`:
- Hex: `0x12b5be9726fa08ba`
- Dec: `1348193219870591162`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `asn1_der` (`v0.1.0`):** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `der 0.8.3` (`default-features = false`, `features = ["oid", "alloc"]`):**
  `#![no_std]` + `alloc` crate depending only on `const-oid 0.10` (`no_std`, zero deps) —
  compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.
