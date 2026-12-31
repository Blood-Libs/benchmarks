#!/usr/bin/env node
// Deterministic generator for _bench/149-cfb-ole2/fixture.bin (~231 KiB).
// Produces 2 u32_be length-prefixed, 100% MS-CFB spec-compliant compound files:
//   Block 0: MS-CFB v3 (512B sectors, ~111 KiB) — Root + /Summary, /Tables, /Binaries,
//            /Meta, /Meta/Nested + 36 streams (24 mini-streams 17..3900 B across 4 MiniFAT
//            sectors + 12 regular streams 4096..11840 B across 2 FAT sectors).
//   Block 1: MS-CFB v4 (4096B sectors, ~120 KiB) — Root + /Docs, /Assets, /Index +
//            24 streams (16 mini-streams 32..3950 B + 8 regular streams 4096..13500 B).
// Also computes and prints the independent JS wire oracle FNV-1a 64-bit checksum.

import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const MINOR_VERSION = 0x003e;
const BYTE_ORDER_LE = 0xfffe;
const MINI_SECTOR_SHIFT = 6;
const MINI_SECTOR_LEN = 64;
const MINI_STREAM_CUTOFF = 4096;
const NUM_HEADER_DIFAT = 109;
const DIR_ENTRY_LEN = 128;

const DIFSECT = 0xfffffffc;
const FATSECT = 0xfffffffd;
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const NO_STREAM = 0xffffffff;

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// Deterministic xorshift32 PRNG (no Math.random, no clock).
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

function makePayload(len, seed) {
  const rng = makeRng(seed);
  const buf = Buffer.allocUnsafe(len);
  let i = 0;
  while (i + 4 <= len) {
    const w = rng();
    buf[i] = w & 0xff;
    buf[i + 1] = (w >>> 8) & 0xff;
    buf[i + 2] = (w >>> 16) & 0xff;
    buf[i + 3] = (w >>> 24) & 0xff;
    i += 4;
  }
  while (i < len) {
    buf[i] = rng() & 0xff;
    i += 1;
  }
  return buf;
}

function cfbUpperCodeUnit(u) {
  if (u < 0x80) {
    return u >= 97 && u <= 122 ? u - 32 : u;
  }
  if (u >= 0x00e0 && u <= 0x00fe && u !== 0x00f7) return u - 32;
  if (u === 0x00ff) return 0x0178;
  return u;
}

function encodeNameUtf16(name) {
  const units = [];
  for (let i = 0; i < name.length; i++) {
    units.push(name.charCodeAt(i));
  }
  if (units.length === 0 || units.length > 31) {
    throw new Error(`Invalid CFB name length: ${name}`);
  }
  return units;
}

function compareCfbNames(a, b) {
  const ua = encodeNameUtf16(a);
  const ub = encodeNameUtf16(b);
  if (ua.length !== ub.length) return ua.length - ub.length;
  for (let i = 0; i < ua.length; i++) {
    const ca = cfbUpperCodeUnit(ua[i]);
    const cb = cfbUpperCodeUnit(ub[i]);
    if (ca !== cb) return ca - cb;
  }
  return 0;
}

function buildRbSubtree(kids, lo, hi, depth, maxDepth, isFull, nodes) {
  if (lo >= hi) return NO_STREAM;
  const mid = lo + Math.floor((hi - lo) / 2);
  const nid = kids[mid];
  const left = buildRbSubtree(kids, lo, mid, depth + 1, maxDepth, isFull, nodes);
  const right = buildRbSubtree(kids, mid + 1, hi, depth + 1, maxDepth, isFull, nodes);
  nodes[nid].left = left;
  nodes[nid].right = right;
  nodes[nid].color = !isFull && depth === maxDepth ? 0 : 1; // 0=Red, 1=Black
  return nid;
}

