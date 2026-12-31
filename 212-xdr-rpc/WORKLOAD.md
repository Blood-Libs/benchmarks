# 212-xdr-rpc Benchmark Workload (RFC 4506 XDR & RFC 5531 ONC RPC v2 / NFSv3 / RPCBIND)

## Libraries Compared
- **Blood:** `xdr_rpc` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `xdr_rpc.RpcMsgIter`, `RecordSpan.reassemble_into` (into a stack `[u8; 2048]`
  scratch buffer for multi-fragment TCP records; zero-copy direct slice for single-fragment
  records), `xdr_rpc.parse_rpc_msg`, `AuthSysView`, `NfsFh3View`, `Sattr3`, `PostOpAttr`/`Fattr3`,
  and `XdrReader` over `[u8]` — **0 heap allocations** across the entire 253.14 KiB `fixture.bin`
  (1,400 ONC RPC v2 messages, 1,716 TCP record fragments), proven by `@budget(max_heap_allocs: 0)`
  in the Blood BIR VM.
- **Rust:** `xdr-codec` `0.4.4` (`jsgf/rust-xdr`, MIT OR Apache-2.0, ~7.27M downloads) —
  `xdr_codec::record::XdrRecordReader::new(Cursor::new(data))` + `unpack`, `unpack_flex`,
  `unpack_opaque_flex`, `unpack_opaque_array`, and `unpack_string` over `std::io::Cursor<&[u8]>`.

## Fixture (`fixture.bin`)
Deterministic RFC 5531 §11 Record-Marked TCP binary stream (**259,216 bytes / 253.14 KiB**,
SHA-256 `b97b0414cfe4d33c0592d2b367215e2d110408741e5dbded531c4430f97ec999`) containing **1,400
ONC RPC v2 / NFSv3 / RPCBIND messages** across **1,716 record-marking fragments** (**163**
multi-fragment records split across 2–3 TCP fragments; max record payload **396 bytes**),
deterministically shuffled with SplitMix64:

| Message Profile | RPC Type / Variant | Count | Wire Details |
|---|---|---:|---|
| NFSv3 `LOOKUP` (`proc=3`) | `CALL` + `AUTH_SYS` | 380 | `AuthSys` (hostname, uid, gid, 1..7 gids), var-opaque `fh` (16–36 B across all mod-4 paddings), UTF-8 filename, 8 B fixed-opaque cookie verifier, `u64` ns timestamp, IEEE 754 `f64` latency, `bool` |
| NFSv3 `SETATTR` (`proc=2`) | `CALL` + `AUTH_SYS` | 240 | `AuthSys`, var-opaque `fh`, full `Sattr3` (`Option<u32>`/`Option<u64>` + `TimeHow`), IEEE 754 `f32` score, variable array of `string` tags (`1..3`) |
| NFSv3 `READDIRPLUS` / `STAT` | `REPLY` `MSG_ACCEPTED::SUCCESS` | 420 | `AUTH_NONE`/`AUTH_SHORT` verifier, `PostOpAttr` (`Fattr3` 84 B), 8 B fixed-opaque cookie verifier, `1..2` directory entries (`fileid`, `name`, `cookie`, nested `PostOpAttr`), `bool eof` |
| RPCBIND `DUMP` | `REPLY` `MSG_ACCEPTED::SUCCESS` | 140 | `1..3` `rpcb` entries (`r_prog`, `r_vers`, `r_netid`, `r_addr`, `r_owner`), IEEE 754 `f64` server load |
| Version mismatch | `REPLY` `MSG_ACCEPTED::PROG_MISMATCH` | 110 | `low`/`high` supported version range |
| Denied (`AUTH_ERROR` & `RPC_MISMATCH`) | `REPLY` `MSG_DENIED` | 110 | 80× `AUTH_ERROR` cycling all 15 RFC 5531 `auth_stat` codes (`0..=14`) + 30× `RPC_MISMATCH` |

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each complete RFC 5531 §11 record in `fixture.bin`:
1. Fold `xid` and `msg_type` (`0 = CALL`, `1 = REPLY`).
2. For `CALL`: fold `rpcvers (2)`, `prog`, `vers`, `proc_num`, `cred.flavor`, decoded `AUTH_SYS`
   fields (`stamp`, `machinename`, `uid`, `gid`, `gids`), `verf.flavor`, `verf.body`, and every
   decoded XDR argument field (`fh`, strings, 8 B fixed opaque, `u64`, `f64`/`f32` IEEE 754 bits,
   `bool`, `Sattr3`, string tag array), verifying exact record EOF.
3. For `REPLY`: fold `reply_stat`, verifier (`flavor` + `body`), `accept_stat`/`reject_stat`, and
   every decoded `Fattr3`/`PostOpAttr`/directory entry/`rpcb`/`f64`/`low`/`high`/`auth_stat` field,
   verifying exact record EOF.
4. At EOF verify `msg_count > 0` and fold `msg_count` (`1400`), `call_count` (`620`), and
   `reply_count` (`780`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x2159c2909720e07c`
- Dec: `2403165802445463676`

## Rust Crate Version, API & WASM32 Notes (`0` Host Imports)
- **Crate version:** `xdr-codec = "0.4.4"` on crates.io (MIT OR Apache-2.0, Edition 2015, ~7.27M
  downloads). Published `0.4.4` exposes `unpack`, `unpack_flex`, `unpack_opaque_flex`,
  `unpack_opaque_array`, `unpack_string`, and `record::XdrRecordReader` (note: upstream git `HEAD`
  `aa64396` added an unreleased `unpack_array_with` helper not in `0.4.4`; our kernel uses strictly
  published `0.4.4` APIs).
- **WASM32 freestanding compatibility:**
  - **Blood `xdr_rpc`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
    freestanding `wasm32-unknown-unknown` with **0 host imports**.
  - **Rust `xdr-codec 0.4.4`:** depends solely on `byteorder ^1.0` and `error-chain ^0.10`
    (`backtrace 0.3` is a no-op stub on `wasm32-unknown-unknown`), using in-memory
    `std::io::Cursor<&[u8]>` with zero filesystem/network calls — compiles directly to freestanding
    `wasm32-unknown-unknown` with **0 host imports**.
