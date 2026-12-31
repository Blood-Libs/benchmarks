# 124-socks-proxy-wire Benchmark Workload (HAProxy PROXY Protocol v1 & v2 Auto-Detect + TLV Walk + CRC32C Verification)

## Libraries Compared
- **Blood:** `socks_proxy_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `socks_proxy_wire.parse_header`, `V1Header`, `V2Header`, zero-allocation `TlvIter`,
  `RawTlv.parse_typed`, and `verify_raw_crc32c_tlv` (`std.hash.crc32c` / `std.hash.crc32c_from`).
- **Rust:** `ppp` `2.3.0` (`misalcedo/ppp`, `default-features = false`, Apache-2.0) —
  `ppp::HeaderResult::parse`, `ppp::v1::Header`, `ppp::v2::Header`, `h2.tlvs()`,
  `ppp::v2::TypeLengthValues::from` for nested `PP2_TYPE_SSL` sub-TLVs, plus an inline
  zero-dependency Castagnoli CRC32C verifier (`0x82F63B78`) matching HAProxy `PP2_TYPE_CRC32C`.

## Fixture (`fixture.bin`)
Deterministic `u16 BE` length-prefixed binary stream (**162,473 bytes**, SHA-256
`91a988648de562cbd9d8c8c4fef86ede7db633ed292bdbf2da8d3024b8f2ff52`) containing **1,650 realistic
HAProxy PROXY Protocol v1 and v2 headers** (deterministically shuffled with SplitMix64):
- **400 × v1 `TCP4`:** dotted-decimal IPv4 pairs + ports (`0..=65535`).
- **400 × v1 `TCP6`:** full 8-group, RFC 5952 `::`-compressed, leading/trailing `::`, and
  `::ffff:a.b.c.d` IPv4-embedded IPv6 pairs + ports.
- **100 × v1 `UNKNOWN`:** short `"PROXY UNKNOWN\r\n"` and extended ignored-metadata lines (`<= 107` B).
- **350 × v2 `INET` (IPv4) + TLVs:** `STREAM`/`DGRAM` headers carrying `ALPN (0x01)`,
  `Authority (0x02)`, valid Castagnoli `CRC32C (0x03)` (placed across start/middle/end of TLV list),
  `SSL (0x20)` with nested sub-TLVs (`0x21..=0x25`), `UniqueId (0x05)`, `NoOp (0x04)`,
  `NetNs (0x30)`, and AWS PrivateLink `PP2_TYPE_AWS (0xEA)` VPC Endpoint IDs.
- **350 × v2 `INET6` (IPv6) + TLVs:** same realistic TLV mix and valid `CRC32C`.
- **50 × v2 `LOCAL`/`UNSPEC` + `UNIX`:** 25 × `LOCAL`/`UNSPEC` health-check headers (`len=0`) and
  25 × `AF_UNIX` (216-byte NUL-padded paths) + `Authority`, `NetNs`, and valid `CRC32C`.

Totals across the 1,650 packets:
- v1 wire bytes: `50,884` B · v2 wire bytes: `108,289` B · framing (`1650 × 2` B): `3,300` B.
- Top-level TLVs walked: `3,394` · `PP2_TYPE_CRC32C` verifications: `493` · nested SSL sub-TLVs: `1,648`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Read each `u16 BE`-length-prefixed packet `pkt` until exact end of `data`.
2. Auto-detect and parse v1 or v2 (`parse_header` / `HeaderResult::parse`) and verify exact
   consumption (`consumed == pkt.len()`).
3. Fold into running FNV-1a:
   - **v1:** `version=1`, `pkt.len()`, `addr_kind` (`0=Unknown`, `1=Tcp4`, `2=Tcp6`); for `Tcp4`/`Tcp6`,
     fold `src_ip` octets, `dst_ip` octets, `src_port`, `dst_port`.
   - **v2:** `version=2`, `pkt.len()`, `command` (`0|1`), `address_family` (`0x00|0x10|0x20|0x30`),
     `protocol` (`0|1|2`), `addr_kind` (`0=Unspec`, `1=IPv4`, `2=IPv6`, `3=Unix`), address octets
     (4+4+ports for IPv4, 16+16+ports for IPv6, 108+108 for Unix).
   - **v2 TLVs:** walk every TLV; fold `kind`, `value.len()`, and `value` bytes.
     - If `kind == 0x03` (`PP2_TYPE_CRC32C`): verify `value.len() == 4` and Castagnoli CRC32C over
       the entire `pkt` with those 4 bytes zeroed matches `u32_be(value)` (else `REJECTED`); fold
       the verified `u32` CRC.
     - If `kind == 0x20` (`PP2_TYPE_SSL`): verify `value.len() >= 5`; fold `client` (`u8`) and
       `verify` (`u32 BE`), walk every nested SSL sub-TLV folding `sub.kind`, `sub.value.len()`,
       `sub.value` bytes, then fold `sub_count`.
     - After the TLV loop, fold `tlv_count`.
4. Verify `count > 0` and exact stream consumption, then mix `count` (`1650`).

Independent JS wire oracle expected checksum (`one_call(fixture.bin)`):
- Hex: `0x6683adbd36a927fa`
- Dec: `7386938841995225082`

## WASM32 Compatibility
Both Blood `socks_proxy_wire` (`caps: []`, `0 unsafe`, zero-alloc parsing) and Rust `ppp 2.3.0`
(`default-features = false`, pure Rust with `thiserror 2` and no OS/clock/random calls) target
freestanding `wasm32-unknown-unknown` with **0 host imports**.
