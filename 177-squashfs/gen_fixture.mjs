#!/usr/bin/env node
// Deterministic SquashFS v4.0 benchmark fixture generator & independent wire-level JS oracle.
// Generates `_bench/177-squashfs/fixture.bin` (~180–230 KiB) containing 2 real Linux SquashFS v4.0
// (`"hsqs"`) filesystem images framed as `(len: u32_be, image_bytes[len])`:
//   - Image 0: Gzip/Zlib-compressed (`block_size = 16384`), 66 files, 15 dirs, 8 symlinks,
//              block/char devices, FIFO, socket, multi-block files + tail fragments + sparse hole
//              + incompressible block fallback (~325 KiB uncompressed).
//   - Image 1: Uncompressed (`block_size = 8192`, `UNCOMPRESSED_INODES|DATA|FRAGS`), 44 files,
//              10 dirs, 6 symlinks, char device, FIFO, multi-block + tail fragments + sparse hole
//              (~118 KiB uncompressed).
// Zero Math.random(), zero wall-clock timestamps — 100% byte-identical across runs.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const __dir = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dir, 'fixture.bin');

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Parity Checksum Constants
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = (1n << 64n) - 1n;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// ---------------------------------------------------------------------------
// Deterministic PRNG (xorshift64*) & Realistic Payload Builders
// ---------------------------------------------------------------------------
function makeRng(seedBig) {
  let s = seedBig & MASK64;
  if (s === 0n) s = 0x9e3779b97f4a7c15n;
  return () => {
    s ^= (s >> 12n);
    s ^= ((s << 25n) & MASK64);
    s ^= (s >> 27n);
    return (s * 0x2545f4914f6cdd1dn) & MASK64;
  };
}

function makeTextConfig(title, lines, seed) {
  const rng = makeRng(BigInt(seed) + 0x101n);
  const keys = ['host', 'port', 'timeout_ms', 'retries', 'pool_size', 'log_level', 'mode', 'region', 'worker', 'cache_kb'];
  const vals = ['127.0.0.1', '8080', '2500', '3', '16', 'info', 'strict', 'us-east-1', 'fast', '4096'];
  const parts = [`# ${title}\n`];
  for (let i = 0; i < lines; i++) {
    const r = Number(rng() & 0xffffn);
    const k = keys[r % keys.length];
    const v = vals[(r >> 4) % vals.length];
    parts.push(`${k}_${i} = ${v} # seq=${(r * 7) & 1023}\n`);
  }
  return Buffer.from(parts.join(''), 'utf8');
}

function makeSourceFile(name, blocks, seed) {
  const rng = makeRng(BigInt(seed) + 0x202n);
  const parts = [`/* generated module: ${name} */\n`];
  for (let i = 0; i < blocks; i++) {
    const r = Number(rng() & 0xffffn);
    const fnName = `compute_stage_${i}_${r & 31}`;
    parts.push(
      `fn ${fnName}(acc: u64, x: u32) -> u64 {\n` +
      `    let mut v = acc ^ (${r}u64 + (x as u64));\n` +
      `    v = v.wrapping_mul(0x9e3779b97f4a7c15u64);\n` +
      `    v ^ (v >> ${(r % 19) + 5})\n` +
      `}\n`
    );
  }
  return Buffer.from(parts.join(''), 'utf8');
}

function makeStructuredBinary(len, seed) {
  const out = Buffer.allocUnsafe(len);
  const rng = makeRng(BigInt(seed) + 0x303n);
  // Mix realistic structured headers/records with moderate-entropy table payloads (~2.2x-3.5x zlib ratio)
  let pos = 0;
  let rec = 0;
  while (pos < len) {
    const r = rng();
    const kind = Number(r & 7n);
    const run = Math.min(len - pos, 32 + Number((r >> 8n) & 63n));
    if (kind < 3) {
      const base = Number((r >> 16n) & 0x3fn);
      for (let j = 0; j < run; j++) out[pos + j] = (base + (j & 7) * 3) & 0xff;
    } else if (kind < 6) {
      for (let j = 0; j < run; j++) out[pos + j] = ((rec * 7 + (j & 15) * 5 + seed) & 0x7f);
    } else {
      for (let j = 0; j < run; j++) {
        const w = rng();
        out[pos + j] = Number((w >> 16n) & 0x7fn) | ((j & 1) << 7);
      }
    }
    pos += run;
    rec++;
  }
  return out;
}

function makeHighEntropy(len, seed) {
  const out = Buffer.allocUnsafe(len);
  const rng = makeRng(BigInt(seed) + 0x404n);
  for (let i = 0; i < len; i++) {
    out[i] = Number((rng() >> 24n) & 0xffn);
  }
  return out;
}

// ---------------------------------------------------------------------------
// SquashFS v4.0 Canonical Image Builder
// ---------------------------------------------------------------------------
const SQUASHFS_MAGIC = 0x73717368;
const SUPERBLOCK_SIZE = 96;
const METADATA_MAX = 8192;
const META_UNCOMP = 0x8000;
const DATA_UNCOMP = 0x01000000;
const NO_FRAGMENT = 0xffffffff;
const NO_XATTR = 0xffffffff;
const NOT_SET = 0xffffffffffffffffn;

const FLAG_UNCOMPRESSED_INODES = 0x0001;
const FLAG_UNCOMPRESSED_DATA = 0x0002;
const FLAG_UNCOMPRESSED_FRAGS = 0x0008;
const FLAG_ALWAYS_FRAGS = 0x0020;
const FLAG_NO_XATTRS = 0x0200;

