# 129-rtp-rtcp Benchmark Workload (WebRTC RTP + RFC 8285 Extensions + RTCP Compound Zero-Copy Decode)

## Libraries Compared
- **Blood:** `rtp_rtcp` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) — zero-allocation
  `@derive(Copy)` views & iterators: `parse_rtp_view`, `ExtensionIter`, `parse_audio_level`,
  `parse_abs_send_time`, `parse_transport_seq`, `parse_mid_view`, `RtcpIter`, `parse_sr_view`,
  `parse_rr_view`, `parse_sdes_view`/`SdesChunkIter`/`SdesItemIter`, `parse_bye_view`,
  `parse_nack_view`/`NackPacketIter`, `parse_pli`, `parse_fir_view`, `parse_remb_view`, and
  RFC 5761 `is_rtcp`.
  - Proved `@budget(max_heap_allocs: 0)` over the **entire 190,613-byte `fixture.bin`** (0 heap
    allocations across all 1,200 packets).
- **Rust:** `rtp-types` `0.2.0` (599k+ downloads) + `rtcp-types` `0.3.1` (560k+ downloads, GStreamer
  Rust ecosystem, `MIT OR Apache-2.0`, `default-features = false`) — zero-copy `RtpPacket::parse`,
  `RtpSingleByteExtension`, `RtpTwoByteExtension`, `Compound::parse`, `SenderReport`,
  `ReceiverReport`, `Sdes`, `Bye`, `TransportFeedback`/`Nack`, `PayloadFeedback`/`Pli`/`Fir`, plus
  `FciParser` impl for `REMB` (`FMT=15`).
  - **Why `rtp-types` + `rtcp-types` instead of `webrtc-rs` `rtp`/`rtcp` for the Rust competitor:**
    `webrtc-rs` `rtp 0.17.5` / `rtcp 0.17.5` (and `rtc-rtp`/`rtc-rtcp 0.22.0-alpha.2`) depend
    unconditionally on `webrtc-util` / `rtc-shared`, which pull `tokio` (`fs`, `net`,
    `rt-multi-thread`), `nix` under `cfg(not(windows))`, and `rand 0.9/0.10` (`getrandom`), causing
    compilation failures on freestanding `wasm32-unknown-unknown`. `rtp-types 0.2.0` +
    `rtcp-types 0.3.1` depend only on `smallvec` and `thiserror`, are zero-copy (a stronger Rust
    competitor than allocating `webrtc-rs`), and compile cleanly to both native and freestanding
    `wasm32-unknown-unknown` with **0 host imports**.

## Fixture (`fixture.bin`)
Deterministic `u16 BE` length-prefixed binary capture (**190,613 bytes**, SHA-256
`907e6888bf3eb1cd9931ceba60af349048ff3afb79228998b5a2d16feaa0b7f5`) containing **1,200 interleaved
WebRTC packets** (300 groups of 3 RTP + 1 RTCP compound), demultiplexed via pure **RFC 5761**
(`version == 2` and byte 1 in `192..=223` → RTCP, else RTP):

- **900 RTP packets** (`161,113` wire bytes):
  - Codec mix: Opus (`PT=111`, 64–111 B payloads), VP8 (`PT=96`, 110–189 B payloads), and H.264
    (`PT=102`, 120–211 B payloads).
  - `0..=4` CSRC identifiers per packet.
  - RFC 5285 / RFC 8285 header extensions:
    - **One-Byte (`0xBEDE`):** `AudioLevel` (`ID=1`), `AbsSendTime` (`ID=2`),
      `TransportSequenceNumber` (`ID=3`), optional `Mid` (`ID=5`), and `0x00` padding bytes.
    - **Two-Byte (`0x1000..=0x100F` with varying `appbits`):** `ID=1`, `ID=2`, `ID=3`, `ID=5`, and
      `ID=17` (testing two-byte IDs `> 14`).
  - Mix of padded (`2..=8` trailing padding bytes, 1/3 of RTP packets) and unpadded packets.
- **300 RTCP compound packets** (`27,100` wire bytes):
  - 100 × **SR + SDES** (1–2 `ReceptionReport`s + 1–2 SDES chunks with `CNAME` and `TOOL`).
  - 100 × **RR + Generic NACK + REMB** (1–2 `ReceptionReport`s + 1–3 `NackPair`s expanded to
    individual lost sequence numbers + `"REMB"` with 1–3 SSRCs and exact 64-bit `mantissa << exp`).
  - 100 × **PLI + FIR + BYE** (PLI + 1–2 `FirEntry`s + BYE with 1–2 sources, optional ASCII reason,
    and optional 4-byte final-packet RTCP padding).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Read every `u16 BE` length-prefixed packet from `fixture.bin` until exact EOF.
2. Demux RTP vs RTCP per RFC 5761 (`is_rtcp`).
3. **RTP packets:** parse header, version, padding length, marker, payload type, sequence number,
   timestamp, SSRC, all CSRCs, extension profile, every header extension (`id`, `len`, raw bytes,
   plus decoded `AudioLevel`/`AbsSendTime`/`TransportSequenceNumber`/`Mid` fields), and payload
   length + first/middle/last edge bytes, folding all fields into FNV-1a.
4. **RTCP compound packets:** iterate every stacked RTCP packet in the compound, parse SR/RR
   headers + every `ReceptionReport`, SDES chunks + items, BYE sources + padding + optional reason,
   Generic NACK sender/media SSRCs + every expanded lost sequence number, PLI SSRCs, FIR entries,
   and REMB sender SSRC + 64-bit bitrate + feedback SSRCs, folding all fields and sub-packet count
   into FNV-1a.
5. Mix `rtp_count` (`900`), `rtcp_count` (`300`), and `total_count` (`1200`).

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x555e3160e614eb81`
- Dec: `6151408433281428353`

## WASM32 Compatibility
Both Blood `rtp_rtcp` (`caps: []`, `0 unsafe`, `0` heap allocations in `one_call`) and Rust
`rtp-types 0.2.0` + `rtcp-types 0.3.1` (`default-features = false`, depending only on `smallvec`
and `thiserror`) target freestanding `wasm32-unknown-unknown` with **0 host imports**.