function writeDirEntry(buf, off, node) {
  buf.fill(0, off, off + DIR_ENTRY_LEN);
  const units = encodeNameUtf16(node.name);
  for (let i = 0; i < units.length; i++) {
    buf.writeUInt16LE(units[i], off + i * 2);
  }
  buf.writeUInt16LE((units.length + 1) * 2, off + 64);
  buf[off + 66] = node.objType;
  buf[off + 67] = node.color;
  buf.writeUInt32LE(node.left >>> 0, off + 68);
  buf.writeUInt32LE(node.right >>> 0, off + 72);
  buf.writeUInt32LE(node.child >>> 0, off + 76);
  if (node.clsid) node.clsid.copy(buf, off + 80, 0, 16);
  buf.writeUInt32LE(node.stateBits >>> 0, off + 96);
  buf.writeBigUInt64LE(BigInt(node.created || 0n), off + 100);
  buf.writeBigUInt64LE(BigInt(node.modified || 0n), off + 108);
  buf.writeUInt32LE(node.startSector >>> 0, off + 116);
  buf.writeBigUInt64LE(BigInt(node.streamLen), off + 120);
}

function writeUnallocatedDirEntry(buf, off) {
  buf.fill(0, off, off + DIR_ENTRY_LEN);
  buf.writeUInt32LE(NO_STREAM >>> 0, off + 68);
  buf.writeUInt32LE(NO_STREAM >>> 0, off + 72);
  buf.writeUInt32LE(NO_STREAM >>> 0, off + 76);
}

