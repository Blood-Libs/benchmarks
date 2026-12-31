# 54-phf Benchmark Workload (Minimal Perfect Hash CHD Build + O(1) Lookups)

## Libraries Compared
- **Blood:** `phf` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `phf.PhfMap.from_strs` (deterministic CHD minimal perfect hash generator with SipHash-1-3, O(N) counting sort, `u64` bitset slot tracking, flat contiguous key arena) + `phf.PhfMap.get_bytes_cloned` (O(1), 0 heap allocs).
- **Rust:** `phf_generator` `0.14.0` + `phf_shared` `0.14.0` (`rust-phf/rust-phf`, paths `../../../54-phf/_upstream/rust-phf/{phf_generator,phf_shared}`, `phf_shared` with `default-features = false` + `[patch.crates-io]`) — `phf_generator::generate_hash(&keys)` + slot-ordered `entries[map[slot]]` table + `phf_shared::hash` / `phf_shared::get_index` O(1) lookup.

## Fixture (`fixture.bin`)
1 deterministic binary `"PHFB"` container (**96,632 bytes**, SHA-256 `610776c7de43fc549cb02dd9b5e7474a7e7ded25a09acab3c0bef0bb3904c87b`):
- **Header (12 bytes LE):** magic `"PHFB"`, `num_keys: u32 = 1200`, `num_queries: u32 = 4000`.
- **1,200 strictly distinct ASCII keys** (6–32 bytes each, paired with deterministic non-trivial `value_id: u64` values != `0xFFFFFFFF`):
  - 300 REST/HTTP API routes (`/v1/orders/create`, `/edge/caches/purge`, etc.)
  - 300 HTTP headers & protocol tokens (`Content-Security-Policy`, `X-Request-Id`, `X-Svc-Shard-01`, etc.)
  - 300 compiler/VM symbols (`ast_parse_expr`, `bir_emit_block`, `gc_opt_call`, etc.)
  - 300 telemetry/config keys (`net.rx.count`, `db.pool.p99`, `rpc.lat.ms`, etc.)
- **4,000 interleaved lookup queries** (deterministically shuffled via Mulberry32 + Fisher-Yates):
  - **2,800 hits (70%):** every single one of the 1,200 keys queried at least once + 1,600 skewed hot-key repeats.
  - **1,200 misses (30%):** 300 single-character suffix mutations, 300 case-flipped / length-shifted variants, 300 unknown endpoints/headers, and 300 unknown symbols/metrics.

## Parity & Determinism Guarantees
- **Algorithm-independent parity:** Blood `phf` (`DEFAULT_LAMBDA = 5`, SipHash-1-3, SplitMix64 seed retries) and upstream Rust `phf_generator 0.14.0` (`DEFAULT_LAMBDA = 3`, `PortableHasher` folded-multiply hash, `fastrand::Rng::with_seed(1234567890)`) produce different internal `(key, disps, map)` layouts, **but both construct an exact minimal perfect bijection over the 1,200 keys**. Therefore, every lookup `get(q) -> value_id | 0xFFFFFFFF` and the total `hits` count (`2800`) are **100% deterministic and bit-for-bit identical** across Blood, Rust, and an independent map oracle.
- **Zero-allocation query path:** Both sides validate UTF-8 keys once during table construction and slice raw query bytes directly from `data` with zero heap allocations per lookup (`PhfMap.get_bytes_cloned` in Blood vs `phf_shared::hash(qbytes, &state.key)` + `phf_shared::get_index` + `entry.0.as_bytes() == qbytes` in Rust).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`, `MISS_SENTINEL = 0x00000000ffffffff`.

For each `one_call(data)`:
1. Validate `"PHFB"` magic, non-zero `num_keys` / `num_queries`, exact bounds (`pos == data.len()`), and valid UTF-8 on all keys.
2. Construct the CHD minimal perfect hash table over all `num_keys` keys (`PhfMap.from_strs` in Blood vs `phf_generator::generate_hash` + slot-ordered `entries` in Rust).
3. Initialize `h = mix(mix(FNV_OFFSET, num_keys), num_queries)`, `hits = 0`.
4. For each of the 4,000 queries, look up `q` in O(1); on hit increment `hits` and fold `value_id`, on miss fold `MISS_SENTINEL` into `h`.
5. Return `mix(h, hits)`.
   - Verified reference checksum on `fixture.bin` (Blood VM & independent JS Map oracle): **`0x0d7d7bf1fab3cedb`** (`972069373805317851`).

## WASM32 Compatibility
- **Blood:** `phf` (`caps: []`, `0 unsafe`, 0 external deps) compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust:** Upstream `phf_generator 0.14.0` depends only on `fastrand = { version = "2.1.0", default-features = false }` (pure `no_std` WyRand, `getrandom` is optional and disabled, fixed deterministic seed `FIXED_SEED = 1234567890`) and `phf_shared 0.14.0` (`default-features = false`, `#![no_std]`, 0 deps). Both Blood and Rust target freestanding `wasm32-unknown-unknown` with **0 host imports**.
