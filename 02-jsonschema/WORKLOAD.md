# 02-jsonschema — Workload & Parity Contract

## What This Measures
Compiles a rich JSON Schema Draft 2020-12 once per `one_call` with format assertions enabled (`should_validate_formats(true)`), then parses and validates 500 JSON order documents (250 valid, 250 invalid across 12 distinct failure modes) using `is_valid`:
- `$defs` + `$ref` (`contact`, `lineItem`, `paymentCard`, `paymentPix`, `paymentWire`)
- Applicators: `allOf`, `anyOf`, `oneOf`, `not`, `const`, `enum`
- Format assertions: `uuid`, `date-time`, `email`, `ipv4`
- Regex `pattern` assertions on SKU, user handle, tags, coupon code, card last4, and IBAN
- Array constraints: `minItems`, `maxItems`, `uniqueItems`
- Object constraints: `required`, `dependentRequired`, `additionalProperties: false`

## Fixture Format (`fixture.bin`)
`<SCHEMA_JSON>\x00<DOC_0>\n<DOC_1>\n...<DOC_499>`
Generated deterministically by `gen_fixture.mjs` using xorshift32 (seed `0x5f3759df`).
Even indices (`0, 2, ..., 498`) are strictly valid; odd indices (`1, 3, ..., 499`) each violate one unambiguous Draft 2020-12 constraint (12 failure modes cycled).

## Checksum Formula (FNV-1a 64-bit)
- `h = FNV0`
- For each document `doc_idx = 0..500`:
  - `bit = if validator.is_valid(doc) { 1 } else { 0 }`
  - `h = mix(h, doc_idx)`
  - `h = mix(h, bit)`
- `h = mix(h, total_docs)`
- `h = mix(h, valid_count)`
- Guard against `REJECTED`: `if h == REJECTED { h ^ 1 } else { h }`

## Rust Crate & WASM32 Notes
- Uses upstream `02-jsonschema/_upstream/jsonschema/crates/jsonschema` (v0.68.0) with `default-features = false, features = ["idna"]` (disabling HTTP/TLS/file resolvers).
- Note: upstream workspace pins `ahash = "0.8.16"` (which uses `getrandom 0.4` for `ahash::RandomState::new()`). If `wasm32-unknown-unknown` fails due to `getrandom` backend configuration or adds JS host imports, `run-all.mjs` records `rust_wasm_unsupported_reason` automatically while Native Blood vs Rust and Blood WASM32 still run in full.
