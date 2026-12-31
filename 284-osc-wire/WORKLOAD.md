# 284-osc-wire Benchmark Workload (OSC 1.0/1.1 Binary Wire Decode, Recursive Traversal & Re-Encode)

## Libraries Compared
- **Blood:** `osc_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation single-cache-line streaming decoder (`parse_packet_view_at_depth`,
  `OscMessageView`, `OscBundleView`, `OscBundleIter`, `OscArgIter`, `OscArgView`) and
  zero-allocation in-place length-patching encoder (`SliceOscWriter`) into a stack
  `[u8; 4096]` buffer, verified under `@budget(max_heap_allocs: 0)`.
- **Rust:** `rosc` `0.11.4` (`klingtnet/rosc`, `MIT/Apache-2.0`, 741K+ downloads,
  `default-features = false` — `#![no_std]` + `alloc` with `byteorder` and `nom`,
  compiling 100% freestanding on `wasm32-unknown-unknown` with `0` host imports) —
  `rosc::decoder::decode_udp`, recursive AST traversal, and `rosc::encoder::encode_into`
  into a pre-allocated reused `Vec<u8>` buffer.

## Fixture (`fixture.bin`)
Deterministic compact `"OSC1"` binary bundle (**213,280 bytes / 208.28 KiB**, SHA-256
`9037683ef756a9dc696ab9cd261632d93b1714fc6437e79b3a93ac128ecc08b0`, verified 2× identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **Header (16 bytes):** `"OSC1"` magic, `count = 1,500` (u32 LE), `expected_ok = 1,425`
  (u32 LE), `reserved = 0` (u32 LE).
- **Records (`1,500` length-prefixed binary OSC packets `[pkt_len: u32 LE, bytes]`):**
  - **1,425 valid OSC packets (95%):**
    - All 5 curated golden packets from `rosc 0.11.4` (`GOLDEN_MESSAGE_WO_ARGS`,
      `GOLDEN_MESSAGE_WITH_ALL_TYPES`, `GOLDEN_EMPTY_BUNDLE`, `GOLDEN_BUNDLE`, and the
      72-byte Lemur patch bundle from `benches/decoder_bench.rs`).
    - Diverse DAW, synthesizer, MIDI, DMX lighting, sampler/SysEx, and spatial audio OSC
      messages covering every `rosc 0.11.4` type tag (`i`, `f`, `s`, `b`, `h`, `t`, `d`,
      `c`, `r`, `m`, `T`, `F`, `N`, `I`) and 1–2 level nested `OscArray` (`[`...`]`),
      with strings and blobs across all mod-4 padding lengths.
    - 1-level `#bundle` packets (3–5 elements) and 2-level nested `#bundle` packets
      mixing immediate `(0, 1)` and NTP timetags.
  - **75 malformed / truncated packets (5%):** empty packets, invalid address/bundle
    prefixes, unknown type tags, unmatched `]`, invalid UTF-8 in addresses/strings,
    invalid Unicode scalar `c` arguments (surrogates and `> U+10FFFF`), negative blob
    lengths, truncated fixed-width/string/blob payloads, truncated `#bundle` timetags and
    elements, and messages with trailing garbage bytes.
  - Valid and invalid packets are deterministically Fisher-Yates shuffled.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each of the `1,500` records in `one_call(fixture.bin)`:
1. Strictly decode the packet (requiring full byte consumption):
   - If valid: increment `ok_count`, fold `1` into `h`, recursively fold every message
     (`'M'`, address length + bytes, and every argument type tag + canonical value/bits
     including `'['` / `']'` array boundaries) and bundle (`'B'`, timetag seconds +
     fractional, child elements in order, `'E'`), then re-encode the decoded packet
     (`SliceOscWriter` into stack `[u8; 4096]` in Blood; `rosc::encoder::encode_into`
     into reused `Vec<u8>` in Rust), assert byte-for-byte equality with the input wire
     packet, and fold the re-encoded byte length + exact wire bytes into `h`.
   - If invalid: increment `err_count` and fold `0` into `h`.
2. Verify `pos == data.len()` and `ok_count == expected_ok`, fold `ok_count` and
   `err_count` into `h`, and return `h` (`h ^ 1` if `h == REJECTED`).

Verified bit-for-bit between Blood BIR VM (`bench_kernel.one_call` on the complete
213,280-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the independent
JS BigInt/DataView oracle:
- Hex: `0x1f98cef7b0927016`
- Dec: `2276797174850416662`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `osc_wire`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `rosc 0.11.4` (`default-features = false`):** `#![no_std]` + `alloc` crate with
  only `#![no_std]` dependencies (`byteorder` and `nom`), compiling 100% freestanding on
  `wasm32-unknown-unknown` with **0 host imports**.
