# 29-crdt Benchmark Workload (4-Replica VClock, PNCounter, MVReg, Orswot Gossip)

## Libraries Compared
- **Blood:** `crdt` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `VClock`, `PNCounter`, `MVReg<u64>`, `Orswot<u64>`.
- **Rust:** `crdts` `7.3.2` (`rust-crdt/rust-crdt`, `default-features = false, features = ["num"]`, freestanding WASM32 `0` imports) — `VClock<u64>`, `PNCounter<u64>`, `MVReg<u64, u64>`, `Orswot<u64, u64>`.

## Fixture (`fixture.bin`)
2,220 deterministic 4-byte binary event records simulating a 4-replica distributed cluster under network partitions and gossip merges:
- **400 `VClock` ops:** increments, merges, and `partial_cmp` causality checks.
- **500 `PNCounter` ops:** multi-step increments, decrements, and pairwise merges.
- **320 `MVReg<u64>` ops:** concurrent sibling writes, causal overwrites, and merges.
- **1,000 `Orswot<u64>` ops:** add-wins concurrent insertions, observed removals across a 96-key domain, and merges.

## Parity Checksum (FNV-1a 64-bit)
Executes all 2,220 operations across 4 replicas, performs full ring-gossip convergence across all 4 replicas at the end of the trace, asserts full convergence across replicas, and folds every `partial_cmp` result, final `VClock` dots, `PNCounter` values, sorted `MVReg` siblings, and sorted `Orswot` members into FNV-1a (`0x0100_0000_01b3`).