function buildCfb(version, spec) {
  const sectorShift = version === 3 ? 9 : 12;
  const sectorLen = 1 << sectorShift;
  const fatPerSec = sectorLen / 4;
  const dirPerSec = sectorLen / DIR_ENTRY_LEN;

  const nodes = [
    {
      name: 'Root Entry',
      objType: 5,
      color: 1,
      parentId: 0,
      left: NO_STREAM,
      right: NO_STREAM,
      child: NO_STREAM,
      clsid: spec.rootClsid,
      stateBits: spec.rootStateBits || 0,
      created: spec.rootCreated || 0n,
      modified: spec.rootModified || 0n,
      startSector: ENDOFCHAIN,
      streamLen: 0,
      data: null,
    },
  ];

  const storageByPath = new Map([['/', 0]]);

  function ensureStorage(path, meta = null) {
    if (storageByPath.has(path)) return storageByPath.get(path);
    const parts = path.split('/').filter(Boolean);
    let curPath = '';
    let parentId = 0;
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      curPath += '/' + seg;
      if (storageByPath.has(curPath)) {
        parentId = storageByPath.get(curPath);
      } else {
        const isLeaf = i === parts.length - 1;
        const id = nodes.length;
        nodes.push({
          name: seg,
          objType: 1,
          color: 1,
          parentId,
          left: NO_STREAM,
          right: NO_STREAM,
          child: NO_STREAM,
          clsid: isLeaf && meta ? meta.clsid : null,
          stateBits: isLeaf && meta ? meta.stateBits : 0,
          created: isLeaf && meta ? meta.created : 0n,
          modified: isLeaf && meta ? meta.modified : 0n,
          startSector: 0,
          streamLen: 0,
          data: null,
        });
        storageByPath.set(curPath, id);
        parentId = id;
      }
    }
    return parentId;
  }

  for (const st of spec.storages) {
    ensureStorage(st.path, st);
  }
  for (const sm of spec.streams) {
    const idx = sm.path.lastIndexOf('/');
    const parentPath = idx <= 0 ? '/' : sm.path.slice(0, idx);
    const name = sm.path.slice(idx + 1);
    const parentId = ensureStorage(parentPath);
    nodes.push({
      name,
      objType: 2,
      color: 1,
      parentId,
      left: NO_STREAM,
      right: NO_STREAM,
      child: NO_STREAM,
      clsid: null,
      stateBits: 0,
      created: 0n,
      modified: 0n,
      startSector: ENDOFCHAIN,
      streamLen: sm.data.length,
      data: sm.data,
    });
  }

  // Build balanced MS-CFB Red-Black trees for each storage
  for (let p = 0; p < nodes.length; p++) {
    if (nodes[p].objType === 5 || nodes[p].objType === 1) {
      const kids = [];
      for (let c = 1; c < nodes.length; c++) {
        if (nodes[c].parentId === p) kids.push(c);
      }
      if (kids.length > 0) {
        kids.sort((a, b) => compareCfbNames(nodes[a].name, nodes[b].name));
        let maxDepth = 0;
        let pow = 1;
        while ((pow << 1) <= kids.length) {
          pow <<= 1;
          maxDepth++;
        }
        const isFull = kids.length === (pow << 1) - 1;
        nodes[p].child = buildRbSubtree(kids, 0, kids.length, 0, maxDepth, isFull, nodes);
      }
    }
  }

  // Pack mini-streams (< 4096 B)
  const miniChunks = [];
  const miniFat = [];
  let regStreamSectors = 0;
  for (let i = 1; i < nodes.length; i++) {
    const nd = nodes[i];
    if (nd.objType !== 2) continue;
    if (nd.streamLen === 0) {
      nd.startSector = ENDOFCHAIN;
    } else if (nd.streamLen < MINI_STREAM_CUTOFF) {
      const numMs = Math.ceil(nd.streamLen / MINI_SECTOR_LEN);
      const startMs = miniFat.length;
      nd.startSector = startMs;
      for (let m = 0; m < numMs; m++) {
        miniFat.push(m + 1 < numMs ? startMs + m + 1 : ENDOFCHAIN);
      }
      const padded = Buffer.alloc(numMs * MINI_SECTOR_LEN);
      nd.data.copy(padded, 0);
      miniChunks.push(padded);
    } else {
      regStreamSectors += Math.ceil(nd.streamLen / sectorLen);
    }
  }
  const miniStreamBuf = Buffer.concat(miniChunks);
  nodes[0].streamLen = miniStreamBuf.length;

  const dirSecCount = Math.ceil(nodes.length / dirPerSec);
  const miniFatSecCount = miniFat.length === 0 ? 0 : Math.ceil(miniFat.length / fatPerSec);
  const miniStreamSecCount =
    miniStreamBuf.length === 0 ? 0 : Math.ceil(miniStreamBuf.length / sectorLen);
  const nonFat = dirSecCount + miniFatSecCount + miniStreamSecCount + regStreamSectors;

  const perDifat = fatPerSec - 1;
  let fatSecCount = 1;
  let difatSecCount = 0;
  for (;;) {
    const total = nonFat + fatSecCount + difatSecCount;
    const needFat = Math.max(1, Math.ceil(total / fatPerSec));
    const needDifat =
      needFat <= NUM_HEADER_DIFAT ? 0 : Math.ceil((needFat - NUM_HEADER_DIFAT) / perDifat);
    if (needFat === fatSecCount && needDifat === difatSecCount) break;
    fatSecCount = needFat;
    difatSecCount = needDifat;
  }

  const totalSectors = nonFat + fatSecCount + difatSecCount;
  const fatSlots = fatSecCount * fatPerSec;
  const fat = new Uint32Array(fatSlots);
  fat.fill(FREESECT);

  let nextSec = 0;
  for (let i = 0; i < fatSecCount; i++) fat[nextSec++] = FATSECT;
  const firstDifatSec = difatSecCount === 0 ? ENDOFCHAIN : nextSec;
  for (let i = 0; i < difatSecCount; i++) fat[nextSec++] = DIFSECT;

  const firstDirSec = nextSec;
  for (let i = 0; i < dirSecCount; i++) {
    const cur = nextSec++;
    fat[cur] = i + 1 < dirSecCount ? nextSec : ENDOFCHAIN;
  }

  const firstMiniFatSec = miniFatSecCount === 0 ? ENDOFCHAIN : nextSec;
  for (let i = 0; i < miniFatSecCount; i++) {
    const cur = nextSec++;
    fat[cur] = i + 1 < miniFatSecCount ? nextSec : ENDOFCHAIN;
  }

  const firstMiniStreamSec = miniStreamSecCount === 0 ? ENDOFCHAIN : nextSec;
  nodes[0].startSector = firstMiniStreamSec;
  for (let i = 0; i < miniStreamSecCount; i++) {
    const cur = nextSec++;
    fat[cur] = i + 1 < miniStreamSecCount ? nextSec : ENDOFCHAIN;
  }

  for (let i = 1; i < nodes.length; i++) {
    const nd = nodes[i];
    if (nd.objType === 2 && nd.streamLen >= MINI_STREAM_CUTOFF) {
      const needS = Math.ceil(nd.streamLen / sectorLen);
      nd.startSector = nextSec;
      for (let s = 0; s < needS; s++) {
        const cur = nextSec++;
        fat[cur] = s + 1 < needS ? nextSec : ENDOFCHAIN;
      }
    }
  }
  if (nextSec !== totalSectors) {
    throw new Error(`Sector count mismatch: ${nextSec} != ${totalSectors}`);
  }

  const out = Buffer.alloc((totalSectors + 1) * sectorLen);

  // Header
  MAGIC.copy(out, 0);
  out.writeUInt16LE(MINOR_VERSION, 24);
  out.writeUInt16LE(version, 26);
  out.writeUInt16LE(BYTE_ORDER_LE, 28);
  out.writeUInt16LE(sectorShift, 30);
  out.writeUInt16LE(MINI_SECTOR_SHIFT, 32);
  out.writeUInt32LE(version === 3 ? 0 : dirSecCount, 40);
  out.writeUInt32LE(fatSecCount, 44);
  out.writeUInt32LE(firstDirSec >>> 0, 48);
  out.writeUInt32LE(0, 52);
  out.writeUInt32LE(MINI_STREAM_CUTOFF, 56);
  out.writeUInt32LE(firstMiniFatSec >>> 0, 60);
  out.writeUInt32LE(miniFatSecCount, 64);
  out.writeUInt32LE(firstDifatSec >>> 0, 68);
  out.writeUInt32LE(difatSecCount, 72);
  for (let i = 0; i < NUM_HEADER_DIFAT; i++) {
    out.writeUInt32LE((i < fatSecCount ? i : FREESECT) >>> 0, 76 + i * 4);
  }

  let off = sectorLen;
  // FAT sectors
  for (let i = 0; i < fatSlots; i++) {
    out.writeUInt32LE(fat[i] >>> 0, off + i * 4);
  }
  off += fatSecCount * sectorLen;

  // Extended DIFAT sectors (none expected for ~110-120 KiB, but implemented completely)
  let extFat = NUM_HEADER_DIFAT;
  for (let d = 0; d < difatSecCount; d++) {
    for (let slot = 0; slot < perDifat; slot++) {
      out.writeUInt32LE((extFat < fatSecCount ? extFat++ : FREESECT) >>> 0, off + slot * 4);
    }
    const nextPtr = d + 1 < difatSecCount ? firstDifatSec + d + 1 : ENDOFCHAIN;
    out.writeUInt32LE(nextPtr >>> 0, off + perDifat * 4);
    off += sectorLen;
  }

  // Directory sectors
  const totalDirSlots = dirSecCount * dirPerSec;
  for (let i = 0; i < totalDirSlots; i++) {
    if (i < nodes.length) {
      writeDirEntry(out, off + i * DIR_ENTRY_LEN, nodes[i]);
    } else {
      writeUnallocatedDirEntry(out, off + i * DIR_ENTRY_LEN);
    }
  }
  off += dirSecCount * sectorLen;

  // MiniFAT sectors
  if (miniFatSecCount > 0) {
    const mfSlots = miniFatSecCount * fatPerSec;
    for (let i = 0; i < mfSlots; i++) {
      out.writeUInt32LE((i < miniFat.length ? miniFat[i] : FREESECT) >>> 0, off + i * 4);
    }
    off += miniFatSecCount * sectorLen;
  }

  // MiniStream sectors
  if (miniStreamSecCount > 0) {
    miniStreamBuf.copy(out, off);
    off += miniStreamSecCount * sectorLen;
  }

  // Regular stream sectors
  for (let i = 1; i < nodes.length; i++) {
    const nd = nodes[i];
    if (nd.objType === 2 && nd.streamLen >= MINI_STREAM_CUTOFF) {
      nd.data.copy(out, off);
      off += Math.ceil(nd.streamLen / sectorLen) * sectorLen;
    }
  }

  if (off !== out.length) {
    throw new Error(`Write offset mismatch: ${off} != ${out.length}`);
  }

  // Also compute preorder walk oracle over `nodes` to cross-verify independently
  function oraclePreorder(verNum, h0) {
    let h = mix(h0, verNum);
    let entryCount = 0;
    let streamCount = 0;

    function visitNode(nid, parentPath) {
      const nd = nodes[nid];
      const fullPath =
        nd.objType === 5
          ? '/'
          : parentPath === '/'
          ? '/' + nd.name
          : parentPath + '/' + nd.name;
      const isStream = nd.objType === 2;
      const pathBytes = Buffer.from(fullPath, 'utf8');
      h = mix(h, verNum);
      h = mix(h, isStream ? 1 : 0);
      h = mix(h, pathBytes.length);
      h = foldBytes(h, pathBytes);
      h = mix(h, nd.streamLen);
      entryCount++;
      if (isStream) {
        streamCount++;
        h = foldBytes(h, nd.data);
      }
      if (nd.objType !== 2 && nd.child !== NO_STREAM) {
        visitSubtree(nd.child, fullPath);
      }
    }

    function visitSubtree(nid, parentPath) {
      const nd = nodes[nid];
      if (nd.left !== NO_STREAM) visitSubtree(nd.left, parentPath);
      visitNode(nid, parentPath);
      if (nd.right !== NO_STREAM) visitSubtree(nd.right, parentPath);
    }

    visitNode(0, '');
    h = mix(h, entryCount);
    h = mix(h, streamCount);
    return { h, entryCount, streamCount };
  }

  return {
    bytes: out,
    meta: {
      version,
      size: out.length,
      totalSectors,
      fatSecCount,
      dirSecCount,
      miniFatSecCount,
      miniStreamSecCount,
      miniStreamBytes: miniStreamBuf.length,
      nodeCount: nodes.length,
    },
    oraclePreorder,
  };
}

