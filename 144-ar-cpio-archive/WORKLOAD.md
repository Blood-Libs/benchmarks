# 144-ar-cpio-archive Benchmark Workload (Unix `ar` GNU + BSD + Linux `cpio` Newc + CRC Decode)

## Libraries Compared
- **Blood:** `ar_cpio_archive` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `ar_cpio_archive.ArIter` (resolving GNU `//` long names and BSD `#1/<len>`
  extended names in place) and `ar_cpio_archive.CpioIter` (parsing `070701` Newc and `070702` CRC
  with strict 32-bit checksum verification) — **0 heap allocations** across the entire `one_call`
  on the real 240 KiB `fixture.bin` (verified by `@budget(max_heap_allocs: 0)` in BIR VM).
- **Rust:** `ar` `0.9.0` (`mdsteele/rust-ar`, MIT, `0` external dependencies) + `cpio` `0.5.0`
  (`jcreekmore/cpio-rs`, MIT, `0` external dependencies) — `ar::Archive::new(Cursor::new(blk))` +
  `io::Read` into a stack `[u8; 4096]` buffer, and `cpio::NewcReader::new(Cursor::new(blk))` +
  `io::Read` into the same stack buffer with 32-bit wrapping byte-sum CRC verification on `070702`.

## Fixture (`fixture.bin`)
Deterministic 4-block `u32 BE` length-prefixed binary stream (**240,708 bytes / 235.07 KiB**,
SHA-256 `6351e9d6c14ef2fe8f76a388fe0db5d1798539b5fb597b35f2b7c51672e312ae`) containing **175 archive
members** across 4 archives:
1. **Block 0 — GNU SVR4 `ar` (`68,264` bytes, `45` entries):**
   - `25` short `.o` members (`<= 15` chars with trailing `/`) and `20` long `.rcgu.o` members
     resolved via the `//` string table (`/\n` terminated, 2-byte aligned).
   - Alternating odd and even payload sizes (`1,050..1,850` B) exercising 2-byte `'\n'` alignment
     padding.
2. **Block 1 — BSD / Darwin `ar` (`59,000` bytes, `40` entries):**
   - Short Common-compatible `.o` names, long filenames (`> 16` chars), and filenames containing
     ASCII spaces encoded with BSD `#1/<padded_len>` (4-byte NUL padded).
   - Alternating odd and even payload sizes (`1,000..1,850` B) with 2-byte `'\n'` padding.
3. **Block 2 — Linux `cpio` SVR4 Newc `070701` (`61,616` bytes, `50` entries + `TRAILER!!!`):**
   - Realistic initramfs tree: `10` directories, `8` symlinks, `4` character devices (`/dev/null`,
     `/dev/zero`, `/dev/console`, `/dev/urandom`), `1` empty file, and `27` regular scripts/modules/tools
     exercising all 4 name and payload 4-byte alignment remainders (`0`, `1`, `2`, `3`).
4. **Block 3 — Linux `cpio` SVR4 CRC `070702` (`51,812` bytes, `40` entries + `TRAILER!!!`):**
   - `5` directories, `5` symlinks, and `30` firmware/RPM payload files with valid 32-bit wrapping
     byte-sum checksums (`c_check`) verified during decoding.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Read 4 `u32 BE`-framed blocks and verify exact consumption (`pos == data.len()`).
2. **Blocks 0 & 1 (Unix `ar`):**
   - Iterate all members (skipping GNU `//`), verify `entry.data.len() == entry.size`, and fold:
     `identifier.len()`, `identifier` bytes, `mtime`, `uid`, `gid`, `mode`, `size`, and every byte
     of the member payload.
   - Verify detected variant (`GNU = 1`, `BSD = 2`) and fold `variant_tag`, then `entry_count`.
3. **Blocks 2 & 3 (Linux `cpio`):**
   - Iterate all entries until `TRAILER!!!`, verifying exact format (`070701` vs `070702`),
     verifying strict 32-bit wrapping byte-sum CRC for every `070702` entry, and folding:
     `name.len()`, `name` bytes, `ino`, `mode`, `uid`, `gid`, `nlink`, `mtime`, `filesize`,
     `dev_major`, `dev_minor`, `rdev_major`, `rdev_minor`, `checksum` (`0` for Newc), and every
     byte of the entry payload.
   - Verify `TRAILER!!!` was seen and the block was consumed to the exact byte, then fold format
     tag (`1` Newc, `2` CRC) and `entry_count`.
4. Fold `total_entries` (`175`).

Independent JS wire oracle & Blood BIR VM verified checksum (`one_call(fixture.bin)`):
- Hex: `0xe20b3d88d0fcd2c6`
- Dec: `16288180135146607302`

## WASM32 Compatibility
Both Blood `ar_cpio_archive` (`caps: []`, `0 unsafe`) and Rust `ar 0.9.0` + `cpio 0.5.0` (both
with `0` external crate dependencies and using only in-memory `std::io::Cursor`/`Read`) compile to
freestanding `wasm32-unknown-unknown` with **0 host imports**.
