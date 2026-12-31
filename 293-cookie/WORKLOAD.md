# 293-cookie Benchmark Workload (RFC 6265 / RFC 6265bis HTTP Cookie & `CookieJar`)

## Libraries Compared
- **Blood:** `cookie` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  executes Sections 1 & 2 (`600` `Set-Cookie` headers + `300` multi-cookie `Cookie:`
  request headers) using zero-allocation borrowed span parsing (`parse_cookie_ref`,
  `parse_cookie_ref_encoded`, `SplitCookiesRef.next`, `SplitCookiesRef.next_encoded`)
  and zero-allocation slice formatting (`write_cookie_ref_into`,
  `write_cookie_ref_parts_into`) with reusable stack scratch buffers, plus Section 3
  (`80` `CookieJar` sessions) backed by SipHash-1-3 (`std.SecureMap`).
- **Rust:** `cookie` `0.18.4` (`SergioBenitez/cookie-rs`, `MIT OR Apache-2.0`,
  VCS SHA `583059dead6d14ccbc31ce4941047a7bb8c7601e`, `default-features = false`,
  `features = ["percent-encode"]`) — executes the exact same `600` `Set-Cookie`
  headers (`Cookie::parse`, `Cookie::parse_encoded`, `to_string`, `encoded().to_string`),
  `300` multi-cookie `Cookie:` headers (`Cookie::split_parse`,
  `Cookie::split_parse_encoded`), and `80` `CookieJar` sessions (`add_original`,
  `add`, `remove`, `force_remove`, `get`, `reset_delta`, `prefixed(Host)`,
  `prefixed(Secure)`, `iter`, `delta`).

## Fixture (`fixture.bin`)
Deterministic `"CKB1"` binary bundle (**171,888 bytes / 167.86 KiB**, SHA-256
`cc05429ca145795cb245b504d97a3d9a5d05b9213220bed780b38ea9f0a267a0`, verified 2×
identical via `gen_fixture.mjs` with fixed-seed Mulberry32 PRNG `0x293c007e`):

- **Header (16 bytes):** 4-byte magic `"CKB1"` + `set_cookie_count: u32 LE` (`600`) +
  `req_cookie_count: u32 LE` (`300`) + `jar_session_count: u32 LE` (`80`).
- **Section 1 (`600` `Set-Cookie` records — `565` valid, `35` rejected):**
  - Record layout: `mode: u8` (`0 = raw`, `1 = percent-encoded`), `len: u16 LE`, `utf8[len]`.
  - Covers all `cookie 0.18.4` attributes (`HttpOnly`, `Secure`, `Partitioned`,
    `SameSite=Strict/Lax/None` case-insensitive + invalid values, `Path`, `Domain`
    with/without leading `.` and double `..`, `Max-Age` positive/zero/negative/huge/empty/malformed),
    all four `Expires` date formats (`FMT1` IMF-fixdate with/without weekday, `FMT2`
    RFC 850 strict 2-digit year, `FMT3` ANSI C `asctime()`, `FMT4` hyphenated
    short-weekday + abbreviated years `69`/`70`), quoted values, percent-encoding
    (ASCII special chars + UTF-8), Unicode `White_Space` before cookie prefixes,
    and all 5 `ParseError` classes (`MissingPair`, `EmptyName`, `Utf8Error`,
    `InvalidControl`, `EncodedPrefix`).
- **Section 2 (`300` multi-cookie `Cookie:` request headers — `2,379` valid pairs, `163` errors):**
  - Record layout: `mode: u8` (`0 = split_parse`, `1 = split_parse_encoded`), `len: u16 LE`, `utf8[len]`.
  - 4–14 `;`-separated pairs per header including empty `;;`, Unicode whitespace
    segments, quoted values, `=` inside values (`c===`), percent-encoded pairs,
    and malformed / spoofed-prefix entries.
- **Section 3 (`80` `CookieJar` sessions, 15–20 ops each):**
  - Session layout: `op_count: u8`, followed by typed opcodes (`0=add_original`,
    `1=add`, `2=remove` on non-original delta keys, `3=force_remove`, `4=get`,
    `5=reset_delta`, `6=add_prefixed(Host)`, `7=get_prefixed(Host)`,
    `8=add_prefixed(Secure)`, `9=get_prefixed(Secure)`), including `Path`/`Domain`
    values containing `;` to exercise `cookie 0.18.4` attribute truncation.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`, `mix(h, v) = (h ^ v) * FNV_PRIME` (wrapping `u64`).

1. Validate `"CKB1"` magic, framing bounds, UTF-8 validity, and zero trailing bytes
   (returning `REJECTED` on any container error).
2. **Section 1:** For each `Set-Cookie` record, fold error code (`1..=5`) on failure,
   or `0` + `name`, `value`, `value_trimmed`, `http_only`, `secure`, `partitioned`,
   `same_site`, `max_age` (seconds), `expires_datetime` (Unix timestamp), `path`,
   `domain` (single leading `.` stripped), and re-serialized `Set-Cookie` bytes
   (raw when `mode == 0`, percent-encoded when `mode == 1`).
3. **Section 2:** For each `Cookie:` request header, fold every yielded item (`0` +
   `name`, `value`, `value_trimmed` on `Ok`, or `1..=5` on `Err`) followed by the
   yielded item count.
4. **Section 3:** Execute each session's `CookieJar` ops (folding `get` and
   `prefixed(Host|Secure).get` hashes immediately), then fold order-independent
   `(count, xor, wrapping_sum)` aggregates of per-cookie hashes over `jar.iter()`
   and `jar.delta()` so hash-table iteration order cannot affect the checksum.
5. Finally fold `(ok_set, err_set, ok_req, err_req)` (`565`, `35`, `2379`, `163`).
   If `h == REJECTED`, return `h ^ 1`.

Verified bit-exact across:
1. Independent JS `cookie 0.18.4` reference oracle over the full 171,888-byte `fixture.bin`
2. Full 171,888-byte `fixture.bin` execution of `bench_kernel.one_call` in the Blood BIR VM

- **Hex:** `0x1c582cbaadedebb3`
- **Dec:** `2042431611306109875`

## Rust Features & WASM32 Compatibility (`0` Host Imports)
- **Blood `cookie`:** `caps: []`, `0 unsafe`, `0` external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `cookie 0.18.4`:**
  - `cookie = { path = "../../../293-cookie/_upstream/cookie-0.18.4", default-features = false, features = ["percent-encode"] }`.
  - Depends only on `time 0.3` (`std`, `parsing`, `formatting`, `macros`, without
    `wasm-bindgen`) and `percent-encoding 2.0`.
  - All `Expires` dates are explicitly parsed timestamps (never calling
    `OffsetDateTime::now_utc()`), and `CookieJar::remove` in Section 3 operates
    strictly on non-original delta keys (while original keys are removed via
    `force_remove`), avoiding `Cookie::make_removal()`'s wall-clock `now_utc()`
    call so it runs deterministically and freestanding on `wasm32-unknown-unknown`
    with **0 host imports**.
