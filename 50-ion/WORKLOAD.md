# 50-ion Benchmark Workload (Amazon Ion 1.0 Text Decode + Binary Transcode Round-Trip + Structural Fold)

## Libraries Compared
- **Blood:** `ion` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `ion.read_text`, `ion.write_binary`, `ion.is_binary`, `ion.read_binary`.
- **Rust:** `ion-rs` `1.4.0` (`amazon-ion/ion-rust`, path `../../../50-ion/_upstream/ion-rust`, `default-features = false`) — `ion_rs::Element::read_all`, `ion_rs::Sequence::encode_as(ion_rs::v1_0::Binary)`.

## Fixture (`fixture.bin`)
1 deterministic **Amazon Ion 1.0 UTF-8 Text** stream (`64,264` bytes, SHA-256 `f23e916f39242db38229aa824c12eed3c42652717e32962be113bd9a5a1d86d8`) beginning with `$ion_1_0`, line/block comments (`//`, `/* ... */`), and **80** annotated top-level telemetry event structs (`event::{ ... }`, `event::v1::{ ... }`, `audit::metric::{ ... }`, `'telemetry.v2'::event::{ ... }`).

Every core Amazon Ion 1.0 feature and all 13 Ion types are exercised across the 80 records:
- **Annotations:** single and multi-symbol annotations on top-level structs (`event::v1::`) and nested scalars/containers (`usd::`, `brl::`, `eur::`, `sha256::`, `expr::`, `rule::`, `calc::`, `pipe::`, `diag::`).
- **Ints:** base-10 with underscores (`10_000_000`), negative ints (`-50_131`), hex (`0x1a2b_020e`), and binary (`0b1000_0111_1100`).
- **Timestamps:** all 5 precisions (`Year`, `Month`, `Day`, `Minute`/`HourAndMinute`, `Second`) with UTC (`Z`), known local offsets (`-03:00`, `+02:00`), unknown offset (`-00:00`), and 3-digit millisecond fractions (`.142Z`, `.279-03:00`).
- **Bools:** `true` / `false`.
- **Decimals:** exact coefficient/exponent decimals including negative values (`-13.121`), scientific notation (`4600d-3`, `17d2`), positive zero (`0d0`), and negative zero (`-0.00`).
- **Floats:** exact dyadic finite floats (`1.5e0`, `-0.25e0`, `14.75e0`, `4.125e0`, `-6.625e0`, `0e0`), negative zero (`-0e0`), `+inf`, `-inf`, and `nan`.
- **Symbols & Strings:** unquoted/quoted symbols (`DEBUG`, `'INFO'`, `'high-priority'`, `'sa-east-1'`), UTF-8 strings with accents (`"produção"`, `"latência"`), escapes (`\n`, `\"`, `\u00B5`), and triple-quoted long strings (`'''...'''`).
- **Lobs:** ASCII clobs (`{{"hdr: v1.0; ...\n..."}}`) and Base64 blobs (`sha256::{{...}}`, 72..152 raw bytes).
- **Containers:** nested `Struct` (`context`), `List` (`tags`, `metrics`), and `SExp` with multi-character operator symbols (`+`, `*`, `>=`, `<=`, `&&`, `<`, `==`) and nested S-expressions.
- **Typed Nulls:** all 13 Ion typed nulls (`null`, `null.bool`, `null.int`, `null.float`, `null.decimal`, `null.timestamp`, `null.string`, `null.symbol`, `null.blob`, `null.clob`, `null.list`, `null.sexp`, `null.struct`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Reject inputs shorter than 4 bytes or starting with a binary IVM envelope (`0xE0 _ _ 0xEA`). Decode all elements from the Ion 1.0 Text stream (`std.text.from_utf8_slice` + `ion.read_text` in Blood vs `Element::read_all` in Rust); reject if empty.
2. Encode the full element stream into **Ion 1.0 Binary** (`ion.write_binary` vs `parsed.encode_as(v1_0::Binary)`), verify the Ion 1.0 IVM (`0xE0 0x01 0x00 0xEA`), and decode the binary stream back to elements (`ion.read_binary` vs `Element::read_all(binary.as_slice())`), verifying element count parity.
3. Fold a deterministic structural walk of all decoded elements into FNV-1a 64-bit (`h = mix(FNV_OFFSET, count)`, walk each element, finish with `mix(h, count)`):
   - **Annotations:** `mix(h, anns.len())`, then `fold_str(h, ann)` for each annotation in order.
   - **Value tag + exact payload:**
     - `0` (`Null(ty)`): `ion_type_tag(ty)` (`0..=12`).
     - `1` (`Bool(b)`): `1` or `0`.
     - `2` (`Int(n)`): `i64` bit pattern (`as u64`).
     - `3` (`Float(f)`): `1` for `NaN`, `2` for `+inf`, `3` for `-inf`, `4` for `-0.0`, else `5` followed by `((f * 10000.0 + if f >= 0.0 { 0.5 } else { -0.5 }) as i64) as u64`.
     - `4` (`Decimal(d)`): `is_negative (0|1)`, unsigned magnitude (`u64`), `exponent (i64 as u64)`.
     - `5` (`Timestamp(ts)`): precision (`0..=4`), local `(year, month, day, hour, minute, second)`, offset (`(0, 0)` unknown or `(1, minutes as i64 as u64)` known), fractional digit count (`0..=9`), and exact nanoseconds (`u64`).
     - `6` (`Symbol`), `7` (`String`): `fold_str` (`mix(h, byte_len)` + UTF-8 bytes).
     - `8` (`Clob`), `9` (`Blob`): `mix(h, len)` + raw bytes.
     - `10` (`List`), `11` (`SExp`): `mix(h, len)` + recursive `fold_element` on each item in order.
     - `12` (`Struct`): `mix(h, len)` + `fold_str(key)` and recursive `fold_element(val)` in stream order (both `ion` and `ion-rs` preserve struct field order across Text -> Binary -> Element round-trips).
   - Folding the decoded data model rather than raw binary bytes guarantees 100% bit-for-bit parity regardless of harmless encoder differences (e.g. LST symbol assignment order or 4-byte vs 8-byte binary float representation).
   - Verified reference checksum on `fixture.bin` (Blood VM + independent FNV-1a oracle): `0xab3c3b9f65cb9098` (`12338802634881994904`).

## WASM32 Compatibility
- **Blood:** `ion` (`caps: []`, `0 unsafe`, 0 external deps) compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust:** `ion-rs` `1.4.0` with `default-features = false` omits `chrono`, `serde`, and `ion-hash`, uses `hashbrown::HashTable` with deterministic `rustc-hash::FxHasher` (no `getrandom`, `js-sys`, `wasm-bindgen`, or OS I/O on the slice read/write path), and targets freestanding `wasm32-unknown-unknown` with **0 host imports**.
