# 64-pep440-pep508 Benchmark Workload (PEP 440 Versions & Specifiers + PEP 503 Normalization + PEP 508 Requirements & Environment Markers)

## Libraries Compared
- **Blood:** `pep440_pep508` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `Version.parse`, `Version.to_canonical`, `Ord.cmp`, `Vec.sort`, `VersionSpecifiers.parse`, `VersionSpecifiers.contains_with_prereleases(v, true)`, `Requirement.parse`, `Requirement.evaluate_markers` against `MarkerEnvironment.linux_x86_64_py312()` & `MarkerEnvironment.windows_x86_64_py312()`.
- **Rust:** `pep440_rs` `0.7.3` + `pep508_rs` `0.9.2` (`astral-sh` / `konstin`, `default-features = false`, crates.io) — `Version::from_str`, `Version::to_string`, `Ord::cmp`, `Vec::sort`, `VersionSpecifiers::from_str`, `VersionSpecifiers::contains`, `Requirement::<VerbatimUrl>::from_str`, `Requirement::evaluate_markers` against identical `MarkerEnvironmentBuilder` Linux/Windows Python 3.12 environments.
  - *Crate selection note:* `uv-pep508 0.0.110` unconditionally depends on `uv-fs` with `tokio`, which cannot compile to freestanding `wasm32-unknown-unknown` with 0 host imports. `pep440_rs 0.7.3` + `pep508_rs 0.9.2` (21M+ / 17.7M+ downloads, same Astral authors & algorithms) compile cleanly to both native x86_64 and freestanding `wasm32-unknown-unknown` with 0 host imports.

## Fixture (`fixture.bin`)
1 deterministic binary `"P458"` container (**51,139 bytes**, SHA-256 `0b99ff80405e04125833745970bc3955d4f9d586743a3c6aba3abf07903979aa`):
- **Header (16 bytes LE):** magic `"P458"`, `num_vers: u32 = 320`, `num_specs: u32 = 120`, `num_reqs: u32 = 460`.
- **Block 1 — 320 PEP 440 Versions:** epochs (`1!`, `2!`), `v`-prefixes, leading-zero normalization (`01.02.03`), 2–4 release segments, all pre-release synonyms (`a`/`alpha`/`b`/`beta`/`c`/`pre`/`preview`/`rc`), post-releases (`.post`, `-N`, `_rev`, `.r`), `.devN`, combinations (`a1.dev2`, `a2.post1.dev0`, `.post2.dev0`), and numeric/string local segments (`+abc.007`, `+ubuntu-24.04`, `+gpu.cu121`).
- **Block 2 — 120 PEP 440 `VersionSpecifiers`:** multi-clause comma-separated conjunctions exercising `>=`, `<=`, `>`, `<`, `==`, `!=`, `~=`, `== X.Y.*`, `!= X.Y.*`, and epoch bounds, evaluated across all 320 parsed versions (**38,400** `contains` evaluations, **4,553** total matches).
- **Block 3 — 460 PEP 508 `Requirement`s:** 420 versioned/unconstrained requirements + 40 direct URL (`@ https://...#sha256=...`) requirements across 50 packages with mixed-case/underscore/dot PEP 503 names, extras (`[security, tests]`), parenthesized specifiers, and diverse environment markers (`python_version`, `python_full_version`, `implementation_version`, `sys_platform`, `os_name`, `platform_machine`, `platform_system`, `platform_release`, `platform_python_implementation`, `implementation_name`, `extra ==`/`!=`, `in`/`not in`, inverted literals `"3.9" < python_version`, parenthesized `and`/`or`), evaluated across 2 fixed `MarkerEnvironment`s (`linux_x86_64_py312` & `windows_x86_64_py312`) × 2 extra sets (`[]` and `["dev", "security"]` — **1,840** marker evaluations, match counts `[316, 210, 382, 224]`).

## Parity & Bit-for-Bit Equivalence Notes
- **Pre-release matching:** `pep440_rs::VersionSpecifiers::contains(&v)` evaluates all clauses directly without implicit pre-release exclusion (`iter().all(|s| s.contains(v))`). Blood calls `VersionSpecifiers.contains_with_prereleases(v, true)`, which executes the exact same clause-conjunction predicate.
- **Version flags:** Blood `is_prerelease()` (`pre || dev`) corresponds to `pep440_rs::Version::any_prerelease()`.
- **Wildcard segment parity:** All 320 candidate versions have `>= 2` release segments and all `== X.Y.*` / `!= X.Y.*` / `~= X.Y.Z` specifiers compare prefixes of length `<= 2`, guaranteeing 100% agreement between `pep440_rs 0.7.3` `zip`-based matching and Blood zero-padded prefix matching.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Validate `"P458"` magic, non-zero counts, and exact byte length. Initialize `h = mix(mix(mix(FNV_OFFSET, num_vers), num_specs), num_reqs)`.
2. **Phase 1:** Parse all 320 versions; fold canonical string, `epoch`, and 4-bit flags `(any_pre | is_post<<1 | is_dev<<2 | is_local<<3)`. Compare every `(i, (i+1)%N)` and `(i, (i*7+13)%N)` pair via `Ord::cmp` (`0/1/2`) and fold.
3. **Phase 2:** Parse all 120 `VersionSpecifiers`; fold clause count, match count, and rolling hash of matching version indices across all 320 versions; fold `total_spec_matches`.
4. **Phase 3:** Parse all 460 PEP 508 `Requirement`s; fold normalized `name`, `extras`, `version_or_url` discriminant + spec count or verbatim URL, and the 4-bit marker evaluation mask across `(linux, [])`, `(win, [])`, `(linux, ["dev","security"])`, `(win, ["dev","security"])`.
5. Sort all 320 versions via PEP 440 `Ord`, verify monotonicity, and fold sorted `(epoch, flags, adjacent_cmp)` plus the 4 total marker evaluation counts.
   - Verified reference checksum on `fixture.bin` (Blood BIR VM & independent JS oracle): **`0xce3fbc0bda706bd1`** (`14861804054441389009`).

## WASM32 Compatibility
Both Blood `pep440_pep508` (`caps: []`, `0 unsafe`, 0 external deps) and Rust `pep440_rs 0.7.3` + `pep508_rs 0.9.2` (`default-features = false`, pure Rust without `tokio`/`fs`/`getrandom`) compile cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
