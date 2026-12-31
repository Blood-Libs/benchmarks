# 151-ogg-container Benchmark Workload (RFC 3533 Ogg Container Demux + CRC-32 + Multi-Page Packet Reassembly)

## Libraries Compared
- **Blood:** `ogg_container` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  slicing-by-4 non-reflected Ogg CRC-32 (`0x04C11DB7`), zero-allocation `PageIter`/`SegmentIter`,
  and `ogg_container.PacketReader` (zero-copy borrowed `PacketView` fast path for single-page
  packets, inline `(start, len)` span tracking across up to 8 concurrent multiplexed streams and
  16-page spanning packets, and a single reusable `scratch` buffer). Verified at **0 heap
  allocations** (`@budget(max_heap_allocs: 0)`) over the full real `fixture.bin` in BIR VM when
  `scratch` is pre-reserved, and at **1 heap allocation** per `one_call` in the standalone kernel.
- **Rust:** `ogg` `0.9.2` (`RustAudio/ogg`, BSD-3-Clause, `default-features = false`, sole runtime
  dependency `byteorder = "1.0"`) — `ogg::PacketReader::new(Cursor::new(data))` + `read_packet()`
  with default RFC 3533 CRC-32 checksum verification enabled on every page.

## Fixture (`fixture.bin`)
Deterministic multiplexed RFC 3533 Ogg physical bitstream (**234,648 bytes / 229.15 KiB**,
SHA-256 `79cfc75f310360ea1d62fb3e9f22d538b1c3ca3908dab0823b37607590640388`) containing **250 logical
packets** across **60 physical Ogg pages** (**2 interleaved logical bitstreams**, **15 `continued=1`
pages**, **10 `-1` unset-granule intermediate pages**, **8 multi-page spanning packets**):
1. **Logical Stream A (`serial = 0x11223344`, Opus audio — 222 packets across 34 pages):**
   - Page 0 (`BOS`, `granule = 0`): canonical 19-byte RFC 7845 `OpusHead` header.
   - Page 1 (`granule = 0`): canonical `OpusTags` comment header.
   - Pages 2..33: `220` variable-size Opus audio packets (`80..480` B, granule advancing by `960`
     samples / 20 ms per packet), packed 7 packets per page and closed with `EOS`.
2. **Logical Stream B (`serial = 0x55667788`, metadata/auxiliary — 28 packets across 26 pages):**
   - Page 0 (`BOS`, `granule = 0`): 32-byte `OggMeta` identification header.
   - Page 1 (`granule = 0`): 96-byte comment header.
   - Pages 2..25: `26` payload packets exercising every RFC 3533 lacing & spanning edge case:
     `1 × 0` B (empty packet `[0x00]`), `4 × 255` B (`[255, 0]`), `4 × 510` B (`[255, 255, 0]`),
     `10 × 4,096` B, and `7 × 18,000` B (spanning 3 pages each via 32-segment ~8 KiB page
     watermarks with `continued = 1` and `-1` intermediate granule positions), closed with `EOS`.
3. **Physical Multiplexing:**
   - RFC 3533 compliant layout: both BOS pages first (`A0`, `B0`), followed by secondary headers
     (`A1`, `B1`), followed by interleaved data pages of Stream A and Stream B until both reach `EOS`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Reject empty input or any malformed/corrupted page (including CRC-32 mismatch, invalid capture
   pattern, non-zero version, truncated page, or BOS/continuation violation) with `REJECTED`.
2. Iterate every decoded logical packet in physical page-completion order across both streams
   (with mandatory Ogg CRC-32 verification of every page) and fold:
   - `packet.stream_serial as u64`
   - `packet.absgp_page`
   - `if packet.first_in_stream { 1 } else { 0 }`
   - `if packet.last_in_stream { 1 } else { 0 }`
   - `packet.data.len() as u64`
   - every byte of `packet.data`
3. Require `packet_count > 0`, then fold `packet_count` (`250`).

Independent JS RFC 3533 oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x44fceb957ba8ccb8`
- Dec: `4971107115967499448`

## WASM32 Compatibility
Both Blood `ogg_container` (`caps: []`, `0 unsafe`, `0` external dependencies) and Rust `ogg 0.9.2`
(`default-features = false`, pure-Rust `byteorder = "1.0"`, in-memory `std::io::Cursor`) compile to
freestanding `wasm32-unknown-unknown` with **0 host imports**.
