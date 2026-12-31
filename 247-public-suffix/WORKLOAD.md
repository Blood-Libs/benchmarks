# 247-public-suffix Benchmark Workload (Mozilla PSL Parsing & 4,000-Host Suffix/eTLD+1 Lookups)

## Libraries Compared
- **Blood:** `public_suffix` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  parses the full 58.31 KiB, 3,564-rule Mozilla Public Suffix List (`List.parse`) into a flat
  3-buffer reversed-label trie (`Vec<TrieNode>` 16 B/node, `Vec<EdgeSlot>` 16 B/slot single
  open-addressing table at 8,192 slots / 128 KiB with 0 rehashes, and a contiguous lowercase
  `Vec<u8>` label pool < 32 KiB) with O(1) `wildcard_child` links, then resolves `suffix()` and
  `domain()` (`eTLD+1`) across all 4,000 hostnames with **0 heap allocations per query**
  (`@budget(max_heap_allocs: 0)` proven in the Blood BIR VM).
- **Rust:** `publicsuffix` `2.3.0` (`rushmorem/publicsuffix`, MIT/Apache-2.0, 86.7M+ downloads on
  crates.io) with `default-features = false, features = ["std", "anycase"]` (`psl-types 2.0.11`,
  `unicase 2.6.0`, `std::collections::HashMap`) — parses the identical PSL bytes via
  `List::from_bytes(psl_bytes)` and resolves `list.suffix(host)` and `list.domain(host)` across
  all 4,000 hostnames (guarded by the same Mozilla PSL `is_valid_host` check used in upstream
  `publicsuffix 2.3.0` `tests/list.rs`).

## Feature & Parity Notes (`publicsuffix 2.3.0`)
- Inspected verbatim from crates.io tarballs `publicsuffix-2.3.0.crate` (SHA-256
  `6f42ea446cab60335f76979ec15e12619a2165b5ae2c12166bef27d283a9fadf`, commit
  `4f385ebad909b764176656cb1644fdc2d16bfa23`) and `psl-types-2.0.11.crate` (SHA-256
  `33cb294fe86a74cbcf50d4445b37da762029549ebeea341421c7c70370f86cac`).
- In `publicsuffix 2.3.0/Cargo.toml`: `default = ["punycode"]`, `punycode = ["idna"]`,
  `anycase = ["unicase"]`, `std = []`.
- Enabling `default-features = false, features = ["std", "anycase"]` gives Rust its fast
  `std::collections::HashMap` backend (O(1) per-label trie lookup instead of `BTreeMap`) and
  zero-copy case-insensitive lookups (`UniCase<Cow<str>>`, avoiding per-query `.to_lowercase()`
  allocations), without pulling in `idna 1.0`.
- `psl-types::List::suffix`/`domain` preserves the caller's original slice case and trailing FQDN
  `.` (e.g. `WWW.Example.CO.UK.` -> suffix `CO.UK.`, domain `Example.CO.UK.`), and expects valid
  hostnames (upstream `tests/list.rs` pre-filters leading `.` and `..`). Blood `List.suffix`/
  `List.domain` incorporates `is_valid_host` directly; `rust/src/kernel.rs` applies the identical
  `is_valid_host` pre-check so invalid hosts (`.com`, `.example.com`, `a..b`, `""`, `.`) reject
  identically on both sides.
- All non-ASCII rules and queries in `fixture.bin` are CJK ideographs (`中国`, `公司.cn`, `网络.cn`,
  `政务.cn`, `食狮`) which have no case variants, guaranteeing 100% byte-for-byte agreement between
  `unicase::UniCase` and ASCII case folding.

## Fixture (`fixture.bin`)
Deterministic `"PSL1"` framed binary corpus (**161,968 bytes / 158.17 KiB**, SHA-256
`3f242428cd82eb7e7f9bf8ccb1fe9d74c468fac6505daad5095054ea6cfdf9b8`, verified 2× identical via
`gen_fixture.mjs` with a fixed-seed Mulberry32 PRNG):

