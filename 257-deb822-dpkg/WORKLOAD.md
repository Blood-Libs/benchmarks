# 257-deb822-dpkg Benchmark Workload (Deb822 `Packages` Index Parsing & `dpkg` Version Comparison)

## Libraries Compared
- **Blood:** `deb822_dpkg` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  parses the full `360`-stanza Deb822 `Packages` index and executes all `1,439` `dpkg`
  version comparisons in a single zero-allocation streaming pass via
  `deb822_dpkg.fold_deb822_stream_counted(data, FNV_OFFSET)` using SIMD
  `std.bytes.is_valid_utf8`, `std.bytes.find_byte`, and zero-alloc `DebVersionView` +
  arbitrary-length `verrevcmp_bytes` with **0 heap allocations across the entire 265 KiB
  corpus** (proven under `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `deb822-lossless` `0.5.21` (`jelmer/debian-parsers`, `Apache-2.0`, 308K+
  downloads on crates.io, `rowan` CST parser) + `debversion` `0.5.7`
  (`jelmer/debversion-rs`, `Apache-2.0`, 418K+ downloads on crates.io, official Rust
  `dpkg` version parser & comparator) — parses the exact same UTF-8 `Packages` buffer via
  `Deb822::from_str(s)` and `debversion::Version::from_str(&vs)`, compares versions with
  `Ord::cmp`, and folds every paragraph, field, version component, and ordering outcome
  into the identical FNV-1a 64-bit checksum.

## Fixture (`fixture.bin`)
Deterministic Debian `Packages` / `debian/control` index file (**271,483 bytes / 265.12 KiB**,
SHA-256 `5d105b50ee56ccf975e01625810612d0213879213c0273a72089c2d3a2315849`, verified 2×
identical via `gen_fixture.mjs` with fixed-seed Mulberry32 PRNG `0x257d8221`):

- **Corpus Totals (`360` realistic Debian binary package stanzas, `4,332` fields):**
  - Top-level `#` header comments, periodic inter-paragraph `#` section comments, and
    in-paragraph `#` comments preceding fields (`deb822-lossless 0.5.21` places
    paragraph-internal `#` comments before fields, not immediately before blank lines).
  - Full `Packages` fields: `Package`, `Source`, `Version`, `Architecture`, `Maintainer`
    (with UTF-8 names and RFC 2606 `@example.org` addresses), `Installed-Size`, `Depends`
    (mixing single-line, multi-line with value on line 1, and empty-first-line multi-line
    `Depends:\n ...`), `Breaks`, `Provides`, `Section`, `Priority`, `Homepage`
    (`https://packages.example.org/...`), `SHA256`, and multi-line `Description` with ` .`
    blank paragraph breaks plus `:colon`-prefixed and `# hash`-prefixed indented
    continuation lines.
  - **Rich `dpkg` versions (`360` parsed versions, `1,439` comparisons: `lt=709`, `eq=7`, `gt=723`):**
    - Epochs (`0:`, `1:`, `2:`, `3:`, and omitted epoch), pre-releases (`~alpha1`, `~beta2`,
      `~rc1`, `~rc2`, `~bpo12+1`, `~exp1`), vendor/repack suffixes (`+dfsg`, `+dfsg1`, `+ds1`,
      `+deb12u1`, `+git20250115.a1b2c3d`, `+really1.8.2`), revisions (`-1`, `-1ubuntu0.2`,
      `-1~bpo12+1`, `-1+b1`, `-1+nmu1`, `-0`), native packages (no `-revision`), leading-zero
      equivalences (`01.00~rc1 == 1.0~rc1`, `1:02.0+dfsg-01 == 1:2.0+dfsg-1`, `1.0-0 == 1.0`),
      and 20+ digit apt repository timestamps exercising arbitrary-length digit comparison
      (`num-bigint` in `debversion` vs zero-alloc `verrevcmp_bytes` in Blood).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

Fixed reference baseline versions parsed per call:
- `ref0 = "1.0~rc1"`
- `ref1 = "1:2.0+dfsg-1"`
- `ref2 = "2:5.10.0-1~bpo12+1"`

For each `Paragraph` in document order (`para_count += 1`):
1. Initialize `hp = FNV_OFFSET`, `fc = 0`.
2. Walk every `(key, value)` field in paragraph order (`fc += 1`), where `value` is the
   `'\n'`-joined logical value lines with leading continuation indentation stripped (exact
   `deb822-lossless` `Entry::value()` semantics):
   - Fold `key.len()`, `key` bytes, `value.len()`, `value` bytes into `hp`.
   - Track first case-insensitive occurrences of `"package"`, `"version"`, and `"description"`.
3. Parse the paragraph's `"Version"` string as a `dpkg` version and fold:
   - `(has_epoch << 1) | is_native`, `epoch_or_zero`, `upstream.len()`, `upstream` bytes,
     and either `(1, rev.len(), rev bytes)` or `0` if native.
   - Compare against `prev_ver` (if present), `ref0`, `ref1`, and `ref2` via `dpkg` order
     (`Less -> 1`, `Equal -> 2`, `Greater -> 3`), folding each code into `hp` and updating
     `ver_lt`, `ver_eq`, `ver_gt`.
4. Fold `meta_bits = has_pkg | (has_ver << 1) | (has_desc << 2)` into `hp`, then fold
   `fc` and `hp` into `h`.

After verifying `para_count > 0`, fold `para_count` (`360`), `total_fields` (`4,332`),
`ver_lt` (`709`), `ver_eq` (`7`), and `ver_gt` (`723`), flipping bit 0 if `h == REJECTED`.

Verified bit-exact across the independent dual oracle (`deb822-lossless 0.5.21` +
`debversion 0.5.7` + `dpkg verrevcmp`) in `gen_fixture.mjs` and full-fixture Blood BIR VM
execution (`bench_kernel.one_call` on all 271,483 bytes under `@budget(max_heap_allocs: 0)`):
- **Hex:** `0x5fa4ff3a07e795bd`
- **Dec:** `6891913954489505213`

## Rust Features & WASM32 Compatibility (`0` Host Imports)
- **Blood `deb822_dpkg`:** `caps: []`, `0 unsafe`, `0` external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `deb822-lossless 0.5.21` + `debversion 0.5.7`:**
  - `deb822-lossless = { version = "0.5.21", default-features = false }` disables optional
    `serde` and `pyo3`, retaining only `rowan 0.16` (`countme`, `hashbrown 0.14.5`,
    `rustc-hash`, `text-size`) and `regex 1` (`aho-corasick`, `memchr`, `regex-automata`,
    `regex-syntax`).
  - `debversion = { version = "0.5.7", default-features = false }` disables optional
    `chrono`, `jiff`, `serde`, `sqlx`, and `pyo3`, retaining only `lazy-regex 3`
    (`once_cell`, `regex 1`) and `num-bigint 0.4.6` (`num-integer`, `num-traits`).
  - Neither crate pulls `getrandom`, `libc`, `wasi`, `wasm-bindgen`, `std::time`, or
    `HashMap`/`RandomState` in runtime code, so the combined Rust benchmark builds
    freestanding for `wasm32-unknown-unknown` with **0 host imports**.
