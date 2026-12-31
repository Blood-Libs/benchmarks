# 171-fits-astro Benchmark Workload (NASA FITS 4.0 Astronomical Multi-HDU Codec)

## Libraries Compared
- **Blood:** `fits_astro` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `fits_astro.FitsView`, `HduIter`, `CardIter`, `HeaderView`, `ImageView`
  (`ImageF32Iter`, `ImageI16Iter`, `ImageU8Iter`, etc.), and `BinTableView` (`BinTableSchema`,
  `BinTableRowIter`, `BinTableRow`) — **0 heap allocations** across the entire `one_call` on the
  real 233.44 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `fitsrs` `0.4.1` (`cds-astro/fitsrs`, `Apache-2.0 OR MIT`, `default-features = false`,
  synchronous in-memory `Fits::from_reader(Cursor::new(data))`) — streaming `HDU::Primary`,
  `HDU::XImage`, `HDU::XBinaryTable`, `header.cards()`, `hdu_list.get_data(&hdu).pixels()`, and
  `hdu_list.get_data(&hdu).table_data()`.

## Fixture (`fixture.bin`)
Deterministic multi-HDU NASA FITS 4.0 file (**239,040 bytes / 233.44 KiB**, exact **83 × 2,880-byte**
FITS logical blocks, SHA-256 `7e33074c29c36d2fdd78d126abee7a01aa699bde66096a06805de99cb3e2e3b7`)
containing **5 realistic astronomical HDUs**:

0. **Primary HDU (`SIMPLE = T`, `IMAGE`):** 2D scientific frame `BITPIX = -32` (`f32` BE,
   `128 × 128` = `16,384` pixels = `65,536` B raw / `66,240` B padded), with full WCS &
   observatory header cards (`OBJECT`, `TELESCOP`, `INSTRUME`, `CRPIX1/2`, `CRVAL1/2`, Fortran-`D`
   `CDELT1/2`, `CTYPE1/2`, `BSCALE`, `BZERO`, `COMMENT`, `HISTORY`, `DATASUM`, `END`).
1. **Extension HDU 1 (`XTENSION = 'IMAGE   '`):** 2D calibration image `BITPIX = 16` (`i16` BE,
   `128 × 128` = `16,384` pixels = `32,768` B raw / `34,560` B padded) with `BSCALE`/`BZERO`.
2. **Extension HDU 2 (`XTENSION = 'BINTABLE'`):** Gaia-like stellar catalog with **1,200 stars**
   (`8` columns, `NAXIS1 = 51` B/row, `61,200` B raw / `63,360` B padded; `27,600` typed cells):
   `ID: K (i64)`, `NAME: 16A (str)`, `RA: D (f64)`, `DEC: D (f64)`, `MAG: E (f32)`,
   `PARALLAX: E (f32)`, `FLAGS: I (i16)`, `VALID: L (bool)`.
3. **Extension HDU 3 (`XTENSION = 'IMAGE   '`):** 2D data-quality mask `BITPIX = 8` (`u8`,
   `128 × 128` = `16,384` pixels = `16,384` B raw / `17,280` B padded).
4. **Extension HDU 4 (`XTENSION = 'BINTABLE'`):** Secondary multi-band radio/optical object
   catalog with **600 objects** (`10` columns, `NAXIS1 = 68` B/row, `40,800` B raw / `43,200` B
   padded; `13,200` typed cells): `OBJ_ID: J (i32)`, `LABEL: 12A (str)`, `GLON: D (f64)`,
   `GLAT: D (f64)`, `FLUX_AB: 2E (2×f32)`, `VISIB: C (complex f32)`, `COV_Z: M (complex f64)`,
   `BAND: B (u8)`, `STATUS: I (i16)`, `DETECTED: L (bool)`.

### Parity Note on `BINTABLE` Logical (`L`) Columns in `fitsrs 0.4.1`
Per NASA FITS 4.0 §7.3.3.1, a `BINTABLE` Logical (`L`) byte is `'T'` (`0x54`) for true, `'F'`
(`0x46`) for false, or `0x00` for null. `fitsrs 0.4.1` decodes `L` cells as `byte != 0`
(`src/hdu/data/bintable/data.rs`), whereas `fits_astro` decodes `'T'` -> `.Some(true)`,
`'F'` -> `.Some(false)`, and `0x00` -> `.None`. The benchmark fixture encodes true entries as
`'T'` (`0x54`) and unvalidated/false entries as FITS null (`0x00`), ensuring 100% FITS 4.0
conformance AND exact bit-for-bit parity between `fits_astro` and `fitsrs 0.4.1`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each HDU yielded in order (`0..5`):
1. Fold HDU `kind_tag` (`0=Primary`, `1=Image`, `2=BinTable`, `3=AsciiTable`),
   `data_unit_byte_offset`, and `data_unit_byte_size`.
2. Stream all header cards in exact order up to and including `END`:
   - `Value` / `Xtension`: tag `1`, `keyword.len()`, `keyword` bytes, value-type tag
     (`10=Logical`, `11=Int`, `12=Float`, `13=String`, `14=Undefined`) + exact bit pattern /
     string length & bytes.
   - `Comment`: tag `2`, `text.len()`, `text` bytes.
   - `History`: tag `3`, `text.len()`, `text` bytes.
   - `Blank`: tag `4`; `End`: tag `5`; then fold `card_count`.
3. **If Primary / Image (`kind_tag` `0` or `1`):**
   - Fold `bitpix` (`i64 as u64`), `naxis`, every `naxis_i`, `num_pixels`.
   - Stream every pixel folding its exact bit pattern (`u8`, `i16 as u16`, `i32 as u32`, `i64 as u64`,
     `f32::to_bits`, `f64::to_bits`), verify `px_count == num_pixels`, and fold `px_count`.
4. **If BinTable (`kind_tag == 2`):**
   - Fold `num_cols`, `num_rows`.
   - Stream every row, column, and repeat element in order folding per-type tag (`101=L`, `102=B`,
     `103=I`, `104=J`, `105=K`, `106=A`, `107=E`, `108=D`, `109=C`, `110=M`) and exact cell bits,
     then fold total `cell_count`.
5. At EOF verify `hdu_count > 0` and fold `hdu_count` (`5`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x9526da15764e243d`
- Dec: `10747517346480268349`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `fits_astro`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `fitsrs 0.4.1`:** `default-features = false` (`fitsrs 0.4.1` has an empty `[features]` table
  and no `wasm-bindgen` / `tokio` runtime dependencies); all normal transitive dependencies
  (`byteorder`, `serde`, `serde_repr`, `futures`, `async-trait`, `quick-error`, `flate2` with pure
  Rust `miniz_oxide` + `crc32fast`, `wcs` with pure Rust `mapproj`, `indexmap` + `hashbrown`, `log`)
  are pure Rust with zero OS/C/WASI host imports when driven synchronously via
  `Fits::from_reader(Cursor::new(data))`, compiling to freestanding `wasm32-unknown-unknown` with
  **0 host imports**.
