#!/usr/bin/env node
// Deterministic ISO 9660 / ECMA-119 fixture generator + independent wire oracle
// for 187-iso9660 (Blood `iso9660 0.1.0` vs Rust `iso9660 0.1.1`).
//
// Produces _bench/187-iso9660/fixture.bin (~280 KiB / ~140 sectors of 2,048B):
//   - 16 zero System Area sectors (32 KiB)
//   - Primary Volume Descriptor (sector 16) + Volume Descriptor Set Terminator (sector 17)
//   - Breadth-first Type L (LE) & Type M (BE) Path Tables
//   - 12 directories across 3 nesting levels, including multi-sector `/DATA/MANY`
//     (44 files crossing the 2,048-byte sector boundary into 2 sectors = 4,096B)
//   - 64 files total (0B empty, small, exact-sector, and multi-sector up to 12 KiB;
//     ~185 KiB total file payload bytes; includes `;1` and trailing-dot `MAKEFILE.;1`)

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const SECTOR_SIZE = 2048;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

// Deterministic Mulberry32 PRNG (no Math.random, no Date.now).
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function makePayload(size, seed) {
  const buf = Buffer.alloc(size);
  const rng = makeRng(seed);
  let i = 0;
  while (i + 4 <= size) {
    buf.writeUInt32LE(rng(), i);
    i += 4;
  }
  while (i < size) {
    buf[i] = rng() & 0xff;
    i += 1;
  }
  return buf;
}

function divCeil(n, d) {
  return n === 0 ? 0 : Math.floor((n - 1) / d) + 1;
}

function writeBoth16(buf, off, v) {
  buf.writeUInt16LE(v, off);
  buf.writeUInt16BE(v, off + 2);
}

function writeBoth32(buf, off, v) {
  buf.writeUInt32LE(v >>> 0, off);
  buf.writeUInt32BE(v >>> 0, off + 4);
}

function writeAsciiPadded(buf, off, width, str) {
  buf.fill(0x20, off, off + width);
  const src = Buffer.from(str, 'ascii');
  src.copy(buf, off, 0, Math.min(src.length, width));
}

function dirRecordLen(idLen) {
  const pad = (idLen & 1) === 0 ? 1 : 0;
  const raw = 33 + idLen + pad;
  return raw + (raw & 1);
}

function writeDirRecord(buf, off, lba, dataLen, flags, idBytes) {
  const len = dirRecordLen(idBytes.length);
  buf.fill(0, off, off + len);
  buf[off] = len;
  buf[off + 1] = 0;
  writeBoth32(buf, off + 2, lba);
  writeBoth32(buf, off + 10, dataLen);
  // Recording date/time: 2026-12-31 12:00:00 UTC (gmt_offset = 0)
  buf[off + 18] = 126;
  buf[off + 19] = 12;
  buf[off + 20] = 31;
  buf[off + 21] = 12;
  buf[off + 22] = 0;
  buf[off + 23] = 0;
  buf[off + 24] = 0;
  buf[off + 25] = flags;
  buf[off + 26] = 0;
  buf[off + 27] = 0;
  writeBoth16(buf, off + 28, 1);
  buf[off + 32] = idBytes.length;
  idBytes.copy(buf, off + 33);
  return len;
}

// ---------------------------------------------------------------------------
// Build Deterministic Directory & File Tree (12 dirs, 64 files, ~185 KiB data)
// ---------------------------------------------------------------------------

