# 174-hls-m3u8 Benchmark Workload (RFC 8216 HLS `#EXTM3U` Master & Media Playlists)

## Libraries Compared
- **Blood:** `hls_m3u8` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `hls_m3u8.detect_playlist_kind`, `hls_m3u8.MasterStreamIter`, and
  `hls_m3u8.SegmentIter` — **0 heap allocations** across the entire `one_call` on the real
  253.25 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `m3u8-rs` `6.0.1` (`rutgersc/m3u8-rs`, MIT, `2.10M+` downloads, crates.io tarball SHA-256
  `c94fe25bd0d08c68fd0fac4f9537f747246579cd270658fa9fee3d10af382716`) — `m3u8_rs::parse_playlist_res(blob)`
  returning `Playlist::MasterPlaylist(MasterPlaylist)` or `Playlist::MediaPlaylist(MediaPlaylist)`.

## Fixture (`fixture.bin`)
Deterministic binary stream (**259,332 bytes / 253.25 KiB**, SHA-256
`dc088f3e593919ec22b0dc2ae4e86b908ad641e022cec4a4f76678e192d432d9`) containing **18 real RFC 8216
HLS playlists** framed as `(len: u32_be, utf8_bytes[len])`, generated with deterministic Mulberry32
PRNG (`seed = 0x1740cafe`):

### 6× Master Playlists (`31,901` bytes / `31.15` KiB)
Six multi-bitrate broadcast profiles (`live-uhd-sports`, `vod-cinema-4k`, `news-global-24x7`,
`concert-hdr-atmos`, `edu-lecture-multi`, `gaming-60fps-abr`), each containing:
- `#EXT-X-VERSION` (`6`/`7`), `#EXT-X-INDEPENDENT-SEGMENTS`, optional `#EXT-X-START` (dyadic offsets `-12.5`, `0.0`, `4.25`, `2.5`).
- **12 `#EXT-X-MEDIA` renditions** per playlist (6 multi-language `AUDIO` tracks `en`/`pt-BR`/`es`/`fr`/`de`/`ja` with `CHANNELS` / `ASSOC-LANGUAGE` / `CHARACTERISTICS`, 4 `SUBTITLES` tracks with `FORCED=YES`, and 2 `CLOSED-CAPTIONS` tracks with `INSTREAM-ID="CC1"` / `"SERVICE2"`).
- **12 variant streams** per playlist: 10 ABR `#EXT-X-STREAM-INF` ladders (`2160p60` 4K down to `360p24` with `BANDWIDTH`, `AVERAGE-BANDWIDTH`, `CODECS`, `RESOLUTION`, dyadic `FRAME-RATE`, `HDCP-LEVEL`, `AUDIO`, `SUBTITLES`, `CLOSED-CAPTIONS`) plus 2 `#EXT-X-I-FRAME-STREAM-INF` trick-play streams.
- 2 `#EXT-X-SESSION-DATA` (`VALUE` + `URI`) and 1 `#EXT-X-SESSION-KEY` (`METHOD=AES-128`, 128-bit hex `IV`).

### 12× Media Playlists (`227,359` bytes / `222.03` KiB, `1,800` segments)
8 VOD playlists (`#EXT-X-PLAYLIST-TYPE:VOD` + `#EXT-X-ENDLIST`) and 4 Live/Event playlists
(`#EXT-X-PLAYLIST-TYPE:EVENT` or sliding live window with non-zero `#EXT-X-MEDIA-SEQUENCE` and
`#EXT-X-DISCONTINUITY-SEQUENCE`), including byte-range fMP4 playlists and an `#EXT-X-I-FRAMES-ONLY`
trick-play playlist (`150` segments each = **`1,800` total segments**):
- Exact dyadic `#EXTINF` durations (`4.0`, `6.0`, `2.5`, `3.25`, `1.75`, `5.5`, `3.75`, `4.5`) with alternating titled/untitled entries.
- `#EXT-X-BYTERANGE` (`len@off` and implicit-offset `len`), `#EXT-X-MAP` (initial and post-discontinuity), `#EXT-X-KEY` (`AES-128` and `SAMPLE-AES` with key rotation and 128-bit `IV`), `#EXT-X-DISCONTINUITY`, `#EXT-X-PROGRAM-DATE-TIME` (UTC `Z`, `-03:00`, `+02:00` RFC 3339 timestamps), and `#EXT-X-DATERANGE` ad-break markers.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(len, blob)` record in `fixture.bin`:
1. Fold `len`, auto-detect Master vs Media playlist.
2. **Master Playlist (`tag = 1`):**
   - Stream/walk all variants into `h_var` (`is_i_frame`, `uri`, `bandwidth`, `average_bandwidth`, `codecs`, `resolution`, `frame_rate`, `hdcp_level`, `audio`, `video`, `subtitles`, `closed_captions`), alternatives into `h_alt` (`media_type`, `uri`, `group_id`, `language`, `assoc_language`, `name`, `default`, `autoselect`, `forced`, `instream_id`, `characteristics`, `channels`), session data into `h_sdata` (`data_id`, `field`, `language`), and session keys into `h_skey` (`method`, `uri`, `iv`, `keyformat`, `keyformatversions`).
   - Fold header (`version`, `independent_segments`, `start`) and `(count, subhash)` for all 4 categories.
3. **Media Playlist (`tag = 2`):**
   - Stream/walk every segment folding `uri`, `duration` (`f32::to_bits`), `title`, `byte_range`, `discontinuity`, `key`, `map`, `program_date_time` (UTC Unix ms + offset seconds), and `daterange` (`id`, `class`, `start_date`, `end_date`, `duration`, `planned_duration`, `end_on_next`).
   - Fold `seg_count` and header fields (`version`, `target_duration`, `media_sequence`, `discontinuity_sequence`, `end_list`, `playlist_type`, `i_frames_only`, `independent_segments`, `start`).
4. At EOF verify `total > 0` and fold `master_count` (`6`), `media_count` (`12`), `total` (`18`), and `total_segments` (`1800`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x50465e1122fc2679`
- Dec: `5784414199098386041`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `hls_m3u8`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly to
  freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `m3u8-rs 6.0.1`:** Depends only on `nom 7` (pure Rust, `memchr` + `minimal-lexical`) and
  `chrono 0.4` with `default-features = false, features = ["std"]` (disabling `clock` and `wasmbind`,
  so no `iana-time-zone`, `js-sys`, or system clock imports) — compiles cleanly to freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
- **Upstream `m3u8-rs 6.0.1` parity notes:**
  - `m3u8-rs 6.0.1` has a known bug rejecting `#EXT-X-KEY:METHOD=NONE` without an `IV` attribute; the
    benchmark fixture uses `AES-128` and `SAMPLE-AES` keys with explicit `IV`s (while `hls_m3u8`
    accepts RFC 8216 `METHOD=NONE` without `IV` in its own library & tests).
  - `m3u8-rs 6.0.1` attaches `#EXT-X-KEY` and `#EXT-X-MAP` only to the segment immediately following
    the tag (`None` on subsequent segments); `hls_m3u8`'s `SegmentView.key`/`map` matches this exact
    semantics while additionally exposing RFC 8216 stateful `SegmentIter.active_key()` / `active_map()`.
