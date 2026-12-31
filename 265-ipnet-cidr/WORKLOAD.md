# 265-ipnet-cidr Benchmark Workload (BGP/Cloud IPv4 & IPv6 CIDR Aggregation + Lookup)

## Libraries Compared
- **Blood:** `ipnet_cidr` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation strict IPv4/IPv6 CIDR & host byte-slice parsers (`parse_ipv4_net_bytes`,
  `parse_ipv6_net_bytes`, `parse_ipv4_bytes`, `parse_ipv6_bytes`), 4-byte `Ipv4Addr`
  (`bits: u32`), 16-byte `Ipv6Addr` (`hi: u64, lo: u64`), `aggregate_v4` (packed `u64`
  interval radix sort via `std.Vec.sort_u64` + single-pass merge/emit), `aggregate_v6`
  (32-byte `V6Interval` `sort_unstable` + single-pass merge/emit), and zero-allocation
  `std.Iter` cursors (`Ipv4Subnets`, `Ipv6Subnets`, `Ipv4AddrRange`, `Ipv6AddrRange`).
- **Rust:** `ipnet` `2.12.3` (`krisprice/ipnet`, `MIT OR Apache-2.0`, 907.2M+ downloads,
  `default-features = false, features = ["std"]`, zero external dependencies) —
  `Ipv4Net`/`Ipv6Net` parsing via `FromStr`, `network`/`broadcast`/`netmask`/`hostmask`/
  `supernet`, `Ipv4Net::aggregate(&Vec<Ipv4Net>)` & `Ipv6Net::aggregate(&Vec<Ipv6Net>)`,
  `contains(&Ipv4Addr)` / `contains(&Ipv4Net)` / `contains(&Ipv6Addr)` / `contains(&Ipv6Net)`,
  `subnets(prefix + 3)`, and `hosts().take(16)`.

## Fixture (`fixture.bin`)
Deterministic compact `"IPN1"` binary bundle (**202,045 bytes / 197.31 KiB**, SHA-256
`f6632b2e526e56c2b52c10bd9b333c28721540d4401b0133c051e373908a0515`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (24 bytes):** `"IPN1"` magic, `n_v4_cidrs = 2400`, `n_v6_cidrs = 1600`,
  `n_v4_addrs = 2000`, `n_v6_addrs = 2000`, `subnet_delta = 3`, `host_take = 16`,
  `subnet_stride = 8`, `host_stride = 8`.
- **2,400 IPv4 CIDRs (`/8`..`/32`):** cascade-mergeable sibling trees (`/22`, `/21`, `/20`,
  `/28` split down to `/24` and `/32` with non-zero host bits), overlapping & nested VPC/BGP
  hierarchies + duplicates, RFC 3021 `/31` point-to-point links, `/32` hosts, and Issue #71
  high-boundary blocks (`255.255.255.252/31`, `.254/32`, `.255/32`) — aggregates cleanly
  from **2,400 → 1,073** disjoint supernets.
- **1,600 IPv6 CIDRs (`/24`..`/128`):** cascade-mergeable `/48` → `/51`, `/64` → `/67`
  (crossing the 64-bit `hi`/`lo` boundary), `/124` → `/127`, overlapping & nested ISP/ULA
  hierarchies, mixed-case hex, full 8-group uncompressed forms, RFC 5952 `::` compression,
  IPv4-mapped `::ffff:a.b.c.d/p`, and Issue #71 `ffff:...:fffe/128` + `ffff:...:ffff/128` —
  aggregates cleanly from **1,600 → 597** disjoint supernets.
- **2,000 IPv4 + 2,000 IPv6 query addresses:** ~60% interior hits (`1,213/2,000` IPv4,
  `1,201/2,000` IPv6) and ~40% misses and edge boundary probes (`network - 1`, `broadcast + 1`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

`one_call(fixture.bin)` executes four phases in lockstep:
1. **Parse & properties:** Parse all 2,400 IPv4 CIDRs and 1,600 IPv6 CIDRs, folding
   `(addr, prefix_len, network, broadcast, netmask, hostmask, supernet)` into `h`.
2. **Route aggregation:** Run `Ipv4Net::aggregate` (`2,400 → 1,073`) and
   `Ipv6Net::aggregate` (`1,600 → 597`), folding each aggregated table's length and every
   `(addr, prefix_len)`.
3. **Containment (`contains_ip` + `contains_net`):** Parse all 2,000 IPv4 and 2,000 IPv6
   query addresses, perform exact binary-search FIB lookup + 8 strided `contains` probes
   against the aggregated tables, and verify every original CIDR (`2,400` IPv4 + `1,600` IPv6)
   is contained by its aggregated supernet.
4. **Iterators (`subnets` + `hosts`):** Iterate `subnets(prefix + 3)` on every 8th aggregated
   prefix (when `prefix + 3 <= max`) and `hosts().take(16)` on every 8th aggregated prefix
   (respecting RFC 3021 `/31` and IPv4 `/30` vs IPv6 `/126` host rules).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete 202,045-byte
`fixture.bin`) and the independent BigInt JS oracle matching `ipnet 2.12.3`:
- Hex: `0x489c6007087f3ca1`
- Dec: `5232162450421267617`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `ipnet_cidr`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `ipnet 2.12.3` (`default-features = false, features = ["std"]`):** `#![no_std]`
  crate with zero required external dependencies (all optional deps `serde`/`heapless`/
  `schemars08`/`schemars1` disabled). Uses only `std::net`/`core::net`, `std::error::Error`,
  and `alloc::vec::Vec` (no OS syscalls, no threads, no `getrandom`), compiling 100%
  freestanding on `wasm32-unknown-unknown` with **0 host imports**.
- **API note (`2.12.3` crates.io vs git HEAD):** Crates.io `ipnet 2.12.3` defines
  `Ipv4Net::aggregate(&Vec<Ipv4Net>)` and `Ipv6Net::aggregate(&Vec<Ipv6Net>)` taking `&Vec<_>`
  (later changed to `&[_]` on git `main`), so `rust/src/kernel.rs` passes `&v4_nets` and
  `&v6_nets` directly.
