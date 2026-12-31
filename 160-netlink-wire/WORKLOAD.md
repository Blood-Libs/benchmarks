# 160-netlink-wire Benchmark Workload (Linux Kernel Netlink RFC 3549 + NLA + Genl + Rtnetlink)

## Libraries Compared
- **Blood:** `netlink_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `netlink_wire.NetlinkMessageIter`, `NetlinkMessageView`, `ErrorMessageView`,
  `DoneMessageView`, `OverrunMessageView`, `NlaIter` / `NlaView` (including recursive
  `NLA_F_NESTED` descent and `NLA_F_NET_BYTEORDER` flags), and subsystem views
  (`IfInfoMessageView`, `IfAddrMessageView`, `RouteMessageView`, `NeighbourMessageView`,
  `GenlMessageView`) — **0 heap allocations** across the entire `one_call` on the real
  210.97 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `netlink-packet-core` `1.0.0` (`rust-netlink/netlink-packet-core`, MIT, 55.7M+
  downloads on crates.io, zero external dependencies) — `NetlinkBuffer::new`,
  `NetlinkHeader::parse`, `ErrorBuffer::new` (`code`, `original_request`, `extended_ack`),
  `DoneBuffer::new` (`code`, `extended_ack`), `NlasIterator::new` yielding `NlaBuffer`
  (`kind_bare`, `is_nested`, `is_network_byteorder`, `value`), and `parse_u16`/`parse_i32`/`parse_u32`.

## Fixture (`fixture.bin`)
Deterministic RFC 3549 Linux Netlink multi-message stream (**216,036 bytes / 210.97 KiB**,
SHA-256 `1e68aa1e0b41010d70990f3e9e42e70b32b076997b46988a670db69933c3426c`) containing
**500 4-byte-aligned Netlink messages** and **5,579 Netlink attributes (NLAs)**:

- **300 Route / Generic Netlink data messages (`type >= 16`, `NLM_F_MULTI`):**
  - `180×` `RTM_NEWLINK` (`16`, 16B `ifinfomsg`)
  - `30×` `RTM_NEWADDR` (`20`, 8B `ifaddrmsg`)
  - `30×` `RTM_NEWROUTE` (`24`, 12B `rtmsg`)
  - `30×` `RTM_NEWNEIGH` (`28`, 12B `ndmsg`)
  - `30×` Generic Netlink (`34`, 4B `genlmsghdr`)
  - Each message carries 10–11 top-level NLAs covering `u8`, `u16`, `u32`, `u64`, NUL-terminated
    C strings, IPv4, IPv6, 6B MAC, `NLA_F_NET_BYTEORDER` big-endian integers, binary stats blobs,
    and 2-level `NLA_F_NESTED` attribute containers with 3–5 child NLAs each.
- **80 `NLMSG_ERROR` (`type = 2`):**
  - `30×` ACKs (`code = 0`) with 16B echoed original request header
  - `25×` negative errno (`-2`, `-13`, `-17`, `-22`) with 16B echoed original request header
  - `25×` `NLM_F_CAPPED | NLM_F_ACK_TLVS` carrying 3 extended ACK NLAs (`MSG`, `OFFS`, `COOKIE`)
- **60 `NLMSG_DONE` (`type = 3`, `NLM_F_MULTI`):**
  - `30×` plain `code = 0` dump terminators
  - `30×` `NLM_F_ACK_TLVS` dump terminators (`code = 0` / `-22`) with 2 extended ACK NLAs
- **60 `NLMSG_NOOP` (`30×`, `type = 1`) / `NLMSG_OVERRUN` (`30×`, `type = 4`, 13–36B payloads aligned to 4B)**

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each Netlink message in `fixture.bin`:
1. Fold 16-byte header fields: `length`, `message_type`, `flags`, `sequence_number`, `port_number`.
2. Dispatch on `message_type`:
   - `NLMSG_NOOP (1)`: fold tag `1`, `payload.len()`.
   - `NLMSG_ERROR (2)`: fold tag `2`, `code as u32`, `orig_header.len()`, `orig_header` bytes,
     `ext_ack_nlas.len()`, and if non-empty recursively fold all extended ACK NLAs + count.
   - `NLMSG_DONE (3)`: fold tag `3`, `has_code (0|1)`, `code as u32 (0 if absent)`,
     `extended_ack.len()`, and if non-empty recursively fold all extended ACK NLAs + count.
   - `NLMSG_OVERRUN (4)`: fold tag `4`, `payload.len()`, `payload` bytes.
   - `RTM_NEWLINK (16)` / `RTM_NEWADDR (20)` / `RTM_NEWROUTE (24)` / `RTM_NEWNEIGH (28)` /
     `GENL (34)`: parse & fold subsystem header fields, then recursively fold every NLA
     (`kind_bare`, `is_nested`, `is_net_byteorder`, `value.len()`; descending into nested child
     NLAs when `is_nested`, else folding `value` bytes) + NLA count.
3. Advance by `NLMSG_ALIGN(header.length)`.
4. At EOF verify `msg_count > 0` (`500`) and fold `msg_count`, `total_nlas` (`5579`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x7fd0968b4f31a54f`
- Dec: `9210026763045938511`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `netlink_wire`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `netlink-packet-core 1.0.0`:** zero external crate dependencies; uses only in-memory slice
  and integer decoding from `std` with no OS/filesystem/clock/RNG/thread calls — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