function buildTree() {
  const dirs = [];
  const files = [];

  function addDir(name, parentIdx) {
    const idx = dirs.length;
    dirs.push({
      idx,
      name,
      parentIdx,
      subdirs: [],
      files: [],
      lba: 0,
      size: 0,
      ptNum: 0,
    });
    if (parentIdx !== null) {
      dirs[parentIdx].subdirs.push(idx);
    }
    return idx;
  }

  function addFile(parentIdx, isoRawName, size, seed) {
    const idx = files.length;
    files.push({
      idx,
      parentIdx,
      isoRawName,
      data: makePayload(size, seed),
      lba: 0,
    });
    dirs[parentIdx].files.push(idx);
    return idx;
  }

  // 12 directories across 3 nesting levels
  const dRoot = addDir('', null);
  const dAssets = addDir('ASSETS', dRoot);
  const dShaders = addDir('SHADERS', dAssets);
  const dTextures = addDir('TEXTURES', dAssets);
  const dData = addDir('DATA', dRoot);
  const dMany = addDir('MANY', dData);
  const dDocs = addDir('DOCS', dRoot);
  const dSpecs = addDir('SPECS', dDocs);
  const dLogs = addDir('LOGS', dRoot);
  const dSrc = addDir('SRC', dRoot);
  const dCore = addDir('CORE', dSrc);
  const dUtils = addDir('UTILS', dSrc);

  // 20 files across root and 10 standard directories (~96 KiB content)
  addFile(dRoot, 'MAKEFILE.;1', 512, 0x1870001);
  addFile(dRoot, 'README.TXT;1', 1536, 0x1870002);

  addFile(dAssets, 'MANIFEST.JSN;1', 850, 0x1870003);
  addFile(dShaders, 'BLOOM.WGL;1', 5300, 0x1870004);
  addFile(dShaders, 'PBR.WGL;1', 8192, 0x1870005);
  addFile(dTextures, 'ALBEDO.BIN;1', 12288, 0x1870006); // 12 KiB
  addFile(dTextures, 'NORMAL.BIN;1', 10240, 0x1870007); // 10 KiB

  addFile(dDocs, 'GUIDE.MD;1', 4096, 0x1870008);
  addFile(dDocs, 'LICENSE.;1', 1024, 0x1870009);
  addFile(dSpecs, 'ECMA119.TXT;1', 12288, 0x187000a);   // 12 KiB
  addFile(dSpecs, 'JOLIET.TXT;1', 6144, 0x187000b);

  addFile(dLogs, 'BUILD.LOG;1', 3200, 0x187000c);
  addFile(dLogs, 'EMPTY.LOG;1', 0, 0x187000d);          // 0-byte empty file

  addFile(dSrc, 'CONFIG.TOM;1', 777, 0x187000e);
  addFile(dSrc, 'MAIN.BLD;1', 3500, 0x187000f);
  addFile(dCore, 'DIR.BLD;1', 9200, 0x1870010);
  addFile(dCore, 'VOLUME.BLD;1', 10500, 0x1870011);
  addFile(dCore, 'WRITER.BLD;1', 11400, 0x1870012);
  addFile(dUtils, 'ENDIAN.BLD;1', 2049, 0x1870013);     // 1 sector + 1 byte
  addFile(dUtils, 'UTF16.BLD;1', 4100, 0x1870014);

  // 44 files in /DATA/MANY so directory records cross 2,048B boundary into 2 sectors (4,096B)
  // Sizes carefully chosen so total file content is ~187 KiB and total ISO is ~286 KiB (~140 sectors).
  for (let i = 0; i < 44; i++) {
    const tag = String(i).padStart(3, '0');
    const name = i % 7 === 0 ? `ITEM_${tag}.;1` : `ITEM_${tag}.DAT;1`;
    let sz;
    if (i < 8) {
      // Multi-sector files (2 sectors each: 2,500..3,950B)
      sz = 2500 + i * 200;
    } else {
      // Single-sector files (1,200..2,048B)
      sz = 1200 + ((i * 197) % 849);
    }
    addFile(dMany, name, sz, 0x1871000 + i);
  }

  // Sort children deterministically by ISO identifier
  for (const d of dirs) {
    d.subdirs.sort((a, b) => (dirs[a].name < dirs[b].name ? -1 : dirs[a].name > dirs[b].name ? 1 : 0));
    d.files.sort((a, b) => (files[a].isoRawName < files[b].isoRawName ? -1 : files[a].isoRawName > files[b].isoRawName ? 1 : 0));
  }

  return { dirs, files };
}

