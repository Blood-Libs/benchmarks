#!/usr/bin/env node
// Deterministic fixture generator + independent FAT12/VFAT LFN wire oracle for 175-fatfs-image.
// Produces _bench/175-fatfs-image/fixture.bin (~280 KiB) containing 3 complete real FAT12
// filesystem images framed as (len: u32_be, image_bytes[len]):
//
//   Image #0 (~96 KiB, 192 sectors x 512B, 1 sec/clus, 224 root entries, 2 FATs):
//     36 files + 6 nested subdirs (depth 3), mixed 8.3 & VFAT LFN (ASCII + UTF-8 accents/Greek),
//     empty file, sequential & fragmented multi-cluster files, multi-cluster subdir (>16 entries).
//   Image #1 (~96 KiB, 192 sectors x 512B, 2 sec/clus = 1024B clusters, 128 root entries, 2 FATs):
//     28 files + 6 nested subdirs, long LFNs (up to 64 chars / 5 LFN slots), fragmented multi-cluster
//     payloads (up to 4.5 KiB), and deleted (0xE5) directory slots skipped during traversal.
//   Image #2 (~88 KiB, 176 sectors x 512B, 1 sec/clus, 112 root entries, 2 FATs):
//     30 files + 6 nested subdirs, short-name collision groups (~1..~8), NT lowercase 8.3 flags
//     (0x08/0x10/0x18), root VOLUME_ID entry (skipped by Dir::iter), heavily fragmented chains.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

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

function makePayload(rng, len, salt) {
  const buf = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    buf[i] = ((rng() ^ (i * 131) ^ salt) & 0xff);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// FAT12 + VFAT LFN Canonical Image Builder (Independent JS Implementation)
// ---------------------------------------------------------------------------

const ATTR_READ_ONLY = 0x01;
const ATTR_HIDDEN = 0x02;
const ATTR_SYSTEM = 0x04;
const ATTR_VOLUME_ID = 0x08;
const ATTR_DIRECTORY = 0x10;
const ATTR_ARCHIVE = 0x20;
const ATTR_LFN = 0x0f;

function lfnChecksum(shortName11) {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    sum = ((((sum & 1) << 7) | (sum >>> 1)) + shortName11[i]) & 0xff;
  }
  return sum;
}

function isAllowed83Char(code) {
  if ((code >= 65 && code <= 90) || (code >= 48 && code <= 57)) return true;
  return "!#$%&'()-@^_`{}~".includes(String.fromCharCode(code));
}

