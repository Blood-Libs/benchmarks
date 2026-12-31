# 61-purl-cpe Benchmark Workload (PURL 1.0 / ECMA-427 + NIST CPE 2.3 Naming & Matching)

## Libraries Compared
- **Blood:** `purl_cpe` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `purl_cpe.Purl.parse` + `Purl.to_canonical` (ECMA-427 / PURL 1.0 with 256-byte LUTs and all 45 registered types) + `purl_cpe.Cpe.parse_fs` + `Cpe.to_fs` / `Cpe.to_uri` / `Cpe.to_wfn` (NIST IR 7695) + `purl_cpe.cpe_compare` (zero-allocation NIST IR 7696 set-theoretic matching).
- **Rust:** `packageurl` `0.7.1` (`MIT`, `scm-rs/packageurl.rs`, `default-features = false`, runtime deps: `percent-encoding 2`, `thiserror 2`) + `cpe-nistir` `0.1.0` (`MIT`, `Rootweave/cpe-nistir-rs`, `default-features = false`, `#![forbid(unsafe_code)]`, 0 runtime deps) — `PackageUrl::from_str` + `.to_string()` + `Wfn::from_fs` + `.to_fs()` / `.to_uri()` / `.to_string()` + `compare_wfns`.
  - *Crate selection note:* `packageurl 0.7.1` (by Martin Larralde `althonos` & Jens Reimann `ctron`, 870k+ downloads, `MIT`) is the canonical pure-Rust PURL crate (`edition = "2024"`, `rust-version = "1.87.0"`). For CPE 2.3, `cpe 0.1.5` (`KenDJohnson/cpe-rs`, `MIT OR Apache-2.0`) lacks Formatted String (`cpe:2.3:`) parsing and NIST IR 7696 matching, emits non-spec URI strings (`*`/`?` for `ANY`/`NA`), and contains a debug `eprintln!` inside `Wfn::parse`. `cpe-nistir 0.1.0` (`MIT`, 0 deps, freestanding WASM32) implements both NIST IR 7695 (FS/URI/WFN bidirectional conversion) and NIST IR 7696 (name matching) cleanly.

## Fixture (`fixture.bin`)
1 deterministic binary `"PCPE"` container (**37,040 bytes**, SHA-256 `0e472c79bb5c7a4114209fff0a0b6352a24cb178f0c7c1b8906c6d6b4db08907`):
- **Header (16 bytes LE):** magic `"PCPE"`, `num_purls: u32 = 330`, `num_cpes: u32 = 260`, `num_pairs: u32 = 240`.
- **Block 1 — 330 Package URLs (21,601 canonical UTF-8 bytes):** across 20 ecosystems (`cargo`, `npm`, `pypi`, `maven`, `github`, `golang`, `deb`, `rpm`, `oci`, `docker`, `composer`, `gem`, `nuget`, `huggingface`, `swift`, `apk`, `hex`, `bitbucket`, `mlflow`, `generic`), exercising mixed-case types/namespaces/qualifier keys, redundant `pkg:///` slashes, scoped `@scope` npm packages, PyPI `_`→`-` & case folding, HuggingFace lowercase commit versions, Databricks-conditional `mlflow` lowercasing, percent-encoded `+`, `@`, `/`, `,`, `&`, `?`, `%25`, spaces, UTF-8 (`café`/`olá`), unencoded `:`, subpath `.`/`..` normalization, and qualifier lexicographical sorting.
- **Block 2 — 260 NIST CPE 2.3 Formatted Strings (54,087 formatted FS+URI+WFN bytes):**
  - **160 concrete asset CPEs (indices `0..160`, zero string wildcards):** applications (`a`), OSes (`o`), and hardware (`h`), including official NIST IR 7695 vectors, packed extended attributes (`~edition~sw_edition~target_sw~target_hw~other`), valid RFC 5646 language tags (`en`, `en-us`, `pt-br`, `de-de`, `ja`, `es-419`), `ANY` (`*`), `NA` (`-`), and backslash-escaped punctuation (`\\`, `\$`, `\+`, `\:`, `\*`, `\?`, `\!`, `\%`, `\~`).
  - **100 vulnerability/advisory pattern CPEs (indices `160..260`):** leading/trailing `*`, `?`, `??`, broad `ANY` (`*`), `NA` (`-`), and over-specified patterns.
- **Block 3 — 240 CPE Name Matching pairs `(src_idx: u16, tgt_idx: u16)`:** all targets in `[0..160)` (no wildcards in targets -> 0 `Undefined` results), exercising all four NIST IR 7696 Table 7-2 relations: **40 `Equal`**, **127 `Superset`**, **9 `Subset`**, and **64 `Disjoint`** (including case-insensitive equal, `?` 0-or-1 bounds, escaped logical characters, and mixed `Subset+Superset` -> `Disjoint`).

## Parity & Correctness Guarantees
- **PURL canonicalization parity:** All 330 PURLs use lowercase `pkg:` scheme, avoid decoded characters where `packageurl 0.7.1`'s `ENCODE_SET` diverges from ECMA-427 (`!$'()*` anywhere; `,&/` in version/subpath), use lowercase names for `npm`/`golang`/`apk`/`oci`, and avoid dots or consecutive separators in `pypi` names (where Blood implements full PEP 503 runs while `packageurl` replaces `_`→`-`) — guaranteeing **100% component and canonical-string parity** across all 330 PURLs.
- **CPE naming & matching parity:** All 260 CPEs obey strict NIST IR 7695 FS quoting and RFC 5646 language rules, emit identical FS, URI 2.2 (lowercase `%xx` + `~` packing + trailing `:` trimming), and compact WFN (`wfn:[...]` omitting `ANY`), and every `(src_idx, tgt_idx)` matching pair has a concrete target (`tgt_idx < 160`) so Blood `cpe_compare` and Rust `cpe_nistir::compare_wfns` combined via Table 7-2 agree **100% bit-for-bit**.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Validate `"PCPE"` magic, non-zero `(num_purls, num_cpes, num_pairs)`, and exact container length (`pos == data.len()`). Initialize `h = mix(mix(mix(FNV_OFFSET, num_purls), num_cpes), num_pairs)`.
2. For each of the 330 PURLs: parse, fold `pkg_type`, `Option<namespace>`, `name`, `Option<version>`, qualifier count + key-sorted `(key, value)` pairs, `Option<subpath>`, and the canonical PURL string (`to_canonical()` vs `to_string()`).
3. For each of the 260 CPEs: parse FS (`Cpe.parse_fs` vs `Wfn::from_fs`), emit and fold `to_fs()`, `to_uri()`, and compact WFN (`to_wfn()` vs `Display`), and push into `cpes`.
4. For each of the 240 `(src_idx, tgt_idx)` pairs: compute the NIST IR 7696 4-valued relation (`Equal=0`, `Superset=1`, `Subset=2`, `Disjoint=3`; reject on `Undefined`), increment `rel_counts[code]`, and fold `code`.
5. Fold `rel_counts[0..4]` into `h` and return `h`.
   - Verified reference checksum on `fixture.bin` (Blood VM & independent JS oracle): **`0xfd34064e9b92bee4`** (`18245214925072023268`).

## WASM32 Compatibility
Both Blood `purl_cpe` (`caps: []`, `0 unsafe`, 0 external deps) and Rust `packageurl 0.7.1` (`default-features = false`, pure Rust `percent-encoding` + `thiserror`) + `cpe-nistir 0.1.0` (`#![forbid(unsafe_code)]`, 0 runtime deps) compile cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
