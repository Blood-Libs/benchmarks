# Benchmark Workload — `321-miniz-oxide` (Blood `v0.0.26` vs Rust `1.101`)

Anti-cheat native Linux x86-64 and freestanding `wasm32-unknown-unknown`
benchmark comparing pure Blood `miniz_oxide` (`v0.1.0`, `caps: []`, `0 unsafe`,
zero-allocation `InflateScratch` + `DeflateScratch`) against upstream Rust
`miniz_oxide 0.9.1` (`default-features = false, features = ["with-alloc"]`,
`#![no_std]` + `alloc`, `0` WASM host imports).

## Fixture (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (zero `Math.random()`, zero
wall-clock timestamps).

- **Magic / Version:** `"MZ01"`, `version = 1`
- **Size:** `93,841` bytes
- **SHA-256:** `abf878c4c0b88fec26a5d6b0ae103ffe74c54f396fe877565fc72bc4cde35e6a`
- **Oracle `one_call` checksum:** `0x8f63df0c5ac25f97`

### Phase 1 — Pre-Compressed Inflate (`8` streams, `32,078 B` -> `122,928 B`)

Real Node.js `zlib` (`deflateRawSync` / `deflateSync`) bitstreams exercising
stored (`BTYPE=00`), fixed Huffman (`BTYPE=01`), and dynamic Huffman (`BTYPE=10`)
blocks across levels `0`, `1`, `6`, and `9`:

1. `json_16k_zlib_l6` (`16 KiB` JSON API payloads, zlib level 6)
2. `code_16k_raw_l6` (`16 KiB` Rust/Blood source text, raw DEFLATE level 6)
3. `html_20k_zlib_l9` (`20 KiB` HTML access logs, zlib level 9)
4. `rle_20k_raw_l1` (`20 KiB` repetitive telemetry & RLE bursts, raw DEFLATE level 1)
5. `fixed_48b_raw_l6` (`48 B` short text, raw DEFLATE fixed Huffman)
6. `stored_4k_zlib_l0` (`4 KiB` random binary, zlib stored block level 0)
7. `incomp_8k_raw_l6` (`8 KiB` incompressible PRNG binary, raw DEFLATE level 6)
8. `mixed_36k_zlib_l6` (`36 KiB` multi-block mixed corpus with 32 KiB max-distance match, zlib level 6)

### Phase 2 — Deflate + Lossless Round-Trip Inflate (`5` streams, `61,440 B` raw)

Both Blood and Rust compress identical raw corpora at levels `1` and `6` across
raw DEFLATE and zlib, assert compression-ratio sanity bounds (`clen < raw_len`
for compressible payloads, `clen <= raw_len + 64` for incompressible data),
decompress their own output back, verify byte-for-byte equality with `raw`, and
fold the verified plaintext bytes into FNV-1a:

1. `rt_json_12k_raw_l1` (`12 KiB` JSON API text, raw DEFLATE level 1, compressible)
2. `rt_code_12k_zlib_l6` (`12 KiB` source code, zlib level 6, compressible)
3. `rt_html_16k_raw_l6` (`16 KiB` HTML access logs, raw DEFLATE level 6, compressible)
4. `rt_rle_12k_zlib_l1` (`12 KiB` repetitive telemetry, zlib level 1, compressible)
5. `rt_rand_8k_raw_l6` (`8 KiB` incompressible PRNG binary, raw DEFLATE level 6, stored fallback)

### Phase 3 — Malformed Stream Rejection (`12` invalid streams)

6 malformed raw DEFLATE streams (empty, `BTYPE=3`, bad stored `NLEN`, `HLIT > 286`,
incomplete code-length tree, distance before output window) and 6 malformed zlib
streams (empty, bad `CM`, invalid window `> 32 KiB`, bad `FCHECK`, `FDICT` set,
Adler-32 mismatch). Both engines hash the exact boolean `ok` status (`0` for
rejection) into FNV-1a.

## Checksum Formula (Bit-Exact FNV-1a 64-bit)

```text
h = 0xcbf29ce484222325
for item in phase1_inflate:
    out = decompress(item.is_zlib, item.comp)   # require Done && len == expect_len
    h = fold_bytes(mix(h, out.len), out)
for item in phase2_roundtrip:
    comp = compress(item.is_zlib, item.level, item.raw)
    check sanity bound on comp.len
    out = decompress(item.is_zlib, comp)        # require Done && out == item.raw
    h = fold_bytes(mix(mix(h, 1), out.len), out)
for item in phase3_invalid:
    ok = 1 if decompress(item.is_zlib, item.bad) == Done else 0
    h = mix(h, ok)
h = mix(mix(mix(h, n_inflate), n_roundtrip), n_invalid)
return h ^ 1 if h == 0xdead_beef_dead_beef else h
```

Both Blood and Rust allocate their reusable scratchpads/compressor states once
per `run_kernel` call so the benchmark measures pure codec throughput without
per-call allocator noise. On Blood, `one_call_with` is additionally verified at
**0 heap allocations** (`@budget(max_heap_allocs: 0)`).

## WASM32 Freestanding Compatibility

Both Blood (`caps: []`, `0 unsafe`) and Rust (`miniz_oxide = "=0.9.1"` with
`default-features = false, features = ["with-alloc"]`) compile freestanding to
`wasm32-unknown-unknown` with **0 host imports**.
