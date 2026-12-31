# Workload `105-nmea-ais` — NMEA 0183 Multi-Constellation GNSS Stream Parsing

## What It Measures

End-to-end NMEA 0183 sentence validation, XOR checksum verification, coordinate conversion (`ddmm.mmmm` → WGS84 decimal degrees `f64`), UTC time/date extraction, and structured field parsing over a deterministic stream of **2,000 mixed GNSS sentences** (~130 KiB, separated by `\n`).

### Sentence Distribution (`fixture.bin`)

| Type | Count | Talkers | Fields Exercised |
|---|---:|---|---|
| `GGA` | 400 | `GP`, `GN`, `GL`, `GA` | UTC time, lat/lon (`N`/`S`, `E`/`W`), fix quality (`0..5`), sat count, HDOP, altitude, geoid separation |
| `RMC` | 400 | `GP`, `GN`, `GL`, `GA` | UTC time, status (`A`/`D`/`V`), lat/lon, SOG (knots), true course, `ddmmyy` date, magnetic variation (`E`/`W`), FAA mode |
| `GSA` | 300 | `GP`, `GL`, `GA`, `GN` | Mode 1 (`A`/`M`), Mode 2 (`2`/`3`), 4–12 active PRNs, PDOP/HDOP/VDOP, NMEA 4.1 System ID (`1..4`) |
| `GSV` | 300 | `GP`, `GL`, `GA`, `GB` | Constellation, total msgs, msg num, sats in view, 1–4 satellite tuples (PRN, elevation, azimuth, SNR) |
| `GLL` | 200 | `GP`, `GN`, `GL`, `GA` | Lat/lon, UTC time, validity (`A`/`V`), FAA mode |
| `VTG` | 200 | `GP`, `GN`, `GL`, `GA` | True track, magnetic track, ground speed in knots & km/h |
| `ZDA` | 200 | `GP`, `GN`, `GL`, `GA` | UTC time, day, month, 4-digit year, local time zone hours & signed minutes |

## Implementations Compared

- **Blood (`v0.0.26`):** `nmea_ais` `v0.1.0` (`parse_nmea_bytes`, single-pass `std.simd.u8x16` XOR checksum + ASCII check, zero-allocation `[u8]` field parsers, `caps: []`, `0 unsafe`).
- **Rust (`1.101`):** `nmea = "0.8.0"` (`default-features = false, features = ["all-sentences"]`, `nmea::parse_bytes`, paired with `chrono = { version = "0.4", default-features = false }` for `Timelike`/`Datelike`). Both native Linux x86_64 and freestanding `wasm32-unknown-unknown` build with **0 host imports**.

## Bit-for-Bit Checksum Contract (FNV-1a 64-bit)

Every sentence is split on `\n` (stripping optional `\r`), parsed into its typed representation (failing with `REJECTED = 0xdead_beef_dead_beef` on any parse error or unexpected variant), and folded into a 64-bit FNV-1a accumulator (`P = 0x100000001b3`, `FNV0 = 0xcbf29ce484222325`):

- Coordinates (`f64` degrees): quantized to signed microdegrees `(val * 1_000_000.0).round() as i64 as u64`. All fixture coordinates use 4 fractional minute digits (`ddmm.mmmm`), so `min * 1e6 / 60` has fractional part in `{0, 1/3, 2/3}` (strictly away from `.5` ties).
- Single-precision floats (`f32` DOP, altitude, speed, course, variation, elevation, azimuth, SNR): quantized to signed millesimals `((val as f64) * 1_000.0).round() as i64 as u64`. All fixture floats have 1–2 decimal places (integer multiples of `0.01`, strictly away from `.5` ties).
- UTC time: `hour`, `minute`, `second`, and integer milliseconds (`nanosecond / 1_000_000`).
- Optional absent fields fold `SENTINEL_NONE = 0x9e37_79b9_7f4a_7c15`; present fields fold `1` followed by the value(s).
- Final output folds total sentence count `2000`.
