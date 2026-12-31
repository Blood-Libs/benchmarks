# Benchmark Workload — `331-memchr`

Anti-cheat Blood `v0.0.26` vs Rust `memchr 2.8.4` (`BurntSushi/memchr`) benchmark
covering both native `x86_64` and freestanding `wasm32-unknown-unknown` (+SIMD128,
0 host imports).

## Fixture Format (`fixture.bin`, 1,572,912 bytes)

Generated deterministically by `gen_fixture.mjs` (xorshift32 with fixed seeds,
no `Math.random()`, no timestamps):

- Header (48 bytes, little-endian `u32`):
  - Magic `"MCHR"` (`0x5248434d`), segment count `5`, followed by 5 `(offset, len)` pairs.
- **Segment 0 (`http_logs`, 512 KiB):** HTTP/1.1 access logs with status codes (`404 `, `200`, `503`), trace IDs (`X-Trace-Fail-991`), and timeout alerts.
- **Segment 1 (`json_html`, 384 KiB):** Escaped JSON wrapping HTML tags, entities (`&amp;`, `&lt;`, `&gt;`), attributes (`data-component-hydration`), and 48-byte asset URLs.
- **Segment 2 (`source_code`, 256 KiB):** Synthetic source code with comments, delimiters, and repeated `pub fn search_chunk` declarations.
- **Segment 3 (`dna_binary`, 256 KiB):** 128 KiB 4-symbol DNA (`ACGT` with embedded `GATTACAGATTACA` motifs) + 128 KiB arbitrary binary bytes (`0x00..0xff`, excluding `0x51` `'Q'`).
- **Segment 4 (`adversarial`, 128 KiB):** Periodic Two-Way torture buffer (`"ab"*32768` + `"aab"...`) triggering false-positive storms in packed-pair prefilters and testing guaranteed `O(n + m)` Two-Way fallback.

## Operations Executed per `one_call(data)`

1. **Forward byte search & iterators (`memchr`, `memchr2`, `memchr3`, `memchr_iter`, `memchr2_iter`, `memchr3_iter`):**
   - Iterate every `\n` in `http_logs` (counting & folding every offset).
   - Full-buffer absent-byte peak SIMD scans: `0xff` in `http_logs`, `0x00` in `json_html`, `'Q'` in `dna_binary`, `(0xfe, 0xff)` in `source_code`, `(0x00, 0x01, 0x02)` in `http_logs`.
   - Iterate every `"` or `\` in `json_html` via `memchr2_iter`.
   - Iterate every `<`, `>`, or `&` in `json_html` via `memchr3_iter`.
2. **Reverse byte search & multi-length latency sweep (`memrchr`, `memrchr2`, `memrchr3`, `memrchr_iter`):**
   - Full reverse newline scan of `source_code` via `memrchr_iter`.
   - Multi-size window sweep (`7, 11, 15, 16, 23, 31, 32, 47, 64, 95, 128, 255, 512, 1024, 4096, 16384, 65536` B) exercising scalar, SWAR `u64`, `u8x16`, and `u8x32` paths for `memrchr`, `memrchr2`, `memrchr3`, and `memchr`.
3. **Forward substring search (`memmem::Finder::new(needle)` `.find_iter` & `.find`):**
   - Short (3–4 B): `"404 "` (`http_logs`), `"&lt;"` (`json_html`), `"fn "` (`source_code`), `"TACG"` (`dna_binary`).
   - Medium (14–24 B): `"X-Trace-Fail-991"` (`http_logs`), `"data-component-hydration"` (`json_html`), `"pub fn search_chunk"` (`source_code`), `"GATTACAGATTACA"` (`dna_binary`).
   - Long (48 B): `"https://cdn.example.net/v4/assets/bundle-9f3a2c."` (`json_html`).
   - Absent needles (3 B, 16 B, 48 B) across `http_logs` & `json_html`.
   - Adversarial periodic needles (30 B `"a"*28 + "ba"` and 48 B `"ab"*23 + "aa"`) on `adversarial`.
4. **Reverse substring search (`memmem::FinderRev::new(needle)` `.rfind_iter` & `.rfind`):**
   - Short (`"404 "`), medium (`"X-Trace-Fail-991"`, `"data-component-hydration"`, `"pub fn search_chunk"`, `"GATTACAGATTACA"`), long 48 B (`"https://cdn.example.net/v4/assets/bundle-9f3a2c."`), absent (`"NOT_IN_LOGS_9999"`), and adversarial periodic 30 B & 48 B needles.

## Checksum & Anti-Cheat Contract

- Every `Option` result folds `0` for `None` and `offset + 1` for `Some(offset)` via wrapping FNV-1a (`P = 0x100000001b3`, `FNV0 = 0xcbf29ce484222325`).
- Every iterator folds `(count, pos_hash)` where `pos_hash` folds every yielded offset in exact iteration order.
- `Blood Native == Rust Native == Blood WASM == Rust WASM` bit-for-bit.
- Rust `Cargo.toml` pins `memchr = { version = "=2.8.4", default-features = false }` (`#![no_std]`, 0 external deps, 0 WASM host imports).
