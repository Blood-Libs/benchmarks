# 178-vdf-keyvalues Benchmark Workload (Valve Data Format / KeyValues v1 Text)

## Libraries Compared
- **Blood:** `vdf_keyvalues` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation streaming `vdf_keyvalues.VdfEventIter` (`VdfOptions.strict_vdf_rs()`, `@derive(Copy)`
  over `[u8]`) with stack-buffer unescaping (`VdfSpan.decode_into` into a reusable `[u8; 4096]`
  stack buffer) and fixed-depth (`[u64; 65]`) commutative object folding — **0 heap allocations**
  across the entire `one_call` on the real 235.44 KiB `fixture.bin` (proven by
  `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `keyvalues-parser` `0.2.4` (`CosmicHarper/vdf-rs`, MIT OR Apache-2.0, `default-features = false`,
  589K+ downloads) — `keyvalues_parser::parse(text)` returning `PartialVdf` (`bases: Vec<Cow<str>>`,
  `key: Cow<str>`, `value: Value::Str | Value::Obj(BTreeMap<Cow<str>, Vec<Value>>)`).

## Fixture (`fixture.bin`)
Deterministic binary stream (**241,092 bytes / 235.44 KiB**, SHA-256
`06c694bc11ea318a809080d26a8a360feb591d70a16a5f5751f6fe0ebb872373`) framed as
magic `"VDF1"` + `doc_count: u32_le (16)` followed by 16 length-prefixed UTF-8 VDF text records
`(doc_len: u32_le, bytes[doc_len])`:

| # | Document | Bytes | Profile |
|---|---|---:|---|
| 0 | `libraryfolders_primary.vdf` | 14,577 | Steam library folders, 6 drives, 504 apps, `\\`/`\"`/`\t`/`\n` escapes |
| 1 | `libraryfolders_secondary.vdf` | 14,572 | Secondary Steam library folders, 6 drives, 504 apps, comments |
| 2 | `appmanifest_730.acf` | 9,180 | CS2 Steam ACF manifest, 60 installed + 58 mounted depots, launch escapes |
| 3 | `appmanifest_570.acf` | 9,141 | Dota 2 Steam ACF manifest, 60 installed + 58 mounted depots |
| 4 | `appmanifest_440.acf` | 9,163 | TF2 Steam ACF manifest, 60 installed + 58 mounted depots |
| 5 | `config_workstation.vdf` | 13,682 | `#base` directives, 6-level `InstallConfigStore` -> `apps` hierarchy |
| 6 | `config_deck.vdf` | 13,722 | `#base` directives, 6-level `InstallConfigStore` -> `apps` hierarchy |
| 7 | `config_server.vdf` | 13,748 | `#base` directives, 6-level `InstallConfigStore` -> `apps` hierarchy |
| 8 | `gameinfo_hl2.txt` | 14,994 | Source `gameinfo.txt`, `#base`, unquoted tokens, heavy duplicate `game`/`file` keys |
| 9 | `gameinfo_cs2.txt` | 15,146 | Source `gameinfo.txt`, `#base`, unquoted tokens, heavy duplicate keys |
| 10 | `gameinfo_tf2.txt` | 14,885 | Source `gameinfo.txt`, `#base`, unquoted tokens, heavy duplicate keys |
| 11 | `items_game_slice_0.txt` | 18,474 | Source economy schema, 5-level nesting, duplicate `attribute` objects, `\r\n`/`\t`/`\"`/`\\` |
| 12 | `items_game_slice_1.txt` | 18,545 | Source economy schema, 5-level nesting, duplicate `attribute` objects |
| 13 | `items_game_slice_2.txt` | 18,542 | Source economy schema, 5-level nesting, duplicate `attribute` objects |
| 14 | `npc_abilities_0.txt` | 23,006 | Dota/Source `DOTAAbilities` with `#base`, multi-level `AbilitySpecial` blocks |
| 15 | `hudlayout_0.res` | 19,643 | Source VGUI `HudLayout.res`, 76 panels, duplicate `tag` entries, escapes |

Aggregate workload across all 16 documents: **13** `#base` directives, **1,424** objects (max nesting
depth **6**), **7,583** key-value pairs, **1,183** duplicate keys, and **1,455** escaped strings.

## Parity Checksum (FNV-1a 64-bit, Commutative per Object)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

Because `keyvalues_parser::Obj` stores entries in a `BTreeMap<Key, Vec<Value>>` sorted by key while
Blood `VdfEventIter` streams entries zero-alloc in document order, each object combines its child
`(key, value)` pair hashes commutatively via wrapping addition (`sum`), bitwise XOR (`xor`), and
entry count (`cnt`), preserving sensitivity to every key, value, duplicate pair, escape sequence, and
nesting level:

- `hash_key(b) = fold_bytes(mix(mix(FNV_OFFSET, 0x4b), b.len()), b)`
- `hash_str(b) = fold_bytes(mix(mix(FNV_OFFSET, 1), b.len()), b)`
- `hash_obj(cnt, sum, xor) = mix(mix(mix(mix(FNV_OFFSET, 2), cnt), sum), xor)`
- `hash_pair(kh, vh) = { p = mix(mix(FNV_OFFSET, kh), vh); mix(p, p >> 32) }`

For each record in `fixture.bin`:
1. Validate `"VDF1"` header, fold `n_docs` (`16`).
2. For each `(doc_len, blob)`: validate UTF-8, fold `doc_len`, parse VDF document, fold each `#base`
   path in order (`0x42`, `len`, bytes) + `base_count`, then fold `hash_pair(hash_key(root_key), hash_value(root_value))`.
3. Verify exact stream consumption (`pos == data.len()`) and fold `total_bytes`.

Independent JS wire oracle, strict `escaped.rs` + `BTreeMap` simulator, and Blood BIR VM
(`@budget(max_heap_allocs: 0)`) verified checksum (`one_call(fixture.bin)`):
- Hex: `0x9545967d6cc47107`
- Dec: `10756168750484189447`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `vdf_keyvalues`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `keyvalues-parser 0.2.4`:** with `default-features = false` (omitting optional `serde_core`),
  the only runtime dependency is `pest` (`memchr`, `thiserror`, `ucd-trie`) — pure Rust with no
  OS, filesystem, clock, or RNG calls — compiles freestanding to `wasm32-unknown-unknown` with
  **0 host imports**.
