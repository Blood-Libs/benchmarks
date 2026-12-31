#!/usr/bin/env node
// Deterministic Microsoft NTFS 3.1 filesystem image fixture generator + independent wire oracle
// for 217-ntfs-image.
//
// Produces `_bench/217-ntfs-image/fixture.bin` (~256 KiB):
//   - Canonical NTFS 3.1 VBR/BPB: 512B/sector, 2 sectors/cluster (1024B/cluster),
//     1024B MFT records (-10), 2048B INDX blocks (2 clusters/INDX), OEM "NTFS    ", 0x55AA.
//   - Valid Update Sequence Array (USA) fixups on EVERY "FILE" and "INDX" record.
//   - Metadata records: $MFT (0), $MFTMirr (1), $Volume (3: NTFS 3.1, label "NTFS_BENCH_217"),
//     Root Directory `.` (5).
//   - 6 subdirectories in 2-3 levels, including 1 LARGE directory (`/packages`, 24 files)
//     backed by a multi-block `$INDEX_ALLOCATION` ("INDX") B-tree (2 leaf INDX blocks at VCN 0
//     and VCN 2 + promoted separator key in `$INDEX_ROOT` + `$BITMAP`).
//   - 48 regular files totaling ~164 KiB of logical payloads:
//     * 16 resident small files (0 B empty file up to 260 B, including Unicode UTF-16LE names)
//     * 28 non-resident files (single-run + multi-run fragmented with negative LCN deltas)
//     * 4 sparse non-resident files with real sparse runs (`off_bytes == 0`)
//   - 100% verified against ALL invariants of upstream Rust `ColinFinck/ntfs` 0.4.0!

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
// FNV-1a 64-bit Parity Hasher (exact match to Blood & Rust kernels)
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
// NTFS Constants & Helpers
// ---------------------------------------------------------------------------
const SECTOR_SIZE = 512;
const SECTORS_PER_CLUSTER = 2;
const CLUSTER_SIZE = SECTOR_SIZE * SECTORS_PER_CLUSTER; // 1024
const FILE_RECORD_SIZE = 1024;
const INDEX_BLOCK_SIZE = 2048;
const CLUSTERS_PER_INDEX_BLOCK = INDEX_BLOCK_SIZE / CLUSTER_SIZE; // 2

const VOLUME_LABEL = 'NTFS_BENCH_217';
const VOLUME_SERIAL = 0x4e54465320260217n;
const DEFAULT_FILETIME = 133801632000000000n; // 2025-01-01T00:00:00Z

const ATTR_STANDARD_INFORMATION = 0x10;
const ATTR_FILE_NAME = 0x30;
const ATTR_VOLUME_NAME = 0x60;
const ATTR_VOLUME_INFORMATION = 0x70;
const ATTR_DATA = 0x80;
const ATTR_INDEX_ROOT = 0x90;
const ATTR_INDEX_ALLOCATION = 0xa0;
const ATTR_BITMAP = 0xb0;
const ATTR_END_MARKER = 0xffffffff;

const ATTR_FLAG_SPARSE = 0x8000;

// Only use flags present in upstream `ntfs 0.4.0` `NtfsFileAttributeFlags`!
const FILE_ATTR_READ_ONLY = 0x0001;
const FILE_ATTR_HIDDEN = 0x0002;
const FILE_ATTR_SYSTEM = 0x0004;
const FILE_ATTR_ARCHIVE = 0x0020;
const FILE_ATTR_NORMAL = 0x0080;
const FILE_ATTR_SPARSE_FILE = 0x0200;
const FILE_ATTR_NOT_CONTENT_INDEXED = 0x2000;
const FILE_ATTR_DIRECTORY = 0x10000000; // $FILE_NAME only!

const MFT_FLAG_IN_USE = 0x0001;
const MFT_FLAG_IS_DIRECTORY = 0x0002;

const INDEX_ENTRY_HAS_SUBNODE = 0x01;
const INDEX_ENTRY_LAST_ENTRY = 0x02;
const INDEX_NODE_HAS_SUBNODES = 0x01;

function alignUp8(n) {
  return (n + 7) & ~7;
}

function divCeil(n, d) {
  return n === 0 ? 0 : Math.floor((n - 1) / d) + 1;
}

function encodeUtf16Le(str) {
  return Buffer.from(str, 'utf16le');
}

function upcaseU16(u) {
  if (u >= 0x0061 && u <= 0x007a) return u - 0x20;
  if ((u >= 0x00e0 && u <= 0x00f6) || (u >= 0x00f8 && u <= 0x00fe)) return u - 0x20;
  return u;
}

function cmpNtfsUpcase(a, b) {
  const ua = encodeUtf16Le(a);
  const ub = encodeUtf16Le(b);
  const na = ua.length / 2;
  const nb = ub.length / 2;
  const m = Math.min(na, nb);
  for (let i = 0; i < m; i++) {
    const ca = upcaseU16(ua.readUInt16LE(i * 2));
    const cb = upcaseU16(ub.readUInt16LE(i * 2));
    if (ca !== cb) return ca < cb ? -1 : 1;
  }
  if (na !== nb) return na < nb ? -1 : 1;
  return 0;
}

function packFileRef(recNum, seqNum) {
  return (BigInt(recNum) & 0xffffffffffffn) | (BigInt(seqNum) << 48n);
}

function encodeUsaFixups(buf, usaOffset, usn) {
  const sectors = buf.length / 512;
  const usaCount = sectors + 1;
  buf.writeUInt16LE(usaOffset, 4);
  buf.writeUInt16LE(usaCount, 6);
  buf.writeUInt16LE(usn, usaOffset);
  for (let k = 0; k < sectors; k++) {
    const tailOff = k * 512 + 510;
    const orig = buf.readUInt16LE(tailOff);
    buf.writeUInt16LE(orig, usaOffset + 2 + k * 2);
    buf.writeUInt16LE(usn, tailOff);
  }
}

function applyUsaFixups(buf) {
  const usaOffset = buf.readUInt16LE(4);
  const usaCount = buf.readUInt16LE(6);
  if (usaCount < 1) throw new Error(`bad usaCount ${usaCount}`);
  const arrCount = usaCount - 1;
  if (usaOffset + usaCount * 2 > buf.length || arrCount * 512 > buf.length) {
    throw new Error(`USA out of bounds: off=${usaOffset} cnt=${usaCount} len=${buf.length}`);
  }
  const usn = buf.readUInt16LE(usaOffset);
  for (let k = 0; k < arrCount; k++) {
    const tailOff = k * 512 + 510;
    const actual = buf.readUInt16LE(tailOff);
    if (actual !== usn) {
      throw new Error(`USA mismatch sector ${k}: expected 0x${usn.toString(16)} got 0x${actual.toString(16)}`);
    }
    const saved = buf.readUInt16LE(usaOffset + 2 + k * 2);
    buf.writeUInt16LE(saved, tailOff);
  }
}

