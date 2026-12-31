# 148-modbus-wire Benchmark Workload (Modbus TCP / RTU / ASCII Server Frame Processing & Wire Response Generation)

## Libraries Compared
- **Blood:** `modbus_wire` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `ModbusStorageSmall.process_request_frame` (direct-write MBAP TCP, 256-entry LUT CRC-16/MODBUS
  RTU, and single-pass uppercase-hex + LRC ASCII). The entire 1,500-frame workload — including
  constructing the 1,000-slot PLC storage and generating all 1,500 wire responses — executes with
  **0 heap allocations**, mechanically proved by `@budget(max_heap_allocs: 0)` on `one_call`.
- **Rust:** `rmodbus` `0.13.0` (`default-features = false, features = ["alloc"]`, Apache-2.0) —
  `ModbusStorageSmall`, `ModbusFrame::new` + `parse` + `process_read`/`process_write` +
  `finalize_response`, `parse_ascii_frame`, `generate_ascii_frame`. Reusable pre-allocated
  `Vec<u8>` response and ASCII output buffers keep the per-frame hot loop allocation-free.

## Fixture (`fixture.bin`)
Deterministic `(proto: u8 [0=TCP, 1=RTU, 2=ASCII], len: u16_be, frame_bytes)` binary stream
(**156,606 bytes** / `152.94 KiB`, SHA-256
`eb35cd0b8ffbc5b4b4a15b6d7ffb61401ed75a8964445aed22682d9a5f5083ef`) containing **1,500 realistic
Modbus SCADA/PLC request frames** targeting Unit ID `1`:
- **600 Modbus TCP** requests (7-byte MBAP header, `proto_id = 0`, `6 <= length <= 250`)
- **600 Modbus RTU** requests (valid Little-Endian CRC-16/MODBUS `0xA001`)
- **300 Modbus ASCII** requests (valid `:` + uppercase hex + 2's-complement LRC + `\r\n`)

Function-code mix (interleaved writes immediately followed by reads across a shared 1,000-slot
PLC register map):
- `FC10` `WriteMultipleRegisters`: 450 frames (76–120 registers per write)
- `FC03` `ReadHoldingRegisters`: 360 frames (16–120 registers per read)
- `FC0F` `WriteMultipleCoils`: 225 frames (560–960 LSB-first packed coils per write)
- `FC01` `ReadCoils`: 150 frames (32–760 coils per read)
- `FC04` `ReadInputRegisters`: 150 frames (12–120 registers per read)
- `FC02` `ReadDiscreteInputs`: 75 frames (48–800 discretes per read)
- `FC05` `WriteSingleCoil`: 30 frames
- `FC06` `WriteSingleRegister`: 30 frames
- Exception PDUs (`0x80 | fc`): 30 frames (`10` `IllegalFunction 0x01`, `10` `IllegalDataAddress 0x02`, `10` `IllegalDataValue 0x03`)

## Wire-for-Wire Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Initialize a deterministic 1,000-slot PLC storage (`coils[i] = ((i*7+3)%5)<2`,
   `discretes[i] = ((i*11+5)%7)<3`, `holdings[i] = (i*257+0x1357)&0xFFFF`,
   `inputs[i] = (i*521+0x2468)&0xFFFF`).
2. Iterate all 1,500 request frames, decoding MBAP/CRC-16/ASCII-LRC, mutating/reading the shared
   storage, and serializing all **1,500 complete wire response frames** (`104,053` total wire
   response bytes, including MBAP headers, Little-Endian CRC-16, and uppercase-hex ASCII+LRC+CRLF).
3. For each response frame: fold `proto` (`0/1/2`), `resp_wire.len()`, and **every single byte** of
   `resp_wire` into FNV-1a 64-bit.
4. At exact end-of-stream (`pos == data.len()`), fold `frame_count` (`1500`).

Independent JS wire oracle & Blood BIR VM verified expected checksum (`one_call(fixture.bin)`):
- Hex: `0x313b5036b4befaa3`
- Dec: `3547517327375268515`

## WASM32 Compatibility
Both Blood `modbus_wire` (`caps: []`, `0 unsafe`, 0 external deps) and Rust `rmodbus 0.13.0`
(`default-features = false, features = ["alloc"]`, `#![no_std]` + `alloc`, sole dependency
`ieee754 0.2.6`) target freestanding `wasm32-unknown-unknown` with **0 host imports**.
