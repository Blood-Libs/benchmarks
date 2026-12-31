#!/usr/bin/env node
// Deterministic fixture generator & independent JS wire oracle for
// 157-rpm-package (Linux RPM v4 Package Metadata, Files & Dependencies Decode).
//
// Produces `_bench/157-rpm-package/fixture.bin` (~210 KiB) containing 30 canonical
// `u32_be` length-prefixed Linux RPM v4 packages simulating an enterprise repository
// (kernel-headers, glibc, openssl-libs, nginx, postgresql-server, systemd, gcc, rustc,
// python3, bash, coreutils, curl, git, openssh-server, sqlite, zlib, zstd, redis, ...).
//
// Each package contains:
//   - Lead (96 bytes, magic 0xEDABEEDB, v3.0, signature_type = 5)
//   - Signature Header (magic 0x8EADE801, HEADERSIGNATURES region tag, SHA256/SIZE/PAYLOADSIZE/MD5,
//     aligned to 8-byte boundary with 0..7B zero padding)
//   - Main Header (magic 0x8EADE801, HEADERIMMUTABLE region tag, strictly sorted tags, natural
//     2/4/8B alignment, core metadata + 15..30 files + 8..15 requires + 4..8 provides + 4 changelogs)
//   - Zstd-prefixed payload stub (64..256 bytes)
//
// Zero randomness (`Math.random()` never used), zero wall-clock timestamps.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic xorshift64* PRNG
// ---------------------------------------------------------------------------
const MASK64 = 0xffff_ffff_ffff_ffffn;
let rngState = 0x9e37_79b9_7f4a_7c15n;

function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x ^= (x << 25n) & MASK64;
  x ^= x >> 27n;
  rngState = x;
  return (x * 0x2545_f491_4f6c_dd1dn) & MASK64;
}

function nextU32() {
  return Number(nextU64() & 0xffff_ffffn);
}

function nextRange(min, maxIncl) {
  return min + (nextU32() % (maxIncl - min + 1));
}

function deterministicHex64(label) {
  return crypto.createHash("sha256").update(label).digest("hex");
}

// ---------------------------------------------------------------------------
// Exact FNV-1a 64-bit contract (identical to Blood & Rust kernels)
// ---------------------------------------------------------------------------
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const FNV_PRIME = 0x0100_0000_01b3n;
const REJECTED = 0xdead_beef_dead_beefn;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldSlice(h, bytes) {
  h = mix(h, BigInt(bytes.length));
  return foldBytes(h, bytes);
}

const enc = new TextEncoder();

// ---------------------------------------------------------------------------
// RPM Wire Constants & Header Builder (Canonical RPM v4)
// ---------------------------------------------------------------------------
const TYPE_INT16 = 3;
const TYPE_INT32 = 4;
const TYPE_STRING = 6;
const TYPE_BIN = 7;
const TYPE_STRING_ARRAY = 8;
const TYPE_I18NSTRING = 9;

const TAG_HEADERSIGNATURES = 62;
const TAG_HEADERIMMUTABLE = 63;
const TAG_HEADERI18NTABLE = 100;

const SIGTAG_SHA256 = 273;
const SIGTAG_SIZE = 1000;
const SIGTAG_MD5 = 1004;
const SIGTAG_PAYLOADSIZE = 1007;

const TAG_NAME = 1000;
const TAG_VERSION = 1001;
const TAG_RELEASE = 1002;
const TAG_EPOCH = 1003;
const TAG_SUMMARY = 1004;
const TAG_DESCRIPTION = 1005;
const TAG_BUILDTIME = 1006;
const TAG_BUILDHOST = 1007;
const TAG_SIZE = 1009;
const TAG_VENDOR = 1011;
const TAG_LICENSE = 1014;
const TAG_PACKAGER = 1015;
const TAG_GROUP = 1016;
const TAG_URL = 1020;
const TAG_OS = 1021;
const TAG_ARCH = 1022;
const TAG_FILESIZES = 1028;
const TAG_FILEMODES = 1030;
const TAG_FILERDEVS = 1033;
const TAG_FILEMTIMES = 1034;
const TAG_FILEDIGESTS = 1035;
const TAG_FILELINKTOS = 1036;
const TAG_FILEFLAGS = 1037;
const TAG_FILEUSERNAME = 1039;
const TAG_FILEGROUPNAME = 1040;
const TAG_SOURCERPM = 1044;
const TAG_PROVIDENAME = 1047;
const TAG_REQUIREFLAGS = 1048;
const TAG_REQUIRENAME = 1049;
const TAG_REQUIREVERSION = 1050;
const TAG_CHANGELOGTIME = 1080;
const TAG_CHANGELOGNAME = 1081;
const TAG_CHANGELOGTEXT = 1082;
const TAG_PROVIDEFLAGS = 1112;
const TAG_PROVIDEVERSION = 1113;
const TAG_DIRINDEXES = 1116;
const TAG_BASENAMES = 1117;
const TAG_DIRNAMES = 1118;
const TAG_PAYLOADFORMAT = 1124;
const TAG_PAYLOADCOMPRESSOR = 1125;
const TAG_PAYLOADFLAGS = 1126;
const TAG_FILEDIGESTALGO = 5011;
const TAG_ENCODING = 5062;

const DEP_ANY = 0;
const DEP_LESS = 1 << 1;
const DEP_GREATER = 1 << 2;
const DEP_EQUAL = 1 << 3;
const DEP_LE = DEP_LESS | DEP_EQUAL;
const DEP_GE = DEP_GREATER | DEP_EQUAL;
const DEP_RPMLIB = 1 << 24;

