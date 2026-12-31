# 47-raft Benchmark Workload (3-Node In-Memory Raft Election & Batched Log Replication)

## Libraries Compared
- **Blood:** `raft` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `raft.RawNode<raft.MemStorage>`, `raft.Config`, `campaign()`, `propose()`, `has_ready()`, `ready()`, `advance()`, `advance_apply()`, `step()`.
- **Rust:** `raft` `0.7.0` (`tikv/raft-rs`, path `../../../47-raft/_upstream/raft-rs`, `default-features = false, features = ["prost-codec"]` + `slog = "2"` with `slog::Logger::root(slog::Discard, slog::o!())`) — `raft::RawNode<raft::storage::MemStorage>`, `raft::Config`, `campaign()`, `propose()`, `has_ready()`, `ready()`, `advance()`, `advance_apply()`, `step()`.

Both engines use identical cluster configuration for nodes `id = 1, 2, 3` (`voters = [1, 2, 3]`): `election_tick = 10`, `heartbeat_tick = 2`, `max_size_per_msg = 1_048_576`, `max_inflight_msgs = 256`, `pre_vote = false`, `check_quorum = false`, `skip_bcast_commit = false`, `batch_append = false`.

## Fixture (`fixture.bin`)
Deterministic binary payload (**3,557 bytes**, SHA-256 `6b26a10d51edcef60a174170fde42ad314c8d2b15fb3291b40b23bc0ad9e2fa5`) encoding **60** realistic KV/WAL command proposals (`25..=93` bytes each):
- Header: `u32` little-endian `count` (`60`).
- Repeated `count` times: `u16` little-endian `payload_len` followed by `payload_len` raw payload bytes (`PUT`/`CAS`/`DEL`/`INC`/`SET`/`ADD` frames across `/accounts`, `/orders`, `/leases`, `/sessions`, `/locks`, `/shards`).

## Workload Execution
For each `one_call(data)`:
1. Strictly decode and validate all `count` binary proposals (rejecting empty, truncated, or trailing-byte inputs with `REJECTED`).
2. Construct a 3-node in-memory Raft cluster (`ids = 1, 2, 3`) backed by `MemStorage` initialized with voters `[1, 2, 3]`.
3. Explicitly trigger election on node 1 (`nodes[0].campaign()`) and synchronously drain `has_ready()` -> persist `entries`/`HardState` -> route outbound `messages`/`persisted_messages` via `step()` -> `advance()` -> `advance_apply()` until quiescent. Verify `leader_id == 1` on all 3 nodes.
4. Propose all 60 payloads on the leader (node 1) in **12 batches of 5 proposals**, draining the full Sans-I/O Ready/persist/route/advance cycle after each batch until all 3 nodes commit and apply every entry.
5. Verify all 3 nodes have `committed == count + 1` (`61`: 1 leader election no-op entry at index 1 + 60 replicated proposals at indices `2..=61`) and `applied.len() == 61`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

Initialize `h = FNV_OFFSET`. For each node `id` in `1, 2, 3`:
1. `h = mix(h, id)`
2. `h = mix(h, node.raft.term)` (`1`)
3. `h = mix(h, node.raft.raft_log.committed)` (`61`)
4. `h = mix(h, applied.len())` (`61`)
5. For every applied `entry` in order (`index = 1..=61`):
   - `h = mix(h, entry.index)`
   - `h = mix(h, entry.term)`
   - `h = fold_bytes(mix(h, entry.data.len()), entry.data)`
6. Return `mix(h, count)`.

Because every consensus-observable output (`term = 1`, `committed = 61`, and every applied `(index, term, data)` tuple across all 3 replicas) is uniquely determined by Raft safety invariants, the checksum is 100% deterministic and bit-for-bit identical between Blood `raft` and Rust `tikv/raft-rs`.

Verified reference checksum on `fixture.bin` (60 proposals across 3 nodes, verified in Blood VM and cross-checked against an independent mathematical Raft oracle):
- **`0x35e470cdd8cde7ad`** (`3883352808108189613`)

## Build & WASM32 Compatibility Notes
- **Blood:** `raft` (`caps: []`, `0 unsafe`, 0 external deps, deterministic SplitMix64 PRNG) compiles cleanly to native LLVM and freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust (`tikv/raft-rs`):**
  1. `raft-proto`'s `build.rs` (`protobuf-build 0.16.1`) requires `protoc` (`protobuf-compiler`) on `PATH` at build time for both `prost-codec` and `protobuf-codec`.
  2. `raft-rs` depends unconditionally on `rand = "0.9.3"` (`rand::rng().random_range(...)` in `Raft::reset_randomized_election_timeout`), which pulls `getrandom` and does not support freestanding `wasm32-unknown-unknown` without a JS/custom host backend. `run-all.mjs` handles this via `wasm_rust_unsupported` while running the native duel and Blood freestanding WASM measurement normally.
