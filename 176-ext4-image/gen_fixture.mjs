#!/usr/bin/env node
// Deterministic ext4 filesystem image fixture generator + independent wire oracle for 176-ext4-image.
// Produces _bench/176-ext4-image/fixture.bin (exact 262,144 bytes = 256.00 KiB = 256 blocks x 1024B):
//   - Canonical Linux ext4 filesystem (`block_size = 1024`, `inode_size = 256`, `desc_size = 64`)
//   - Features: INCOMPAT = FILETYPE | EXTENTS | 64BIT | CSUM_SEED;
//               RO_COMPAT = SPARSE_SUPER | LARGE_FILE | HUGE_FILE | DIR_NLINK | EXTRA_ISIZE | METADATA_CSUM
//   - Valid Castagnoli CRC32C METADATA_CSUM on Superblock, Block Group Descriptor, every Inode,
//     every Extent Tree Child Block, and every Directory Block (`0xDE` 12-byte tail entry)
//   - 14 subdirectories (nested up to depth 4, including a 2-block directory in `/usr/share/doc`)
//   - 66 regular files (configs, logs, binaries, empty file, multi-extent depth-0 & depth-1 files,
//     and sparse files with leading/middle/trailing extent holes)
//   - 8 symlinks (5 fast inline symlinks <= 59B + 3 long block-backed symlinks >= 60B)
//   - 100% compatible with both Blood `ext4_image` and Rust `ext4-view 1.0.0`!

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG (no Math.random, no Date.now)
// ---------------------------------------------------------------------------
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function makePayload(rng, len, tag) {
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    const r = rng();
    buf[i] = ((r ^ (i * 131) ^ tag) & 0xff);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Castagnoli CRC32C (`0x82F63B78`, raw ext4_chksum without final XOR)
// ---------------------------------------------------------------------------
const CRC32C_POLY = 0x82f63b78 >>> 0;
const CRC32C_INIT = 0xffffffff >>> 0;
const CRC32C_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) ? (((c >>> 1) ^ CRC32C_POLY) >>> 0) : (c >>> 1);
  }
  CRC32C_TABLE[i] = c >>> 0;
}

