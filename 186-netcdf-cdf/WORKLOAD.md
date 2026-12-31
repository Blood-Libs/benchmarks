# 186-netcdf-cdf Benchmark Workload (Unidata NetCDF-3 Classic CDF-1 & 64-bit Offset CDF-2)

## Libraries Compared
- **Blood:** `netcdf_cdf` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `netcdf_cdf.NetCdfView` (`DimIter`, `AttrIter`, `VarIter`,
  `DimIdIter`, `VarI8Iter`, `VarCharIter`, `VarI16Iter`, `VarI32Iter`, `VarF32Iter`, `VarF64Iter`,
  and direct `read_*_into`) — **0 heap allocations** across the entire `one_call` on the real
  248.38 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `netcdf3` `0.6.1` (`julienbt/netcdf3`, `MIT OR Apache-2.0`, dependencies: `byteorder 1.5.0`,
  `nom 8.0.0`) — `FileReader::open_seek_read("mem.nc", Box::new(Cursor::new(blob.to_vec())))`,
  `DataSet` (`get_dims`, `get_global_attrs`, `get_var_names`, `get_var`, `num_records`, `record_size`),
  `Variable` (`data_type`, `is_record_var`, `get_dims`, `get_attrs`, `len`), `Attribute`, and
  `FileReader::read_var` returning `DataVector::{I8, U8, I16, I32, F32, F64}`.

## Fixture (`fixture.bin`)
Deterministic binary stream (**254,344 bytes / 248.38 KiB**, SHA-256
`eac30ac1bf06fe3a365a638134afde38abadaf9c1b88b2d07bc6c2d811a8dc55`) containing **2 real Unidata
NetCDF-3 climate/oceanographic datasets** framed as `(len: u32_be, bytes[len])` (**76,760** total
typed numeric elements across all 6 NetCDF-3 primitive types):

### File #0 — NetCDF-3 Classic (`"CDF\x01"`, `197,376` bytes / `192.75` KiB)
- **Dimensions (4):** `lat = 32` (fixed), `lon = 48` (fixed), `level = 4` (fixed), `time = 12` (`UNLIMITED`).
- **Global Attributes (7, all 6 `nc_type`):** `title` (`NC_CHAR`), `Conventions` (`NC_CHAR`),
  `grid_flags` (`NC_BYTE[5]`), `year_span` (`NC_SHORT[3]`), `grid_shape` (`NC_INT[4]`),
  `temp_bounds_c` (`NC_FLOAT[2]`), `epoch_seconds` (`NC_DOUBLE[2]`).
- **Fixed Variables (7, all 6 `nc_type`):** `lat: f64[32]`, `lon: f64[48]`, `level: f32[4]`,
  `elevation: i16[32, 48]`, `mask: i8[32, 48]`, `station_id: i32[32, 48]`, `region_code: char[32, 4]`.
- **Record Variables (4, `time = 12`, `recsize = 15,368` B):** `time: f64[12]`,
  `temperature: f32[12, 32, 48]`, `pressure: f32[12, 32, 48]`, `quality: i16[12, 32, 48]`.
- **Variable Attributes:** 16 typed attributes across `NC_BYTE`, `NC_CHAR`, `NC_SHORT`, `NC_INT`,
  `NC_FLOAT`, and `NC_DOUBLE`.

### File #1 — NetCDF-3 64-bit Offset (`"CDF\x02"`, `56,960` bytes / `55.63` KiB)
- **Dimensions (4):** `lat = 16` (fixed), `lon = 24` (fixed), `level = 4` (fixed), `time = 12` (`UNLIMITED`).
- **Global Attributes (7, all 6 `nc_type`):** `title`, `Conventions`, `grid_flags`, `year_span`,
  `grid_shape`, `temp_bounds_c`, `epoch_seconds`.
- **Fixed Variables (8, all 6 `nc_type`):** `lat: f64[16]`, `lon: f64[24]`, `level: f32[4]`,
  `elevation: i16[16, 24]`, `mask: i8[16, 24]`, `station_id: i32[16, 24]`, `region_code: char[16, 4]`,
  `salinity_clim: f32[4, 16, 24]`.
- **Record Variables (4, `time = 12`, `recsize = 3,848` B):** `time: f64[12]`,
  `temperature: f32[12, 16, 24]`, `pressure: f32[12, 16, 24]`, `quality: i16[12, 16, 24]`.
- **Variable Attributes:** 17 typed attributes across all 6 NetCDF-3 types.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(len: u32_be, blob[len])` file in `fixture.bin`:
1. Fold `blen`.
2. Parse the NetCDF-3 file and fold header summary: `version` (`1` or `2`), `numrecs`, `record_size`.
3. Fold `num_dims`, then for each dimension in header order fold `name.len()`, `name` bytes,
   `is_unlimited` (`1`/`0`), and resolved `dim_len`.
4. Fold `num_global_attrs`, then for each global attribute fold `name.len()`, `name` bytes,
   `nc_type` (`1..=6`), `len`, and every element's exact unsigned bit pattern
   (`i8 -> u8 -> u64`, `u8 -> u64`, `i16 -> u16 -> u64`, `i32 -> u32 -> u64`,
   `f32::to_bits() -> u64`, `f64::to_bits()`).
5. Fold `num_vars`, then for each variable in header order:
   - Fold `name.len()`, `name` bytes, `nc_type` (`1..=6`), `is_record_var` (`1`/`0`), `ndims`,
     and each referenced dimension's `(is_unlimited, dim_len)`.
   - Fold all variable attributes identically to step 4.
   - Fold `total_elems`, then read **every element** of the variable in record-major order and fold
     its exact unsigned bit pattern.
6. At EOF verify `total > 0` and fold `cdf1_count` (`1`), `cdf2_count` (`1`), `total` (`2`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x7722c484547ceae5`
- Dec: `8584639912353786597`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `netcdf_cdf`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports** and **0 heap allocations**.
- **Rust `netcdf3 0.6.1`:** Uses only pure-Rust `byteorder 1.5.0` and `nom 8.0.0`. Opening via
  `FileReader::open_seek_read("mem.nc", Box::new(std::io::Cursor::new(blob.to_vec())))` avoids
  `std::fs` completely (eliminated under `lto = "fat"`), compiling to freestanding
  `wasm32-unknown-unknown` with **0 host imports**. Note that `open_seek_read` requires
  `Box<dyn SeekRead>` (`'static`), requiring a `blob.to_vec()` copy for borrowed slices plus
  per-variable `DataVector` heap allocations, whereas Blood `netcdf_cdf` reads directly in place
  over `[u8]` with zero allocations.
