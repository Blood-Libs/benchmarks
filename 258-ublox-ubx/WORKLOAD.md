# 258-ublox-ubx Benchmark Workload (u-blox UBX GNSS/GPS Binary Protocol)

## Libraries Compared
- **Blood:** `ublox_ubx` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `ublox_ubx.UbxFrameIter.strict`, Fletcher-8 checksum
  verification (RFC 1145 / u-blox §32.4), `UbxFrameView.decode`, and typed views across
  `NavPvtView`, `NavPosLlhView`, `NavStatusView`, `NavDopView`, `NavVelNedView`,
  `NavTimeUtcView`, `NavSatView` (`+ NavSatItemIter`), `RxmRawxView` (`+ RxmRawxMeasIter`),
  `MonVerView` (`+ MonVerExtIter`), `AckAckView`, `AckNakView`, and `TimTpView` —
  **0 heap allocations** across the entire `one_call` on the real 283.98 KiB `fixture.bin`
  (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `ublox` `0.10.0` (`ublox-rs/ublox`, MIT, 128K+ downloads; `default-features = false,
  features = ["ubx_proto27"]`, `#![no_std]`) — `Parser::<_, Proto27>::new(FixedLinearBuffer::new(&mut scratch))`,
  `parser.consume_ubx(data)`, `UbxPacket::Proto27(PacketRef::*)`, and matching raw-integer /
  IEEE-754 bit getters + repeated-block iterators (`svs()`, `measurements()`, `extension()`).

## Fixture (`fixture.bin`)
Deterministic continuous binary UBX GNSS stream containing **2,400 concatenated valid UBX
packets** (**290,800 bytes / 283.98 KiB**, SHA-256
`3b7180281cfac5eaf0c1905d203d3a574fc4f217fd995c9551ec1f4a3228f774`, verified 2× byte-identical),
simulating **200 high-rate 10 Hz RTK/rover GNSS cycles × 12 packets/cycle**:

| Count | Class / ID | Packet | Payload | Frame Size | Highlights Exercised |
|---:|:---:|---|---:|---:|---|
| 200 | `0x01 / 0x07` | `NAV-PVT` | 92 B | 100 B | Full 32-field UTC + RTK Fixed/Float PVT solution |
| 200 | `0x01 / 0x02` | `NAV-POSLLH` | 28 B | 36 B | Geodetic lon/lat/height/MSL + accuracy estimates |
| 200 | `0x01 / 0x03` | `NAV-STATUS` | 16 B | 24 B | Fix type, status flags, map matching, TTFF, uptime |
| 200 | `0x01 / 0x04` | `NAV-DOP` | 18 B | 26 B | All 7 dilution-of-precision metrics |
| 200 | `0x01 / 0x12` | `NAV-VELNED` | 36 B | 44 B | NED velocity vector, 3D/ground speed, heading |
| 200 | `0x01 / 0x21` | `NAV-TIMEUTC` | 20 B | 28 B | UTC timestamp, sub-second nanos, USNO validity |
| 200 | `0x01 / 0x35` | `NAV-SAT` | 200 B | 208 B | 8B header + 16×12B SV entries (3,200 SVs total) |
| 400 | `0x02 / 0x15` | `RXM-RAWX` | 400 B | 408 B | 16B header + 12×32B dual-band f64/f32 obs (4,800 meas total) |
| 200 | `0x0A / 0x04` | `MON-VER` | 130 B | 138 B | 30B SW + 10B HW + 3×30B NUL-terminated UTF-8 extensions |
| 100 | `0x05 / 0x01` | `ACK-ACK` | 2 B | 10 B | Configuration acknowledgment (even cycles) |
| 100 | `0x05 / 0x00` | `ACK-NAK` | 2 B | 10 B | Configuration rejection (odd cycles) |
| 200 | `0x0D / 0x01` | `TIM-TP` | 16 B | 24 B | Time pulse TOW, sub-ms fraction, quantization error |

Every frame carries a real `0xB5 0x62` sync prefix, 16-bit LE payload length, and valid
Fletcher-8 (`CK_A`, `CK_B`) checksum trailer.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Stream-parse all 2,400 UBX frames with full Fletcher-8 verification and ensure the entire
   buffer is consumed cleanly with zero errors.
2. For each frame:
   - Fold `(msg_class << 8) | msg_id` and `payload_len`.
   - Dispatch into the typed packet view and fold every integer field using fixed-width
     unsigned bit patterns (`i8 -> u8 -> u64`, `i16 -> u16 -> u64`, `i32 -> u32 -> u64`),
     exact IEEE-754 bit patterns (`f64::to_bits()`, `f32::to_bits()`) for `RXM-RAWX`,
     every repeated-block entry + item count for `NAV-SAT` and `RXM-RAWX`, and every
     validated NUL-terminated UTF-8 string (`mix(h, bytes.len())` + `fold_bytes`) + count
     for `MON-VER`.
3. Fold total decoded frame count (`2,400`); if `h == REJECTED`, return `h ^ 1`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x1c703d603032fa86`
- Dec: `2049205313788377734`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `ublox_ubx`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports** and **0 heap
  allocations** across the entire 290,800-byte workload.
- **Rust `ublox 0.10.0`:** With `default-features = false, features = ["ubx_proto27"]`,
  `ublox` compiles in `#![no_std]` mode without `std`, `alloc`, `serde`, or `sfrbx-gps`.
  Its only runtime dependencies are `bitflags 2` (`no_std`), `num-traits 0.2`
  (`default-features = false`), and `chrono 0.4` (`default-features = false, features = []`,
  depending solely on `num-traits`), while `ublox_derive 0.6.0` runs at compile time only.
  Using a stack-resident `FixedLinearBuffer::new(&mut [0u8; 2048])`, `Parser::consume_ubx`
  slices directly from the input buffer with **0 heap allocations** and compiles cleanly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
