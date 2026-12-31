# 135-can-dbc Benchmark Workload (Vector CANdb++ `.dbc` Multi-Domain Database Parsing)

## Libraries Compared
- **Blood:** `can_dbc` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  single-pass zero-allocation-per-token `[u8]` scanner and recursive-descent parser
  (`can_dbc.parse_dbc_bytes`).
- **Rust:** `can-dbc` `12.0.0` (`oxibus/can-dbc`, `default-features = false`) —
  Pest-based DBC parser (`std::str::from_utf8` + `str::parse::<can_dbc::Dbc>`).

## Fixture (`fixture.bin`)
Deterministic `u32 BE` length-prefixed UTF-8 stream (**154,778 bytes** / **151.15 KiB**,
SHA-256 `f34311b5b5691e5d60af3efbe182b224370a99c22dbbe670ebcea229632ff63b`) containing
**4 realistic automotive Vector CANdb++ `.dbc` databases**:

1. **Powertrain** (`v2.4.1`, CAN 8B): 6 ECUs, 40 messages (Standard 11-bit + Extended 29-bit), cyclic frames, multiplexers, `BO_TX_BU_`, `SIG_GROUP_`, `SG_MUL_VAL_`.
2. **ADAS_Perception** (`v3.1.0`, CAN FD 16/32/64B): 7 ECUs, 40 messages, IEEE `f32`/`f64` (`SIG_VALTYPE_ 1/2`), radar/camera fusion signals, multiplexers.
3. **Battery_BMS** (`v4.0.2`, CAN FD 16/32/64B): 8 ECUs, 40 messages (predominantly Extended 29-bit CAN IDs with `0x80000000`), cell banks, `SIG_VALTYPE_ 1/2`, multiplexers.
4. **Chassis_Dynamics** (`v1.9.5`, CAN 8B): 7 ECUs, 40 messages (Extended 29-bit + Standard 11-bit), wheel speed / IMU / brake / suspension frames.

**Totals across the 4 databases:**
- **160** `BO_` messages (Standard 11-bit & Extended 29-bit with `0x80000000`, real ECU & `Vector__XXX` placeholder transmitters)
- **1,144** `SG_` signals (Intel `@1` & Motorola `@0`, signed `-` & unsigned `+`, plain & multiplexed `M`/`mN`, binary-exact power-of-2 factors & offsets, 0–2 ECU receivers)
- **352** `CM_` comments (database, node, message, and single/multiline signal comments)
- **28** `BA_DEF_` definitions (`STRING`, `HEX`, `INT`, `ENUM`, `FLOAT`) + **28** `BA_DEF_DEF_` defaults + **352** `BA_` values (database, node, message, signal)
- **250** `VAL_` signal enumerations
- **26** `SIG_VALTYPE_` IEEE-754 `f32`/`f64` entries
- **24** `BO_TX_BU_` multi-transmitter entries
- **40** `SIG_GROUP_` signal groups
- **64** `SG_MUL_VAL_` extended multiplexing range mappings

All `factor` and `offset` numbers are binary-exact IEEE-754 values (powers of two and exact dyadic fractions such as `0.0625`, `0.00390625`, `-12.5`, `64.25`) so `f64::to_bits()` matches bit-for-bit across JavaScript, Blood, and Rust.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

Helpers:
- `mix(h, v) = (h ^ v).wrapping_mul(FNV_PRIME)`
- `fold_str(h, s) = fold_bytes(mix(h, s.len()), s.as_bytes())`

For each `one_call(data)`:
1. Read each `u32 BE` length-prefixed `.dbc` document from `data` (rejecting empty stream, truncated frames, invalid UTF-8, or parse errors with `REJECTED`).
2. Parse the `.dbc` document into a full `Dbc` AST.
3. Fold into the running FNV-1a 64-bit hash in order:
   - `version` string
   - `nodes.len()` and every `BU_` node name
   - `messages.len()` and for each `BO_` message:
     - `id.raw()` (`u32` including bit 31 for Extended 29-bit IDs), `name`, `size`, transmitter (`0` for `None` / `Vector__XXX`, or `1` + name for `Some`), `signals.len()`
     - for each `SG_` signal: `name`, multiplexer indicator tag (`0=Plain`, `1=Multiplexor`, `2+val=MultiplexedSignal`, `3+val=MultiplexorAndMultiplexedSignal`), `start_bit`, `size`, byte order (`0=BigEndian`, `1=LittleEndian`), value type (`0=Signed`, `1=Unsigned`), `factor.to_bits()`, `offset.to_bits()`, `unit`, `receivers.len()`, and every receiver name
   - Section counts: `comments.len()`, `attribute_definitions.len()`, `attribute_defaults.len()`, total `BA_` values (`database + node + message + signal + env`), `value_descriptions.len()`, `signal_extended_value_type_list.len()`, `message_transmitters.len()`, `signal_groups.len()`, `extended_multiplex.len()`
4. Mix the final document count (`4`).

Verified oracle & Blood BIR VM expected checksum (`one_call(fixture.bin)`):
- Hex: `0x98b0a5167ade0e6f`
- Dec: `11002475405635358319`

## WASM32 Compatibility
- **Blood (`can_dbc` v0.1.0):** `caps: []`, `0 unsafe`, `0` external dependencies -> freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust (`can-dbc` 12.0.0):** `default-features = false` disables `serde` and `can-dbc`'s `encodings` re-export, leaving `can-dbc-pest` `0.8.3` (`pest` + `pest_derive`) and `thiserror` `2.x` -> pure Rust parsing targeting freestanding `wasm32-unknown-unknown` with **0 host imports**.