// ---------------------------------------------------------------------------
// Block 0: MS-CFB v3 (512B sectors, ~111 KiB)
// Root + 4 storage areas (/Summary, /Tables, /Binaries, /Meta + /Meta/Nested)
// + 36 streams (24 mini-streams 17..3900 B + 12 regular streams 4096..11840 B)
// ---------------------------------------------------------------------------

const v3MiniSizes = [
  17, 48, 63, 64, 65, 113, 191, 256, 317, 409, 511, 512,
  601, 768, 913, 1024, 1277, 1480, 1792, 2048, 2411, 2890, 3320, 3900,
];
const v3MiniPaths = [
  '/Summary/SummaryInfo',
  '/Summary/DocSummary',
  '/Summary/CompObj',
  '/Summary/RevisionLog',
  '/Summary/Props_04',
  '/Summary/Tags_05',
  '/Tables/Property',
  '/Tables/Component',
  '/Tables/Feature',
  '/Tables/Directory',
  '/Tables/Registry',
  '/Tables/Media',
  '/Tables/FileTable',
  '/Tables/Upgrade',
  '/Binaries/Icon16',
  '/Binaries/Icon32',
  '/Binaries/SplashCfg',
  '/Binaries/CustomAct',
  '/Meta/Nested/Schema_v2',
  '/Meta/Nested/Manifest',
  '/Meta/Nested/Signature',
  '/Meta/Nested/AuditTrail',
  '/Meta/RootNote',
  '/1Table',
];

