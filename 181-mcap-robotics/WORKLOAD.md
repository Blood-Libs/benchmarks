# 181-mcap-robotics Benchmark Workload (Foxglove MCAP v0 Robotics / ROS2 Sensor-Log Container)

## Libraries Compared
- **Blood:** `mcap_robotics` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `mcap_robotics.McapView` (`SummaryView`, `StatisticsRecord`, `SummarySchemaIter`,
  `SummaryChannelIter`, `SummaryChunkIndexIter`, `SummaryAttachmentIndexIter`,
  `SummaryMetadataIndexIter`, `ChannelTopicCache`, `MessageIter` with IEEE CRC-32 slicing-by-4
  chunk verification) — **0 heap allocations** across the entire `one_call` on the real 249.08 KiB
  `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `mcap` `0.26.0` (`foxglove/mcap`, MIT, `default-features = false` to disable C
  `zstd`/`lz4` bindings, plus `enumset = "1.0.11"` already in `mcap`'s dependency graph) —
  `mcap::Summary::read(data)` + `mcap::MessageStream::new_with_options(data, enumset::enum_set!(mcap::read::Options::ValidateChunkCrcs))`.

## Fixture (`fixture.bin`)
Deterministic canonical Foxglove MCAP v0 robotics/ROS2 sensor-log container
(**255,056 bytes / 249.08 KiB**, SHA-256
`0fcc21d496d18ca12921ff60c526df0b28a7774a76a85e63bdabc2a068eb912a`):
- **Framing:** Leading and trailing 8-byte magic `"\x89MCAP0\r\n"`.
- **Header (`0x01`):** `profile = "ros2"`, `library = "mcap-bench-gen/0.1.0"`.
- **4 Schemas (`0x03`, IDs `1..=4`):**
  1. `sensor_msgs/msg/PointCloud2` (`ros2msg`)
  2. `sensor_msgs/msg/Imu` (`ros2msg`)
  3. `nav_msgs/msg/Odometry` (`ros2msg`)
  4. `foxglove.RobotTelemetry` (`protobuf`, 256-byte descriptor payload)
- **6 Channels (`0x04`, IDs `1..=6`):**
  1. `/lidar/points` (`cdr`, schema `1`, 360 B/msg)
  2. `/camera/imu` (`cdr`, schema `2`, 128 B/msg)
  3. `/odom` (`cdr`, schema `3`, 192 B/msg)
  4. `/tf` (`protobuf`, schema `4`, 96 B/msg)
  5. `/diagnostics` (`protobuf`, schema `4`, 112 B/msg)
  6. `/cmd_vel` (`cdr`, schema `0` / schemaless, 64 B/msg)
- **8 Uncompressed (`""`) Chunks (`0x06`) with valid IEEE CRC-32:**
  - `150` sensor messages per chunk = **`1,200` total messages** (Chunk 0 also declares all 4 Schemas
    and 6 Channels matching canonical Foxglove writer layout).
  - **48 `MessageIndex` (`0x07`)** records (6 channels × 8 chunks) immediately following each chunk.
- **1 `Attachment` (`0x09`)** (`"calibration/extrinsics.json"`, `"application/json"`, valid IEEE CRC-32).
- **2 `Metadata` (`0x0C`)** records (`"ros2_bag_metadata"`, `"robot_hardware_info"`).
- **`DataEnd` (`0x0F`)** with valid `data_section_crc` covering bytes `0..data_end_offset`.
- **Complete Grouped `Summary`:** 4 `Schema`s, 6 `Channel`s, 1 `Statistics` (`0x0B`), 8 `ChunkIndex`es
  (`0x08`), 1 `AttachmentIndex` (`0x0A`), 2 `MetadataIndex`es (`0x0D`), followed by 6 `SummaryOffset`
  (`0x0E`) records and `Footer` (`0x02`) with valid `summary_crc`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. **Phase 1 — Summary (`Summary::read` / `McapView.summary`):**
   - Fold `Statistics`: `message_count`, `schema_count`, `channel_count`, `attachment_count`,
     `metadata_count`, `chunk_count`, `message_start_time`, `message_end_time`, every
     `(channel_id, message_count)` pair in ascending `channel_id` order, and entry count.
   - Fold `Schemas` in ascending `id` order: `id`, `name.len()`, `name`, `encoding.len()`,
     `encoding`, `data.len()`, `data`, then `schema_count`.
   - Fold `Channels` in ascending `id` order: `id`, `schema_id` (`0` if schemaless), `topic.len()`,
     `topic`, `message_encoding.len()`, `message_encoding`, every `(key, value)` metadata entry
     in lexicographic key order, metadata entry count, then `channel_count`.
   - Fold `ChunkIndexes` in file order: `message_start_time`, `message_end_time`,
     `chunk_start_offset`, `chunk_length`, `message_index_length`, `compression.len()`,
     `compression`, `compressed_size`, `uncompressed_size`, every `(channel_id, offset)` in
     `message_index_offsets` in ascending `channel_id` order, entry count, then `chunk_index_count`.
   - Fold `AttachmentIndexes` in file order: `offset`, `length`, `log_time`, `create_time`,
     `data_size`, `name.len()`, `name`, `media_type.len()`, `media_type`, then `attachment_index_count`.
   - Fold `MetadataIndexes` in file order: `offset`, `length`, `name.len()`, `name`, then
     `metadata_index_count`.
2. **Phase 2 — Full Message Stream with Chunk CRC-32 Verification:**
   - Iterate all **1,200 messages** validating every chunk's IEEE CRC-32 (`view.messages_checked()`
     in Blood; `MessageStream::new_with_options(data, enum_set!(Options::ValidateChunkCrcs))` in Rust).
   - For each message fold: `channel_id`, resolved channel `topic.len()` and `topic` bytes,
     `sequence`, `log_time`, `publish_time`, `data.len()`, and every byte of `data`.
   - Verify `msg_count > 0 && msg_count == stats.message_count` and fold `msg_count`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x1d3090d96502f8ae`
- Dec: `2103340289359018158`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `mcap_robotics`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `mcap 0.26.0`:** With `default-features = false` (disabling optional C `zstd` and `lz4`
  features and `tokio`), `mcap`'s read path uses only in-memory `std::io::Cursor<&[u8]>` (`binrw`,
  `byteorder`, `crc32fast`, `enumset`, `bimap`, `log`, `thiserror`) with zero filesystem, clock,
  thread, or RNG syscalls — compiling cleanly to freestanding `wasm32-unknown-unknown` with
  **0 host imports**.
