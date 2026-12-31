# 132-snmp-ber Benchmark Workload (ASN.1 BER + SNMP v1 / v2c / v3 USM Decode)

## Libraries Compared
- **Blood:** `snmp_ber` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `snmp_ber.parse_snmp`, `snmp_ber.Oid.iter`, `snmp_ber.BerReader`.
- **Rust:** `snmp-parser` `0.11.0` (`rusticata/snmp-parser`, `default-features = false`) —
  `snmp_parser::parse_snmp_generic_message` and `asn1_rs::Oid::iter` over `&[u8]`.

## Fixture (`fixture.bin`)
Deterministic `u16 BE` length-prefixed binary stream (**156,273 bytes**, SHA-256
`78d78a7d124eed4ab73cecbf39ea9ebc352ef0dabf2a6f43900fbb6090849200`) containing **600 real ASN.1 BER
SNMP packets** across all three protocol versions:
- **150× SNMPv1 (`version = 0`, 32,489 wire bytes):**
  - 30× `GetRequest` (`[0]`, 6–9 `Null` VarBinds)
  - 90× `GetResponse` (`[2]`, 6–10 VarBinds covering signed `Integer`, `OctetString`, `Oid`,
    `IpAddress`, `Counter32`, `Gauge32`, `TimeTicks`, `Null`, `Opaque`, plus `ErrorStatus` `0..=5`)
  - 30× `TrapV1` (`[4]`, `enterprise` OID, `agent_addr`, all 7 `GenericTrap` values `0..=6`,
    `specific_trap`, `timestamp`, 6–8 VarBinds)
- **250× SNMPv2c (`version = 1`, 63,534 wire bytes):**
  - 40× `GetBulkRequest` (`[5]`, `non_repeaters`, `max_repetitions`, 8–10 VarBinds)
  - 150× `Response` (`[2]`, 8–12 VarBinds covering full RFC 1902 SMIv2 including 64-bit `Counter64` with
    both `< 2^63` and `>= 2^63` 9-byte BER encodings, `UInteger32`, `Opaque`, and SNMPv2
    exceptions `NoSuchObject`, `NoSuchInstance`, `EndOfMibView`, plus RFC 3416 `ErrorStatus` `0..=18`).
    *(Note: RFC 1442 `NsapAddress` `[APPLICATION 5]` (`0x45`), deprecated in RFC 1902, is tested in
    `snmp_ber`'s own test suite but omitted from the cross-language benchmark fixture because
    `snmp-parser 0.11.0` `src/snmp.rs:321` checks `choice.tag() == Tag::Null` without checking
    `Class::Universal`, misclassifying `[APPLICATION 5]` as `VarBindValue::Unspecified`.)*
  - 35× `TrapV2` (`[7]`, RFC 3416 `sysUpTime.0` + `snmpTrapOID.0` + 6–9 VarBinds)
  - 25× `InformRequest` (`[6]`, RFC 3416 `sysUpTime.0` + `snmpTrapOID.0` + 6–9 VarBinds)
- **200× SNMPv3 (`version = 3`, 59,050 wire bytes, all `SecurityModel::USM = 3`):**
  - 145× plaintext `ScopedPdu` (`NoAuthNoPriv` and `AuthNoPriv`, `context_engine_id`, `context_name`):
    - 80× `Response` (`[2]`, 8–12 VarBinds)
    - 35× `GetBulkRequest` (`[5]`, 6–10 VarBinds)
    - 30× `Report` (`[8]`, USM stats OIDs + payload VarBinds)
  - 55× encrypted `ScopedPdu` (`AuthPriv`, `msgFlags` bit `0x02`, full USM engine/boots/time/user/auth/priv
    parameters + 96–224 byte ciphertext payload)

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Iterate all 600 `u16 BE`-framed BER packets in `fixture.bin`, validating exact packet length and
   exact end-of-stream consumption (`pos == data.len()`).
2. Auto-detect version and decode via `snmp_ber.parse_snmp` (Blood) / `snmp_parser::parse_snmp_generic_message`
   (Rust), verifying zero trailing bytes inside each packet.
3. Fold into the running 64-bit FNV-1a accumulator:
   - Version (`0`, `1`, `3`)
   - For v1/v2c: `community` (length + UTF-8 bytes) and decoded PDU
   - For v3: `HeaderData` (`msg_id`, `msg_max_size`, `msg_flags`, `msg_security_model`),
     `SecurityParameters` (USM `engine_id`, `boots`, `time`, `user_name`, `auth_params`, `priv_params`),
     and `ScopedPduData` (`Plaintext`: `context_engine_id`, `context_name`, PDU; `Encrypted`: ciphertext)
   - For every PDU: PDU tag (`0..=8`), `request_id` / `error_status` / `error_index` or
     `non_repeaters` / `max_repetitions` or `TrapV1` fields (`enterprise` OID arcs, `agent_addr`,
     `generic_trap`, `specific_trap`, `timestamp`), followed by `var_binds.len()` and every `VarBind`
     (decoded `u64` OID arcs + arc count + SMI value discriminant `1..=16` + typed value/payload bytes).
4. Mix final packet count (`600`).

Independent JS wire oracle and Blood BIR VM verified expected checksum (`one_call(fixture.bin)`):
- Hex: `0xab01ed8ec5ec9850`
- Dec: `12322391252924143696`

## WASM32 Compatibility
Both Blood `snmp_ber` (`caps: []`, `0 unsafe`) and Rust `snmp-parser` `0.11.0`
(`default-features = false`, depending solely on pure-Rust `asn1-rs`, `nom`, `rusticata-macros`,
and `thiserror`) compile cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
