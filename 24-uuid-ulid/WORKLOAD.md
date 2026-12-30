# Workload — `24-uuid-ulid` (`uuid_ulid` Blood vs Rust `uuid` 1.30 + `ulid` 3.0)

## What It Measures
High-throughput RFC 9562 UUID & ULID parsing, formatting, name-based hashing, and monotonic incrementing (zero heap allocation hot path):

1. **Section 1 (5,000 UUID strings):**
   - Balanced mix of lowercase hyphenated, uppercase hyphenated, 32-hex simple, braced `{...}`, and `urn:uuid:...` strings across RFC 9562 versions 1/3/4/5/6/7/8.
   - Parses each with `Uuid.parse_ascii` / `Uuid::try_parse_ascii`, formats to lowercase hyphenated in a stack `[u8; 36]` buffer, and folds the 36 bytes + version number into FNV-1a.
2. **Section 2 (2,000 names for UUIDv3 + UUIDv5):**
   - Computes both **UUIDv3 (MD5, `NAMESPACE_DNS`)** and **UUIDv5 (SHA-1, `NAMESPACE_URL`)** on all 2,000 names and folds all 32 generated raw bytes per name into FNV-1a.
3. **Section 3 (5,000 ULID strings):**
   - Parses each 26-char Crockford Base32 ULID, computes monotonic `.increment()`, encodes back to a 26-byte Crockford Base32 stack buffer, and folds the 26 bytes + `timestamp_ms()` into FNV-1a.

## Checksum Parity
Exact 64-bit FNV-1a (`P = 0x0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`) across Blood and Rust (Native + WASM32).

## Freestanding WASM32 Notes
Blood (`uuid_ulid`, `caps: []`, `0 unsafe`, 0 deps) compiles to freestanding `wasm32-unknown-unknown` with **0 host imports**. Rust uses `uuid` (`default-features = false, features = ["v3", "v5"]`) + `ulid` (`default-features = false`) to stay pure `no_std`/freestanding as well.
