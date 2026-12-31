# 253-smbios-dmi Benchmark Workload (DMTF SMBIOS / DMI 3.6 Firmware Tables)

## Libraries Compared
- **Blood:** `smbios_dmi` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `smbios_dmi.SmbiosEntryPoint64.parse`, `SmbiosTableView`,
  `StructureIter`, `StringTableView` / `StringIter`, and typed views (`TypedStructureView`
  for Types 0, 1, 2, 3, 4, 7, 9, 11, 16, 17, 19, 32, 41, 43, and 127) — **0 heap allocations**
  across the entire `one_call` on the real 259.92 KiB `fixture.bin` (proven by
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `smbios-lib` `0.9.4` (crate name `smbioslib`, `jrgerber/smbios-lib`, MIT,
  2.59M+ downloads; `default-features = false`; pure-Rust runtime dependencies: `serde`,
  `serde_json`, `getopts`) — `SMBiosEntryPoint64::try_from`,
  `SMBiosData::from_vec_and_version`, `table.iter()`, and `raw.defined_struct()` across all
  matching `DefinedStruct` variants.

## Fixture (`fixture.bin`)
Deterministic `"SMB1"` binary bundle containing **120 complete DMTF SMBIOS 3.6 server
firmware tables** (**266,160 bytes / 259.92 KiB**, SHA-256
`53a78c369a1f9e42902ae1eab43a9091609638caa14d6914d005d9330a5e8be1`, verified 2× byte-identical):

- **Bundle header (8 bytes):** magic `"SMB1"` + `machine_count = 120` (`u32` LE).
- **Per-machine record (× 120):** `ep_len: u16` (`24`), `table_len: u32`, checksummed
  24-byte `_SM3_` 64-bit Entry Point (SMBIOS 3.6.0), followed by **27 SMBIOS structures**
  (**3,240 structures total** across all 120 servers):

| Count / Machine | Type | Structure | Highlights Exercised |
|---:|---:|---|---|
| 1 | 0 | BIOS Information | Vendor/version/date strings, standard `rom_size` (`64 KiB * (n+1)`) & `0xFF -> extended_rom_size` (32/64 MiB), characteristics, UEFI/VM ext flags |
| 1 | 1 | System Information | Manufacturer/product/version/serial/SKU/family, unique 16B SMBIOS 2.6+ mixed-endian UUID (`time_low`, `time_mid`, `time_hi_and_version`), wake-up type |
| 1 | 2 | Baseboard Information | 6 DMI strings, feature flags, chassis handle, board type |
| 1 | 3 | System Enclosure / Chassis | Lock-present bit, 5 strings incl. SKU, bootup/power/thermal/security states, OEM dword, U height, power cords |
| 2 | 4 | Processor Information | Dual-socket CPUs, 6 strings, 8B Processor ID, clocks/speeds, L1/L2/L3 handles, `family=0xFE -> family2`, and `core_count/thread_count=0xFF -> core_count2/thread_count2` (288C/576T on every 5th node) |
| 3 | 7 | Cache Information | L1 (1 KiB units), L2 (64 KiB bit-15 units), L3 (`0xFFFF -> max_size2` 64 KiB bit-31 units) |
| 2 | 9 | System Slots | PCIe Gen5 x16 slots, 2B slot ID, segment/bus/device/function |
| 1 | 11 | OEM Strings | Count + iteration over 3 OEM strings |
| 1 | 16 | Physical Memory Array | `0x80000000 -> extended_maximum_capacity` (2 TiB / 4 TiB), ECC, device count |
| 8 | 17 | Memory Devices | 6× DDR5 64/128 GiB DIMMs (`0x7FFF -> extended_size`) + 2× DDR4 16 GiB DIMMs, 6 strings/DIMM, speeds, rank, voltages |
| 1 | 19 | Memory Array Mapped Addr | 64-bit `0xFFFF_FFFF -> extended_starting/ending_address` |
| 1 | 32 | System Boot Information | 10-byte boot status array |
| 2 | 41 | Onboard Devices Extended | Ethernet & VGA devices, enabled bit, PCI segment/bus/dev/fn |
| 1 | 43 | TPM Device | 4B TCG vendor ID, TPM 2.0 major/minor, firmware versions 1 & 2, description, characteristics, OEM dword |
| 1 | 127 | End-of-Table | Explicit table termination marker |

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Validate `"SMB1"` header and fold `machine_count` (`120`).
2. For each machine:
   - Parse and checksum-validate the 24-byte `_SM3_` Entry Point; fold `major`, `minor`,
     `docrev`, `table_max_size`, and `table_address`.
   - Iterate all structures in the SMBIOS table; fold `(struct_type, length, handle)`,
     dispatch into each typed structure variant, and fold all scalar fields, resolved
     extended capacities/core-counts/cache-sizes, raw UUID/Processor-ID/TPM-Vendor-ID bytes,
     and all string fields (`mix(h, bytes.len())` followed by `fold_bytes(h, bytes)`).
   - Fold per-machine structure count (`27`).
3. Fold total structure count (`3,240`); if `h == REJECTED`, return `h ^ 1`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x0260b3190d4537cb`
- Dec: `171333706018273227`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `smbios_dmi`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports** and **0 heap
  allocations** across the entire workload.
- **Rust `smbios-lib 0.9.4`:** Declares no optional `[features]` table in `Cargo.toml`;
  all platform OS dependencies (`libc`, `core-foundation`, `io-kit-sys`, `mach2`) are
  strictly `cfg`-gated to Windows/macOS/iOS, while Linux/Unix/Windows/macOS platform
  modules are `cfg`-gated in `src/lib.rs`. On `wasm32-unknown-unknown`, only pure-Rust
  crates (`serde`, `serde_json`, `getopts`) are linked, and in-memory parsing via
  `SMBiosEntryPoint64::try_from(ep.to_vec())` + `SMBiosData::from_vec_and_version(...)`
  avoids all filesystem calls and compiles to freestanding `wasm32-unknown-unknown` with
  **0 host imports**. Note that `smbios-lib 0.9.4` heap-allocates `Vec<u8>` copies per
  structure (`UndefinedStruct.fields`, `SMBiosStringSet` splitting into `Vec<Vec<u8>>`, and
  `String::from_utf8` per string field lookup), whereas Blood `smbios_dmi` slices in place
  with 0 heap allocations.