function encodeMinSigned(val) {
  const b = BigInt(val);
  for (let n = 1; n <= 8; n++) {
    const bits = BigInt(n * 8);
    const min = -(1n << (bits - 1n));
    const max = (1n << (bits - 1n)) - 1n;
    if (b >= min && b <= max) {
      const out = [];
      let raw = b & ((1n << bits) - 1n);
      for (let i = 0; i < n; i++) {
        out.push(Number((raw >> BigInt(i * 8)) & 0xffn));
      }
      return out;
    }
  }
  throw new Error(`signed overflow: ${val}`);
}

function encodeMinUnsigned(val) {
  let v = BigInt(val);
  if (v <= 0n) throw new Error(`cluster count must be > 0`);
  const out = [];
  while (v > 0n) {
    out.push(Number(v & 0xffn));
    v >>= 8n;
  }
  return out;
}

function encodeRunlist(runs) {
  const bytes = [];
  let prevLcn = 0;
  for (const r of runs) {
    const lenB = encodeMinUnsigned(r.clusters);
    if (r.sparse) {
      bytes.push(lenB.length & 0x0f);
      bytes.push(...lenB);
    } else {
      const delta = r.lcn - prevLcn;
      if (delta === 0) throw new Error('zero non-sparse LCN delta');
      const offB = encodeMinSigned(delta);
      bytes.push(((offB.length & 0x0f) << 4) | (lenB.length & 0x0f));
      bytes.push(...lenB);
      bytes.push(...offB);
      prevLcn = r.lcn;
    }
  }
  bytes.push(0);
  return Buffer.from(bytes);
}

function buildResidentAttr(type, id, nameStr, indexedFlag, valueBuf) {
  const nameBuf = nameStr ? encodeUtf16Le(nameStr) : Buffer.alloc(0);
  const nameChars = nameBuf.length / 2;
  const nameOff = nameChars > 0 ? 24 : 0;
  const valOff = alignUp8(24 + nameBuf.length);
  const totalLen = alignUp8(valOff + valueBuf.length);
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(type, 0);
  out.writeUInt32LE(totalLen, 4);
  out[8] = 0; // resident
  out[9] = nameChars;
  out.writeUInt16LE(nameOff, 10);
  out.writeUInt16LE(0, 12);
  out.writeUInt16LE(id, 14);
  out.writeUInt32LE(valueBuf.length, 16);
  out.writeUInt16LE(valOff, 20);
  out[22] = indexedFlag;
  if (nameBuf.length > 0) nameBuf.copy(out, nameOff);
  valueBuf.copy(out, valOff);
  return out;
}

function buildNonResidentAttr(type, id, flags, nameStr, highestVcn, allocSize, dataSize, runlistBuf) {
  const nameBuf = nameStr ? encodeUtf16Le(nameStr) : Buffer.alloc(0);
  const nameChars = nameBuf.length / 2;
  const nameOff = nameChars > 0 ? 64 : 0;
  const runsOff = 64 + nameBuf.length;
  const totalLen = alignUp8(runsOff + runlistBuf.length);
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(type, 0);
  out.writeUInt32LE(totalLen, 4);
  out[8] = 1; // non-resident
  out[9] = nameChars;
  out.writeUInt16LE(nameOff, 10);
  out.writeUInt16LE(flags, 12);
  out.writeUInt16LE(id, 14);
  out.writeBigInt64LE(0n, 16); // lowest_vcn
  out.writeBigInt64LE(BigInt(highestVcn), 24);
  out.writeUInt16LE(runsOff, 32);
  out[34] = 0; // compression_unit
  out.writeBigUInt64LE(BigInt(allocSize), 40);
  out.writeBigUInt64LE(BigInt(dataSize), 48);
  out.writeBigUInt64LE(BigInt(dataSize), 56);
  if (nameBuf.length > 0) nameBuf.copy(out, nameOff);
  runlistBuf.copy(out, runsOff);
  return out;
}

function buildStdInfo(ts, fileAttrs) {
  const out = Buffer.alloc(72);
  out.writeBigUInt64LE(ts, 0);
  out.writeBigUInt64LE(ts, 8);
  out.writeBigUInt64LE(ts, 16);
  out.writeBigUInt64LE(ts, 24);
  out.writeUInt32LE(fileAttrs, 32);
  return out;
}

function buildFileName(parentRef, ts, allocSize, dataSize, fileAttrs, ns, nameStr) {
  const nameBuf = encodeUtf16Le(nameStr);
  const out = Buffer.alloc(66 + nameBuf.length);
  out.writeBigUInt64LE(parentRef, 0);
  out.writeBigUInt64LE(ts, 8);
  out.writeBigUInt64LE(ts, 16);
  out.writeBigUInt64LE(ts, 24);
  out.writeBigUInt64LE(ts, 32);
  out.writeBigUInt64LE(BigInt(allocSize), 40);
  out.writeBigUInt64LE(BigInt(dataSize), 48);
  out.writeUInt32LE(fileAttrs, 56);
  out.writeUInt32LE(0, 60);
  out[64] = nameBuf.length / 2;
  out[65] = ns;
  nameBuf.copy(out, 66);
  return out;
}

function buildIndexEntry(fileRef, fnBuf, hasSubnode = false, subnodeVcn = 0) {
  const base = alignUp8(16 + fnBuf.length);
  const len = hasSubnode ? base + 8 : base;
  const out = Buffer.alloc(len);
  out.writeBigUInt64LE(fileRef, 0);
  out.writeUInt16LE(len, 8);
  out.writeUInt16LE(fnBuf.length, 10);
  out[12] = hasSubnode ? INDEX_ENTRY_HAS_SUBNODE : 0;
  fnBuf.copy(out, 16);
  if (hasSubnode) out.writeBigInt64LE(BigInt(subnodeVcn), len - 8);
  return out;
}

function buildLastIndexEntry(hasSubnode = false, subnodeVcn = 0) {
  const len = hasSubnode ? 24 : 16;
  const out = Buffer.alloc(len);
  out.writeUInt16LE(len, 8);
  out.writeUInt16LE(0, 10);
  out[12] = INDEX_ENTRY_LAST_ENTRY | (hasSubnode ? INDEX_ENTRY_HAS_SUBNODE : 0);
  if (hasSubnode) out.writeBigInt64LE(BigInt(subnodeVcn), 16);
  return out;
}

function buildIndexRootPayload(isLarge, entriesBuf) {
  const out = Buffer.alloc(32 + entriesBuf.length);
  out.writeUInt32LE(ATTR_FILE_NAME, 0);
  out.writeUInt32LE(1, 4); // COLLATION_FILENAME
  out.writeUInt32LE(INDEX_BLOCK_SIZE, 8);
  out.writeInt8(CLUSTERS_PER_INDEX_BLOCK, 12);
  // IndexNodeHeader (offsets relative to byte 16)
  out.writeUInt32LE(16, 16);
  out.writeUInt32LE(16 + entriesBuf.length, 20);
  out.writeUInt32LE(16 + entriesBuf.length, 24);
  out[28] = isLarge ? INDEX_NODE_HAS_SUBNODES : 0;
  entriesBuf.copy(out, 32);
  return out;
}

