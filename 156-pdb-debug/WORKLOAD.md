# 156-pdb-debug Benchmark Workload (Microsoft PDB / MSF v7.00 Full Info + DBI Modules + TPI Types + Global Symbols Decode)

## Libraries Compared
- **Blood:** `pdb_debug` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `PdbView.open` + `PdbInfo.parse` + `DbiStream.parse` (`ModuleIter`) +
  `TpiStream.parse` (`TypeIter`, `FieldIter`, `ArgListIter`, `ArrayDimIter`) +
  `SymbolIter` — **0 heap allocations** across the entire `one_call` on the real
  237,568-byte `fixture.bin` (verified by `@budget(max_heap_allocs: 0)` in BIR VM).
- **Rust:** `pdb` `0.8.0` (`willglynn/pdb`, MIT OR Apache-2.0, 8.5M+ downloads on crates.io) —
  `pdb::PDB::open(Cursor::new(data))` + `pdb_information()` + `debug_information()` +
  `modules()` + `type_information()` (`TypeData` + `FieldList`) + `global_symbols()`
  (`SymbolData`).

## Fixture (`fixture.bin`)
Deterministic MSF v7.00 `.pdb` image (**237,568 bytes / 232.00 KiB**, `58` blocks of
`4096` bytes, SHA-256 `d9feca74dd9a28f203deebc707bc54b2d84eadefe57e5ac2c566a6e7de56e6a5`):

- **Stream 0 (Old Directory):** `0` bytes.
- **Stream 1 (PDB Info):** `48` bytes (`VC70 = 20000404`, signature `0x6688aacc`, `age = 3`,
  16-byte GUID, valid empty Named Streams Hash Table).
- **Stream 2 (TPI):** `102,468` bytes (`56`-byte V80 header + **`800` CodeView Type Records**
  covering `LF_MODIFIER`, `LF_POINTER`, `LF_ARGLIST`, `LF_PROCEDURE`, `LF_BITFIELD`,
  `LF_ARRAY`, `LF_FIELDLIST` with `LF_MEMBER`/`LF_ENUMERATE`/`LF_STMEMBER`/`LF_BCLASS` and
  `0xF1..0xF3` padding, `LF_ENUM`, `LF_STRUCTURE`, `LF_CLASS`, `LF_UNION`, and `LF_MFUNCTION`).
- **Stream 3 (DBI):** `7,272` bytes (`64`-byte `NewDBIHdr` with `machine = 0x8664` AMD64,
  `sym_record_stream = 5`, `global_symbol_stream = 6`, `public_symbol_stream = 7`, + **`40`
  `ModInfo` entries** aligned to 4-byte boundaries).
- **Stream 4 (IPI):** `56` bytes (valid empty IPI V80 header).
- **Stream 5 (`SymRecordStream`):** `93,084` bytes (**`1,200` CodeView Symbol Records**
  covering `S_PUB32`, `S_GDATA32`, `S_LDATA32`, `S_GPROC32`, `S_LPROC32`, `S_UDT`, and
  `S_CONSTANT` with signed & unsigned Numeric Leaves, all 4-byte aligned).
- **Stream 6 & Stream 7:** empty placeholder hash streams (`pdb 0.8.0`'s `global_symbols()`
  reads directly from `dbi.symbol_records_stream` = Stream 5).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. **Stream 1 (PDB Info):** fold `signature`, `age`, all 16 RFC-4122 GUID bytes
   (`uuid::Uuid::as_bytes()` == `PdbInfo.guid_rfc4122()`), iterate named streams, fold `named_count`.
2. **Stream 3 (DBI):** verify `MachineType::Amd64`, fold `0x8664`, `dbi.age`, iterate all `40`
   modules folding `(module_name.len, module_name, object_file_name.len, object_file_name)` and
   `mod_count`.
3. **Stream 2 (TPI):** fold `tpi.len()`, iterate all `800` CodeView Type Records folding
   `(type_index, raw_kind)` plus all decoded fields of every `TypeData` variant (including
   every `ArgumentList` argument, every `Array` dimension, and every `FieldList` member /
   enumerate / static member / base class entry) and `type_count`.
4. **Stream 5 (Global Symbols):** iterate all `1,200` CodeView Symbol Records folding
   `(symbol_index_offset, raw_kind)` plus all decoded fields of `Public`, `Data`, `Procedure`,
   `UserDefinedType`, and `Constant` (including Numeric Leaf values) and `sym_count`.
5. Guard against `REJECTED`: `if h == REJECTED { h ^ 1 } else { h }`.

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x5d1e10b66f21d291`
- Dec: `6709818870563197585`

## WASM32 Compatibility
- **Blood (`pdb_debug` `v0.1.0`):** `caps: []`, `0 unsafe`, `0` external dependencies — compiles
  to freestanding `wasm32-unknown-unknown` with **0 host imports** and runs `one_call(fixture.bin)`
  with **0 heap allocations**.
- **Rust (`pdb` `0.8.0`):** Runtime dependencies are `fallible-iterator 0.2`, `scroll 0.11`, and
  `uuid 1.0` (default `std` feature only — no `v4`/`getrandom`, no I/O, no threads) — 100% pure
  Rust compiling to freestanding `wasm32-unknown-unknown` with **0 host imports**.
