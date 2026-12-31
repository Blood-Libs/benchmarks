# 31-ron Benchmark Workload (RON Parse + Canonical AST Walk + Compact Roundtrip)

## Libraries Compared
- **Blood:** `ron` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `ron.from_str`, canonical AST fold over `ron.Value`, `ron.to_string` compact serialization + re-parse verification.
- **Rust:** `ron` `0.12.3` (`ron-rs/ron`, `default-features = false`) — `ron::from_str::<ron::Value>`, canonical AST fold over `ron::Value`, `ron::to_string` compact serialization + re-parse verification.

## Fixture (`fixture.bin`)
40 realistic RON documents separated by `\0` (~66 KiB total), alternating between service cluster topologies (`ServiceConfig`) and 3D ECS scene graphs (`Scene`). Covers named structs, anonymous structs, tuples, tuple structs, unit/tuple/struct enum variants, `Some(...)`/`None`, nested string-keyed maps, arrays, decimal/hex/octal/binary/negative integers, exact dyadic floats, escaped strings, raw strings (`r#"..."#`), char literals, byte strings (`b"..."`), `//` line comments, and nested `/* /* ... */ */` block comments. All struct fields and map keys are emitted in strictly alphabetical ASCII order so Rust `BTreeMap` (`ron::Value::Map`) and Blood `Vec` preserve identical traversal order.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `\0`-delimited RON document:
1. Parse into dynamic `Value` (`ron.from_str` / `ron::from_str::<ron::Value>`).
2. Recursively fold the AST into a per-document FNV-1a digest `h1` with identical normalized type tags across Blood and Rust:
   - Tag `1`: unit (`()` and bare unit structs/variants).
   - Tag `2`: bool (`0`/`1`).
   - Tag `3`: char Unicode scalar value (`u64`).
   - Tag `4`: integer normalized as two's-complement `u64` (`i64` / `u64`).
   - Tag `5`: float quantized as `round(fv * 1000.0)` (`i64` bits).
   - Tag `6`: string (`len` + UTF-8 bytes).
   - Tag `7`: bytes (`len` + raw bytes).
   - Tag `8`: option (`0` for `None`, `1` + inner value for `Some`).
   - Tag `9`: sequence / tuple / tuple struct / tuple variant (`len` + elements).
   - Tag `10`: map / named struct / anonymous struct / struct variant (`len` + `(key, value)` pairs; struct field names folded as tag `6` strings).
3. Serialize `val` with compact `to_string`, re-parse into `val2`, compute `h2`, and reject (`REJECTED`) if `h2 != h1`.
4. Mix `h1` into the running stream hash, and finally mix `doc_count`.

## WASM32 Compatibility
Both Blood `ron` (`caps: []`) and Rust `ron` (`default-features = false`, `#![no_std]` + `alloc`) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
