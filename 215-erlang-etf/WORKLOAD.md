# 215-erlang-etf Benchmark Workload (Erlang / Elixir ETF v131 Binary Stream Decode + Term Tree Fold)

## Libraries Compared
- **Blood:** `erlang_etf` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` streaming cursor `erlang_etf.EtfCursor` (fixed `MAX_STACK_DEPTH = 64`
  container stack, `cur.reset(payload)`, `cur.next_event()`, `cur.expect_eof()`) —
  **0 heap allocations** across the entire `one_call` over all 600 ETF terms in `fixture.bin`
  (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `eetf` `0.12.0` (`sile/eetf`, MIT, Rust edition `2024`, dependencies: `noflate 0.1`,
  `num-bigint 0.4`, `num-traits 0.2.19`) — full owned term decoding via
  `eetf::Term::decode(&mut Cursor::new(payload))` followed by exact EOF verification
  (`cursor.position() as usize == payload.len()`).

## Fixture (`fixture.bin`)
Deterministic, 100% Erlang/OTP ETF v131 & `eetf 0.12.0` spec-compliant binary stream
(**254,641 bytes / 248.67 KiB**, SHA-256
`d5a898ecb211363ee2f5e4ebb327408de81c74463636c195d37cff991abcf9bb`, verified 2× byte-identical)
composed of **600 length-prefixed (`u32 LE`) uncompressed ETF v131 (`0x83`) terms** to isolate pure
ETF binary codec throughput without external zlib noise:

- **200 × GenServer `$gen_call` Envelopes:** 3-tuple `{:'$gen_call', {NewPid, NewerReference(3)}, {:dispatch, %Elixir.Beam.OrderEvent{...}}}` with 9-key Elixir struct maps, 80–112-bit signed `SmallBig` integers, signed `Integer`/`SmallInteger`, dyadic `NewFloat`, UTF-8 atoms (including non-ASCII `"ação"`, `"café"`, `"módulo"` and `AtomUtf8Ext`), `SmallAtomExt`, `Binary`, `BitBinary` (`1..=7` tail bits), `StringExt`/`ByteList`, and `Export`.
- **200 × Phoenix Channel / PubSub Broadcasts:** `{:ok, %Elixir.Phoenix.Socket.Message{...}}` with 8-key outer map, nested 5-key `meta` map, `NewPid` & legacy `PidExt` (`AtomExt` ASCII nodes), `NewPort` & 64-bit `V4Port`, `NewReference`, `Nil`, and 4-element `List` of 4-tuple telemetry samples (`Atom`, `NewFloat`, `Integer`, `SmallInteger`).
- **200 × Distributed ETS Replication Batches:** 5-tuple `{:ets_sync, 2, NewPid, fun ets:insert/2, %{...}}` with `SmallBig` (positive, negative, and canonical zero), `BitBinary`, `StringExt`, improper list (`ListExt` with non-nil `Integer` tail), and 3-element `List` of nested shard maps.

Tag counts across all 600 terms (**24,000 top-level + nested term events**):
`NEW_FLOAT_EXT (70): 1600`, `BIT_BINARY_EXT (77): 400`, `NEW_PID_EXT (88): 500`,
`NEW_PORT_EXT (89): 100`, `NEWER_REFERENCE_EXT (90): 200`, `SMALL_INTEGER_EXT (97): 1684`,
`INTEGER_EXT (98): 1716`, `PID_EXT (103): 100` (with `ATOM_EXT (100)` nodes),
`SMALL_TUPLE_EXT (104): 2000`, `NIL_EXT (106): 800`, `STRING_EXT (107): 400`,
`LIST_EXT (108): 800`, `BINARY_EXT (109): 1600`, `SMALL_BIG_EXT (110): 400`,
`EXPORT_EXT (113): 400`, `NEW_REFERENCE_EXT (114): 200`, `SMALL_ATOM_EXT (115): 200`,
`MAP_EXT (116): 1400`, `ATOM_UTF8_EXT (118): 29`, `SMALL_ATOM_UTF8_EXT (119): 10171`,
`V4_PORT_EXT (120): 100`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`MAP_MIX_MUL = 0x9e3779b97f4a7c15`, `REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Iterate all 600 framed `(len: u32_le, payload[len])` records, folding `len` via `mix(h, len)`.
2. Decode `payload` completely (`EtfCursor.reset` + pre-order traversal + `expect_eof` in Blood;
   `eetf::Term::decode(&mut Cursor::new(payload))` + exact length check in Rust).
3. Recursively fold every decoded term node in identical pre-order:
   - `1`: Fixed integer (`SMALL_INTEGER_EXT` / `INTEGER_EXT` / `FixInteger`) -> `mix(mix(h, 1), (v as u32) as u64)`
   - `2`: Big integer (`SMALL_BIG_EXT` / `LARGE_BIG_EXT` / `BigInteger`) -> canonical `(sign: 0|1, trimmed_le_bytes)` (zero normalized to `sign=0, [0]`, matching `num_bigint::BigInt::to_bytes_le()`)
   - `3`: Float (`NEW_FLOAT_EXT` / `Float`) -> `mix(mix(h, 3), f.to_bits())`
   - `4`: Atom -> `fold_bytes(mix(mix(h, 4), len), utf8_bytes)`
   - `5`: Binary -> `fold_bytes(mix(mix(h, 5), len), bytes)`
   - `6`: BitBinary -> `mix(mix(mix(h, 6), len), bits)` + `bytes[0..len-1]` + `(wire_last >> (8 - bits))` (matching `eetf::BitBinary`'s right-aligned last byte)
   - `7`: ByteString / ByteList (`STRING_EXT`) -> `fold_bytes(mix(mix(h, 7), len), bytes)`
   - `8`: Nil (`NIL_EXT` / empty `List`) -> `mix(h, 8)`
   - `9`: Non-empty `List` / `ImproperList` (`LIST_EXT`) -> `mix(mix(h, 9), len)`, fold `len` elements, then fold tail (`mix(h, 8)` for proper lists, tail term for improper lists)
   - `10`: Tuple -> `mix(mix(h, 10), arity)`, fold `arity` elements
   - `11`: Map -> order-independent commutative fold (zero-alloc in both Blood and Rust, immune to `eetf::Map`'s randomized `std::collections::HashMap` iteration order): for each `(k, v)`, `eh = fold(fold(FNV_OFFSET, k), v)`, `acc_sum += eh`, `acc_xor ^= eh * MAP_MIX_MUL`, then `mix(mix(mix(mix(h, 11), arity), acc_sum), acc_xor)`
   - `12`: Pid -> `node` bytes + `id`, `serial`, `creation`
   - `13`: Port -> `node` bytes + `id`, `creation`
   - `14`: Reference -> `node` bytes + `creation`, `id_count`, each `u32` word
   - `15`: Export -> `module` bytes + `function` bytes + `arity`
4. Verify `count > 0` and fold `count` (`600`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x54ae562870e76767`
- Dec: `6101909276826494823`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `erlang_etf`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports** and **0 heap allocations**.
- **Rust `eetf 0.12.0`:** Upstream `Cargo.toml` (`edition = "2024"`) depends exclusively on pure-Rust
  crates (`noflate = "0.1"`, `num-bigint = "0.4"`, `num-traits = "0.2.19"` — note `0.12.0` dropped
  earlier `byteorder`/`flate2`/`trackable` dependencies in favor of pure-Rust `noflate` and std
  endian helpers). Decoding via `std::io::Cursor<&[u8]>` avoids `std::fs` entirely and compiles
  cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
