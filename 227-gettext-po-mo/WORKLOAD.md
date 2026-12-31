# 227-gettext-po-mo Benchmark Workload (GNU gettext `.po` & Binary `.mo` Dual-Format Parsing)

## Libraries Compared
- **Blood:** `gettext_po_mo` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation SIMD-accelerated streaming `.po` parser (`gettext_po_mo.PoStream` +
  `gettext_po_mo.PoUnescapeIter`, 40-byte `@derive(Copy)`) paired with the zero-copy
  binary `.mo` reader (`gettext_po_mo.MoView` + 24-byte `MoEntryView`, validating magic,
  revision, table offsets, hash table bounds, and trailing NUL terminators) — **0 heap
  allocations** across the entire `one_call` over the full 313.74 KiB `fixture.bin`
  (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `rspolib` `0.2.0` (`mondeja/rspolib`, MIT, **2.89M+ downloads** on crates.io) —
  in-memory `rspolib::pofile(po_bytes.to_vec())` and `rspolib::mofile(mo_bytes.to_vec())`
  traversing `.po` metadata, every `POEntry` (`obsolete`, `msgctxt`, `msgid`,
  `msgid_plural`, `msgstr`/`msgstr_plural`, `flags`, `occurrences`), `.mo` metadata, and
  every `MOEntry` (`msgctxt`, `msgid`, `msgid_plural`, `msgstr`/`msgstr_plural`).

## Fixture (`fixture.bin`)
Deterministic length-prefixed dual-catalog binary payload (**321,265 bytes / 313.74 KiB**,
SHA-256 `d98515d8f669d478003b626752702bdbedc0f64e1dd7c9cd1a229a7cc6dbe364`, verified 2×
byte-identical via `gen_fixture.mjs` using a deterministic Mulberry32 PRNG):

Framing: `[u32 LE po_len][po_bytes][u32 LE mo_len][mo_bytes]`

1. **`.po` catalog (`199,895 bytes`, `6,400` lines, `11` metadata headers, `820` message entries):**
   - Leading file header comments and `msgid ""` metadata with 11 standard GNU gettext
     headers (including 3-form Slavic `Plural-Forms`).
   - Rich realistic UI/CLI/system catalog exercising translator comments (`# `), extracted
     comments (`#. `), single and multi-file occurrences (`#: src/...:line`), flags
     (`#, fuzzy`, `c-format`, `no-wrap`), previous msgid (`#| msgid "..."`), `msgctxt`,
     plurals (`msgid_plural` + `msgstr[0..2]`), multiline concatenated strings, C escapes
     (`\n`, `\t`, `\"`, `\\`), UTF-8 multibyte text (`é`, `ç`, `ã`, `ê`, `—`, `…`, `€`, `•`),
     and `42` obsolete (`#~ `) entries.
2. **`.mo` binary catalog (`121,362 bytes`, Little-Endian `0x950412de`, revision `0.0`, `738` table entries = `1` metadata + `737` translated entries):**
   - Compiled from all active, non-fuzzy, non-obsolete translated entries of the `.po`
     catalog (`246` with `msgctxt\x04`, `185` plurals with `\x00`, `61` with both),
     lexicographically sorted by unsigned original key bytes, with an embedded prime-sized
     GNU gettext PJW hash table and strict trailing NUL terminators on every string.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.
Tags: `TAG_PO = 0x10`, `TAG_META = 0x11`, `TAG_PO_ENTRY = 0x12`, `TAG_OCC = 0x13`,
`TAG_FLAG = 0x14`, `TAG_PLURAL = 0x15`, `TAG_MO = 0x20`, `TAG_MO_ENTRY = 0x22`.

1. **`.po` section:**
   - Metadata headers (`msgid ""`) folded commutatively via `(cnt, wrapping_sum, xor)` of
     mixed per-pair hashes (`HashMap` order-independent).
   - Every message entry in document order folds: `obsolete`, `msgctxt` (`has`, hash, len),
     `msgid` (hash, len), `msgid_plural` (`has`, hash, len), singular `msgstr` or indexed
     `msgstr_plural[0..N]` (`TAG_PLURAL`, `k`, per-form FNV hash, len), `flags` (`TAG_FLAG`,
     bytes, len), and `occurrences` (`TAG_OCC`, file bytes/len, line bytes/len).
2. **`.mo` section:**
   - Metadata headers (entry 0 with `msgid == ""`) folded commutatively via
     `(cnt, wrapping_sum, xor)`.
   - Every message entry in `.mo` table order folds: `msgctxt` (`has`, hash, len), `msgid`
     (hash, len), `msgid_plural` (`has`, hash, len), and singular `msgstr` or indexed
     `msgstr_plural[0..N]`.
   - **Upstream parity note (`rspolib 0.2.0` `src/moparser.rs:54`):** `rspolib 0.2.0` swaps
     `(msgctxt, msgid)` when splitting `<msgctxt>\x04<msgid>` in `.mo` entries (`entry.msgid`
     holds `msgctxt` and `entry.msgctxt` holds `Some(msgid)`). The Rust kernel recovers the
     true GNU gettext `(msgctxt, msgid)` pair from `(&e.msgid, real_id)` when `e.msgctxt` is
     `Some(real_id)` so both kernels hash the exact same fields.
3. **Final combine:**
   - `h = mix(mix(FNV_OFFSET, h_po_sec), h_mo_sec)` (flip bit 0 if `h == REJECTED`).

Independent JS oracle and full-fixture Blood BIR VM (`@budget(max_heap_allocs: 0)` over all
321,265 bytes) verified checksum (`one_call(fixture.bin)`):
- Hex: `0xc926299dbd0a9467`
- Dec: `14494318208196711527`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `gettext_po_mo`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `rspolib 0.2.0`:** Pure-Rust dependencies (`natord`, `snafu`, `unicode-linebreak`,
  `unicode-width`). Passing `Vec<u8>` to `pofile()` and `mofile()` populates
  `FileOptions.byte_content = Some(vec)`, routing exclusively through in-memory
  `BufReader<&[u8]>` and `Cursor<Vec<u8>>` without invoking `Path::is_file()` or
  `File::open()`. On `wasm32-unknown-unknown`, `std::fs` stubs require 0 host imports and
  dead filesystem branches are stripped by `lto = "fat"` -> compiles freestanding with
  **0 host imports**.
