# 165-x11rb-wire Benchmark Workload (X11 Core Wire Protocol v11)

## Libraries Compared
- **Blood:** `x11rb_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `SetupView` (`FormatIter`, `ScreenIter`, `DepthIter`, `VisualTypeIter`),
  `EventView` (all 33 core 32-byte events `2..=34` + `0x80` `send_event` + `ClientMessage`
  8/16/32 union + `GeGenericEvent` `35`), `ErrorView`, all 10 core Reply views (`GetGeometryReply`,
  `GetWindowAttributesReply`, `QueryTreeReply`, `GetPropertyReply`, `ListExtensionsReply`,
  `QueryPointerReply`, `InternAtomReply`, `GetAtomNameReply`, `QueryExtensionReply`,
  `GetKeyboardMappingReply`), and all 16 core `RequestView` parsers — **0 heap allocations**
  across the entire `one_call` on the real 201.94 KiB `fixture.bin` (proven by
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `x11rb-protocol` `0.14.0` (`psychon/x11rb`, MIT OR Apache-2.0, `default-features = false`,
  `features = ["request-parsing"]`, `#![no_std]` + `alloc`, **0 crate dependencies**) —
  `xproto::Setup::try_parse`, `Event::parse` (+ `xproto::GeGenericEvent::try_parse`),
  `xproto::*Reply::try_parse`, and `parse_request_header` + `Request::parse`.

## Fixture (`fixture.bin`)
Deterministic binary stream (**206,790 bytes / 201.94 KiB**, SHA-256
`48af8bbeddf93effe8696c9d3c8bcab0922862de7ebfe44ce8f286f9b7422a9e`) in little-endian (`LsbFirst`)
containing **1,501 framed records** `(kind: u8, sub: u8, len: u32_be, bytes[len])`:

1. **1× `Setup` (`kind=0`, `1,316` bytes):** realistic X.Org Foundation server setup (`7` pixmap
   formats for depths `1/4/8/15/16/24/32`, `2` screens, `8` depths total, `44` visual types total).
2. **510× X11 Events (`kind=1`):** all 33 core 32-byte events (`2..=34`, cycled `14×` = `462`
   events with `send_event` `0x80` flags and `ClientMessage` formats `8`/`16`/`32`) plus `48×`
   variable-length `GeGenericEvent` (`35`).
3. **150× X11 Errors (`kind=2`):** 32-byte error packets (`response_type == 0`) covering all 17 core
   error codes (`1..=17`).
4. **440× X11 Replies (`kind=3`, `sub=1..=10`):** `44×` each of `GetGeometryReply`,
   `GetWindowAttributesReply`, `QueryTreeReply` (16..64 child windows), `GetPropertyReply` (formats
   8/16/32), `ListExtensionsReply` (12..24 `STR8` names), `QueryPointerReply`, `InternAtomReply`,
   `GetAtomNameReply`, `QueryExtensionReply`, and `GetKeyboardMappingReply` (96..240 keysyms).
5. **400× X11 Core Requests (`kind=4`):** `25×` each of `CreateWindow` (+ `CW` mask/values),
   `ChangeWindowAttributes`, `MapWindow`, `UnmapWindow`, `ConfigureWindow`, `GetGeometry`,
   `QueryTree`, `InternAtom`, `ChangeProperty` (formats 8/16/32), `GetProperty`, `SendEvent`,
   `CreateGC` (+ `GC` mask/values), `FreeGC`, `PolyFillRectangle` (16..60 rects), `PutImage`
   (32bpp RGBA ZPixmap tiles), and `QueryExtension`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(kind, sub, len, blob)` record:
1. Fold `kind`, `sub`, `len`.
2. Decode `blob` using the target library and fold every parsed field in exact X11 wire order
   (signed `i16` values zero-extended from their 16-bit bit pattern `(x as u16) as u64`, signed
   `i32` values zero-extended from `(x as u32) as u64`, booleans as `0`/`1`, byte payloads by
   length + raw bytes, variable lists element-by-element followed by element count).
3. At EOF verify `setup_cnt > 0 && total > 0` and fold `setup_cnt` (`1`), `event_cnt` (`510`),
   `error_cnt` (`150`), `reply_cnt` (`440`), `req_cnt` (`400`), `total` (`1501`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x1b0722161a88da66`
- Dec: `1947562842190830182`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `x11rb_wire`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `x11rb-protocol 0.14.0`:** configured with `default-features = false, features = ["request-parsing"]`,
  which selects `#![no_std]` + `alloc` with zero third-party crate dependencies and no OS/filesystem/
  socket/env calls — compiles to freestanding `wasm32-unknown-unknown` with **0 host imports**.
