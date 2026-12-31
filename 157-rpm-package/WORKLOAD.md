# 157-rpm-package Benchmark Workload (Linux RPM v4 Package Decode)

## Libraries Compared
- **Blood:** `rpm_package` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation streaming `RpmPackageView.parse`, `HeaderView`, `FileEntryIter`, and
  `DependencyIter` (proven `@budget(max_heap_allocs: 0)` across the entire 212,727-byte /
  30-package / 760-file / 559-dependency `one_call` pass in the Blood BIR VM).
- **Rust:** `rpm` `0.30.2` (`rpm-rs/rpm`, Apache-2.0 OR MIT, `default-features = false`) —
  canonical `rpm::PackageMetadata::parse(&mut Cursor::new(pkg_bytes))` -> metadata getters
  (`get_name`, `get_version`, `get_release`, `get_epoch`, `get_arch`, `get_license`,
  `get_build_time`, `get_installed_size`) -> `get_file_entries()` -> `get_requires()` ->
  `get_provides()`.

## Fixture (`fixture.bin`)
Deterministic `u32_be` length-prefixed binary stream (**212,727 bytes** / **207.74 KiB**, SHA-256
`af254a38df971473075db1cdf183e5f83813a8f649d81c6dd69e6bd07c81041b`) containing **30 canonical
Linux RPM v4 packages** totaling **760 file entries**, **377 `Requires`**, **182 `Provides`**,
and **120 changelog entries**, simulating an enterprise Fedora 41 / EL9 repository
(`kernel-headers`, `glibc`, `openssl-libs`, `nginx`, `postgresql-server`, `systemd`, `gcc`,
`rust`, `python3`, `bash`, `coreutils`, `curl`, `git-core`, `openssh-server`, `sqlite-libs`,
`zlib-ng-compat`, `zstd`, `valkey`, `haproxy`, `podman`, `llvm-libs`, `clang`, `cmake`,
`ninja-build`, `protobuf`, `grpc`, `ffmpeg-free`, `mesa-dri-drivers`, `libwayland-client`,
`pipewire`).

Every package includes:
- 96-byte Lead (`0xED 0xAB 0xEE 0xDB`, v3.0, `signature_type = 5`).
- 8-byte aligned Signature Header (`0x8E 0xAD 0xE8 0x01`, `HEADERSIGNATURES = 62` region tag,
  real SHA-256 header digest, MD5 header+payload digest, `SIGTAG_SIZE`, `SIGTAG_PAYLOADSIZE`,
  plus 0..7B alignment padding).
- Canonical Main Header (`0x8E 0xAD 0xE8 0x01`, `HEADERIMMUTABLE = 63` region tag, strictly
  ascending tags, natural 2/4/8B alignment, `RPMTAG_ENCODING = "utf-8"`, `RPMTAG_FILEDIGESTALGO = 8`
  SHA-256, 20–30 files including regular binaries/configs/docs/licenses + symlinks + ghosts,
  8–15 `Requires`, 4–8 `Provides`, 4 changelogs, and `cpio`/`zstd` payload descriptors).
- Zstd-framed payload stub (1024–2048 bytes).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each `u32_be`-framed RPM package in `fixture.bin`:
1. Fold `pkg_len`, `name`, `version`, `release`, `epoch` (`0` if absent), `arch`, `license`,
   `build_time`, `installed_size`.
2. Stream all `file_entries` folding `dirname`, `basename`, `size`, `mode.raw_mode()`, `digest`
   (`""` when absent), then `file_count`.
3. Stream all `requires` folding `name`, `version`, `flags.bits()`, then `req_count`.
4. Stream all `provides` folding `name`, `version`, `flags.bits()`, then `prov_count`.
5. At EOF verify `pkg_count > 0` and fold `total_files` (`760`), `total_deps` (`559`), and
   `pkg_count` (`30`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x869c72493760850c`
- Dec: `9699753356236457228`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `rpm_package`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `rpm 0.30.2`:** with `default-features = false`, optional OpenPGP/crypto (`signature-pgp`,
  `pgp`, `chrono`, `getrandom`) and compression C crates (`zstd`, `liblzma`, `flate2`, `bzip2`)
  are disabled. Its remaining dependencies (`base64`, `bitflags`, `digest`, `hex`, `itertools`,
  `log`, `memchr`, `nom`, `num`, `rpm-version`, `sha1`, `sha2`, `sha3`, `thiserror`, `zeroize`)
  are 100% pure Rust with no `getrandom` and `Timestamp::now()` dead-code-eliminated on the read
  path under fat LTO, targeting freestanding `wasm32-unknown-unknown` with **0 host imports**.
