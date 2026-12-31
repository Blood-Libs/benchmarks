# 159-rtsp-wire Benchmark Workload (RTSP 1.0 & 2.0 + Interleaved Binary `$` Stream Decode)

## Libraries Compared
- **Blood:** `rtsp_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation streaming `rtsp_wire.MessageStreamIter`, cache-line-sized `@derive(Copy)`
  `MessageView` / `RequestView` / `ResponseView` / `DataView`, and zero-allocation
  `rtsp_wire.HeaderIter` (**0 heap allocations** across the entire 208.5 KiB stream in
  `one_call`, proven by `@budget(max_heap_allocs: 0)`).
- **Rust:** `rtsp-types` `0.2.0` (`sdroege/rtsp-types`, MIT, `default-features = false`,
  536K+ crates.io downloads) — `rtsp_types::Message::<&[u8]>::parse(&data[pos..])` with
  borrowed zero-copy `&[u8]` body slices.

## Fixture (`fixture.bin`)
Deterministic continuous native RTSP TCP wire stream (**208,544 bytes**, SHA-256
`27fe824b5318a5534639ead37b633d95686ddb422b7aad959d8c194f6be34111`, no outer framing — native
RTSP text + `$` interleaved framing directly!) simulating **15 complete IP camera / ONVIF /
WebRTC gateway streaming sessions** totaling **600 messages**:
- **150 RTSP Requests** (mixing `RTSP/1.0` and `RTSP/2.0`, covering all 12 standard methods:
  `OPTIONS` [with `*` and full URIs], `DESCRIBE`, `SETUP` [video TCP interleaved `0-1` and audio
  UDP `client_port` / TCP `interleaved=2-3`], `PLAY` [`Range: npt=...`], `GET_PARAMETER`
  keepalives with `text/parameters` bodies, `SET_PARAMETER` with bodies, `PAUSE`,
  `PLAY_NOTIFY`, `REDIRECT`, `ANNOUNCE` with multi-track SDP bodies, `RECORD`, and `TEARDOWN`).
- **150 RTSP Responses** (`200 OK` with full multi-track H.264/H.265/AAC/ONVIF-metadata SDP
  bodies, `Public`, `Session;timeout=60`, `Transport` with `ssrc`/`mode`/`server_port`,
  `Range`, `RTP-Info`, `Media-Properties`, `Accept-Ranges`, `Cache-Control`, `Date`, `Server`).
- **300 Interleaved Binary `$` Data Frames** (`0x24 <ch:u8> <len:u16_be> <payload>`, RFC 2326
  §10.12 / RFC 7826 §14) across channels `0..3` (video RTP, video RTCP, audio RTP, audio RTCP)
  with deterministic `64..512`-byte payloads.
- Headers in every text message have unique names and are emitted in canonical ascending
  ASCII-lowercase order so Blood's zero-alloc wire `HeaderIter` and Rust `rtsp-types`'s
  `BTreeMap<HeaderName, HeaderValue>` yield headers in the exact same order.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`), consume the entire continuous stream message by message until
exact EOF (`pos == data.len()`):
1. **Request:** `mix(1)`, `mix(version: 1|2)`, `mix(method.len())`, `fold_bytes(method)`,
   `mix(uri.len())`, `fold_bytes(uri)` (`"*"` for wildcard), for every header in canonical order:
   `mix(name.len())`, `fold_bytes_lower(name)`, `mix(val.len())`, `fold_bytes(val)`, then
   `mix(header_count)`, `mix(body.len())`, `fold_bytes(body)`.
2. **Response:** `mix(2)`, `mix(version: 1|2)`, `mix(status_u16)`, `mix(reason.len())`,
   `fold_bytes(reason)`, headers fold + `mix(header_count)`, `mix(body.len())`, `fold_bytes(body)`.
3. **Data (`$`):** `mix(3)`, `mix(channel_id)`, `mix(payload.len())`, `fold_bytes(payload)`.
4. Finalize with `mix(h, msg_count)` (`600`).

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x4731de67f9ef6b3c`
- Dec: `5130125988707920700`

## WASM32 Compatibility
Both Blood `rtsp_wire` (`caps: []`, `0 unsafe`) and Rust `rtsp-types` `0.2.0`
(`default-features = false`: `winnow`, `cookie-factory`, `tinyvec`, `url`, `time` with
`default-features = false`) are 100% pure and compile cleanly to native `x86_64-unknown-linux-gnu`
and freestanding `wasm32-unknown-unknown` with **0 host imports**.
