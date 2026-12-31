# 142-zvariant-dbus Benchmark Workload (D-Bus Wire Format v0.27 & GLib GVariant Decode)

## Libraries Compared
- **Blood:** `zvariant_dbus` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation streaming decoders `DbusReader`, `GVariantStructCursor`, `GVariantArrayIter`,
  `gv_split_dict_entry`, `gv_split_variant`, `gv_read_*`, `validate_object_path`, and
  `validate_dbus_signature` / `validate_gvariant_signature` (proven `@budget(max_heap_allocs: 0)`
  across the entire 600-record `one_call` pass).
- **Rust:** `zvariant` `5.15.2` (`dbus2/zbus`, `default-features = false, features = ["gvariant"]`) —
  typed Serde deserialization via `serialized::Data::new(payload, ctx).deserialize::<T>()` over
  `&[u8]` (`BTreeMap<&str, Value<'_>>`, `ServiceRecord<'_>`, `Vec<UnitEntry<'_>>`,
  `PortalEnvelope<'_>`).

## Fixture (`fixture.bin`)
Deterministic length-prefixed binary stream (**206,363 bytes** / **201.5 KiB**, SHA-256
`2619a317b41f3c1191607c00c370ede7ed5088c349b8d3f0ece147a7161fe4bd`) composed of **600 real
systemd / NetworkManager / Desktop Portal payloads** framed as:
`(format: u8 [0 = D-Bus, 1 = GVariant], endian: u8 [0 = LE, 1 = BE], kind: u8 [0..=3], len: u32_be, payload[len])`.

Distribution across wire formats and byte orders:
- **240 × D-Bus Little-Endian** (`format = 0, endian = 0`)
- **180 × D-Bus Big-Endian** (`format = 0, endian = 1`)
- **120 × GVariant Little-Endian** (`format = 1, endian = 0`)
- **60 × GVariant Big-Endian** (`format = 1, endian = 1`)

Four realistic payload schemas (150 records each, interleaved):
- **`kind = 0` (`a{sv}`):** Properties dictionary with 11 strictly lexicographically ordered
  keys (`ActiveState`, `BytesIn`, `Capabilities`, `CpuQuota`, `Description`, `Enabled`,
  `ExitCode`, `Hash`, `MainPID`, `ObjectPath`, `Schema`) covering typed variants
  `s`, `t`, `as`, `d`, `b`, `i`, `ay` (with interior `0x00` bytes), `u`, `o`, and `g`.
- **`kind = 1` (`(su(tt)a{sv})`):** Nested systemd/NetworkManager service record containing
  service name `s`, PID `u`, fixed timestamp pair `(tt)`, and a 7-entry sorted `a{sv}` property
  dictionary.
- **`kind = 2` (`a(ssuq)`):** Array of `(unit, description, job_id, flags)` structs (3–6
  entries per record, plus 4 empty arrays verifying D-Bus 8-byte empty-array alignment vs.
  GVariant 0-byte empty arrays).
- **`kind = 3` (`(osgybnqixtd)`):** Desktop Portal envelope exercising every basic type
  (`ObjectPath`, `str`, `Signature`, `u8`, `bool`, `i16`, `u16`, `i32`, `i64`, `u64`, `f64`)
  across all alignment boundaries (`1`, `2`, `4`, `8`).

All `a{sv}` dictionary keys are emitted in strictly ascending UTF-8 lexicographical order so
Blood's zero-allocation streaming readers and Rust's `BTreeMap<&str, Value<'_>>` traverse
every key-value entry in identical deterministic order with zero sorting overhead on the Blood
path.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Iterate all 600 framed `(format, endian, kind, len, payload)` records, folding `format`,
   `endian`, `kind`, and `len`.
2. Decode `payload` in strict conformance with D-Bus v0.27 or GLib GVariant (verifying exact
   byte consumption `pos == payload.len()`, zero padding, UTF-8, interior/trailing NULs, strict
   D-Bus booleans, `ObjectPath` syntax, `Signature` grammar, and GVariant framing offsets).
3. Fold every decoded field bit-for-bit:
   - Strings / ObjectPaths / Signatures: `mix(h, byte_len)` then `fold_bytes(h, utf8_bytes)`.
   - Variants: numeric type tag (`'s'=115`, `'o'=111`, `'g'=103`, `'u'=117`, `'i'=105`, `'t'=116`,
     `'b'=98`, `'d'=100`, `"as"=0x6173`, `"ay"=0x6179`) followed by the typed payload (`f64` via
     `to_bits()`, `i32` zero-extended from 32-bit two's complement `(v as u32) as u64`, `i16`
     from `(v as u16) as u64`, `i64` as `v as u64`).
   - Arrays/dicts: element/entry count folded immediately after iterating elements.
4. Verify `count > 0` and fold `count` (`600`).

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x476dfa6d4373bb25`
- Dec: `5147045296344382245`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `zvariant_dbus`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `zvariant 5.15.2`:** with `default-features = false, features = ["gvariant"]`, its
  runtime dependency graph consists strictly of pure Rust crates (`endi`, `serde`, `winnow`,
  `memchr`, `zcheapstr`, `zvariant_utils`) with all Unix `Fd` code gated under `#[cfg(unix)]`
  and zero `getrandom`/`libc`/`wasm-bindgen` dependencies — compiles to freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
