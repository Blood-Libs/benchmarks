# 42-json5 Benchmark Workload (JSON5 1.0 Parse + Sorted Canonical AST Fold)

## Libraries Compared
- **Blood:** `json5` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `json5.parse` into `json5.Value`, canonical AST walk with lexicographically sorted object keys.
- **Rust:** `json5` `1.3.9` (`callum-oakley/json5-rs`) + `serde_json` `1` — `json5::from_str::<serde_json::Value>`, canonical AST walk over `serde_json::Value` (`BTreeMap`-ordered keys).

## Fixture (`fixture.bin`)
32 realistic JSON5 1.0 documents separated by `\0` (~48 KiB total), alternating between cluster service configs and multi-stage pipeline manifests. Covers `//` and `/* ... */` comments, trailing commas, unquoted identifier keys, single- and double-quoted keys/strings, `\n`/`\t`/`\"`/`\\`/`\xNN`/`\uNNNN` escapes, backslash multi-line string continuations, hexadecimal integers (`0x...`, `0X...`, `-0x...`), explicit `+` signs, leading/trailing decimal floats (`.5`, `5.`, `-.75`), scientific notation with exact dyadic values, booleans, `null`, and deeply nested arrays/objects. All numbers are finite (no `Infinity`/`NaN`) for direct `serde_json::Value` compatibility.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `\0`-delimited JSON5 document:
1. Parse into dynamic `Value` (`json5.parse` / `json5::from_str::<serde_json::Value>`).
2. Recursively fold the AST into a per-document FNV-1a digest `doc_h` with identical normalized type tags across Blood and Rust:
   - Tag `1`: `null`.
   - Tag `2`: `bool` (`0`/`1`).
   - Tag `3`: exact 64-bit integer normalized as two's-complement `u64` (`i64` / `u64`).
   - Tag `4`: finite float quantized as `round(fv * 1024.0)` (`i64` bits).
   - Tag `5`: string (`len` + UTF-8 bytes).
   - Tag `6`: array (`len` + folded elements in order).
   - Tag `7`: object (`len` + `(key, value)` pairs sorted in strict lexicographical UTF-8 key order — native `BTreeMap` order in Rust `serde_json::Map`, explicit sorted-index traversal in Blood).
3. Mix `doc_h` into the running stream hash, and finally mix `doc_count`.

## WASM32 Compatibility
Both Blood `json5` (`caps: []`, `0 unsafe`, 0 deps) and Rust `json5` (`serde` + `ucd-trie`) + `serde_json` compile cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
