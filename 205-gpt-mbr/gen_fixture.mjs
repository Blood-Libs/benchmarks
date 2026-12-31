#!/usr/bin/env node
// Deterministic UEFI GPT + Protective MBR benchmark fixture generator and
// independent FNV-1a 64-bit wire oracle for 205-gpt-mbr.
//
// Produces `fixture.bin`: framed stream of 12 complete real GPT+MBR disk images
// (`block_size: u32_le`, `disk_len: u32_le`, `disk[disk_len]`) mixing 512 B and
// 4096 B logical sectors, Protective MBR (LBA 0), Primary GPT Header (LBA 1),
// Primary Partition Entry Array (including standard 128-entry layouts on both
// 512 B and 4096 B disks, with 8..48 active partitions per disk), usable LBAs,
// Backup Partition Entry Array, and Backup GPT Header (last LBA), with 100%
// valid IEEE CRC-32 checksums on every header and array.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG
// ---------------------------------------------------------------------------
let prngState = 0x4750545f4d425232n; // "GPT_MBR2"
const MASK64 = 0xffffffffffffffffn;

function nextU64() {
  prngState = (prngState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = prngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}

// ---------------------------------------------------------------------------
// IEEE CRC-32 (ISO-HDLC / UEFI, polynomial 0xEDB88320)
// ---------------------------------------------------------------------------
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let b = 0; b < 8; b++) {
    c = (c & 1) !== 0 ? ((c >>> 1) ^ 0xedb88320) >>> 0 : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// UEFI Mixed-Endian GUID helpers
// ---------------------------------------------------------------------------
function parseGuid(s) {
  if (s.length !== 36) throw new Error(`Bad GUID: ${s}`);
  const hex = (pos) => parseInt(s.slice(pos, pos + 2), 16);
  return Buffer.from([
    hex(6), hex(4), hex(2), hex(0),
    hex(11), hex(9),
    hex(16), hex(14),
    hex(19), hex(21),
    hex(24), hex(26), hex(28), hex(30), hex(32), hex(34),
  ]);
}

function makeUniqueGuid(diskIdx, partIdx) {
  const b = Buffer.alloc(16);
  const w0 = nextU32();
  const w1 = ((diskIdx & 0xff) << 8) | (partIdx & 0xff);
  const w2 = 0x4000 | (nextU32() & 0x0fff);
  b.writeUInt32LE(w0 >>> 0, 0);
  b.writeUInt16LE(w1 & 0xffff, 4);
  b.writeUInt16LE(w2 & 0xffff, 6);
  b[8] = 0x80 | (nextU32() & 0x3f);
  b[9] = nextU32() & 0xff;
  b[10] = 0x52;
  b[11] = 0x54;
  b[12] = (diskIdx + 1) & 0xff;
  b[13] = (partIdx + 1) & 0xff;
  b[14] = nextU32() & 0xff;
  b[15] = nextU32() & 0xff;
  return b;
}

const PARTITION_TYPES = [
  parseGuid("c12a7328-f81f-11d2-ba4b-00a0c93ec93b"), // EFI_SYSTEM
  parseGuid("21686148-6449-6e6f-744e-656564454649"), // BIOS_BOOT
  parseGuid("e3c9e316-0b5c-4db8-817d-f92df00215ae"), // MICROSOFT_RESERVED
  parseGuid("ebd0a0a2-b9e5-4433-87c0-68b6b72699c7"), // MICROSOFT_BASIC_DATA
  parseGuid("5808c8aa-7e8f-42e0-85d2-e1e90434cfb3"), // MICROSOFT_LDM_METADATA
  parseGuid("af9b60a0-1431-4f62-bc68-3311714a69ad"), // MICROSOFT_LDM_DATA
  parseGuid("de94bba4-06d1-4d40-a16a-bfd50179d6ac"), // WINDOWS_RECOVERY
  parseGuid("0fc63daf-8483-4772-8e79-3d69d8477de4"), // LINUX_FILESYSTEM
  parseGuid("0657fd6d-a4ab-43c4-84e5-0933c84b4f4f"), // LINUX_SWAP
  parseGuid("e6d6d379-f507-44c2-a23c-238f2a3df928"), // LINUX_LVM
  parseGuid("a19d880f-05fc-4d3b-a006-743f0f84911e"), // LINUX_RAID
  parseGuid("933ac7e1-2eb4-4f13-b844-0e14e2aef915"), // LINUX_HOME
  parseGuid("4f68bce3-e8cd-4db1-96e7-fbcaf984b709"), // LINUX_ROOT_X86_64
  parseGuid("b921b045-1df0-41c3-af44-4c6f280d3fae"), // LINUX_ROOT_ARM64
  parseGuid("48465300-0000-11aa-aa11-00306543ecac"), // APPLE_HFS_PLUS
  parseGuid("7c3457ef-0000-11aa-aa11-00306543ecac"), // APPLE_APFS
  parseGuid("516e7cb6-6ecf-11d6-8ff8-00022d09712b"), // FREEBSD_UFS
  parseGuid("516e7cba-6ecf-11d6-8ff8-00022d09712b"), // FREEBSD_ZFS
  parseGuid("fe3a2a5d-4f32-41a7-b725-accc3285a309"), // CHROMEOS_KERNEL
  parseGuid("3cb8e202-3b7e-47dd-8a3c-7ff2a13cfcec"), // CHROMEOS_ROOTFS
];

// BMP-only UTF-16LE labels (ASCII, accented Latin, CJK, Japanese, Cyrillic) so
// both full UTF-16LE and strict UEFI UCS-2 decoders produce identical UTF-8.
const NAME_TEMPLATES = [
  "EFI System",
  "Linux root x86-64",
  "Linux root ARM64",
  "Linux Swap",
  "Linux LVM PV",
  "Linux RAID Array",
  "Linux Home",
  "Dados-Usuário",
  "Recuperação WinRE",
  "Microsoft Reserved",
  "Apple APFS Container",
  "Apple HFS+ Boot",
  "FreeBSD ZFS Pool",
  "FreeBSD UFS Root",
  "ChromeOS KERN-A",
  "ChromeOS ROOT-A",
  "Mídia-4Kn-Café",
  "系统分区-主盘",
  "データ領域-01",
  "Хранилище-БД",
];

// ---------------------------------------------------------------------------
// CHS + Protective MBR + GPT Disk Image Builder
// ---------------------------------------------------------------------------
function lbaToChs(lba) {
  const hpc = 255;
  const spt = 63;
  const cyl = Math.floor(lba / (hpc * spt));
  const head = Math.floor(lba / spt) % hpc;
  const sec = (lba % spt) + 1;
  if (cyl > 1023 || head > 255 || sec > 63) {
    return [0xff, 0xff, 0xff];
  }
  return [head & 0xff, (((cyl & 0x300) >> 2) | (sec & 0x3f)) & 0xff, cyl & 0xff];
}

function encodeUtf16leName(str) {
  const out = Buffer.alloc(72);
  let off = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      throw new Error(`Unexpected surrogate in BMP label: ${str}`);
    }
    if (off + 2 > 70) break; // keep trailing NUL
    out.writeUInt16LE(code, off);
    off += 2;
  }
  return out;
}

