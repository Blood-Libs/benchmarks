# 164-radius-wire Benchmark Workload (RADIUS AAA — RFC 2865 / 2866 / 2869 / 5176)

## Libraries Compared
- **Blood:** `radius_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `radius_wire.PacketView`, `AvpIter`, `VsaView` / `VsaIter`, pure Blood unrolled
  streaming `Md5` / `HmacMd5`, constant-time `ct_eq_16`, `verify_response_authenticator`,
  `verify_request_authenticator`, and zero-alloc `decrypt_user_password_into` — **0 heap allocations**
  across the entire `one_call` on all 600 packets of the 235.61 KiB `fixture.bin` (proven by
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `radius` `0.4.0` (`moznion/radius-rs`, MIT, 141K+ downloads, default `md5` feature
  using pure-Rust `md5 0.7.0`, no system OpenSSL) — `Packet::decode`, `Packet::is_authentic_request`,
  `Packet::is_authentic_response`, `rfc2865::lookup_all_*`, `rfc2866::lookup_all_*`,
  `rfc2869::lookup_all_*`, and `pkt.lookup_all(VENDOR_SPECIFIC_TYPE)` + `AVP::encode_bytes()`.

## Fixture (`fixture.bin`)
Deterministic length-prefixed binary stream (**241,265 bytes / 235.61 KiB**, SHA-256
`a535a479cb06575e65d025f2521b470298ff03b58cc9f47aded0450b4ddec852`) containing **600 real RADIUS
AAA wire packets** (`150` subscriber sessions × `4` packets/session), each framed as
`(pkt_len: u16_be, pkt_bytes[pkt_len])`, authenticated with shared secret
`"blood-radius-bench-secret-2026"`:

1. **150× `Access-Request` (Code `1`, RFC 2865 + RFC 2869):**
   - `User-Name` (1), RFC 2865 §5.2 encrypted `User-Password` (2, cycling 1-, 2-, and 3-block MD5
     chaining: 16B / 32B / 48B), `NAS-IP-Address` (4), `NAS-Port` (5), `Service-Type` (6),
     `Framed-Protocol` (7), optional `State` (24, 24B), `Called-Station-Id` (30),
     `Calling-Station-Id` (31), `NAS-Identifier` (32), `NAS-Port-Type` (61), `Connect-Info` (77),
     valid RFC 2869 §5.14 HMAC-MD5 `Message-Authenticator` (80), `NAS-Port-Id` (87).
2. **150× `Access-Accept` (Code `2`, RFC 2865 + RFC 2869):**
   - Valid MD5 `Response Authenticator` (RFC 2865 §3) + valid HMAC-MD5 `Message-Authenticator` (80).
   - `Service-Type` (6), `Framed-Protocol` (7), `Framed-IP-Address` (8), `Framed-IP-Netmask` (9),
     `Framed-MTU` (12), 1–2× `Reply-Message` (18), `Framed-Route` (22), 32B `Class` (25),
     2× multi-sub-TLV `Vendor-Specific` (26: Cisco `9` × 2 sub-TLVs + Juniper `4874` × 2 sub-TLVs),
     `Session-Timeout` (27), `Idle-Timeout` (28), `Message-Authenticator` (80),
     `Acct-Interim-Interval` (85), `Framed-Pool` (88).
3. **150× `Accounting-Request` (Code `4`, RFC 2866 + RFC 2869):**
   - Valid MD5 Accounting Request Authenticator (`MD5(Code+ID+Len+16*0x00+Attrs+Secret)`).
   - Cycles `Start` (1), `Interim-Update` (3), and `Stop` (2, with `Acct-Terminate-Cause` 49).
   - `User-Name` (1), `NAS-IP-Address` (4), `NAS-Port` (5), `Framed-IP-Address` (8), `Class` (25),
     `Called-Station-Id` (30), `Calling-Station-Id` (31), `NAS-Identifier` (32),
     `Acct-Status-Type` (40), `Acct-Delay-Time` (41), `Acct-Input-Octets` (42),
     `Acct-Output-Octets` (43), `Acct-Session-Id` (44), `Acct-Authentic` (45),
     `Acct-Session-Time` (46), `Acct-Input-Packets` (47), `Acct-Output-Packets` (48),
     optional `Acct-Terminate-Cause` (49), `Acct-Multi-Session-Id` (50),
     `Acct-Input-Gigawords` (52), `Acct-Output-Gigawords` (53), `Event-Timestamp` (55),
     `NAS-Port-Type` (61), `Connect-Info` (77), `NAS-Port-Id` (87).
4. **150× `CoA-Request` (Code `43`, RFC 5176):**
   - Valid MD5 RFC 5176 §2.3 Request Authenticator (`MD5(Code+ID+Len+16*0x00+Attrs+Secret)`).
   - `User-Name` (1), `NAS-IP-Address` (4), `Framed-IP-Address` (8), `Filter-Id` (11),
     `Class` (25), MikroTik `Vendor-Specific` (26: vendor `14988`, 2 sub-TLVs),
     `Session-Timeout` (27), `Idle-Timeout` (28), `NAS-Identifier` (32), `Acct-Session-Id` (44),
     `Event-Timestamp` (55), `NAS-Port-Id` (87).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(pkt_len, pkt_bytes)` record in `fixture.bin`:
