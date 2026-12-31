# 260-someip-wire Benchmark Workload (AUTOSAR SOME/IP + SOME/IP-TP + SOME/IP-SD R22-11)

## Libraries Compared
- **Blood:** `someip_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `someip_wire.SomeipStreamIter`, `SomeipMessageView`,
  `TpHeader`, `SdMessageView.from_someip`, `SdEntryIter`, and `SdOptionRunIter` (`options_run_1` /
  `options_run_2`) — **0 heap allocations** across the entire `one_call` on the real
  272.66 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `someip_parse` `0.7.2` (`JulianSchmid/someip-parse-rs`, `MIT OR Apache-2.0`,
  63K+ downloads; `default-features = false`, pure `#![no_std]` with single pure-Rust
  dependency `arrayvec 0.7.8`) — `SomeipMsgsIterator::new`, `SomeipMsgSlice`, `TpHeader`,
  `SdSlice::from_someip`, `sd.entries_with_options()`, and `ewo.options_run_1()` /
  `ewo.options_run_2()` across all matching `SdEntrySlice` and `SdOptionSlice` variants.

## Fixture (`fixture.bin`)
Deterministic concatenated AUTOSAR multi-PDU binary stream containing **2,800 SOME/IP
messages** (`200` cycles × `14` realistic automotive ADAS/Ethernet messages, **279,200 bytes /
272.66 KiB**, SHA-256 `fe39aaaeaa1ae3243077bcac3a8cb50a56450e1309ea4d4b31575039565980e6`,
verified 2× byte-identical):

| Count | Message Type | TP / SD | Payload / Structure Highlights |
|---:|---|---|---|
| 200 | `Request` (`0x00`) | Non-TP | ADAS Steering/Motion Control RPC (20B payload) |
| 200 | `Response` (`0x80`) | Non-TP | ADAS Steering/Motion Control Reply (32B payload) |
| 200 | `RequestNoReturn` (`0x01`) | Non-TP | Brake/Powertrain actuation command (24B payload) |
| 600 | `Notification` (`0x02`) | Non-TP | Front Radar tracks (64B), IMU/Odometry (48B), LiDAR clusters (56B) |
| 600 | `Notification` (`0x22`) | SOME/IP-TP | 3-segment Front Camera frames (`offset = 0, 160, 320`; `more_segments = true, true, false`; 160B/160B/96B) |
| 200 | `Request` (`0x20`) | SOME/IP-TP | HD-Map Tile Query segment 0 (`offset = 0`, `more_segments = true`, 128B) |
| 200 | `Response` (`0xA0`) | SOME/IP-TP | HD-Map Tile Reply final segment (`offset = 128`, `more_segments = false`, 112B) |
| 200 | `Error` (`0x81`) | Non-TP | Rotating AUTOSAR `ReturnCode`s (`0x01..0x0A`, `0x12`, `0x25`, 16B) |
| 200 | `Notification` (`0x02`) | SOME/IP-SD A | `0xFFFF:0x8100`: `OfferService` + `SubscribeEventgroupAck`, 4 options (`Configuration` DNS-SD, `LoadBalancing`, `Ipv4Endpoint`, `Ipv4Multicast`) |
| 200 | `Notification` (`0x02`) | SOME/IP-SD B | `0xFFFF:0x8100`: `FindService` + `SubscribeEventgroup`, 5 options (`Ipv6Endpoint`, `Ipv6Multicast`, `Ipv4SdEndpoint`, `Ipv6SdEndpoint`, discardable `UnknownOption`) |

Totals across the stream: **2,800 messages**, **1,000 TP segments** (`600` with
`more_segments = true`), **400 SOME/IP-SD packets**, **800 SD entries** (all 4 entry types),
and **1,800 SD options** (all 8 standard option types + discardable unknown option).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Reject empty input (`REJECTED`).
2. Stream-decode every SOME/IP message (`SomeipStreamIter` vs `SomeipMsgsIterator`):
   - Fold `message_id`, `service_id`, `event_or_method_id`, `is_event`, `length`,
     `request_id`, `protocol_version`, `interface_version`, `message_type_raw`, and
     `return_code`.
   - When `tp_header` is present, fold tag `0x5450`, `offset`, and `more_segments`.
   - When `is_someip_sd()` is true:
     - Strictly validate and parse SOME/IP-SD (`msg.to_sd()` vs `SdSlice::from_someip(&msg)`).
     - Fold tag `0x5344` and packed SD flags (`reboot << 2 | unicast << 1 | explicit_initial_data_control`).
     - Iterate every entry together with both resolved option runs (`options_run_1`,
       `options_run_2`), folding all Service/Eventgroup entry fields and every resolved option's
       type tag, discardable bit (where applicable), IPv4/IPv6 bytes, L4 protocol, port,
       priority/weight, or configuration string / raw payload bytes.
   - Otherwise, fold `payload.len()` and every payload byte.
3. Fold `msg_count` (`2,800`), `tp_count` (`1,000`), and `sd_count` (`400`); if
   `h == REJECTED`, return `h ^ 1`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0xf281bda21d95f984`
- Dec: `17474456533152954756`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `someip_wire`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports** and **0 heap
  allocations** across the entire workload.
- **Rust `someip_parse 0.7.2`:** Declares `#![cfg_attr(not(feature = "std"), no_std)]` and
  explicit `#[cfg(target_pointer_width = "32")]` paths in `SomeipMsgSlice::from_slice`. With
  `default-features = false`, neither `std` nor `alloc` is enabled; the sole runtime dependency
  is `arrayvec 0.7.8` (`default-features = false`, pure `#![no_std]`), so both native Linux
  x86_64 and freestanding `wasm32-unknown-unknown` compile cleanly with **0 host imports** and
  **0 heap allocations**.