function buildGptDisk(spec, diskIdx) {
  const { blockSize, numEntries, activeCount } = spec;
  const entrySize = 128;
  const arrBytes = numEntries * entrySize;
  const arrBlocks = Math.ceil(arrBytes / blockSize);
  const firstUsable = 2 + arrBlocks;
  const usableBlocks = activeCount; // 1 block per partition keeps fixture compact & exact
  const lastUsable = firstUsable + usableBlocks - 1;
  const backupArrLba = lastUsable + 1;
  const backupHdrLba = backupArrLba + arrBlocks;
  const totalBlocks = backupHdrLba + 1;

  const disk = Buffer.alloc(totalBlocks * blockSize);

  // 1. Protective MBR at LBA 0
  const diskSig = (0x2050_0000 + diskIdx * 0x1337) >>> 0;
  disk.writeUInt32LE(diskSig, 440);
  disk.writeUInt16LE(0, 444);
  const endChs = lbaToChs(totalBlocks - 1);
  // Partition 0: 0xEE protective spanning LBA 1 .. totalBlocks - 1
  disk[446] = 0x00;
  disk[447] = 0x00;
  disk[448] = 0x02;
  disk[449] = 0x00;
  disk[450] = 0xee;
  disk[451] = endChs[0];
  disk[452] = endChs[1];
  disk[453] = endChs[2];
  disk.writeUInt32LE(1, 454);
  disk.writeUInt32LE(Math.min(totalBlocks - 1, 0xffffffff) >>> 0, 458);
  disk[510] = 0x55;
  disk[511] = 0xaa;

  // 2. Partition Entry Array (choose active slots spread across 0..numEntries)
  const slots = [];
  if (activeCount === numEntries) {
    for (let i = 0; i < numEntries; i++) slots.push(i);
  } else {
    // Deterministic non-contiguous placement covering low, middle, and high slots
    const used = new Set();
    for (let k = 0; k < activeCount; k++) {
      let s = Math.floor((k * numEntries) / activeCount);
      while (used.has(s)) s = (s + 1) % numEntries;
      used.add(s);
      slots.push(s);
    }
    slots.sort((a, b) => a - b);
  }

  const arr = Buffer.alloc(arrBytes);
  for (let p = 0; p < activeCount; p++) {
    const slot = slots[p];
    const off = slot * entrySize;
    const typeGuid = PARTITION_TYPES[(diskIdx * 7 + p * 3) % PARTITION_TYPES.length];
    const uniqueGuid = makeUniqueGuid(diskIdx, p);
    const startLba = BigInt(firstUsable + p);
    const endLba = startLba;
    let attrs = 0n;
    if (p === 0) attrs |= 1n; // REQUIRED_PARTITION
    if ((p % 5) === 1) attrs |= 4n; // LEGACY_BIOS_BOOTABLE
    if ((p % 7) === 2) attrs |= 2n; // NO_BLOCK_IO_PROTOCOL
    const typeSpec = BigInt(((diskIdx * 31 + p * 17) & 0xffff)) << 48n;
    attrs |= typeSpec;

    const baseName = NAME_TEMPLATES[(diskIdx * 5 + p) % NAME_TEMPLATES.length];
    const label = `${baseName}#${diskIdx}-${p}`;
    const nameRaw = encodeUtf16leName(label);

    typeGuid.copy(arr, off, 0, 16);
    uniqueGuid.copy(arr, off + 16, 0, 16);
    arr.writeBigUInt64LE(startLba, off + 32);
    arr.writeBigUInt64LE(endLba, off + 40);
    arr.writeBigUInt64LE(attrs, off + 48);
    nameRaw.copy(arr, off + 56, 0, 72);
  }

  const arrCrc = crc32(arr);
  arr.copy(disk, 2 * blockSize);
  arr.copy(disk, backupArrLba * blockSize);

  // 3. Primary & Backup GPT Headers
  const diskGuid = makeUniqueGuid(0xd0 + diskIdx, 0xff);

  function writeHeader(myLba, altLba, entryLba) {
    const hdr = Buffer.alloc(92);
    hdr.write("EFI PART", 0, 8, "ascii");
    hdr.writeUInt32LE(0x00010000, 8);
    hdr.writeUInt32LE(92, 12);
    hdr.writeUInt32LE(0, 16); // zero during CRC calculation
    hdr.writeUInt32LE(0, 20); // reserved
    hdr.writeBigUInt64LE(BigInt(myLba), 24);
    hdr.writeBigUInt64LE(BigInt(altLba), 32);
    hdr.writeBigUInt64LE(BigInt(firstUsable), 40);
    hdr.writeBigUInt64LE(BigInt(lastUsable), 48);
    diskGuid.copy(hdr, 56, 0, 16);
    hdr.writeBigUInt64LE(BigInt(entryLba), 72);
    hdr.writeUInt32LE(numEntries, 80);
    hdr.writeUInt32LE(entrySize, 84);
    hdr.writeUInt32LE(arrCrc, 88);
    const hCrc = crc32(hdr);
    hdr.writeUInt32LE(hCrc, 16);
    hdr.copy(disk, myLba * blockSize);
  }

  writeHeader(1, backupHdrLba, 2);
  writeHeader(backupHdrLba, 1, backupArrLba);

  return disk;
}