function crc32cRaw(seed, buf, start = 0, end = buf.length) {
  let crc = seed >>> 0;
  for (let i = start; i < end; i++) {
    crc = (CRC32C_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return crc >>> 0;
}

function crc32cU16Le(crc, v) {
  crc = (CRC32C_TABLE[(crc ^ (v & 0xff)) & 0xff] ^ (crc >>> 8)) >>> 0;
  crc = (CRC32C_TABLE[(crc ^ ((v >>> 8) & 0xff)) & 0xff] ^ (crc >>> 8)) >>> 0;
  return crc >>> 0;
}

function crc32cU32Le(crc, v) {
  crc = (CRC32C_TABLE[(crc ^ (v & 0xff)) & 0xff] ^ (crc >>> 8)) >>> 0;
  crc = (CRC32C_TABLE[(crc ^ ((v >>> 8) & 0xff)) & 0xff] ^ (crc >>> 8)) >>> 0;
  crc = (CRC32C_TABLE[(crc ^ ((v >>> 16) & 0xff)) & 0xff] ^ (crc >>> 8)) >>> 0;
  crc = (CRC32C_TABLE[(crc ^ ((v >>> 24) & 0xff)) & 0xff] ^ (crc >>> 8)) >>> 0;
  return crc >>> 0;
}

// Sanity-check CRC32C against ext4-view-rs checksum.rs test vectors
{
  let c1 = crc32cU32Le(crc32cU32Le(CRC32C_INIT, 1), 2);
  let c2 = crc32cU32Le(crc32cU32Le(123, 1), 2);
  if (c1 !== 0x858c13d3 || c2 !== 0xfc527a0a) {
    throw new Error(`CRC32C self-check failed: ${c1.toString(16)} ${c2.toString(16)}`);
  }
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Parity Hasher
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf, start = 0, end = buf.length) {
  for (let i = start; i < end; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// ---------------------------------------------------------------------------
// Canonical Ext4 Image Builder (256 blocks x 1024B = 262,144 bytes)
// ---------------------------------------------------------------------------
const BLOCK_SIZE = 1024;
const TOTAL_BLOCKS = 256;
const FIRST_DATA_BLOCK = 1;
const BLOCKS_PER_GROUP = 255; // blocks 1..=255 in group 0
const INODES_PER_GROUP = 128; // 128 * 256B = 32 blocks (blocks 5..36)
const INODE_SIZE = 256;
const DESC_SIZE = 64;
const BGD_BLOCK = 2;
const BLOCK_BITMAP_BLOCK = 3;
const INODE_BITMAP_BLOCK = 4;
const INODE_TABLE_BLOCK = 5;
const ITABLE_BLOCKS = (INODES_PER_GROUP * INODE_SIZE) / BLOCK_SIZE; // 32
const DATA_START_BLOCK = INODE_TABLE_BLOCK + ITABLE_BLOCKS; // 37

const EXT4_MAGIC = 0xef53;
const EXTENT_MAGIC = 0xf30a;
const DIR_FT_CSUM = 0xde;

const INCOMPAT_FILETYPE = 0x0002;
const INCOMPAT_EXTENTS = 0x0040;
const INCOMPAT_64BIT = 0x0080;
const INCOMPAT_CSUM_SEED = 0x2000;

const RO_COMPAT_SPARSE_SUPER = 0x0001;
const RO_COMPAT_LARGE_FILE = 0x0002;
const RO_COMPAT_HUGE_FILE = 0x0008;
const RO_COMPAT_DIR_NLINK = 0x0020;
const RO_COMPAT_EXTRA_ISIZE = 0x0040;
const RO_COMPAT_METADATA_CSUM = 0x0400;

const INODE_FLAG_EXTENTS = 0x00080000;
const S_IFDIR = 0x4000;
const S_IFREG = 0x8000;
const S_IFLNK = 0xa000;

const FT_REG = 1;
const FT_DIR = 2;
const FT_LNK = 7;

const UUID = Buffer.from([
  0x17, 0x60, 0xe4, 0x74, 0xb1, 0x00, 0x4d, 0x52,
  0x9a, 0x1e, 0x44, 0x22, 0x60, 0xf1, 0x76, 0x01,
]);
const LABEL = Buffer.alloc(16, 0);
Buffer.from('ext4_bench_176', 'ascii').copy(LABEL, 0);
const BASE_TS = 1735600000;

function align4(n) {
  return (n + 3) & ~3;
}

function buildFixtureImage() {
  const rng = makeRng(0x176e4741);

  // Tree model
  const nodes = [];
  let nextInode = 11;
  const root = {
    inode: 2,
    kind: 'dir',
    parentInode: 2,
    mode: 0o755,
    uid: 0,
    gid: 0,
    mtime: BASE_TS,
    children: [],
  };
  nodes.push(root);
  const byPath = new Map([['/', root]]);

  function splitParent(path) {
    const idx = path.lastIndexOf('/');
    const parentPath = idx === 0 ? '/' : path.slice(0, idx);
    const name = path.slice(idx + 1);
    const parent = byPath.get(parentPath);
    if (!parent || parent.kind !== 'dir') {
      throw new Error(`Missing parent dir for ${path}`);
    }
    return { parent, name };
  }

  function addDir(path, mode = 0o755, uid = 0, gid = 0, dt = 0) {
    const { parent, name } = splitParent(path);
    const node = {
      inode: nextInode++,
      kind: 'dir',
      parentInode: parent.inode,
      mode,
      uid,
      gid,
      mtime: BASE_TS + dt,
      children: [],
    };
    nodes.push(node);
    byPath.set(path, node);
    parent.children.push({ name, node, ft: FT_DIR });
    return node;
  }

  function addFile(path, data, mode = 0o644, uid = 1000, gid = 1000, dt = 0, splitChunkBlocks = 0) {
    const { parent, name } = splitParent(path);
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const node = {
      inode: nextInode++,
      kind: 'reg',
      data: buf,
      splitChunkBlocks,
      mode,
      uid,
      gid,
      mtime: BASE_TS + dt,
    };
    nodes.push(node);
    byPath.set(path, node);
    parent.children.push({ name, node, ft: FT_REG });
    return node;
  }

  function addSparseFile(path, totalSize, segments, mode = 0o644, uid = 1000, gid = 1000, dt = 0) {
    const { parent, name } = splitParent(path);
    const node = {
      inode: nextInode++,
      kind: 'sparse',
      totalSize,
      segments,
      mode,
      uid,
      gid,
      mtime: BASE_TS + dt,
    };
    nodes.push(node);
    byPath.set(path, node);
    parent.children.push({ name, node, ft: FT_REG });
    return node;
  }

  function addSymlink(path, target, uid = 0, gid = 0, dt = 0) {
    const { parent, name } = splitParent(path);
    const tbuf = Buffer.from(target, 'utf8');
    const node = {
      inode: nextInode++,
      kind: 'lnk',
      target: tbuf,
      mode: 0o777,
      uid,
      gid,
      mtime: BASE_TS + dt,
    };
    nodes.push(node);
    byPath.set(path, node);
    parent.children.push({ name, node, ft: FT_LNK });
    return node;
  }

  // 14 subdirectories (nested up to depth 4)
  addDir('/etc', 0o755, 0, 0, 10);
  addDir('/etc/conf.d', 0o750, 0, 0, 11);
  addDir('/etc/systemd', 0o755, 0, 0, 12);
  addDir('/etc/systemd/system', 0o755, 0, 0, 13);
  addDir('/usr', 0o755, 0, 0, 20);
  addDir('/usr/bin', 0o755, 0, 0, 21);
  addDir('/usr/lib', 0o755, 0, 0, 22);
  addDir('/usr/share', 0o755, 0, 0, 23);
  addDir('/usr/share/doc', 0o755, 0, 0, 24);
  addDir('/var', 0o755, 0, 0, 30);
  addDir('/var/log', 0o750, 0, 4, 31);
  addDir('/var/cache', 0o755, 0, 0, 32);
  addDir('/opt', 0o755, 0, 0, 40);
  addDir('/opt/service', 0o755, 1000, 1000, 41);

  // Root-level files
  addFile('/README.txt', 'Blood ext4_image benchmark root filesystem image (ext4 + METADATA_CSUM).\n', 0o644, 0, 0, 100);
  addFile('/MANIFEST.json', '{"version":"0.1.0","fs":"ext4","block_size":1024,"csum":"crc32c"}\n', 0o644, 0, 0, 101);

  // /etc configs (8 files)
  addFile('/etc/hostname', 'blood-bench-node-176\n', 0o644, 0, 0, 110);
  addFile('/etc/fstab', '/dev/vda1 / ext4 ro,errors=remount-ro 0 1\n', 0o644, 0, 0, 111);
  addFile('/etc/passwd', 'root:x:0:0:root:/root:/bin/sh\nbench:x:1000:1000:bench:/home/bench:/bin/sh\n', 0o644, 0, 0, 112);
  addFile('/etc/group', 'root:x:0:\nadm:x:4:\nbench:x:1000:\n', 0o644, 0, 0, 113);
  addFile('/etc/conf.d/network.conf', makePayload(rng, 820, 0x11), 0o640, 0, 0, 114);
  addFile('/etc/conf.d/storage.conf', makePayload(rng, 1450, 0x12), 0o640, 0, 0, 115);
  addFile('/etc/systemd/system/worker.service', makePayload(rng, 680, 0x13), 0o644, 0, 0, 116);
  addFile('/etc/systemd/system/metrics.timer', makePayload(rng, 512, 0x14), 0o644, 0, 0, 117);

  // /usr/bin & /usr/lib (multi-extent depth-0 & depth-1 binaries! 8 files)
  // Depth-0 3-extent non-contiguous file (3 blocks)
  addFile('/usr/bin/codec_tool', makePayload(rng, 2950, 0x21), 0o755, 0, 0, 120, 1);
  // Depth-1 6-extent non-contiguous file (6 blocks -> 2 checksummed child extent blocks!)
  addFile('/usr/bin/ext4_scanner', makePayload(rng, 5980, 0x22), 0o755, 0, 0, 121, 1);
  // Depth-0 4-extent non-contiguous file (8 blocks = 4 chunks x 2 blocks)
  addFile('/usr/lib/libcodec.so', makePayload(rng, 7900, 0x23), 0o644, 0, 0, 122, 2);
  // Regular contiguous binaries
  addFile('/usr/bin/hasher', makePayload(rng, 4096, 0x24), 0o755, 0, 0, 123);
  addFile('/usr/bin/inspect', makePayload(rng, 3300, 0x25), 0o755, 0, 0, 124);
  addFile('/usr/lib/libcrc32c.so', makePayload(rng, 5200, 0x26), 0o644, 0, 0, 125);
  addFile('/usr/lib/libvfs.so', makePayload(rng, 6144, 0x27), 0o644, 0, 0, 126);
  addFile('/usr/lib/libidx.so', makePayload(rng, 2800, 0x28), 0o644, 0, 0, 127);

  // /usr/share/doc: 34 files -> forces a 2-block directory (each block 1024B with 0xDE checksum tail!)
  for (let i = 0; i < 34; i++) {
    const id = String(i).padStart(2, '0');
    const len = 350 + ((i * 197) % 1500); // 350..1849 bytes (1-2 blocks each)
    addFile(`/usr/share/doc/manual_chapter_${id}.txt`, makePayload(rng, len, 0x40 + i), 0o644, 0, 0, 200 + i);
  }

  // /var/log & /var/cache (including empty file & sparse files with holes! 10 files)
  addFile('/var/cache/empty.lock', Buffer.alloc(0), 0o644, 0, 0, 300);
  addFile('/var/log/boot.log', makePayload(rng, 3100, 0x61), 0o640, 0, 4, 301);
  addFile('/var/log/kernel.log', makePayload(rng, 4700, 0x62), 0o640, 0, 4, 302);
  addFile('/var/log/audit.log', makePayload(rng, 2200, 0x63), 0o640, 0, 4, 303);
  addFile('/var/cache/index.bin', makePayload(rng, 3600, 0x64), 0o644, 1000, 1000, 304);

  // Sparse file #1: leading hole [0..2), data [2..4), middle hole [4..6), data [6..7), trailing hole [7..9) => 9000B
  addSparseFile(
    '/var/cache/sparse_ring.dat',
    9000,
    [
      { logicalBlock: 2, data: makePayload(rng, 2048, 0x71) },
      { logicalBlock: 6, data: makePayload(rng, 1024, 0x72) },
    ],
    0o644, 1000, 1000, 305,
  );
  // Sparse file #2: data [0..1), hole [1..4), data [4..5), hole [5..8) => 8192B
  addSparseFile(
    '/var/cache/sparse_journal.dat',
    8192,
    [
      { logicalBlock: 0, data: makePayload(rng, 1024, 0x73) },
      { logicalBlock: 4, data: makePayload(rng, 1024, 0x74) },
    ],
    0o640, 1000, 1000, 306,
  );
  // Sparse file #3: pure sparse file (0 extents, 4096 bytes of zeros!)
  addSparseFile('/var/cache/sparse_zero.dat', 4096, [], 0o644, 1000, 1000, 307);

  // /opt/service (6 files, including high 32-bit UID/GID > 65535!)
  addFile('/opt/service/config.toml', makePayload(rng, 1100, 0x81), 0o644, 70001, 70002, 400);
  addFile('/opt/service/state.db', makePayload(rng, 4500, 0x82), 0o600, 70001, 70002, 401);
  addFile('/opt/service/schema.bin', makePayload(rng, 2400, 0x83), 0o644, 70001, 70002, 402);
  addFile('/opt/service/weights_0.dat', makePayload(rng, 3900, 0x84), 0o644, 1000, 1000, 403);
  addFile('/opt/service/weights_1.dat', makePayload(rng, 3100, 0x85), 0o644, 1000, 1000, 404);
  // Multi-extent depth-1 (5 extents -> 1 checksummed child extent leaf block)
  addFile('/opt/service/sharded.bin', makePayload(rng, 4900, 0x86), 0o644, 1000, 1000, 405, 1);

  // 8 symlinks: 5 fast inline (<= 59B) + 3 long block-backed (>= 60B)
  addSymlink('/etc/current.conf', 'conf.d/network.conf', 0, 0, 500);
  addSymlink('/usr/bin/scanner', 'ext4_scanner', 0, 0, 501);
  addSymlink('/var/latest.log', '/var/log/kernel.log', 0, 0, 502);
  addSymlink('/opt/active', 'service/config.toml', 1000, 1000, 503);
  addSymlink('/doc_link', '/usr/share/doc/manual_chapter_00.txt', 0, 0, 504);

  // Long block-backed symlinks (>= 60 bytes each!)
  addSymlink(
    '/etc/systemd/system/long_unit_link',
    '/etc/systemd/system/../../../../usr/share/doc/manual_chapter_33.txt',
    0, 0, 505,
  );
  addSymlink(
    '/opt/service/long_binary_target',
    '/opt/service/../../usr/lib/../bin/ext4_scanner_reference_target_v176',
    1000, 1000, 506,
  );
  addSymlink(
    '/var/cache/long_sparse_link',
    '/var/cache/../../var/cache/sparse_ring.dat#canonical_ext4_long_symlink_entry',
    0, 0, 507,
  );

  // Allocate image buffer
  const img = Buffer.alloc(TOTAL_BLOCKS * BLOCK_SIZE, 0);
  const checksumSeed = crc32cRaw(CRC32C_INIT, UUID);

  // Block allocator
  let nextFreeBlock = DATA_START_BLOCK;
  const allocatedBlocks = [];
  function allocBlocks(count) {
    if (count === 0) return 0;
    if (nextFreeBlock + count > TOTAL_BLOCKS) {
      throw new Error(`Out of blocks: need ${count} at ${nextFreeBlock}/${TOTAL_BLOCKS}`);
    }
    const start = nextFreeBlock;
    nextFreeBlock += count;
    for (let i = 0; i < count; i++) allocatedBlocks.push(start + i);
    return start;
  }

  function setBit(bitmapBlock, bit) {
    const off = bitmapBlock * BLOCK_SIZE + (bit >> 3);
    img[off] |= (1 << (bit & 7));
  }

  // Mark metadata blocks in block bitmap (blocks 1..DATA_START_BLOCK-1)
  for (let b = FIRST_DATA_BLOCK; b < DATA_START_BLOCK; b++) {
    setBit(BLOCK_BITMAP_BLOCK, b - FIRST_DATA_BLOCK);
  }
  // Mark reserved inodes 1..10 in inode bitmap
  for (let i = 0; i < 10; i++) setBit(INODE_BITMAP_BLOCK, i);

  function inodeCsumBase(inodeNum, gen) {
    return crc32cU32Le(crc32cU32Le(checksumSeed, inodeNum), gen);
  }

  function writeExtentTree(leaves, csumBase, iBlock) {
    let metaBlocks = 0;
    if (leaves.length <= 4) {
      iBlock.writeUInt16LE(EXTENT_MAGIC, 0);
      iBlock.writeUInt16LE(leaves.length, 2);
      iBlock.writeUInt16LE(4, 4);
      iBlock.writeUInt16LE(0, 6); // depth 0
      iBlock.writeUInt32LE(0, 8);
      for (let i = 0; i < leaves.length; i++) {
        const lf = leaves[i];
        const off = (i + 1) * 12;
        iBlock.writeUInt32LE(lf.lblock, off);
        iBlock.writeUInt16LE(lf.len, off + 4);
        iBlock.writeUInt16LE(0, off + 6);
        iBlock.writeUInt32LE(lf.pstart, off + 8);
      }
      return 0;
    }

    // Depth 1 extent tree (split into 2 leaf blocks if >= 6 leaves)
    const maxPerBlk = Math.floor((BLOCK_SIZE - 12 - 4) / 12); // 84
    const chunkCap = leaves.length >= 6 ? Math.ceil(leaves.length / 2) : maxPerBlk;
    const childInfos = [];
    for (let pos = 0; pos < leaves.length; pos += chunkCap) {
      const slice = leaves.slice(pos, Math.min(pos + chunkCap, leaves.length));
      const blk = allocBlocks(1);
      metaBlocks++;
      const bstart = blk * BLOCK_SIZE;
      img.writeUInt16LE(EXTENT_MAGIC, bstart + 0);
      img.writeUInt16LE(slice.length, bstart + 2);
      img.writeUInt16LE(maxPerBlk, bstart + 4);
      img.writeUInt16LE(0, bstart + 6); // depth 0
      img.writeUInt32LE(0, bstart + 8);
      for (let j = 0; j < slice.length; j++) {
        const lf = slice[j];
        const off = bstart + (j + 1) * 12;
        img.writeUInt32LE(lf.lblock, off);
        img.writeUInt16LE(lf.len, off + 4);
        img.writeUInt16LE(0, off + 6);
        img.writeUInt32LE(lf.pstart, off + 8);
      }
      const csumOff = (maxPerBlk + 1) * 12; // 1020
      const csum = crc32cRaw(csumBase, img, bstart, bstart + csumOff);
      img.writeUInt32LE(csum, bstart + csumOff);
      childInfos.push({ lblock: slice[0].lblock, blk });
    }

    iBlock.writeUInt16LE(EXTENT_MAGIC, 0);
    iBlock.writeUInt16LE(childInfos.length, 2);
    iBlock.writeUInt16LE(4, 4);
    iBlock.writeUInt16LE(1, 6); // depth 1
    iBlock.writeUInt32LE(0, 8);
    for (let i = 0; i < childInfos.length; i++) {
      const off = (i + 1) * 12;
      iBlock.writeUInt32LE(childInfos[i].lblock, off);
      iBlock.writeUInt32LE(childInfos[i].blk, off + 4);
      iBlock.writeUInt16LE(0, off + 8);
      iBlock.writeUInt16LE(0, off + 10);
    }
    return metaBlocks;
  }

  function writeInode(node, mode, size, linksCount, blocks512, flags, iBlock) {
    const ino = node.inode;
    const gen = ino + 1;
    if (ino > 10) setBit(INODE_BITMAP_BLOCK, ino - 1);
    const base = INODE_TABLE_BLOCK * BLOCK_SIZE + (ino - 1) * INODE_SIZE;

    img.writeUInt16LE(mode, base + 0x00);
    img.writeUInt16LE(node.uid & 0xffff, base + 0x02);
    img.writeUInt32LE(size >>> 0, base + 0x04);
    img.writeUInt32LE(node.mtime >>> 0, base + 0x08);
    img.writeUInt32LE(node.mtime >>> 0, base + 0x0c);
    img.writeUInt32LE(node.mtime >>> 0, base + 0x10);
    img.writeUInt32LE(0, base + 0x14);
    img.writeUInt16LE(node.gid & 0xffff, base + 0x18);
    img.writeUInt16LE(linksCount, base + 0x1a);
    img.writeUInt32LE(blocks512 >>> 0, base + 0x1c);
    img.writeUInt32LE(flags >>> 0, base + 0x20);
    iBlock.copy(img, base + 0x28, 0, 60);
    img.writeUInt32LE(gen >>> 0, base + 0x64);
    img.writeUInt32LE(Math.floor(size / 0x100000000) >>> 0, base + 0x6c);
    img.writeUInt16LE((node.uid >>> 16) & 0xffff, base + 0x78);
    img.writeUInt16LE((node.gid >>> 16) & 0xffff, base + 0x7a);
    img.writeUInt16LE(32, base + 0x80); // i_extra_isize
    img.writeUInt32LE(node.mtime >>> 0, base + 0x90); // i_crtime

    // Inode CRC32C covering full 256B with 0x7C..0x7E and 0x82..0x84 zeroed
    let c = inodeCsumBase(ino, gen);
    c = crc32cRaw(c, img, base, base + 0x7c);
    c = crc32cU16Le(c, 0);
    c = crc32cRaw(c, img, base + 0x7e, base + 0x82);
    c = crc32cU16Le(c, 0);
    c = crc32cRaw(c, img, base + 0x84, base + INODE_SIZE);
    img.writeUInt16LE(c & 0xffff, base + 0x7c);
    img.writeUInt16LE((c >>> 16) & 0xffff, base + 0x82);
  }

  let usedDirs = 0;
  for (const node of nodes) {
    const gen = node.inode + 1;
    const csumBase = inodeCsumBase(node.inode, gen);
    const iBlock = Buffer.alloc(60, 0);

    if (node.kind === 'dir') {
      usedDirs++;
      const usable = BLOCK_SIZE - 12;
      const dirBlocks = [];
      let curBlk = allocBlocks(1);
      dirBlocks.push(curBlk);
      let bstart = curBlk * BLOCK_SIZE;
      let curOff = 0;
      let prevOff = -1;

      function finalizeDirBlock() {
        if (prevOff >= 0) {
          img.writeUInt16LE(usable - prevOff, bstart + prevOff + 4);
        }
        const tail = bstart + usable;
        img.writeUInt32LE(0, tail + 0);
        img.writeUInt16LE(12, tail + 4);
        img[tail + 6] = 0;
        img[tail + 7] = DIR_FT_CSUM;
        const dcsum = crc32cRaw(csumBase, img, bstart, bstart + usable);
        img.writeUInt32LE(dcsum, tail + 8);
      }

      function emitEntry(inoNum, nameStr, ft) {
        const nb = Buffer.from(nameStr, 'utf8');
        const need = align4(8 + nb.length);
        if (curOff + need > usable) {
          finalizeDirBlock();
          curBlk = allocBlocks(1);
          dirBlocks.push(curBlk);
          bstart = curBlk * BLOCK_SIZE;
          curOff = 0;
          prevOff = -1;
        }
        img.writeUInt32LE(inoNum, bstart + curOff);
        img.writeUInt16LE(need, bstart + curOff + 4);
        img[bstart + curOff + 6] = nb.length;
        img[bstart + curOff + 7] = ft;
        nb.copy(img, bstart + curOff + 8);
        prevOff = curOff;
        curOff += need;
      }

      emitEntry(node.inode, '.', FT_DIR);
      emitEntry(node.parentInode, '..', FT_DIR);
      let subDirs = 0;
      for (const ch of node.children) {
        if (ch.ft === FT_DIR) subDirs++;
        emitEntry(ch.node.inode, ch.name, ch.ft);
      }
      finalizeDirBlock();

      // Coalesce contiguous dir blocks
      const leaves = [];
      let runL = 0, runP = dirBlocks[0], runLen = 1;
      for (let i = 1; i < dirBlocks.length; i++) {
        if (dirBlocks[i] === runP + runLen) {
          runLen++;
        } else {
          leaves.push({ lblock: runL, pstart: runP, len: runLen });
          runL = i; runP = dirBlocks[i]; runLen = 1;
        }
      }
      leaves.push({ lblock: runL, pstart: runP, len: runLen });
      const meta = writeExtentTree(leaves, csumBase, iBlock);
      const blocks512 = ((dirBlocks.length + meta) * BLOCK_SIZE) / 512;
      writeInode(node, S_IFDIR | node.mode, dirBlocks.length * BLOCK_SIZE, 2 + subDirs, blocks512, INODE_FLAG_EXTENTS, iBlock);
    } else if (node.kind === 'reg') {
      const nblks = node.data.length === 0 ? 0 : Math.ceil(node.data.length / BLOCK_SIZE);
      const leaves = [];
      let dataAlloc = 0;
      if (nblks > 0) {
        if (node.splitChunkBlocks > 0) {
          for (let lblk = 0; lblk < nblks; ) {
            const chunk = Math.min(node.splitChunkBlocks, nblks - lblk);
            const phys = allocBlocks(chunk);
            const srcOff = lblk * BLOCK_SIZE;
            const copyLen = Math.min(node.data.length - srcOff, chunk * BLOCK_SIZE);
            node.data.copy(img, phys * BLOCK_SIZE, srcOff, srcOff + copyLen);
            leaves.push({ lblock: lblk, pstart: phys, len: chunk });
            dataAlloc += chunk;
            lblk += chunk;
            if (lblk < nblks) allocBlocks(1); // force non-contiguous physical layout
          }
        } else {
          const phys = allocBlocks(nblks);
          node.data.copy(img, phys * BLOCK_SIZE, 0, node.data.length);
          leaves.push({ lblock: 0, pstart: phys, len: nblks });
          dataAlloc = nblks;
        }
      }
      const meta = writeExtentTree(leaves, csumBase, iBlock);
      const blocks512 = ((dataAlloc + meta) * BLOCK_SIZE) / 512;
      writeInode(node, S_IFREG | node.mode, node.data.length, 1, blocks512, INODE_FLAG_EXTENTS, iBlock);
    } else if (node.kind === 'sparse') {
      const leaves = [];
      let dataAlloc = 0;
      for (const seg of node.segments) {
        const sblks = Math.ceil(seg.data.length / BLOCK_SIZE);
        const phys = allocBlocks(sblks);
        seg.data.copy(img, phys * BLOCK_SIZE, 0, seg.data.length);
        leaves.push({ lblock: seg.logicalBlock, pstart: phys, len: sblks });
        dataAlloc += sblks;
      }
      const meta = writeExtentTree(leaves, csumBase, iBlock);
      const blocks512 = ((dataAlloc + meta) * BLOCK_SIZE) / 512;
      writeInode(node, S_IFREG | node.mode, node.totalSize, 1, blocks512, INODE_FLAG_EXTENTS, iBlock);
    } else if (node.kind === 'lnk') {
      if (node.target.length <= 59) {
        node.target.copy(iBlock, 0);
        writeInode(node, S_IFLNK | node.mode, node.target.length, 1, 0, 0, iBlock);
      } else {
        const tblks = Math.ceil(node.target.length / BLOCK_SIZE);
        const phys = allocBlocks(tblks);
        node.target.copy(img, phys * BLOCK_SIZE, 0, node.target.length);
        const leaves = [{ lblock: 0, pstart: phys, len: tblks }];
        const meta = writeExtentTree(leaves, csumBase, iBlock);
        const blocks512 = ((tblks + meta) * BLOCK_SIZE) / 512;
        writeInode(node, S_IFLNK | node.mode, node.target.length, 1, blocks512, INODE_FLAG_EXTENTS, iBlock);
      }
    }
  }

  for (const b of allocatedBlocks) setBit(BLOCK_BITMAP_BLOCK, b - FIRST_DATA_BLOCK);

  const freeBlocks = TOTAL_BLOCKS - nextFreeBlock;
  const freeInodes = INODES_PER_GROUP - (nextInode - 1);

  // Block Group Descriptor 0 (64 bytes at block 2)
  const dbase = BGD_BLOCK * BLOCK_SIZE;
  img.writeUInt32LE(BLOCK_BITMAP_BLOCK, dbase + 0x00);
  img.writeUInt32LE(INODE_BITMAP_BLOCK, dbase + 0x04);
  img.writeUInt32LE(INODE_TABLE_BLOCK, dbase + 0x08);
  img.writeUInt16LE(freeBlocks & 0xffff, dbase + 0x0c);
  img.writeUInt16LE(freeInodes & 0xffff, dbase + 0x0e);
  img.writeUInt16LE(usedDirs & 0xffff, dbase + 0x10);
  img.writeUInt16LE(0x0004, dbase + 0x12); // BG_INODE_ZEROED
  let bgc = crc32cU32Le(checksumSeed, 0);
  bgc = crc32cRaw(bgc, img, dbase, dbase + 0x1e);
  bgc = crc32cU16Le(bgc, 0);
  bgc = crc32cRaw(bgc, img, dbase + 0x20, dbase + DESC_SIZE);
  img.writeUInt16LE(bgc & 0xffff, dbase + 0x1e);

  // Superblock at offset 1024..2048
  const sb = 1024;
  const featIncompat = INCOMPAT_FILETYPE | INCOMPAT_EXTENTS | INCOMPAT_64BIT | INCOMPAT_CSUM_SEED;
  const featRoCompat =
    RO_COMPAT_SPARSE_SUPER |
    RO_COMPAT_LARGE_FILE |
    RO_COMPAT_HUGE_FILE |
    RO_COMPAT_DIR_NLINK |
    RO_COMPAT_EXTRA_ISIZE |
    RO_COMPAT_METADATA_CSUM;

  img.writeUInt32LE(INODES_PER_GROUP, sb + 0x00);
  img.writeUInt32LE(TOTAL_BLOCKS, sb + 0x04);
  img.writeUInt32LE(0, sb + 0x08);
  img.writeUInt32LE(freeBlocks, sb + 0x0c);
  img.writeUInt32LE(freeInodes, sb + 0x10);
  img.writeUInt32LE(FIRST_DATA_BLOCK, sb + 0x14);
  img.writeUInt32LE(0, sb + 0x18); // log_block_size = 0 => 1024B
  img.writeUInt32LE(0, sb + 0x1c);
  img.writeUInt32LE(BLOCKS_PER_GROUP, sb + 0x20);
  img.writeUInt32LE(BLOCKS_PER_GROUP, sb + 0x24);
  img.writeUInt32LE(INODES_PER_GROUP, sb + 0x28);
  img.writeUInt32LE(BASE_TS, sb + 0x2c);
  img.writeUInt32LE(BASE_TS, sb + 0x30);
  img.writeUInt16LE(0, sb + 0x34);
  img.writeUInt16LE(0xffff, sb + 0x36);
  img.writeUInt16LE(EXT4_MAGIC, sb + 0x38);
  img.writeUInt16LE(1, sb + 0x3a);
  img.writeUInt16LE(1, sb + 0x3c);
  img.writeUInt32LE(1, sb + 0x4c); // rev_level
  img.writeUInt32LE(11, sb + 0x54); // first_ino
  img.writeUInt16LE(INODE_SIZE, sb + 0x58);
  img.writeUInt32LE(0, sb + 0x5c);
  img.writeUInt32LE(featIncompat, sb + 0x60);
  img.writeUInt32LE(featRoCompat, sb + 0x64);
  UUID.copy(img, sb + 0x68);
  LABEL.copy(img, sb + 0x78);
  img.writeUInt16LE(DESC_SIZE, sb + 0xfe);
  img.writeUInt16LE(32, sb + 0x15c);
  img.writeUInt16LE(32, sb + 0x15e);
  img[sb + 0x175] = 1; // CRC32C
  img.writeUInt32LE(checksumSeed, sb + 0x270);
  const sbCsum = crc32cRaw(CRC32C_INIT, img, sb, sb + 0x3fc);
  img.writeUInt32LE(sbCsum, sb + 0x3fc);

  return {
    img,
    stats: {
      usedBlocks: nextFreeBlock,
      freeBlocks,
      usedInodes: nextInode - 1,
      freeInodes,
      usedDirs,
    },
  };
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (reads raw bytes & computes exact FNV-1a 64-bit)
// ---------------------------------------------------------------------------
function oracleOneCall(buf) {
  if (buf.length < 2048) return REJECTED;
  const sbOff = 1024;
  if (buf.readUInt16LE(sbOff + 0x38) !== EXT4_MAGIC) return REJECTED;

  const logBs = buf.readUInt32LE(sbOff + 0x18);
  const bs = 1024 << logBs;
  const blocksCountLo = buf.readUInt32LE(sbOff + 0x04);
  const blocksCountHi = buf.readUInt32LE(sbOff + 0x150);
  const blocksCount = blocksCountLo + blocksCountHi * 0x100000000;
  const firstData = buf.readUInt32LE(sbOff + 0x14);
  const blocksPerGroup = buf.readUInt32LE(sbOff + 0x20);
  const inodesPerGroup = buf.readUInt32LE(sbOff + 0x28);
  const inodeSize = buf.readUInt16LE(sbOff + 0x58);
  const featIncompat = buf.readUInt32LE(sbOff + 0x60);
  const featRoCompat = buf.readUInt32LE(sbOff + 0x64);
  const is64 = (featIncompat & INCOMPAT_64BIT) !== 0;
  const hasCsum = (featRoCompat & RO_COMPAT_METADATA_CSUM) !== 0;
  const descSize = is64 ? buf.readUInt16LE(sbOff + 0xfe) : 32;
  const uuid = buf.subarray(sbOff + 0x68, sbOff + 0x78);
  const label = buf.subarray(sbOff + 0x78, sbOff + 0x88);

  if (hasCsum) {
    const storedSb = buf.readUInt32LE(sbOff + 0x3fc);
    const calcSb = crc32cRaw(CRC32C_INIT, buf, sbOff, sbOff + 0x3fc);
    if (storedSb !== calcSb) throw new Error('Oracle: bad superblock checksum');
  }
  const csumSeed = (featIncompat & INCOMPAT_CSUM_SEED) !== 0
    ? buf.readUInt32LE(sbOff + 0x270)
    : crc32cRaw(CRC32C_INIT, uuid);

  const numGroups = Math.ceil((blocksCount - firstData) / blocksPerGroup);
  const bgdStartBlk = bs === 1024 ? 2 : 1;
  const bgdPerBlk = Math.floor(bs / descSize);
  const bgds = [];
  for (let g = 0; g < numGroups; g++) {
    const off = (bgdStartBlk + Math.floor(g / bgdPerBlk)) * bs + (g % bgdPerBlk) * descSize;
    const itLo = buf.readUInt32LE(off + 0x08);
    const itHi = is64 ? buf.readUInt32LE(off + 0x28) : 0;
    const bgCsum = buf.readUInt16LE(off + 0x1e);
    if (hasCsum) {
      let c = crc32cU32Le(csumSeed, g);
      c = crc32cRaw(c, buf, off, off + 0x1e);
      c = crc32cU16Le(c, 0);
      c = crc32cRaw(c, buf, off + 0x20, off + descSize);
      if ((c & 0xffff) !== bgCsum) throw new Error(`Oracle: bad BGD ${g} checksum`);
    }
    bgds.push({ inodeTable: itLo + itHi * 0x100000000 });
  }

  function readInode(inoNum) {
    const g = Math.floor((inoNum - 1) / inodesPerGroup);
    const idx = (inoNum - 1) % inodesPerGroup;
    const off = bgds[g].inodeTable * bs + idx * inodeSize;
    const raw = buf.subarray(off, off + inodeSize);
    const mode = raw.readUInt16LE(0x00);
    const uid = raw.readUInt16LE(0x02) | (raw.readUInt16LE(0x78) << 16);
    const gid = raw.readUInt16LE(0x18) | (raw.readUInt16LE(0x7a) << 16);
    const size = raw.readUInt32LE(0x04) + raw.readUInt32LE(0x6c) * 0x100000000;
    const mtime = raw.readInt32LE(0x10);
    const flags = raw.readUInt32LE(0x20);
    const gen = raw.readUInt32LE(0x64);
    const baseState = crc32cU32Le(crc32cU32Le(csumSeed, inoNum), gen);
    if (hasCsum) {
      const stored = (raw.readUInt16LE(0x7c) | (raw.readUInt16LE(0x82) << 16)) >>> 0;
      let c = crc32cRaw(baseState, raw, 0, 0x7c);
      c = crc32cU16Le(c, 0);
      c = crc32cRaw(c, raw, 0x7e, 0x82);
      c = crc32cU16Le(c, 0);
      c = crc32cRaw(c, raw, 0x84, inodeSize);
      if (c !== stored) throw new Error(`Oracle: bad inode ${inoNum} checksum`);
    }
    const ftMap = { 0x8000: 1, 0x4000: 2, 0x2000: 3, 0x6000: 4, 0x1000: 5, 0xc000: 6, 0xa000: 7 };
    const ft = ftMap[mode & 0xf000];
    if (!ft) throw new Error(`Oracle: invalid mode on inode ${inoNum}`);
    return {
      inoNum,
      ft,
      perms: mode & 0o7777,
      uid: uid >>> 0,
      gid: gid >>> 0,
      size,
      mtime,
      flags,
      baseState,
      iBlock: raw.subarray(0x28, 0x64),
    };
  }

  function collectExtents(ino) {
    const leaves = [];
    function visit(nodeBuf, expectedDepth, isRoot) {
      const magic = nodeBuf.readUInt16LE(0);
      const entries = nodeBuf.readUInt16LE(2);
      const maxEntries = nodeBuf.readUInt16LE(4);
      const depth = nodeBuf.readUInt16LE(6);
      if (magic !== EXTENT_MAGIC) throw new Error('Oracle: bad extent magic');
      if (!isRoot) {
        if (depth !== expectedDepth) throw new Error('Oracle: bad extent depth');
        if (hasCsum) {
          const csumOff = (maxEntries + 1) * 12;
          const stored = nodeBuf.readUInt32LE(csumOff);
          const actual = crc32cRaw(ino.baseState, nodeBuf, 0, csumOff);
          if (stored !== actual) throw new Error(`Oracle: bad extent csum on inode ${ino.inoNum}`);
        }
      }
      for (let i = 0; i < entries; i++) {
        const off = (i + 1) * 12;
        if (depth === 0) {
          const lblock = nodeBuf.readUInt32LE(off);
          const len = nodeBuf.readUInt16LE(off + 4);
          const hi = nodeBuf.readUInt16LE(off + 6);
          const lo = nodeBuf.readUInt32LE(off + 8);
          leaves.push({ lblock, len, pstart: lo + hi * 0x100000000 });
        } else {
          const lo = nodeBuf.readUInt32LE(off + 4);
          const hi = nodeBuf.readUInt16LE(off + 8);
          const childBlk = lo + hi * 0x100000000;
          visit(buf.subarray(childBlk * bs, (childBlk + 1) * bs), depth - 1, false);
        }
      }
    }
    visit(ino.iBlock, 0, true);
    return leaves;
  }

  function readInodeData(ino) {
    const out = Buffer.alloc(ino.size, 0);
    const leaves = collectExtents(ino);
    for (const lf of leaves) {
      for (let b = 0; b < lf.len; b++) {
        const fileOff = (lf.lblock + b) * bs;
        if (fileOff >= ino.size) break;
        const copyLen = Math.min(bs, ino.size - fileOff);
        const physOff = (lf.pstart + b) * bs;
        buf.copy(out, fileOff, physOff, physOff + copyLen);
      }
    }
    return out;
  }

  function readDirEntries(dirIno) {
    const entries = [];
    const leaves = collectExtents(dirIno);
    for (const lf of leaves) {
      for (let b = 0; b < lf.len; b++) {
        const blkOff = (lf.pstart + b) * bs;
        const blk = buf.subarray(blkOff, blkOff + bs);
        if (hasCsum) {
          const stored = blk.readUInt32LE(bs - 4);
          const actual = crc32cRaw(dirIno.baseState, blk, 0, bs - 12);
          if (stored !== actual) throw new Error(`Oracle: bad dir csum on inode ${dirIno.inoNum}`);
        }
        let off = 0;
        while (off < bs) {
          const eIno = blk.readUInt32LE(off);
          const recLen = blk.readUInt16LE(off + 4);
          const nlen = blk[off + 6];
          const ft = blk[off + 7];
          if (recLen < 8 || off + recLen > bs) throw new Error('Oracle: bad rec_len');
          if (eIno !== 0) {
            entries.push({ inode: eIno, ft, name: blk.subarray(off + 8, off + 8 + nlen) });
          }
          off += recLen;
        }
      }
    }
    return entries;
  }

  let h = FNV_OFFSET;
  h = foldBytes(h, uuid);
  h = foldBytes(h, label);

  const rootIno = readInode(2);
  h = mix(h, rootIno.perms);
  h = mix(h, rootIno.uid);
  h = mix(h, rootIno.gid);
  h = mix(h, rootIno.size);
  h = mix(h, BigInt(rootIno.mtime) & MASK64);

  let dirCount = 0;
  let fileCount = 0;
  let symlinkCount = 0;
  let totalFileBytes = 0;

  function walk(dirIno, depth) {
    const ents = readDirEntries(dirIno);
    for (const e of ents) {
      if ((e.name.length === 1 && e.name[0] === 0x2e) ||
          (e.name.length === 2 && e.name[0] === 0x2e && e.name[1] === 0x2e)) {
        continue;
      }
      const child = readInode(e.inode);
      if (child.ft !== e.ft) throw new Error('Oracle: file type mismatch');

      h = mix(h, depth);
      h = mix(h, e.name.length);
      h = foldBytes(h, e.name);
      h = mix(h, e.ft);
      h = mix(h, child.perms);
      h = mix(h, child.uid);
      h = mix(h, child.gid);
      h = mix(h, child.size);
      h = mix(h, BigInt(child.mtime) & MASK64);

      if (e.ft === FT_REG) {
        const content = readInodeData(child);
        h = foldBytes(h, content);
        fileCount++;
        totalFileBytes += child.size;
      } else if (e.ft === FT_LNK) {
        const target = child.size <= 59 ? child.iBlock.subarray(0, child.size) : readInodeData(child);
        h = mix(h, target.length);
        h = foldBytes(h, target);
        symlinkCount++;
      } else if (e.ft === FT_DIR) {
        dirCount++;
        walk(child, depth + 1);
      }
    }
  }

  walk(rootIno, 0);
  if (fileCount === 0) return REJECTED;
  h = mix(h, dirCount);
  h = mix(h, fileCount);
  h = mix(h, symlinkCount);
  h = mix(h, totalFileBytes);
  if (h === REJECTED) h = h ^ 1n;

  return { checksum: h, dirCount, fileCount, symlinkCount, totalFileBytes };
}

// Generate twice to prove bit-for-bit determinism
const run1 = buildFixtureImage();
const run2 = buildFixtureImage();
const sha1 = createHash('sha256').update(run1.img).digest('hex');
const sha2 = createHash('sha256').update(run2.img).digest('hex');
if (sha1 !== sha2) {
  throw new Error(`Non-deterministic fixture: ${sha1} !== ${sha2}`);
}

writeFileSync(OUT_PATH, run1.img);
const oracle = oracleOneCall(run1.img);

console.log(`fixture:  ${OUT_PATH}`);
console.log(`bytes:    ${run1.img.length} (${(run1.img.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:   ${sha1} (2x verified identical)`);
console.log(`blocks:   ${run1.stats.usedBlocks}/${TOTAL_BLOCKS} used (${run1.stats.freeBlocks} free)`);
console.log(`inodes:   ${run1.stats.usedInodes}/${INODES_PER_GROUP} used (${run1.stats.freeInodes} free)`);
console.log(`tree:     dirs=${oracle.dirCount} files=${oracle.fileCount} symlinks=${oracle.symlinkCount} file_bytes=${oracle.totalFileBytes}`);
console.log(`checksum: 0x${oracle.checksum.toString(16).padStart(16, '0')} (${oracle.checksum.toString(10)})`);