class MetadataWriter {
  constructor(compress) {
    this.compress = compress;
    this.diskOffset = 0;
    this.pending = [];
    this.pendingLen = 0;
    this.blocks = [];
  }
  currentPos() {
    return { start: this.diskOffset, offset: this.pendingLen };
  }
  write(buf) {
    this.pending.push(buf);
    this.pendingLen += buf.length;
    while (this.pendingLen >= METADATA_MAX) {
      this._flushOne();
    }
  }
  _flushOne() {
    const full = Buffer.concat(this.pending, this.pendingLen);
    const take = Math.min(full.length, METADATA_MAX);
    const chunk = full.subarray(0, take);
    const rest = full.subarray(take);
    this.pending = rest.length > 0 ? [rest] : [];
    this.pendingLen = rest.length;

    let payload = chunk;
    let hdr = take | META_UNCOMP;
    if (this.compress) {
      const comp = deflateSync(chunk, { level: 6 });
      if (comp.length < take && comp.length <= METADATA_MAX) {
        payload = comp;
        hdr = comp.length;
      }
    }
    const hbuf = Buffer.alloc(2);
    hbuf.writeUInt16LE(hdr, 0);
    this.blocks.push(hbuf, payload);
    this.diskOffset += 2 + payload.length;
  }
  finalize() {
    while (this.pendingLen > 0) this._flushOne();
    return Buffer.concat(this.blocks);
  }
}

