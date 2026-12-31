# 243-nginx-config Benchmark Workload (Multi-Tenant `nginx.conf` Full Parse & DFS Pre-Order Fold)

## Libraries Compared
- **Blood:** `nginx_config` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  validates UTF-8 and performs a complete SIMD-accelerated lexical and structural parse
  (`std.bytes.find_stop_nibble` + `std.bytes.find_byte2` + fixed 64-level inline block stack)
  via `nginx_config.fold_nginx_stream` + `nginx_config.fold_stream_arg_bytes`, folding every
  directive, depth, decoded argument, and block flag in DFS pre-order with **0 heap allocations**
  across the entire `244.89 KiB` `fixture.bin` (proven under `@budget(max_heap_allocs: 0)` in the
  Blood BIR VM).
- **Rust:** `nginx-config` `0.13.2` (`tailhook/nginx-config`, `MIT/Apache-2.0`, commit
  `c10b81fd47b4b8d4ccbf7c0df8b199459dd14fc4`, `default-features = false`) — parses the identical
  `nginx.conf` via `nginx_config::parse_main(text)` (`combine 3.5+` typed AST of 76 directives)
  and traverses all directives and blocks (including `map` child entries in canonical order) in
  DFS pre-order.

## Fixture (`fixture.bin`)
Deterministic `nginx.conf` multi-tenant edge proxy corpus (**250,769 bytes / 244.89 KiB**,
SHA-256 `f5678d50827403097c08495bb24963a04d2a57835ae13743b81ca10b17f4d79d`, verified 2× identical
via `gen_fixture.mjs` with a fixed-seed Mulberry32 PRNG):

- **Total AST nodes:** `5,273` directives across `698` nested blocks (max nesting depth `4`):
  - Top-level preamble (`daemon`, `master_process`, `worker_processes`, `error_log`) + `1` `http` block.
  - Global HTTP settings (`default_type`, `server_tokens`, `etag`, `recursive_error_pages`,
    `chunked_transfer_encoding`, `keepalive_timeout`, `client_max_body_size`, `gzip`, `gzip_static`,
    `gzip_proxied`, `access_log`, `error_log`, `real_ip_header`, `real_ip_recursive`,
    `set_real_ip_from`, `include`).
  - **`15` `map` routing blocks** (`volatile`, `hostnames`, `default`, `include`, wildcard
    `*.domain`/`.domain`, regex `~^tier-...`, and exact entries in canonical order).
  - **`62` multi-tenant `server` virtual hosts** (`tenant-00.example.test` .. `tenant-61.example.test`)
    with IPv4/IPv6/wildcard `listen` (`default_server`, `ssl`, `http2`, `backlog`, `reuseport`),
    `server_name`, `ssl_certificate*`, `root`, `index`, `add_header` (including quoted HSTS and
    CSP policies with spaces/semicolons/single quotes), `access_log`, `error_log`, `error_page`,
    and `gzip*`.
  - **`434` `location` blocks** covering all matching modifiers (`=`, `^~`, `~`, `~*`, prefix,
    `@fallback`), **`124` `if` blocks**, **`62` `limit_except` blocks**, `set`, `rewrite`,
    `return`, `try_files`, `alias`, `expires`, `internal`, `empty_gif`, `allow`/`deny`, and full
    `proxy_*` directives (`proxy_pass`, `proxy_http_version`, `proxy_set_header`, timeouts,
    `proxy_cache*`, `proxy_next_upstream*`, `proxy_hide_header`, `proxy_ignore_headers`), plus
    realistic `#` section comments.
- **100% `nginx-config 0.13.2` grammar compliance:** Upstream `nginx-config 0.13.2` defines a
  closed 76-variant `ast::Item` enum (no generic fallback, no `events`/`upstream`/`stream` blocks,
  and `Value::scan_quoted` leaves `${var}` inside quotes `unimplemented!()`). The fixture stays
  strictly within the real `0.13.2` grammar so `nginx_config::parse_main` accepts every byte
  cleanly, while the Blood `nginx_config` library additionally supports `events`, `stream`,
  `upstream`, `geo`, `types`, `${var}` inside quotes, and arbitrary directives (all verified in
  its unit and property test suite).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Reject empty input or invalid UTF-8 (`REJECTED`).
2. Parse the full `nginx.conf` (`nginx_config.fold_nginx_stream` in Blood; `nginx_config::parse_main`
   in Rust) and walk every directive in DFS pre-order starting from `h = FNV_OFFSET`:
   - Increment `total_directives` (and `total_blocks` if the directive owns a `{ ... }` block).
   - Fold tag `0x44`, `depth` (`0` = top-level), `directive_name` (`len + bytes`), `args_count`,
     each decoded argument (`len + decoded_bytes`), and `has_block` (`1` or `0`).
   - Recurse into child directives at `depth + 1` (including `map` entries in canonical order:
     `volatile`, `hostnames`, `default`, `include`, then patterns).
3. Fold end tag `0x45`, `total_directives`, `total_blocks`, and `data.len() as u64` (flipping bit 0
   if `h == REJECTED`).

Verified bit-exact across:
- Independent JS lexical/DFS oracle,
- Strict JS `nginx-config 0.13.2` 76-directive grammar & `ast::Item` simulator, and
- Full-fixture (`250,769` bytes) Blood BIR VM execution of `bench_kernel.one_call` under
  `@budget(max_heap_allocs: 0)`:
- Hex: `0x8ebda145d9563f3a`
- Dec: `10285554445355204410`

## WASM32 Compatibility (`0` Host Imports)
- **Blood (`nginx_config` `v0.1.0`):** `caps: []`, `0 unsafe`, zero external dependencies, zero
  OS/FS calls — compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust (`nginx-config 0.13.2`, `default-features = false`):** Disabling `fuzzy_errors` drops
  `strsim` and the debug `println!` inside `src/error.rs`. Remaining dependencies are pure-Rust
  `combine 3.5+` (`ascii`, `byteorder`, `either`, `memchr`, `unreachable`), `matches 0.1+`, and
  `failure 0.1+` (whose `backtrace 0.3+` uses a pure no-op backend on `wasm32-unknown-unknown`
  with 0 host imports). Both Native x86_64 and freestanding WASM32 duels are supported cleanly.