// 12 complete GPT+MBR disk images (total 281,696 bytes = 275.09 KiB):
// - Mix of 512 B (10 disks) and 4096 B (2 disks) logical sectors
// - Standard 128-entry arrays on BOTH 512 B (48 active) and 4096 B (8 active)
// - 8..48 active partitions per disk (144 active partitions total across 432 slots)
const DISK_SPECS = [
  { blockSize: 512,  numEntries: 128, activeCount: 48 }, // Disk 0: 58,880 B
  { blockSize: 4096, numEntries: 128, activeCount: 8  }, // Disk 1: 77,824 B
  { blockSize: 4096, numEntries: 32,  activeCount: 8  }, // Disk 2: 53,248 B
  { blockSize: 512,  numEntries: 16,  activeCount: 12 }, // Disk 3: 11,776 B
  { blockSize: 512,  numEntries: 16,  activeCount: 10 }, // Disk 4: 10,752 B
  { blockSize: 512,  numEntries: 16,  activeCount: 9  }, // Disk 5: 10,240 B
  { blockSize: 512,  numEntries: 16,  activeCount: 9  }, // Disk 6: 10,240 B
  { blockSize: 512,  numEntries: 16,  activeCount: 8  }, // Disk 7:  9,728 B
  { blockSize: 512,  numEntries: 16,  activeCount: 8  }, // Disk 8:  9,728 B
  { blockSize: 512,  numEntries: 16,  activeCount: 8  }, // Disk 9:  9,728 B
  { blockSize: 512,  numEntries: 16,  activeCount: 8  }, // Disk 10: 9,728 B
  { blockSize: 512,  numEntries: 16,  activeCount: 8  }, // Disk 11: 9,728 B
];