- **Framing:** `[4B "PSL1"][u32 LE psl_len][psl_bytes][u32 LE query_count][u16 LE host_len][host_bytes]...`
- **Public Suffix List (`59,709` bytes / `58.31 KiB`, `3,564` rules):**
  - `2,081` ICANN rules (`com`, `org`, `co.uk`, `com.br`, `gov.br`, `ac.jp`, `ne.jp`, Japanese
    prefectures/cities, US states + `k12`/`cc`/`lib`, Italian regions, Norwegian municipalities,
    Polish/Russian/Ukrainian/Chinese/Brazilian/Australian registries, `32` leftmost wildcards such as
    `*.ck`, `*.bd`, `*.mm`, `*.sch.uk`, `*.nom.br`, `*.kawasaki.jp`, `*.kobe.jp`, `*.yokohama.jp`,
    `8` exceptions `!www.ck` / `!city.*.jp`, and CJK IDNs `中国`, `公司.cn`, `网络.cn`, `政务.cn`).
  - `1,483` PRIVATE rules (`github.io`, `pages.dev`, `workers.dev`, `r2.dev`, `netlify.app`,
    `vercel.app`, `herokuapp.com`, `cloudfront.net`, `appspot.com`, `blogspot.*`, `uk.com`,
    `*.compute.amazonaws.com`, `*.s3.amazonaws.com`, `*.elb.amazonaws.com`, `*.platformsh.site`,
    AWS regional service endpoints across 31 regions, dynamic DNS, and multi-tenant PaaS zones).
- **4,000 hostname queries:**
  - `3,918` valid hosts (`3,792` known suffixes: `2,271` ICANN + `1,521` Private; `126` unlisted
    TLDs exercising the implicit `*` rule; `3,635` registrable domains; `283` bare public suffixes)
  - `82` invalid hostnames (`""`, `"."`, `".com"`, `".example.com"`, `"a..b"`, `"foo..bar.com"`,
    `"example.com.."`, whitespace)
  - Covers mixed-case ASCII, trailing-dot FQDNs, deep subdomains, DNS SRV labels (`_tcp`),
    wildcards, `!` exceptions, and UTF-8 CJK IDNs.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the 4,000 hostnames in order:
1. **Suffix:**
   - If `None` (invalid host): fold `0u64`.
   - If `Some(s)`: increment `valid_count`, compute `flags = (known_bit << 4) | (sec_code << 1) | fqdn_bit`
     (`sec_code`: `0 = None`, `1 = Icann`, `2 = Private`), update `known_count` / `icann_count` /
     `private_count`, and fold `1u64`, `flags`, `s.as_bytes().len()`, and every byte of `s.as_bytes()`.
2. **Registrable domain (`eTLD+1`):**
   - If `None`: fold `0u64`.
   - If `Some(d)`: increment `domain_count`, fold `1u64`, `d.as_bytes().len()`, and every byte of `d.as_bytes()`.

After all 4,000 queries, verify exact EOF (`pos == data.len()`) and fold `query_count`, `valid_count`,
`known_count`, `icann_count`, `private_count`, and `domain_count` (flipping bit 0 if `h == REJECTED`).

Verified bit-exact between the independent JS reference oracle (`publicsuffix 2.3.0` + `psl-types 2.0.11`)
and full-fixture Blood BIR VM execution of `bench_kernel.one_call(fixture.bin)`:
- Hex: `0xbc61088e513c1f98`
- Dec: `13574140159212658584`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `public_suffix`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `publicsuffix 2.3.0` (`default-features = false, features = ["std", "anycase"]`):**
  Pure-Rust dependency graph (`psl-types 2.0.11` `#![no_std]` + `unicase 2.6.0` `#![no_std]`) plus
  `std::collections::HashMap` (which uses no OS RNG host imports on `wasm32-unknown-unknown`).
  Performs zero filesystem, env, clock, or network syscalls -> compiles freestanding to
  `wasm32-unknown-unknown` with **0 host imports**.
