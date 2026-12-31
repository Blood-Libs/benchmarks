# 208-matlab-mat Benchmark Workload (MathWorks MATLAB Level 5 `.mat` Scientific N-D Array Codec)

## Libraries Compared
- **Blood:** `matlab_mat` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `matlab_mat.MatFileView` (`MatMatrixIter`, `MatrixView`,
  `DimIter`, `NumericSliceView`, `NumF64Iter`..`NumU8Iter`, and zero-copy `raw_bytes`) —
  **0 heap allocations** across the entire `one_call` on the real 234.65 KiB `fixture.bin`
  (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `matfile` `0.5.0` (`dthul/matfile`, `MIT`, `default-features = false`, dependencies:
  `enum-primitive-derive 0.3`, `libflate 2.1`, `nom 7`, `num-traits 0.2`) —
  `MatFile::parse(Cursor::new(data))`, `mat.arrays()`, `arr.name()`, `arr.size()`, and
  `arr.data()` (`NumericData::{Double, Single, Int8, UInt8, Int16, UInt16, Int32, UInt32,
  Int64, UInt64}`).

## Fixture (`fixture.bin`)
Deterministic, 100% spec-compliant MathWorks MATLAB Level 5 (`.mat`) Little-Endian (`"IM"`)
binary file (**240,280 bytes / 234.65 KiB**, SHA-256
`055212d19ef35e957d915afd566020acbbd78378bf0663dbb1c7e5cbe57ec387`, verified 2× byte-identical)
using uncompressed `miMATRIX` elements to isolate binary tag/SDE/N-D/complex/downcasting
decoding throughput without external zlib noise.

Contains **16 realistic scientific N-D arrays** across 1D/2D/3D column-major shapes, 7 Small
Data Element (SDE) names + 1 SDE numeric payload, real & complex `f64`/`f32` tensors, integer
matrices, and 4 MATLAB automatic numeric type-downcast arrays (**70,917** total numeric values):

| # | Name | Tag Mode | `MxClass` | Wire Storage | Complex | Dims (col-major) | Values |
|---:|---|---|---|---|---|---|---:|
| 0 | `A` | SDE (1B) | `Double` (6) | `miDOUBLE` | Real | `[64, 64]` | 4,096 |
| 1 | `psi` | SDE (3B) | `Double` (6) | `miDOUBLE` | Complex | `[32, 32, 2]` | 4,096 (2,048 × 2) |
| 2 | `vel_field` | Normal (9B) | `Single` (7) | `miSINGLE` | Real | `[24, 24, 16]` | 9,216 |
| 3 | `fft_bins` | Normal (8B) | `Single` (7) | `miSINGLE` | Complex | `[32, 32, 4]` | 8,192 (4,096 × 2) |
| 4 | `grid_x` | Normal (6B) | `Double` (6) | `miDOUBLE` | Real | `[1, 1024]` | 1,024 |
| 5 | `dt` | SDE (2B) | `Double` (6) | `miDOUBLE` | Real | `[1, 1]` | 1 |
| 6 | `dem_q16` | Normal (7B) | `Double` (6) | `miINT16` (downcast) | Real | `[64, 64]` | 4,096 |
| 7 | `lut8` | SDE (4B) | `Double` (6) | `miUINT8` (downcast) | Real | `[16, 16, 4]` | 1,024 |
| 8 | `counts_d` | Normal (8B) | `Double` (6) | `miINT32` (downcast) | Real | `[32, 64]` | 2,048 |
| 9 | `idx` | SDE (3B) | `Int32` (12) | `miINT16` (downcast*) | Real | `[48, 48]` | 2,304 |
| 10 | `node_ids` | Normal (8B) | `UInt32` (13) | `miUINT32` | Real | `[64, 64]` | 4,096 |
| 11 | `adc_raw` | Normal (7B) | `UInt16` (11) | `miUINT16` | Real | `[64, 64, 2]` | 8,192 |
| 12 | `imu` | SDE (3B) | `Int16` (10) | `miINT16` | Real | `[32, 64, 2]` | 4,096 |
| 13 | `mask_img` | Normal (8B) | `UInt8` (9) | `miUINT8` | Real | `[128, 128]` | 16,384 |
| 14 | `tag4` | SDE (4B) | `Int8` (8) | `miINT8` (SDE 4B!) | Real | `[1, 4]` | 4 |
| 15 | `epoch_ns` | Normal (8B) | `Int64` (14) | `miINT64` | Real | `[1, 2048]` | 2,048 |

> *Note on `idx` (`mxINT32` stored as `miINT16`):* In upstream `matfile 0.5.0` (`src/parse.rs:270`),
> `ArrayType::Int32::numeric_data_type()` erroneously returns `Some(DataType::UInt32)` instead of
> `Some(DataType::Int32)`, causing `matfile 0.5.0` to reject uncompressed `miINT32` payloads inside
> `mxINT32_CLASS` arrays while accepting MATLAB's standard downcast `miINT16`/`miUINT16`/`miUINT8`
> payloads (and widening them into `NumericData::Int32`). Storing `idx` as `miINT16` exercises
> signed widening in both libraries and ensures full compatibility with unmodified `matfile 0.5.0`.
> Blood `matlab_mat` supports both native `miINT32` and all downcast types for `mxINT32`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each numeric array in file order:
1. Fold `name.len()`, then every UTF-8 byte of `name`.
2. Fold `ndims`, then every dimension `d as u64`.
3. Fold `mx_class` wire code (`6` = `Double`, `7` = `Single`, `8` = `Int8`, `9` = `UInt8`,
   `10` = `Int16`, `11` = `UInt16`, `12` = `Int32`, `13` = `UInt32`, `14` = `Int64`,
   `15` = `UInt64`) and `is_complex` (`1` or `0`).
4. Fold `elem_count`, then every real element's exact unsigned 64-bit bit pattern
   (`f64::to_bits()`, `f32::to_bits() as u64`, `(i8 as u8) as u64`, `u8 as u64`,
   `(i16 as u16) as u64`, `u16 as u64`, `(i32 as u32) as u64`, `u32 as u64`,
   `i64 as u64`, `u64`), followed by every imaginary element when `is_complex == 1`.
5. After all arrays, verify `arr_count > 0` and fold `arr_count` (`16`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0xb1f2735ea8ebe618`
- Dec: `12822437939475375640`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `matlab_mat`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports** and **0 heap allocations**.
- **Rust `matfile 0.5.0` (`default-features = false`):** Depends exclusively on pure-Rust crates
  (`enum-primitive-derive 0.3`, `libflate 2.1`, `nom 7`, `num-traits 0.2`) with zero C/FFI or
  OS-syscall dependencies. Parsing from `std::io::Cursor::new(data)` avoids `std::fs` entirely
  and compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports** (note
  that `MatFile::parse` internally copies the entire input slice into a `Vec<u8>` via
  `read_to_end` and heap-allocates each array's name, dims, and data vectors, whereas Blood
  `matlab_mat` reads directly in place over `[u8]` with zero allocations).
