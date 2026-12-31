# 136-dhcp-wire Benchmark Workload (DHCPv4 RFC 2131/2132/3046 & DHCPv6 RFC 8415 Wire Decode)

## Libraries Compared
- **Blood:** `dhcp_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation streaming decoders `parse_header_v4`, `OptionIterV4`, `Ipv4ListIter`,
  `RelaySubOptIter`, `parse_header_v6`, `OptionIterV6`, `DuidView`, `IaHeaderView`,
  `IaAddrView`, `IaPrefixView`, `StatusCodeView`, `OroIter`, `Ipv6ListIter`
  (proven `@budget(max_heap_allocs: 0)` for the full `one_call` pass).
- **Rust:** `dhcproto` `0.15.0` (`bluecatengineering/dhcproto`, `default-features = false`) —
  `dhcproto::v4::Message::from_bytes` and `dhcproto::v6::Message::from_bytes` over `&[u8]`.

## Fixture (`fixture.bin`)
Deterministic length-prefixed binary stream (**197,559 bytes** / **192.9 KiB**, SHA-256
`6536e749c5036373ba3ae6c52a99a2b47f7dde10e6d3005ede76689627f49c36`) composed of **600 real DHCP
packets** framed as `(tag: u8 [4 = DHCPv4, 6 = DHCPv6], len: u16_be, payload[len])`:

- **350 × DHCPv4 (`147,553` B):** interleaved `Discover`, `Offer`, `Request`, `Ack`, `Inform`, and
  `Release` packets with full 236-byte BOOTP header, magic cookie `0x63825363`, `sname`/`file`
  fields, `End (255)` marker + BOOTP frame padding, and typed RFC 2132/3046 options emitted in
  strictly ascending `OptionCode` order:
  `SubnetMask (1)`, `Router (3)`, `DomainNameServer (6)`, `Hostname (12)`, `DomainName (15)`,
  `BroadcastAddr (28)`, `NtpServers (42)`, `RequestedIpAddress (50)`, `AddressLeaseTime (51)`,
  `MessageType (53)`, `ServerIdentifier (54)`, `ParameterRequestList (55)`, `MaxMessageSize (57)`,
  `Renewal (58)`, `Rebinding (59)`, `ClassIdentifier (60)`, `ClientIdentifier (61)`, and
  `RelayAgentInformation (82)` with sub-options `CircuitId (1)`, `RemoteId (2)`, and
  `LinkSelection (5)`.
- **250 × DHCPv6 (`48,206` B):** interleaved `Solicit`, `Advertise`, `Request`, `Reply`, and `Renew`
  packets with 4-byte header (`msg_type`, 24-bit `xid`) and typed RFC 8415/3646 options emitted in
  strictly ascending 16-bit `OptionCode` order:
  `ClientId (1)` (all 4 DUID formats: LLT/EN/LL/UUID), `ServerId (2)`, `IANA (3)` containing
  `IAAddr (5)` and `StatusCode (13)`, `ORO (6)`, `Preference (7)`, `ElapsedTime (8)`,
  `StatusCode (13)`, `RapidCommit (14)`, `DomainNameServers (23)` (4 IPv6 servers), and
  `IAPD (25)` containing `StatusCode (13)` and `IAPrefix (26)`.

Options and sub-options in every packet are emitted in strictly ascending option-code order so
Blood's zero-allocation streaming iterators and `dhcproto`'s sorted `BTreeMap` / sorted `Vec`
option maps traverse every option in identical order with zero sorting overhead on the Blood path.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Iterate all 600 framed `(tag, len, payload)` records, folding `tag` and `len`.
2. For `tag == 4` (DHCPv4): validate header + magic cookie `0x63825363` + `hlen <= 16`, fold
   `op`, `htype`, `hlen`, `hops`, `xid`, `secs`, `flags`, `ciaddr`, `yiaddr`, `siaddr`, `giaddr`,
   `chaddr.len()` and `chaddr` bytes, then decode and fold every typed option (including UTF-8
   validation on `Hostname`/`DomainName` and recursive sub-option decoding inside Option 82
   `RelayAgentInformation`) plus option count.
3. For `tag == 6` (DHCPv6): decode header (`msg_type`, 24-bit `xid`), then decode and fold every
   typed option (including DUID validation, `IANA` -> `IAAddr`/`StatusCode`, `IAPD` ->
   `StatusCode`/`IAPrefix`, `ORO`, `Preference`, `ElapsedTime`, `StatusCode` UTF-8 message,
   `RapidCommit`, and `DomainNameServers`) plus option count.
4. Verify exact end-of-stream consumption (`pos == data.len()`, `count > 0`) and fold `count` (`600`).

Independent JS wire oracle & Blood VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0xe7565aa015ab69a7`
- Dec: `16669610714363292071`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `dhcp_wire`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `dhcproto 0.15.0`:** unconditionally depends on `rand 0.10.1` (default features, pulling
  `getrandom 0.4`) and `hickory-proto 0.26.1` (`default-features = false`, pulling
  `once_cell/critical-section`). To compile freestanding `wasm32-unknown-unknown` with **0 host
  imports**:
  1. `rust/.cargo/config.toml` passes `--cfg getrandom_backend="unsupported"` for
     `[target.wasm32-unknown-unknown]` (the decode benchmark never invokes `rand::random()`, so
     `getrandom` compiles cleanly with zero JS/WASI imports and is eliminated under LTO).
  2. `rust/Cargo.toml` unifies transitive `critical-section = { version = "1", features = ["std"] }`
     so `once_cell` links cleanly on freestanding `wasm32-unknown-unknown` with zero unresolved
     `_critical_section_1_0_*` imports.