1. Decode the RADIUS packet and assert `header.length == pkt_len`.
2. Fold `pkt_len`, `code`, `identifier`, and all 16 `authenticator` bytes.
3. Verify cryptographic authenticity (rejecting immediately on any failure):
   - `Access-Request (1)`: `is_authentic_request`, save request authenticator for the paired
     `Access-Accept`, fold `1`.
   - `Access-Accept (2)`: verify MD5 Response Authenticator against the paired `Access-Request`, fold `2`.
   - `Accounting-Request (4)` / `CoA-Request (43)`: verify MD5 zero-authenticator Request Authenticator,
     fold `code`.
4. Decode and fold every AVP in ascending `attr_type` wire order:
   - Fold `attr_type`.
   - String AVPs (`1, 11, 18, 22, 30, 31, 32, 44, 50, 77, 87, 88`): validate UTF-8, fold `len` + bytes.
   - `User-Password` (`2`): decrypt via RFC 2865 §5.2 MD5 block chaining, fold plaintext `len` + bytes.
   - IPv4 AVPs (`4, 8, 9`): fold 4 octets.
   - `u32` / timestamp AVPs (`5, 6, 7, 12, 27, 28, 40–43, 45–49, 52, 53, 55, 61, 85`): fold `u32`.
   - Opaque octet AVPs (`24, 25, 80`): fold `len` + bytes.
   - `Vendor-Specific` (`26`): parse 4-byte `vendor_id` + all RFC 2865 §5.26 sub-TLVs, folding
     `vendor_id`, each `(vendor_type, sub_len, sub_bytes)`, and `sub_count`.
   - Fold `avp_count`.
5. At EOF verify `total > 0` and fold `c_req` (`150`), `c_acc` (`150`), `c_acct` (`150`),
   `c_coa` (`150`), and `total` (`600`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0xccabac35520ee477`
- Dec: `14748070749764772983`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `radius_wire`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports** (verified by
  `check-bench-blood.sh` WASM workspace check).
- **Rust `radius 0.4.0` (`wasm_rust_unsupported: true`):** `radius 0.4.0`'s `Cargo.toml`
  unconditionally requires `tokio = { version = "1.35.1", features = ["full"] }` (pulling `mio`,
  `socket2`, OS sockets, multi-threaded runtime, `fs`, `signal`, and `process`) and `rand = "0.8.5"`
  (which pulls `getrandom` without a `wasm32-unknown-unknown` backend). There is no feature flag
  to disable `tokio` or `rand` in `radius 0.4.0`, so `radius 0.4.0` cannot compile for freestanding
  `wasm32-unknown-unknown`. The native Linux `x86_64` duel runs both implementations identically,
  while freestanding `wasm32-unknown-unknown` is supported exclusively by Blood `radius_wire`.
