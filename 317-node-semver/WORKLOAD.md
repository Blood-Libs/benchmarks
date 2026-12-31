# 317-node-semver Benchmark Workload (npm / Node.js SemVer 2.0 & Range Parsing, Satisfaction Matrix, Set Algebra & Resolution)

## Libraries Compared
- **Blood:** `node_semver` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `Version.parse_bytes`, `Version.is_prerelease`, `Version.to_string`, `Ord.cmp`, `Vec.sort`, `Range.parse_bytes`, `Range.to_string`, `Range.min_version`, `Range.satisfies`, `Range.allows_any`, `Range.allows_all`, `Range.intersect`, `Range.difference`.
- **Rust:** `node-semver` `=2.2.0` (`default-features = false`, crates.io, pure Rust) — `Version::parse`, `Version::is_prerelease`, `Version::to_string`, `Ord::cmp`, `Vec::sort`, `Range::parse`, `Range::to_string`, `Range::min_version`, `Range::satisfies`, `Range::allows_any`, `Range::allows_all`, `Range::intersect`, `Range::difference`.

## Fixture (`fixture.bin`)
1 deterministic binary `"NSVR"` container (**8,411 bytes**, SHA-256 `6236dc5d7ee2d320c595db676b3c3a8043b4c7612050f6cac02f07f13205eb92`):
- **Header (12 bytes LE):** magic `"NSVR"`, `num_ranges: u32 = 400`, `num_vers: u32 = 200`.
- **Block 1 — 200 npm Versions (`188` valid, `12` invalid):** plain releases across `0.0.0`–`19.x.x`, SemVer 2.0.0 pre-release chains (`-alpha`, `-alpha.1`, `-beta.2`, `-beta.11`, `-rc.4`, `-rc.2-migration`, `-0`), build metadata (`+build.1`, `+sha.deadbeef`), loose npm forms (`v1.2.3`, `V2.0.0`, `v 1.5.0`, `01.02.03`, `1.2.3beta`), and 12 invalid versions (empty, incomplete, trailing space, 4-segment, >`MAX_SAFE_INTEGER`, >`MAX_LENGTH=256`).
- **Block 2 — 400 npm `package.json` Ranges (`380` valid, `20` invalid):** caret (`^1.2.3`, `^0.2.3`, `^0.0.3`, `^0.0.0`, `^0`, `^1.2.3-beta.4`), tilde (`~1.2.3`, `~1.2`, `~1`, `~>3.2.1`, `~1.2.3beta`), hyphen (`1.0.0 - 2.0.0`, `1.2 - 3.4`, `1.0.0-alpha - 2.0.0-beta`, loose ` - 10`), X-ranges (`*`, `x`, `1.x`, `1.2.*`, `2.*.*`), primitives (`>=`, `>`, `<=`, `<`, `=`, whitespace/tabs), space-separated conjunctions, 2- and 3-branch `||` unions, loose garbage tokens (`1.2.3 foo`, `~1.y 1.2.3`), and 20 invalid ranges (`""`, `"foo"`, inverted `"2.0.0 - 1.0.0"`, `"workspace:*"`, `"1.2.3.4"`, etc.).

## Parity & Bit-for-Bit Equivalence Notes
- `gen_fixture.mjs` embeds an independent dual-mode JS oracle modeling both verbatim Rust `node-semver 2.2.0` (`Bound::cmp` and `Range::min_version` from `_upstream/node-semver-2.2.0/src/range.rs`) and Blood `node_semver` (`v0.1.0`), verifying 100% bit-identical results across every single operation in all 5 phases.
- None of the 3,040 range algebra pairs in `fixture.bin` trigger the upstream `node-semver 2.2.0` `Bound::cmp` asymmetry (`<=v` vs `<v` or `<v` vs `>v` at identical `v`), guaranteeing bit-identical checksums across all 4 targets (Blood Native, Rust Native, Blood WASM32, Rust WASM32).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Validate `"NSVR"` magic, non-zero counts, and exact byte length. Initialize `h = mix(mix(FNV_OFFSET, num_ranges), num_vers)`.
2. **Phase 1 — Versions:** Parse all 200 versions; fold valid/invalid tag (`1`/`0`), `(major, minor, patch, is_prerelease, to_string)` for valid versions; run adjacent `(i, (i+1)%V)` and strided `(i, (i*7+13)%V)` `Ord::cmp` checks and fold (`0`/`1`/`2`).
3. **Phase 2 — Ranges & `min_version`:** Parse all 400 ranges; fold valid/invalid tag, normalized `to_string`, and `min_version()` (`1` + `(major, minor, patch, to_string)` or `0`).
4. **Phase 3 — `satisfies` Matrix & `max_satisfying`:** Evaluate all `380 × 188 = 71,440` `Range::satisfies(&Version)` pairs (`4,960` matches), folding match count, rolling matching-index hash, highest satisfying version (`major, minor, patch, to_string`), and `total_sat`.
5. **Phase 4 — Range Set Algebra:** Across `380 × 8 = 3,040` deterministic pairs `rj = (ri * 13 + k * 37 + 1) % R`, evaluate `allows_any` (`665` hits), `allows_all` (`315` hits), `intersect` (`665` hits, folding `to_string` + probe `satisfies`), and for `k == 0` (`380` pairs) `difference` (`347` hits, folding `to_string`); fold all 4 hit totals.
6. **Phase 5 — Sort & Monotonicity:** Sort all 188 valid versions via SemVer 2.0.0 `Ord`, verify monotonicity, and fold `(major, minor, patch, is_prerelease, adjacent_cmp)`.
   - Verified reference checksum on `fixture.bin` (dual JS oracle + Blood BIR VM): **`0x1e0a261720e74be5`** (`2164584451683077093`).

## WASM32 Compatibility
Both Blood `node_semver` (`caps: []`, `0 unsafe`, 0 external deps) and Rust `node-semver =2.2.0` (`default-features = false`, transitive deps `bytecount`, `miette`, `nom`, `serde`, `thiserror` — pure Rust with zero OS/IO/RNG/JS host dependencies) compile cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