class SquashfsBuilder {
  constructor({ blockSize, compress, modTime, rootPerms = 0o755, rootUid = 0, rootGid = 0 }) {
    this.blockSize = blockSize;
    this.blockLog = Math.log2(blockSize);
    if (!Number.isInteger(this.blockLog) || blockSize < 4096 || blockSize > 1048576) {
      throw new Error(`Invalid blockSize ${blockSize}`);
    }
    this.compress = compress;
    this.modTime = modTime;
    this.nodes = [{
      name: '',
      kind: 'dir',
      perms: rootPerms,
      uid: rootUid,
      gid: rootGid,
      mtime: modTime,
      children: [],
    }];
  }
  _findChild(dirIdx, name) {
    for (const cid of this.nodes[dirIdx].children) {
      if (this.nodes[cid].name === name) return cid;
    }
    return -1;
  }
  _insert(pathStr, nodeObj) {
    const parts = pathStr.split('/').filter((p) => p.length > 0);
    if (parts.length === 0) throw new Error('empty path');
    let cur = 0;
    for (let i = 0; i < parts.length - 1; i++) {
      const next = this._findChild(cur, parts[i]);
      if (next < 0 || this.nodes[next].kind !== 'dir') {
        throw new Error(`missing parent dir for ${pathStr}`);
      }
      cur = next;
    }
    const leaf = parts[parts.length - 1];
    if (this._findChild(cur, leaf) >= 0) throw new Error(`duplicate path ${pathStr}`);
    const idx = this.nodes.length;
    this.nodes.push({ name: leaf, ...nodeObj });
    this.nodes[cur].children.push(idx);
    return idx;
  }
  addDir(pathStr, { perms = 0o755, uid = 0, gid = 0, mtime = this.modTime } = {}) {
    this._insert(pathStr, { kind: 'dir', perms, uid, gid, mtime, children: [] });
  }
  addFile(pathStr, data, { perms = 0o644, uid = 0, gid = 0, mtime = this.modTime, forceExt = false } = {}) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    this._insert(pathStr, { kind: 'file', perms, uid, gid, mtime, data: buf, forceExt });
  }
  addSymlink(pathStr, target, { perms = 0o777, uid = 0, gid = 0, mtime = this.modTime } = {}) {
    this._insert(pathStr, { kind: 'symlink', perms, uid, gid, mtime, target: Buffer.from(target, 'utf8') });
  }
  addBlockDev(pathStr, devNum, { perms = 0o660, uid = 0, gid = 0, mtime = this.modTime } = {}) {
    this._insert(pathStr, { kind: 'blk', perms, uid, gid, mtime, devNum });
  }
  addCharDev(pathStr, devNum, { perms = 0o666, uid = 0, gid = 0, mtime = this.modTime } = {}) {
    this._insert(pathStr, { kind: 'chr', perms, uid, gid, mtime, devNum });
  }
  addFifo(pathStr, { perms = 0o640, uid = 0, gid = 0, mtime = this.modTime } = {}) {
    this._insert(pathStr, { kind: 'fifo', perms, uid, gid, mtime });
  }
  addSocket(pathStr, { perms = 0o755, uid = 0, gid = 0, mtime = this.modTime } = {}) {
    this._insert(pathStr, { kind: 'sock', perms, uid, gid, mtime });
  }

  build() {
    // 1. Collect ID table
    const ids = [];
    const idMap = new Map();
    const internId = (v) => {
      if (idMap.has(v)) return idMap.get(v);
      const idx = ids.length;
      ids.push(v);
      idMap.set(v, idx);
      return idx;
    };
    for (const n of this.nodes) {
      internId(n.uid);
      internId(n.gid);
    }

    // 2. Output chunks starting with 96B superblock placeholder
    const chunks = [Buffer.alloc(SUPERBLOCK_SIZE)];
    let curOff = SUPERBLOCK_SIZE;
    const emit = (buf) => {
      chunks.push(buf);
      curOff += buf.length;
    };

    // 3. Write data blocks & pack fragments (with tail fragments and sparse holes)
    let fragParts = [];
    let fragLen = 0;
    const fragTable = [];
    const flushFrag = () => {
      if (fragLen === 0) return;
      const raw = Buffer.concat(fragParts, fragLen);
      const start = curOff;
      let stored = raw;
      let sizeField = raw.length | DATA_UNCOMP;
      if (this.compress) {
        const comp = deflateSync(raw, { level: 6 });
        if (comp.length < raw.length) {
          stored = comp;
          sizeField = comp.length;
        }
      }
      emit(stored);
      fragTable.push({ start, sizeField, unused: 0 });
      fragParts = [];
      fragLen = 0;
    };

    const fileLayouts = new Array(this.nodes.length).fill(null);
    let totalUncompressedFileBytes = 0;

    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      if (n.kind !== 'file') continue;
      const data = n.data;
      totalUncompressedFileBytes += data.length;
      if (data.length === 0) {
        fileLayouts[i] = {
          blocksStart: curOff,
          fileSize: 0,
          sparse: 0,
          fragIndex: NO_FRAGMENT,
          blockOffset: 0,
          blockSizes: [],
        };
        continue;
      }
      const fullBlocks = Math.floor(data.length / this.blockSize);
      const tailLen = data.length % this.blockSize;
      const blocksStart = fullBlocks > 0 ? curOff : 0;
      const blockSizes = [];
      let sparse = 0;

      for (let b = 0; b < fullBlocks; b++) {
        const slice = data.subarray(b * this.blockSize, (b + 1) * this.blockSize);
        let allZero = true;
        for (let z = 0; z < slice.length; z++) {
          if (slice[z] !== 0) { allZero = false; break; }
        }
        if (allZero) {
          blockSizes.push(0);
          sparse += slice.length;
        } else {
          let stored = slice;
          let sizeField = slice.length | DATA_UNCOMP;
          if (this.compress) {
            const comp = deflateSync(slice, { level: 6 });
            if (comp.length < slice.length) {
              stored = comp;
              sizeField = comp.length;
            }
          }
          emit(stored);
          blockSizes.push(sizeField);
        }
      }

      let fragIndex = NO_FRAGMENT;
      let blockOffset = 0;
      if (tailLen > 0) {
        const tail = data.subarray(fullBlocks * this.blockSize);
        if (fragLen + tail.length > this.blockSize) {
          flushFrag();
        }
        fragIndex = fragTable.length;
        blockOffset = fragLen;
        fragParts.push(tail);
        fragLen += tail.length;
      }
      fileLayouts[i] = {
        blocksStart,
        fileSize: data.length,
        sparse,
        fragIndex,
        blockOffset,
        blockSizes,
      };
    }
    flushFrag();

    // 4. Write Inode & Directory tables bottom-up (entries strictly sorted by ASCII byte order)
    const inodeMw = new MetadataWriter(this.compress);
    const dirMw = new MetadataWriter(this.compress);

    const makeHeader = (typeCode, n, inodeNumber) => {
      const h = Buffer.alloc(16);
      h.writeUInt16LE(typeCode, 0);
      h.writeUInt16LE(n.perms, 2);
      h.writeUInt16LE(idMap.get(n.uid), 4);
      h.writeUInt16LE(idMap.get(n.gid), 6);
      h.writeUInt32LE(n.mtime, 8);
      h.writeUInt32LE(inodeNumber, 12);
      return h;
    };

    const writeSubtree = (nodeIdx, parentInode) => {
      const n = this.nodes[nodeIdx];
      const inodeNumber = nodeIdx + 1;

      if (n.kind === 'dir') {
        const sortedKids = [...n.children].sort((a, b) =>
          Buffer.compare(Buffer.from(this.nodes[a].name, 'utf8'), Buffer.from(this.nodes[b].name, 'utf8'))
        );
        const written = [];
        let subdirs = 0;
        for (const cid of sortedKids) {
          const ref = writeSubtree(cid, inodeNumber);
          if (ref.baseType === 1) subdirs++;
          written.push(ref);
        }

        const dirPos = dirMw.currentPos();
        let dirSize = 3;
        let wi = 0;
        while (wi < written.length) {
          const startBlk = written[wi].start;
          let minIno = written[wi].inodeNumber;
          let maxIno = written[wi].inodeNumber;
          let end = wi + 1;
          while (end < written.length && (end - wi) < 256) {
            const nxt = written[end];
            if (nxt.start !== startBlk) break;
            const cmin = Math.min(minIno, nxt.inodeNumber);
            const cmax = Math.max(maxIno, nxt.inodeNumber);
            if (cmax - cmin > 32767) break;
            minIno = cmin;
            maxIno = cmax;
            end++;
          }
          const runParts = [];
          const dh = Buffer.alloc(12);
          dh.writeUInt32LE(end - wi - 1, 0);
          dh.writeUInt32LE(startBlk, 4);
          dh.writeUInt32LE(minIno, 8);
          runParts.push(dh);
          for (let k = wi; k < end; k++) {
            const ch = written[k];
            const nb = Buffer.from(this.nodes[ch.nodeIdx].name, 'utf8');
            const eh = Buffer.alloc(8);
            eh.writeUInt16LE(ch.offset, 0);
            eh.writeInt16LE(ch.inodeNumber - minIno, 2);
            eh.writeUInt16LE(ch.baseType, 4);
            eh.writeUInt16LE(nb.length - 1, 6);
            runParts.push(eh, nb);
          }
          const runBuf = Buffer.concat(runParts);
          dirSize += runBuf.length;
          dirMw.write(runBuf);
          wi = end;
        }

        const myPos = inodeMw.currentPos();
        if (dirSize > 65535) {
          const body = Buffer.alloc(24);
          body.writeUInt32LE(2 + subdirs, 0);
          body.writeUInt32LE(dirSize, 4);
          body.writeUInt32LE(dirPos.start, 8);
          body.writeUInt32LE(parentInode, 12);
          body.writeUInt16LE(0, 16);
          body.writeUInt16LE(dirPos.offset, 18);
          body.writeUInt32LE(NO_XATTR, 20);
          inodeMw.write(Buffer.concat([makeHeader(8, n, inodeNumber), body]));
        } else {
          const body = Buffer.alloc(16);
          body.writeUInt32LE(dirPos.start, 0);
          body.writeUInt32LE(2 + subdirs, 4);
          body.writeUInt16LE(dirSize, 8);
          body.writeUInt16LE(dirPos.offset, 10);
          body.writeUInt32LE(parentInode, 12);
          inodeMw.write(Buffer.concat([makeHeader(1, n, inodeNumber), body]));
        }
        return { start: myPos.start, offset: myPos.offset, inodeNumber, baseType: 1, nodeIdx };
      }

      const myPos = inodeMw.currentPos();
      if (n.kind === 'file') {
        const lay = fileLayouts[nodeIdx];
        const useExt = n.forceExt || lay.sparse > 0 || lay.fileSize > 0xffffffff || lay.blocksStart > 0xffffffff;
        const bsBuf = Buffer.alloc(lay.blockSizes.length * 4);
        for (let b = 0; b < lay.blockSizes.length; b++) {
          bsBuf.writeUInt32LE(lay.blockSizes[b], b * 4);
        }
        if (useExt) {
          const body = Buffer.alloc(40);
          body.writeBigUInt64LE(BigInt(lay.blocksStart), 0);
          body.writeBigUInt64LE(BigInt(lay.fileSize), 8);
          const sp = lay.fileSize > 0 && lay.sparse >= lay.fileSize ? lay.fileSize - 1 : lay.sparse;
          body.writeBigUInt64LE(BigInt(sp), 16);
          body.writeUInt32LE(1, 24);
          body.writeUInt32LE(lay.fragIndex, 28);
          body.writeUInt32LE(lay.blockOffset, 32);
          body.writeUInt32LE(NO_XATTR, 36);
          inodeMw.write(Buffer.concat([makeHeader(9, n, inodeNumber), body, bsBuf]));
        } else {
          const body = Buffer.alloc(16);
          body.writeUInt32LE(lay.blocksStart, 0);
          body.writeUInt32LE(lay.fragIndex, 4);
          body.writeUInt32LE(lay.blockOffset, 8);
          body.writeUInt32LE(lay.fileSize, 12);
          inodeMw.write(Buffer.concat([makeHeader(2, n, inodeNumber), body, bsBuf]));
        }
        return { start: myPos.start, offset: myPos.offset, inodeNumber, baseType: 2, nodeIdx };
      }

      if (n.kind === 'symlink') {
        const body = Buffer.alloc(8);
        body.writeUInt32LE(1, 0);
        body.writeUInt32LE(n.target.length, 4);
        inodeMw.write(Buffer.concat([makeHeader(3, n, inodeNumber), body, n.target]));
        return { start: myPos.start, offset: myPos.offset, inodeNumber, baseType: 3, nodeIdx };
      }
      if (n.kind === 'blk' || n.kind === 'chr') {
        const typeCode = n.kind === 'blk' ? 4 : 5;
        const body = Buffer.alloc(8);
        body.writeUInt32LE(1, 0);
        body.writeUInt32LE(n.devNum, 4);
        inodeMw.write(Buffer.concat([makeHeader(typeCode, n, inodeNumber), body]));
        return { start: myPos.start, offset: myPos.offset, inodeNumber, baseType: typeCode, nodeIdx };
      }
      const ipcCode = n.kind === 'fifo' ? 6 : 7;
      const body = Buffer.alloc(4);
      body.writeUInt32LE(1, 0);
      inodeMw.write(Buffer.concat([makeHeader(ipcCode, n, inodeNumber), body]));
      return { start: myPos.start, offset: myPos.offset, inodeNumber, baseType: ipcCode, nodeIdx };
    };

    const rootRef = writeSubtree(0, 1);
    const inodeTableStart = curOff;
    emit(inodeMw.finalize());

    const dirTableStart = curOff;
    emit(dirMw.finalize());

    const writeLookup = (rawBuf, elemSize) => {
      const ptrs = [];
      const maxPerBlock = Math.floor(METADATA_MAX / elemSize) * elemSize;
      for (let off = 0; off < rawBuf.length; off += maxPerBlock) {
        const slice = rawBuf.subarray(off, Math.min(rawBuf.length, off + maxPerBlock));
        ptrs.push(curOff);
        const h = Buffer.alloc(2);
        h.writeUInt16LE(slice.length | META_UNCOMP, 0);
        emit(h);
        emit(slice);
      }
      const tableStart = curOff;
      const pbuf = Buffer.alloc(ptrs.length * 8);
      for (let i = 0; i < ptrs.length; i++) pbuf.writeBigUInt64LE(BigInt(ptrs[i]), i * 8);
      emit(pbuf);
      return tableStart;
    };

    let fragTableStart = NOT_SET;
    if (fragTable.length > 0) {
      const fraw = Buffer.alloc(fragTable.length * 16);
      for (let i = 0; i < fragTable.length; i++) {
        fraw.writeBigUInt64LE(BigInt(fragTable[i].start), i * 16);
        fraw.writeUInt32LE(fragTable[i].sizeField, i * 16 + 8);
        fraw.writeUInt32LE(fragTable[i].unused, i * 16 + 12);
      }
      fragTableStart = BigInt(writeLookup(fraw, 16));
    }

    const idRaw = Buffer.alloc(ids.length * 4);
    for (let i = 0; i < ids.length; i++) idRaw.writeUInt32LE(ids[i], i * 4);
    const idTableStart = BigInt(writeLookup(idRaw, 4));

    const bytesUsed = curOff;
    const rem = bytesUsed % 4096;
    if (rem !== 0) {
      emit(Buffer.alloc(4096 - rem));
    }

    let flags = FLAG_ALWAYS_FRAGS | FLAG_NO_XATTRS;
    if (!this.compress) {
      flags |= FLAG_UNCOMPRESSED_INODES | FLAG_UNCOMPRESSED_DATA | FLAG_UNCOMPRESSED_FRAGS;
    }

    const sb = chunks[0];
    sb.writeUInt32LE(SQUASHFS_MAGIC, 0);
    sb.writeUInt32LE(this.nodes.length, 4);
    sb.writeUInt32LE(this.modTime, 8);
    sb.writeUInt32LE(this.blockSize, 12);
    sb.writeUInt32LE(fragTable.length, 16);
    sb.writeUInt16LE(1, 20); // Compressor::Gzip = 1 (standard for both gzip and mksquashfs -noI -noD -noF)
    sb.writeUInt16LE(this.blockLog, 22);
    sb.writeUInt16LE(flags, 24);
    sb.writeUInt16LE(ids.length, 26);
    sb.writeUInt16LE(4, 28);
    sb.writeUInt16LE(0, 30);
    sb.writeBigUInt64LE((BigInt(rootRef.start) << 16n) | BigInt(rootRef.offset), 32);
    sb.writeBigUInt64LE(BigInt(bytesUsed), 40);
    sb.writeBigUInt64LE(idTableStart, 48);
    sb.writeBigUInt64LE(NOT_SET, 56);
    sb.writeBigUInt64LE(BigInt(inodeTableStart), 64);
    sb.writeBigUInt64LE(BigInt(dirTableStart), 72);
    sb.writeBigUInt64LE(fragTableStart, 80);
    sb.writeBigUInt64LE(NOT_SET, 88);

    const image = Buffer.concat(chunks);
    return {
      image,
      stats: {
        nodes: this.nodes.length,
        files: this.nodes.filter((x) => x.kind === 'file').length,
        dirs: this.nodes.filter((x) => x.kind === 'dir').length,
        symlinks: this.nodes.filter((x) => x.kind === 'symlink').length,
        specials: this.nodes.filter((x) => !['dir', 'file', 'symlink'].includes(x.kind)).length,
        frags: fragTable.length,
        ids: ids.length,
        uncompressedFileBytes: totalUncompressedFileBytes,
        imageBytes: image.length,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Build Image 0 (Gzip-Compressed, 66 files, 15 dirs, 8 symlinks, 4 specials)
// ---------------------------------------------------------------------------
function buildImage0Gzip() {
  const b = new SquashfsBuilder({
    blockSize: 16384,
    compress: true,
    modTime: 1735600000,
    rootPerms: 0o755,
    rootUid: 0,
    rootGid: 0,
  });

  const dirs = [
    ['dev', 0o755, 0, 0],
    ['etc', 0o755, 0, 0],
    ['etc/conf.d', 0o755, 0, 0],
    ['etc/init.d', 0o755, 0, 0],
    ['opt', 0o755, 0, 0],
    ['opt/app', 0o750, 1000, 1000],
    ['opt/app/assets', 0o750, 1000, 1000],
    ['run', 0o755, 0, 0],
    ['usr', 0o755, 0, 0],
    ['usr/bin', 0o755, 0, 0],
    ['usr/lib', 0o755, 0, 0],
    ['usr/share', 0o755, 0, 0],
    ['usr/share/doc', 0o755, 0, 0],
    ['var', 0o755, 0, 0],
    ['var/log', 0o750, 0, 33],
  ];
  for (let i = 0; i < dirs.length; i++) {
    const [p, perms, uid, gid] = dirs[i];
    b.addDir(p, { perms, uid, gid, mtime: 1735600010 + i });
  }

  // Empty files (2)
  b.addFile('etc/keep', Buffer.alloc(0), { perms: 0o644, uid: 0, gid: 0, mtime: 1735600100 });
  b.addFile('var/log/empty.log', Buffer.alloc(0), { perms: 0o640, uid: 0, gid: 33, mtime: 1735600101 });

  // Small config files in /etc/conf.d (18 files -> shared compressed fragment blocks)
  for (let i = 0; i < 18; i++) {
    const num = String(i).padStart(2, '0');
    const txt = makeTextConfig(`service-${num}`, 12 + (i % 9) * 4, 1000 + i);
    b.addFile(`etc/conf.d/svc_${num}.conf`, txt, {
      perms: 0o644,
      uid: 0,
      gid: i % 2 === 0 ? 0 : 100,
      mtime: 1735600200 + i,
    });
  }

  // Init scripts in /etc/init.d (12 files)
  for (let i = 0; i < 12; i++) {
    const num = String(i).padStart(2, '0');
    const script = makeTextConfig(`init-${num}`, 18 + (i % 6) * 5, 2000 + i);
    b.addFile(`etc/init.d/rc_${num}.sh`, script, {
      perms: 0o755,
      uid: 0,
      gid: 0,
      mtime: 1735600300 + i,
    });
  }

  // Source & doc files in /usr/share/doc (16 files)
  for (let i = 0; i < 16; i++) {
    const num = String(i).padStart(2, '0');
    const src = makeSourceFile(`doc_mod_${num}`, 8 + (i % 5) * 4, 3000 + i);
    b.addFile(`usr/share/doc/mod_${num}.rs`, src, {
      perms: 0o644,
      uid: 1000,
      gid: 1000,
      mtime: 1735600400 + i,
    });
  }

  // Binary assets in /opt/app/assets (10 files, 1.5 KiB..5 KiB)
  for (let i = 0; i < 10; i++) {
    const num = String(i).padStart(2, '0');
    const bin = makeStructuredBinary(1500 + i * 380, 4000 + i);
    b.addFile(`opt/app/assets/tile_${num}.bin`, bin, {
      perms: 0o640,
      uid: 1000,
      gid: 1000,
      mtime: 1735600500 + i,
    });
  }

  // Exact block multiples (2 files: 16 KiB and 32 KiB)
  b.addFile('usr/lib/libcore.so.1', makeStructuredBinary(16384, 5001), {
    perms: 0o755, uid: 0, gid: 0, mtime: 1735600601,
  });
  b.addFile('usr/lib/libnet.so.2', makeStructuredBinary(32768, 5002), {
    perms: 0o755, uid: 0, gid: 0, mtime: 1735600602,
  });

  // Multi-block files with tail fragments (4 files: 19.5 KiB, 35.1 KiB, 49.9 KiB, 22.3 KiB)
  b.addFile('usr/bin/server', makeSourceFile('server_main', 95, 6001).subarray(0, 19513), {
    perms: 0o755, uid: 0, gid: 0, mtime: 1735600701,
  });
  b.addFile('usr/bin/worker', makeStructuredBinary(35123, 6002), {
    perms: 0o755, uid: 0, gid: 0, mtime: 1735600702,
  });
  b.addFile('opt/app/bundle.dat', makeStructuredBinary(51111, 6003), {
    perms: 0o644, uid: 1000, gid: 1000, mtime: 1735600703,
  });
  b.addFile('var/log/audit.log', makeTextConfig('audit', 420, 6004), {
    perms: 0o640, uid: 0, gid: 33, mtime: 1735600704,
  });

  // Sparse multi-block file with a 16 KiB zero hole in the middle + tail fragment (ExtendedFile!)
  const sparseBuf = Buffer.concat([
    makeStructuredBinary(16384, 7001),
    Buffer.alloc(16384), // hole!
    makeStructuredBinary(16384, 7002),
    makeStructuredBinary(1777, 7003), // tail fragment!
  ]);
  b.addFile('opt/app/sparse_state.img', sparseBuf, {
    perms: 0o600, uid: 1000, gid: 1000, mtime: 1735600800,
  });

  // High-entropy incompressible file (forces per-block DATA_UNCOMPRESSED_BIT fallback)
  b.addFile('etc/seed.key', makeHighEntropy(4096, 8001), {
    perms: 0o600, uid: 0, gid: 0, mtime: 1735600801,
  });

  // 8 Symlinks
  const symlinks = [
    ['usr/bin/app-srv', 'server'],
    ['usr/bin/app-wrk', 'worker'],
    ['usr/lib/libcore.so', 'libcore.so.1'],
    ['usr/lib/libnet.so', 'libnet.so.2'],
    ['etc/default.conf', 'conf.d/svc_00.conf'],
    ['opt/app/current', '/opt/app/bundle.dat'],
    ['var/log/latest', 'audit.log'],
    ['usr/share/doc/index', 'mod_00.rs'],
  ];
  for (let i = 0; i < symlinks.length; i++) {
    b.addSymlink(symlinks[i][0], symlinks[i][1], { uid: 0, gid: 0, mtime: 1735600900 + i });
  }

  // 4 Special nodes
  b.addBlockDev('dev/vda', 0xfe00, { perms: 0o660, uid: 0, gid: 6, mtime: 1735600950 });
  b.addCharDev('dev/null', 0x0103, { perms: 0o666, uid: 0, gid: 0, mtime: 1735600951 });
  b.addFifo('run/ctl.fifo', { perms: 0o640, uid: 1001, gid: 100, mtime: 1735600952 });
  b.addSocket('run/ctl.sock', { perms: 0o755, uid: 0, gid: 65534, mtime: 1735600953 });

  return b.build();
}

// ---------------------------------------------------------------------------
// Build Image 1 (Uncompressed, 44 files, 10 dirs, 6 symlinks, 2 specials)
// ---------------------------------------------------------------------------
function buildImage1Uncompressed() {
  const b = new SquashfsBuilder({
    blockSize: 8192,
    compress: false,
    modTime: 1735700000,
    rootPerms: 0o755,
    rootUid: 0,
    rootGid: 0,
  });

  const dirs = [
    ['bin', 0o755, 0, 0],
    ['cfg', 0o755, 0, 0],
    ['data', 0o755, 1000, 1000],
    ['data/chunks', 0o755, 1000, 1000],
    ['data/tables', 0o755, 1000, 1000],
    ['dev', 0o755, 0, 0],
    ['lib', 0o755, 0, 0],
    ['meta', 0o755, 0, 0],
    ['srv', 0o755, 2000, 2000],
    ['srv/static', 0o755, 2000, 2000],
  ];
  for (let i = 0; i < dirs.length; i++) {
    const [p, perms, uid, gid] = dirs[i];
    b.addDir(p, { perms, uid, gid, mtime: 1735700010 + i });
  }

  // Empty file (1)
  b.addFile('meta/sentinel', Buffer.alloc(0), { perms: 0o644, uid: 0, gid: 0, mtime: 1735700100 });

  // Config files (12)
  for (let i = 0; i < 12; i++) {
    const num = String(i).padStart(2, '0');
    b.addFile(`cfg/node_${num}.ini`, makeTextConfig(`u-node-${num}`, 8 + (i % 5) * 3, 9000 + i), {
      perms: 0o644, uid: 0, gid: 0, mtime: 1735700200 + i,
    });
  }

  // Small chunk payloads (15)
  for (let i = 0; i < 15; i++) {
    const num = String(i).padStart(2, '0');
    b.addFile(`data/chunks/c_${num}.raw`, makeStructuredBinary(1050 + i * 240, 9100 + i), {
      perms: 0o644, uid: 1000, gid: 1000, mtime: 1735700300 + i,
    });
  }

  // Table files (8)
  for (let i = 0; i < 8; i++) {
    const num = String(i).padStart(2, '0');
    b.addFile(`data/tables/t_${num}.tbl`, makeStructuredBinary(1536 + i * 320, 9200 + i), {
      perms: 0o640, uid: 1000, gid: 1000, mtime: 1735700400 + i,
    });
  }

  // Static web assets (4)
  for (let i = 0; i < 4; i++) {
    b.addFile(`srv/static/page_${i}.html`, makeTextConfig(`html-${i}`, 32 + i * 10, 9300 + i), {
      perms: 0o644, uid: 2000, gid: 2000, mtime: 1735700500 + i,
    });
  }

  // Exact block multiple (1: 8 KiB)
  b.addFile('lib/runtime.bin', makeStructuredBinary(8192, 9401), {
    perms: 0o755, uid: 0, gid: 0, mtime: 1735700600,
  });

  // Multi-block + tail fragments (2: 13.5 KiB and 21.3 KiB)
  b.addFile('bin/cli', makeStructuredBinary(13888, 9402), {
    perms: 0o755, uid: 0, gid: 0, mtime: 1735700601,
  });
  b.addFile('meta/catalog.idx', makeStructuredBinary(21831, 9403), {
    perms: 0o644, uid: 0, gid: 0, mtime: 1735700602,
  });

  // Sparse multi-block file (8 KiB data + 8 KiB zero hole + 555B tail = 16939B, only 8.5 KiB on disk!)
  const sparseU = Buffer.concat([
    makeStructuredBinary(8192, 9501),
    Buffer.alloc(8192),
    makeStructuredBinary(555, 9502),
  ]);
  b.addFile('data/sparse.vol', sparseU, {
    perms: 0o640, uid: 1000, gid: 1000, mtime: 1735700700,
  });

  // 6 Symlinks
  const syms = [
    ['bin/tool', 'cli'],
    ['cfg/active.ini', 'node_00.ini'],
    ['data/latest.tbl', 'tables/t_00.tbl'],
    ['lib/rt.bin', 'runtime.bin'],
    ['meta/root', '/srv/static/page_0.html'],
    ['srv/index.html', 'static/page_0.html'],
  ];
  for (let i = 0; i < syms.length; i++) {
    b.addSymlink(syms[i][0], syms[i][1], { uid: 0, gid: 0, mtime: 1735700800 + i });
  }

  // 2 Special nodes
  b.addCharDev('dev/zero', 0x0105, { perms: 0o666, uid: 0, gid: 0, mtime: 1735700900 });
  b.addFifo('meta/events.pipe', { perms: 0o640, uid: 65534, gid: 65534, mtime: 1735700901 });

  return b.build();
}

// ---------------------------------------------------------------------------
// Independent Wire-Level SquashFS v4.0 Parser Oracle (Zero Shared State!)
// ---------------------------------------------------------------------------
function oracleReadMetaBlock(img, off, comp) {
  const rawHdr = img.readUInt16LE(off);
  const uncomp = (rawHdr & META_UNCOMP) !== 0;
  const len = rawHdr & 0x7fff;
  const payload = img.subarray(off + 2, off + 2 + len);
  const out = uncomp || comp === 0 ? payload : inflateSync(payload);
  return { nextOff: off + 2 + len, bytes: out };
}

function oracleUnpackMetaTable(img, start, end, comp) {
  const map = new Map();
  const parts = [];
  let memLen = 0;
  let pos = start;
  while (pos < end) {
    map.set(pos - start, memLen);
    const blk = oracleReadMetaBlock(img, pos, comp);
    parts.push(blk.bytes);
    memLen += blk.bytes.length;
    pos = blk.nextOff;
  }
  return { map, bytes: Buffer.concat(parts, memLen) };
}

function oracleReadLookup(img, tableStart, totalBytes, comp) {
  const nBlocks = Math.ceil(totalBytes / METADATA_MAX);
  const parts = [];
  let firstPtr = -1;
  for (let i = 0; i < nBlocks; i++) {
    const ptr = Number(img.readBigUInt64LE(tableStart + i * 8));
    if (i === 0) firstPtr = ptr;
    const blk = oracleReadMetaBlock(img, ptr, comp);
    parts.push(blk.bytes);
  }
  return { firstPtr, bytes: Buffer.concat(parts).subarray(0, totalBytes) };
}

function oracleParseInode(bytes, off, blockSize, blockLog) {
  const type = bytes.readUInt16LE(off);
  const perms = bytes.readUInt16LE(off + 2);
  const uidIdx = bytes.readUInt16LE(off + 4);
  const gidIdx = bytes.readUInt16LE(off + 6);
  const mtime = bytes.readUInt32LE(off + 8);
  const inoNum = bytes.readUInt32LE(off + 12);
  let p = off + 16;
  const header = { type, perms, uidIdx, gidIdx, mtime, inoNum };

  const bcount = (fragIdx, fsize) =>
    fragIdx === NO_FRAGMENT ? Math.floor((fsize + blockSize - 1) / blockSize) : Math.floor(fsize / blockSize);

  if (type === 1) {
    return {
      header,
      dir: {
        blockIndex: bytes.readUInt32LE(p),
        linkCount: bytes.readUInt32LE(p + 4),
        fileSize: bytes.readUInt16LE(p + 8),
        blockOffset: bytes.readUInt16LE(p + 10),
      },
    };
  }
  if (type === 8) {
    return {
      header,
      dir: {
        linkCount: bytes.readUInt32LE(p),
        fileSize: bytes.readUInt32LE(p + 4),
        blockIndex: bytes.readUInt32LE(p + 8),
        blockOffset: bytes.readUInt16LE(p + 18),
      },
    };
  }
  if (type === 2) {
    const blocksStart = bytes.readUInt32LE(p);
    const fragIndex = bytes.readUInt32LE(p + 4);
    const blockOffset = bytes.readUInt32LE(p + 8);
    const fileSize = bytes.readUInt32LE(p + 12);
    p += 16;
    const cnt = bcount(fragIndex, fileSize);
    const blockSizes = [];
    for (let i = 0; i < cnt; i++) blockSizes.push(bytes.readUInt32LE(p + i * 4));
    return { header, file: { blocksStart, fragIndex, blockOffset, fileSize, blockSizes } };
  }
  if (type === 9) {
    const blocksStart = Number(bytes.readBigUInt64LE(p));
    const fileSize = Number(bytes.readBigUInt64LE(p + 8));
    const fragIndex = bytes.readUInt32LE(p + 28);
    const blockOffset = bytes.readUInt32LE(p + 32);
    p += 40;
    const cnt = bcount(fragIndex, fileSize);
    const blockSizes = [];
    for (let i = 0; i < cnt; i++) blockSizes.push(bytes.readUInt32LE(p + i * 4));
    return { header, file: { blocksStart, fragIndex, blockOffset, fileSize, blockSizes } };
  }
  if (type === 3 || type === 10) {
    const tlen = bytes.readUInt32LE(p + 4);
    const target = bytes.subarray(p + 8, p + 8 + tlen);
    return { header, symlink: target };
  }
  if (type === 4 || type === 5 || type === 11 || type === 12) {
    return { header, devNum: bytes.readUInt32LE(p + 4) };
  }
  return { header };
}

function oracleFoldImage(h, img) {
  if (img.readUInt32LE(0) !== SQUASHFS_MAGIC) throw new Error('bad magic');
  const inodeCount = img.readUInt32LE(4);
  const modTime = img.readUInt32LE(8);
  const blockSize = img.readUInt32LE(12);
  const fragCount = img.readUInt32LE(16);
  const comp = img.readUInt16LE(20);
  const blockLog = img.readUInt16LE(22);
  const idCount = img.readUInt16LE(26);
  const rootRef = img.readBigUInt64LE(32);
  const idTableStart = Number(img.readBigUInt64LE(48));
  const inodeTableStart = Number(img.readBigUInt64LE(64));
  const dirTableStart = Number(img.readBigUInt64LE(72));
  const fragTableStart = img.readBigUInt64LE(80);

  const frags = [];
  let fragFirstPtr = -1;
  if (fragCount > 0 && fragTableStart !== NOT_SET) {
    const fl = oracleReadLookup(img, Number(fragTableStart), fragCount * 16, comp);
    fragFirstPtr = fl.firstPtr;
    for (let i = 0; i < fragCount; i++) {
      frags.push({
        start: Number(fl.bytes.readBigUInt64LE(i * 16)),
        sizeRaw: fl.bytes.readUInt32LE(i * 16 + 8),
      });
    }
  }
  const idl = oracleReadLookup(img, idTableStart, idCount * 4, comp);
  const ids = [];
  for (let i = 0; i < idCount; i++) ids.push(idl.bytes.readUInt32LE(i * 4));

  const dirEnd = fragFirstPtr >= 0 ? fragFirstPtr : idl.firstPtr;
  const inodeTbl = oracleUnpackMetaTable(img, inodeTableStart, dirTableStart, comp);
  const dirTbl = oracleUnpackMetaTable(img, dirTableStart, dirEnd, comp);

  const fragCache = new Map();
  const readFileBytes = (f) => {
    const outParts = [];
    let pos = f.blocksStart;
    let rem = f.fileSize;
    for (const ds of f.blockSizes) {
      const sz = ds & 0x00ffffff;
      const uncomp = (ds & DATA_UNCOMP) !== 0;
      const want = Math.min(rem, blockSize);
      if (sz === 0) {
        outParts.push(Buffer.alloc(want));
      } else {
        const raw = img.subarray(pos, pos + sz);
        pos += sz;
        outParts.push(uncomp || comp === 0 ? raw : inflateSync(raw));
      }
      rem -= want;
    }
    if (f.fragIndex !== NO_FRAGMENT && rem > 0) {
      let fbuf = fragCache.get(f.fragIndex);
      if (!fbuf) {
        const fe = frags[f.fragIndex];
        const sz = fe.sizeRaw & 0x00ffffff;
        const uncomp = (fe.sizeRaw & DATA_UNCOMP) !== 0;
        const raw = img.subarray(fe.start, fe.start + sz);
        fbuf = uncomp || comp === 0 ? raw : inflateSync(raw);
        fragCache.set(f.fragIndex, fbuf);
      }
      outParts.push(fbuf.subarray(f.blockOffset, f.blockOffset + rem));
    }
    return Buffer.concat(outParts, f.fileSize);
  };

  h = mix(h, blockSize);
  h = mix(h, blockLog);
  h = mix(h, modTime);
  h = mix(h, idCount);
  for (const id of ids) h = mix(h, id);
  h = mix(h, fragCount);

  let nodeCount = 0;
  const foldNode = (pathStr, ino) => {
    const pb = Buffer.from(pathStr, 'utf8');
    h = mix(h, pb.length);
    h = foldBytes(h, pb);
    h = mix(h, ino.header.perms);
    h = mix(h, ids[ino.header.uidIdx]);
    h = mix(h, ids[ino.header.gidIdx]);
    h = mix(h, ino.header.mtime);
    const t = ino.header.type;
    if (t === 1 || t === 8) {
      h = mix(h, 1);
    } else if (t === 2 || t === 9) {
      h = mix(h, 2);
      const data = readFileBytes(ino.file);
      h = mix(h, data.length);
      h = foldBytes(h, data);
    } else if (t === 3 || t === 10) {
      h = mix(h, 3);
      h = mix(h, ino.symlink.length);
      h = foldBytes(h, ino.symlink);
    } else if (t === 4 || t === 11) {
      h = mix(h, 4);
      h = mix(h, ino.devNum);
    } else if (t === 5 || t === 12) {
      h = mix(h, 5);
      h = mix(h, ino.devNum);
    } else if (t === 6 || t === 13) {
      h = mix(h, 6);
    } else if (t === 7 || t === 14) {
      h = mix(h, 7);
    } else {
      throw new Error(`unexpected inode type ${t}`);
    }
    nodeCount++;
  };

  const walk = (pathStr, ino) => {
    foldNode(pathStr, ino);
    if (!ino.dir || ino.dir.fileSize <= 3) return;
    const base = dirTbl.map.get(ino.dir.blockIndex) + ino.dir.blockOffset;
    const end = base + (ino.dir.fileSize - 3);
    let p = base;
    while (p < end) {
      const cnt = dirTbl.bytes.readUInt32LE(p) + 1;
      const startBlk = dirTbl.bytes.readUInt32LE(p + 4);
      p += 12;
      for (let i = 0; i < cnt; i++) {
        const off = dirTbl.bytes.readUInt16LE(p);
        const nlen = dirTbl.bytes.readUInt16LE(p + 6) + 1;
        const name = dirTbl.bytes.subarray(p + 8, p + 8 + nlen).toString('utf8');
        p += 8 + nlen;
        const childOff = inodeTbl.map.get(startBlk) + off;
        const childIno = oracleParseInode(inodeTbl.bytes, childOff, blockSize, blockLog);
        const childPath = pathStr === '/' ? `/${name}` : `${pathStr}/${name}`;
        walk(childPath, childIno);
      }
    }
  };

  const rootOff = inodeTbl.map.get(Number(rootRef >> 16n)) + Number(rootRef & 0xffffn);
  const rootIno = oracleParseInode(inodeTbl.bytes, rootOff, blockSize, blockLog);
  walk('/', rootIno);

  if (nodeCount !== inodeCount) throw new Error(`nodeCount ${nodeCount} != inodeCount ${inodeCount}`);
  return mix(h, nodeCount);
}

function oracleOneCall(stream) {
  let pos = 0;
  let h = FNV_OFFSET;
  let imgCount = 0;
  while (pos < stream.length) {
    const blen = stream.readUInt32BE(pos);
    pos += 4;
    const blob = stream.subarray(pos, pos + blen);
    pos += blen;
    h = mix(h, blen);
    h = oracleFoldImage(h, blob);
    imgCount++;
  }
  h = mix(h, imgCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

// ---------------------------------------------------------------------------
// Main: Generate fixture.bin + Print Stats, SHA-256 & Oracle FNV-1a Checksum
// ---------------------------------------------------------------------------
const img0 = buildImage0Gzip();
const img1 = buildImage1Uncompressed();

const frame = (buf) => {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32BE(buf.length, 0);
  return Buffer.concat([hdr, buf]);
};
const fixture = Buffer.concat([frame(img0.image), frame(img1.image)]);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash('sha256').update(fixture).digest('hex');
const oracleCs = oracleOneCall(fixture);

console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:     ${sha256}`);
console.log(`Image 0 (Gzip):         `, img0.stats);
console.log(`Image 1 (Uncompressed): `, img1.stats);
console.log(`Total uncompressed file bytes: ${img0.stats.uncompressedFileBytes + img1.stats.uncompressedFileBytes} bytes (${((img0.stats.uncompressedFileBytes + img1.stats.uncompressedFileBytes) / 1024).toFixed(2)} KiB)`);
console.log(`Oracle FNV-1a hex: 0x${oracleCs.toString(16).padStart(16, '0')}`);
console.log(`Oracle FNV-1a dec: ${oracleCs.toString(10)}`);
