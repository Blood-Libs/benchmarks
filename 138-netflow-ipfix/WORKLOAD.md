# 138-netflow-ipfix Benchmark Workload (NetFlow v5, NetFlow v9 & IPFIX Stateful Decode)

## Libraries Compared
- **Blood:** `netflow_ipfix` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `netflow_ipfix.NetflowParser`, `netflow_ipfix.V5FlowIter`, `netflow_ipfix.V9FlowSetIter`,
  `netflow_ipfix.IpfixSetIter`, `netflow_ipfix.V9TemplateCache`, `netflow_ipfix.IpfixTemplateCache`,
  and zero-copy `netflow_ipfix.decode_field_view_by_type`.
- **Rust:** `netflow_parser` `1.0.6` (`mikemiles-dev/netflow_parser`, `default-features = false`,
  `MIT OR Apache-2.0`) — `NetflowParser::default().parse_bytes(pkt)`.

## Fixture (`fixture.bin`)
Deterministic `u16_be` length-prefixed capture (**181,152 bytes**, **176.91 KiB**, SHA-256
`bfd66298f4bb6f3d5d05b660ac561fb0b9c8822ea8fe6d7b47addb311a153a89`) containing **180 realistic
interleaved NetFlow/IPFIX packets** and **2,640 total flow records**:
- **60× NetFlow v5** (`59,040 B` wire payload): 20 flows/packet = **1,200 flows** (`src_addr`,
  `dst_addr`, `next_hop`, `input`, `output`, `d_pkts`, `d_octets`, `first`, `last`, `src_port`,
  `dst_port`, `tcp_flags`, `protocol`, `tos`, `src_as`, `dst_as`, `src_mask`, `dst_mask`).
- **60× NetFlow v9 (RFC 3954)** (`60,300 B` wire payload): Template FlowSets (`id=0`) announcing
  IPv4 Template `256` (16 fields, 63 B/record) and IPv6 Template `257` (16 fields, 99 B/record)
  periodically (packets 0, 20, 40) + Data FlowSets alternating IPv4 & IPv6 with 11/13 flows/packet
  (mean 12 = **720 flows**) and 32-bit padding alignment (1 or 3 padding bytes per Data FlowSet).
- **60× IPFIX (v10, RFC 7011)** (`61,452 B` wire payload): Template Sets (`id=2`) announcing
  IPv4 Template `258` (14 fields, 65 B/record) and IPv6 Template `259` (14 fields, 101 B/record)
  covering `octetDeltaCount`, `packetDeltaCount`, `sourceIPv4Address`/`sourceIPv6Address`,
  `destinationIPv4Address`/`destinationIPv6Address`, `ipNextHopIPv4Address`/`ipNextHopIPv6Address`,
  `sourceTransportPort`, `destinationTransportPort`, `protocolIdentifier`, `tcpControlBits`,
  `bgpSourceAsNumber`, `bgpDestinationAsNumber`, `flowStartMilliseconds`, `flowEndMilliseconds`,
  `sourceMacAddress`, with 11/13 flows/packet (mean 12 = **720 flows**) and 32-bit padding alignment.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Construct a fresh stateful `NetflowParser`.
2. Iterate every `u16_be`-framed packet in `fixture.bin` in sequence (rejecting any truncation or trailing bytes).
3. Decode the packet according to its version (`5`, `9`, or `10`), ingesting v9/IPFIX templates into the stateful cache and resolving subsequent Data FlowSets/Sets from cached templates (any `NoTemplate` returns `REJECTED`).
4. Fold every packet header field and every decoded flow record field (IPs, next hops, ports, protocol, TCP flags/control bits, byte/packet counters, ASNs, masks/interfaces, timestamps, MAC addresses) into the running FNV-1a 64-bit accumulator in exact wire field order.
5. Mix final `pkt_count` (`180`) and `total_flows` (`2640`).

Independent JS wire oracle expected checksum (`one_call(fixture.bin)`):
- Hex: `0x8db8231b1b6ded1a`
- Dec: `10211950754393877786`

## WASM32 Compatibility
- **Blood `netflow_ipfix`:** `caps: []`, `0 unsafe`, `0 extern service`, `0` host imports on freestanding `wasm32-unknown-unknown`.
- **Rust `netflow_parser 1.0.6` (`default-features = false`):** depends only on `nom`, `nom-derive`, `serde`, and `lru` (`hashbrown`/`foldhash`), with default `ttl_config: None` and `pending_flows: None` (never invoking `Instant::now()` or OS entropy) — freestanding `wasm32-unknown-unknown` with **0 host imports**.
