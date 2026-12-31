# 292-git-url-parse Benchmark Workload (Git URL Parsing, Validation & Provider Extraction)

## Libraries Compared
- **Blood:** `git_url_parse` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  single-pass 256-byte LUT scanner (`parse_bytes`) returning stack-only `GitUrlRef`
  spans + zero-allocation provider extractors (`GenericProviderRef`,
  `GitLabProviderRef` with subgroup indexing, `AzureDevOpsProviderRef`), verified
  at `0` heap allocations under `@budget(max_heap_allocs: 0)`.
- **Rust:** `git-url-parse` `0.6.0` (`tjtelan/git-url-parse-rs`, `MIT`, default
  `url` feature enabled as required by `src/types/mod.rs:15`) — `GitUrl::parse`
  (`nom 8` + `url 2.5`) + `GitUrl::provider_info::<GenericProvider | GitLabProvider | AzureDevOpsProvider>()`.

## Fixture (`fixture.bin`)
Deterministic compact `"GUP1"` binary bundle (**47,208 bytes / 46.10 KiB**, SHA-256
`5a399a1d50d15eb282754800df47b36ed0fbc69cdc2fb5ffe0965b1bb451bfa8`, verified 2× identical
via `gen_fixture.mjs` using Mulberry32 PRNG):

- **Header (16 bytes):** `"GUP1"` magic, `count = 800` (u32 LE),
  `expected_ok = 661` (u32 LE), `expected_prov_ok = 523` (u32 LE).
- **Records (`800` framed UTF-8 entries `[provider_tag: u8, len: u16 LE, bytes]`):**
  - **661 valid Git URLs (82.6%), 523 successful provider extractions:**
    - Curated upstream `git-url-parse 0.6.0` test vectors (`tests/parse.rs`,
      `tests/provider.rs`, `tests/trim_auth.rs`, `tests/url_interop.rs`, and
      `examples/multi.rs`).
    - **Generic (`provider_tag = 1`):** GitHub, Bitbucket, Codeberg, Gitea, and
      self-hosted HTTPS, HTTP+port, HTTPS+`user:token`, SCP (`git@host:path` and
      `host:path`), `ssh://`+port, `git+ssh://`, `ssh+git://`, short `git:`,
      `ftp://`, and `ftps://`, with and without `.git` suffix.
    - **GitLab (`provider_tag = 2`):** HTTPS, SCP, `ssh://`+port, authenticated
      HTTPS, and `git+ssh://` with `0` to `4` nested subgroup levels.
    - **Azure DevOps (`provider_tag = 3`):** HTTPS (`/_git/`) with/without user
      and PAT, plus SSH (`v3/` SCP and `ssh://:22/v3/`) with/without `.git`.
    - **Local & `git://` (`provider_tag = 0`):** `file:///...`, Unix relative/absolute
      (`../`, `./`, `/`, `~/`), Windows relative/absolute (`..\`, `c:\`), and
      upstream `git://` URLs.
    - **Valid URLs with provider errors:** `file://` rejected by `GenericProvider`
      (`ProviderUnsupported`), single-segment paths (`NomParseError` /
      `ProviderParseFail`), and 2-segment Azure paths (`NomParseError`).
  - **139 invalid Git URLs (17.4%):** covering `UrlParseError` (26 — unknown
    schemeless URLs, invalid IPv4), `InvalidPathEmpty` (29 — missing path,
    malformed userinfo, invalid host bracket), `InvalidPortNumber` (42 —
    non-numeric and `> 65535` ports), `InvalidPasswordUnsupported` (14 — SSH
    with password), `InvalidFilePattern` (14 — `file://localhost/...`), and
    `FoundNullBytes` (14 — embedded `\0`).
  - All 800 records are deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `800` records in `one_call(fixture.bin)`:
1. Parse the URL (`git_url_parse.parse_bytes` in Blood; `GitUrl::parse` in Rust):
   - If `Ok`: increment `ok_count`, fold `1`, optional `scheme`, `user`,
     `password`, `host` (presence tag + length + raw bytes), optional `port`,
     `path` (length + raw bytes), `print_scheme` flag, and `.git` suffix flag.
     Then dispatch provider extraction by `provider_tag`:
     - `1` (`GenericProvider`): fold `11`, `owner`, `repo` on `Ok` (increment
       `prov_ok`), or `10`, `err_code` on `Err`.
     - `2` (`GitLabProvider`): fold `21`, `owner`, subgroup count + each subgroup
       slice, `repo` on `Ok` (increment `prov_ok`), or `20`, `err_code` on `Err`.
     - `3` (`AzureDevOpsProvider`): fold `31`, `org`, `project`, `repo` on `Ok`
       (increment `prov_ok`), or `30`, `err_code` on `Err`.
     - `0`: fold `40`.
   - If `Err(e)`: increment `err_count`, fold `0`, `err_code(e)` (`0..=9`).
2. Verify `pos == data.len()`, `ok_count == expected_ok`, and
   `prov_ok == expected_prov_ok`, fold `(ok_count, err_count, prov_ok)`, and
   return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the
complete 47,208-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the
independent JS + WHATWG URL oracle matching `git-url-parse 0.6.0`:
- Hex: `0x41738cd1026a0b5d`
- Dec: `4716268064103598941`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `git_url_parse`:** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `git-url-parse 0.6.0` (default `url` feature):** all transitive runtime
  dependencies (`nom`, `memchr`, `url`, `form_urlencoded`, `percent-encoding`,
  `idna`/`icu_*`) are pure Rust with no OS/clock/random/WASI imports — compiles
  freestanding on `wasm32-unknown-unknown` with **0 host imports**.
