# 123-bgp-mrt-wire Benchmark Workload (BGP-4 & MRT Stream Parsing: `TABLE_DUMP_V2` + `BGP4MP`)

## Libraries Compared
- **Blood:** `bgp_mrt_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `bgp_mrt_wire.Reader` + `bgp_mrt_wire.decode_mrt_record`.
- **Rust:** `bgpkit-parser` `0.26.0` (`default-features = false, features = ["parser"]`) +
  `ipnet` `2.10` — `bgpkit_parser::parser::mrt::parse_mrt_record` over in-memory
  `std::io::Cursor<&[u8]>`.

## Fixture (`fixture.bin`)
Deterministic RFC 6396 concatenated MRT binary stream (**168,437 bytes**, SHA-256
`279082623cea76889b67b1db680662d7e66dc4150f55941a9070dccf0733f5a7`) containing **321 MRT records**
in standard RIPE RIS / RouteViews binary layout:
- **1 × `TABLE_DUMP_V2 / PEER_INDEX_TABLE`** (type `13`, subtype `1`):
  collector BGP ID `195.66.224.1`, view name `"route-views.linx"`, **16 peers** (8 IPv4 + 8 IPv6,
  4-byte ASNs).
- **120 × `TABLE_DUMP_V2 / RIB_IPV4_UNICAST`** (type `13`, subtype `2`):
  3–5 `RibEntry`s per prefix (480 total RIB entries) carrying `ORIGIN`, 4-byte `AS_PATH`
  (`AS_SEQUENCE` + periodic `AS_SET`), `NEXT_HOP`, `MED`, `LOCAL_PREF`, `COMMUNITIES` (5–8 entries
  including well-known `NO_EXPORT` / `NO_ADVERTISE` / `NO_EXPORT_SUBCONFED`), `EXTENDED_COMMUNITIES`
  (RFC 4360 / 5668 Route Target & Route Origin), and `LARGE_COMMUNITIES` (RFC 8092, 3–5 entries).
- **80 × `TABLE_DUMP_V2 / RIB_IPV6_UNICAST`** (type `13`, subtype `4`):
  3–5 `RibEntry`s per prefix (320 total RIB entries) carrying `ORIGIN`, 4-byte `AS_PATH`,
  abbreviated RFC 6396 §4.3.4 `MP_REACH_NLRI` (16-byte global & 32-byte global+link-local IPv6 next
  hops), `MED`, `LOCAL_PREF`, `COMMUNITIES`, `EXTENDED_COMMUNITIES`, and `LARGE_COMMUNITIES`.
- **120 × `BGP4MP / MESSAGE_AS4`** (type `16`, subtype `4`):
  - **52 IPv4 `UPDATE`s** with 3–6 withdrawn IPv4 prefixes, full path attributes (`ORIGIN`,
    `AS_PATH`, `NEXT_HOP`, `MED`, `LOCAL_PREF`, `ATOMIC_AGGREGATE`, 4-byte `AGGREGATOR`,
    `COMMUNITIES`, `ORIGINATOR_ID`, `CLUSTER_LIST`, `EXTENDED_COMMUNITIES`, `LARGE_COMMUNITIES`),
    and 8–12 announced IPv4 prefixes.
  - **48 IPv6 `UPDATE`s** with full RFC 4760 `MP_REACH_NLRI` (7–11 IPv6 prefixes, 16-byte / 32-byte
    IPv6 next hops), `MP_UNREACH_NLRI` (3–5 withdrawn IPv6 prefixes), and full path attributes.
  - **10 `OPEN`s** with RFC 5492 capabilities (`Multiprotocol` IPv4/IPv6 Unicast, `RouteRefresh`,
    `ExtendedNextHop`, `GracefulRestart`, `FourOctetAs`, `AddPath`).
  - **5 `KEEPALIVE`s** (19-byte header only).
  - **5 `NOTIFICATION`s** with error codes, subcodes, and diagnostic payload bytes.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Stream-decode every concatenated MRT record in `fixture.bin` until exact EOF.
2. Fold every MRT header (`timestamp`, `microseconds ?? 0`, `mrt_type`, `subtype`), `PEER_INDEX_TABLE`
   metadata + peers in deterministic index order (`0..peer_count`), `RIB_AFI` sequence number, prefix,
   entries, and all decoded path attributes (`ORIGIN`, `AS_PATH` segments/ASNs, `NEXT_HOP`, `MED`,
   `LOCAL_PREF`, `ATOMIC_AGGREGATE`, `AGGREGATOR`, `COMMUNITIES`, `ORIGINATOR_ID`, `CLUSTER_LIST`,
   `MP_REACH_NLRI`, `MP_UNREACH_NLRI`, `EXTENDED_COMMUNITIES`, `LARGE_COMMUNITIES`), and `BGP4MP`
   envelope + embedded `BgpMessage` fields (`OPEN` + capabilities, `UPDATE`, `NOTIFICATION`,
   `KEEPALIVE`, `ROUTE_REFRESH`) into the running FNV-1a 64-bit hash.
3. Verify exact end-of-stream consumption (`pos == data.len()`, `record_count > 0`) and mix
   `record_count` (`321`).

Independent JS wire oracle expected checksum (`one_call(fixture.bin)`):
- Hex: `0x34b1e97c9a23833f`
- Dec: `3797072682221273919`

## WASM32 Compatibility
Both Blood `bgp_mrt_wire` (`caps: []`, `0 unsafe`) and Rust `bgpkit-parser` `0.26.0`
(`default-features = false, features = ["parser"]`, disabling `rustls`, `oneio`, `reqwest`,
`flate2`/`bzip2`/`zstd`, `cli`, `rislive`, `wasm`/`wasm-bindgen`, and `serde`, leaving pure Rust
`bytes`, `ipnet`, `itertools`, `log`, `num_enum`, `bitflags`, `smallvec`, `regex`, `zerocopy`, and
`jiff` with `default-features = false, features = ["std"]` without `js` or `tz-system`) target
freestanding `wasm32-unknown-unknown` with **0 host imports**.
