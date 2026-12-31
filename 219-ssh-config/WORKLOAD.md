# 219-ssh-config Benchmark Workload (OpenSSH `ssh_config(5)` Parse & Multi-Host Query)

## Libraries Compared
- **Blood:** `ssh_config` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  strict `ssh_config.parse_bytes(cfg_bytes)` parsing all 180 `Host` blocks (with zero-`Vec`
  single-arg fast path and lazy OpenSSH `V_10_6_P2` default algorithms) followed by
  zero-allocation borrowed query resolution `cfg.resolve(host)` across all 1,000 hostnames
  (with O(1) wildcard anchor rejection, first-match-wins scalar & algorithm precedence, and
  order-preserving `IdentityFile` accumulation).
- **Rust:** `ssh2-config` `0.10.0` (`veeso/ssh2-config`, MIT, commit
  `b38f02921fe5e4744f1c56f4afffa5ef4e8adb7b`, `default-features = false, features = ["nolog"]`) —
  `SshConfig::default().parse(&mut Cursor::new(cfg_bytes), ParseRule::STRICT)` +
  `config.query(host)` across all 1,000 hostnames.

## Fixture (`fixture.bin`)
Deterministic binary stream (**213,980 bytes / 208.96 KiB**, SHA-256
`e4adeb035126d54cb1b904c1fa7d8bc9c9e9272a4e82116bce9044ac2cd0bc5c`, verified 2× identical via
`gen_fixture.mjs` with deterministic Mulberry32 PRNG):

- **Framing:** `[config_len: u32 LE][config_bytes][num_queries: u32 LE]([host_len: u16 LE][host_bytes])...`
- **`config_bytes` (`188,882` bytes):** Enterprise cloud OpenSSH client config with global
  preamble directives (`ServerAliveCountMax 4`, `HashKnownHosts yes`) + **180 `Host` blocks**
  spanning production services (`*.prod.internal !bastion.prod.internal`), database clusters
  (`db-??.us-east-* !db-00.us-east-a`), staging tiers (`app-*.staging.*`), Kubernetes/ML compute
  pools (`k8s-node-??.* !k8s-node-99.*`), edge CDN / IPv4 CIDR wildcards
  (`10.42.*.* 10.43.*.* !10.42.0.1`), broad environment overlays, and a catch-all `Host *`
  fallback. Exercises `Key Value`, `Key=Value`, `Key = Value`, lowercase keywords, inline `#`
  comments, quoted paths with spaces (`IdentityFile "/opt/ssh/keys/corp fleet key.pem"`),
  `convtime()` durations (`1m`, `2m`, `5m`, `10m`), `ForwardAgent` (`yes`/`no`/socket/`$SSH_AUTH_SOCK`),
  `TCPKeepAlive` (`yes`/`no`/`all`), `StrictHostKeyChecking`, `ProxyJump`, `BindAddress`,
  `LocalForward`, `RemoteForward`, `SendEnv`, and `Ciphers`/`MACs`/`KexAlgorithms`/`HostKeyAlgorithms`
  with plain replace, `+` append, `-` exclude, and `^` head modifiers. Uses absolute paths for
  `IdentityFile` (no `~`) so resolution is 100% deterministic and `$HOME`-independent.
- **`num_queries` (`1,000` hostnames):** Cycles across 10 realistic host families exercising
  negations, `?` / `*` wildcards, multi-block cascades (`1–9` matching blocks/query, average
  `3.90`, up to `10` accumulated `IdentityFile`s/query), and pure `Host *` fallbacks.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Read `[config_len: u32 LE]`, `config_bytes`, and `[num_queries: u32 LE]`; strictly parse
   `config_bytes` (`ParseRule::STRICT` / `ssh_config.parse_bytes`).
2. Initialize `h = FNV_OFFSET`. For each of the `1,000` `[host_len: u16 LE][host_bytes]` queries:
   - Validate UTF-8 on `host_bytes`, resolve host parameters, and fold:
     - Tag `0x51`, `host_bytes.len()`, `host_bytes`
     - `host_name` (`Option<str>`), `user` (`Option<str>`), `port` (`Option<u16>`)
     - `forward_agent` (`None=0`, `No=1`, `Yes=2`, `Socket=3 + len + bytes`)
     - `compression` (`None=0`, `false=1`, `true=2`)
     - `connect_timeout` (`Option<secs>`), `server_alive_interval` (`Option<secs>`)
     - `tcp_keep_alive` (`None=0`, `No=1`, `Yes=2`, `All=3`)
     - `bind_address` (`Option<str>`)
     - `identity_file` (accumulated list: `count` + each path's `len + bytes`)
     - `ciphers`, `mac` (`MACs`), `kex_algorithms`, `host_key_algorithms` (each resolved against
       OpenSSH `V_10_6_P2` defaults: `count` + each algorithm's `len + bytes`)
3. Verify exact EOF (`pos == data.len()`), fold `config_len` and `num_queries` (flip bit 0 if
   `h == REJECTED`).

Independent JS oracle & full-fixture Blood BIR VM (`213,980` bytes) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x2b77c14518f8b882`
- Dec: `3132184568375326850`

## WASM32 Compatibility (`wasm_rust_unsupported: true` expected on Rust side)
- **Blood (`ssh_config` `v0.1.0`):** `caps: []`, `0 unsafe`, zero external dependencies, zero
  filesystem/OS calls — compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host
  imports** and runs both WASM32 speed and size (`-Oz`) benchmarks.
- **Rust (`ssh2-config 0.10.0`):** Upstream `veeso/ssh2-config 0.10.0` defines
  `const PATH_SEPARATOR` in `src/parser.rs:414-417` solely under `#[cfg(windows)]` and
  `#[cfg(unix)]` (omitting `#[cfg(not(any(unix, windows)))]`), causing compilation on
  `wasm32-unknown-unknown` to fail with `E0425: cannot find value PATH_SEPARATOR in this scope`.
  It also unconditionally depends on `dirs = "7"` and `glob = "0.3"` (for `~` home lookup and
  filesystem `Include` globbing). Per `HARNESS.md` §1.5, `run-all.mjs` classifies Rust WASM as
  `wasm_rust_unsupported: true` while running the full Native x86_64 Blood-vs-Rust duel and
  Blood freestanding WASM32 speed/size benchmarks.
