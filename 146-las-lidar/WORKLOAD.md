# 146-las-lidar Benchmark Workload (ASPRS LAS 1.2 & 1.4 LiDAR Point Cloud Decode)

## Libraries Compared
- **Blood:** `las_lidar` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation streaming `Header.parse`, `VlrIter`, `EvlrIter`, and `PointIter.next_point`
  (proven `@budget(max_heap_allocs: 0)` across the entire 238 KiB / 7,000-point `one_call` pass
  in the Blood BIR VM).
- **Rust:** `las` `0.11.3` (`gadomski/las-rs`, MIT, `default-features = false`) —
  canonical `las::Reader::new(Cursor::new(slice.to_vec()))` -> `reader.header()` (`vlrs()`,
  `evlrs()`) -> `reader.read_all()` -> `pd.points()` (note: in `las 0.11.3`, `Reader::new`
  requires `R: Read + Seek + Send + Sync + 'static` and point iteration moved from `Reader::points`
  to `PointData::points` via `reader.read_all()`).

## Fixture (`fixture.bin`)
Deterministic `u32_be` length-prefixed binary stream (**238,057 bytes** / **232.48 KiB**, SHA-256
`04d3d7e71b2ee714fda3ce70899b946d570ef3431cda53ba43933c2eac4a10c6`) containing **3 canonical
ASPRS LAS point cloud files** totaling **7,000 LiDAR points**, **5 VLRs**, and **1 EVLR**:

1. **LAS 1.2 Point Data Record Format 3 (34B/pt — 85,399 bytes):**
   2,500 points (XYZ + Intensity + 3-bit Returns + Classification + Legacy Flags + GPS Time + RGB)
   + 2 VLRs (`LASF_Projection` GeoTIFF `GeoKeyDirectoryTag` `34735` & `LASF_Spec` `1`).
2. **LAS 1.4 Point Data Record Format 6 (30B/pt — 75,857 bytes):**
   2,500 points (XYZ + Intensity + 4-bit Extended Returns `1..=15` + 4-bit Classification Flags +
   2-bit Scanner Channel `0..=3` + Extended 8-bit Classification + Extended Scan Angle + GPS Time)
   + 1 VLR (`LASF_Projection` OGC WKT CRS `2112`) + 1 EVLR (`BloodLiDAR` `4001`, 128B telemetry).
3. **LAS 1.4 Point Data Record Format 8 (38B/pt — 76,789 bytes):**
   2,000 points (Format 6 + 16-bit RGB + 16-bit Near-Infrared NIR `>= 1`)
   + 2 VLRs (`LASF_Projection` OGC WKT CRS `2112` & `BloodLiDAR` `7001`, 64B calibration).

### Exact Bit-Parity Design
- All coordinate scale factors (`0.0078125 = 1/128`), offsets (`64..4096`), and GPS timestamps
  (`2^20..2^22` + `1/16` or `1/32` steps) are exact IEEE-754 binary powers of 2 / dyadic fractions,
  guaranteeing bit-identical `x.to_bits()`, `y.to_bits()`, `z.to_bits()`, and `gps_time.to_bits()`
  across Blood, Rust `las 0.11.3`, and the independent JavaScript wire oracle.
- Legacy classification code `12` (remapped to `Unclassified` + `is_overlap` by `las 0.11.3`) is
  avoided and Format 8 `nir` is strictly `>= 1` (avoiding `las 0.11.3`'s `some_or_none_if_zero`
  collapsing `0` to `None`), guaranteeing 100% identical field semantics.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `u32_be`-framed LAS file in `fixture.bin`:
1. Fold `file_len`, `version.major`, `version.minor`, `file_source_id`, `point_format`,
   `number_of_points`.
2. Stream all VLRs folding `record_id`, NUL-trimmed `user_id` (`len` + bytes), `data` (`len` +
   bytes), then `vlr_count`.
3. Stream all EVLRs folding `record_id`, NUL-trimmed `user_id`, `data`, then `evlr_count`.
4. Stream all points folding `x.to_bits()`, `y.to_bits()`, `z.to_bits()`, `intensity`,
   `return_number`, `number_of_returns`, `classification`, packed bitflags
   (`synthetic | key_point<<1 | withheld<<2 | overlap<<3 | scanner_channel<<4 | scan_dir<<6 | edge<<7`),
   `user_data`, `point_source_id`, `gps_time` (`0` or `1, to_bits()`), `color` (`0` or `1, r, g, b`),
   `nir` (`0` or `1, v`), then `pts_in_file` (verifying `pts_in_file == number_of_points`).
5. At EOF verify `file_count > 0` and fold `total_points` (`7000`) and `file_count` (`3`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0xcf20bd8d6f992917`
- Dec: `14925137580266170647`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `las_lidar`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `las 0.11.3`:** with `default-features = false`, optional `laz`/`laz-parallel` compression
  backends are disabled. Its remaining dependencies (`byteorder`, `chrono` `0.4` with no `wasmbind`
  in modern 0.4.30+ default features and `Utc::now()` unreachable on the read path under fat LTO,
  `log`, `num-traits`, `thiserror`, `uuid` without `v4`/`getrandom`) target freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
