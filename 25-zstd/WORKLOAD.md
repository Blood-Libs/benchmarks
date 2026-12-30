# 25-zstd Benchmark Workload (RFC 8878 Zstandard Roundtrip)

## Libraries Compared
- **Blood:** `zstd` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `zstd.compress_with_options(chunk, zstd.CompressOptions.fast())` (`level=1`, `checksum=true`) + `zstd.decompress(compressed)`.
- **Rust:** `ruzstd` `0.9.2` (`default-features = false, features = ["hash"]`, `#![no_std]` + `alloc`, 0 WASM host imports) — `ruzstd::encoding::compress_to_vec(chunk, CompressionLevel::Fastest)` (LZ77 + Huff0 + FSE + XXH64 checksum) + `FrameDecoder::new().decode_all_to_vec(&compressed, &mut out)`.

## Fixture (`fixture.bin`)
Deterministic length-prefixed bundle of 4 realistic payloads (~140 KiB total uncompressed):
1. **JSON API payload** (~55 KiB, 240 structured event records) — exercises 4-stream Huffman, FSE, LZ77, and repeat offsets.
2. **HTTP access logs** (~34 KiB, 240 combined log lines) — exercises heavy prefix/substring repetition.
3. **HTML5 table** (~26 KiB, 140 rows) — exercises repetitive markup + structured prose.
4. **Mixed binary** (16 KiB) — RLE runs, 7-byte periodic overlapping matches (`offset < match_len`), structured telemetry records, and high-entropy random tail.

## Parity Checksum (FNV-1a 64-bit)
For every chunk:
1. Compress `raw` into a standard RFC 8878 `.zst` frame (with XXH64 content checksum) and verify `compressed.len() >= 4` and `compressed.len() < raw.len()`.
2. Decompress the frame back to `decoded` (validating the XXH64 checksum).
3. Verify exact byte-for-byte equality `decoded == raw` (mismatch returns `REJECTED`).
4. Mix `decoded.len()` and fold every byte of `decoded` into FNV-1a (`0x0100_0000_01b3`).
5. Mix total `chunk_count` at the end.
