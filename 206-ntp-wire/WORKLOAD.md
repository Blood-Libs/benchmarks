# 206-ntp-wire Benchmark Workload (RFC 5905 NTPv3/NTPv4, RFC 7822 Extension Fields & RFC 8915 NTS)

## Libraries Compared
- **Blood:** `ntp_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `ntp_wire.parse_packet`, `NtpPacketView`, and `ExtFieldIter` over `[u8]` —
  **0 heap allocations** across the entire 234.96 KiB `fixture.bin` (3,000 packets, 2,150
  extension fields), proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM.
- **Rust:** `rusty_time-core` `0.3.3` (`remade-with-rust/rusty_time`, `MIT OR Apache-2.0`,
  `default-features = false`, `#![no_std]`, `0 unsafe`, **0 external dependencies**, **0 heap
  allocations**, edition 2024, MSRV 1.95) — `rusty_time_core::ntp::NtpPacket::parse(raw)` and
  `rusty_time_core::ntp::extension_fields(raw)`.
  - **Why `ntp-proto 1.9.0` (and its 2.0 successor `statime-ntp 2.0.0`) cannot be benchmarked in
    the freestanding WASM32 harness:**
    1. `NtpPacket` is gated behind the non-public feature `__internal-api`, and `ExtensionField`
       is additionally gated behind `__internal-fuzz` (which pulls `arbitrary`).
    2. `ntp-proto 1.9.0` has unconditional dependencies on `tokio` (`io-util`), `rustls 0.23`
       (`std`), `rustls-platform-verifier 0.5` (OS certificate verifier — does not compile on
       `wasm32-unknown-unknown`), `tokio-rustls 0.26`, and `rand 0.8` (`getrandom 0.2` — fails on
       freestanding `wasm32-unknown-unknown` without JS host imports), plus a `compile_error!`
       requiring either `rustcrypto` or `openssl`.
    3. Other popular crates audited: `sntpc 0.11.0` keeps `NtpPacket` `pub(crate)`; `rsntp 4.1.2`
       keeps `mod packet` private; `ntp-parser 0.6.0` has an RFC 7822 extension-field length bug
       (`take(length)` instead of `take(length - 4)` and unconditionally assumes a trailing 20B
       MAC whenever extensions are present).
    4. `rusty_time-core 0.3.3` (`default-features = false`) is a pure `core`-only, zero-dependency,
       zero-allocation RFC 5905 + RFC 7822 wire codec that compiles cleanly to both Native Linux
       x86_64 and freestanding `wasm32-unknown-unknown` with **0 host imports**, providing a fast,
       fair, apples-to-apples zero-alloc Rust vs zero-alloc Blood benchmark.

## Fixture (`fixture.bin`)
Deterministic `u16 LE` length-prefixed binary stream (**240,600 bytes / 234.96 KiB**, SHA-256
`fd9da7a14dc58a5a7fb20504524552db42a093cf4ac608dafd5566397fdeb4b2`) containing **3,000 real
RFC 5905 NTPv3/NTPv4 & RFC 7822 / RFC 8915 NTS packets** and **2,150 extension fields**,
deterministically shuffled via SplitMix64 to exercise mixed real-world NTP/NTS traffic:

| Traffic Profile | Version / Mode | Count | Wire Details |
|---|---|---:|---|
| Basic NTPv4 Client / Server | `V4` Client (`3`) / Server (`4`) | 750 | 48 B, Stratum 1 ASCII primary clocks (`GPS\0`/`ATOM`/`NIST`/`PPS\0`/`GOOG`/`LOCL`) + Stratum 2..15 IPv4/hash |
| Basic NTPv4 Broadcast & Symmetric | `V4` Broadcast (`5`), Symmetric (`1`/`2`) | 450 | 48 B, mixed synchronized & unsynchronized leap indicators |
| Basic NTPv3 Client / Server / Symmetric | `V3` Client (`3`), Server (`4`), SymActive (`1`) | 450 | 48 B, including 100 packets spanning the 2036 Era 0 → Era 1 rollover |
| Stratum 0 Kiss-o'-Death (`KoD`) | `V3`/`V4` Server (`4`), `stratum = 0` | 350 | 48 B, `DENY`, `RSTR`, `RATE`, `INIT`, `STEP`, and RFC 8915 `NTSN` |
| NTPv4 NTS Client Request | `V4` Client (`3`) | 400 | 188 B: 48 B header + `UNIQUE_IDENTIFIER` (36 B) + `NTS_COOKIE` (52 B) + `NTS_COOKIE_PLACEHOLDER` (52 B) |
| NTPv4 NTS Authenticated Response | `V4` Server (`4`) | 350 | 124 B: 48 B header + `UNIQUE_IDENTIFIER` (36 B) + `NTS_AUTHENTICATOR` (40 B: 16 B nonce + 16 B AEAD tag) |
| NTPv4 Single Extension Field | `V4` Client (`3`) / Server (`4`) | 250 | 76–84 B: 48 B header + `NO_OPERATION` (28 B, RFC 7822 §7.5.1.4 min) or `UNIQUE_IDENTIFIER` (36 B) |

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(plen: u16_le, raw[plen])` packet in `fixture.bin`:
1. Parse the 48-byte NTPv3/NTPv4 header and validate RFC 7822 extension fields
   (`ntp_wire.parse_packet` in Blood; `NtpPacket::parse` + `extension_fields` in Rust).
2. Fold all 13 header fields in order: `leap` (`0..=3`), `version` (`3` or `4`), `mode` (`0..=7`),
   `stratum` (`u8`), `poll` (raw `u8`), `precision` (raw `u8`), `root_delay` (BE `u32`),
   `root_dispersion` (BE `u32`), `reference_id` (BE `u32`), `reference_timestamp` (`u64`),
   `origin_timestamp` (`u64`), `receive_timestamp` (`u64`), and `transmit_timestamp` (`u64`).
3. Iterate every RFC 7822 extension field (`pkt.extensions()` in Blood; `extension_fields(raw)` in
   Rust, rejecting any unexpected `Trailer::Opaque` or legacy MAC): fold `field_type` (`u16`),
   `value.len()`, and every byte of `value`, then fold `ef_count`.
4. At EOF verify `pkt_count > 0`, fold `pkt_count` (`3000`) and `total_efs` (`2150`), and guard
   against `REJECTED`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0xddf092137c658d86`
- Dec: `15992442889181695366`

## Freestanding WASM32 Compatibility Notes (`0` Host Imports)
- **Blood `ntp_wire`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `rusty_time-core 0.3.3`:** `#![no_std]`, `default-features = false`, `0 unsafe`, **0
  external dependencies** (pure `core` only) — compiles directly to freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
