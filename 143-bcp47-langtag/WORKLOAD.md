# 143-bcp47-langtag Benchmark Workload (RFC 5646 Language Tag Parse & Normalize + UTS #35 LanguageIdentifier Parse & Format)

## Libraries Compared
- **Blood:** `bcp47_langtag` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `bcp47_langtag.LanguageTagView.parse` + `normalize_case_to_slice` (RFC 5646)
  and `bcp47_langtag.LanguageIdentifier.parse` + `write_to_slice` (UTS #35) writing into a
  stack-resident `[u8; 256]` buffer (**0 heap allocations** across all 5,000 tags in `one_call`,
  verified by `@budget(max_heap_allocs: 0)`).
- **Rust:**
  - `oxilangtag` `0.1.6` (`oxigraph/oxilangtag`, `default-features = false`, `#![no_std]` + `alloc`,
    4.4M+ downloads) — `LanguageTag::parse_and_normalize` + component accessors for Block A (RFC 5646).
  - `unic-langid` `0.9.6` (`zbraniecki/unic-locale`, `default-features = false`, 40.3M+ downloads) —
    `LanguageIdentifier::from_bytes` + subtag accessors + `to_string()` for Block B (UTS #35).

## Fixture (`fixture.bin`)
Deterministic length-prefixed binary stream (**144,345 bytes**, SHA-256
`c31776b3145cbcbe264574afb91cec9bb18007ae8050ce3f2abafdee7242bf12`) with a 12-byte header
(`"BCP4"` + `u32 BE count_a = 2500` + `u32 BE count_b = 2500`) followed by 5,000 `u16 BE`-framed
ASCII tag records:
- **Block A (`2,500` RFC 5646 tags, `74,619` raw bytes):**
  - `2,125` valid tags (85%) with randomized casing across primary languages (`2..=3` & `5..=8`
    letters), extlangs (`zh-cmn`, `zh-yue`, `ar-afb`, `ms-zsm`, `xr-lxs`), ISO 15924 scripts,
    ISO 3166-1 & UN M.49 regions (`419`, `005`, `001`), 1–3 distinct variants, `-u-` Unicode
    extensions, `-t-` Transformed extensions, multi-singleton extensions, attached & standalone
    private-use (`x-...`), and all 26 official RFC 5646 grandfathered tags.
  - `375` invalid tags (15%) rejected identically by both `oxilangtag 0.1.6` and `bcp47_langtag`
    (empty tags, empty subtags `--`/leading/trailing `-`, >8-byte subtags, >3 extlangs, script
    after region, empty extension/private-use, non-alphanumeric chars, underscores).
- **Block B (`2,500` UTS #35 `LanguageIdentifier`s, `59,714` raw bytes):**
  - `2,125` valid locale IDs (85%) mixing `-` and `_` separators, randomized casing, `und`,
    ISO/UN M.49 regions, and 1–4 unsorted/duplicate variants exercising deduplication and
    lexicographical sorting.
  - `375` invalid IDs (15%) rejected identically by both `unic-langid 0.9.6` and `bcp47_langtag`
    (empty/1-char/4-char/9-char languages, empty subtags, bad regions, extensions, grandfathered/private-use
    prefixes, short/invalid variants).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Validate `"BCP4"` magic header and read `count_a`, `count_b`.
2. **Block A (`2,500` RFC 5646 tags):** parse and RFC 5646 §2.1.1 case-normalize each tag.
   - Valid: mix `1`, `normalized.len()` + bytes, `primary_language.len()` + bytes, then presence
     flag (`1`/`0`) + bytes for `script`, `region`, `variant`, `extension`, and `private_use`.
   - Invalid: mix `0`, `raw.len()`.
3. **Block B (`2,500` UTS #35 `LanguageIdentifier`s):** parse, sort/deduplicate variants, and format
   canonically (`-` separator).
   - Valid: mix `1`, `language.len()` + bytes, presence + bytes for `script` and `region`,
     `variants.len()` + each sorted variant's `len` + bytes, and canonical `formatted.len()` + bytes.
   - Invalid: mix `0`, `raw.len()`.
4. Verify exact stream consumption (`pos == data.len()`) and fold `valid_a`, `invalid_a`,
   `valid_b`, `invalid_b`.

Independent JS oracle & BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x02f3c1a0b568ec82`
- Dec: `212726503399025794`

## WASM32 Compatibility
Both Blood `bcp47_langtag` (`caps: []`, `0 unsafe`) and Rust `oxilangtag 0.1.6` + `unic-langid 0.9.6`
(`default-features = false`, zero OS/I/O/time/entropy dependencies) target freestanding
`wasm32-unknown-unknown` with **0 host imports**.
