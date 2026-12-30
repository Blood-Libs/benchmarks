# 23-jsonpath Benchmark Workload (RFC 9535 + RFC 9485 + RFC 6901 + RFC 6902 + RFC 7396)

## Libraries Compared
- **Blood:** `jsonpath` `v0.1.0` (`caps: []`, `0 unsafe`, official `regex` dep only) — `jsonpath.parse`, `jp.query_with_paths`, `jsonpath.Patch.parse`, `jsonpath.patch`, `jsonpath.merge_patch_in_place`, `jsonpath.resolve_pointer`.
- **Rust:** `serde_json_path` `0.7.2` + `json-patch` `5.0.0` + `serde_json` `1` — `JsonPath::parse`, `jp.query_located`, `json_patch::patch`, `json_patch::merge`, `serde_json::Value::pointer`.

## Fixture (`fixture.bin`)
4 `\0`-delimited UTF-8 sections:
1. ~40 KiB structured JSON catalog (120 books, 60 gadgets, 40 nested orders; strictly sorted object keys for deterministic RFC 9535 `..` traversal order; exact quarter-unit decimals).
2. 12 RFC 9535 JSONPath queries exercising wildcards, filters (`<`, `>=`, `&&`, `||`, `==`), descendant `..`, positive & negative slices with step, multi-selector unions, `count()`, `length()`, and `search()` I-Regexp (RFC 9485).
3. 16-operation RFC 6902 JSON Patch (`test`, `replace`, `add`, `copy`, `move`, `remove`).
4. RFC 7396 JSON Merge Patch with nested updates and `null` deletion.

## Parity Checksum (FNV-1a 64-bit)
- Parses the JSON document, compiles and executes all 12 queries with canonical RFC 9535 §2.7 `NormalizedPath` strings + matched values folded into FNV-1a (`0x0100_0000_01b3`).
- Applies the 16-op RFC 6902 JSON Patch and resolves 5 RFC 6901 JSON Pointers, folding resulting values.
- Applies the RFC 7396 JSON Merge Patch and resolves 4 JSON Pointers (including verifying deleted `null` member returns absent).
