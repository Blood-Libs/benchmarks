# 33-calcard Benchmark Workload (RFC 5545 iCalendar + RFC 6350 vCard 4.0 Stream Parsing)

## Libraries Compared
- **Blood:** `calcard` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `calcard.parse_all_bytes` over mixed `VCALENDAR`/`VCARD` streams, structured AST extraction.
- **Rust:** `calcard` `0.3.14` (`stalwartlabs/calcard`, `default-features = false`, `wasm` feature on `wasm32`) — `calcard::Parser::new` + `entry()` loop over the same concatenated stream, structured extraction.

## Fixture (`fixture.bin`)
A single concatenated RFC 5545 / RFC 6350 stream (~45 KiB) alternating **16 `VCALENDAR`** objects (each containing 3 `VEVENT`s with `UID`, `DTSTAMP`, `DTSTART`, `DTEND`, `SUMMARY`, `LOCATION`, `DESCRIPTION` folded at <= 75 UTF-8 octets with `\n`, `\,`, `\;`, `\\` escapes, `STATUS`, `TRANSP`, `ORGANIZER`, 2 `ATTENDEE`s, and a nested `VALARM` — 48 `VEVENT`s and 48 `VALARM`s total) and **16 `VCARD` 4.0** objects (`UID`, `FN`, `N`, 2 `EMAIL`s, 2 `TEL`s, `ADR`, `ORG`, `TITLE`, folded UTF-8 `NOTE`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For every parsed entry in stream order:
- **`VCALENDAR` (tag `1`):**
  - Iterate all `VEVENT` components in document order (tag `11`): fold `UID`, `SUMMARY`, `LOCATION`, `DESCRIPTION` (unfolded & unescaped UTF-8 bytes), `ATTENDEE` count + each attendee URI, and nested `VALARM` count + each alarm's `DESCRIPTION`.
  - Mix per-calendar event count.
- **`VCARD` (tag `2`):**
  - Fold `UID`, `FN` entries, `N` (family + given), `EMAIL` count + values, `TEL` count + values, `ADR` count + (street, locality, country), `ORG` count + unit strings, and `NOTE` count + values.
- Finally mix total `(ical_count, vcard_count, event_count, alarm_count)`.

## WASM32 Compatibility
- **Blood:** `calcard` (`caps: []`, `0 unsafe`, 0 external deps) compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust:** `stalwartlabs/calcard` disables `jmap` via `default-features = false` and enables `features = ["wasm"]` (`hashify/force-32bit`) on `wasm32`. Note that upstream `calcard` unconditionally depends on `ahash` and `chrono`, which may require RNG/clock support or prevent freestanding 0-import `wasm32-unknown-unknown` linking depending on toolchain/target features (documented if `wasm_rust_unsupported` triggers in the harness).
