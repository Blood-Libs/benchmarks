# 254-netrc-auth Benchmark Workload (`.netrc` Credential Parsing & Multi-Line `macdef` Streaming)

## Libraries Compared
- **Blood:** `netrc_auth` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) — parses
  all 185 framed `.netrc` payloads in a single zero-allocation pass via
  `netrc_auth.fold_netrc_stream(payload, ParseOptions.netrc_rs_v012(false), h)` using SIMD
  `std.bytes.is_valid_utf8`, `std.bytes.find_byte`, and `std.bytes.find_stop_nibble` with
  **0 heap allocations across the entire corpus** (proven under `@budget(max_heap_allocs: 0)`
  in the Blood BIR VM).
- **Rust:** `netrc-rs` `0.1.2` (`yjhmelody/netrc-rs`, `MIT/Apache-2.0`, 971K+ downloads on
  crates.io) — parses the exact same UTF-8 `.netrc` payloads via `Netrc::parse(s, false)`
  and folds every `Machine` and `macdef` entry into the identical FNV-1a 64-bit checksum.

## Fixture (`fixture.bin`)
Deterministic length-prefixed binary bundle (**239,059 bytes / 233.46 KiB**, SHA-256
`2b9ba66a00593677654dad054b6264994a59c56dd8e6ee7ed4487e66432d4508`, verified 2× identical via
`gen_fixture.mjs` with fixed-seed Mulberry32 PRNG `0x254b8d19`):

- **Framing:** `[u32 LE payload_len][utf8_netrc_payload]` repeated `185` times.
- **Corpus Totals (`185` realistic CI/CD, Git, curl, FTP & package-registry `.netrc` files):**
  - `2,689` machine entries (`2,550` named `machine <host>` + `139` `default` fallbacks,
    `10..17` named machines per file, including duplicate host entries and UTF-8 hostnames
    such as `região.pkg.example`).
  - `278` multi-line `macdef` macro blocks totaling `898` trimmed command lines (`2..5`
    commands each, e.g., `init`, `deploy_tar`, `sync_mirror`, `fetch_checksums`).
  - Varied layouts: multi-line indented (`2`-space, `4`-space, `\t`) and single-line compact
    entries, mixed LF (`\n`) and CRLF (`\r\n`) outside `macdef`, varied field orders
    (`login`/`password`/`account`, `password`/`login`, `account`/`login`/`password`).
  - Uses RFC 2606 `.example` domains and synthetic obvious fixture credentials exclusively
    (`demo-user-*`, `ci-bot-*`, `synthetic-tok-*`, `sample-pass-*`, `acct-tier-*`).
- **Crates.io `netrc-rs 0.1.2` Compatibility Notes:**
  - The published crates.io tarball `netrc-rs 0.1.2` (`.cargo_vcs_info.json` SHA
    `e1f5792a3ceaa346bd19e3e9d12db4ea44ae7b77`) does **not** skip `#` comments under
    `Netrc::parse(s, false)` (comment skipping was added later on upstream Git `HEAD`
    `5ea9163174da4a046cea285a179a4a64c3201c9f` and not published to crates.io). Accordingly,
    `fixture.bin` omits `#` comments so crates.io `netrc-rs 0.1.2` parses all 185 payloads
    under strict `Netrc::parse(s, false)` (`netrc_auth` supports `#` comments by default in
    `ParseOptions.standard()` and disables them in `ParseOptions.netrc_rs_v012(false)`).
  - Crates.io `netrc-rs 0.1.2`'s `Tokens::next_commands()` advances its `Chars` iterator by
    byte count (`0..=line.len()`), which drifts on CRLF or multi-byte UTF-8 inside `macdef`.
    All `macdef` blocks in `fixture.bin` therefore use ASCII command lines with LF (`\n`)
    terminated by `\n\n`, while entries outside `macdef` mix LF/CRLF and UTF-8 freely.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each length-prefixed `.netrc` payload:
1. Validate UTF-8 and parse all `machines` (including `default` entries as `name: None`) and
   `macdefs` in file order.
2. Compute `h_m` (starting at `FNV_OFFSET`) over every machine in order:
   for each of `(name, login, password, account)`, fold `1`, `len`, and UTF-8 bytes if present,
   or `0` if absent.
3. Compute `h_mac` (starting at `FNV_OFFSET`) over every `(name, cmds)` in `macdefs`:
   fold `name.len()`, `name` bytes, then for each trimmed `cmd` fold `cmd.len()` and `cmd`
   bytes, then fold `cmds.len()`.
4. Fold into the corpus accumulator `h`: `machines.len()`, `h_m`, `macdefs.len()`, `h_mac`.

After verifying `pos == data.len()` and `file_count > 0`, fold `file_count` (`185`), flipping
bit 0 if `h == REJECTED`.

Verified bit-exact across the independent literal `netrc-rs 0.1.2` JS oracle in
`gen_fixture.mjs` and full-fixture Blood BIR VM execution (`bench_kernel.one_call` under
`@budget(max_heap_allocs: 0)`):
- **Hex:** `0xee8c4d6635941b41`
- **Dec:** `17189198979147242305`

## Rust Features & WASM32 Compatibility (`0` Host Imports)
- **Blood `netrc_auth`:** `caps: []`, `0 unsafe`, `0` external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `netrc-rs 0.1.2`:**
  - `netrc-rs = { version = "0.1.2", default-features = false }`
  - Published `0.1.2` `Cargo.toml` has **zero `[dependencies]`** and **zero `[features]`**
    (the `[features]` table `default = ["std"]` was only added post-`0.1.2` on Git `HEAD`).
  - Because `feature = "std"` is absent in `0.1.2`, `src/lib.rs` compiles purely against
    `core` + `extern crate alloc` with zero OS/FS/clock/env/RNG calls, producing a
    freestanding `wasm32-unknown-unknown` `cdylib` with **0 host imports**.
