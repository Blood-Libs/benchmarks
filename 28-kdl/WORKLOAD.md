# 28-kdl Benchmark Workload (KDL v2.0.0 Parse + Tree Walk + Format-Preserving Roundtrip)

## Libraries Compared
- **Blood:** `kdl` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `kdl.parse`, recursive AST walk, `kdl.to_string`.
- **Rust:** `kdl` `6.7.1` (`kdl-org/kdl-rs`, `default-features = false`) — `str::parse::<KdlDocument>`, recursive AST walk, `doc.to_string()`.

## Fixture (`fixture.bin`)
30 realistic KDL v2.0.0 configuration documents separated by `\0` (~58 KiB total), covering nested blocks, type annotations, line & nested block comments, slashdashes (`/-` on nodes and entries), bare identifiers, quoted escaped strings, raw strings (`#"..."#`), multiline dedented strings (`"""..."""`), decimal/hex/octal/binary integers with `_`, floats, `#true`/`#false`/`#null`.

## Parity Checksum (FNV-1a 64-bit)
For each document:
1. Parse into a format-preserving `KdlDocument`.
2. Recursively walk all nodes, entries, type annotations, property names, values, and child blocks, folding every field into FNV-1a (`0x0100_0000_01b3`).
3. Serialize back with `to_string()` and verify exact byte-for-byte format-preserving roundtrip (`serialized == original`).
