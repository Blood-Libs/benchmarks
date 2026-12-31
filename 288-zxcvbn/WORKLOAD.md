# 288-zxcvbn Benchmark Workload (Password Strength Estimation Across All 7 Matchers)

## Libraries Compared
- **Blood:** `zxcvbn` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  full `zxcvbn.zxcvbn_bytes(password, user_inputs)` returning complete `Entropy`
  (`score`, `guesses`, unsaturated `guesses_log10`, 4 `CrackTimes` scenarios, optimal
  `Match` sequence, and `Option<Feedback>`), backed by a single unified zero-allocation
  static dictionary (`93,855` words in immutable `const str` tables with 2-char prefix
  early rejection and register-width binary search), direct-indexed `const str` keyboard
  adjacency graphs (`2,544` bytes total), and a single-allocation flat DP table.
- **Rust:** `zxcvbn` `3.1.2` (`shssoichiro/zxcvbn-rs`, MIT, 15.1M+ downloads,
  `default-features = false`) — `zxcvbn::zxcvbn(password, &user_inputs)` using its
  6 `lazy_static!` `HashMap` frequency dictionaries, 4 `HashMap` adjacency graphs,
  `fancy-regex` + `regex`, and per-position `HashMap` DP table.

## Fixture (`fixture.bin`)
Deterministic compact `"ZXV1"` binary bundle (**11,246 bytes / 10.98 KiB**, SHA-256
`81841b8ed9e822ad0393edb1295733691a1e46fcf7849548aa5a92e7bfafb5c3`, verified 2× identical
via `gen_fixture.mjs` with Mulberry32 PRNG):

- **Header (16 bytes):** `"ZXV1"` magic, `count = 600` (u32 LE), `reserved0 = 0` (u32 LE),
  `reserved1 = 0` (u32 LE).
- **Records (`600` `(password, user_inputs)` pairs):**
  Each record encodes `[pw_len: u8, pw_utf8, ui_count: u8, (u_len: u8, u_utf8)...]`.
  Covers all 7 `zxcvbn` match patterns and edge cases:
  - Common leaked passwords & all 6 frequency dictionaries (`passwords`,
    `english_wikipedia`, `female_names`, `male_names`, `surnames`, `us_tv_and_film`).
  - Reversed dictionary words (`drowssap`, `rehtom`, `nogard`, etc.).
  - L33t substitutions (`p@ssw0rd`, `4dm1n`, `m0th3r`, `1ove7ime`, `$unsh1n3`, etc.).
  - Keyboard spatial patterns across all 4 layouts (`qwerty`, `dvorak`, `keypad`,
    `mac_keypad`).
  - Single-char, multi-char, embedded, and multibyte emoji repeats (`aaaaaa`, `aabaab`,
    `abababab`, `x🐱🐶🐱🐶`, `passwordpassword`).
  - Ascending, descending, digit, and skip-delta sequences (`abcdef`, `987654`, `0369`,
    `abcbabc`, `!jihg22`).
  - Recent years and calendar dates with and without separators — all years kept inside
    `2010..=2044` so `max(|year - REFERENCE_YEAR|, MIN_YEAR_SPACE = 20) == 20` across
    reference years `2025..=2030`, guaranteeing year-invariant parity between Rust's
    wall-clock `REFERENCE_YEAR` and Blood's deterministic `DEFAULT_REFERENCE_YEAR`.
  - Caller-supplied `user_inputs` (1–4 entries: usernames, emails, cities, brands, Unicode).
  - Multi-word passphrases, UTF-8 multibyte passwords (`08märz2010`, `𐰊𐰂𐰄𐰀𐰁`, `MÜLLER`),
    high-entropy random strings, and `u64::MAX`-saturating inputs
    (`!QASW@#EDFR$%TGHY^&UJKI*(OL`).
  - Balanced score distribution across all 5 scores: `score 0: 115`, `score 1: 179`,
    `score 2: 120`, `score 3: 81`, `score 4: 105`.
  - Every record verified invariant to DP `HashMap` iteration order and reference years
    `2025..=2030`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `600` records in `one_call(fixture.bin)`:
1. Decode UTF-8 `password` and `ui_count` UTF-8 `user_inputs`.
2. Run full `zxcvbn(password, user_inputs)` (`zxcvbn.zxcvbn_bytes` vs `zxcvbn::zxcvbn`).
3. Fold `score` (`0..=4` as `u64`) and exact `guesses` (`u64`) into `h`:
   `h = mix(mix(h, score_u64), guesses)`.
4. Verify `pos == data.len()`, fold `count` into `h`, and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit across all 600 records between the Blood BIR VM (`bench_kernel.one_call`
+ per-record verification) and the independent `zxcvbn 3.1.2` oracle:
- Hex: `0xd99ac3dd12133a2a`
- Dec: `15680060406902241834`

## WASM32 Compatibility (`wasm_rust_unsupported: true` on Rust side)
- **Blood `zxcvbn` (`caps: []`, `0 unsafe`, zero external dependencies):** 100% pure and
  deterministic (no wall-clock `Instant::now()` or `Date` syscalls). Compiles freestanding
  to `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `zxcvbn 3.1.2` (`wasm_rust_unsupported: true`):** In upstream `zxcvbn 3.1.2`,
  `src/lib.rs` (lines 47–81, `time_scoped`) and `src/scoring.rs` (lines 90–109,
  `REFERENCE_YEAR`) unconditionally require host imports on `target_arch = "wasm32"`:
  - With default features (`not(feature = "custom_wasm_env")`): pulls `wasm-bindgen` and
    `web-sys` to call `performance.now()` and `js_sys::Date::new_0().get_full_year()`,
    emitting JS host imports.
  - With `feature = "custom_wasm_env"`: links `#[link(wasm_import_module = "zxcvbn")]`
    `extern "C" { fn unix_time_milliseconds_imported() -> u64; }`, which also requires a
    host import.
  There is no feature flag in `zxcvbn 3.1.2` to disable host time imports on `wasm32`.
  Per `HARNESS.md` §1.5, the Native Linux x86_64 Blood-vs-Rust duel runs in full while
  Blood's freestanding 0-import WASM32 measurements are reported alongside.