const chunks = [];
for (let i = 0; i < DISK_SPECS.length; i++) {
  const disk = buildGptDisk(DISK_SPECS[i], i);
  const frame = Buffer.alloc(8);
  frame.writeUInt32LE(DISK_SPECS[i].blockSize, 0);
  frame.writeUInt32LE(disk.length, 4);
  chunks.push(frame, disk);
}

const fixture = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// Independent Wire Oracle (FNV-1a 64-bit)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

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

function decodeUtf16leNulUtf8(slice72) {
  const cps = [];
  for (let i = 0; i + 2 <= slice72.length; i += 2) {
    const u = slice72.readUInt16LE(i);
    if (u === 0) break;
    cps.push(u);
  }
  return Buffer.from(String.fromCharCode(...cps), "utf8");
}

function verifyHeader(disk, lba, bs) {
  const off = lba * bs;
  const sig = disk.subarray(off, off + 8).toString("ascii");
  if (sig !== "EFI PART") throw new Error(`Bad sig at LBA ${lba}`);
  const rev = disk.readUInt32LE(off + 8);
  const hsz = disk.readUInt32LE(off + 12);
  const hcrc = disk.readUInt32LE(off + 16);
  const res = disk.readUInt32LE(off + 20);
  if (rev !== 0x00010000 || hsz !== 92 || res !== 0) throw new Error("Bad hdr fields");
  const copy = Buffer.from(disk.subarray(off, off + hsz));
  copy.writeUInt32LE(0, 16);
  if (crc32(copy) !== hcrc) throw new Error(`Bad hdr crc at LBA ${lba}`);
  return {
    headerSize: hsz,
    headerCrc32: hcrc,
    myLba: disk.readBigUInt64LE(off + 24),
    alternateLba: disk.readBigUInt64LE(off + 32),
    firstUsableLba: disk.readBigUInt64LE(off + 40),
    lastUsableLba: disk.readBigUInt64LE(off + 48),
    diskGuid: disk.subarray(off + 56, off + 72),
    entryLba: disk.readBigUInt64LE(off + 72),
    numEntries: disk.readUInt32LE(off + 80),
    entrySize: disk.readUInt32LE(off + 84),
    arrayCrc32: disk.readUInt32LE(off + 88),
  };
}

