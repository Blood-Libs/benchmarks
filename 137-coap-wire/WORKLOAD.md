# 137-coap-wire Benchmark Workload (CoAP RFC 7252 UDP Decode + Option Iteration + Selective Re-encode)

## Libraries Compared
- **Blood:** `coap_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `coap_wire.PacketView.parse`, `coap_wire.OptionIter`, and
  `coap_wire.reencode_view_into_slice` writing into a stack-resident `[u8; 1280]` buffer
  (**0 heap allocations** across the entire `one_call`, verified by `@budget(max_heap_allocs: 0)`).
- **Rust:** `coap-lite` `0.13.3` (`martindisch/coap-lite`, `default-features = false`, `#![no_std]` +
  `alloc`) — `Packet::from_bytes`, `pkt.options()`, and `pkt.to_bytes()`.

## Fixture (`fixture.bin`)
Deterministic `u16 BE` length-prefixed binary stream (**185,253 bytes**, SHA-256
`4bb9eff2483605812e52fc4566a698818dcb8c049f72256201974abbbfd10680`) containing **1,800 realistic
IoT CoAP UDP datagrams** (`181,653` raw wire bytes, `11,520` total CoAP options):
- **Message Types:** `CON` (`0`), `NON` (`1`), `ACK` (`2`), `RST` (`3`).
- **Message Codes:** `0.00 Empty`, `0.01 GET`, `0.02 POST`, `0.03 PUT`, `0.04 DELETE`, `0.05 FETCH`,
  `0.06 PATCH`, `2.01 Created`, `2.04 Changed`, `2.05 Content`, `4.00 Bad Request`, `4.04 Not Found`,
  `4.29 Too Many Requests`, `5.03 Service Unavailable`.
- **Tokens:** `0..=8` bytes (with `0`-byte tokens on `0.00 Empty` pings/ACKs/RSTs).
- **Options:** `If-Match (1)`, `Uri-Host (3)`, `ETag (4)`, `If-None-Match (5)`, `Observe (6)`,
  `Uri-Port (7)`, `Location-Path (8)`, repeated `Uri-Path (11)`, `Content-Format (12)`,
  `Max-Age (14)`, repeated `Uri-Query (15)`, `Accept (17)`, `Location-Query (20)`,
  `Block2 (23)`, `Block1 (27)`, `Size2 (28)`, `Proxy-Uri (35)` (extended length nibble `13`),
  `Proxy-Scheme (39)`, `Size1 (60)`, `No-Response (258)` (extended delta nibble `13`: `990`
  occurrences), `Request-Tag (292)` and high options `540`/`600` (extended delta nibble `14`:
  `270` occurrences).
- **Payloads:** JSON telemetry, SenML+JSON, CBOR / SenML+CBOR binary blobs, CoRE Link-Format
  (`application/link-format`), plain text, raw firmware chunks (`application/octet-stream`), and
  empty payloads (without `0xFF`). Every datagram is `<= 1280` bytes (within `coap-lite`'s default
  `Packet::MAX_SIZE`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Iterate all 1,800 `u16 BE`-framed CoAP UDP packets in `fixture.bin`.
2. Decode header (`version == 1`, `msg_type`, `code`, `message_id`), token (`0..=8` bytes), all
   delta-encoded options in canonical ascending option-number order, and payload.
3. Fold into running FNV-1a 64-bit hash `h`:
   - `version`, `msg_type`, `code`, `message_id`, `token.len()`, `token` bytes
   - For each option: `option_number`, `value.len()`, `value` bytes; then `option_count`
   - `payload.len()`, `payload` bytes
4. For every 4th packet (`(idx & 3) == 0`, **450 packets**, **55,535** re-encoded wire bytes),
   re-serialize the decoded packet to canonical RFC 7252 wire bytes and fold `wire.len()` and
   every encoded byte into `h`.
5. Verify exact consumption (`pos == data.len()`) and mix `packet_count` (`1800`).

Independent JS wire oracle expected checksum (`one_call(fixture.bin)`):
- Hex: `0x70515827d6e7c5a7`
- Dec: `8093346933493974439`

## WASM32 Compatibility
Both Blood `coap_wire` (`caps: []`, `0 unsafe`) and Rust `coap-lite` `0.13.3`
(`default-features = false`, omitting `std` / `lru_time_cache` / `log`, leaving only `#![no_std]`
trait crates `coap-message 0.2.3` and `0.3`) target freestanding `wasm32-unknown-unknown` with
**0 host imports**.
