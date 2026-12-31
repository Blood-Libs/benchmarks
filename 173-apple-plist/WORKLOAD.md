# 173-apple-plist Benchmark Workload (Apple Property List `bplist00` + XML Plist 1.0)

## Libraries Compared
- **Blood:** `apple_plist` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation streaming `apple_plist.BplistView` (`ArrayIter`, `DictIter`,
  `BplistUtf16View`, `Utf16BeScalarIter` with inline `[u64; 64]` cycle detection) and
  zero-allocation streaming `apple_plist.XmlPlistCursor` (`XmlTextIter`, `XmlBase64Iter`,
  `parse_iso8601_date_bytes`, `parse_xml_integer_bytes`, `parse_xml_real_bytes`) —
  **0 heap allocations** across the entire `one_call` on the real 185.61 KiB `fixture.bin`
  (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `plist` `1.11.1` (`ebarnard/rust-plist`, MIT, `default-features = false`
  dropping `serde`, depending only on `base64`, `indexmap`, `quick-xml`, and `time`
  with `parsing`/`formatting`) — `plist::Value::from_reader(Cursor::new(blob))` with
  automatic binary (`bplist00`) vs XML Plist 1.0 format detection.

## Fixture (`fixture.bin`)
Deterministic length-prefixed binary stream (**190,067 bytes / 185.61 KiB**, SHA-256
`845f2750c0fd7d230f295ea6ab58bc12525936957aa216d405d17487ba9dca3f`) containing **24 realistic
Apple Property List documents** framed as `(len: u32_be, bytes[len])`:

### 12× Binary Plist `bplist00` (`75,872` bytes / `74.09` KiB)
- **#0–#2 — macOS App `Info.plist` bundles:** nested `CFBundleDocumentTypes` arrays of
  dictionaries, `UTExportedTypeDeclarations`, `NSAppTransportSecurity`, UTF-16BE Unicode
  strings (accented, CJK, astral emoji surrogate pairs), exact UTC dates, floats, and
  code-signature / receipt `<data>` blobs.
- **#3–#5 — `NSKeyedArchiver` object graphs:** `$archiver`, `$version`, `$top`, `$objects`
  with `CFKeyedArchiverUID` (`Uid` 1B/2B/4B/8B), `NS.data` blobs, UTF-16 strings, `f32`/`f64`
  reals, `i64::MIN`, and `u64::MAX` (16-byte two's complement integer).
- **#6–#8 — `launchd` / `MobileProvision` binary plists:** `ProgramArguments`,
  `EnvironmentVariables`, `KeepAlive`, `StartCalendarInterval`, `ProvisionedDevices`,
  `DeveloperCertificates` blobs, `Entitlements`, and exact UTC timestamps (`>= 1970-01-01`).
- **#9–#11 — Large interned `bplist00` documents:** `> 256` unique objects exercising 2-byte
  `object_ref_size` and 2-byte `offset_int_size`, heavy primitive deduplication, `-0.0`,
  `i64::MIN`, `u64::MAX`, `f32` and `f64` reals, and `Uid`.

### 12× XML Plist 1.0 (`114,099` bytes / `111.42` KiB)
- **#12–#15 — macOS `Info.plist` XML 1.0:** canonical Apple `<!DOCTYPE plist ...>`, nested
  `<dict>`/`<array>`, XML entities (`&amp;`, `&lt;`, `&gt;`), CDATA sections inside `<string>`,
  Unicode UTF-8 strings, exact dates, floats, empty containers `<dict/>`/`<array/>`, and Base64 blobs.
- **#16–#19 — `launchd.plist` XML 1.0:** daemon configs with `0x` hexadecimal `<integer>`
  values (`0xDEADBEEF`, `0x0123456789ABCDEF`), `<true/>`/`<false/>`, ISO-8601 UTC `<date>`
  (including epoch `2001-01-01T00:00:00Z`, pre-2001 `1981-05-16T11:32:06Z`, and `.5Z` fractional),
  and nested `KeepAlive` / `Entitlements` dictionaries.
- **#20–#23 — `MobileProvision` XML 1.0:** multi-line 68-column Base64 `<data>` certificate
  payloads covering all length classes mod 3 (`==`, `=`, unpadded) and empty `<data/>`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`DICT_SEED = 0x517cc1b727220a95`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `(len: u32_be, blob)` record in `fixture.bin`:
1. Auto-detect format (`is_bin = 1` if `blob` starts with `"bplist00"`, else `0`).
2. Fold `is_bin`, `len`, and `hash_value(root)`:
   - `Boolean(b)` → `mix(mix(FNV_OFFSET, 1), b ? 1 : 0)`
   - `Integer(n)` → if `n >= 0` (`u64`): `mix(mix(FNV_OFFSET, 3), u)`, else (`i64`): `mix(mix(FNV_OFFSET, 2), s as u64)`
   - `Real(f)` → `mix(mix(FNV_OFFSET, 4), canonical_f64_bits(f))`
   - `Date(cf_secs)` → `mix(mix(FNV_OFFSET, 5), cf_secs == 0.0 ? 0 : cf_secs.to_bits())`
   - `Data(bytes)` → `mix(fold_bytes(mix(FNV_OFFSET, 6), bytes), bytes.len)`
   - `String(utf8)` → `mix(fold_bytes(mix(FNV_OFFSET, 7), utf8), utf8.len)` (UTF-16BE streams UTF-8 bytes directly)
   - `Uid(u)` → `mix(mix(FNV_OFFSET, 8), u)`
   - `Array(items)` → order-sensitive fold starting from `mix(FNV_OFFSET, 9)`, folding each item hash, then `items.len`
   - `Dictionary(entries)` → **order-independent commutative fold**: for each `(k, v)`,
     `eh = mix(mix(FNV_OFFSET ^ DICT_SEED, hash_utf8_str(k)), hash_value(v))`, accumulate
     `sum = sum.wrapping_add(eh)` and `xor ^= eh`, then fold `(10, count, sum, xor)`
3. At EOF verify `total > 0` and fold `bin_count` (`12`), `xml_count` (`12`), `total` (`24`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0xc673834eb68790c9`
- Dec: `14299917615924482249`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `apple_plist`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `plist 1.11.1` (`default-features = false`):** drops `serde`; runtime dependencies
  are `base64 0.23.1`, `quick-xml 0.43.0` (`memchr`), `indexmap 2.14.0` (`equivalent`,
  `hashbrown`), and `time 0.3.47` (`parsing`/`formatting` only — no `local-offset` or clock
  calls). `plist::Date` operates strictly on `UNIX_EPOCH + Duration` without `SystemTime::now()`,
  and all fixture dates are `>= 1970-01-01T00:00:00Z` so `SystemTime` stays non-negative on
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
