# 46-geohash-olc Benchmark Workload (Geohash Encode/Decode/8-Neighbors + Open Location Code Encode/Decode/Shorten/Recover)

## Libraries Compared
- **Blood:** `geohash_olc` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `geohash_olc.{encode, decode, neighbors}` (magic-bits `u64` Morton spread/squash, 256B Base32 LUT, exact integer-grid 8-way neighbors) + `geohash_olc.{olc_encode, olc_decode, olc_shorten, olc_recover_nearest}` (exact `i64` base-20 pair + 4×5 grid codec, 256B case-insensitive LUT).
- **Rust:**
  - `geohash` `0.13.2` (`georust/geohash`, path `../../../46-geohash-olc/_upstream/geohash`, `default-features = false`, `#![no_std]` + `alloc` + `libm`) — `geohash::{encode, decode, neighbors}`.
  - `open-location-code` `0.2.0` (`google/open-location-code`, path `../../../46-geohash-olc/_upstream/open-location-code/rust`) + `geo` `0.30.0` (`default-features = false`, for `geo::Point`) — `open_location_code::{encode, decode, shorten, recover_nearest}`.

## Fixture (`fixture.bin`)
Deterministic little-endian binary container (`43,412` bytes, SHA-256 `6600a8b947e85f87037b1fe87fcdbaf76d303dbd221636cb9427cabd594df1a9`) with `1,800` total geospatial records:
- **Header (12 bytes):** `u32 MAGIC = 0x4748_4F31` (`"GHO1"`), `u32 n_geohash = 1000`, `u32 n_olc = 800`.
- **Section A (1,000 Geohash records × 17 bytes = 17,000 bytes):** `[f64 lon][f64 lat][u8 precision]` evenly distributed across precisions `5..=12` (125 records per precision), covering 40 curated world cities (+ metro jitter), 24 near-antimeridian cells (`±179.97°`, exercising ±180° east/west neighbor wraparound), and a global 4-hemisphere grid (`lat in [-84.5°, 84.5°]`). Every coordinate is stabilized strictly inside `[25%, 75%]` of its cell (zero FP boundary ambiguity and away from polar rows).
- **Section B (800 Open Location Code records × 33 bytes = 26,400 bytes):** `[f64 lon][f64 lat][f64 ref_lon][f64 ref_lat][u8 code_len]` across `code_len in {8, 10, 11}` (267/267/266 split) covering world cities + global grid, with reference coordinates exercising all shortening tiers (`8`-char trim: 160, `6`-char trim: 293, `4`-char trim: 267, `0`-char unshortened: 80) and wide safety margins from every shortening/recovery threshold.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call(data)`):
1. Validate header (`len >= 12`, `magic == 0x4748_4F31`, `len == 12 + n_geohash * 17 + n_olc * 33`, `n_geohash + n_olc > 0`).
2. **Geohash section (1,000 records):**
   - `encode` `(lon, lat)` at `precision` into Base32 `gh`.
   - `decode(gh)` and validate `lat_err > 0`, `lon_err > 0`, `|center.x - lon| <= lon_err * 1.0001`, `|center.y - lat| <= lat_err * 1.0001`.
   - Compute all 8 `neighbors(gh)` and fold `gh`, `N`, `NE`, `E`, `SE`, `S`, `SW`, `W`, `NW` via `fold_str` (`mix(h, len)` then each ASCII byte).
3. **Open Location Code section (800 records):**
   - `encode` `(lon, lat)` at `code_len` into `full`.
   - `decode(full)` and validate `area.code_len == code_len` and `(lon, lat)` within `[west - 1e-9, east + 1e-9] × [south - 1e-9, north + 1e-9]`.
   - `shorten(full, ref)` -> `short_code`, then `recover_nearest(short_code, ref)` -> `recovered`; reject if `recovered != full`.
   - Fold `full`, `short_code`, and `recovered` via `fold_str`.
4. Finalize with `mix(mix(h, n_geohash), n_olc)`.
   - Verified reference checksum on `fixture.bin` (Blood VM & exact Rust mirror): `0x5eeefcb7681c4932` (`6840682748678261042`).

## Parity & API Notes
- **Geohash `decode` tuple order:** `geohash_olc.decode` returns `(Coord, lat_err, lon_err)`, whereas Rust `geohash::decode` returns `(Coord, lon_err, lat_err)`. Both kernels unpack the respective positions identically.
- **Geohash polar vs antimeridian neighbors:** Both libraries wrap east/west across `±180°`; at the poles, Blood clamps latitude to `±90°` while Rust `geohash` wraps modulo `180°`. Fixture coordinates stay within `[-84.5°, 84.5°]` so polar rows are never hit.
- **OLC `code_len = 8` shortening:** Upstream Rust `open-location-code` `0.2.0` lacks a `trim + 1 < code.len()` guard and trims 8-digit codes (`"XXXXXXXX+"`) down to bare `"+"` when `range < 0.00075°`, whereas Blood `geohash_olc` caps the trim at 6 characters (`"XX+"`). For `code_len = 8`, fixture references keep `range >= 0.004°` (tiers 6, 4, and 0), while `code_len in {10, 11}` exercise all four tiers (`8`, `6`, `4`, `0`).
- **OLC `prefix_by_reference` boundary avoidance:** Rust `open-location-code` `0.2.0` quantizes the reference in `prefix_by_reference` via `(coord / res).floor() * res`; fixture references stay `>= 2%` away from resolution multiples so both implementations produce identical prefixes and exact roundtrip recovery.

## WASM32 Compatibility
- **Blood:** `geohash_olc` (`caps: []`, `0 unsafe`, 0 deps) compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust:** `geohash` (`default-features = false`, `#![no_std]` + `alloc` + `libm`) is natively freestanding WASM32. `open-location-code` `0.2.0` declares `geo = "0.30.0"` (pure Rust; no `rand`/`getrandom`) solely for `geo::Point`, and `lto = "fat"` eliminates unused `geo` modules on `wasm32-unknown-unknown` (0 host imports).
