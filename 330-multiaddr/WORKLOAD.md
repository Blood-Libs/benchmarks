# Workload `330-multiaddr` — IPFS / libp2p Multiaddress Text ↔ Binary Wire Codec, Strict Validation, Protocol Iteration, Encapsulation & Suffix Matching (`multiaddr`)

## What It Measures

End-to-end self-describing network multiaddress parsing, canonical binary unsigned-varint wire encoding/validation, zero-copy protocol iteration, canonical string formatting, suffix matching, encapsulation (`with`), decapsulation (`pop`), and strict malformed text & binary wire rejection over 1,600 records comparing pure Blood `multiaddr` (`caps: []`, `0 unsafe`, `0` external dependencies, zero-allocation reusable `parse_str_into` / `validate_bytes` / `ProtocolIter` / `format_valid_bytes_into` hot paths) against upstream Rust `multiaddr = "=0.19.1"` (`multiformats/rust-multiaddr`, MIT, `default-features = false`, freestanding `wasm32-unknown-unknown` with **0 host imports**).

### Fixture (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (Mulberry32 seed `0x330a11ad`, zero timestamps or `Math.random()`).

Binary layout:
- **Header (20 bytes):** magic `"MA19"`, `valid_count: u32 LE` (`1200`), `bad_text_count: u32 LE` (`200`), `bad_bin_count: u32 LE` (`200`), `reserved: u32 LE` (`0`).
- **Section 1 — 1,200 Valid Multiaddr Records** (`text_len: u16 LE`, `text_bytes`, `suffix_len: u16 LE`, `suffix_bytes`, `push_port: u16 LE`):
  1. IPv4 + UDP + QUIC-v1 + P2P (SHA2-256 `Qm...` & Ed25519 Identity `12D3KooW...` PeerIds)
  2. IPv6 (RFC 5952 compressed, full, link-local, IPv4-mapped `::ffff:a.b.c.d`) + TCP + Noise/TLS + P2P
  3. WebTransport (`ip4`/`ip6` + `udp` + `quic-v1` + `webtransport` + `certhash` in Base64Url `u...` / Base32Lower `b...` / Base16Lower `f...` + `p2p`)
  4. WebRTC-Direct (`ip4` + `udp` + `webrtc-direct` + `certhash` + `p2p`)
  5. DNS / DNS4 / DNS6 / DNSADDR + TCP + TLS + SNI + WS / WSS + P2P (Filecoin/Ethereum/IPFS bootnodes)
  6. HTTP + percent-encoded `http-path` (`api%2Fv0%2Fblock%2Fget`, `a%2520space%2Fitem`) + TLS
  7. Relay circuit (`dnsaddr`/`ip4` + `p2p` + `p2p-circuit` + `p2p`)
  8. Tor Onion3 (56-char Base32) & Onion v2 (16-char Base32) + P2P
  9. IPv6 + `ip6zone` + `/ipfs/...` alias (canonicalized to `/p2p/...`) and `x-parity-ws` custom percent-encoded path
  10. `memory` (u64 BE), `unix`, `ipcidr`, `dccp`, `utp`, `sctp`, and `garlic32`
- **Section 2 — 200 Malformed Text Records** (`text_len: u16 LE`, `text_bytes`):
  Missing/trailing `/`, unknown protocol, truncated args, invalid IPv4/IPv6/ports, invalid Base58 PeerIds, truncated Base32/Multibase Certhash, invalid Onion/Onion3/Garlic64/Garlic32, extra `/http-path` slash, invalid UTF-8 `%FF%FE` / `%C0%AF`, and args after argless protocols.
- **Section 3 — 200 Malformed Binary Wire Records** (`bin_len: u16 LE`, `bin_bytes`):
  Unknown protocol IDs, non-minimal varint IDs/lengths, truncated/overflow varints, truncated fixed payloads (`ip4`, `ip6`, `tcp`, `udp`, `memory`, `onion`, `onion3`, `ipcidr`), varlen exceeding buffer, invalid UTF-8 payloads, invalid `Multihash<64>` / `PeerId` payloads, and trailing garbage.

### Per-Record Operations

For each valid record, both Blood and Rust execute the exact same sequence:
1. Parse human-readable text → canonical binary wire bytes and fold exact wire bytes.
2. Strictly re-validate/re-decode the binary wire bytes.
3. Iterate all protocols from the binary wire bytes, folding each multicodec ID + exact decoded payload (IPv4/IPv6 octets, ports, UTF-8 strings, Multihash/PeerId bytes, Onion hashes, Garlic bytes) and total protocol count.
4. Format back to canonical human-readable string (including RFC 5952 IPv6, lowercase Onion3, `u...` Base64Url Certhash, `/p2p` for `/ipfs`, percent-encoded `http-path`) and fold exact string bytes.
5. Parse `suffix` and fold `ends_with(suffix)` (`0` or `1`).
6. Encapsulate `Protocol::Tcp(push_port)` via `with`, fold new byte length, `pop()` and verify `Tcp(push_port)` restored exact original length, then `pop()` the original final protocol and fold its multicodec code + remaining byte length.

For each malformed text record, verify strict rejection (`Err`) and fold `(0xE1, len)`.
For each malformed binary wire record, verify strict rejection (`Err`) and fold `(0xE2, len)`.

## Checksum Formula (Bit-Identical FNV-1a 64-bit)

- Constants: `FNV_PRIME = 0x0100_0000_01b3`, `FNV_OFFSET = 0xcbf2_9ce4_8422_2325`, `REJECTED = 0xdead_beef_dead_beef`.
- `mix(h, v) = (h ^ v).wrapping_mul(FNV_PRIME)`.
- `fold_len_bytes(h, b) = fold_bytes(mix(h, b.len()), b)`.
- Verify `pos == data.len()`, then fold `valid_count`, `bad_text_count`, `bad_bin_count`.
- Outer loop (`run_kernel`): `h = (h * FNV_PRIME) ^ (payload ^ (seed as u64) ^ i)` for `i in 0..iters`.

## Notes on `wasm32-unknown-unknown` & Determinism

- Both Blood `multiaddr` (`caps: []`, `0 unsafe`, `0` external deps) and Rust `multiaddr = "=0.19.1"` (`default-features = false`) compile 100% freestanding to `wasm32-unknown-unknown` with **0 host imports**.
- All checksums are bit-identical across Blood Native, Rust Native, Blood WASM, and Rust WASM.
