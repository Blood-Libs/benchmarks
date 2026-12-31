# 134-stun-turn-wire Benchmark Workload (STUN / TURN / ICE Wire Parse, FINGERPRINT CRC-32 & Typed Attribute Decode)

## Libraries Compared
- **Blood:** `stun_turn_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `StunMessageView.parse_verified`, `AttrIter`, `decode_attr_view`, `UnknownAttrsIter`. Entire
  1,520-message workload executes with **0 heap allocations** (proved via
  `@budget(max_heap_allocs: 0)`).
- **Rust:** `stun-types` `2.0.6` (`default-features = false`, GStreamer Rust zero-copy pure-Rust
  STUN stack, `MIT OR Apache-2.0`) — `MessageHeader::from_bytes`, `Message::from_bytes` (with
  automatic `FINGERPRINT` CRC-32 verification), `Message::iter_attributes`, and typed decoders
  (`XorMappedAddress`, `XorSocketAddr`, `MappedSocketAddr`, `AlternateServer`, `Username`, `Realm`,
  `Nonce`, `Software`, `ErrorCode`, `UnknownAttributes`, `Fingerprint`) plus RFC 5766 / RFC 8445
  TURN & ICE attribute decoders over `RawAttribute.value`.

## Fixture (`fixture.bin`)
Deterministic `u16 BE` length-prefixed binary stream (**147,024 bytes**, SHA-256
`4bd30b04f9dee7de1adc3b4916c652bcb5d7992ea49e8df41919b4d4351bfffd`) containing **1,520 realistic
STUN / TURN / ICE wire messages** (190 of each of 8 archetypes — all carrying valid RFC 5389 §15.5
`FINGERPRINT` CRC-32 attributes):
1. **ICE Binding Request (Controlling + Nominated):** `USERNAME`, `PRIORITY`, `ICE-CONTROLLING`,
   `USE-CANDIDATE`, optional `SOFTWARE` (ASCII & multibyte UTF-8), `FINGERPRINT`.
2. **ICE Binding Request (Controlled):** `USERNAME`, `PRIORITY`, `ICE-CONTROLLED`, `FINGERPRINT`.
3. **STUN Binding Success Response (IPv4):** `XOR-MAPPED-ADDRESS` (IPv4), `SOFTWARE`, periodic
   `MAPPED-ADDRESS` (IPv4), `FINGERPRINT`.
4. **STUN Binding Success Response (IPv6):** `XOR-MAPPED-ADDRESS` (IPv6), `SOFTWARE`, `FINGERPRINT`.
5. **STUN / TURN Error Response:** `ERROR-CODE` (300/400/401/420/437/438/487/500) paired with
   `UNKNOWN-ATTRIBUTES` (420), `REALM` + `NONCE` (401/438), or `ALTERNATE-SERVER` IPv4/IPv6 (300),
   plus `SOFTWARE` and `FINGERPRINT`.
6. **TURN `Allocate` Request & Success Response:** `USERNAME`, `REALM`, `NONCE`,
   `REQUESTED-TRANSPORT` (UDP/TCP), `LIFETIME`, `EVEN-PORT`, `DONT-FRAGMENT` on requests;
   `XOR-RELAYED-ADDRESS` (IPv4/IPv6), `XOR-MAPPED-ADDRESS` (IPv4/IPv6), `LIFETIME`,
   `RESERVATION-TOKEN`, `SOFTWARE` on responses; `FINGERPRINT`.
7. **TURN `CreatePermission` & `ChannelBind` Requests:** multiple `XOR-PEER-ADDRESS` (IPv4 & IPv6),
   `CHANNEL-NUMBER` (`0x4000..=0x7FFF`), `USERNAME`, `REALM`, `NONCE`, `FINGERPRINT`.
8. **TURN `Send` & `Data` Indications:** `XOR-PEER-ADDRESS` (IPv4/IPv6), `DONT-FRAGMENT` (Send),
   `DATA` (64–160 raw binary payload bytes), `FINGERPRINT`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Iterate all 1,520 `u16 BE`-framed STUN/TURN/ICE messages in `fixture.bin`.
2. Validate 20-byte header (top 2 bits `0b00`, magic cookie `0x2112A442`, 4-byte-aligned body
   length matching exact frame size), validate every TLV attribute frame, and verify `FINGERPRINT`
   CRC-32 (`CRC32_IEEE(msg) ^ 0x5354554E`).
3. Fold `class` (`0..=3`), 12-bit `method`, and all 12 bytes of `transaction_id`.
4. For each attribute in wire order: fold `attr_type`, decode its typed value (including IPv4 & IPv6
   XOR unmasking, UTF-8 validation, error code & reason, unknown-attribute list, channel number
   range, flags, 32/64-bit integers, binary `DATA`, and un-XORed `FINGERPRINT` CRC-32), and fold
   every decoded field into the running FNV-1a 64-bit hash.
5. Require `FINGERPRINT` to have been present and verified, fold `attr_count`, and at end-of-stream
   require exact consumption (`pos == data.len()`) and fold `msg_count` (`1520`).

Independent JS wire oracle & Blood BIR VM verified expected checksum (`one_call(fixture.bin)`):
- Hex: `0xcfc39e4aeb821b26`
- Dec: `14970983630925601574`

## WASM32 Compatibility
Both Blood `stun_turn_wire` (`caps: []`, `0 unsafe`, 0 external deps) and Rust `stun-types` `2.0.6`
(`default-features = false`, `#![no_std]` + `alloc`, with `--cfg getrandom_backend="unsupported"` in
`rust/.cargo/config.toml` for `rand 0.10` / `getrandom 0.4.4`, unlike `webrtc-rs/stun` which pulls
`tokio` and `nix`) target freestanding `wasm32-unknown-unknown` with **0 host imports**.
