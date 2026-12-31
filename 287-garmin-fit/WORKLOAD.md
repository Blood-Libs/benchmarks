# 287-garmin-fit Benchmark Workload (Garmin / ANT+ `.FIT` Chained Sports Activity Decode)

## Libraries Compared
- **Blood:** `garmin_fit` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  4x-unrolled 256-entry table FIT CRC-16 (`0xA001`) verification + zero-allocation
  streaming `FitStream` & `FieldIter` (`@derive(Copy)`, direct wire-offset definition
  slots supporting all 255 fields without heap allocation) + `lookup_field_scale`
  profile scale/offset/DateTime decoding — **0 heap allocations** across the entire
  195,320-byte `fixture.bin` (proven under `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `fitparser` `0.12.0` (`stadelmanma/fitparse-rs`, `MIT`, 164K+ crates.io
  downloads, crates.io VCS commit `7980f4599e01109aff3d0fc2dee1ae520cb4b6e5`) —
  `fitparser::de::from_bytes_with_options(data, &opts)` with
  `DecodeOption::ReturnNumericEnumValues` (validating header CRCs, data CRCs,
  definitions, compressed timestamps, developer data descriptions, and profile scaling).

## Fixture (`fixture.bin`)
Deterministic, 100% spec-compliant **chained 2-file Garmin `.FIT` binary**
(**195,320 bytes / 190.74 KiB**, SHA-256
`42004145df4b5f741646e8465fc608a5ccdc7713fe728363dc9f8dc0eb5e2a0d`, verified 2x identical
via `gen_fixture.mjs` with a deterministic Mulberry32 PRNG):

- **File 1 — Road Cycling Activity (`123,080` bytes, Little-Endian `arch = 0`, 14-byte header + CRC + trailing data CRC):**
  - `file_id`, `device_info` (scaled `software_version`, `battery_voltage`, NUL-padded UTF-8 strings), `sport`, `developer_data_id` (16-byte `Byte` UUID array), `field_description` (`core_temp`, `UInt16`, scale `10`), `event` (Timer Start & StopAll), **3,600 `record`** messages (GPS `position_lat`/`position_long`, `heart_rate`, `cadence`, scaled `distance`, `power`, scaled `grade`, `temperature`, scaled `enhanced_speed`, scaled `enhanced_altitude`, UTC `timestamp`, scaled developer field `core_temp`, plus realistic invalid-sentinel dropouts `0xFF`/`0xFFFF`), **4 `lap`**, `session`, and `activity`.
- **File 2 (Chained) — Trail Running Activity (`72,240` bytes, Big-Endian `arch = 1`, 14-byte header + CRC + trailing data CRC):**
  - `file_id`, `sport`, `event`, **2,700 `record`** messages alternating full-timestamp headers and **Compressed Timestamp Headers** (5-bit time offset rollover across 32-second boundaries), **600 `hrv`** messages (5-element `uint16` arrays scaled by `1000` with partial `0xFFFF` invalid sentinels), **3 `lap`**, `session`, and `activity`.
- **Totals:** `6,921` FIT data records and `67,865` valid decoded fields.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For every decoded data record in `one_call(fixture.bin)`:
1. Fold marker `0xF170` and `global_mesg_num` (`u16` as `u64`).
2. For each valid field (native fields in ascending field-number order, followed by developer field, followed by compressed timestamp `#253`):
   - Fold `field_num` (`u8` as `u64`).
   - Fold typed value:
     - `Invalid` -> tag `0`
     - Integer (`Enum`/`Byte`/`SInt*`/`UInt*`/`UInt*z`) -> tag `1` + `(val as i64) as u64`
     - `Timestamp` -> tag `2` + UTC Unix epoch seconds (`i64 as u64`)
     - `Float32`/`Float64` -> tag `3` + `(val as f64).to_bits()`
     - `String` -> tag `4` + byte length + UTF-8 bytes
     - `Array` -> tag `5` + element count + recursively folded elements
3. Fold `rec_fields` (valid field count of the record).
4. After all records, verify `record_count > 0`, fold `record_count` (`6,921`) and `total_fields` (`67,865`), and return `h` (`h ^ 1` if `h == REJECTED`).

Verified 100% bit-for-bit between the Blood BIR VM (`bench_kernel.one_call` on the complete
195,320-byte `fixture.bin` under `@budget(max_heap_allocs: 0)`) and the independent JS
oracle matching `fitparser 0.12.0`:
- Hex: `0xbef9c680f041d374`
- Dec: `13761248393496220532`

## WASM32 Compatibility Notes
- **Blood `garmin_fit` (`v0.1.0`):** `caps: []`, `0 unsafe`, zero external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `fitparser 0.12.0`:** Defines no optional Cargo features and unconditionally
  depends on `chrono = { version = "0.4", features = ["serde"] }` with default features
  enabled (pulling `clock` + `wasmbind` -> `wasm-bindgen` + `js-sys` host imports on
  `wasm32-unknown-unknown`) and uses `chrono::Local` in `Value::Timestamp(DateTime<Local>)`.
  Per `HARNESS.md` §1.5, Native Linux x86_64 benchmarks Blood vs Rust head-to-head while
  Blood freestanding WASM32 compiles and runs with **0 host imports** (Rust WASM32 is
  expected to classify as `wasm_rust_unsupported` due to `chrono`'s `wasm-bindgen` host
  imports).
