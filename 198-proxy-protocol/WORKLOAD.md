# 198-proxy-protocol Benchmark Workload (HAProxy PROXY Protocol v1 & v2)

## Libraries Compared
- **Blood:** `proxy_protocol` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation auto-detecting `proxy_protocol.parse_header`, `V1HeaderView`, `V2HeaderView`,
  and `TlvIter` — **0 heap allocations** across the entire `one_call` on the real 237.50 KiB
  `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `ppp` `2.3.0` (`misalcedo/ppp`, Apache-2.0, pure Rust with only proc-macro
  `thiserror = "2"`, **0 host imports** on freestanding `wasm32-unknown-unknown`) —
  `ppp::HeaderResult::parse(&data[pos..])` with `v1::Header`, `v2::Header`, and `v2_hdr.tlvs()`.

## Fixture (`fixture.bin`)
Deterministic self-delimited contiguous binary/text stream (**243,196 bytes / 237.50 KiB**,
SHA-256 `0e6e1151db6cd68a344b903afd62611b0f57234351e3ac09855d8cdb53ea953c`, verified 2× identical
via `node gen_fixture.mjs`) containing **2,200 mixed HAProxy PROXY Protocol headers** with zero
external framing (every header immediately followed by the next, directly exercising each parser's
exact `consumed` boundary calculation):

### 40% PROXY Protocol v1 — Text (`880` headers)
- **`484` × `TCP4`:** varied private/RFC 5737 IPv4 pairs and TCP ports `0..=65535`.
- **`308` × `TCP6`:** mix of full 8-group hex (mixed case), RFC 5952 compressed (`2001:db8::...`,
  `fe80::...`), and IPv4-mapped (`::ffff:a.b.c.d`) addresses.
- **`88` × `UNKNOWN`:** bare `PROXY UNKNOWN\r\n`, informational tails, and 107-byte worst-case
  headers.

### 60% PROXY Protocol v2 — Binary (`1,320` headers, `3,741` TLVs)
- **`110` × `LOCAL` `AF_UNSPEC` (`0`-byte payload):** standard 16-byte HAProxy local health-check
  headers across `UNSPEC`/`STREAM`/`DGRAM`.
- **`440` × `AF_INET` (`12`-byte IPv4 + rich TLVs):** `PROXY`/`LOCAL`, `STREAM`/`DGRAM`.
- **`440` × `AF_INET6` (`36`-byte IPv6 + rich TLVs):** `PROXY`/`LOCAL`, `STREAM`/`DGRAM`.
- **`330` × `AF_UNIX` (`216`-byte zero-padded socket paths + `NETNS`/`UNIQUE_ID`/`AUTHORITY`/`CRC32C`):**
  realistic `/run/haproxy/...sock` → `/run/backend/...sock` pairs.
- **TLV coverage (`3,741` total TLVs):**
  - `PP2_TYPE_ALPN (0x01)`, `PP2_TYPE_AUTHORITY (0x02)`, `PP2_TYPE_CRC32C (0x03)` (**`844`**
    real valid Castagnoli CRC-32C checksums), `PP2_TYPE_NOOP (0x04)`, `PP2_TYPE_UNIQUE_ID (0x05)`,
    `PP2_TYPE_NETNS (0x30)`.
  - **`469`** × `PP2_TYPE_SSL (0x20)` containers carrying `PP2_CLIENT_SSL` / `CERT_CONN` /
    `CERT_SESS`, `verify`, and nested sub-TLVs (`VERSION 0x21`, `CN 0x22`, `CIPHER 0x23`,
    `SIG_ALG 0x24`, `KEY_ALG 0x25`, `GROUP 0x26`, `SIG_SCHEME 0x27`).
  - Cloud vendor extension TLVs: AWS PrivateLink (`0xEA` subtype `0x01`), Azure Private Link
    (`0xEE` subtype `0x01` LE `u32`), and GCP Private Service Connect (`0xE0` BE `u64`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

Iterating `pos` from `0` to `data.len()`:
1. Auto-detect & parse the header at `data[pos..]` (`proxy_protocol.parse_header` in Blood;
   `ppp::HeaderResult::parse` in Rust).
2. **Version 1:** fold `1`, `consumed`, protocol tag (`0`=`UNKNOWN`, `1`=`TCP4`, `2`=`TCP6`),
   and for `TCP4`/`TCP6` fold every `src_ip` octet, every `dst_ip` octet, `src_port`, `dst_port`.
3. **Version 2:** fold `2`, `consumed`, `command` (`0`=`Local`, `1`=`Proxy`), `address_family`
   (`0`=`Unspec`, `1`=`IPv4`, `2`=`IPv6`, `3`=`Unix`), `protocol` (`0`=`Unspec`, `1`=`Stream`,
   `2`=`Dgram`), every address byte + ports (`Ipv4` 8B + 2 ports, `Ipv6` 32B + 2 ports, `Unix`
   216B), then iterate every TLV folding `tlv_type`, `value.len()`, every byte of `value`, and
   finally `tlv_count`.
4. Advance `pos += consumed` and increment `hdr_count`.
5. At EOF verify `hdr_count > 0` and fold `hdr_count` (`2200`) and `tlv_total` (`3741`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x23c39ef3af7cb7aa`
- Dec: `2577078181244483498`

## Parity & WASM32 Compatibility Notes (`0` Host Imports)
- **CRC-32C & SSL sub-TLV note:** `ppp 2.3.0` does not compute/verify `PP2_TYPE_CRC32C` or decode
  nested `PP2_TYPE_SSL` sub-TLVs; it yields raw `(kind, value)` TLVs via `v2_hdr.tlvs()`. For
  strict apples-to-apples parity, the benchmark kernel parses headers, addresses, and all TLV
  frames/bytes identically in both languages. In addition, the Blood BIR VM verification harness
  independently validates the entire `fixture.bin` with `ProxyHeaderIter.next_verified()`,
  verifying all 844 Castagnoli CRC-32C checksums and 469 nested SSL containers under
  `@budget(max_heap_allocs: 0)`.
- **`AF_UNSPEC` TLV quirk in `ppp 2.3.0`:** `ppp`'s `v2::Header::address_bytes_end()` treats any
  payload bytes on `AddressFamily::Unspecified` as address bytes rather than TLVs. All `LOCAL`
  `AF_UNSPEC` headers in `fixture.bin` use canonical 0-byte payloads (`length == 0`) so both
  parsers agree 100% on TLV counts.
- **Blood `proxy_protocol`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `ppp 2.3.0`:** Pure Rust depending only on proc-macro `thiserror = "2"` (zero runtime
  deps; uses only in-memory `std::net`, `std::borrow::Cow`, `std::str`, `std::io::Write` on
  `Vec<u8>`) — compiles to freestanding `wasm32-unknown-unknown` with **0 host imports**.
