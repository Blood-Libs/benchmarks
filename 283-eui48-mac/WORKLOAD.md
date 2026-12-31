# 283-eui48-mac Benchmark Workload (IEEE EUI-48 / MAC-48 Parsing, Predicates & 3-Mode Formatting)

## Libraries Compared
- **Blood:** `eui48_mac` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external
  dependencies) — branchless 8-byte/4-byte SWAR + 256-byte LUT parser
  (`parse_bytes_range`), O(1) bitmask predicates (`is_unicast`, `is_local`,
  `is_broadcast`, `is_nil`), and 512-byte packed hex-pair LUT zero-allocation
  formatting (`format_into` across `Canonical`, `HexString`, and `DotNotation`)
  into a reused `[u8; 32]` stack buffer, verified under
  `@budget(max_heap_allocs: 0)` across the entire 13,785-byte corpus in the
  Blood BIR VM.
- **Rust:** `eui48` `1.1.0` (`abaumhauer/eui48`, `MIT/Apache-2.0`, 1.79M+
  downloads, tarball SHA-256
  `887418ac5e8d57c2e66e04bdc2fe15f9a5407be20b54a82c86bd0e368b709701`, VCS SHA-1
  `7a72ad41e34470dae157bbb5418a5e343f23cda4`, `default-features = false`
  leaving only pure-Rust `regex 1`) — `MacAddress::parse_str`, predicates
  (`is_unicast`, `is_local`, `is_broadcast`, `is_nil`), and official
  `eui48 1.1.0` formatters (`to_canonical`, `to_hex_string`, `to_dot_string`).
  *(Note: `eui48 1.1.0` exposes no zero-allocation formatting API; even
  `fmt::Display` calls `self.to_string(disp_fmt)` internally, so calling
  `to_canonical`, `to_hex_string`, and `to_dot_string` directly is the fastest
  official `eui48 1.1.0` API.)*

## Fixture (`fixture.bin`)
Deterministic compact `"MAC1"` binary bundle (**13,785 bytes / 13.46 KiB**,
SHA-256 `ad30c4fdaa1bf5d286405a725d495c0e465ad4d39fd1c04d31a07a0b9ae27619`,
verified 2× byte-identical via `gen_fixture.mjs` with fixed-seed Mulberry32
PRNG `0x283e4801`):

- **Header (16 bytes):** `"MAC1"` magic, `count = 800` (u32 LE),
  `expected_ok = 600` (u32 LE), `reserved = 0` (u32 LE).
- **Records (`800` length-prefixed ASCII strings `[len: u8, bytes]`):**
  - **600 valid MAC candidates (75.0%):** curated edge cases (nil, broadcast,
    RFC 1112 IPv4 multicast, RFC 2464 IPv6 multicast, VMware/Docker OUIs,
    upstream `eui48 1.1.0` vectors) plus realistic OUI-weighted and uniform
    48-bit MACs across all five representations accepted identically by both
    `eui48 1.1.0` and `eui48_mac`:
    - Colon `xx:xx:xx:xx:xx:xx` (~25%)
    - Hyphen `xx-xx-xx-xx-xx-xx` (~25%)
    - Cisco dot `xxxx.xxxx.xxxx` (~18%)
    - Bare hex `xxxxxxxxxxxx` (~16%)
    - `0x` hex `0xxxxxxxxxxxxx` (~16%)
    with lowercase (50%), uppercase (30%), and mixed-case (20%) hex digits.
  - **200 invalid candidates (25.0%):** curated upstream `eui48 1.1.0` error
    vectors plus mixed-separator/overlong/truncated inputs, bad hex octets
    across all formats, uppercase `0X` prefixes, EUI-64 23-byte strings,
    wrong-byte-count 11..=17 strings, separator-only strings, and ARP/network
    garbage — every single candidate verified by dual JS oracles in
    `gen_fixture.mjs` to be identically rejected by both `eui48 1.1.0` and
    strict `eui48_mac`.
  - Valid and invalid records are deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`, `mix(h, v) = (h ^ v) * FNV_PRIME` (wrapping
`u64`).

For each of the `800` records in `one_call(fixture.bin)`:
1. Parse the record (`eui48_mac.parse_bytes_range` vs `MacAddress::parse_str`):
   - If `Ok(mac)`: increment `ok_count`, pack the 4 predicates into a bitmask
     `flags = (is_unicast ? 1 : 0) | (is_local ? 2 : 0) | (is_broadcast ? 4 : 0) | (is_nil ? 8 : 0)`,
     fold `1` and `flags` into `h`, then format `mac` in order as `Canonical`
     (`xx-xx-xx-xx-xx-xx`, 17 bytes), `HexString` (`xx:xx:xx:xx:xx:xx`, 17
     bytes), and `DotNotation` (`xxxx.xxxx.xxxx`, 14 bytes), folding each
     output's length and exact ASCII bytes into `h`.
   - If `Err(_)`: increment `err_count` and fold `0` into `h`.
2. After all records, verify `pos == data.len()` and `ok_count == expected_ok`,
   fold `ok_count` (`600`) and `err_count` (`200`) into `h`, and return `h`
   (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit across:
1. Dual independent JS oracles in `gen_fixture.mjs` (both strict `eui48_mac`
   and literal `eui48 1.1.0` regex parser)
2. Full 13,785-byte `fixture.bin` execution of `bench_kernel.one_call` in the
   Blood BIR VM under `@budget(max_heap_allocs: 0)`

- **Hex:** `0xbd70fbffcf24f061`
- **Dec:** `13650687546670510177`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `eui48_mac`:** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host
  imports** and **0 heap allocations** across the entire workload.
- **Rust `eui48 1.1.0` (`default-features = false`):** Disabling the default
  `rustc-serialize` feature leaves only pure-Rust `regex 1` (`regex-automata`,
  `regex-syntax`, `aho-corasick`, `memchr`) with zero OS/FS/clock/RNG syscalls,
  compiling freestanding on `wasm32-unknown-unknown` with **0 host imports**
  under `lto = "fat"`.