function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let diskCount = 0;
  let totalActive = 0;

  while (pos < data.length) {
    const bs = data.readUInt32LE(pos);
    const dlen = data.readUInt32LE(pos + 4);
    pos += 8;
    const disk = data.subarray(pos, pos + dlen);
    pos += dlen;

    const totalBlocks = dlen / bs;
    h = mix(h, bs);
    h = mix(h, dlen);

    // Protective MBR
    const mbrSig = disk.readUInt16LE(510);
    if (mbrSig !== 0xaa55) throw new Error("Bad MBR sig");
    const diskSig = disk.readUInt32LE(440);
    const copyProt = disk.readUInt16LE(444);
    const p0Os = disk[450];
    const p0Start = disk.readUInt32LE(454);
    const p0Size = disk.readUInt32LE(458);
    if (p0Os !== 0xee || p0Start !== 1 || p0Size === 0) throw new Error("Not protective MBR");

    h = mix(h, diskSig);
    h = mix(h, copyProt);
    h = mix(h, mbrSig);
    h = mix(h, p0Os);
    h = mix(h, p0Start);
    h = mix(h, p0Size);

    const pri = verifyHeader(disk, 1, bs);
    const bak = verifyHeader(disk, totalBlocks - 1, bs);
    if (pri.myLba !== 1n || bak.myLba !== BigInt(totalBlocks - 1)) throw new Error("LBA mismatch");
    if (pri.alternateLba !== bak.myLba || bak.alternateLba !== pri.myLba) throw new Error("Alt mismatch");
    if (!pri.diskGuid.equals(bak.diskGuid)) throw new Error("GUID mismatch");

    // Verify both primary & backup array CRC-32
    const arrLen = pri.numEntries * pri.entrySize;
    const priArrOff = Number(pri.entryLba) * bs;
    const bakArrOff = Number(bak.entryLba) * bs;
    if (crc32(disk.subarray(priArrOff, priArrOff + arrLen)) !== pri.arrayCrc32) throw new Error("Pri arr crc");
    if (crc32(disk.subarray(bakArrOff, bakArrOff + arrLen)) !== bak.arrayCrc32) throw new Error("Bak arr crc");

    // Fold Primary Header
    h = mix(h, pri.headerSize);
    h = mix(h, pri.headerCrc32);
    h = mix(h, pri.myLba);
    h = mix(h, pri.alternateLba);
    h = mix(h, pri.firstUsableLba);
    h = mix(h, pri.lastUsableLba);
    h = foldBytes(h, pri.diskGuid);
    h = mix(h, pri.entryLba);
    h = mix(h, pri.numEntries);
    h = mix(h, pri.entrySize);
    h = mix(h, pri.arrayCrc32);

    // Fold Backup Header
    h = mix(h, bak.headerCrc32);
    h = mix(h, bak.myLba);
    h = mix(h, bak.alternateLba);
    h = mix(h, bak.entryLba);
    h = mix(h, bak.arrayCrc32);

    // Fold active partitions
    let active = 0;
    for (let slot = 0; slot < pri.numEntries; slot++) {
      const off = priArrOff + slot * pri.entrySize;
      const typeGuid = disk.subarray(off, off + 16);
      let nonzero = 0;
      for (let k = 0; k < 16; k++) nonzero |= typeGuid[k];
      if (nonzero === 0) continue;

      const uniqueGuid = disk.subarray(off + 16, off + 32);
      const startLba = disk.readBigUInt64LE(off + 32);
      const endLba = disk.readBigUInt64LE(off + 40);
      const attrs = disk.readBigUInt64LE(off + 48);
      const nameUtf8 = decodeUtf16leNulUtf8(disk.subarray(off + 56, off + 128));

      h = mix(h, slot);
      h = foldBytes(h, typeGuid);
      h = foldBytes(h, uniqueGuid);
      h = mix(h, startLba);
      h = mix(h, endLba);
      h = mix(h, attrs);
      h = mix(h, nameUtf8.length);
      h = foldBytes(h, nameUtf8);
      active++;
    }
    h = mix(h, active);
    totalActive += active;
    diskCount++;
  }

  h = mix(h, diskCount);
  h = mix(h, totalActive);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, diskCount, totalActive };
}

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const { checksum, diskCount, totalActive } = oracleOneCall(fixture);
console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:      ${sha256}`);
console.log(`disks:       ${diskCount} | active partitions: ${totalActive}`);
console.log(`checksum:    0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);
