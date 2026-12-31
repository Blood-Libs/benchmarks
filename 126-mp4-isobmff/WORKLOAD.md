# 126-mp4-isobmff Benchmark Workload (ISOBMFF / MP4 & fMP4 Container Parse + Sample Table Resolution)

## Libraries Compared
- **Blood:** `mp4_isobmff` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  `mp4_isobmff.Mp4Reader.parse` (zero-copy over `mdat`, non-cloning track index) and
  `mp4_isobmff.SampleIter` (O(1)-per-sample zero-allocation sample cursor resolving
  `(start_time, duration, rendering_offset, is_sync, bytes)` directly from `mdat`).
- **Rust:** `mp4` `0.14.0` (`alfg/mp4-rust`, `default-features = false`) —
  `mp4::Mp4Reader::read_header` over in-memory `std::io::Cursor<&[u8]>` and
  `Mp4Reader::read_sample` resolving samples and payloads from `mdat`.

## Fixture (`fixture.bin`)
Deterministic `u32 BE` length-prefixed binary stream (**186,457 bytes**, SHA-256
`67000059b2ae500e4895a42fa33c30f81660e75ccda907886a8890841ea04846`) containing **12 complete
ISO/IEC 14496-12 `.mp4` files**, each containing:
- **`ftyp`:** major brand `isom`, minor version (`512 + 16*i`), 4 compatible brands (`isom`, `iso2`/`iso5`, `avc1`/`iso6`, `mp41`/`dash`).
- **`moov`:**
  - `mvhd` (v0, timescale `1000`, per-clip duration)
  - **Track 1 — H.264/AVC video (`avc1` + `avcC` SPS/PPS):** `tkhd`, `edts`/`elst`, `mdhd`, `hdlr("vide")`, `minf` (`vmhd`, `dinf`/`dref`/`url `), `stbl` with **200 samples** across `stts` (2 entries), `ctts` v1 (20 signed B-frame composition offset runs including negative offsets), `stss` (10 sync keyframes), `stsc` (3 multi-run chunk mappings over 37 chunks), `stsz` (200 variable sizes `20..44 B`), and `stco` (37 chunk offsets).
  - **Track 2 — AAC-LC audio (`mp4a` + `esds` MPEG-4 descriptors):** `tkhd`, `mdhd`, `hdlr("soun")`, `minf` (`smhd`, `dinf`/`dref`/`url `), `stbl` with **240 samples** across `stts` (2 entries), `stsc` (2 multi-run chunk mappings over 28 chunks), `stsz` (240 variable sizes `10..22 B`), and `stco` (28 chunk offsets).
  - **`mvex`:** `mehd` + `trex`.
  - **`udta` -> `meta` (`hdlr("mdir")`) -> `ilst`:** `©nam`, `©day`, `desc` metadata items.
- **`moof`:** `mfhd` (`sequence_number = i + 1`) + `traf` (`tfhd` with `DEFAULT_BASE_IS_MOOF | DEFAULT_SAMPLE_DURATION`, `tfdt` v1 64-bit `base_media_decode_time`, `trun` with **32 samples** carrying `DATA_OFFSET | SAMPLE_DURATION | SAMPLE_SIZE | SAMPLE_FLAGS | SAMPLE_CTS`).
  - Even files (`0, 2, 4, 6, 8, 10`) target Track 2 in `moof`, so Track 1 resolves all 200 `stbl` video samples (`stts`/`ctts`/`stsc`/`stsz`/`stco`/`stss`) and Track 2 resolves 32 fragmented audio samples (`moof`/`traf`/`trun`).
  - Odd files (`1, 3, 5, 7, 9, 11`) target Track 1 in `moof`, so Track 1 resolves 32 fragmented video samples (`moof`/`traf`/`trun`) and Track 2 resolves all 240 `stbl` audio samples (`stts`/`stsc`/`stsz`/`stco`).
- **`mdat`:** raw sample payloads for Track 1 `stbl`, Track 2 `stbl`, and `moof` fragment samples.

Total resolved samples per `one_call`: **3,024 samples** (`6 * (200 + 32) + 6 * (32 + 240)`) across 24 tracks and 12 `moof` fragments.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Walk all 12 `u32 BE`-framed `.mp4` buffers in `fixture.bin`.
2. Parse the container header (`ftyp`, `moov`, `moof`s, tracks).
3. Fold `ftyp` (`major_brand`, `minor_version`, `compatible_brands.len()`, every compatible brand `FourCC` as `u32`), `mvhd` (`timescale`, `duration`), `moofs` (`moofs.len()`, each `mfhd.sequence_number`), and `tracks.len()`.
4. Iterate tracks in deterministic ascending `track_id` order (`1`, `2`):
   - Fold `track_id`, `media_type` code (`H264=1, H265=2, VP9=3, AV1=4, AAC=5, Opus=6, TTXT=7`), `width`, `height`, `sample_count`.
   - Iterate all `sample_count` samples (`1..=sample_count`), resolving `(start_time, duration, rendering_offset, is_sync, bytes)` and folding:
     `start_time`, `duration`, `rendering_offset as u32 as u64`, `is_sync ? 1 : 0`, `bytes.len()`, plus the 4 selected payload bytes at indices `0`, `len / 3`, `(2 * len) / 3`, `len - 1`.
5. Verify exact end-of-stream consumption (`pos == data.len()`) and mix `file_count` (`12`).
6. On any parse, framing, or bounds error return `REJECTED`.

Independent JS oracle (`gen_fixture.mjs`) and Blood VM (`bench_kernel.one_call(fixture.bin)`) verified bit-for-bit checksum:
- Hex: `0xb2b8da0bd56f2834`
- Dec: `12878282878826260532`

## WASM32 Compatibility
Both Blood `mp4_isobmff` (`caps: []`, `0 unsafe`) and Rust `mp4` `0.14.0` (`default-features = false`, pure Rust deps `byteorder`, `bytes`, `thiserror`, `num-rational`, `serde`, `serde_json` over `std::io::Cursor<&[u8]>`) target freestanding `wasm32-unknown-unknown` with **0 host imports**.