function buildIsoImage() {
  const { dirs, files } = buildTree();

  // BFS order for ECMA-119 Path Tables
  const bfs = [0];
  for (let h = 0; h < bfs.length; h++) {
    for (const child of dirs[bfs[h]].subdirs) {
      bfs.push(child);
    }
  }
  for (let i = 0; i < bfs.length; i++) {
    dirs[bfs[i]].ptNum = i + 1;
  }

  // Compute Path Table size
  let ptSize = 0;
  for (const idx of bfs) {
    const idLen = idx === 0 ? 1 : Buffer.byteLength(dirs[idx].name, 'ascii');
    ptSize += 8 + idLen + (idLen & 1);
  }
  const ptSectors = divCeil(ptSize, SECTOR_SIZE);
  const ptLLba = 18;
  const ptMLba = ptLLba + ptSectors;
  let curLba = ptMLba + ptSectors;

  // Compute each directory's exact sector-packed byte size
  function packAdvance(pos, rlen) {
    const rem = SECTOR_SIZE - (pos % SECTOR_SIZE);
    return rlen > rem ? pos + rem + rlen : pos + rlen;
  }

  for (const idx of bfs) {
    const d = dirs[idx];
    let pos = 0;
    pos = packAdvance(pos, dirRecordLen(1)); // '.'
    pos = packAdvance(pos, dirRecordLen(1)); // '..'
    for (const sidx of d.subdirs) {
      pos = packAdvance(pos, dirRecordLen(Buffer.byteLength(dirs[sidx].name, 'ascii')));
    }
    for (const fidx of d.files) {
      pos = packAdvance(pos, dirRecordLen(Buffer.byteLength(files[fidx].isoRawName, 'ascii')));
    }
    const secs = divCeil(Math.max(1, pos), SECTOR_SIZE);
    d.lba = curLba;
    d.size = secs * SECTOR_SIZE;
    curLba += secs;
  }

  // Assign LBAs to files
  for (const f of files) {
    if (f.data.length === 0) {
      f.lba = 0;
    } else {
      f.lba = curLba;
      curLba += divCeil(f.data.length, SECTOR_SIZE);
    }
  }

  const totalSectors = curLba;
  const image = Buffer.alloc(totalSectors * SECTOR_SIZE, 0);

  // Sector 16: Primary Volume Descriptor
  const pvdOff = 16 * SECTOR_SIZE;
  image[pvdOff] = 1;
  image.write('CD001', pvdOff + 1, 'ascii');
  image[pvdOff + 6] = 1;
  image[pvdOff + 7] = 0;
  writeAsciiPadded(image, pvdOff + 8, 32, 'LINUX');
  writeAsciiPadded(image, pvdOff + 40, 32, 'BLOOD_ISO9660_BENCH');
  writeBoth32(image, pvdOff + 80, totalSectors);
  writeBoth16(image, pvdOff + 120, 1);
  writeBoth16(image, pvdOff + 124, 1);
  writeBoth16(image, pvdOff + 128, SECTOR_SIZE);
  writeBoth32(image, pvdOff + 132, ptSize);
  image.writeUInt32LE(ptLLba, pvdOff + 140);
  image.writeUInt32LE(0, pvdOff + 144);
  image.writeUInt32BE(ptMLba, pvdOff + 148);
  image.writeUInt32BE(0, pvdOff + 152);
  // Root Directory Record (34B at offset 156..190)
  writeDirRecord(image, pvdOff + 156, dirs[0].lba, dirs[0].size, 0x02, Buffer.from([0x00]));
  writeAsciiPadded(image, pvdOff + 190, 128, 'BLOOD_LIBS_187_SET');
  writeAsciiPadded(image, pvdOff + 318, 128, 'BLOOD_LIBS_BENCHMARK');
  writeAsciiPadded(image, pvdOff + 446, 128, 'GEN_FIXTURE_MJS');
  writeAsciiPadded(image, pvdOff + 574, 128, 'ISO9660_BENCHMARK_V1');
  writeAsciiPadded(image, pvdOff + 702, 37, '');
  writeAsciiPadded(image, pvdOff + 739, 37, '');
  writeAsciiPadded(image, pvdOff + 776, 37, 'BIBLIO.TXT');
  image.write('2026123112000000', pvdOff + 813, 'ascii');
  image[pvdOff + 829] = 0;
  image.write('2026123112000000', pvdOff + 830, 'ascii');
  image[pvdOff + 846] = 0;
  image.write('0000000000000000', pvdOff + 847, 'ascii');
  image[pvdOff + 863] = 0;
  image.write('0000000000000000', pvdOff + 864, 'ascii');
  image[pvdOff + 880] = 0;
  image[pvdOff + 881] = 1; // File structure version

  // Sector 17: Volume Descriptor Set Terminator
  const termOff = 17 * SECTOR_SIZE;
  image[termOff] = 255;
  image.write('CD001', termOff + 1, 'ascii');
  image[termOff + 6] = 1;

  // Path Table Type L (LE) & Type M (BE)
  for (const [baseLba, isBE] of [[ptLLba, false], [ptMLba, true]]) {
    let off = baseLba * SECTOR_SIZE;
    for (const idx of bfs) {
      const d = dirs[idx];
      const idBytes = idx === 0 ? Buffer.from([0x00]) : Buffer.from(d.name, 'ascii');
      const parentPt = d.parentIdx === null ? 1 : dirs[d.parentIdx].ptNum;
      image[off] = idBytes.length;
      image[off + 1] = 0;
      if (isBE) {
        image.writeUInt32BE(d.lba, off + 2);
        image.writeUInt16BE(parentPt, off + 6);
      } else {
        image.writeUInt32LE(d.lba, off + 2);
        image.writeUInt16LE(parentPt, off + 6);
      }
      idBytes.copy(image, off + 8);
      off += 8 + idBytes.length + (idBytes.length & 1);
    }
  }

  // Emit Directory Extents
  for (const idx of bfs) {
    const d = dirs[idx];
    const parent = d.parentIdx === null ? d : dirs[d.parentIdx];
    const baseOff = d.lba * SECTOR_SIZE;
    let rel = 0;

    function emitRec(lba, size, flags, idBytes) {
      const rlen = dirRecordLen(idBytes.length);
      const rem = SECTOR_SIZE - (rel % SECTOR_SIZE);
      if (rlen > rem) {
        rel += rem;
      }
      writeDirRecord(image, baseOff + rel, lba, size, flags, idBytes);
      rel += rlen;
    }

    emitRec(d.lba, d.size, 0x02, Buffer.from([0x00]));
    emitRec(parent.lba, parent.size, 0x02, Buffer.from([0x01]));
    for (const sidx of d.subdirs) {
      const sd = dirs[sidx];
      emitRec(sd.lba, sd.size, 0x02, Buffer.from(sd.name, 'ascii'));
    }
    for (const fidx of d.files) {
      const f = files[fidx];
      emitRec(f.lba, f.data.length, 0x00, Buffer.from(f.isoRawName, 'ascii'));
    }
  }

  // Emit File Data Sectors
  for (const f of files) {
    if (f.data.length > 0) {
      f.data.copy(image, f.lba * SECTOR_SIZE);
    }
  }

  return { image, dirs, files, totalSectors };
}

