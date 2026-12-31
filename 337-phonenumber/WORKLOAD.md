# Workload `337-phonenumber` — International Phone Number Parsing, Validation & 4-Mode Formatting (`phonenumber`)

## What It Measures

End-to-end international CRM/telecom batch processing of **1,000 phone records** (800 parseable international/national/RFC 3966/vanity/extension/carrier numbers across 25+ countries + 200 malformed/unparseable & GHSA-crafted inputs) comparing pure Blood `phonenumber` (`caps: []`, `0 unsafe`, `0` external deps, 100% static precompiled 254-territory libphonenumber 9.0.33 metadata, zero-allocation `parse_fixed` + `is_valid_fixed` + `format_fixed_into`) against upstream Rust `phonenumber = "=0.3.10+9.0.33"` (`whisperfish/rust-phonenumber`, Apache-2.0, Google `libphonenumber 9.0.33` metadata).

### Fixture (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (Mulberry32 seed `0x33709033`, zero timestamps or `Math.random()`).

Binary layout:
- **Header (16 bytes):** magic `"PN37"`, `ok_count: u32 LE` (`800`), `err_count: u32 LE` (`200`), `reserved: u32 LE` (`0`).
- **Section 1 — 800 Parseable Records** (`country_iso: [u8; 2]` where `\0\0` = `None`, `text_len: u16 LE`, `text_bytes`):
  - E.164, national (parens/spaces/dashes/slashes), international, IDD (`011`, `00`), RFC 3966 `tel:` URIs (`;ext=`, `;phone-context=`), natural extensions (`ext.`, `x`), US vanity alpha-to-digit (`1-800-FLOWERS`), Italian fixed-line leading zeros (`+39 02 ...`), Brazilian domestic carrier selection codes (`012`/`015`/`021`/`031`), non-geographical `+800`, and parseable-but-invalid numbers (exercising both `is_valid() == true` and `is_valid() == false`).
  - Countries exercised: `US`, `CA`, `BR`, `GB`, `DE`, `FR`, `IT`, `JP`, `AU`, `NZ`, `ES`, `PT`, `MX`, `AR`, `IN`, `CN`, `SG`, `KR`, `NL`, `CH`, `SE`, `NO`, `PL`, `BE`, `IE`, `ZA`, `HK`, `TW`, and non-geo `+800`.
- **Section 2 — 200 Malformed / Unparseable Records** (`country_iso: [u8; 2]`, `text_len: u16 LE`, `text_bytes`):
  - Empty strings, emails, unknown country codes (`+999`, `+000`), missing default country hint, too-short, too-long (>17 digits), invalid punctuation, and GHSA-whhr-7f2w-qqj2 / GHSA-mjw4-jj88-v687 crafted RFC 3966 inputs.

### Per-Record Operations

For each parseable record (Section 1), both Blood and Rust execute the exact same sequence:
1. Resolve optional 2-byte ISO country hint (`\0\0` → `None`, else `CountryId`).
2. `parse(country, text)` — must succeed (`Ok`).
3. Fold `code.value()`, `code.source()` (`Plus=1, Idd=2, Number=3, Default=4`), `national.value()`, `national.zeros()`, optional `extension` bytes (with length tag), and `is_valid()` (`0` or `1`).
4. Format into ALL 4 modes (`Mode::E164`, `Mode::International`, `Mode::National`, `Mode::Rfc3966`) and fold exact formatted bytes (with length prefix) for each mode.

For each malformed record (Section 2), both Blood and Rust verify strict rejection (`Err`) and fold `(0xE1, text_len)`.

## Checksum Formula (Bit-Identical FNV-1a 64-bit)

- Constants: `FNV_PRIME = 0x0100_0000_01b3`, `FNV_OFFSET = 0xcbf2_9ce4_8422_2325`, `REJECTED = 0xdead_beef_dead_beef`.
- `mix(h, v) = (h ^ v).wrapping_mul(FNV_PRIME)`.
- `fold_len_bytes(h, b) = fold_bytes(mix(h, b.len()), b)`.
- Verify `pos == data.len()`, then fold `ok_count` and `err_count`.
- Outer loop (`run_kernel`): `h = (h * FNV_PRIME) ^ (payload ^ (seed as u64) ^ i)` for `i in 0..iters`.

## Notes on `wasm32-unknown-unknown` & Determinism

- Blood `phonenumber` (`caps: []`, `0 unsafe`, `0` external deps) compiles 100% freestanding to `wasm32-unknown-unknown` with **0 host imports**.
- Rust `phonenumber = "=0.3.10+9.0.33"` embeds pre-serialized `database.bin` via `include_bytes!` and depends only on pure-Rust crates (`regex`, `regex-cache`, `nom`, `postcard`, `once_cell`, `fnv`, `either`, `strum`, `serde`, `thiserror`), compiling freestanding on `wasm32-unknown-unknown` with **0 host imports**.
- All checksums are bit-identical across Blood Native, Rust Native, Blood WASM, and Rust WASM.
