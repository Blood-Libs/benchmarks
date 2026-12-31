# 205-gpt-mbr Benchmark Workload (UEFI v2.10 GPT & Protective/Legacy MBR)

## Libraries Compared
- **Blood:** `gpt_mbr` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `@derive(Copy)` `gpt_mbr.GptDiskView.parse_strict`, `MasterBootRecordView`,
  `GptHeader`, `GptPartitionIter`, `GptPartitionEntryView`, IEEE CRC-32 (slicing-by-4 on
  `wasm32`, `std.hash.crc32_from` on native), and zero-alloc `name_utf8_into` — **0 heap
  allocations** across the entire 275.09 KiB `fixture.bin` (12 GPT+MBR disk images, 432
  partition slots, 144 active partitions), proven by `@budget(max_heap_allocs: 0)` in the
  Blood BIR VM.
- **Rust:** `gpt_disk_io` `0.17.0` + `gpt_disk_types` `0.16.1` (`google/gpt-disk-rs`,
  `MIT OR Apache-2.0`, `default-features = false`, `#![no_std]`, depending only on
  `bytemuck`, `crc`/`crc-catalog`, `ucs2`/`bit_field`, and `uguid`) —
  `BlockIoAdapter::new(disk, bs)` + `Disk::new`, `read_primary_gpt_header`,
  `read_secondary_gpt_header`, `calculate_header_crc32`, `gpt_partition_entry_array_iter`,
  and `crc::Crc::<u32>::new(&Crc32::ALGORITHM)` for primary and backup partition array
  CRC-32 verification.
  - *API note:* Upstream `gpt_disk_io` removed `SliceBlockIo` in `0.16.0` and replaced it
    with `BlockIoAdapter<&[u8]>` (`gpt_disk_io 0.16.0..=0.17.0`); `0.17.0` is the latest
    crates.io release matching upstream HEAD `8b61bc5`.

## Fixture (`fixture.bin`)
Deterministic framed binary stream (**281,696 bytes / 275.09 KiB**, SHA-256
`6acaba4deeb0a4327527ad8af9758af4f921152a2968ea292cfcd9af82cc8938`) of **12 complete real
UEFI GPT + Protective MBR disk images**, each framed as `(block_size: u32_le, disk_len:
u32_le, disk_bytes[disk_len])`:

| Disk | Block Size | Entry Slots | Array Blocks | Active Partitions | Total Blocks | Disk Bytes |
|---:|---:|---:|---:|---:|---:|---:|
| 0 | 512 B | 128 | 32 | 48 | 115 | 58,880 B |
| 1 | 4096 B | 128 | 4 | 8 | 19 | 77,824 B |
| 2 | 4096 B | 32 | 1 | 8 | 13 | 53,248 B |
| 3 | 512 B | 16 | 4 | 12 | 23 | 11,776 B |
| 4 | 512 B | 16 | 4 | 10 | 21 | 10,752 B |
| 5 | 512 B | 16 | 4 | 9 | 20 | 10,240 B |
| 6 | 512 B | 16 | 4 | 9 | 20 | 10,240 B |
| 7 | 512 B | 16 | 4 | 8 | 19 | 9,728 B |
| 8 | 512 B | 16 | 4 | 8 | 19 | 9,728 B |
| 9 | 512 B | 16 | 4 | 8 | 19 | 9,728 B |
| 10 | 512 B | 16 | 4 | 8 | 19 | 9,728 B |
| 11 | 512 B | 16 | 4 | 8 | 19 | 9,728 B |
| **Total** | **10×512 B, 2×4096 B** | **432** | — | **144** | — | **281,600 B (+ 96 B framing = 281,696 B)** |

Every disk image contains:
- Valid **Protective MBR** at LBA 0 (`0xEE` covering `LBA 1..total_blocks-1`, CHS geometry, `0x55 0xAA`).
- Valid **Primary GPT Header** at LBA 1 (`"EFI PART"`, rev `0x00010000`, `header_size = 92`, valid IEEE CRC-32).
- Valid **Primary Partition Entry Array** at LBA 2 (sparse non-contiguous active slots spanning 20 well-known Partition Type GUIDs: `EFI_SYSTEM`, `BIOS_BOOT`, `MICROSOFT_RESERVED`, `MICROSOFT_BASIC_DATA`, `MICROSOFT_LDM_METADATA`, `MICROSOFT_LDM_DATA`, `WINDOWS_RECOVERY`, `LINUX_FILESYSTEM`, `LINUX_SWAP`, `LINUX_LVM`, `LINUX_RAID`, `LINUX_HOME`, `LINUX_ROOT_X86_64`, `LINUX_ROOT_ARM64`, `APPLE_HFS_PLUS`, `APPLE_APFS`, `FREEBSD_UFS`, `FREEBSD_ZFS`, `CHROMEOS_KERNEL`, `CHROMEOS_ROOTFS`, varied `GptAttributes` flags + type-specific bits `48..63`, and multilingual BMP UTF-16LE labels: ASCII, Portuguese accents, CJK, Japanese, Cyrillic).
- Valid **Backup Partition Entry Array** and **Backup GPT Header** at the last LBA, cross-consistent with Primary and 100% CRC-32 verified.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `(block_size: u32_le, disk_len: u32_le, disk[disk_len])` in `fixture.bin`:
1. Parse & validate Protective MBR (LBA 0), Primary GPT Header (LBA 1 + header CRC-32),
   Backup GPT Header (last LBA + header CRC-32 + cross-validation against Primary), and
   both Primary & Backup Partition Entry Array CRC-32 checksums.
2. Fold `block_size`, `disk_len`, Protective MBR fields (`disk_signature`, `copy_protected`,
   `boot_signature`, slot 0 `os_type`, `starting_lba`, `size_in_lba`), Primary GPT Header
   fields (`header_size`, `header_crc32`, `my_lba`, `alternate_lba`, `first_usable_lba`,
   `last_usable_lba`, 16-byte mixed-endian `disk_guid`, `partition_entry_lba`,
   `number_of_partition_entries`, `size_of_partition_entry`, `partition_entry_array_crc32`),
   and Backup GPT Header fields (`header_crc32`, `my_lba`, `alternate_lba`,
   `partition_entry_lba`, `partition_entry_array_crc32`).
3. Iterate all active partitions in slot order: fold `slot`, 16-byte `type_guid`, 16-byte
   `unique_guid`, `starting_lba`, `ending_lba`, `attributes` (`u64`), decoded UTF-8 label
   length, and every UTF-8 label byte; fold `active_count` for the disk.
4. At EOF verify `disk_count > 0`, fold `disk_count` (`12`) and `total_active` (`144`).
   If result equals `REJECTED`, XOR with `1`.

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0xbbf3127bdfc2d95a`
- Dec: `13543188827677579610`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `gpt_mbr`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports** (using pure-Blood 4 KiB
  slicing-by-4 IEEE CRC-32 on `wasm32`).
- **Rust `gpt_disk_io 0.17.0` + `gpt_disk_types 0.16.1`:** both `#![no_std]` with
  `default-features = false`, pulling only `bytemuck`, `crc`/`crc-catalog`, `ucs2`/`bit_field`,
  and `uguid` — zero OS, filesystem, clock, or RNG calls; compiles to freestanding
  `wasm32-unknown-unknown` with **0 host imports**.