// ---------------------------------------------------------------------------
// Independent JS ISO 9660 Wire Oracle (Exact FNV-1a 64-bit Parity Formula)
// ---------------------------------------------------------------------------

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function foldLenBytes(h, buf) {
  return foldBytes(mix(h, buf.length), buf);
}

function normalizeFileId(rawBuf) {
  let s = rawBuf.toString('utf8');
  let version = 1;
  const semi = s.lastIndexOf(';');
  if (semi >= 0) {
    version = Number.parseInt(s.slice(semi + 1), 10);
    s = s.slice(0, semi);
  }
  if (s.endsWith('.')) {
    s = s.slice(0, -1);
  }
  return { id: Buffer.from(s, 'utf8'), version };
}

function oracleOneCall(buf) {
  if (buf.length < 17 * SECTOR_SIZE) return REJECTED;

  let pvdOff = -1;
  let lba = 16;
  while (true) {
    const off = lba * SECTOR_SIZE;
    if (off + SECTOR_SIZE > buf.length) return REJECTED;
    const magic = buf.subarray(off + 1, off + 6).toString('ascii');
    if (magic !== 'CD001' || buf[off + 6] !== 1) return REJECTED;
    const ty = buf[off];
    if (ty === 1) pvdOff = off;
    if (ty === 255) break;
    lba += 1;
  }
  if (pvdOff < 0) return REJECTED;

  const blockSize = buf.readUInt16LE(pvdOff + 128);
  if (blockSize !== 2048) return REJECTED;

  const trimEnd = (s, e) => Buffer.from(buf.subarray(s, e).toString('utf8').trimEnd(), 'utf8');
  let h = FNV_OFFSET;
  h = mix(h, blockSize);
  h = foldLenBytes(h, trimEnd(pvdOff + 190, pvdOff + 318));
  h = foldLenBytes(h, trimEnd(pvdOff + 318, pvdOff + 446));
  h = foldLenBytes(h, trimEnd(pvdOff + 446, pvdOff + 574));
  h = foldLenBytes(h, trimEnd(pvdOff + 574, pvdOff + 702));
  h = foldLenBytes(h, trimEnd(pvdOff + 776, pvdOff + 813));

  const rootLba = buf.readUInt32LE(pvdOff + 156 + 2);
  const rootLen = buf.readUInt32LE(pvdOff + 156 + 10);

  let subdirCount = 0n;
  let fileCount = 0n;
  let totalFileBytes = 0n;

  function walkDir(dirLba, dirLen, depth) {
    if (depth > 32) return false;
    const startOff = dirLba * SECTOR_SIZE;
    if (startOff + dirLen > buf.length) return false;
    let pos = 0;
    while (pos < dirLen) {
      const remSec = SECTOR_SIZE - (pos % SECTOR_SIZE);
      if (remSec < 34 || buf[startOff + pos] === 0) {
        pos += remSec;
        continue;
      }
      const rlen = buf[startOff + pos];
      if (rlen < 34 || rlen > remSec) return false;
      const extLba = buf.readUInt32LE(startOff + pos + 2);
      const extLen = buf.readUInt32LE(startOff + pos + 10);
      const flags = buf[startOff + pos + 25];
      const idLen = buf[startOff + pos + 32];
      const rawId = buf.subarray(startOff + pos + 33, startOff + pos + 33 + idLen);
      pos += rlen;

      const isDir = (flags & 0x02) !== 0;
      if (isDir) {
        let idBuf;
        let isDotOrDotDot = false;
        if (rawId.length === 1 && rawId[0] === 0x00) {
          idBuf = Buffer.from('.');
          isDotOrDotDot = true;
        } else if (rawId.length === 1 && rawId[0] === 0x01) {
          idBuf = Buffer.from('..');
          isDotOrDotDot = true;
        } else {
          idBuf = rawId;
        }
        h = mix(h, 1);
        h = mix(h, depth);
        h = foldLenBytes(h, idBuf);
        h = mix(h, extLen);
        h = mix(h, extLba);
        if (!isDotOrDotDot) {
          subdirCount += 1n;
          if (!walkDir(extLba, extLen, depth + 1)) return false;
        }
      } else {
        const { id, version } = normalizeFileId(rawId);
        h = mix(h, 2);
        h = mix(h, depth);
        h = foldLenBytes(h, id);
        h = mix(h, extLen);
        h = mix(h, extLba);
        h = mix(h, version);
        if (extLen > 0) {
          const fStart = extLba * SECTOR_SIZE;
          if (fStart + extLen > buf.length) return false;
          h = foldBytes(h, buf.subarray(fStart, fStart + extLen));
        }
        fileCount += 1n;
        totalFileBytes += BigInt(extLen);
      }
    }
    return true;
  }

  if (!walkDir(rootLba, rootLen, 0)) return REJECTED;
  if (fileCount === 0n) return REJECTED;

  h = mix(h, subdirCount);
  h = mix(h, fileCount);
  h = mix(h, totalFileBytes);
  return h === REJECTED ? (h ^ 1n) : h;
}

const { image, dirs, files, totalSectors } = buildIsoImage();
writeFileSync(OUT_PATH, image);

const sha256 = createHash('sha256').update(image).digest('hex');
const checksum = oracleOneCall(image);
const totalFilePayload = files.reduce((a, f) => a + f.data.length, 0);
const manyDir = dirs.find((d) => d.name === 'MANY');

console.log(JSON.stringify({
  out: OUT_PATH,
  bytes: image.length,
  kib: Number((image.length / 1024).toFixed(2)),
  sectors: totalSectors,
  directories: dirs.length,
  subdirs: dirs.length - 1,
  files: files.length,
  total_file_payload_bytes: totalFilePayload,
  total_file_payload_kib: Number((totalFilePayload / 1024).toFixed(2)),
  many_dir_bytes: manyDir.size,
  many_dir_sectors: manyDir.size / SECTOR_SIZE,
  sha256,
  oracle_checksum_hex: '0x' + checksum.toString(16).padStart(16, '0'),
  oracle_checksum_dec: checksum.toString(10),
}, null, 2));
