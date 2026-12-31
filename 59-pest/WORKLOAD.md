# 59-pest Benchmark Workload (Dynamic PEG Grammar Compile + RFC 8259 JSON VM Parsing + Pre-order Pair Tree Fold)

## Libraries Compared
- **Blood:** `pest` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `pest.Grammar.compile(grammar_src)` (`.pest` meta-parser, semantic validator, IR optimizer with integer `RuleId` dispatch and `[u64; 2]` `AsciiSet` bitsets) + `grammar.parse("json", doc)` (stack-aware PEG VM + flat-arena `ParseTree`).
- **Rust:** `pest` `2.9.7` (`default-features = false, features = ["std"]`) + `pest_meta` `2.9.7` + `pest_vm` `2.9.7` (`pest-parser/pest`, paths `../../../59-pest/_upstream/pest/{pest,meta,vm}`) — `pest_meta::parser::parse(Rule::grammar_rules, grammar_src)` + `validator::validate_pairs` + `parser::consume_rules` + `optimizer::optimize` + `pest_vm::Vm::new(rules).parse("json", doc)`.

Both implementations execute a **100% apples-to-apples dynamic PEG VM compiled at runtime from the exact same `.pest` grammar source** (no proc-macro codegen on either side).

## Fixture (`fixture.bin`)
1 deterministic NUL-delimited (`0x00`) UTF-8 container (**57,414 bytes**, SHA-256 `ae16827af0c3451567882da0d452907cbab106b17880287083f66de64093df42`):
```text
[grammar_src]\x00[doc_1]\x00[doc_2]\x00...\x00[doc_20]
```

- **`grammar_src` (795 bytes):** Complete **RFC 8259 JSON** `.pest` grammar exercising all core Pest modifiers and combinators:
  - Implicit silent `WHITESPACE = _{ " " | "\t" | "\r" | "\n" }`
  - Silent entry rule `json = _{ SOI ~ value ~ EOI }` (emits `[value(...), EOI(len..len)]`)
  - Normal structural rules `object`, `pair`, `array`, `value`, `boolean`, `null`
  - Compound-atomic string rule `string = ${ "\"" ~ inner ~ "\"" }` emitting inner `inner = @{ char* }` spans while suppressing `char` tokens and implicit whitespace inside strings
  - `char` with negative lookahead `!("\"" | "\\" | '\u{0000}'..'\u{001F}') ~ ANY`, all single-character JSON escapes (`\"`, `\\`, `\/`, `\b`, `\f`, `\n`, `\r`, `\t`), and bounded repetition `ASCII_HEX_DIGIT{4}` for `\uXXXX`
  - Atomic `number = @{ "-"? ~ ("0" | ASCII_NONZERO_DIGIT ~ ASCII_DIGIT*) ~ ("." ~ ASCII_DIGIT+)? ~ (^"e" ~ ("+" | "-")? ~ ASCII_DIGIT+)? }` with case-insensitive `^"e"`
- **20 varied JSON documents (2,454–3,235 bytes each, 13,698 total `Pair`s):**
  - Nested telemetry objects (up to 4 levels deep), empty objects `{}`, top-level array roots, nested matrices, and empty arrays `[]`
  - All JSON number forms: `0`, `-0`, positive/negative ints, decimals, scientific notation (`e+`, `E-`, `e`, `E0`)
  - Strings with empty content `""`, multi-byte UTF-8 accents (`"São Paulo"`, `"Florianópolis"`, `"latência"`, `"produção"`), and all RFC 8259 escape sequences (`\n`, `\r`, `\t`, `\"`, `\\`, `\/`, `\b`, `\f`, `\u0041`, `\u00e9`, `\u00B5`, `\u20AC`)
  - Booleans (`true`, `false`), `null`, and mixed whitespace styles (2-space indent, tabs, CRLF `\r\n`, compact single-line, leading/trailing whitespace)

## Parity & Determinism Guarantees
- **100% bit-for-bit structural parity:** For any valid `.pest` grammar and UTF-8 input, the exact pre-order sequence of `(rule_name, span.start, span.end)` byte spans produced by `ParseTree` (Blood) and `Pairs::flatten()` (Rust `pest_vm`) is uniquely determined by PEG semantics:
  - `json = _{ SOI ~ value ~ EOI }` emits `value` (and all its nested pairs) followed by `EOI` at `(doc.len(), doc.len())`.
  - `string = ${ "\"" ~ inner ~ "\"" }` emits `string` and `inner` (with zero-length `inner(p+1..p+1)` for `""`), while `inner = @{ char* }` suppresses `char` tokens in both VMs.
  - All span coordinates are UTF-8 byte offsets in both Blood (`pair.start`, `pair.end`) and Rust (`span.start()`, `span.end()`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Split `data` on `0x00` bytes; reject empty input, empty segments, trailing `0x00`, fewer than 2 segments, or invalid UTF-8.
2. Compile `grammar_src` (segment 0) once (`pest.Grammar.compile` in Blood vs `pest_meta::parser::parse` + `validator::validate_pairs` + `parser::consume_rules` + `optimizer::optimize` + `pest_vm::Vm::new` in Rust).
3. Initialize `h = mix(FNV_OFFSET, num_docs)` and `total_pairs = 0`.
4. For each of the 20 JSON documents (`segments[1..]`), parse starting from rule `"json"` and traverse every `Pair` in depth-first pre-order:
   - `h = fold_str(h, rule_name)` (`mix(h, rule_name.len())` + UTF-8 bytes)
   - `h = mix(h, span.start)`
   - `h = mix(h, span.end)`
   - Reject if `doc_pairs == 0`, then fold `h = mix(h, doc_pairs)` and add `doc_pairs` to `total_pairs`.
5. Return `mix(h, total_pairs)`.
   - Verified reference checksum on `fixture.bin` (Blood VM & independent UTF-8 PEG JS oracle, `13,698` pairs): **`0xde2fdb2d6a176d3e`** (`16010256188425334078`).

## WASM32 Compatibility
- **Blood:** `pest` (`caps: []`, `0 unsafe`, 0 external deps) compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust:** `pest 2.9.7` (`std` feature), `pest_meta 2.9.7`, and `pest_vm 2.9.7` are pure Rust on `wasm32-unknown-unknown` (`pest_stack_guard` only builds `stacker`/`psm` on the 6 default native targets and becomes a clean no-op returning `None` on `wasm32`; `std::collections::HashMap` uses deterministic fallback hashing on `wasm32` without `getrandom`), compiling to freestanding `wasm32-unknown-unknown` with **0 host imports**.
