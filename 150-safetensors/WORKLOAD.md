# 150-safetensors Benchmark Workload (HuggingFace SafeTensors Deserialize + Strict Validation + Lookup)

## Libraries Compared
- **Blood:** `safetensors` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  dedicated single-pass RFC 8259 JSON header parser with flat arena storage (single contiguous
  name buffer, single shape arena, open-addressing FNV-1a lookup table, O(N) monotonic contiguity
  fast path) and zero-copy `TensorView` slicing (`safetensors.deserialize(shard)` +
  `st.sorted_name_indices()` + `st.tensor_bytes(name)`).
- **Rust:** `safetensors` `0.8.0` (`huggingface/safetensors`, Apache-2.0, `default-features = false`,
  `#![no_std]` + `alloc` + `hashbrown 0.16` + `serde`/`serde_json`) — `SafeTensors::deserialize(shard)`
  + `st.names()` sorted lexicographically + `st.tensor(name)` lookup and zero-copy `tv.data()` slicing.

## Fixture (`fixture.bin`)
Deterministic 6-shard `u32 BE` length-prefixed binary stream (**232,336 bytes / 226.89 KiB**,
SHA-256 `179d33d0c13f137be24bedd0010614e56baa6ec3b39662b29efef9bf5fc82a2f`) containing **240 tensors**
across **6 realistic LLM checkpoint shards** covering 32 Transformer layers (`model.layers.0..31`)
plus embeddings, final norm, and LM head:

| Shard | Total Bytes | JSON Header Bytes | Data Bytes | Tensors |
|---|---:|---:|---:|---:|
| Shard 0 (`layers 0..4` + `embed_tokens`) | 37,672 | 4,128 | 33,536 | 40 |
| Shard 1 (`layers 5..9`) | 37,232 | 4,200 | 33,024 | 40 |
| Shard 2 (`layers 10..15`) | 41,136 | 4,264 | 36,864 | 40 |
| Shard 3 (`layers 16..20`) | 37,008 | 4,232 | 32,768 | 40 |
| Shard 4 (`layers 21..26`) | 41,392 | 4,264 | 37,120 | 40 |
| Shard 5 (`layers 27..31` + `norm` + `lm_head`) | 37,872 | 4,136 | 33,728 | 40 |
| **Total** (incl. 24 B framing) | **232,336** | **25,224** | **207,040** | **240** |

Dtype distribution across the 240 tensors:
- `BF16`: 65 · `F16`: 65 · `F8_E4M3`: 64 · `F32`: 23 · `U8`: 11 · `I32`: 9 · `BOOL`: 3.
- Every shard includes a 6-key `"__metadata__"` object (`architecture`, `dtype`, `format`,
  `quantization`, `shard`, `version`), alphabetically sorted tensor names, 8-byte `0x20`-aligned
  JSON headers, contiguous zero-gap offsets from `0` to `data_len`, and deterministic SplitMix64 payloads.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Read all `u32 BE`-framed `.safetensors` shards until `pos == data.len()`, rejecting truncated
   frames, zero-length shards, or empty streams.
2. For each shard:
   - Deserialize and strictly validate the entire shard (`SafeTensors::deserialize` /
     `safetensors.deserialize`), requiring `st.len() > 0`.
   - Fold `st.len() as u64`.
   - Obtain all tensor names in deterministic UTF-8 lexicographic order (`names.sort_unstable()` /
     `st.sorted_name_indices()`), and perform an explicit by-name lookup for every tensor
     (`st.tensor(name)` / `st.tensor_bytes(name)`).
   - For each tensor, fold:
     1. `name.len()`, then every UTF-8 byte of `name`.
     2. Canonical `dtype_tag` (`BOOL=0, F4=1, F6_E2M3=2, F6_E3M2=3, U8=4, I8=5, F8_E5M2=6, F8_E4M3=7, F8_E8M0=8, F8_E4M3FNUZ=9, F8_E5M2FNUZ=10, I16=11, U16=12, F16=13, BF16=14, I32=15, U32=16, F32=17, C64=18, F64=19, I64=20, U64=21`).
     3. `shape.len()`, then every dimension `dim as u64`.
     4. `data.len() as u64`.
     5. Tensor payload bytes:
        - If `data.len() <= 32`: fold all bytes of `data`.
        - Else: fold `data[0..16]` (first 16 bytes), then `data[len - 16..len]` (last 16 bytes),
          then stride-sampled bytes `data[idx]` for `idx = 16, 32, ... < len - 16`.
3. Fold `shard_count` (`6`), then `total_tensors` (`240`).

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0x4b5e0a08d72ef770`
- Dec: `5430789233741592432`

## WASM32 Compatibility
Both Blood `safetensors` (`caps: []`, `0 unsafe`, `0` external dependencies) and Rust
`safetensors 0.8.0` (`default-features = false`, `#![no_std]` + `alloc` + `hashbrown 0.16` +
`serde`/`serde_json`, omitting `tempfile`/`std`) compile to freestanding `wasm32-unknown-unknown`
with **0 host imports**.
