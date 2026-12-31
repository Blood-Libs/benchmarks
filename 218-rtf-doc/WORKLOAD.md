# 218-rtf-doc Benchmark Workload (Microsoft RTF 1.9.1 Lexing, Header Tables & Style-Block Document Parsing)

## Libraries Compared
- **Blood:** `rtf_doc` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  single-pass zero-allocation streaming parser `rtf_doc.RtfDocStream` backed by the
  16-byte `@derive(Copy)` SIMD-accelerated lexer `rtf_doc.RtfTokenIter`
  (`std.bytes.find_stop_nibble` + `std.bytes.find_byte3`), fixed 64-entry graphic-state stack
  (`Painter` + `Paragraph`), streaming `\fonttbl`/`\colortbl` decoders, and associative FNV-1a
  streaming `StyleBlock` coalescing — **0 heap allocations** across the entire `one_call` over
  all 16 documents in the 221.17 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)`
  in the Blood BIR VM).
- **Rust:** `rtf-parser` `0.5.0` (`d0rianb/rtf-parser`, MIT, 435K+ downloads,
  `default-features = false` disabling optional `jsbindings` -> `wasm-bindgen` / `tsify`) —
  `rtf_parser::RtfDocument::try_from(text)` traversing `doc.header.character_set`,
  `doc.header.code_page`, `doc.header.font_table`, `doc.header.color_table`, and every
  coalesced `StyleBlock` (`block.painter`, `block.paragraph`, `block.text`) in `doc.body`.

## Fixture (`fixture.bin`)
Deterministic length-prefixed (`u32 LE`) stream of **16 rich realistic RTF 1.9 documents**
(**226,478 bytes / 221.17 KiB**, SHA-256
`370342e2acc993e7cbfeb1b068a610342e252560e8081edfdad61cb8e8c87433`, verified 2× identical via
`gen_fixture.mjs` using a deterministic Mulberry32 PRNG):

- **4 Technical Architecture Reports**, **4 Master Services Agreements (Legal Contracts)**,
  **4 Commercial Invoices**, and **4 Research Papers** (~13–16 KiB per document).
- **Header tables in every document:** `\ansi\ansicpg1252\deff0\uc0`, `\fonttbl` with **6 fonts**
  (`Georgia`, `Helvetica`, `Courier New`, `Inter`, `Times New Roman`, `JetBrains Mono` across
  `\froman`/`\fswiss`/`\fmodern`), `\colortbl` with leading auto `;` + **8 RGB colors**, plus
  ignorable destinations `{\*\generator ...}` and `{\*\expandedcolortbl ...}`.
- **Rich formatted body:** **5,680 coalesced `StyleBlock`s** totaling **130,623 UTF-8 text bytes**,
  exercising nested `{...}` groups, `\b`/`\b0`, `\i`/`\i0`, `\ul`/`\ulnone`, `\strike`/`\strike0`,
  `\super`/`\super0`, `\sub`/`\sub0`, `\scaps`, `\fN`, `\fsN`, `\cfN`, `\plain`, `\pard`,
  `\ql`/`\qc`/`\qr`/`\qj`, `\sb`/`\sa`/`\sl`, `\li`/`\ri`/`\fi`, `\pardeftab`, `\par`, `\line`,
  `\tab`, `\\`/`\{`/`\}`, typography controls (`\emdash`, `\endash`, `\bullet`, `\lquote`,
  `\rquote`, `\ldblquote`, `\rdblquote`), hex escapes `\'hh` (Latin accents `é`, `ç`, `ã`, `á`,
  `í`, `ó`, `ú`, `ê`, `à`, `ü`), and Unicode `\uN` (`€`, `☃`, `啊`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.
Tags: `TAG_DOC = 0x10`, `TAG_FONT = 0x21`, `TAG_COLOR = 0x22`, `TAG_BLOCK = 0x31`.

1. Read repeating `u32 LE` length-prefixed UTF-8 RTF documents until exact EOF (`doc_count > 0`).
2. For each document:
   - Fold `font_table` (`(id, font_family, name)`) and non-auto `color_table` (`(id, r, g, b)`)
     commutatively via `(count, wrapping_sum, xor)` of mixed entry hashes (matching Rust
     `HashMap` randomized iteration order).
   - Fold every coalesced `StyleBlock` in document order:
     `TAG_BLOCK -> painter (font_ref, font_size, color_ref, 7 style flags) -> paragraph (alignment, spacing.before/after/between_line, tab_width) -> text UTF-8 bytes -> text.len()`.
     (Note: `rtf-parser 0.5.0` lexes `\li`/`\ri`/`\fi` control words in `tokens.rs` but drops them
     in `parser.rs`, leaving `Paragraph.indent` always `0`; both benchmark kernels fold the
     common populated paragraph fields, while Blood `rtf_doc` still parses and exposes full
     `indent.{left, right, first_line}` to callers.)
     Because FNV-1a byte folding is associative over concatenation, Blood streams adjacent text
     chunks directly into `h_body` and mixes `text.len()` on block close with **0 heap allocations**.
   - Combine per-document hash:
     `hd = mix(FNV_OFFSET, TAG_DOC) -> charset -> code_page -> font_table -> color_table -> h_body -> block_count -> total_text_bytes`.
   - Fold `hd` into `h_all`.
3. Final combine:
   `h = mix(mix(mix(h_all, doc_count), all_blocks), all_bytes)` (flip bit 0 if `h == REJECTED`).

Independent literal `rtf-parser 0.5.0` JS oracle and full-fixture Blood BIR VM
(`@budget(max_heap_allocs: 0)`) verified checksum (`one_call(fixture.bin)`):
- Hex: `0x560ba095f4df9da2`
- Dec: `6200225877924486562`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `rtf_doc`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `rtf-parser 0.5.0` (`default-features = false`):** Disabling default feature
  `jsbindings` drops `wasm-bindgen` and `tsify`, leaving only `serde` (`derive`).
  `RtfDocument::try_from(&str)` performs zero OS/FS/clock/network calls (dead `fs::File`
  helpers are stripped by `lto = "fat"`), and `HashMap` falls back to pure-Rust seeding on
  `wasm32-unknown-unknown` -> compiles freestanding with **0 host imports**.