const v3RegSizes = [
  4096, 4211, 4608, 5000, 5120, 5555, 6144, 6789, 7168, 7680, 8192, 11840,
];
const v3RegPaths = [
  '/WordDocument',
  '/Data',
  '/Summary/PreviewBmp',
  '/Tables/StringPool',
  '/Tables/StringData',
  '/Tables/ValidationIce',
  '/Binaries/CabChunk_01',
  '/Binaries/CabChunk_02',
  '/Binaries/HelperDll',
  '/Binaries/BannerBmp',
  '/Meta/Nested/PackageMap',
  '/Meta/Nested/ArchiveBlob',
];

const v3Streams = [];
for (let i = 0; i < v3MiniPaths.length; i++) {
  v3Streams.push({
    path: v3MiniPaths[i],
    data: makePayload(v3MiniSizes[i], 0x14900300 + i * 7919),
  });
}
for (let i = 0; i < v3RegPaths.length; i++) {
  v3Streams.push({
    path: v3RegPaths[i],
    data: makePayload(v3RegSizes[i], 0x14903300 + i * 6271),
  });
}

const block0 = buildCfb(3, {
  rootClsid: Buffer.from([
    0x84, 0x10, 0x0c, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46,
  ]),
  rootStateBits: 0x00000001,
  rootCreated: 133500000000000000n,
  rootModified: 133600000000000000n,
  storages: [
    { path: '/Summary', clsid: null, stateBits: 0x10, created: 133500000000000001n, modified: 133600000000000001n },
    { path: '/Tables', clsid: null, stateBits: 0x20, created: 133500000000000002n, modified: 133600000000000002n },
    { path: '/Binaries', clsid: null, stateBits: 0x30, created: 133500000000000003n, modified: 133600000000000003n },
    { path: '/Meta', clsid: null, stateBits: 0x40, created: 133500000000000004n, modified: 133600000000000004n },
    { path: '/Meta/Nested', clsid: null, stateBits: 0x41, created: 133500000000000005n, modified: 133600000000000005n },
  ],
  streams: v3Streams,
});