const FILE_CONFIG = 1 << 0;
const FILE_DOC = 1 << 1;
const FILE_NOREPLACE = 1 << 4;
const FILE_GHOST = 1 << 6;
const FILE_LICENSE = 1 << 7;

function typeAlignment(t) {
  if (t === TYPE_INT16) return 2;
  if (t === TYPE_INT32) return 4;
  return 1;
}

function encodeStringBytes(s) {
  const b = enc.encode(s);
  const out = new Uint8Array(b.length + 1);
  out.set(b, 0);
  out[b.length] = 0;
  return out;
}

function encodeStringArrayBytes(arr) {
  const parts = arr.map((s) => encodeStringBytes(s));
  const total = parts.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function encodeU16Array(arr) {
  const out = new Uint8Array(arr.length * 2);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < arr.length; i++) dv.setUint16(i * 2, arr[i], false);
  return out;
}

function encodeU32Array(arr) {
  const out = new Uint8Array(arr.length * 4);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < arr.length; i++) dv.setUint32(i * 4, arr[i] >>> 0, false);
  return out;
}

function buildHeader(entries, regionTag, padTo8) {
  // Sort entries strictly ascending by tag
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  const storeChunks = [];
  let storeLen = 0;
  const offsets = [];

  for (const e of sorted) {
    const align = typeAlignment(e.type);
    const pad = align > 1 ? (align - (storeLen % align)) % align : 0;
    if (pad > 0) {
      storeChunks.push(new Uint8Array(pad));
      storeLen += pad;
    }
    offsets.push(storeLen);
    storeChunks.push(e.bytes);
    storeLen += e.bytes.length;
  }

  const totalEntries = sorted.length + 1; // include region tag at index 0
  const regionOffset = storeLen;
  const regionTrailer = new Uint8Array(16);
  const rdv = new DataView(regionTrailer.buffer);
  rdv.setUint32(0, regionTag, false);
  rdv.setUint32(4, TYPE_BIN, false);
  rdv.setInt32(8, -(totalEntries * 16), false);
  rdv.setUint32(12, 16, false);
  storeChunks.push(regionTrailer);
  storeLen += 16;

  const sigPad = padTo8 ? (8 - (storeLen % 8)) % 8 : 0;
  const headerLen = 16 + totalEntries * 16 + storeLen + sigPad;
  const out = new Uint8Array(headerLen);
  const dv = new DataView(out.buffer);

  // 16-byte header intro
  out[0] = 0x8e;
  out[1] = 0xad;
  out[2] = 0xe8;
  out[3] = 0x01;
  dv.setUint32(4, 0, false);
  dv.setUint32(8, totalEntries, false);
  dv.setUint32(12, storeLen, false);

  // Region entry at index 0
  let pos = 16;
  dv.setUint32(pos, regionTag, false);
  dv.setUint32(pos + 4, TYPE_BIN, false);
  dv.setUint32(pos + 8, regionOffset, false);
  dv.setUint32(pos + 12, 16, false);
  pos += 16;

  // Sorted user entries
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i];
    dv.setUint32(pos, e.tag, false);
    dv.setUint32(pos + 4, e.type, false);
    dv.setUint32(pos + 8, offsets[i], false);
    dv.setUint32(pos + 12, e.count, false);
    pos += 16;
  }

  for (const c of storeChunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function buildLead(leadName) {
  const out = new Uint8Array(96);
  const dv = new DataView(out.buffer);
  out[0] = 0xed;
  out[1] = 0xab;
  out[2] = 0xee;
  out[3] = 0xdb;
  out[4] = 3; // major
  out[5] = 0; // minor
  dv.setUint16(6, 0, false); // Binary
  dv.setUint16(8, 0, false); // arch
  const nb = enc.encode(leadName).subarray(0, 65);
  out.set(nb, 10);
  dv.setUint16(76, 1, false); // Linux OS
  dv.setUint16(78, 5, false); // Header-style signature
  return out;
}

// ---------------------------------------------------------------------------
// Realistic 30-Package Enterprise Linux Repository Catalog
// ---------------------------------------------------------------------------
const PACKAGES = [
  { name: "kernel-headers", ver: "6.12.8", rel: "200.fc41", epoch: null, arch: "x86_64", lic: "GPL-2.0-only", grp: "Development/System", url: "https://www.kernel.org/", summary: "Header files for the Linux kernel for use by glibc", dirs: ["/usr/include/linux/", "/usr/include/asm/", "/usr/include/asm-generic/", "/usr/share/doc/kernel-headers/"] },
  { name: "glibc", ver: "2.40", rel: "14.fc41", epoch: null, arch: "x86_64", lic: "LGPL-2.1-or-later", grp: "System Environment/Libraries", url: "https://www.gnu.org/software/glibc/", summary: "The GNU libc libraries", dirs: ["/usr/lib64/", "/usr/sbin/", "/etc/", "/usr/share/licenses/glibc/"] },
  { name: "openssl-libs", ver: "3.2.2", rel: "9.el9", epoch: 1, arch: "x86_64", lic: "Apache-2.0", grp: "System Environment/Libraries", url: "https://www.openssl.org/", summary: "A general purpose cryptography library with TLS implementation", dirs: ["/usr/lib64/", "/etc/pki/tls/", "/usr/lib64/ossl-modules/", "/usr/share/licenses/openssl-libs/"] },
  { name: "nginx", ver: "1.26.2", rel: "2.el9", epoch: 2, arch: "x86_64", lic: "BSD-2-Clause", grp: "System Environment/Daemons", url: "https://nginx.org/", summary: "A high performance web server and reverse proxy server", dirs: ["/usr/sbin/", "/etc/nginx/", "/etc/nginx/conf.d/", "/usr/share/nginx/html/", "/var/log/nginx/"] },
  { name: "postgresql-server", ver: "16.6", rel: "1.el9", epoch: null, arch: "x86_64", lic: "PostgreSQL", grp: "Applications/Databases", url: "https://www.postgresql.org/", summary: "The programs needed to create and run a PostgreSQL server", dirs: ["/usr/bin/", "/usr/lib64/pgsql/", "/usr/share/pgsql/", "/var/lib/pgsql/"] },
  { name: "systemd", ver: "256.9", rel: "1.fc41", epoch: null, arch: "x86_64", lic: "LGPL-2.1-or-later AND MIT", grp: "System Environment/Base", url: "https://systemd.io/", summary: "System and Service Manager", dirs: ["/usr/lib/systemd/", "/usr/bin/", "/usr/sbin/", "/etc/systemd/", "/usr/lib/systemd/system/"] },
  { name: "gcc", ver: "14.2.1", rel: "6.fc41", epoch: null, arch: "x86_64", lic: "GPL-3.0-or-later", grp: "Development/Languages", url: "https://gcc.gnu.org/", summary: "Various compilers (C, C++, Objective-C, ...)", dirs: ["/usr/bin/", "/usr/libexec/gcc/x86_64-redhat-linux/14/", "/usr/lib/gcc/x86_64-redhat-linux/14/", "/usr/share/man/man1/"] },
  { name: "rust", ver: "1.83.0", rel: "1.fc41", epoch: null, arch: "x86_64", lic: "Apache-2.0 OR MIT", grp: "Development/Languages", url: "https://www.rust-lang.org/", summary: "The Rust Programming Language", dirs: ["/usr/bin/", "/usr/lib64/", "/usr/lib/rustlib/x86_64-unknown-linux-gnu/lib/", "/usr/share/doc/rust/"] },
  { name: "python3", ver: "3.13.1", rel: "1.fc41", epoch: null, arch: "x86_64", lic: "Python-2.0.1", grp: "Development/Languages", url: "https://www.python.org/", summary: "Python 3 interpreter and core standard library", dirs: ["/usr/bin/", "/usr/lib64/python3.13/", "/usr/lib64/python3.13/lib-dynload/", "/usr/share/man/man1/"] },
  { name: "bash", ver: "5.2.32", rel: "1.fc41", epoch: null, arch: "x86_64", lic: "GPL-3.0-or-later", grp: "System Environment/Shells", url: "https://www.gnu.org/software/bash/", summary: "The GNU Bourne Again shell", dirs: ["/usr/bin/", "/etc/skel/", "/usr/share/doc/bash/", "/usr/share/info/"] },
  { name: "coreutils", ver: "9.5", rel: "11.fc41", epoch: null, arch: "x86_64", lic: "GPL-3.0-or-later", grp: "System Environment/Base", url: "https://www.gnu.org/software/coreutils/", summary: "A set of basic GNU tools commonly used in shell scripts", dirs: ["/usr/bin/", "/usr/libexec/coreutils/", "/usr/share/man/man1/"] },
  { name: "curl", ver: "8.9.1", rel: "3.fc41", epoch: null, arch: "x86_64", lic: "curl", grp: "Applications/Internet", url: "https://curl.se/", summary: "A utility for getting files from remote servers", dirs: ["/usr/bin/", "/usr/lib64/", "/usr/share/zsh/site-functions/", "/usr/share/man/man1/"] },
  { name: "git-core", ver: "2.47.1", rel: "1.fc41", epoch: null, arch: "x86_64", lic: "GPL-2.0-only", grp: "Development/Tools", url: "https://git-scm.com/", summary: "Core package of git with minimal functional requirements", dirs: ["/usr/bin/", "/usr/libexec/git-core/", "/usr/share/git-core/templates/", "/usr/share/doc/git-core/"] },
  { name: "openssh-server", ver: "9.8p1", rel: "4.fc41", epoch: null, arch: "x86_64", lic: "BSD-2-Clause", grp: "System Environment/Daemons", url: "https://www.openssh.com/", summary: "An open source SSH server daemon", dirs: ["/usr/sbin/", "/usr/libexec/openssh/", "/etc/ssh/", "/usr/lib/systemd/system/"] },
  { name: "sqlite-libs", ver: "3.46.1", rel: "2.fc41", epoch: null, arch: "x86_64", lic: "blessing", grp: "System Environment/Libraries", url: "https://www.sqlite.org/", summary: "Shared library for the sqlite3 embeddable SQL database engine", dirs: ["/usr/lib64/", "/usr/share/licenses/sqlite-libs/", "/usr/share/doc/sqlite-libs/"] },
  { name: "zlib-ng-compat", ver: "2.2.2", rel: "1.fc41", epoch: null, arch: "x86_64", lic: "Zlib", grp: "System Environment/Libraries", url: "https://github.com/zlib-ng/zlib-ng", summary: "Zlib implementation for systems with modern CPUs", dirs: ["/usr/lib64/", "/usr/share/licenses/zlib-ng-compat/"] },
  { name: "zstd", ver: "1.5.6", rel: "2.fc41", epoch: null, arch: "x86_64", lic: "BSD-3-Clause AND GPL-2.0-only", grp: "Applications/Archiving", url: "https://facebook.github.io/zstd/", summary: "Zstd compression library and command line utility", dirs: ["/usr/bin/", "/usr/lib64/", "/usr/share/man/man1/"] },
  { name: "valkey", ver: "8.0.1", rel: "1.fc41", epoch: null, arch: "x86_64", lic: "BSD-3-Clause", grp: "Applications/Databases", url: "https://valkey.io/", summary: "A persistent key-value database", dirs: ["/usr/bin/", "/etc/valkey/", "/usr/lib/systemd/system/", "/var/lib/valkey/"] },
  { name: "haproxy", ver: "3.0.6", rel: "1.el9", epoch: null, arch: "x86_64", lic: "GPL-2.0-or-later", grp: "System Environment/Daemons", url: "https://www.haproxy.org/", summary: "HAProxy reverse proxy for high availability environments", dirs: ["/usr/sbin/", "/etc/haproxy/", "/usr/share/haproxy/", "/var/lib/haproxy/"] },
  { name: "podman", ver: "5.3.1", rel: "1.fc41", epoch: 5, arch: "x86_64", lic: "Apache-2.0", grp: "Applications/System", url: "https://podman.io/", summary: "Manage Pods, Containers and Container Images", dirs: ["/usr/bin/", "/usr/libexec/podman/", "/usr/lib/systemd/system/", "/usr/share/man/man1/"] },
  { name: "llvm-libs", ver: "19.1.4", rel: "1.fc41", epoch: null, arch: "x86_64", lic: "Apache-2.0 WITH LLVM-exception", grp: "Development/Libraries", url: "https://llvm.org/", summary: "LLVM shared libraries", dirs: ["/usr/lib64/", "/usr/lib64/llvm19/lib/", "/usr/share/licenses/llvm-libs/"] },
  { name: "clang", ver: "19.1.4", rel: "1.fc41", epoch: null, arch: "x86_64", lic: "Apache-2.0 WITH LLVM-exception", grp: "Development/Languages", url: "https://clang.llvm.org/", summary: "A C language family front-end for LLVM", dirs: ["/usr/bin/", "/usr/lib64/clang/19/include/", "/usr/share/clang/"] },
  { name: "cmake", ver: "3.30.5", rel: "2.fc41", epoch: null, arch: "x86_64", lic: "BSD-3-Clause", grp: "Development/Tools", url: "https://cmake.org/", summary: "Cross-platform make system", dirs: ["/usr/bin/", "/usr/share/cmake/Modules/", "/usr/share/cmake/Templates/"] },
  { name: "ninja-build", ver: "1.12.1", rel: "2.fc41", epoch: null, arch: "x86_64", lic: "Apache-2.0", grp: "Development/Tools", url: "https://ninja-build.org/", summary: "Small build system with a focus on speed", dirs: ["/usr/bin/", "/usr/share/doc/ninja-build/", "/usr/share/bash-completion/completions/"] },
  { name: "protobuf", ver: "3.25.5", rel: "1.fc41", epoch: null, arch: "aarch64", lic: "BSD-3-Clause", grp: "Development/Libraries", url: "https://protobuf.dev/", summary: "Protocol Buffers - Google's data interchange format", dirs: ["/usr/lib64/", "/usr/include/google/protobuf/", "/usr/share/licenses/protobuf/"] },
  { name: "grpc", ver: "1.65.4", rel: "2.fc41", epoch: null, arch: "aarch64", lic: "Apache-2.0", grp: "Development/Libraries", url: "https://grpc.io/", summary: "Modern open source high performance RPC framework", dirs: ["/usr/lib64/", "/usr/share/grpc/", "/usr/share/licenses/grpc/"] },
  { name: "ffmpeg-free", ver: "7.0.2", rel: "4.fc41", epoch: 1, arch: "x86_64", lic: "LGPL-2.1-or-later", grp: "Applications/Multimedia", url: "https://ffmpeg.org/", summary: "Complete solution to record, convert and stream audio and video", dirs: ["/usr/bin/", "/usr/lib64/", "/usr/share/ffmpeg/", "/usr/share/man/man1/"] },
  { name: "mesa-dri-drivers", ver: "24.2.8", rel: "1.fc41", epoch: null, arch: "x86_64", lic: "MIT AND BSD-3-Clause", grp: "User Interface/X Hardware Support", url: "https://mesa3d.org/", summary: "Mesa-based DRI drivers", dirs: ["/usr/lib64/dri/", "/usr/share/drirc.d/", "/usr/share/licenses/mesa-dri-drivers/"] },
  { name: "libwayland-client", ver: "1.23.1", rel: "1.fc41", epoch: null, arch: "aarch64", lic: "MIT", grp: "System Environment/Libraries", url: "https://wayland.freedesktop.org/", summary: "Wayland client library", dirs: ["/usr/lib64/", "/usr/share/licenses/libwayland-client/"] },
  { name: "pipewire", ver: "1.2.7", rel: "1.fc41", epoch: null, arch: "x86_64", lic: "MIT", grp: "Applications/Multimedia", url: "https://pipewire.org/", summary: "Media Sharing Server", dirs: ["/usr/bin/", "/usr/lib64/pipewire-0.3/", "/usr/share/pipewire/", "/usr/lib/systemd/user/"] },
];

const COMMON_REQS = [
  ["glibc", "2.38", DEP_GE],
  ["libc.so.6(GLIBC_2.34)(64bit)", "", DEP_ANY],
  ["libgcc_s.so.1()(64bit)", "", DEP_ANY],
  ["libm.so.6(GLIBC_2.29)(64bit)", "", DEP_ANY],
  ["libz.so.1()(64bit)", "", DEP_ANY],
  ["libzstd.so.1()(64bit)", "", DEP_ANY],
  ["libcrypto.so.3(OPENSSL_3.0.0)(64bit)", "", DEP_ANY],
  ["libssl.so.3(OPENSSL_3.0.0)(64bit)", "", DEP_ANY],
  ["libsystemd.so.0(LIBSYSTEMD_209)(64bit)", "", DEP_ANY],
  ["rtld(GNU_HASH)", "", DEP_ANY],
  ["/bin/sh", "", DEP_ANY],
  ["rpmlib(CompressedFileNames)", "3.0.4-1", DEP_RPMLIB | DEP_LE],
  ["rpmlib(FileDigests)", "4.6.0-1", DEP_RPMLIB | DEP_LE],
  ["rpmlib(PayloadFilesHavePrefix)", "4.0-1", DEP_RPMLIB | DEP_LE],
  ["rpmlib(PayloadIsZstd)", "5.4.18-1", DEP_RPMLIB | DEP_LE],
];

function generateRpmPackage(spec, pkgIdx) {
  const nFiles = nextRange(20, 30);
  const dirs = spec.dirs;
  const basenames = [];
  const dirindexes = [];
  const filesizes = [];
  const filemodes = [];
  const filerdevs = [];
  const filemtimes = [];
  const filedigests = [];
  const filelinktos = [];
  const fileflags = [];
  const fileusers = [];
  const filegroups = [];

  const buildTime = 1_725_000_000 + pkgIdx * 86_400 + nextRange(0, 43_200);
  let installedSize = 0;

  for (let i = 0; i < nFiles; i++) {
    const dirIdx = i % dirs.length;
    const dir = dirs[dirIdx];
    const isSymlink = i === nFiles - 2;
    const isGhost = i === nFiles - 1 && dir.startsWith("/var/");
    const isConfig = !isSymlink && !isGhost && dir.startsWith("/etc/");
    const isDoc = !isSymlink && !isGhost && (dir.includes("/doc/") || dir.includes("/man/"));
    const isLicense = !isSymlink && !isGhost && dir.includes("/licenses/");

    let base;
    if (isSymlink) {
      base = `${spec.name}-current`;
    } else if (isConfig) {
      base = `${spec.name}-${i}.conf`;
    } else if (isLicense) {
      base = `LICENSE-${i}.txt`;
    } else if (dir.includes("/lib")) {
      base = `lib${spec.name.replace(/[^a-z0-9]/g, "")}_${i}.so.1`;
    } else {
      base = `${spec.name}-tool-${i}`;
    }

    dirindexes.push(dirIdx);
    basenames.push(base);
    filerdevs.push(0);
    filemtimes.push(buildTime - i * 17);
    fileusers.push(dir.startsWith("/var/") ? spec.name.split("-")[0] : "root");
    filegroups.push(dir.startsWith("/var/") ? spec.name.split("-")[0] : "root");

    if (isSymlink) {
      const target = `${spec.name}-tool-0`;
      filesizes.push(target.length);
      filemodes.push(0o120777); // symlink
      filedigests.push("");
      filelinktos.push(target);
      fileflags.push(0);
    } else if (isGhost) {
      filesizes.push(0);
      filemodes.push(0o100640);
      filedigests.push("");
      filelinktos.push("");
      fileflags.push(FILE_GHOST);
    } else {
      const fsize = nextRange(512, 650_000);
      installedSize += fsize;
      filesizes.push(fsize);
      const perms = dir.includes("/bin") || dir.includes("/sbin") || dir.includes("/lib") ? 0o755 : 0o644;
      filemodes.push(0o100000 | perms);
      filedigests.push(deterministicHex64(`${spec.name}:${spec.ver}:${dir}${base}:${fsize}`));
      filelinktos.push("");
      let ff = 0;
      if (isConfig) ff |= FILE_CONFIG | FILE_NOREPLACE;
      if (isDoc) ff |= FILE_DOC;
      if (isLicense) ff |= FILE_LICENSE;
      fileflags.push(ff);
    }
  }

  const nReqs = nextRange(8, 15);
  const reqNames = [];
  const reqVersions = [];
  const reqFlags = [];
  for (let i = 0; i < nReqs; i++) {
    const [rn, rv, rf] = COMMON_REQS[i];
    reqNames.push(rn);
    reqVersions.push(rv);
    reqFlags.push(rf);
  }

  const nProvs = nextRange(4, 8);
  const provNames = [];
  const provVersions = [];
  const provFlags = [];
  const evrStr = spec.epoch !== null ? `${spec.epoch}:${spec.ver}-${spec.rel}` : `${spec.ver}-${spec.rel}`;
  provNames.push(spec.name);
  provVersions.push(evrStr);
  provFlags.push(DEP_EQUAL);
  provNames.push(`${spec.name}(${spec.arch === "x86_64" ? "x86-64" : "aarch-64"})`);
  provVersions.push(evrStr);
  provFlags.push(DEP_EQUAL);
  for (let i = 2; i < nProvs; i++) {
    provNames.push(`bundled(${spec.name}-mod${i})`);
    provVersions.push(`${spec.ver}.${i}`);
    provFlags.push(DEP_EQUAL);
  }

  const clTimes = [];
  const clNames = [];
  const clTexts = [];
  for (let c = 0; c < 4; c++) {
    clTimes.push(buildTime - c * 2_592_000);
    clNames.push(`Release Engineering <releng@fedoraproject.org> - ${spec.ver}-${Math.max(1, 5 - c)}`);
    clTexts.push(`- Rebuild ${spec.name} ${spec.ver} for Fedora 41 / EL9 toolchain update and CVE hardening (patchset #${4 - c})`);
  }

  const mainEntries = [
    { tag: TAG_HEADERI18NTABLE, type: TYPE_STRING_ARRAY, count: 1, bytes: encodeStringArrayBytes(["C"]) },
    { tag: TAG_NAME, type: TYPE_STRING, count: 1, bytes: encodeStringBytes(spec.name) },
    { tag: TAG_VERSION, type: TYPE_STRING, count: 1, bytes: encodeStringBytes(spec.ver) },
    { tag: TAG_RELEASE, type: TYPE_STRING, count: 1, bytes: encodeStringBytes(spec.rel) },
    { tag: TAG_SUMMARY, type: TYPE_I18NSTRING, count: 1, bytes: encodeStringBytes(spec.summary) },
    { tag: TAG_DESCRIPTION, type: TYPE_I18NSTRING, count: 1, bytes: encodeStringBytes(`${spec.summary}. Built deterministically for RPM v4 benchmark verification.`) },
    { tag: TAG_BUILDTIME, type: TYPE_INT32, count: 1, bytes: encodeU32Array([buildTime]) },
    { tag: TAG_BUILDHOST, type: TYPE_STRING, count: 1, bytes: encodeStringBytes(`buildvm-${spec.arch}-0${(pkgIdx % 4) + 1}.fedoraproject.org`) },
    { tag: TAG_SIZE, type: TYPE_INT32, count: 1, bytes: encodeU32Array([installedSize]) },
    { tag: TAG_VENDOR, type: TYPE_STRING, count: 1, bytes: encodeStringBytes("Fedora Project") },
    { tag: TAG_LICENSE, type: TYPE_STRING, count: 1, bytes: encodeStringBytes(spec.lic) },
    { tag: TAG_PACKAGER, type: TYPE_STRING, count: 1, bytes: encodeStringBytes("Fedora Project") },
    { tag: TAG_GROUP, type: TYPE_I18NSTRING, count: 1, bytes: encodeStringBytes(spec.grp) },
    { tag: TAG_URL, type: TYPE_STRING, count: 1, bytes: encodeStringBytes(spec.url) },
    { tag: TAG_OS, type: TYPE_STRING, count: 1, bytes: encodeStringBytes("linux") },
    { tag: TAG_ARCH, type: TYPE_STRING, count: 1, bytes: encodeStringBytes(spec.arch) },
    { tag: TAG_FILESIZES, type: TYPE_INT32, count: nFiles, bytes: encodeU32Array(filesizes) },
    { tag: TAG_FILEMODES, type: TYPE_INT16, count: nFiles, bytes: encodeU16Array(filemodes) },
    { tag: TAG_FILERDEVS, type: TYPE_INT16, count: nFiles, bytes: encodeU16Array(filerdevs) },
    { tag: TAG_FILEMTIMES, type: TYPE_INT32, count: nFiles, bytes: encodeU32Array(filemtimes) },
    { tag: TAG_FILEDIGESTS, type: TYPE_STRING_ARRAY, count: nFiles, bytes: encodeStringArrayBytes(filedigests) },
    { tag: TAG_FILELINKTOS, type: TYPE_STRING_ARRAY, count: nFiles, bytes: encodeStringArrayBytes(filelinktos) },
    { tag: TAG_FILEFLAGS, type: TYPE_INT32, count: nFiles, bytes: encodeU32Array(fileflags) },
    { tag: TAG_FILEUSERNAME, type: TYPE_STRING_ARRAY, count: nFiles, bytes: encodeStringArrayBytes(fileusers) },
    { tag: TAG_FILEGROUPNAME, type: TYPE_STRING_ARRAY, count: nFiles, bytes: encodeStringArrayBytes(filegroups) },
    { tag: TAG_SOURCERPM, type: TYPE_STRING, count: 1, bytes: encodeStringBytes(`${spec.name}-${spec.ver}-${spec.rel}.src.rpm`) },
    { tag: TAG_PROVIDENAME, type: TYPE_STRING_ARRAY, count: nProvs, bytes: encodeStringArrayBytes(provNames) },
    { tag: TAG_REQUIREFLAGS, type: TYPE_INT32, count: nReqs, bytes: encodeU32Array(reqFlags) },
    { tag: TAG_REQUIRENAME, type: TYPE_STRING_ARRAY, count: nReqs, bytes: encodeStringArrayBytes(reqNames) },
    { tag: TAG_REQUIREVERSION, type: TYPE_STRING_ARRAY, count: nReqs, bytes: encodeStringArrayBytes(reqVersions) },
    { tag: TAG_CHANGELOGTIME, type: TYPE_INT32, count: 4, bytes: encodeU32Array(clTimes) },
    { tag: TAG_CHANGELOGNAME, type: TYPE_STRING_ARRAY, count: 4, bytes: encodeStringArrayBytes(clNames) },
    { tag: TAG_CHANGELOGTEXT, type: TYPE_STRING_ARRAY, count: 4, bytes: encodeStringArrayBytes(clTexts) },
    { tag: TAG_PROVIDEFLAGS, type: TYPE_INT32, count: nProvs, bytes: encodeU32Array(provFlags) },
    { tag: TAG_PROVIDEVERSION, type: TYPE_STRING_ARRAY, count: nProvs, bytes: encodeStringArrayBytes(provVersions) },
    { tag: TAG_DIRINDEXES, type: TYPE_INT32, count: nFiles, bytes: encodeU32Array(dirindexes) },
    { tag: TAG_BASENAMES, type: TYPE_STRING_ARRAY, count: nFiles, bytes: encodeStringArrayBytes(basenames) },
    { tag: TAG_DIRNAMES, type: TYPE_STRING_ARRAY, count: dirs.length, bytes: encodeStringArrayBytes(dirs) },
    { tag: TAG_PAYLOADFORMAT, type: TYPE_STRING, count: 1, bytes: encodeStringBytes("cpio") },
    { tag: TAG_PAYLOADCOMPRESSOR, type: TYPE_STRING, count: 1, bytes: encodeStringBytes("zstd") },
    { tag: TAG_PAYLOADFLAGS, type: TYPE_STRING, count: 1, bytes: encodeStringBytes("19") },
    { tag: TAG_FILEDIGESTALGO, type: TYPE_INT32, count: 1, bytes: encodeU32Array([8]) }, // SHA2-256
    { tag: TAG_ENCODING, type: TYPE_STRING, count: 1, bytes: encodeStringBytes("utf-8") },
  ];

  if (spec.epoch !== null) {
    mainEntries.push({ tag: TAG_EPOCH, type: TYPE_INT32, count: 1, bytes: encodeU32Array([spec.epoch]) });
  }

  const mainHeader = buildHeader(mainEntries, TAG_HEADERIMMUTABLE, false);

  // Zstd-framed stub payload (1024..2048 bytes)
  const payloadLen = nextRange(1024, 2048);
  const payload = new Uint8Array(payloadLen);
  payload[0] = 0x28;
  payload[1] = 0xb5;
  payload[2] = 0x2f;
  payload[3] = 0xfd;
  for (let i = 4; i < payloadLen; i++) {
    payload[i] = nextU32() & 0xff;
  }

  const hdrSha256 = crypto.createHash("sha256").update(mainHeader).digest("hex");
  const md5Bytes = crypto.createHash("md5").update(mainHeader).update(payload).digest();

  const sigEntries = [
    { tag: SIGTAG_SHA256, type: TYPE_STRING, count: 1, bytes: encodeStringBytes(hdrSha256) },
    { tag: SIGTAG_SIZE, type: TYPE_INT32, count: 1, bytes: encodeU32Array([mainHeader.length + payload.length]) },
    { tag: SIGTAG_MD5, type: TYPE_BIN, count: 16, bytes: new Uint8Array(md5Bytes) },
    { tag: SIGTAG_PAYLOADSIZE, type: TYPE_INT32, count: 1, bytes: encodeU32Array([payload.length]) },
  ];

  const sigHeader = buildHeader(sigEntries, TAG_HEADERSIGNATURES, true);
  const lead = buildLead(`${spec.name}-${spec.ver}-${spec.rel}`);

  const full = new Uint8Array(lead.length + sigHeader.length + mainHeader.length + payload.length);
  let off = 0;
  full.set(lead, off); off += lead.length;
  full.set(sigHeader, off); off += sigHeader.length;
  full.set(mainHeader, off); off += mainHeader.length;
  full.set(payload, off);

  return { bytes: full, nFiles, nReqs, nProvs };
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (parses raw fixture.bin directly from wire bytes!)
// ---------------------------------------------------------------------------
function readNulStr(buf, pos, limit) {
  let end = pos;
  while (end < limit && buf[end] !== 0) end++;
  if (end >= limit) throw new Error(`unterminated string at ${pos}`);
  return [buf.subarray(pos, end), end + 1];
}

function parseHeaderWire(buf, start, isSig) {
  const dv = new DataView(buf.buffer, buf.byteOffset + start);
  if (buf[start] !== 0x8e || buf[start + 1] !== 0xad || buf[start + 2] !== 0xe8 || buf[start + 3] !== 1) {
    throw new Error(`bad header magic at ${start}`);
  }
  const nEntries = dv.getUint32(8, false);
  const dataSize = dv.getUint32(12, false);
  const storeOff = start + 16 + nEntries * 16;
  const totalUnpadded = 16 + nEntries * 16 + dataSize;
  const pad = isSig ? (8 - (dataSize % 8)) % 8 : 0;

  const entries = new Map();
  for (let i = 0; i < nEntries; i++) {
    const eoff = 16 + i * 16;
    const tag = dv.getUint32(eoff, false);
    const type = dv.getUint32(eoff + 4, false);
    const offset = dv.getUint32(eoff + 8, false);
    const count = dv.getUint32(eoff + 12, false);
    if (!entries.has(tag)) entries.set(tag, { tag, type, offset, count });
  }
  const storeLimit = storeOff + dataSize;
  return {
    totalBytes: totalUnpadded + pad,
    getString(tag) {
      const e = entries.get(tag);
      if (!e) throw new Error(`missing tag ${tag}`);
      return readNulStr(buf, storeOff + e.offset, storeLimit)[0];
    },
    getU32(tag) {
      const e = entries.get(tag);
      if (!e) return null;
      return new DataView(buf.buffer, buf.byteOffset + storeOff + e.offset).getUint32(0, false);
    },
    getU16Array(tag) {
      const e = entries.get(tag);
      const out = [];
      const edv = new DataView(buf.buffer, buf.byteOffset + storeOff + e.offset);
      for (let i = 0; i < e.count; i++) out.push(edv.getUint16(i * 2, false));
      return out;
    },
    getU32Array(tag) {
      const e = entries.get(tag);
      const out = [];
      const edv = new DataView(buf.buffer, buf.byteOffset + storeOff + e.offset);
      for (let i = 0; i < e.count; i++) out.push(edv.getUint32(i * 4, false));
      return out;
    },
    getStringArray(tag) {
      const e = entries.get(tag);
      const out = [];
      let p = storeOff + e.offset;
      for (let i = 0; i < e.count; i++) {
        const [s, next] = readNulStr(buf, p, storeLimit);
        out.push(s);
        p = next;
      }
      return out;
    },
  };
}

function oracleOneCall(data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let h = FNV_OFFSET;
  let pos = 0;
  let pkgCount = 0n;
  let totalFiles = 0n;
  let totalDeps = 0n;

  while (pos < data.length) {
    const plen = dv.getUint32(pos, false);
    pos += 4;
    const pkg = data.subarray(pos, pos + plen);
    pos += plen;

    if (pkg[0] !== 0xed || pkg[1] !== 0xab || pkg[2] !== 0xee || pkg[3] !== 0xdb) {
      throw new Error("bad lead magic");
    }
    const sig = parseHeaderWire(pkg, 96, true);
    const hdr = parseHeaderWire(pkg, 96 + sig.totalBytes, false);

    h = mix(h, BigInt(pkg.length));
    h = foldSlice(h, hdr.getString(TAG_NAME));
    h = foldSlice(h, hdr.getString(TAG_VERSION));
    h = foldSlice(h, hdr.getString(TAG_RELEASE));
    const ep = hdr.getU32(TAG_EPOCH);
    h = mix(h, BigInt(ep === null ? 0 : ep));
    h = foldSlice(h, hdr.getString(TAG_ARCH));
    h = foldSlice(h, hdr.getString(TAG_LICENSE));
    h = mix(h, BigInt(hdr.getU32(TAG_BUILDTIME)));
    h = mix(h, BigInt(hdr.getU32(TAG_SIZE)));

    const dirs = hdr.getStringArray(TAG_DIRNAMES);
    const dirIdxs = hdr.getU32Array(TAG_DIRINDEXES);
    const bases = hdr.getStringArray(TAG_BASENAMES);
    const sizes = hdr.getU32Array(TAG_FILESIZES);
    const modes = hdr.getU16Array(TAG_FILEMODES);
    const digests = hdr.getStringArray(TAG_FILEDIGESTS);

    for (let i = 0; i < bases.length; i++) {
      h = foldSlice(h, dirs[dirIdxs[i]]);
      h = foldSlice(h, bases[i]);
      h = mix(h, BigInt(sizes[i]));
      h = mix(h, BigInt(modes[i]));
      h = foldSlice(h, digests[i]);
    }
    h = mix(h, BigInt(bases.length));
    totalFiles += BigInt(bases.length);

    const rNames = hdr.getStringArray(TAG_REQUIRENAME);
    const rVers = hdr.getStringArray(TAG_REQUIREVERSION);
    const rFlags = hdr.getU32Array(TAG_REQUIREFLAGS);
    for (let i = 0; i < rNames.length; i++) {
      h = foldSlice(h, rNames[i]);
      h = foldSlice(h, rVers[i]);
      h = mix(h, BigInt(rFlags[i]));
    }
    h = mix(h, BigInt(rNames.length));
    totalDeps += BigInt(rNames.length);

    const pNames = hdr.getStringArray(TAG_PROVIDENAME);
    const pVers = hdr.getStringArray(TAG_PROVIDEVERSION);
    const pFlags = hdr.getU32Array(TAG_PROVIDEFLAGS);
    for (let i = 0; i < pNames.length; i++) {
      h = foldSlice(h, pNames[i]);
      h = foldSlice(h, pVers[i]);
      h = mix(h, BigInt(pFlags[i]));
    }
    h = mix(h, BigInt(pNames.length));
    totalDeps += BigInt(pNames.length);

    pkgCount += 1n;
  }

  h = mix(h, totalFiles);
  h = mix(h, totalDeps);
  h = mix(h, pkgCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

// ---------------------------------------------------------------------------
// Generate fixture.bin
// ---------------------------------------------------------------------------
const framedChunks = [];
let totalFiles = 0;
let totalReqs = 0;
let totalProvs = 0;

for (let i = 0; i < PACKAGES.length; i++) {
  const res = generateRpmPackage(PACKAGES[i], i);
  const frame = new Uint8Array(4 + res.bytes.length);
  new DataView(frame.buffer).setUint32(0, res.bytes.length, false);
  frame.set(res.bytes, 4);
  framedChunks.push(frame);
  totalFiles += res.nFiles;
  totalReqs += res.nReqs;
  totalProvs += res.nProvs;
}

const totalLen = framedChunks.reduce((a, b) => a + b.length, 0);
const fixture = new Uint8Array(totalLen);
let cur = 0;
for (const c of framedChunks) {
  fixture.set(c, cur);
  cur += c.length;
}

fs.writeFileSync(OUT_PATH, fixture);

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const cs = oracleOneCall(fixture);

console.log(`fixture:  ${OUT_PATH}`);
console.log(`packages: ${PACKAGES.length} (files=${totalFiles}, requires=${totalReqs}, provides=${totalProvs})`);
console.log(`size:     ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:   ${sha256}`);
console.log(`oracle:   0x${cs.toString(16).padStart(16, "0")} (${cs.toString(10)})`);