function encodeDosDate(year, month, day) {
  return (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
}

function encodeDosTime(hour, min, sec) {
  return ((hour & 0x1f) << 11) | ((min & 0x3f) << 5) | ((sec >> 1) & 0x1f);
}

function strToUtf16Units(s) {
  const units = [];
  for (let i = 0; i < s.length; i++) {
    units.push(s.charCodeAt(i));
  }
  return units;
}

class Fat12Builder {
  constructor({ totalSectors, sectorsPerCluster, rootEntries, volumeId, volumeLabel, oemName, writeVolEntry }) {
    this.bps = 512;
    this.spc = sectorsPerCluster;
    this.rsvd = 1;
    this.numFats = 2;
    this.rootEntries = rootEntries;
    this.totalSectors = totalSectors;
    this.media = 0xf8;
    this.volumeId = volumeId >>> 0;
    this.volumeLabel = Buffer.alloc(11, 0x20);
    Buffer.from(volumeLabel, 'ascii').copy(this.volumeLabel, 0, 0, Math.min(11, volumeLabel.length));
    this.oemName = Buffer.alloc(8, 0x20);
    Buffer.from(oemName || 'MSWIN4.1', 'ascii').copy(this.oemName, 0, 0, Math.min(8, (oemName || 'MSWIN4.1').length));

    this.rootDirSectors = Math.ceil((this.rootEntries * 32) / this.bps);
    // Converge FAT12 size in sectors
    let fatSz = 1;
    for (let it = 0; it < 6; it++) {
      const firstData = this.rsvd + this.numFats * fatSz + this.rootDirSectors;
      const clusters = Math.floor((this.totalSectors - firstData) / this.spc);
      const fatBytes = Math.ceil(((clusters + 2) * 3) / 2) + 1;
      const need = Math.ceil(fatBytes / this.bps);
      if (need === fatSz) break;
      fatSz = need;
    }
    this.fatSize = fatSz;
    this.firstRootSector = this.rsvd + this.numFats * this.fatSize;
    this.firstDataSector = this.firstRootSector + this.rootDirSectors;
    this.totalClusters = Math.floor((this.totalSectors - this.firstDataSector) / this.spc);
    if (this.totalClusters <= 0 || this.totalClusters >= 4085) {
      throw new Error(`Expected FAT12 cluster count, got ${this.totalClusters}`);
    }
    this.clusterSize = this.bps * this.spc;

    this.fat = new Uint16Array(this.totalClusters + 2);
    this.fat[0] = 0x0f00 | this.media;
    this.fat[1] = 0x0fff;
    this.allocated = 0;
    this.cursor = 2;

    this.clusters = new Map();
    this.fixedRoot = Buffer.alloc(this.rootDirSectors * this.bps);
    this.dirs = [
      {
        isFixedRoot: true,
        firstCluster: 0,
        lastCluster: 0,
        slotsUsed: 0,
        slotsCap: this.rootEntries,
        shortNames: new Set(),
        children: new Map(),
      },
    ];

    if (writeVolEntry) {
      const slot = this.makeSfnSlot(this.volumeLabel, ATTR_VOLUME_ID, 0, 0, 0);
      this.appendSlot(0, slot);
    }
  }

  allocCluster(prevCluster, stride = 1) {
    if (this.allocated >= this.totalClusters) {
      throw new Error('FAT12 builder out of space');
    }
    const maxC = this.totalClusters + 1;
    let c = this.cursor;
    if (c < 2 || c > maxC) c = 2;
    let chosen = -1;
    for (let tries = 0; tries < this.totalClusters; tries++) {
      if (this.fat[c] === 0) {
        chosen = c;
        break;
      }
      c = c >= maxC ? 2 : c + 1;
    }
    if (chosen < 2) throw new Error('FAT12 builder out of space');
    this.fat[chosen] = 0x0fff;
    if (prevCluster !== null) {
      this.fat[prevCluster] = chosen;
    }
    this.clusters.set(chosen, Buffer.alloc(this.clusterSize));
    this.allocated++;
    this.cursor = 2 + (((chosen - 2) + Math.max(1, stride)) % this.totalClusters);
    return chosen;
  }

  appendSlot(dirIdx, slot32) {
    const dir = this.dirs[dirIdx];
    if (dir.isFixedRoot) {
      if (dir.slotsUsed >= dir.slotsCap) throw new Error('Root dir full');
      slot32.copy(this.fixedRoot, dir.slotsUsed * 32);
      dir.slotsUsed++;
      return;
    }
    const slotsPerClus = this.clusterSize / 32;
    if (dir.slotsUsed >= dir.slotsCap) {
      const nc = this.allocCluster(dir.lastCluster, 1);
      dir.lastCluster = nc;
      dir.slotsCap += slotsPerClus;
    }
    const slotInClus = dir.slotsUsed % slotsPerClus;
    const buf = this.clusters.get(dir.lastCluster);
    slot32.copy(buf, slotInClus * 32);
    dir.slotsUsed++;
  }

  addDeletedGhostSlot(dirPath, fakeShortName) {
    const dirIdx = this.ensureDirPath(dirPath);
    const sfn = Buffer.alloc(11, 0x20);
    Buffer.from(fakeShortName, 'ascii').copy(sfn, 0, 0, Math.min(11, fakeShortName.length));
    sfn[0] = 0xe5;
    const slot = this.makeSfnSlot(sfn, ATTR_ARCHIVE, 0, 0, 123);
    this.appendSlot(dirIdx, slot);
  }

  makeSfnSlot(shortName11, attrs, ntRes, firstCluster, fileSize) {
    const slot = Buffer.alloc(32);
    shortName11.copy(slot, 0, 0, 11);
    slot[11] = attrs & 0x3f;
    slot[12] = ntRes & 0xff;
    slot[13] = 50; // 0.50s creation tenths
    const d = encodeDosDate(2026, 12, 31);
    const t = encodeDosTime(10, 30, 14);
    slot.writeUInt16LE(t, 14);
    slot.writeUInt16LE(d, 16);
    slot.writeUInt16LE(d, 18);
    slot.writeUInt16LE(0, 20);
    slot.writeUInt16LE(t, 22);
    slot.writeUInt16LE(d, 24);
    slot.writeUInt16LE(firstCluster & 0xffff, 26);
    slot.writeUInt32LE(fileSize >>> 0, 28);
    return slot;
  }

  genShortName(dirIdx, name, allowNtCase = false) {
    const dir = this.dirs[dirIdx];
    const dot = name.lastIndexOf('.');
    const basePart = dot >= 0 ? name.slice(0, dot) : name;
    const extPart = dot >= 0 ? name.slice(dot + 1) : '';

    // Check optional NT lowercase 8.3 (no LFN)
    if (allowNtCase && dot !== 0 && !(dot >= 0 && extPart.length === 0)) {
      const baseOk = basePart.length >= 1 && basePart.length <= 8 && /^[A-Za-z0-9_$-]+$/.test(basePart);
      const extOk = extPart.length <= 3 && /^[A-Za-z0-9_$-]*$/.test(extPart);
      const baseAllUpper = basePart === basePart.toUpperCase();
      const baseAllLower = basePart === basePart.toLowerCase();
      const extAllUpper = extPart === extPart.toUpperCase();
      const extAllLower = extPart === extPart.toLowerCase();
      if (baseOk && extOk && (baseAllUpper || baseAllLower) && (extAllUpper || extAllLower)) {
        const sfn = Buffer.alloc(11, 0x20);
        Buffer.from(basePart.toUpperCase(), 'ascii').copy(sfn, 0);
        Buffer.from(extPart.toUpperCase(), 'ascii').copy(sfn, 8);
        const key = sfn.toString('latin1');
        if (!dir.shortNames.has(key)) {
          let ntRes = 0;
          if (baseAllLower && basePart !== basePart.toUpperCase()) ntRes |= 0x08;
          if (extAllLower && extPart !== extPart.toUpperCase()) ntRes |= 0x10;
          return { sfn, needsLfn: false, ntRes };
        }
      }
    }

    let exact83 = dot !== 0 && !(dot >= 0 && extPart.length === 0);
    const sfn = Buffer.alloc(11, 0x20);
    let baseLen = 0;
    for (const ch of basePart) {
      const c = ch.charCodeAt(0);
      if (ch === ' ' || ch === '.') { exact83 = false; continue; }
      let u;
      if (c >= 97 && c <= 122) { exact83 = false; u = c - 32; }
      else if (c < 128 && isAllowed83Char(c)) { u = c; }
      else { exact83 = false; u = 95; }
      if (baseLen < 8) sfn[baseLen++] = u; else exact83 = false;
    }
    let extLen = 0;
    for (const ch of extPart) {
      const c = ch.charCodeAt(0);
      if (ch === ' ' || ch === '.') { exact83 = false; continue; }
      let u;
      if (c >= 97 && c <= 122) { exact83 = false; u = c - 32; }
      else if (c < 128 && isAllowed83Char(c)) { u = c; }
      else { exact83 = false; u = 95; }
      if (extLen < 3) sfn[8 + extLen++] = u; else exact83 = false;
    }
    if (baseLen === 0) { sfn[0] = 95; baseLen = 1; exact83 = false; }

    if (exact83 && !dir.shortNames.has(sfn.toString('latin1'))) {
      return { sfn, needsLfn: false, ntRes: 0 };
    }

    for (let n = 1; n <= 999999; n++) {
      const tail = `~${n}`;
      const pfxLen = Math.min(baseLen, 8 - tail.length);
      const cand = Buffer.alloc(11, 0x20);
      sfn.copy(cand, 0, 0, pfxLen);
      Buffer.from(tail, 'ascii').copy(cand, pfxLen);
      sfn.copy(cand, 8, 8, 11);
      if (!dir.shortNames.has(cand.toString('latin1'))) {
        return { sfn: cand, needsLfn: true, ntRes: 0 };
      }
    }
    throw new Error('Short name exhausted');
  }

  writeEntry(dirIdx, name, attrs, firstCluster, fileSize, allowNtCase = false) {
    const { sfn, needsLfn, ntRes } = this.genShortName(dirIdx, name, allowNtCase);
    if (needsLfn) {
      const units = strToUtf16Units(name);
      const numLfn = Math.ceil(units.length / 13);
      const csum = lfnChecksum(sfn);
      for (let seq = numLfn; seq >= 1; seq--) {
        const slot = Buffer.alloc(32);
        slot[0] = seq | (seq === numLfn ? 0x40 : 0);
        slot[11] = ATTR_LFN;
        slot[12] = 0;
        slot[13] = csum;
        const base = (seq - 1) * 13;
        const ch = new Uint16Array(13).fill(0xffff);
        for (let j = 0; j < 13; j++) {
          const idx = base + j;
          if (idx < units.length) ch[j] = units[idx];
          else if (idx === units.length) ch[j] = 0x0000;
        }
        for (let j = 0; j < 5; j++) slot.writeUInt16LE(ch[j], 1 + j * 2);
        for (let j = 0; j < 6; j++) slot.writeUInt16LE(ch[5 + j], 14 + j * 2);
        for (let j = 0; j < 2; j++) slot.writeUInt16LE(ch[11 + j], 28 + j * 2);
        this.appendSlot(dirIdx, slot);
      }
    }
    const sfnSlot = this.makeSfnSlot(sfn, attrs, ntRes, firstCluster, fileSize);
    this.appendSlot(dirIdx, sfnSlot);
    this.dirs[dirIdx].shortNames.add(sfn.toString('latin1'));
  }

  ensureDirPath(dirPath) {
    if (!dirPath || dirPath === '/') return 0;
    const parts = dirPath.split('/').filter(Boolean);
    let cur = 0;
    for (const part of parts) {
      const key = part.toUpperCase();
      if (this.dirs[cur].children.has(key)) {
        cur = this.dirs[cur].children.get(key);
      } else {
        const clus = this.allocCluster(null, 1);
        this.writeEntry(cur, part, ATTR_DIRECTORY, clus, 0, false);
        const newIdx = this.dirs.length;
        this.dirs.push({
          isFixedRoot: false,
          firstCluster: clus,
          lastCluster: clus,
          slotsUsed: 0,
          slotsCap: this.clusterSize / 32,
          shortNames: new Set(),
          children: new Map(),
        });
        const dot = Buffer.from('.          ', 'ascii');
        const dotdot = Buffer.from('..         ', 'ascii');
        this.appendSlot(newIdx, this.makeSfnSlot(dot, ATTR_DIRECTORY, 0, clus, 0));
        this.appendSlot(newIdx, this.makeSfnSlot(dotdot, ATTR_DIRECTORY, 0, cur === 0 ? 0 : this.dirs[cur].firstCluster, 0));
        this.dirs[newIdx].shortNames.add(dot.toString('latin1'));
        this.dirs[newIdx].shortNames.add(dotdot.toString('latin1'));
        this.dirs[cur].children.set(key, newIdx);
        cur = newIdx;
      }
    }
    return cur;
  }

  addFile(path, content, { attrs = ATTR_ARCHIVE, stride = 1, allowNtCase = false } = {}) {
    const parts = path.split('/').filter(Boolean);
    const fileName = parts.pop();
    const parentIdx = this.ensureDirPath(parts.join('/'));

    let firstCluster = 0;
    let prev = null;
    for (let off = 0; off < content.length; off += this.clusterSize) {
      const c = this.allocCluster(prev, stride);
      if (firstCluster === 0) firstCluster = c;
      const take = Math.min(this.clusterSize, content.length - off);
      content.copy(this.clusters.get(c), 0, off, off + take);
      prev = c;
    }
    this.writeEntry(parentIdx, fileName, attrs, firstCluster, content.length, allowNtCase);
  }

  finish() {
    const out = Buffer.alloc(this.totalSectors * this.bps);
    // Boot sector
    out[0] = 0xeb; out[1] = 0x3c; out[2] = 0x90;
    this.oemName.copy(out, 3);
    out.writeUInt16LE(this.bps, 11);
    out[13] = this.spc;
    out.writeUInt16LE(this.rsvd, 14);
    out[16] = this.numFats;
    out.writeUInt16LE(this.rootEntries, 17);
    out.writeUInt16LE(this.totalSectors, 19);
    out[21] = this.media;
    out.writeUInt16LE(this.fatSize, 22);
    out.writeUInt16LE(32, 24);
    out.writeUInt16LE(64, 26);
    out.writeUInt32LE(0, 28);
    out.writeUInt32LE(0, 32);
    out[36] = 0x00;
    out[37] = 0x00;
    out[38] = 0x29;
    out.writeUInt32LE(this.volumeId, 39);
    this.volumeLabel.copy(out, 43);
    Buffer.from('FAT12   ', 'ascii').copy(out, 54);
    out[510] = 0x55;
    out[511] = 0xaa;

    // Pack FAT12 copies
    const fatBytes = Buffer.alloc(this.fatSize * this.bps);
    for (let i = 0; i < this.fat.length; i += 2) {
      const e0 = this.fat[i] & 0x0fff;
      const e1 = i + 1 < this.fat.length ? (this.fat[i + 1] & 0x0fff) : 0;
      const pos = (i / 2) * 3;
      if (pos < fatBytes.length) fatBytes[pos] = e0 & 0xff;
      if (pos + 1 < fatBytes.length) fatBytes[pos + 1] = ((e0 >>> 8) & 0x0f) | ((e1 & 0x0f) << 4);
      if (pos + 2 < fatBytes.length) fatBytes[pos + 2] = (e1 >>> 4) & 0xff;
    }
    for (let f = 0; f < this.numFats; f++) {
      fatBytes.copy(out, (this.rsvd + f * this.fatSize) * this.bps);
    }

    // Fixed root directory
    this.fixedRoot.copy(out, this.firstRootSector * this.bps);

    // Data clusters
    for (const [c, cbuf] of this.clusters.entries()) {
      const off = this.firstDataSector * this.bps + (c - 2) * this.clusterSize;
      cbuf.copy(out, off);
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Generate 3 Deterministic FAT12 Images (~280 KiB total, 94+ files)
// ---------------------------------------------------------------------------

function buildFixtureImages() {
  const rng = makeRng(0x175f_a712);

  // Image 0: 192 sectors x 512B = 98,304 B (96 KiB), 1 sec/cluster, 224 root entries
  const img0 = new Fat12Builder({
    totalSectors: 192,
    sectorsPerCluster: 1,
    rootEntries: 224,
    volumeId: 0x1750_0001,
    volumeLabel: 'FAT12_ALPHA',
    oemName: 'BLOOD175',
    writeVolEntry: false,
  });
  img0.addFile('README.TXT', makePayload(rng, 210, 1), { attrs: ATTR_ARCHIVE | ATTR_READ_ONLY });
  img0.addFile('LICENSE', makePayload(rng, 490, 2));
  img0.addFile('EMPTY.DAT', Buffer.alloc(0));
  img0.addFile('MANIFEST.CFG', makePayload(rng, 512, 3), { attrs: ATTR_ARCHIVE | ATTR_SYSTEM });
  img0.addFile('Quarterly Financial Summary 2026 (Audited).csv', makePayload(rng, 1850, 4), { stride: 3 });
  img0.addFile('User Authentication & Session Middleware.rs', makePayload(rng, 2310, 5), { stride: 4 });
  img0.addFile('docs/Architecture Overview v2.4.md', makePayload(rng, 1340, 6), { stride: 2 });
  img0.addFile('docs/café-résumé-2026.txt', makePayload(rng, 780, 7));
  img0.addFile('docs/2026/relatório-operação-αβγ.md', makePayload(rng, 1120, 8), { stride: 3 });
  img0.addFile('docs/2026/INDEX.HTM', makePayload(rng, 333, 9));
  img0.addFile('assets/textures/albedo_bc7_128x128_mipchain.ktx2', makePayload(rng, 2600, 10), { stride: 5 });
  img0.addFile('assets/textures/normal_map_dx10_tangent.dds', makePayload(rng, 1980, 11), { stride: 3 });
  img0.addFile('assets/shaders/PBR_Lighting_Fragment_Shader.wgsl', makePayload(rng, 1450, 12));
  img0.addFile('src/modules/core/allocator_zero_heap.blood', makePayload(rng, 1620, 13), { stride: 4 });
  img0.addFile('src/modules/core/cluster_chain_brent_cycle.blood', makePayload(rng, 1290, 14), { stride: 2 });
  img0.addFile('src/modules/core/vfat_lfn_utf16_decoder.blood', makePayload(rng, 950, 15));
  // Multi-cluster subdirectory (20 files inside batch/ => > 2 clusters of dir entries!)
  for (let i = 0; i < 20; i++) {
    const sz = 180 + (i % 7) * 290;
    const name = i % 3 === 0 ? `ITEM_${String(i).padStart(2, '0')}.BIN` : `batch/Batch Record Entry Number ${String(i).padStart(2, '0')}.dat`;
    const p = i % 3 === 0 ? `batch/${name}` : name;
    img0.addFile(p, makePayload(rng, sz, 20 + i), { stride: (i % 4) + 1 });
  }

  // Image 1: 192 sectors x 512B = 98,304 B (96 KiB), 2 sec/cluster (1024B clusters!), 128 root entries
  const img1 = new Fat12Builder({
    totalSectors: 192,
    sectorsPerCluster: 2,
    rootEntries: 128,
    volumeId: 0x1750_0002,
    volumeLabel: 'FAT12_BETA',
    oemName: 'MSWIN4.1',
    writeVolEntry: false,
  });
  img1.addFile('BOOT.INI', makePayload(rng, 160, 50), { attrs: ATTR_READ_ONLY | ATTR_HIDDEN | ATTR_SYSTEM });
  img1.addDeletedGhostSlot('', 'GHOST01 TXT');
  img1.addFile('Very Long Bootloader Configuration And Hardware Manifest File 2026.toml', makePayload(rng, 2450, 51), { stride: 3 });
  img1.addFile('firmware/bootloader/stage1_mbr_bootstrap_loader.bin', makePayload(rng, 1024, 52));
  img1.addFile('firmware/bootloader/stage2_fat12_extended_reader.bin', makePayload(rng, 3200, 53), { stride: 5 });
  img1.addFile('firmware/drivers/nvme_pci_express_queue_driver.sys', makePayload(rng, 4300, 54), { stride: 4 });
  img1.addFile('firmware/drivers/virtio_block_ring_transport.sys', makePayload(rng, 2890, 55), { stride: 3 });
  img1.addDeletedGhostSlot('firmware/drivers', 'OLDDRV  SYS');
  img1.addFile('telemetry/logs/2026-12-31_system_health_metrics_snapshot.jsonl', makePayload(rng, 3700, 56), { stride: 2 });
  img1.addFile('telemetry/logs/latency_p99_regression_report.csv', makePayload(rng, 1950, 57), { stride: 3 });
  img1.addFile('telemetry/EMPTY_LOG.TXT', Buffer.alloc(0));
  img1.addFile('profiles/users/leonardo_workspace_preferences_v3.json', makePayload(rng, 1540, 58));
  img1.addFile('profiles/users/default_readonly_template.json', makePayload(rng, 880, 59), { attrs: ATTR_ARCHIVE | ATTR_READ_ONLY });
  for (let i = 0; i < 17; i++) {
    const dir = i % 2 === 0 ? 'telemetry/logs' : 'profiles/users';
    const sz = 420 + (i % 5) * 610;
    img1.addFile(`${dir}/metric_shard_${String(i).padStart(2, '0')}_extended_series.bin`, makePayload(rng, sz, 70 + i), {
      stride: (i % 3) + 1,
    });
  }

  // Image 2: 176 sectors x 512B = 90,112 B (88 KiB), 1 sec/cluster, 112 root entries, VOLUME_ID entry
  const img2 = new Fat12Builder({
    totalSectors: 176,
    sectorsPerCluster: 1,
    rootEntries: 112,
    volumeId: 0x1750_0003,
    volumeLabel: 'FAT12_GAMMA',
    oemName: 'BLOODFAT',
    writeVolEntry: true,
  });
  // NT lowercase 8.3 files (no LFN, uses reserved_0 bits 0x08/0x10/0x18)
  img2.addFile('readme.txt', makePayload(rng, 310, 100), { allowNtCase: true });
  img2.addFile('config.INI', makePayload(rng, 220, 101), { allowNtCase: true });
  img2.addFile('NOTES.md', makePayload(rng, 440, 102), { allowNtCase: true });
  img2.addDeletedGhostSlot('', 'TEMP99  TMP');
  // 8 colliding long names with identical 6-char prefix -> REPORT~1.BIN .. REPORT~8.BIN
  for (let i = 1; i <= 8; i++) {
    img2.addFile(`archive/q1/report_2026_quarter_part_${i}.bin`, makePayload(rng, 680 + i * 115, 110 + i), { stride: 3 });
  }
  const quarters = ['archive/q2', 'archive/q3', 'archive/q4', 'configs/prod', 'configs/staging'];
  for (let i = 0; i < 19; i++) {
    const dir = quarters[i % quarters.length];
    const sz = 250 + (i % 6) * 370;
    const fname = i % 4 === 0
      ? `SHARD_${String(i).padStart(2, '0')}.DAT`
      : `Snapshot Payload #${String(i).padStart(2, '0')} — résumé.bin`;
    img2.addFile(`${dir}/${fname}`, makePayload(rng, sz, 130 + i), { stride: (i % 5) + 1 });
  }

  return [img0.finish(), img1.finish(), img2.finish()];
}

// ---------------------------------------------------------------------------
// Independent Wire Oracle (Pure JS FAT12 Parser + FNV-1a 64-bit)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function decodeShortName(raw11, ntRes) {
  const lowerBase = (ntRes & 0x08) !== 0;
  const lowerExt = (ntRes & 0x10) !== 0;
  let baseLen = 8;
  while (baseLen > 0 && raw11[baseLen - 1] === 0x20) baseLen--;
  let extLen = 3;
  while (extLen > 0 && raw11[8 + extLen - 1] === 0x20) extLen--;
  let s = '';
  for (let i = 0; i < baseLen; i++) {
    let b = raw11[i];
    if (i === 0 && b === 0x05) b = 0xe5;
    if (lowerBase && b >= 65 && b <= 90) b += 32;
    s += b <= 0x7f ? String.fromCharCode(b) : '\uFFFD';
  }
  if (extLen > 0) {
    s += '.';
    for (let i = 0; i < extLen; i++) {
      let b = raw11[8 + i];
      if (lowerExt && b >= 65 && b <= 90) b += 32;
      s += b <= 0x7f ? String.fromCharCode(b) : '\uFFFD';
    }
  }
  return s;
}

function oracleReadFat12(img, fatOff, cluster) {
  const rel = cluster + (cluster >> 1);
  const packed = img.readUInt16LE(fatOff + rel);
  return (cluster & 1) === 0 ? (packed & 0x0fff) : (packed >>> 4);
}

function oracleClusterChain(img, fatOff, startCluster, maxClusters) {
  const out = [];
  const seen = new Set();
  let cur = startCluster;
  while (true) {
    if (seen.has(cur) || out.length >= maxClusters) throw new Error('oracle FAT cycle');
    seen.add(cur);
    out.push(cur);
    const val = oracleReadFat12(img, fatOff, cur);
    if (val >= 0x0ff8) break;
    if (val === 0 || val === 0x0ff7 || val < 2) throw new Error(`oracle bad FAT entry ${val}`);
    cur = val;
  }
  return out;
}

function oracleParseDirEntries(dirBytes) {
  const entries = [];
  let lfnActive = false;
  let lfnTotal = 0;
  let lfnExpected = 0;
  let lfnCsum = 0;
  let lfnBuf = null;

  for (let off = 0; off + 32 <= dirBytes.length; off += 32) {
    const raw = dirBytes.subarray(off, off + 32);
    if (raw[0] === 0x00) break;
    if (raw[0] === 0xe5) { lfnActive = false; continue; }
    const attrs = raw[11];
    if ((attrs & ATTR_LFN) === ATTR_LFN) {
      const isLast = (raw[0] & 0x40) !== 0;
      const seq = raw[0] & 0x1f;
      const csum = raw[13];
      if (seq === 0 || seq > 20) { lfnActive = false; continue; }
      if (isLast) {
        lfnActive = true; lfnTotal = seq; lfnExpected = seq; lfnCsum = csum;
        lfnBuf = new Uint16Array(seq * 13);
      } else if (!lfnActive || lfnExpected <= 1 || seq !== lfnExpected - 1 || csum !== lfnCsum) {
        lfnActive = false; continue;
      } else {
        lfnExpected = seq;
      }
      const base = (seq - 1) * 13;
      for (let j = 0; j < 5; j++) lfnBuf[base + j] = raw.readUInt16LE(1 + j * 2);
      for (let j = 0; j < 6; j++) lfnBuf[base + 5 + j] = raw.readUInt16LE(14 + j * 2);
      for (let j = 0; j < 2; j++) lfnBuf[base + 11 + j] = raw.readUInt16LE(28 + j * 2);
      continue;
    }
    if ((attrs & ATTR_VOLUME_ID) !== 0) { lfnActive = false; continue; }

    const sfn = raw.subarray(0, 11);
    const shortNameUpper = decodeShortName(sfn, 0);
    let displayName = null;
    if (lfnActive && lfnExpected === 1 && lfnChecksum(sfn) === lfnCsum) {
      let end = lfnTotal * 13;
      while (end > 0 && (lfnBuf[end - 1] === 0xffff || lfnBuf[end - 1] === 0x0000)) end--;
      if (end > 0) {
        displayName = Buffer.from(lfnBuf.buffer, lfnBuf.byteOffset, end * 2).toString('utf16le');
      }
    }
    lfnActive = false;
    if (displayName === null) {
      displayName = decodeShortName(sfn, raw[12]);
    }
    entries.push({
      shortNameUpper,
      name: displayName,
      attrs: attrs & 0x3f,
      firstCluster: raw.readUInt16LE(26),
      fileSize: raw.readUInt32LE(28),
      isDir: (attrs & ATTR_DIRECTORY) !== 0,
    });
  }
  return entries;
}

function oracleFoldImage(h, img) {
  if (img.readUInt16LE(510) !== 0xaa55) throw new Error('oracle bad sig');
  const bps = img.readUInt16LE(11);
  const spc = img[13];
  const rsvd = img.readUInt16LE(14);
  const numFats = img[16];
  const rootEntries = img.readUInt16LE(17);
  const tot16 = img.readUInt16LE(19);
  const fatSz = img.readUInt16LE(22);
  const tot32 = img.readUInt32LE(32);
  const totalSectors = tot16 !== 0 ? tot16 : tot32;
  const rootDirSectors = Math.ceil((rootEntries * 32) / bps);
  const firstRootOff = (rsvd + numFats * fatSz) * bps;
  const firstDataOff = (rsvd + numFats * fatSz + rootDirSectors) * bps;
  const totalClusters = Math.floor((totalSectors - (rsvd + numFats * fatSz + rootDirSectors)) / spc);
  const clusterSize = bps * spc;
  const fatOff = rsvd * bps;

  const volId = img.readUInt32LE(39);
  const rawLabel = img.subarray(43, 54);
  let vlen = 11;
  while (vlen > 0 && rawLabel[vlen - 1] === 0x20) vlen--;
  const vlab = rawLabel.subarray(0, vlen);

  h = mix(h, 12);
  h = mix(h, clusterSize);
  h = mix(h, volId);
  h = mix(h, vlab.length);
  h = foldBytes(h, vlab);

  let dirCount = 0;
  let fileCount = 0;

  function readClusterData(firstCluster) {
    const chain = oracleClusterChain(img, fatOff, firstCluster, totalClusters);
    return Buffer.concat(chain.map((c) => img.subarray(firstDataOff + (c - 2) * clusterSize, firstDataOff + (c - 1) * clusterSize)));
  }

  function walk(dirBytes, depth) {
    const entries = oracleParseDirEntries(dirBytes);
    for (const e of entries) {
      if (e.shortNameUpper === '.' || e.shortNameUpper === '..') continue;
      const nb = Buffer.from(e.name, 'utf8');
      h = mix(h, depth);
      h = mix(h, e.isDir ? 1 : 0);
      h = mix(h, e.attrs);
      h = mix(h, e.fileSize);
      h = mix(h, nb.length);
      h = foldBytes(h, nb);
      if (e.isDir) {
        dirCount++;
        const subBytes = e.firstCluster === 0
          ? img.subarray(firstRootOff, firstRootOff + rootDirSectors * bps)
          : readClusterData(e.firstCluster);
        walk(subBytes, depth + 1);
      } else {
        fileCount++;
        if (e.fileSize > 0) {
          const all = readClusterData(e.firstCluster);
          if (all.length < e.fileSize) throw new Error('oracle truncated file');
          h = foldBytes(h, all.subarray(0, e.fileSize));
        }
      }
    }
  }

  walk(img.subarray(firstRootOff, firstRootOff + rootDirSectors * bps), 0);
  h = mix(h, dirCount);
  h = mix(h, fileCount);
  return { h, dirCount, fileCount };
}

function oracleOneCall(stream) {
  let h = FNV_OFFSET;
  let pos = 0;
  let imgCount = 0;
  let totalDirs = 0;
  let totalFiles = 0;
  while (pos < stream.length) {
    const len = stream.readUInt32BE(pos);
    pos += 4;
    const blob = stream.subarray(pos, pos + len);
    pos += len;
    h = mix(h, len);
    const res = oracleFoldImage(h, blob);
    h = res.h;
    imgCount++;
    totalDirs += res.dirCount;
    totalFiles += res.fileCount;
  }
  h = mix(h, imgCount);
  h = mix(h, totalDirs);
  h = mix(h, totalFiles);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, imgCount, totalDirs, totalFiles };
}

// Build stream & write fixture.bin
const images = buildFixtureImages();
const parts = [];
for (const img of images) {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32BE(img.length, 0);
  parts.push(hdr, img);
}
const stream = Buffer.concat(parts);
writeFileSync(OUT_PATH, stream);

const sha256 = createHash('sha256').update(stream).digest('hex');
const res = oracleOneCall(stream);
console.log(`fixture.bin: ${stream.length} bytes (${(stream.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:      ${sha256}`);
console.log(`images:      ${res.imgCount} (${images.map((b) => b.length).join(' + ')} bytes)`);
console.log(`entries:     dirs=${res.totalDirs}, files=${res.totalFiles}`);
console.log(`checksum:    0x${res.checksum.toString(16).padStart(16, '0')} (${res.checksum.toString(10)})`);
