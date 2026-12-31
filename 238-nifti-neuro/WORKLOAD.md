# 238-nifti-neuro Benchmark Workload (NIH NIfTI-1 / NIfTI-2 Scientific Neuroimaging Codec)

## Libraries Compared
- **Blood:** `nifti_neuro` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `nifti_neuro.NiftiView` (`open_nifti1`, `NiftiMeta`,
  `ExtensionIter`, zero-copy `descrip_bytes()`, `voxel_data()`, and linear `scl_slope`/`scl_inter`
  voxel scaling) — **0 heap allocations** across the entire `one_call` on the real 288.41 KiB
  `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `nifti` `0.18.0` (`Enet4/nifti-rs`, `MIT OR Apache-2.0`, `default-features = false`,
  dependencies: `approx 0.5`, `bytemuck 1.23`, `byteordered 0.6`, `either 1.15`, `flate2 1.1`
  [pure-Rust `miniz_oxide`/`zlib-rs` backend], `num-complex 0.4`, `num-derive 0.5`,
  `num-traits 0.2`, `quick-error 2.0`, `rgb 0.8`) — `InMemNiftiObject::from_reader(Cursor::new(data))`,
  `obj.header()`, `obj.extensions()`, `obj.into_volume().into_nifti_typed_data::<f32>()`, and
  `<f32 as NiftiDataRescaler<f32>>::nifti_rescale`.

## Fixture (`fixture.bin`)
Deterministic, 100% NIH NIfTI-1 (`"n+1\0"`, Little-Endian) 4D synthetic fMRI brain volume
(**295,328 bytes / 288.41 KiB**, SHA-256
`940609a3f36d9b7fc06689b25407d450d2b8446d8a13b2f0677ad25a00742cad`, verified 2× byte-identical):

| Component | Offset | Size | Details |
|---|---:|---:|---|
| NIfTI-1 Header | `0..348` | `348` B | `sizeof_hdr = 348`, `dim = [4, 32, 32, 24, 3, 1, 1, 1]`, `Float32` (`16`), `bitpix = 32`, `vox_offset = 416.0`, `scl_slope = 0.5`, `scl_inter = 16.0`, `qform_code = 1`, `sform_code = 1`, `xyzt_units = 10` (`Mm` + `Sec`), `slice_code = 3` (`AltInc`), `intent_code = 2001` (`TimeSeries`), `descrip = "Blood-Libs NIfTI-1 Synthetic Brain Volume"` |
| Extender Frame | `348..352` | `4` B | `[1, 0, 0, 0]` (`has_extensions = true`) |
| TLV Extension #1 | `352..384` | `32` B | `esize = 32`, `ecode = 6` (`Comment`), 24B payload `"TR=2.0s;TE=30ms;FA=70deg"` |
| TLV Extension #2 | `384..416` | `32` B | `esize = 32`, `ecode = 20` (`BValue`), 24B payload `"b0=0;dir=3;synth=v1\0\0\0\0\0"` |
| 4D Voxel Payload | `416..295,328` | `294,912` B | `32 × 32 × 24 × 3 = 73,728` `Float32` LE voxels in Fortran column-major order (`x + 32*(y + 32*(z + 24*t))`). Every raw voxel is an exact dyadic multiple of `0.25` in `[-8.0, 360.0]`, so `raw * 0.5 + 16.0` is strictly positive and 100% IEEE-754 bit-exact across all compilers and targets. |

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Parse NIfTI-1 single-file object (`NiftiView.open_nifti1` in Blood; `InMemNiftiObject::from_reader` in Rust).
2. Fold header fields: `ndim`, `dim[1..=ndim]`, `datatype`, `bitpix`, `vox_offset`, `scl_slope` (f32 bits),
   `scl_inter` (f32 bits), `qform_code`, `sform_code`, `xyzt_units`, `slice_code`, `intent_code`,
   `pixdim[0..8]` (f32 bits), `quatern_b/c/d` + `qoffset_x/y/z` (`quatern_x/y/z` in `nifti 0.18.0`, f32 bits),
   `srow_x/y/z` (12 × f32 bits), and all `80` bytes of `descrip`.
3. Fold `extender[4]`, then each TLV extension in file order (`esize`, `ecode`, `data.len()`, `data` bytes),
   followed by `ext_count` (`2`).
4. Traverse all `73,728` voxels in canonical Fortran order, applying linear intensity scaling
   `scaled = raw * scl_slope + scl_inter` (identity when `scl_slope == 0`), and fold `scaled.to_bits() as u64`.
5. Fold `voxel_count` (`73,728`); if `h == REJECTED`, return `h ^ 1`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x75aa9ad8fd6a3f83`
- Dec: `8478759505233592195`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `nifti_neuro`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports** and **0 heap allocations**.
- **Rust `nifti 0.18.0` (`default-features = false`):** Uses exclusively pure-Rust runtime
  dependencies (`approx`, `bytemuck`, `byteordered`, `either`, `flate2` pure-Rust backend,
  `num-complex`, `num-derive`, `num-traits`, `quick-error`, `rgb`); dev-only OS crates (`tempfile`,
  `getrandom`, `rustix`) are not pulled into library builds. Parsing from `std::io::Cursor::new(data)`
  avoids `std::fs` and compiles to freestanding `wasm32-unknown-unknown` with **0 host imports**.
  Note that `InMemNiftiObject::from_reader` heap-allocates `descrip`, extension `Vec<u8>`s, and the
  294.9 KiB volume `Vec<u8>` (re-cast via `bytemuck::try_cast_vec`), whereas Blood `nifti_neuro`
  reads directly in place over `[u8]` with 0 heap allocations.