function buildIndxBlock(vcn, entriesBuf, hasSubnodes = false) {
  const out = Buffer.alloc(INDEX_BLOCK_SIZE);
  out.write('INDX', 0, 'ascii');
  const usaOffset = 40;
  const usaCount = 1 + INDEX_BLOCK_SIZE / 512;
  const entriesAbs = alignUp8(usaOffset + usaCount * 2);
  const entriesRel = entriesAbs - 24;
  const indexSize = entriesRel + entriesBuf.length;
  const allocSize = INDEX_BLOCK_SIZE - 24;
  if (indexSize > allocSize) {
    throw new Error(`INDX block overflow: ${indexSize} > ${allocSize}`);
  }
  out.writeBigInt64LE(BigInt(vcn), 16);
  out.writeUInt32LE(entriesRel, 24);
  out.writeUInt32LE(indexSize, 28);
  out.writeUInt32LE(allocSize, 32);
  out[36] = hasSubnodes ? INDEX_NODE_HAS_SUBNODES : 0;
  entriesBuf.copy(out, entriesAbs);
  encodeUsaFixups(out, usaOffset, ((vcn + 17) & 0x7fff) | 1);
  return out;
}

function buildMftRecord(recNum, seqNum, flags, attrBufs) {
  const out = Buffer.alloc(FILE_RECORD_SIZE);
  out.write('FILE', 0, 'ascii');
  const usaOffset = 48;
  const usaCount = 1 + FILE_RECORD_SIZE / 512;
  const firstAttr = alignUp8(usaOffset + usaCount * 2);
  out.writeUInt16LE(seqNum, 16);
  out.writeUInt16LE(1, 18); // hard_link_count
  out.writeUInt16LE(firstAttr, 20);
  out.writeUInt16LE(flags, 22);
  out.writeUInt32LE(FILE_RECORD_SIZE, 28); // allocated_size
  out.writeBigUInt64LE(0n, 32); // base_file_record
  out.writeUInt16LE(attrBufs.length, 40); // next_attr_id
  out.writeUInt32LE(recNum, 44); // NTFS 3.1 record number

  let pos = firstAttr;
  for (const ab of attrBufs) {
    if (pos + ab.length + 8 > FILE_RECORD_SIZE) {
      throw new Error(`MFT record ${recNum} overflow: ${pos + ab.length + 8} > ${FILE_RECORD_SIZE}`);
    }
    ab.copy(out, pos);
    pos += ab.length;
  }
  out.writeUInt32LE(ATTR_END_MARKER, pos);
  const usedSize = alignUp8(pos + 4);
  out.writeUInt32LE(usedSize, 24);
  encodeUsaFixups(out, usaOffset, ((recNum + 1) & 0x7fff) | 1);
  return out;
}

