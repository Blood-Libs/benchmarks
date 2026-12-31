# 221-mp3-audio Benchmark Workload (MPEG-1 Layer III `.mp3` Full PCM Audio Decoding)

## Libraries Compared
- **Blood:** `mp3_audio` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  reusable `mp3_audio.Mp3Decoder` (`decode_frame_into` over a stack `[f32; 2304]` buffer +
  zero-alloc `Mp3FrameIter`) executing **0 heap allocations** per decoded frame across the
  entire bitstream -> bit reservoir -> 6-bit-accelerated Huffman -> LUT requantization ->
  M/S stereo -> antialias -> half-symmetric IMDCT-36 -> `f64` Lee 32-pt DCT-II -> ring-buffered
  512-tap Table B.3 polyphase synthesis pipeline (proven by `@budget(max_heap_allocs: 0)`).
- **Rust:** `puremp3` `0.1.0` (`Herschel/puremp3`, `MIT OR CC0-1.0`, dependencies:
  `bitstream-io 0.8` + `byteorder 1.3`, `std::io::Read` over in-memory `Cursor<&[u8]>`,
  **0** host imports on freestanding `wasm32-unknown-unknown`) — `Mp3Decoder::new(Cursor::new(data))`
  iterating `decoder.next_frame()` across every frame of the stream.

## Fixture (`fixture.bin`)
Deterministic ISO/IEC 11172-3 MPEG-1 Layer III (`.mp3`) stream (**193,687 bytes / 189.15 KiB**,
SHA-256 `13f53c57aac4237977c11d9eafba268a780b8cb9243dc9059d01c2b124a96003`, verified identical
across 2× regeneration via `gen_fixture.mjs`):
- **384 frames** at `44,100 Hz` (~10.03 seconds of synthesized multi-band audio), yielding
  **847,872 decoded `f32` PCM samples** across every call.
- Exercises all 4 channel modes (`Stereo`, `JointStereo` with Mid-Side M/S coding,
  `DualChannel`, and `Mono`), VBR bitrates (`128`, `160`, `192` kbps), padding slots,
  CRC-16 protected frames (`20%` of frames), bit-reservoir stitching (`main_data_begin > 0`
  on every 4th frame), Long/Start/Stop IMDCT window transitions, all 16 distinct non-empty
  `big_values` ISO Huffman table families (including `linbits` escapes) plus both `count1`
  quad tables (A & B), non-zero scalefactors, `preflag`, and `scalefac_scale`.
- **Float Rounding Parity Safety Gate:** `gen_fixture.mjs` validates every single one of the
  847,872 decoded samples through both a literal `puremp3`-order `f32` decoder and an
  `mp3_audio` Lee-DCT32/LUT decoder:
  - Peak sample amplitude: `0.959289` (no `±1.0` clipping boundary ambiguity).
  - Maximum `|s_puremp3 - s_mp3_audio|`: `2.384e-7` (`<= 2 ULP` of `f32`).
  - Minimum distance of `s * 2048.0` from any `.5` rounding boundary: `0.002007` (**4.1×**
    wider than worst-case 2-ULP divergence, guaranteeing identical integer PCM quantization
    across LLVM x86_64, Rust x86_64, WASM32 V8, and Blood BIR VM).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`, `PCM_SCALE = 2048.0`.

1. Decode every MP3 frame in `data`.
2. For each frame, fold `sample_rate_hz`, `channels`, `bitrate_kbps`, `samples_per_channel`,
   and every decoded PCM sample quantized as `q = (s.clamp(-1.0, 1.0) * 2048.0).round() as i32`
   (folded as `(q as u32) as u64`, interleaved `[L0, R0, ...]` for 2-channel frames and
   `[M0, M1, ...]` for mono frames).
3. Require `frame_count > 0`, fold `frame_count`, and avoid `REJECTED` collision.
4. In `run_kernel(data, seed, iters)`: fold `h = (h * FNV_PRIME) ^ (payload ^ seed ^ i)`
   across `iters` iterations (reusing the Blood `Mp3Decoder` via `dec.reset()`).

Verified bit-for-bit parity checksum (`one_call(fixture.bin)` across dual independent JS
bitstream oracles matching literal `puremp3 0.1.0` and `mp3_audio`, plus real 24-frame
prefix `52,992` PCM samples verified bit-for-bit in Blood BIR VM under
`@budget(max_heap_allocs: 0)` -> `0x5feed05d78a8625e` / `6912691577935127134`):
- Full 384-frame Hex: `0x0fc27bc175c6ba76`
- Full 384-frame Dec: `1135606126885649014`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `mp3_audio`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `puremp3 0.1.0`:** depends only on pure-Rust `bitstream-io 0.8` and `byteorder 1.3`
  with `std::io::Cursor<&[u8]>` (no OS/filesystem/clock/thread/RNG calls) — compiles cleanly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
