# 152-python-pickle Benchmark Workload (Python Pickle Protocols v2, v3, v4 Decode + Value Tree Fold)

## Libraries Compared
- **Blood:** `python_pickle` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  safe stack-based Python Pickle VM (`python_pickle.from_slice`) decoding directly from `[u8]`
  into the complete owned `Value` tree (`None`, `Bool`, `I64`, `BigInt`, `F64`, `Bytes`,
  `String`, `List`, `Tuple`, `Set`, `FrozenSet`, `Dict`), using a flat value stack + mark-index
  stack, contiguous O(1) memo table, and zero-copy move materialization for unshared memo slots.
- **Rust:** `serde-pickle` `1.2.0` (`birkenfeld/serde-pickle`, MIT/Apache-2.0) —
  full `Value` tree deserialization via `serde_pickle::value_from_slice(payload, DeOptions::default())`.

## Fixture (`fixture.bin`)
Deterministic length-prefixed binary stream (**195,056 bytes** / **190.48 KiB**, SHA-256
`d6b73e41bec962f3281ab1d9e424be4abe3516f71adc2dfb473fa242736d2bdc`) composed of **120 real
Python Pickle payloads** framed as `(len: u32_be, payload[len])`:

- **40 × Protocol 2** (`PROTO 2`, `BINUNICODE`, `SHORT_BINSTRING`/`BINSTRING`, `BININT1`/`BININT2`/`BININT`/`LONG1`, `BINFLOAT` BE, `TUPLE1..3`, `NEWTRUE`/`NEWFALSE`, `NONE`, `EMPTY_DICT`/`SETITEMS`, `EMPTY_LIST`/`APPENDS`, `BINPUT`/`BINGET`)
- **40 × Protocol 3** (`PROTO 3`, `BINUNICODE`, `SHORT_BINBYTES`/`BINBYTES`, `BININT1`/`BININT2`/`BININT`/`LONG1`, `BINFLOAT` BE, `TUPLE1..3`, `NEWTRUE`/`NEWFALSE`, `NONE`, `EMPTY_DICT`/`SETITEMS`, `EMPTY_LIST`/`APPENDS`, `BINPUT`/`BINGET`)
- **40 × Protocol 4** (`PROTO 4` + exact 8-byte LE `FRAME` header + `SHORT_BINUNICODE` + `MEMOIZE`/`BINGET` deduplication of repeated layer dict keys and labels + `SHORT_BINBYTES`/`BINBYTES` + `EMPTY_SET`/`ADDITEMS` + `FROZENSET` + `LONG1` + `BINFLOAT` BE)

Each payload models a realistic ML checkpoint / training telemetry snapshot with:
- 13-key outer dictionary (`active`, `checkpoint_id`, `config`, `digest`, `epoch`, `gradients`, `layers`, `optional_err`, `step`, `tags`, `tags_frozen`, `token_counter`, `weights_blob`),
- 8-key nested `config` dictionary (including non-ASCII UTF-8 notes, negative `BININT`, exact dyadic `BINFLOAT`s, and `TUPLE3`),
- 26-element `gradients` list of exact IEEE-754 dyadic `BINFLOAT` values,
- 8–10 nested `layers` dictionaries sharing the exact same 7 keys (`act`, `bias_sum`, `id`, `norm`, `params`, `shape`, `tag`) memoized on layer 0 and retrieved via `BINGET` on subsequent layers,
- Both 64-bit `LONG1` integers fitting in `i64` (`Value::I64`) and >64-bit signed `LONG1` integers (`+(2^64 + ...)` and `-(2^65 + ...)`, decoded as `Value::Int(BigInt)` in Rust and canonical minimal signed two's-complement LE `Value.BigInt(Vec<u8>)` in Blood),
- 32-byte `digest` (`SHORT_BINBYTES` / `SHORT_BINSTRING`) and 280–327 byte `weights_blob` (`BINBYTES` / `BINSTRING`),
- Native `Set` and `FrozenSet` in Protocol 4 payloads.

All dictionary keys and set/frozenset elements are emitted in strictly ascending UTF-8 / numeric
order so Blood's insertion-ordered `Vec<DictItem>` / `Vec<Value>` and Rust's
`BTreeMap<HashableValue, Value>` / `BTreeSet<HashableValue>` traverse every entry in identical
deterministic order with zero sorting overhead on the Blood path.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Iterate all 120 framed `(len: u32_be, payload[len])` records, folding `len` via `mix(h, len)`.
2. Decode `payload` into the complete owned `Value` tree (`python_pickle.from_slice` in Blood;
   `serde_pickle::value_from_slice(payload, DeOptions::default())` in Rust).
3. Recursively traverse the entire decoded `Value` tree, folding `(tag, payload)` in order:
   - `0`: `None` -> `mix(h, 0)`
   - `1`: `Bool(b)` -> `mix(mix(h, 1), b ? 1 : 0)`
   - `2`: `I64(n)` -> `mix(mix(h, 2), n as u64)`
   - `3`: `BigInt(le)` (`BigInt::to_signed_bytes_le()`) -> `fold_bytes(mix(mix(h, 3), le.len()), le)`
   - `4`: `F64(f)` -> `mix(mix(h, 4), f.to_bits())`
   - `5`: `Bytes(b)` -> `fold_bytes(mix(mix(h, 5), b.len()), b)`
   - `6`: `String(s)` -> `fold_bytes(mix(mix(h, 6), s.len()), s.as_bytes())`
   - `7`: `List(xs)` -> `mix(mix(h, 7), xs.len())`, then fold each element
   - `8`: `Tuple(xs)` -> `mix(mix(h, 8), xs.len())`, then fold each element
   - `9`: `Set(xs)` -> `mix(mix(h, 9), xs.len())`, then fold each element
   - `10`: `FrozenSet(xs)` -> `mix(mix(h, 10), xs.len())`, then fold each element
   - `11`: `Dict(entries)` -> `mix(mix(h, 11), entries.len())`, then fold each `(key, value)` pair
4. Verify `count > 0` and fold `count` (`120`).

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x39228cba6ba3af24`
- Dec: `4117007741667749668`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `python_pickle`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `serde-pickle 1.2.0`:** runtime dependency graph (`serde`, `byteorder`, `num-bigint`,
  `num-traits`, `iter-read`) is 100% pure Rust with no `getrandom`, `libc`, `std::thread`,
  `std::fs`, or `wasm-bindgen` dependencies — compiles to freestanding `wasm32-unknown-unknown`
  with **0 host imports**.
