# 185-grib2-meteo Benchmark Workload (WMO FM 92 GRIB Edition 2 Meteorological Grid Codec)

## Libraries Compared
- **Blood:** `grib2_meteo` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `grib2_meteo.Grib2StreamIter` (`Grib2MessageIter` + `SubMessageIter`, full
  Sections 0–8 framing, Section 2 Local Use, Section 3 Grid Template `3.0`, Section 4 Product
  Templates `4.0`/`4.8`, Section 5 Simple Packing `5.0`, Section 6 Bit-Map) and
  `grib2_meteo.decode_values_into(sub, mut scratch)` unpacking directly into a stack `[f32; 8192]`
  scratch buffer — **0 heap allocations** across the entire 225.10 KiB `fixture.bin` (proven by
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `grib` `0.21.2` (`noritada/grib-rs`, `MIT OR Apache-2.0`, `default-features = false` —
  disables C codecs `openjpeg-sys`/`libaec-sys` and `png`, keeping 100% pure Rust Simple Packing
  `Template 5.0` and Complex Packing `Template 5.2`/`5.3` over in-memory `std::io::Cursor<&[u8]>`):
  `grib::from_reader(Cursor::new(data))` + `Grib2SubmessageDecoder::from(submessage)?.dispatch()?`.

## Fixture (`fixture.bin`)
Deterministic WMO FM 92 GRIB2 binary stream (**230,505 bytes / 225.10 KiB**, SHA-256
`db147de123e0a38bfc1ca08c9b136a93a90f8287235ba64245fb8d47fd2b0690`) containing **12 GRIB2
messages / 24 submessages** and **140,544 total grid points** modeled after NOAA GFS `0.5°`,
ECMWF IFS, and JMA regional meteorological & oceanographic products:

| Msg | Grid | Discipline / Centre | Submessage 0 | Submessage 1 |
|---:|---|---|---|---|
| 0 | `112×72` (`8,064`) | Meteo / NCEP (`7`) + Sec2 | Temp 2m (`16b`, `E=-4`) | Dew Point 2m (`16b`, `E=-4`) |
| 1 | `112×72` (`8,064`) | Meteo / NCEP (`7`) | Pressure MSL (`16b`, `E=0`) | Geopotential 500 hPa (`16b`, `E=-2`) |
| 2 | `112×72` (`8,064`) | Meteo / NCEP (`7`) | Wind U 10m (`16b`, `E=-3`) | Wind V 10m (`16b`, `E=-3`) |
| 3 | `112×72` (`8,064`) | Meteo / NCEP (`7`) | Precip 6h `T4.8` (`16b` + Sec6 bitmap) | Temp 850 hPa (`12b`, `E=-3`) |
| 4 | `112×72` (`8,064`) | Meteo / ECMWF (`98`) + Sec2 | Rel. Humidity 2m (`16b`, `E=-2`) | Total Cloud Cover (`12b`, `E=-2`) |
| 5 | `112×72` (`8,064`) | Meteo / ECMWF (`98`) | Surface Pressure (`16b`, `E=1`) | Vertical Velocity 500 hPa (`12b`, `E=-4`) |
| 6 | `80×60` (`4,800`) | Meteo / NCEP (`7`) | Wind U 250 hPa (`12b` + Sec6 bitmap) | Wind V 250 hPa (`12b` + Sec6 bitmap) |
| 7 | `80×60` (`4,800`) | Meteo / NCEP (`7`) | Temp 2m (`10b`, `E=-3`) | Humidity 850 hPa (`10b`, `E=-2`) |
| 8 | `64×48` (`3,072`) | Ocean (`10`) / JMA (`34`) + Sec2 | Sea Surface Temp (`16b` + bitmap) | Wave/Salinity (`12b` + bitmap) |
| 9 | `64×48` (`3,072`) | Meteo / NCEP (`7`) | Wind Speed 10m (`10b` + bitmap) | Wind Gust 10m (`10b`, `E=-2`) |
| 10 | `64×48` (`3,072`) | Meteo / NCEP (`7`) | Low Cloud Cover (`8b`, `E=-1`) | Mid Cloud Cover (`8b` + bitmap) |
| 11 | `64×48` (`3,072`) | Land (`2`) / NCEP (`7`) | Constant Snow Depth (`0b` const) | Masked Constant Ice (`0b` + bitmap) |

All packed fields use `Template 5.0` Simple Packing with `D = 0`, exact dyadic `R`, and integer
power-of-two `E ∈ [-4, 1]`, guaranteeing exact IEEE-754 binary32 bit-for-bit parity across Blood,
Rust (`grib 0.21.2`), and the independent JS wire oracle with zero `10^(-D)` rounding drift.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`, `CANONICAL_NAN_BITS = 0x7FC00000`.

For every submessage `(msg_idx, submsg_idx)` in `fixture.bin`:
1. Fold submessage metadata: `msg_idx`, `submsg_idx`, `discipline`, `total_length`,
   `originating_center`, `subcenter`, `master_tables_version`, `local_tables_version`,
   `ref_time.{year, month, day, hour}`, `num_data_points`, `grid_template_number`,
   `product_template_number`, `parameter_category`, `parameter_number`, `forecast_time`,
   `first_fixed_surface.surface_type`, `section5.num_values`, `section5.template_number`,
   `section6.bitmap_indicator`.
2. Unpack all `num_data_points` grid values as `f32` (with Section 6 masked points as `NaN`),
   canonicalize any `NaN` to `0x7FC00000`, and fold every `f32::to_bits()` into `h`.
3. At EOF verify `sub_count > 0` and fold `sub_count` (`24`) and `total_points` (`140544`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0xd4b02746b4cd60f5`
- Dec: `15325792716576350453`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `grib2_meteo`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `grib 0.21.2` (`default-features = false`):** depends only on `grib-template-derive`,
  `grib-template-helpers`, `num 0.4`, and `num_enum 0.7` (zero C codecs, in-memory `Cursor<&[u8]>`
  with zero OS/FS/clock/RNG calls) — compiles cleanly to freestanding `wasm32-unknown-unknown`
  with **0 host imports**.