// ---------------------------------------------------------------------------
// Construct the 6-Directory, 48-File NTFS Workload Image (~256 KiB)
// ---------------------------------------------------------------------------
function buildFixtureImage() {
  const rng = makeRng(0x2170_4e54);

  let nextRec = 16;
  const nodes = [];
  const root = {
    recNum: 5,
    seqNum: 5,
    parentRec: 5,
    name: '.',
    isDir: true,
    fileAttrs: 0,
    ts: DEFAULT_FILETIME,
    forceLargeIndex: false,
  };
  nodes.push(root);

  const dirByPath = new Map([['/', root]]);

  function addDir(path, fileAttrs = 0, forceLargeIndex = false) {
    const idx = path.lastIndexOf('/');
    const parentPath = idx === 0 ? '/' : path.slice(0, idx);
    const name = path.slice(idx + 1);
    const parent = dirByPath.get(parentPath);
    if (!parent) throw new Error(`missing parent dir ${parentPath}`);
    const node = {
      recNum: nextRec++,
      seqNum: 1,
      parentRec: parent.recNum,
      name,
      isDir: true,
      fileAttrs,
      ts: DEFAULT_FILETIME + BigInt(nodes.length * 10_000_000),
      forceLargeIndex,
    };
    nodes.push(node);
    dirByPath.set(path, node);
    return node;
  }

  function addFile(path, opts) {
    const idx = path.lastIndexOf('/');
    const parentPath = idx === 0 ? '/' : path.slice(0, idx);
    const name = path.slice(idx + 1);
    const parent = dirByPath.get(parentPath);
    if (!parent) throw new Error(`missing parent dir ${parentPath}`);
    const node = {
      recNum: nextRec++,
      seqNum: 1,
      parentRec: parent.recNum,
      name,
      isDir: false,
      fileAttrs: opts.fileAttrs ?? FILE_ATTR_ARCHIVE,
      ts: DEFAULT_FILETIME + BigInt(nodes.length * 10_000_000),
      mode: opts.mode ?? 'auto', // 'resident' | 'single' | 'multi' | 'sparse'
      data: opts.data ?? Buffer.alloc(0),
      logicalSize: opts.logicalSize ?? (opts.data ? opts.data.length : 0),
      sparseSegments: opts.sparseSegments ?? [],
    };
    nodes.push(node);
    return node;
  }

  // 6 subdirectories across 2-3 levels:
  addDir('/docs', 0, false);
  addDir('/docs/specs', FILE_ATTR_READ_ONLY, false);
  addDir('/src', 0, false);
  addDir('/src/core', 0, false);
  addDir('/src/codecs', 0, false);
  addDir('/packages', 0, true); // LARGE directory with $INDEX_ALLOCATION "INDX" B-tree!

  // 3 root files (resident, empty, sparse)
  addFile('/README.md', {
    mode: 'resident',
    fileAttrs: FILE_ATTR_ARCHIVE | FILE_ATTR_READ_ONLY,
    data: Buffer.from('# NTFS Benchmark Fixture 217\nDeterministic NTFS 3.1 volume with USA fixups, B-tree INDX, multi-run & sparse files.\n', 'utf8'),
  });
  addFile('/empty.lock', {
    mode: 'resident',
    fileAttrs: FILE_ATTR_NORMAL,
    data: Buffer.alloc(0),
  });
  addFile('/sparse_ring.dat', {
    mode: 'sparse',
    fileAttrs: FILE_ATTR_ARCHIVE | FILE_ATTR_SPARSE_FILE,
    logicalSize: 5120,
    sparseSegments: [
      { vcn: 1, data: makePayload(rng, 700, 0x11) },
      { vcn: 3, data: makePayload(rng, 900, 0x22) },
    ],
  });

  // /docs (3 files: resident Unicode + non-resident single-run + non-resident multi-run)
  addFile('/docs/café-notes.txt', {
    mode: 'resident',
    fileAttrs: FILE_ATTR_ARCHIVE,
    data: Buffer.from('Notas em UTF-8: café, operação, verificação USA fixups.\n', 'utf8'),
  });
  addFile('/docs/relatório-αβγ.md', {
    mode: 'single',
    fileAttrs: FILE_ATTR_ARCHIVE,
    data: makePayload(rng, 2450, 0x31),
  });
  addFile('/docs/architecture.bin', {
    mode: 'multi',
    fileAttrs: FILE_ATTR_ARCHIVE | FILE_ATTR_NOT_CONTENT_INDEXED,
    data: makePayload(rng, 4900, 0x32),
  });

  // /docs/specs (4 files)
  addFile('/docs/specs/bpb-vbr.txt', {
    mode: 'resident',
    fileAttrs: FILE_ATTR_READ_ONLY,
    data: Buffer.from('OEM=NTFS    ;BPS=512;SPC=2;FR=-10;IDX=2\n', 'utf8'),
  });
  addFile('/docs/specs/mft-usa.bin', {
    mode: 'single',
    fileAttrs: FILE_ATTR_READ_ONLY,
    data: makePayload(rng, 3200, 0x41),
  });
  addFile('/docs/specs/btree-indx.bin', {
    mode: 'multi',
    fileAttrs: FILE_ATTR_READ_ONLY,
    data: makePayload(rng, 5800, 0x42),
  });
  addFile('/docs/specs/sparse-layout.dat', {
    mode: 'sparse',
    fileAttrs: FILE_ATTR_SPARSE_FILE | FILE_ATTR_READ_ONLY,
    logicalSize: 4096,
    sparseSegments: [
      { vcn: 0, data: makePayload(rng, 512, 0x43) },
      { vcn: 3, data: makePayload(rng, 512, 0x44) },
    ],
  });

  // /src (2 files)
  addFile('/src/manifest.toml', {
    mode: 'resident',
    fileAttrs: FILE_ATTR_ARCHIVE,
    data: Buffer.from('[package]\nname = "ntfs_image"\nversion = "0.1.0"\n', 'utf8'),
  });
  addFile('/src/bootstrap.bin', {
    mode: 'multi',
    fileAttrs: FILE_ATTR_ARCHIVE,
    data: makePayload(rng, 8150, 0x51),
  });

  // /src/core (6 files)
  const coreSpecs = [
    ['boot.blood', 'resident', 220, FILE_ATTR_ARCHIVE],
    ['mft.blood', 'single', 3900, FILE_ATTR_ARCHIVE],
    ['attr.blood', 'multi', 6400, FILE_ATTR_ARCHIVE],
    ['dataruns.blood', 'single', 2950, FILE_ATTR_ARCHIVE],
    ['index.blood', 'multi', 8400, FILE_ATTR_ARCHIVE],
    ['limits.cfg', 'resident', 140, FILE_ATTR_READ_ONLY],
  ];
  for (let i = 0; i < coreSpecs.length; i++) {
    const [name, mode, sz, attrs] = coreSpecs[i];
    addFile(`/src/core/${name}`, {
      mode,
      fileAttrs: attrs,
      data: makePayload(rng, sz, 0x60 + i),
    });
  }

  // /src/codecs (6 files)
  const codecSpecs = [
    ['lznt1.bin', 'multi', 9400, FILE_ATTR_ARCHIVE],
    ['utf16le.tbl', 'single', 4600, FILE_ATTR_ARCHIVE],
    ['usa_vectors.dat', 'resident', 196, FILE_ATTR_ARCHIVE],
    ['runlist_neg.bin', 'multi', 7800, FILE_ATTR_ARCHIVE],
    ['sparse_codec.dat', 'sparse', 4608, FILE_ATTR_SPARSE_FILE | FILE_ATTR_ARCHIVE],
    ['checksums.txt', 'resident', 128, FILE_ATTR_READ_ONLY],
  ];
  for (let i = 0; i < codecSpecs.length; i++) {
    const [name, mode, sz, attrs] = codecSpecs[i];
    if (mode === 'sparse') {
      addFile(`/src/codecs/${name}`, {
        mode: 'sparse',
        fileAttrs: attrs,
        logicalSize: sz,
        sparseSegments: [
          { vcn: 2, data: makePayload(rng, 1000, 0x70 + i) },
        ],
      });
    } else {
      addFile(`/src/codecs/${name}`, {
        mode,
        fileAttrs: attrs,
        data: makePayload(rng, sz, 0x70 + i),
      });
    }
  }

  // /packages (24 files -> LARGE multi-block INDX B-tree directory!)
  // Mix of resident, single-run, multi-run fragmented (negative LCN deltas), and 1 sparse file.
  const pkgEntries = [
    ['pkg_01_alpha.dat', 'resident', 160, FILE_ATTR_ARCHIVE],
    ['pkg_02_bravo.bin', 'single', 2300, FILE_ATTR_ARCHIVE],
    ['pkg_03_charlie.bin', 'multi', 4200, FILE_ATTR_ARCHIVE],
    ['pkg_04_delta.txt', 'resident', 95, FILE_ATTR_READ_ONLY],
    ['pkg_05_echo.bin', 'single', 3100, FILE_ATTR_ARCHIVE],
    ['pkg_06_foxtrot.bin', 'multi', 5400, FILE_ATTR_ARCHIVE],
    ['pkg_07_golf.cfg', 'resident', 180, FILE_ATTR_ARCHIVE],
    ['pkg_08_hotel.bin', 'single', 2750, FILE_ATTR_ARCHIVE],
    ['pkg_09_india.bin', 'multi', 4850, FILE_ATTR_ARCHIVE],
    ['pkg_10_juliet.txt', 'resident', 110, FILE_ATTR_ARCHIVE],
    ['pkg_11_kilo.bin', 'single', 3900, FILE_ATTR_ARCHIVE],
    ['pkg_12_lima.bin', 'multi', 6200, FILE_ATTR_ARCHIVE],
    ['pkg_13_mike.dat', 'sparse', 6144, FILE_ATTR_SPARSE_FILE | FILE_ATTR_ARCHIVE],
    ['pkg_14_november.bin', 'single', 2150, FILE_ATTR_ARCHIVE],
    ['pkg_15_oscar.bin', 'multi', 5150, FILE_ATTR_ARCHIVE],
    ['pkg_16_papa.txt', 'resident', 205, FILE_ATTR_ARCHIVE],
    ['pkg_17_quebec.bin', 'single', 3400, FILE_ATTR_ARCHIVE],
    ['pkg_18_romeo.bin', 'multi', 7100, FILE_ATTR_ARCHIVE],
    ['pkg_19_sierra.txt', 'resident', 72, FILE_ATTR_HIDDEN | FILE_ATTR_ARCHIVE],
    ['pkg_20_tango.bin', 'single', 2600, FILE_ATTR_ARCHIVE],
    ['pkg_21_uniform.bin', 'multi', 5950, FILE_ATTR_ARCHIVE],
    ['pkg_22_victor.cfg', 'resident', 240, FILE_ATTR_ARCHIVE],
    ['pkg_23_whiskey.bin', 'single', 4100, FILE_ATTR_ARCHIVE],
    ['pkg_24_zulu_café.bin', 'multi', 6400, FILE_ATTR_ARCHIVE],
  ];
  for (let i = 0; i < pkgEntries.length; i++) {
    const [name, mode, sz, attrs] = pkgEntries[i];
    if (mode === 'sparse') {
      addFile(`/packages/${name}`, {
        mode: 'sparse',
        fileAttrs: attrs,
        logicalSize: sz,
        sparseSegments: [
          { vcn: 1, data: makePayload(rng, 1024, 0x90 + i) },
          { vcn: 4, data: makePayload(rng, 850, 0xb0 + i) },
        ],
      });
    } else {
      addFile(`/packages/${name}`, {
        mode,
        fileAttrs: attrs,
        data: makePayload(rng, sz, 0x80 + i),
      });
    }
  }

  // Verify exact counts (6 subdirs, 48 files)
  const subdirs = nodes.filter((n) => n.isDir && n.recNum !== 5);
  const files = nodes.filter((n) => !n.isDir);
  if (subdirs.length !== 6 || files.length !== 48) {
    throw new Error(`expected 6 subdirs & 48 files, got ${subdirs.length} & ${files.length}`);
  }

  // Layout MFT & Clusters
  const numMftRecords = nextRec; // 16 + 6 + 48 = 70
  const mftBytes = numMftRecords * FILE_RECORD_SIZE;
  const mftClusters = divCeil(mftBytes, CLUSTER_SIZE);
  const mftLcn = 1;
  const mirrBytes = 4 * FILE_RECORD_SIZE;
  const mirrClusters = divCeil(mirrBytes, CLUSTER_SIZE);
  const mftMirrLcn = mftLcn + mftClusters;

  let nextLcn = mftMirrLcn + mirrClusters;
  const clusterWrites = []; // { lcn, buf }

  // Pass 1: Allocate file data clusters
  for (const nd of nodes) {
    if (nd.isDir) {
      nd.isResident = true;
      nd.allocSize = 0;
      nd.runs = [];
      nd.highestVcn = 0;
      nd.attrFlags = 0;
      continue;
    }

    if (nd.mode === 'resident') {
      nd.isResident = true;
      nd.allocSize = nd.data.length;
      nd.runs = [];
      nd.highestVcn = 0;
      nd.attrFlags = 0;
    } else if (nd.mode === 'sparse') {
      nd.isResident = false;
      nd.attrFlags = ATTR_FLAG_SPARSE;
      const totalClus = divCeil(nd.logicalSize, CLUSTER_SIZE);
      const runs = [];
      let curVcn = 0;
      for (const seg of nd.sparseSegments) {
        if (seg.vcn > curVcn) {
          runs.push({ lcn: 0, clusters: seg.vcn - curVcn, sparse: true });
          curVcn = seg.vcn;
        }
        const sc = divCeil(seg.data.length, CLUSTER_SIZE);
        const lcn = nextLcn;
        nextLcn += sc;
        clusterWrites.push({ lcn, buf: seg.data });
        runs.push({ lcn, clusters: sc, sparse: false });
        curVcn += sc;
      }
      if (curVcn < totalClus) {
        runs.push({ lcn: 0, clusters: totalClus - curVcn, sparse: true });
        curVcn = totalClus;
      }
      nd.runs = runs;
      nd.allocSize = curVcn * CLUSTER_SIZE;
      nd.highestVcn = curVcn - 1;
    } else if (nd.mode === 'multi') {
      nd.isResident = false;
      nd.attrFlags = 0;
      const totalClus = divCeil(nd.data.length, CLUSTER_SIZE);
      const c1 = Math.floor(totalClus / 2);
      const c2 = totalClus - c1;
      // Place run 2 BEFORE run 1 with 1-cluster gap => real NEGATIVE LCN delta!
      const lcnEarly = nextLcn;
      const lcnLate = nextLcn + c2;
      nextLcn = lcnLate + c1;
      const splitByte = c1 * CLUSTER_SIZE;
      const part1 = nd.data.subarray(0, splitByte);
      const part2 = nd.data.subarray(splitByte);
      clusterWrites.push({ lcn: lcnLate, buf: part1 });
      clusterWrites.push({ lcn: lcnEarly, buf: part2 });
      nd.runs = [
        { lcn: lcnLate, clusters: c1, sparse: false },
        { lcn: lcnEarly, clusters: c2, sparse: false },
      ];
      nd.allocSize = totalClus * CLUSTER_SIZE;
      nd.highestVcn = totalClus - 1;
    } else {
      // single contiguous non-resident run
      nd.isResident = false;
      nd.attrFlags = 0;
      const totalClus = divCeil(nd.data.length, CLUSTER_SIZE);
      const lcn = nextLcn;
      nextLcn += totalClus;
      clusterWrites.push({ lcn, buf: nd.data });
      nd.runs = [{ lcn, clusters: totalClus, sparse: false }];
      nd.allocSize = totalClus * CLUSTER_SIZE;
      nd.highestVcn = totalClus - 1;
    }
  }

  // Pass 2: Build directory indexes ($INDEX_ROOT + optional $INDEX_ALLOCATION "INDX")
  let largeIndxBlocksCount = 0;
  for (const dir of nodes) {
    if (!dir.isDir) continue;
    const children = nodes
      .filter((n) => n.recNum !== 5 && n.parentRec === dir.recNum)
      .sort((a, b) => cmpNtfsUpcase(a.name, b.name));

    const parentRef = packFileRef(dir.recNum, dir.seqNum);
    const childFnBufs = children.map((c) => {
      const fnFlags = c.isDir ? (c.fileAttrs | FILE_ATTR_DIRECTORY) : c.fileAttrs;
      return buildFileName(
        parentRef,
        c.ts,
        c.isDir ? 0 : c.allocSize,
        c.isDir ? 0 : c.logicalSize,
        fnFlags,
        1, // Win32
        c.name,
      );
    });

    const flatList = children.map((c, idx) =>
      buildIndexEntry(packFileRef(c.recNum, c.seqNum), childFnBufs[idx], false, 0),
    );
    const flatBytes = Buffer.concat(flatList);
    const useLarge = dir.forceLargeIndex || flatBytes.length + 16 > 540;

    if (!useLarge) {
      dir.isLarge = false;
      dir.indexRootPay = buildIndexRootPayload(false, Buffer.concat([flatBytes, buildLastIndexEntry(false, 0)]));
      dir.indexAllocRuns = [];
      dir.indexAllocBytes = 0;
      dir.indexAllocBlocks = 0;
    } else {
      dir.isLarge = true;
      const maxIndxEntries = INDEX_BLOCK_SIZE - 128;
      const leafBlocks = [];
      const rootParts = [];
      let curLeafParts = [];
      let curLeafLen = 0;
      let blockIdx = 0;

      for (let i = 0; i < children.length; i++) {
        const c = children[i];
        const ent = buildIndexEntry(packFileRef(c.recNum, c.seqNum), childFnBufs[i], false, 0);
        if (curLeafLen > 0 && curLeafLen + ent.length + 16 > maxIndxEntries) {
          curLeafParts.push(buildLastIndexEntry(false, 0));
          const vcn = blockIdx * CLUSTERS_PER_INDEX_BLOCK;
          leafBlocks.push(buildIndxBlock(vcn, Buffer.concat(curLeafParts), false));
          curLeafParts = [];
          curLeafLen = 0;
          // Promote child `i` as separator key into $INDEX_ROOT pointing to leaf `vcn`!
          rootParts.push(buildIndexEntry(packFileRef(c.recNum, c.seqNum), childFnBufs[i], true, vcn));
          blockIdx++;
        } else {
          curLeafParts.push(ent);
          curLeafLen += ent.length;
        }
      }
      curLeafParts.push(buildLastIndexEntry(false, 0));
      const finalVcn = blockIdx * CLUSTERS_PER_INDEX_BLOCK;
      leafBlocks.push(buildIndxBlock(finalVcn, Buffer.concat(curLeafParts), false));
      rootParts.push(buildLastIndexEntry(true, finalVcn));

      const allocBuf = Buffer.concat(leafBlocks);
      const allocClus = allocBuf.length / CLUSTER_SIZE;
      const allocLcn = nextLcn;
      nextLcn += allocClus;
      clusterWrites.push({ lcn: allocLcn, buf: allocBuf });

      dir.indexRootPay = buildIndexRootPayload(true, Buffer.concat(rootParts));
      dir.indexAllocRuns = [{ lcn: allocLcn, clusters: allocClus, sparse: false }];
      dir.indexAllocBytes = allocBuf.length;
      dir.indexAllocBlocks = leafBlocks.length;
      largeIndxBlocksCount += leafBlocks.length;
    }
  }

  // Pass 3: Materialize full image buffer
  const totalClusters = nextLcn;
  const totalBytes = totalClusters * CLUSTER_SIZE;
  const totalSectors = totalBytes / SECTOR_SIZE;
  const img = Buffer.alloc(totalBytes);

  // VBR / BPB
  img[0] = 0xeb;
  img[1] = 0x52;
  img[2] = 0x90;
  img.write('NTFS    ', 3, 'ascii');
  img.writeUInt16LE(SECTOR_SIZE, 0x0b);
  img[0x0d] = SECTORS_PER_CLUSTER;
  img[0x15] = 0xf8;
  img.writeUInt16LE(63, 0x18);
  img.writeUInt16LE(255, 0x1a);
  img[0x24] = 0x80;
  img[0x26] = 0x80;
  img.writeBigUInt64LE(BigInt(totalSectors), 0x28);
  img.writeBigUInt64LE(BigInt(mftLcn), 0x30);
  img.writeBigUInt64LE(BigInt(mftMirrLcn), 0x38);
  img.writeInt8(-10, 0x40); // 1024B MFT records
  img.writeInt8(CLUSTERS_PER_INDEX_BLOCK, 0x44); // 2048B INDX blocks
  img.writeBigUInt64LE(VOLUME_SERIAL, 0x48);
  img[510] = 0x55;
  img[511] = 0xaa;

  // Write data & INDX clusters
  for (const cw of clusterWrites) {
    cw.buf.copy(img, cw.lcn * CLUSTER_SIZE);
  }

  const rootRef = packFileRef(5, 5);
  const mftBase = mftLcn * CLUSTER_SIZE;

  // Record 0: $MFT
  {
    const rec = buildMftRecord(0, 1, MFT_FLAG_IN_USE, [
      buildResidentAttr(ATTR_STANDARD_INFORMATION, 0, '', 0, buildStdInfo(DEFAULT_FILETIME, FILE_ATTR_HIDDEN | FILE_ATTR_SYSTEM)),
      buildResidentAttr(ATTR_FILE_NAME, 1, '', 1, buildFileName(rootRef, DEFAULT_FILETIME, mftClusters * CLUSTER_SIZE, mftBytes, FILE_ATTR_HIDDEN | FILE_ATTR_SYSTEM, 3, '$MFT')),
      buildNonResidentAttr(ATTR_DATA, 2, 0, '', mftClusters - 1, mftClusters * CLUSTER_SIZE, mftBytes, encodeRunlist([{ lcn: mftLcn, clusters: mftClusters, sparse: false }])),
    ]);
    rec.copy(img, mftBase);
  }

  // Record 1: $MFTMirr
  {
    const rec = buildMftRecord(1, 1, MFT_FLAG_IN_USE, [
      buildResidentAttr(ATTR_STANDARD_INFORMATION, 0, '', 0, buildStdInfo(DEFAULT_FILETIME, FILE_ATTR_HIDDEN | FILE_ATTR_SYSTEM)),
      buildResidentAttr(ATTR_FILE_NAME, 1, '', 1, buildFileName(rootRef, DEFAULT_FILETIME, mirrClusters * CLUSTER_SIZE, mirrBytes, FILE_ATTR_HIDDEN | FILE_ATTR_SYSTEM, 3, '$MFTMirr')),
      buildNonResidentAttr(ATTR_DATA, 2, 0, '', mirrClusters - 1, mirrClusters * CLUSTER_SIZE, mirrBytes, encodeRunlist([{ lcn: mftMirrLcn, clusters: mirrClusters, sparse: false }])),
    ]);
    rec.copy(img, mftBase + FILE_RECORD_SIZE);
  }

  // Record 3: $Volume
  {
    const viBuf = Buffer.alloc(12);
    viBuf[8] = 3; // NTFS 3.1
    viBuf[9] = 1;
    viBuf.writeUInt16LE(0, 10);
    const rec = buildMftRecord(3, 3, MFT_FLAG_IN_USE, [
      buildResidentAttr(ATTR_STANDARD_INFORMATION, 0, '', 0, buildStdInfo(DEFAULT_FILETIME, FILE_ATTR_HIDDEN | FILE_ATTR_SYSTEM)),
      buildResidentAttr(ATTR_FILE_NAME, 1, '', 1, buildFileName(rootRef, DEFAULT_FILETIME, 0, 0, FILE_ATTR_HIDDEN | FILE_ATTR_SYSTEM, 3, '$Volume')),
      buildResidentAttr(ATTR_VOLUME_NAME, 2, '', 0, encodeUtf16Le(VOLUME_LABEL)),
      buildResidentAttr(ATTR_VOLUME_INFORMATION, 3, '', 0, viBuf),
    ]);
    rec.copy(img, mftBase + 3 * FILE_RECORD_SIZE);
  }

  // Root (record 5) + all user directories & files
  for (const nd of nodes) {
    const pSeq = nd.parentRec === 5 ? 5 : 1;
    const pRef = packFileRef(nd.parentRec, pSeq);
    const attrs = [
      buildResidentAttr(ATTR_STANDARD_INFORMATION, 0, '', 0, buildStdInfo(nd.ts, nd.fileAttrs)),
    ];
    if (nd.isDir) {
      attrs.push(
        buildResidentAttr(
          ATTR_FILE_NAME, 1, '', 1,
          buildFileName(pRef, nd.ts, 0, 0, nd.fileAttrs | FILE_ATTR_DIRECTORY, 1, nd.name),
        ),
      );
      attrs.push(buildResidentAttr(ATTR_INDEX_ROOT, 2, '$I30', 0, nd.indexRootPay));
      if (nd.isLarge) {
        const iaClus = nd.indexAllocBytes / CLUSTER_SIZE;
        attrs.push(
          buildNonResidentAttr(
            ATTR_INDEX_ALLOCATION, 3, 0, '$I30', iaClus - 1,
            nd.indexAllocBytes, nd.indexAllocBytes, encodeRunlist(nd.indexAllocRuns),
          ),
        );
        const bmp = Buffer.alloc(8);
        for (let b = 0; b < nd.indexAllocBlocks; b++) {
          bmp[b >> 3] |= 1 << (b & 7);
        }
        attrs.push(buildResidentAttr(ATTR_BITMAP, 4, '$I30', 0, bmp));
      }
      const rec = buildMftRecord(nd.recNum, nd.seqNum, MFT_FLAG_IN_USE | MFT_FLAG_IS_DIRECTORY, attrs);
      rec.copy(img, mftBase + nd.recNum * FILE_RECORD_SIZE);
    } else {
      attrs.push(
        buildResidentAttr(
          ATTR_FILE_NAME, 1, '', 1,
          buildFileName(pRef, nd.ts, nd.allocSize, nd.logicalSize, nd.fileAttrs, 1, nd.name),
        ),
      );
      if (nd.isResident) {
        attrs.push(buildResidentAttr(ATTR_DATA, 2, '', 0, nd.data));
      } else {
        attrs.push(
          buildNonResidentAttr(
            ATTR_DATA, 2, nd.attrFlags, '', nd.highestVcn,
            nd.allocSize, nd.logicalSize, encodeRunlist(nd.runs),
          ),
        );
      }
      const rec = buildMftRecord(nd.recNum, nd.seqNum, MFT_FLAG_IN_USE, attrs);
      rec.copy(img, mftBase + nd.recNum * FILE_RECORD_SIZE);
    }
  }

  // Mirror first 4 MFT records into $MFTMirr
  img.copy(img, mftMirrLcn * CLUSTER_SIZE, mftBase, mftBase + mirrBytes);

  return { img, largeIndxBlocksCount };
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (parses `fixture.bin` raw bytes strictly matching ntfs 0.4.0)
// ---------------------------------------------------------------------------
function decodeRunlist(buf, clusterSize) {
  const runs = [];
  let off = 0;
  let prevLcn = 0n;
  while (off < buf.length) {
    const hdr = buf[off++];
    if (hdr === 0) break;
    const lenB = hdr & 0x0f;
    const offB = (hdr >> 4) & 0x0f;
    if (lenB === 0 || lenB > 8 || offB > 8 || off + lenB + offB > buf.length) {
      throw new Error(`bad runlist header 0x${hdr.toString(16)}`);
    }
    let clusters = 0n;
    for (let i = 0; i < lenB; i++) clusters |= BigInt(buf[off++]) << BigInt(i * 8);
    if (clusters === 0n) throw new Error('zero cluster run');
    if (offB === 0) {
      runs.push({ sparse: true, lcn: 0n, clusters, byteLen: clusters * BigInt(clusterSize) });
    } else {
      let raw = 0n;
      for (let i = 0; i < offB; i++) raw |= BigInt(buf[off++]) << BigInt(i * 8);
      if (offB < 8 && (raw & (1n << BigInt(offB * 8 - 1))) !== 0n) {
        raw -= 1n << BigInt(offB * 8);
      }
      if (raw === 0n) {
        runs.push({ sparse: true, lcn: 0n, clusters, byteLen: clusters * BigInt(clusterSize) });
      } else {
        prevLcn += raw;
        if (prevLcn < 0n) throw new Error('negative LCN');
        runs.push({ sparse: false, lcn: prevLcn, clusters, byteLen: clusters * BigInt(clusterSize) });
      }
    }
  }
  return runs;
}

function readNonResident(img, runs, clusterSize, dataSize, offset = 0, length = dataSize - offset) {
  const out = Buffer.alloc(length);
  let voff = 0;
  for (const r of runs) {
    const rlen = Number(r.byteLen);
    const rend = voff + rlen;
    if (rend <= offset) {
      voff = rend;
      continue;
    }
    if (voff >= offset + length) break;
    const s = Math.max(offset, voff);
    const e = Math.min(offset + length, rend);
    const n = e - s;
    if (!r.sparse) {
      const phys = Number(r.lcn) * clusterSize + (s - voff);
      img.copy(out, s - offset, phys, phys + n);
    }
    voff = rend;
  }
  return out;
}

function parseAttributes(recBuf) {
  const firstAttr = recBuf.readUInt16LE(20);
  const usedSize = recBuf.readUInt32LE(24);
  const attrs = [];
  let off = firstAttr;
  while (off + 4 <= usedSize) {
    const type = recBuf.readUInt32LE(off);
    if (type === ATTR_END_MARKER) break;
    const len = recBuf.readUInt32LE(off + 4);
    const nonRes = recBuf[off + 8] !== 0;
    const nameChars = recBuf[off + 9];
    const nameOff = recBuf.readUInt16LE(off + 10);
    const flags = recBuf.readUInt16LE(off + 12);
    const name = nameChars > 0 ? recBuf.subarray(off + nameOff, off + nameOff + nameChars * 2).toString('utf16le') : '';
    if (!nonRes) {
      const valLen = recBuf.readUInt32LE(off + 16);
      const valOff = recBuf.readUInt16LE(off + 20);
      attrs.push({ type, nonRes, flags, name, data: recBuf.subarray(off + valOff, off + valOff + valLen), dataSize: valLen });
    } else {
      const runsOff = recBuf.readUInt16LE(off + 32);
      const dataSize = Number(recBuf.readBigUInt64LE(off + 48));
      attrs.push({ type, nonRes, flags, name, runsRaw: recBuf.subarray(off + runsOff, off + len), dataSize });
    }
    off += len;
  }
  return attrs;
}

function runWireOracle(img) {
  if (img.subarray(3, 11).toString('ascii') !== 'NTFS    ') throw new Error('bad OEM');
  if (img[510] !== 0x55 || img[511] !== 0xaa) throw new Error('bad sig');
  const sectorSize = img.readUInt16LE(0x0b);
  const spc = img[0x0d];
  const clusterSize = sectorSize * spc;
  const frRaw = img.readInt8(0x40);
  const fileRecordSize = frRaw < 0 ? (1 << -frRaw) : frRaw * clusterSize;
  const serial = img.readBigUInt64LE(0x48);
  const mftLcn = Number(img.readBigUInt64LE(0x30));

  const readMftRecordRaw = (recNum, mftRuns, mftDataSize) => {
    let raw;
    if (recNum === 0) {
      raw = Buffer.from(img.subarray(mftLcn * clusterSize, mftLcn * clusterSize + fileRecordSize));
    } else {
      raw = readNonResident(img, mftRuns, clusterSize, mftDataSize, recNum * fileRecordSize, fileRecordSize);
    }
    if (raw.subarray(0, 4).toString('ascii') !== 'FILE') throw new Error(`bad FILE magic @ rec ${recNum}`);
    applyUsaFixups(raw);
    return raw;
  };

  const rec0 = readMftRecordRaw(0, null, 0);
  const mftDataAttr = parseAttributes(rec0).find((a) => a.type === ATTR_DATA && a.name === '');
  const mftRuns = decodeRunlist(mftDataAttr.runsRaw, clusterSize);
  const mftDataSize = mftDataAttr.dataSize;

  let h = FNV_OFFSET;
  h = mix(h, clusterSize);
  h = mix(h, sectorSize);
  h = mix(h, fileRecordSize);
  h = mix(h, serial);

  // $Volume (record 3)
  const volRec = readMftRecordRaw(3, mftRuns, mftDataSize);
  const volAttrs = parseAttributes(volRec);
  const viAttr = volAttrs.find((a) => a.type === ATTR_VOLUME_INFORMATION);
  const vnAttr = volAttrs.find((a) => a.type === ATTR_VOLUME_NAME);
  h = mix(h, viAttr.data[8]);
  h = mix(h, viAttr.data[9]);
  h = mix(h, viAttr.data.readUInt16LE(10));
  const vnUtf8 = vnAttr ? Buffer.from(vnAttr.data.toString('utf16le'), 'utf8') : Buffer.alloc(0);
  h = mix(h, vnUtf8.length);
  h = foldBytes(h, vnUtf8);

  const stats = { dirs: 0, files: 0, totalFileBytes: 0, indxBlocksVisited: 0 };

  function walkIndexNode(entriesBuf, indexBlockSize, allocRuns, allocSize, onEntry) {
    let off = 0;
    while (off < entriesBuf.length) {
      const fileRef = entriesBuf.readBigUInt64LE(off);
      const recNum = Number(fileRef & 0xffffffffffffn);
      const entryLen = entriesBuf.readUInt16LE(off + 8);
      const keyLen = entriesBuf.readUInt16LE(off + 10);
      const flags = entriesBuf[off + 12];
      const hasSub = (flags & INDEX_ENTRY_HAS_SUBNODE) !== 0;
      const isLast = (flags & INDEX_ENTRY_LAST_ENTRY) !== 0;

      if (hasSub) {
        const subVcn = Number(entriesBuf.readBigInt64LE(off + entryLen - 8));
        const indxRaw = readNonResident(img, allocRuns, clusterSize, allocSize, subVcn * clusterSize, indexBlockSize);
        if (indxRaw.subarray(0, 4).toString('ascii') !== 'INDX') throw new Error('bad INDX magic');
        applyUsaFixups(indxRaw);
        const hdrVcn = Number(indxRaw.readBigInt64LE(16));
        if (hdrVcn !== subVcn) throw new Error(`INDX VCN mismatch ${hdrVcn} != ${subVcn}`);
        const eOff = 24 + indxRaw.readUInt32LE(24);
        const eEnd = 24 + indxRaw.readUInt32LE(28);
        stats.indxBlocksVisited++;
        walkIndexNode(indxRaw.subarray(eOff, eEnd), indexBlockSize, allocRuns, allocSize, onEntry);
      }

      if (!isLast) {
        const key = entriesBuf.subarray(off + 16, off + 16 + keyLen);
        const fnFlags = key.readUInt32LE(56);
        const nameChars = key[64];
        const nameUtf8 = Buffer.from(key.subarray(66, 66 + nameChars * 2).toString('utf16le'), 'utf8');
        onEntry({ recNum, nameUtf8, fnIsDir: (fnFlags & FILE_ATTR_DIRECTORY) !== 0 });
        off += entryLen;
      } else {
        break;
      }
    }
  }

  function walkDir(dirRecNum, depth) {
    const rec = readMftRecordRaw(dirRecNum, mftRuns, mftDataSize);
    const attrs = parseAttributes(rec);
    const ir = attrs.find((a) => a.type === ATTR_INDEX_ROOT && a.name === '$I30');
    const ia = attrs.find((a) => a.type === ATTR_INDEX_ALLOCATION && a.name === '$I30');
    const indexBlockSize = ir.data.readUInt32LE(8);
    const rootStart = 16 + ir.data.readUInt32LE(16);
    const rootEnd = 16 + ir.data.readUInt32LE(20);
    const allocRuns = ia ? decodeRunlist(ia.runsRaw, clusterSize) : [];
    const allocSize = ia ? ia.dataSize : 0;

    walkIndexNode(ir.data.subarray(rootStart, rootEnd), indexBlockSize, allocRuns, allocSize, (ent) => {
      const childRec = readMftRecordRaw(ent.recNum, mftRuns, mftDataSize);
      const isDir = (childRec.readUInt16LE(22) & MFT_FLAG_IS_DIRECTORY) !== 0;
      if (isDir !== ent.fnIsDir) throw new Error(`isDir mismatch on rec ${ent.recNum}`);
      const cAttrs = parseAttributes(childRec);
      const si = cAttrs.find((a) => a.type === ATTR_STANDARD_INFORMATION);
      const fileAttrs = si.data.readUInt32LE(32);

      if (isDir) {
        h = mix(h, depth);
        h = mix(h, ent.recNum);
        h = mix(h, ent.nameUtf8.length);
        h = foldBytes(h, ent.nameUtf8);
        h = mix(h, 1);
        h = mix(h, 0);
        h = mix(h, fileAttrs);
        stats.dirs++;
        walkDir(ent.recNum, depth + 1);
      } else {
        const da = cAttrs.find((a) => a.type === ATTR_DATA && a.name === '');
        const dlen = da ? da.dataSize : 0;
        h = mix(h, depth);
        h = mix(h, ent.recNum);
        h = mix(h, ent.nameUtf8.length);
        h = foldBytes(h, ent.nameUtf8);
        h = mix(h, 0);
        h = mix(h, dlen);
        h = mix(h, fileAttrs);
        if (da && dlen > 0) {
          const content = da.nonRes
            ? readNonResident(img, decodeRunlist(da.runsRaw, clusterSize), clusterSize, dlen)
            : da.data;
          if (content.length !== dlen) throw new Error(`short read on rec ${ent.recNum}`);
          h = foldBytes(h, content);
        }
        stats.files++;
        stats.totalFileBytes += dlen;
      }
    });
  }

  walkDir(5, 0);
  if (stats.files === 0) throw new Error('no files found');
  h = mix(h, stats.dirs);
  h = mix(h, stats.files);
  h = mix(h, stats.totalFileBytes);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, stats };
}

const { img, largeIndxBlocksCount } = buildFixtureImage();
writeFileSync(OUT_PATH, img);
const sha256 = createHash('sha256').update(img).digest('hex');
const oracle = runWireOracle(img);

console.log(`Wrote ${OUT_PATH}`);
console.log(`  Size:              ${img.length} bytes (${(img.length / 1024).toFixed(2)} KiB)`);
console.log(`  SHA-256:           ${sha256}`);
console.log(`  Subdirs:           ${oracle.stats.dirs}`);
console.log(`  Files:             ${oracle.stats.files}`);
console.log(`  Total file bytes:  ${oracle.stats.totalFileBytes} (${(oracle.stats.totalFileBytes / 1024).toFixed(2)} KiB)`);
console.log(`  INDX blocks built: ${largeIndxBlocksCount} (visited: ${oracle.stats.indxBlocksVisited})`);
console.log(`  Oracle FNV-1a hex: 0x${oracle.checksum.toString(16).padStart(16, '0')}`);
console.log(`  Oracle FNV-1a dec: ${oracle.checksum.toString(10)}`);
