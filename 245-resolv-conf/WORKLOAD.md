# 245-resolv-conf Benchmark Workload (Multi-Profile `/etc/resolv.conf` Corpus)

## Libraries Compared
- **Blood:** `resolv_conf` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  streams each length-prefixed `/etc/resolv.conf` payload directly over `[u8]` via
  `fold_resolv_stream` (`ResolvDirectiveIter` + `WordIter` + SIMD `std.bytes.find_byte` /
  `find_byte2` / `find_stop_nibble` / `is_valid_utf8`), parsing IPv4/IPv6/scope IDs,
  `sortlist` networks, all 18 `options` keywords, OpenBSD `lookup`/`family`, `domain`,
  `search` (including comma-word skipping), and `last_search` precedence with **0 heap
  allocations** across the entire 191.35 KiB / 600-file `fixture.bin` (proven under
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `resolv-conf` `0.7.6` (`tailhook/resolv-conf` / `hickory-dns/resolv-conf`,
  `MIT OR Apache-2.0`, 162.9M+ downloads, `default-features = false`, zero external
  dependencies) — parses each in-memory `&[u8]` payload via `Config::parse(&[u8])` and folds
  every semantic field (`nameservers`, `get_domain()`, `get_search()`,
  `get_last_search_or_domain()`, `sortlist`, `lookup`, `family`, `ndots`, `timeout`,
  `attempts`, and all 14 boolean option flags).

## Fixture (`fixture.bin`)
Deterministic length-prefixed corpus (`u32 LE byte_len` + UTF-8 `/etc/resolv.conf` payload)
containing **600 realistic `/etc/resolv.conf` files** (**195,946 bytes / 191.35 KiB**,
SHA-256 `ea72fc62ca67a1c9a0e9675655f91e097098827821d54ee0e3551293797a9031`, verified 2×
identical via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Kubernetes / CoreDNS pods (100 files):** `ndots:5`, 6-domain `search` lists, IPv4 + IPv6
  CoreDNS + nodelocaldns nameservers, `edns0`, `single-request-reopen`, `timeout`/`attempts`,
  `rotate`, `no-tld-query`, `#` and `;` inline comments.
- **Dual-stack Linux edge servers (100 files):** IPv4, global IPv6, IPv4-mapped IPv6
  (`::ffff:192.0.2.x`), link-local scoped IPv6 (`fe80::...%eth0`/`%ens3`/`%em0`/`%1`),
  `domain` + `search` (including comma-word skip cases), `rotate`, `inet6`, `no-tld-query`.
- **systemd-resolved stubs (100 files):** `127.0.0.53`, `::1`, scoped link-local IPv6,
  `edns0`, `trust-ad`, `no-reload`, `no-aaaa`, `use-vc`, `single-request`.
- **Enterprise glibc `sortlist` hosts (100 files):** explicit IPv4 masks, implicit
  trailing-zero-byte IPv4 masks (`/8`, `/16`, `/24`, `/32`), explicit & implicit IPv6 masks,
  repeated `sortlist` clear-and-replace cases, `debug`, `no-check-names`, `ip6-bytestring`,
  `ip6-dotint` + `no-ip6-dotint` toggling.
- **OpenBSD / FreeBSD hosts (100 files):** `lookup file bind` (+ custom extra DBs `yp`/`nis`/
  `mdns`/`ldap`), `family inet6 inet4` / `inet4 inet6`, `search` followed by `domain` to
  exercise `LastSearch::Domain` precedence.
- **Tab-delimited / CRLF / Docker & Alpine musl containers (100 files):** hard `\t`
  whitespace, `\r\n` endings, inline `#` and `;` comments directly adjacent to tokens,
  `ndots:0`, `use-vc`, `edns0`, `rotate`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For every length-prefixed file payload in order:
1. Compute `h_ns` (starting from `FNV_OFFSET`) over `nameservers`:
   - `V4(ip)`: `mix(4)`, fold 4 IPv4 octets.
   - `V6(ip, scope)`: `mix(6)`, fold 16 IPv6 octets, then `mix(1), mix(scope.len), fold(scope)`
     if scoped else `mix(0)`.
2. Compute `h_sort` (starting from `FNV_OFFSET`) over `sortlist`:
   - `V4(addr, mask)`: `mix(4)`, fold 4 addr octets, fold 4 mask octets.
   - `V6(addr, mask)`: `mix(6)`, fold 16 addr octets, fold 16 mask octets.
3. Compute `h_lookup` (`File -> 1`, `Bind -> 2`, `Extra(s) -> 3, s.len, s`) and `h_family`
   (`Inet4 -> 4`, `Inet6 -> 6`), each starting from `FNV_OFFSET`.
4. Fold into `h` in order:
   - `nameservers.len`, `h_ns`
   - `domain` (`1, d.len, d` or `0`)
   - `search` (`1`, each `s.len, s`, `search.len`; or `0`)
   - `get_last_search_or_domain()` (each `d.len, d`, then `eff_count`)
   - `sortlist.len`, `h_sort`
   - `lookup.len`, `h_lookup`, `family.len`, `h_family`
   - `ndots`, `timeout`, `attempts`, and packed 14-bit `flags_mask`.

Finally fold `file_count` (`600`) into `h` (flipping bit 0 if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`@budget(max_heap_allocs: 0)` `one_call` on the
complete 195,946-byte `fixture.bin`) and the independent JS oracle matching `resolv-conf 0.7.6`:
- Hex: `0x227ad209ff35f156`
- Dec: `2484529084826513750`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `resolv_conf`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `resolv-conf 0.7.6` (`default-features = false`):** zero external dependencies;
  `Config::parse` and all parsed types (`ScopedIp`, `Network`, `Lookup`, `Family`) are pure
  in-memory Rust without OS syscalls. `Config::get_system_domain` declares
  `extern "C" { fn gethostname }`, which is uncalled by `bench_rust` and completely eliminated
  by `lto = "fat"` + `wasm-ld --gc-sections`, yielding freestanding `wasm32-unknown-unknown`
  with **0 host imports**.
