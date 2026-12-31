# 200-ptp-ieee1588 Benchmark Workload (IEEE 1588-2019 PTPv2.1 & IEEE 802.1AS gPTP)

## Libraries Compared
- **Blood:** `ptp_ieee1588` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `ptp_ieee1588.parse_packet`, `PtpPacketView`, and `TlvIter` over `[u8]` —
  **0 heap allocations** across the entire 207.23 KiB `fixture.bin` (3,200 packets, 1,859 TLVs),
  proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM.
- **Rust:** `statime-wire-ptp` `0.2.1` (`trifectatechfoundation/statime`, Apache-2.0 OR MIT,
  `default-features = false`, `#![no_std]`, `0 unsafe`, depending only on `statime-base 0.3.0` +
  `libm`) — `statime_wire_ptp::is_compatible` + `statime_wire_ptp::Message::deserialize(raw)` and
  `msg.suffix.tlvs()`.
  - Note: in `statime 0.5.0`, the internal wire module `datastructures::messages::Message` was
    `pub(crate)` (not publicly accessible outside `statime`, and `FuzzMessage` behind the `fuzz`
    feature exposes no field getters). Upstream `trifectatechfoundation/statime` extracted the
    exact same wire codec into the official public `#![no_std]` crate `statime-wire-ptp 0.2.1`
    on crates.io (edition 2024, MSRV 1.95; host runs `rustc 1.101.0`), enabling 100% public-API
    head-to-head benchmarking on both Native Linux x86_64 and freestanding `wasm32-unknown-unknown`
    with **0 host imports**.

## Fixture (`fixture.bin`)
Deterministic `u16 LE` length-prefixed binary stream (**212,200 bytes / 207.23 KiB**, SHA-256
`d8d32899e43cf3a19d0f4e79aa1d6107324ef93f1b1e7afa3c2185ca1807c532`) containing **3,200 real IEEE
1588-2008 / IEEE 1588-2019 (PTPv2 / PTPv2.1) & IEEE 802.1AS (gPTP) packets** and **1,859 TLVs**,
deterministically shuffled to exercise realistic mixed datacenter/telecom/gPTP traffic:

| Message Type | Code | Count | Wire Details |
|---|---|---:|---|
| `Sync` | `0x0` | 520 | 44 B, mixed 1-step & 2-step, default PTP & gPTP `sdoId`, sub-ns `correctionField` |
| `DelayReq` | `0x1` | 360 | 44 B, multicast & unicast flag variants |
| `PdelayReq` | `0x2` | 240 | 54 B, IEEE 802.1AS gPTP (`sdoId = 0x100`) |
| `PdelayResp` | `0x3` | 240 | 54 B, two-step gPTP with `requestingPortIdentity` |
| `FollowUp` | `0x8` | 520 | 76–84 B, carrying **IEEE 802.1AS gPTP `Follow_Up` Information TLV** (`OUI 00-80-C2`, `subType 1`) + optional `PAD` |
| `DelayResp` | `0x9` | 360 | 54 B, `receiveTimestamp` + `requestingPortIdentity` |
| `PdelayRespFollowUp` | `0xA` | 240 | 54 B, `responseOriginTimestamp` + `requestingPortIdentity` |
| `Announce` | `0xB` | 360 | 100–156 B, carrying `PATH_TRACE` TLV (4–8 `ClockIdentity` hops) + optional `ALTERNATE_TIME_OFFSET_INDICATOR` TLV |
| `Signaling` | `0xC` | 200 | 70–82 B, carrying Unicast Negotiation TLVs (`REQUEST` + `GRANT` + optional `CANCEL`/`ACK_CANCEL`) |
| `Management` | `0xD` | 160 | 64–84 B, carrying `MANAGEMENT` TLV + `PAD` TLV |

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(plen: u16_le, raw[plen])` packet in `fixture.bin`:
1. Validate PTPv2 compatibility and parse packet (`ptp_ieee1588.parse_packet` in Blood;
   `statime_wire_ptp::is_compatible` + `Message::deserialize` in Rust).
2. Fold header fields: `message_type` (`0x0..0x3, 0x8..0xD`), `sdo_id` (12-bit), version byte
   `(minor << 4) | major`, `domain_number`, 12-bit IEEE 1588-2019 `flagField`, `correction_field`
   (raw `i64` bits), `source_port_identity` (`clock_identity` BE `u64` + `port_number`),
   `sequence_id`, and `log_message_interval` (raw byte).
3. Fold typed body fields (`WireTimestamp` `seconds`/`nanos`, `requesting_port_identity` /
   `target_port_identity`, and for `Announce`: `current_utc_offset`, `grandmaster_priority1`,
   `clock_class`, `clock_accuracy`, `offset_scaled_log_variance`, `grandmaster_priority2`,
   `grandmaster_identity`, `steps_removed`, `time_source`).
4. Iterate every TLV in the packet suffix (`pkt.tlvs()` vs `msg.suffix.tlvs()`): fold `tlv_type`
   (`u16`), `value.len()`, and every byte of `value`, then fold `tlv_count`.
5. At EOF verify `pkt_count > 0` and fold `pkt_count` (`3200`) and `total_tlvs` (`1859`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x7222a8bc0f6cd0de`
- Dec: `8224321395198054622`

## Parity & WASM32 Compatibility Notes (`0` Host Imports)
- **IEEE 1588-2019 Table 70 `Management` body note:** Upstream `statime-wire-ptp 0.2.1`
  (`src/messages/management.rs:37-39`) reads `starting_boundary_hops`, `boundary_hops`, and
  `action` from body offsets `[11, 12, 13]` instead of IEEE 1588-2019 §15.4.1 Table 70's
  `[10, 11, 12 & 0x0F]`. `ptp_ieee1588` implements Table 70 strictly (covered in its unit tests),
  while the cross-implementation benchmark folds `Management`'s `target_port_identity` (offsets
  `0..10`) plus all `MANAGEMENT` and `PAD` TLVs (starting at offset `14`), which both libraries
  decode identically.
- **Blood `ptp_ieee1588`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `statime-wire-ptp 0.2.1`:** `#![no_std]`, `default-features = false`, `0 unsafe`,
  depending solely on `statime-base 0.3.0` (`default-features = false`) and `libm` — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
