# 153-npy-tensor Benchmark Workload (NumPy `.npy` v1.0 & v2.0 Multi-DType Tensor Decode)

## Libraries Compared
- **Blood:** `npy_tensor` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation streaming `PlainNpyView.parse` + `@derive(Copy)` typed element iterators
  (`F32Iter`, `F64Iter`, `I32Iter`, `U64Iter`, `I16Iter`, `U8Iter`, `BoolIter`), proven
  `@budget(max_heap_allocs: 0)` across the entire 148.8 KiB / 54,272-element `one_call` pass
  in the Blood BIR VM.
- **Rust:** `npyz` `0.9.1` (`ExpHP/npyz`, MIT, 9.5M+ crates.io downloads,
  `default-features = false`) — canonical `npyz::NpyFile::new(slice)` -> `file.shape()`,
  `file.order()`, `file.len()`, `file.dtype()` -> `file.data::<T>()` streaming iterator.

## Fixture (`fixture.bin`)
Deterministic `u32_be` length-prefixed binary stream (**148,776 bytes** / **145.29 KiB**, SHA-256
`6670dd79589dc96a09b3708c087c36b00074c4b348e68e4ee5b3f118cd27988c`) containing **10 canonical
64-byte-aligned NumPy `.npy` files** (7 NEP-1 v1.0 + 3 NEP-1 v2.0; 6 C-order + 4 Fortran-order;
Little-Endian & Big-Endian) totaling exactly **54,272 decoded elements**:

| # | DType | Shape | Order | Version | Elements | Payload Bytes |
|---|---|---|---|---|---:|---:|
| 0 | `<f4` (f32 LE) | `(64, 64)` | C | v1.0 | 4,096 | 16,384 |
| 1 | `<f4` (f32 LE) | `(128, 32)` | Fortran | v1.0 | 4,096 | 16,384 |
| 2 | `>f8` (f64 BE) | `(64, 32)` | C | v1.0 | 2,048 | 16,384 |
| 3 | `>f8` (f64 BE) | `(32, 32)` | Fortran | v2.0 | 1,024 | 8,192 |
| 4 | `<i4` (i32 LE) | `(64, 64)` | C | v1.0 | 4,096 | 16,384 |
| 5 | `<i4` (i32 LE) | `(128, 32)` | Fortran | v2.0 | 4,096 | 16,384 |
| 6 | `>u8` (u64 BE) | `(64, 32)` | C | v2.0 | 2,048 | 16,384 |
| 7 | `<i2` (i16 LE) | `(128, 64)` | C | v1.0 | 8,192 | 16,384 |
| 8 | `|u1` (u8) | `(256, 64)` | C | v1.0 | 16,384 | 16,384 |
| 9 | `|b1` (bool) | `(128, 64)` | Fortran | v1.0 | 8,192 | 8,192 |
| **Total** | **7 dtypes** | **10 tensors** | **C & F** | **v1.0 & v2.0** | **54,272** | **147,456** |

Total stream size: `147,456` payload bytes + `1,280` header bytes (`10 × 128 B`, every header
`(preamble + header_len) % 64 == 0`) + `40` framing bytes (`10 × u32_be`) = **148,776 bytes**.

### Exact Bit-Parity Design
- Every `<f4` value is an exact finite dyadic fraction in `[-2048.0, +2047.9375]` (step `1/16`),
  and every `>f8` value is an exact finite dyadic fraction in `[-16384.0, +16383.984375]`
  (step `1/64`), with no NaNs, infinities, subnormals, or negative zeros — guaranteeing
  bit-identical `to_bits()` across Blood, Rust `npyz 0.9.1`, and the independent JavaScript oracle.
- Signed integers (`i32`, `i16`) are zero-extended from their unsigned bit representation
  (`(x as u32) as u64`, `(x as u16) as u64`) identically in Blood, Rust, and JS.
- Boolean bytes (`|b1`) are strictly `{0, 1}`, validated per byte by both Blood `BoolIter` and
  Rust `npyz::NpyReader<bool, _>`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `u32_be`-framed `.npy` file in `fixture.bin`:
1. Fold `file_len`, `ndim`, each `shape[axis]`, `fortran_order` (`0` or `1`), and `element_count`.
2. Fold dtype tag (`1=<f4`, `2=>f8`, `3=<i4`, `4=>u8`, `5=<i2`, `6=|u1`, `7=|b1`), then stream
   all decoded elements folding `x.to_bits() as u64` (`f32`), `x.to_bits()` (`f64`),
   `(x as u32) as u64` (`i32`), `x` (`u64`), `(x as u16) as u64` (`i16`), `x as u64` (`u8`), or
   `0/1` (`bool`).
3. Verify `decoded_count == element_count` and fold `decoded_count`.
4. At EOF verify `file_count > 0` and fold `total_elements` (`54272`) and `file_count` (`10`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x36737455af0838e2`
- Dec: `3923607611727427810`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `npy_tensor`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `npyz 0.9.1`:** with `default-features = false`, optional `npz`/`zip`, `derive`,
  `half`, `complex`, and `arrayvec` features are disabled. Remaining crates (`byteorder`,
  `py_literal`, `num-bigint`) are 100% pure Rust with **0 host imports** on freestanding
  `wasm32-unknown-unknown`.
