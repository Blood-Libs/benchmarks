# Workload `326-typed-path` — Unix & Windows Typed Path Parsing, Prefix Classification, Lexical Normalization, Traversal-Checked Joins & Cross-Encoding Conversion (`typed-path`)

## What It Measures

End-to-end pure path parsing and lexical manipulation over 2,400 realistic Unix and Windows paths (1,200 Unix + 1,200 Windows) comparing pure Blood `typed_path` (`caps: []`, `0 unsafe`, `u8x32`/`u8x16` SIMD scanning, zero-allocation reusable `*_into` hot paths) against upstream Rust `typed-path = "=0.13.0"` (`chipsenkbeil/typed-path`, `default-features = false`, `#![no_std]` + `alloc`, **0 external dependencies**, freestanding `wasm32-unknown-unknown` with **0 host imports**).

### Fixture (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (Mulberry32 seed `0x32679a74`, zero timestamps or `Math.random()`).

Binary layout:
- **Header (16 bytes):** magic `"PTH1"`, `rec_count: u32 LE` (`2400`), `expected_checked_ok: u32 LE`, `expected_checked_err: u32 LE`.
- **2,400 Path Records** (`kind: u8` (`0` = Unix, `1` = Windows), followed by 4 length-prefixed byte slices `u16 LE`: `path`, `join_rel`, `untrusted_rel`, `strip_base`):
  1. **1,200 Unix paths** (`kind = 0`): deep monorepo/container/Nix/K8s/URL-like paths (up to ~140 bytes exercising SIMD scanning), redundant `///` separators, `.` / `..` segments, dotfiles (`.bashrc`, `.config.yaml`, `archive.tar.gz`, `trailing.`), safe relative joins, traversal attacks (`../..`), unexpected roots (`/etc/shadow`), and NUL-byte invalid filenames (`bad\0name`).
  2. **1,200 Windows paths** (`kind = 1`): all 6 Windows prefix forms — drive letters (`C:\...`, `d:/...`, `c:relative`), UNC shares (`\\server\share\...`, `//nas/share/...`, incomplete `\\server`), verbatim disk (`\\?\C:\...`), verbatim UNC (`\\?\UNC\server\share\...`), verbatim non-disk (`\\?\Volume{...}\...`, `\\?\pictures\some/slash\...`), DeviceNS (`\\.\COM42\...`, `\\.\PhysicalDrive0`), plus rooted (`\Windows\...`) and mixed `/` + `\` relative paths; untrusted join inputs covering safe subpaths and all 4 `CheckedPathError` variants (`InvalidFilename`, `PathTraversalAttack`, `UnexpectedPrefix`, `UnexpectedRoot`).

### Per-Record Operations

For each record, both Blood and Rust execute the exact same sequence:
1. Iterate `components()` forward, folding component kind tags, component raw bytes, and (for Windows `Prefix`) the parsed `WindowsPrefix` variant tag and parsed fields (`Verbatim`, `VerbatimUNC`, `VerbatimDisk`, `DeviceNS`, `UNC`, `Disk`), plus total component count.
2. Fold `(is_absolute | has_root<<1 | is_valid<<2 | starts_with(strip_base)<<3)`.
3. Extract and fold `parent()`, `file_name()`, `file_stem()`, and `extension()`.
4. Compute lexical `normalize()` and fold normalized bytes.
5. Compute `join(join_rel)` and fold joined bytes.
6. Compute `join_checked(untrusted_rel)`: fold `Ok` tag (`1`) + bytes, or `Err` tag (`2`) + `CheckedPathError` code (`1..=4`), counting `checked_ok` and `checked_err`.
7. Compute `strip_prefix(strip_base)` and fold `Ok` tag (`1`) + remainder bytes or `Err` tag (`0`).
8. Compute cross-encoding conversion (`with_windows_encoding()` for Unix; `with_unix_encoding()` for Windows) and fold converted bytes.

## Checksum Formula (Bit-Identical FNV-1a 64-bit)

- Constants: `FNV_PRIME = 0x0100_0000_01b3`, `FNV_OFFSET = 0xcbf2_9ce4_8422_2325`, `REJECTED = 0xdead_beef_dead_beef`.
- `mix(h, v) = (h ^ v).wrapping_mul(FNV_PRIME)`.
- `fold_len_bytes(h, b) = fold_bytes(mix(h, b.len()), b)`.
- `fold_opt_bytes(h, opt)`: `None => mix(h, 0)`, `Some(b) => fold_len_bytes(mix(h, 1), b)`.
- Finally verify `pos == data.len() && checked_ok == expected_checked_ok && checked_err == expected_checked_err`, fold `checked_ok` and `checked_err`.
- Outer loop (`run_kernel`): `h = (h * FNV_PRIME) ^ (payload ^ (seed as u64) ^ i)` for `i in 0..iters`.

## Notes on `wasm32-unknown-unknown` & Determinism

- Both Blood `typed_path` (`caps: []`, `0 unsafe`, `0` external deps) and Rust `typed-path = "=0.13.0"` (`default-features = false`) compile 100% freestanding to `wasm32-unknown-unknown` with **0 host imports**.
- All checksums are bit-identical across Blood Native, Rust Native, Blood WASM, and Rust WASM.