// ---------------------------------------------------------------------------
// Block 1: MS-CFB v4 (4096B sectors, ~120 KiB)
// Root + 3 storages (/Docs, /Assets, /Index)
// + 24 streams (16 mini-streams 32..3950 B + 8 regular streams 4096..13500 B)
// ---------------------------------------------------------------------------

const v4MiniSizes = [
  32, 64, 96, 155, 240, 384, 512, 720,
  960, 1280, 1600, 2048, 2500, 3000, 3500, 3950,
];
const v4MiniPaths = [
  '/Docs/Title',
  '/Docs/Abstract',
  '/Docs/Authors',
  '/Docs/Toc',
  '/Docs/Footnotes',
  '/Docs/StylesXml',
  '/Assets/Thumb_01',
  '/Assets/Thumb_02',
  '/Assets/Palette',
  '/Assets/FontMap',
  '/Assets/VectorMeta',
  '/Index/Header',
  '/Index/Postings_A',
  '/Index/Postings_B',
  '/Index/DocFreqs',
  '/Index/Checksums',
];

const v4RegSizes = [
  4096, 5120, 6400, 8192, 8700, 10240, 12000, 13500,
];
const v4RegPaths = [
  '/Docs/BodyChapter1',
  '/Docs/BodyChapter2',
  '/Docs/AppendixData',
  '/Assets/AtlasPng',
  '/Assets/EmbeddedPdf',
  '/Assets/AudioClip',
  '/Index/MainBTree',
  '/Index/FullTextLex',
];

const v4Streams = [];
for (let i = 0; i < v4MiniPaths.length; i++) {
  v4Streams.push({
    path: v4MiniPaths[i],
    data: makePayload(v4MiniSizes[i], 0x14900400 + i * 7919),
  });
}
for (let i = 0; i < v4RegPaths.length; i++) {
  v4Streams.push({
    path: v4RegPaths[i],
    data: makePayload(v4RegSizes[i], 0x14904400 + i * 6271),
  });
}

const block1 = buildCfb(4, {
  rootClsid: Buffer.from([
    0x06, 0x09, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46,
  ]),
  rootStateBits: 0x00000002,
  rootCreated: 133700000000000000n,
  rootModified: 133800000000000000n,
  storages: [
    { path: '/Docs', clsid: null, stateBits: 0x01, created: 133700000000000001n, modified: 133800000000000001n },
    { path: '/Assets', clsid: null, stateBits: 0x02, created: 133700000000000002n, modified: 133800000000000002n },
    { path: '/Index', clsid: null, stateBits: 0x03, created: 133700000000000003n, modified: 133800000000000003n },
  ],
  streams: v4Streams,
});

// Frame as [u32_be len0][block0][u32_be len1][block1]
const hdr0 = Buffer.alloc(4);
hdr0.writeUInt32BE(block0.bytes.length, 0);
const hdr1 = Buffer.alloc(4);
hdr1.writeUInt32BE(block1.bytes.length, 0);
const fixture = Buffer.concat([hdr0, block0.bytes, hdr1, block1.bytes]);

writeFileSync(OUT_PATH, fixture);

// Compute independent oracle FNV-1a checksum matching kernel.blood & kernel.rs
let h = FNV_OFFSET;
const r0 = block0.oraclePreorder(3, h);
h = r0.h;
const r1 = block1.oraclePreorder(4, h);
h = r1.h;
const totalEntries = r0.entryCount + r1.entryCount;
const totalStreams = r0.streamCount + r1.streamCount;
h = mix(h, totalEntries);
h = mix(h, totalStreams);
if (h === REJECTED) h ^= 1n;

const sha256 = createHash('sha256').update(fixture).digest('hex');
console.log(
  JSON.stringify(
    {
      path: OUT_PATH,
      total_bytes: fixture.length,
      sha256,
      oracle_checksum_hex: '0x' + h.toString(16).padStart(16, '0'),
      oracle_checksum_dec: h.toString(10),
      total_entries: totalEntries,
      total_streams: totalStreams,
      block0_v3: block0.meta,
      block1_v4: block1.meta,
    },
    null,
    2,
  ),
);
