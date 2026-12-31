#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 144-ar-cpio-archive.
// Produces _bench/144-ar-cpio-archive/fixture.bin (~240 KiB) containing 4 u32_be length-prefixed blocks:
//   Block 0: GNU SVR4 `ar` archive (~70 KiB, 45 .o members: 25 short + 20 long via `//` table)
//   Block 1: BSD/Darwin `ar` archive (~60 KiB, 40 .o members: short + `#1/<len>` long & spaced names)
//   Block 2: Linux `cpio` Newc `070701` initramfs (~60 KiB, 50 files/dirs/symlinks/devices + TRAILER!!!)
//   Block 3: Linux `cpio` CRC  `070702` archive   (~50 KiB, 40 files/dirs/symlinks w/ valid CRC + TRAILER!!!)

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

function makePayload(rng, len, tagByte) {
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    // Mix deterministic PRNG with position/tag for realistic non-uniform byte distributions.
    const r = rng();
    buf[i] = ((r ^ (i * 131) ^ tagByte) & 0xff);
  }
  return buf;
}

function padRight(str, width) {
  if (str.length >= width) return str.slice(0, width);
  return str + ' '.repeat(width - str.length);
}

function buildArHeader(id16, mtime, uid, gid, modeOct, size) {
  const s =
    padRight(id16, 16) +
    padRight(String(mtime), 12) +
    padRight(String(uid), 6) +
    padRight(String(gid), 6) +
    padRight(modeOct.toString(8), 8) +
    padRight(String(size), 10) +
    '`\n';
  const buf = Buffer.from(s, 'ascii');
  if (buf.length !== 60) {
    throw new Error(`bad ar header len: ${buf.length}`);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Block 0: GNU SVR4 `ar` archive (~70 KiB, 45 members: 25 short + 20 long)
// ---------------------------------------------------------------------------
function buildGnuArBlock(rng) {
  const members = [];
  const longPrefixes = [
    'compiler_builtins_x86_64_softfloat_divmod',
    'std_collections_hash_table_siphash24_unit',
    'llvm_codegen_register_allocator_linear_scan',
    'blood_runtime_arena_zero_copy_allocator_impl',
    'linux_kernel_crypto_blake3_avx2_dispatch_obj',
  ];
  const shortStems = [
    'init', 'core', 'util', 'hash', 'sort', 'tree', 'vec', 'map', 'str', 'fmt',
    'io', 'net', 'buf', 'crc', 'utf8', 'lex', 'ast', 'hir', 'mir', 'bir',
    'vm', 'jit', 'gc', 'os', 'sys',
  ];

  for (let i = 0; i < 45; i++) {
    let name;
    if (i < 20) {
      const pref = longPrefixes[i % longPrefixes.length];
      name = `${pref}_part_${String(i).padStart(2, '0')}.rcgu.o`;
    } else {
      const stem = shortStems[(i - 20) % shortStems.length];
      name = `${stem}_${String(i).padStart(2, '0')}.o`;
    }
    // Sizes ~1050..1850 bytes, explicitly alternating odd and even sizes.
    let size = 1050 + (rng() % 800);
    if ((i & 1) === 0) {
      size |= 1; // odd -> triggers 2-byte '\n' padding
    } else {
      size &= ~1; // even
    }
    const payload = makePayload(rng, size, (i * 17 + 3) & 0xff);
    members.push({
      name,
      mtime: 1704067200 + i * 313,
      uid: 1000 + (i % 7),
      gid: 1000 + (i % 5),
      mode: (i % 9 === 0) ? 0o100755 : 0o100644,
      payload,
    });
  }

  // Build GNU "//" long-name table
  const nameTableParts = [];
  let tableLen = 0;
  const offsets = new Map();
  for (const m of members) {
    if (m.name.length > 15) {
      if (!offsets.has(m.name)) {
        offsets.set(m.name, tableLen);
        const rec = Buffer.from(`${m.name}/\n`, 'ascii');
        nameTableParts.push(rec);
        tableLen += rec.length;
      }
    }
  }
  if ((tableLen & 1) !== 0) {
    const pad = Buffer.from(' /\n', 'ascii');
    nameTableParts.push(pad);
    tableLen += pad.length;
  }
  const nameTable = Buffer.concat(nameTableParts);

  const chunks = [Buffer.from('!<arch>\n', 'ascii')];
  if (nameTable.length > 0) {
    const tblHdr = Buffer.from(
      padRight('//', 48) + padRight(String(nameTable.length), 10) + '`\n',
      'ascii',
    );
    if (tblHdr.length !== 60) throw new Error('bad // header len');
    chunks.push(tblHdr, nameTable);
  }

  for (const m of members) {
    const idField = (m.name.length > 15)
      ? `/${offsets.get(m.name)}`
      : `${m.name}/`;
    chunks.push(buildArHeader(idField, m.mtime, m.uid, m.gid, m.mode, m.payload.length));
    chunks.push(m.payload);
    if ((m.payload.length & 1) !== 0) {
      chunks.push(Buffer.from([0x0a]));
    }
  }
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Block 1: BSD/Darwin `ar` archive (~60 KiB, 40 members: short + `#1/<len>`)
// ---------------------------------------------------------------------------
function buildBsdArBlock(rng) {
  const chunks = [Buffer.from('!<arch>\n', 'ascii')];
  for (let i = 0; i < 40; i++) {
    let name;
    if (i % 4 === 0) {
      // Long filename without spaces
      name = `darwin_macho_arm64_object_module_section_${String(i).padStart(2, '0')}.o`;
    } else if (i % 4 === 1) {
      // Filename with spaces (triggers BSD #1/<len>)
      name = `bsd runtime unit ${String(i).padStart(2, '0')}.o`;
    } else if (i % 4 === 2) {
      // Medium long filename (> 16 bytes)
      name = `libarchive_bsd_member_${String(i).padStart(2, '0')}.o`;
    } else {
      // Short filename (<= 16 bytes, no spaces)
      name = `bsd_${String(i).padStart(2, '0')}.o`;
    }
    let size = 1000 + (rng() % 850);
    if ((i & 1) === 0) {
      size |= 1;
    } else {
      size &= ~1;
    }
    const payload = makePayload(rng, size, (i * 29 + 11) & 0xff);
    const mtime = 1710000000 + i * 521;
    const uid = 501;
    const gid = 20;
    const mode = (i % 7 === 0) ? 0o100755 : 0o100644;

    const needsBsd = name.length > 16 || name.includes(' ');
    if (needsBsd) {
      const nameBuf = Buffer.from(name, 'ascii');
      const padLen = (4 - (nameBuf.length % 4)) % 4;
      const paddedLen = nameBuf.length + padLen;
      const totalSize = paddedLen + payload.length;
      chunks.push(buildArHeader(`#1/${paddedLen}`, mtime, uid, gid, mode, totalSize));
      chunks.push(nameBuf);
      if (padLen > 0) chunks.push(Buffer.alloc(padLen, 0));
      chunks.push(payload);
      if ((totalSize & 1) !== 0) chunks.push(Buffer.from([0x0a]));
    } else {
      chunks.push(buildArHeader(name, mtime, uid, gid, mode, payload.length));
      chunks.push(payload);
      if ((payload.length & 1) !== 0) chunks.push(Buffer.from([0x0a]));
    }
  }
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// CPIO helpers (Newc `070701` and CRC `070702`)
// ---------------------------------------------------------------------------
function cpioChecksum32(buf) {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    sum = (sum + buf[i]) >>> 0;
  }
  return sum >>> 0;
}

function hex8(v) {
  return (v >>> 0).toString(16).padStart(8, '0');
}

function buildCpioRecord(isCrc, entry) {
  const nameBuf = Buffer.from(entry.name, 'utf8');
  const namesize = nameBuf.length + 1;
  const data = entry.data;
  const checksum = isCrc ? cpioChecksum32(data) : 0;

  const hdrStr =
    (isCrc ? '070702' : '070701') +
    hex8(entry.ino) +
    hex8(entry.mode) +
    hex8(entry.uid) +
    hex8(entry.gid) +
    hex8(entry.nlink) +
    hex8(entry.mtime) +
    hex8(data.length) +
    hex8(entry.devMajor) +
    hex8(entry.devMinor) +
    hex8(entry.rdevMajor) +
    hex8(entry.rdevMinor) +
    hex8(namesize) +
    hex8(checksum);

  const hdrBuf = Buffer.from(hdrStr, 'ascii');
  if (hdrBuf.length !== 110) throw new Error(`bad cpio header len ${hdrBuf.length}`);

  const namePad = (4 - ((110 + namesize) % 4)) % 4;
  const dataPad = (4 - (data.length % 4)) % 4;

  return Buffer.concat([
    hdrBuf,
    nameBuf,
    Buffer.from([0]),
    Buffer.alloc(namePad, 0),
    data,
    Buffer.alloc(dataPad, 0),
  ]);
}

function buildCpioTrailer(isCrc) {
  return buildCpioRecord(isCrc, {
    name: 'TRAILER!!!',
    ino: 0,
    mode: 0,
    uid: 0,
    gid: 0,
    nlink: 1,
    mtime: 0,
    devMajor: 0,
    devMinor: 0,
    rdevMajor: 0,
    rdevMinor: 0,
    data: Buffer.alloc(0),
  });
}

// ---------------------------------------------------------------------------
// Block 2: Linux `cpio` Newc (`070701`, ~60 KiB, 50 initramfs entries + TRAILER!!!)
// ---------------------------------------------------------------------------
function buildCpioNewcBlock(rng) {
  const dirs = [
    'bin', 'sbin', 'etc', 'etc/init.d', 'dev', 'proc', 'sys', 'lib',
    'lib/modules', 'lib/modules/6.12.0',
  ];
  const symlinks = [
    ['bin/sh', 'busybox'],
    ['bin/ash', 'busybox'],
    ['bin/mount', 'busybox'],
    ['bin/umount', 'busybox'],
    ['sbin/init', '../bin/busybox'],
    ['sbin/switch_root', '../bin/busybox'],
    ['sbin/modprobe', '../bin/busybox'],
    ['usr/bin/env', '../../bin/busybox'],
  ];
  const devices = [
    ['dev/null', 0o020666, 1, 3],
    ['dev/zero', 0o020666, 1, 5],
    ['dev/console', 0o020600, 5, 1],
    ['dev/urandom', 0o020444, 1, 9],
  ];

  const chunks = [];
  let ino = 1;
  const baseMtime = 1720000000;

  for (const d of dirs) {
    chunks.push(buildCpioRecord(false, {
      name: d,
      ino: ino++,
      mode: 0o040755,
      uid: 0,
      gid: 0,
      nlink: 2,
      mtime: baseMtime + ino * 11,
      devMajor: 0,
      devMinor: 1,
      rdevMajor: 0,
      rdevMinor: 0,
      data: Buffer.alloc(0),
    }));
  }

  for (const [linkName, target] of symlinks) {
    chunks.push(buildCpioRecord(false, {
      name: linkName,
      ino: ino++,
      mode: 0o120777,
      uid: 0,
      gid: 0,
      nlink: 1,
      mtime: baseMtime + ino * 13,
      devMajor: 0,
      devMinor: 1,
      rdevMajor: 0,
      rdevMinor: 0,
      data: Buffer.from(target, 'utf8'),
    }));
  }

  for (const [devName, mode, rMaj, rMin] of devices) {
    chunks.push(buildCpioRecord(false, {
      name: devName,
      ino: ino++,
      mode,
      uid: 0,
      gid: 0,
      nlink: 1,
      mtime: baseMtime + ino * 17,
      devMajor: 0,
      devMinor: 5,
      rdevMajor: rMaj,
      rdevMinor: rMin,
      data: Buffer.alloc(0),
    }));
  }

  // Remaining 28 entries -> regular initramfs files/scripts/modules (total = 10 + 8 + 4 + 28 = 50 entries)
  for (let i = 0; i < 28; i++) {
    let name;
    let size;
    if (i === 0) {
      name = 'etc/empty.conf';
      size = 0;
    } else if (i < 10) {
      name = `etc/init.d/rc${i}_${'x'.repeat(i % 4)}.sh`;
      size = 1200 + (rng() % 1100) + (i % 4);
    } else if (i < 20) {
      name = `lib/modules/6.12.0/drv_${String(i).padStart(2, '0')}.ko`;
      size = 1600 + (rng() % 1200) + (i % 4);
    } else {
      name = `bin/tool_${String(i).padStart(2, '0')}_${'a'.repeat((i % 4) + 1)}`;
      size = 1500 + (rng() % 1200) + (i % 4);
    }
    const data = makePayload(rng, size, (i * 37 + 5) & 0xff);
    chunks.push(buildCpioRecord(false, {
      name,
      ino: ino++,
      mode: (i < 10) ? 0o100644 : 0o100755,
      uid: 0,
      gid: (i % 3 === 0) ? 0 : 100,
      nlink: 1,
      mtime: baseMtime + ino * 23,
      devMajor: 8,
      devMinor: 1,
      rdevMajor: 0,
      rdevMinor: 0,
      data,
    }));
  }

  chunks.push(buildCpioTrailer(false));
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Block 3: Linux `cpio` CRC (`070702`, ~50 KiB, 40 entries w/ valid CRC + TRAILER!!!)
// ---------------------------------------------------------------------------
function buildCpioCrcBlock(rng) {
  const chunks = [];
  let ino = 100;
  const baseMtime = 1725000000;

  // 5 directories + 5 symlinks + 30 regular files with CRC payloads = 40 entries
  const dirs = ['usr', 'usr/lib', 'usr/lib/firmware', 'usr/share', 'var/cache'];
  for (const d of dirs) {
    chunks.push(buildCpioRecord(true, {
      name: d,
      ino: ino++,
      mode: 0o040755,
      uid: 0,
      gid: 0,
      nlink: 2,
      mtime: baseMtime + ino * 19,
      devMajor: 0,
      devMinor: 2,
      rdevMajor: 0,
      rdevMinor: 0,
      data: Buffer.alloc(0),
    }));
  }

  const links = [
    ['usr/lib/libz.so', 'libz.so.1.3.1'],
    ['usr/lib/libssl.so', 'libssl.so.3'],
    ['usr/lib/libc.so', 'libc.so.6'],
    ['usr/share/default.cfg', 'prod.cfg'],
    ['var/cache/latest', 'v42'],
  ];
  for (const [linkName, target] of links) {
    chunks.push(buildCpioRecord(true, {
      name: linkName,
      ino: ino++,
      mode: 0o120777,
      uid: 0,
      gid: 0,
      nlink: 1,
      mtime: baseMtime + ino * 29,
      devMajor: 0,
      devMinor: 2,
      rdevMajor: 0,
      rdevMinor: 0,
      data: Buffer.from(target, 'utf8'),
    }));
  }

  for (let i = 0; i < 30; i++) {
    const name = (i % 2 === 0)
      ? `usr/lib/firmware/fw_blob_${String(i).padStart(2, '0')}_${'k'.repeat((i % 4) + 1)}.bin`
      : `usr/share/rpm_payload_${String(i).padStart(2, '0')}.dat`;
    const size = (i === 0) ? 0 : (1100 + (rng() % 950) + (i % 4));
    const data = makePayload(rng, size, (i * 43 + 9) & 0xff);
    chunks.push(buildCpioRecord(true, {
      name,
      ino: ino++,
      mode: 0o100644,
      uid: 0,
      gid: 0,
      nlink: 1,
      mtime: baseMtime + ino * 31,
      devMajor: 8,
      devMinor: 2,
      rdevMajor: 0,
      rdevMinor: 0,
      data,
    }));
  }

  chunks.push(buildCpioTrailer(true));
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (FNV-1a 64-bit, exact parity with Blood & Rust)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function oracleDecodeAr(blk, expectedVariantTag, h0) {
  if (blk.length < 8 || blk.subarray(0, 8).toString('ascii') !== '!<arch>\n') {
    throw new Error('oracle ar bad magic');
  }
  let pos = 8;
  let variant = 0; // 0=Common, 1=Gnu, 2=Bsd
  let gnuNames = Buffer.alloc(0);
  let hasGnuNames = false;
  let needsPad = false;
  let count = 0n;
  let h = h0;

  while (pos < blk.length) {
    if (needsPad) {
      if (blk[pos] !== 0x0a) throw new Error(`oracle ar bad pad at ${pos}`);
      pos += 1;
      needsPad = false;
      if (pos >= blk.length) break;
    }
    if (blk.length - pos < 60) throw new Error('oracle ar truncated header');
    if (blk[pos + 58] !== 0x60 || blk[pos + 59] !== 0x0a) {
      throw new Error('oracle ar bad header terminator');
    }
    const rawId = blk.subarray(pos, pos + 16).toString('ascii').trimEnd();
    const rawSize = parseInt(blk.subarray(pos + 48, pos + 58).toString('ascii').trimEnd(), 10);
    const payStart = pos + 60;
    const payEnd = payStart + rawSize;
    if (payEnd > blk.length) throw new Error('oracle ar truncated entry');
    const odd = (rawSize & 1) !== 0;

    if (variant !== 2 && rawId === '//') {
      variant = 1;
      gnuNames = blk.subarray(payStart, payEnd);
      hasGnuNames = true;
      pos = payEnd;
      needsPad = odd;
      continue;
    }
    if (variant !== 2 && (rawId === '/' || rawId === '/SYM64/')) {
      variant = 1;
      pos = payEnd;
      needsPad = odd;
      continue;
    }

    let identBuf;
    let dataStart = payStart;
    let entrySize = rawSize;
    if (variant !== 2 && rawId.startsWith('/')) {
      variant = 1;
      if (!hasGnuNames) throw new Error('oracle missing // table');
      const off = parseInt(rawId.slice(1), 10);
      let end = off;
      while (end < gnuNames.length && gnuNames[end] !== 0x2f && gnuNames[end] !== 0x0a && gnuNames[end] !== 0) {
        end++;
      }
      identBuf = gnuNames.subarray(off, end);
    } else if (variant !== 2 && rawId.endsWith('/')) {
      variant = 1;
      identBuf = Buffer.from(rawId.slice(0, -1), 'ascii');
    } else if (variant !== 1 && rawId.startsWith('#1/')) {
      variant = 2;
      const bsdLen = parseInt(rawId.slice(3), 10);
      let nameEnd = payStart + bsdLen;
      while (nameEnd > payStart && blk[nameEnd - 1] === 0) nameEnd--;
      identBuf = blk.subarray(payStart, nameEnd);
      dataStart = payStart + bsdLen;
      entrySize = rawSize - bsdLen;
    } else {
      identBuf = Buffer.from(rawId, 'ascii');
    }

    const mtime = BigInt(blk.subarray(pos + 16, pos + 28).toString('ascii').trimEnd());
    const uid = parseInt(blk.subarray(pos + 28, pos + 34).toString('ascii').trimEnd(), 10);
    const gid = parseInt(blk.subarray(pos + 34, pos + 40).toString('ascii').trimEnd(), 10);
    const mode = parseInt(blk.subarray(pos + 40, pos + 48).toString('ascii').trimEnd(), 8);
    const dataBuf = blk.subarray(dataStart, payEnd);

    count += 1n;
    h = mix(h, identBuf.length);
    h = foldBytes(h, identBuf);
    h = mix(h, mtime);
    h = mix(h, uid);
    h = mix(h, gid);
    h = mix(h, mode);
    h = mix(h, entrySize);
    h = foldBytes(h, dataBuf);

    pos = payEnd;
    needsPad = odd;
  }

  if (variant !== expectedVariantTag) {
    throw new Error(`oracle ar variant mismatch: got ${variant}, expected ${expectedVariantTag}`);
  }
  h = mix(h, variant);
  h = mix(h, count);
  return { h, count: Number(count) };
}

function oracleDecodeCpio(blk, expectCrc, h0) {
  let pos = 0;
  let count = 0n;
  let h = h0;
  let sawTrailer = false;

  while (pos < blk.length) {
    const magic = blk.subarray(pos, pos + 6).toString('ascii');
    const isCrc = magic === '070702';
    const isNewc = magic === '070701';
    if (!isNewc && !isCrc) throw new Error(`oracle cpio bad magic ${magic}`);

    const readHex = (off) => parseInt(blk.subarray(pos + off, pos + off + 8).toString('ascii'), 16) >>> 0;
    const ino = readHex(6);
    const mode = readHex(14);
    const uid = readHex(22);
    const gid = readHex(30);
    const nlink = readHex(38);
    const mtime = readHex(46);
    const filesize = readHex(54);
    const devMajor = readHex(62);
    const devMinor = readHex(70);
    const rdevMajor = readHex(78);
    const rdevMinor = readHex(86);
    const namesize = readHex(94);
    const checksum = readHex(102);

    const nameStart = pos + 110;
    const nameRawEnd = nameStart + namesize;
    if (blk[nameRawEnd - 1] !== 0) throw new Error('oracle cpio name missing NUL');
    let nameEnd = nameRawEnd - 1;
    while (nameEnd > nameStart && blk[nameEnd - 1] === 0) nameEnd--;
    const nameBuf = blk.subarray(nameStart, nameEnd);
    const namePad = (4 - ((110 + namesize) % 4)) % 4;
    const dataStart = nameRawEnd + namePad;
    const dataEnd = dataStart + filesize;
    const dataPad = (4 - (filesize % 4)) % 4;
    pos = dataEnd + dataPad;

    if (nameBuf.toString('utf8') === 'TRAILER!!!') {
      sawTrailer = true;
      break;
    }

    if (isCrc !== expectCrc) {
      throw new Error(`oracle cpio format mismatch: isCrc=${isCrc} expectCrc=${expectCrc}`);
    }
    const dataBuf = blk.subarray(dataStart, dataEnd);
    if (expectCrc) {
      const actual = cpioChecksum32(dataBuf);
      if (actual !== checksum) {
        throw new Error(`oracle cpio crc mismatch: expected ${checksum} actual ${actual}`);
      }
    }

    count += 1n;
    h = mix(h, nameBuf.length);
    h = foldBytes(h, nameBuf);
    h = mix(h, ino);
    h = mix(h, mode);
    h = mix(h, uid);
    h = mix(h, gid);
    h = mix(h, nlink);
    h = mix(h, mtime);
    h = mix(h, filesize);
    h = mix(h, devMajor);
    h = mix(h, devMinor);
    h = mix(h, rdevMajor);
    h = mix(h, rdevMinor);
    h = mix(h, expectCrc ? checksum : 0);
    h = foldBytes(h, dataBuf);
  }

  if (!sawTrailer || pos !== blk.length) {
    throw new Error(`oracle cpio trailer/len mismatch: sawTrailer=${sawTrailer} pos=${pos} len=${blk.length}`);
  }
  h = mix(h, expectCrc ? 2 : 1);
  h = mix(h, count);
  return { h, count: Number(count) };
}

function runOracle(fixture) {
  let pos = 0;
  const blocks = [];
  for (let b = 0; b < 4; b++) {
    const len = fixture.readUInt32BE(pos);
    pos += 4;
    blocks.push(fixture.subarray(pos, pos + len));
    pos += len;
  }
  if (pos !== fixture.length) throw new Error('oracle trailing bytes');

  let h = FNV_OFFSET;
  const r0 = oracleDecodeAr(blocks[0], 1, h);
  h = r0.h;
  const r1 = oracleDecodeAr(blocks[1], 2, h);
  h = r1.h;
  const r2 = oracleDecodeCpio(blocks[2], false, h);
  h = r2.h;
  const r3 = oracleDecodeCpio(blocks[3], true, h);
  h = r3.h;

  const totalEntries = r0.count + r1.count + r2.count + r3.count;
  h = mix(h, totalEntries);
  return { checksum: h, counts: [r0.count, r1.count, r2.count, r3.count], totalEntries };
}

function main() {
  const rng = makeRng(0x144a_cb10);
  const blk0 = buildGnuArBlock(rng);
  const blk1 = buildBsdArBlock(rng);
  const blk2 = buildCpioNewcBlock(rng);
  const blk3 = buildCpioCrcBlock(rng);

  const frame = (buf) => {
    const hdr = Buffer.allocUnsafe(4);
    hdr.writeUInt32BE(buf.length, 0);
    return Buffer.concat([hdr, buf]);
  };

  const fixture = Buffer.concat([frame(blk0), frame(blk1), frame(blk2), frame(blk3)]);
  writeFileSync(OUT_PATH, fixture);

  const sha256 = createHash('sha256').update(fixture).digest('hex');
  const oracle = runOracle(fixture);

  console.log(`wrote ${OUT_PATH}`);
  console.log(`total_bytes: ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
  console.log(`  block 0 (GNU ar):     ${blk0.length} B (${oracle.counts[0]} entries)`);
  console.log(`  block 1 (BSD ar):     ${blk1.length} B (${oracle.counts[1]} entries)`);
  console.log(`  block 2 (cpio Newc):  ${blk2.length} B (${oracle.counts[2]} entries)`);
  console.log(`  block 3 (cpio CRC):   ${blk3.length} B (${oracle.counts[3]} entries)`);
  console.log(`total_entries: ${oracle.totalEntries}`);
  console.log(`sha256: ${sha256}`);
  console.log(`oracle_fnv1a_hex: 0x${oracle.checksum.toString(16).padStart(16, '0')}`);
  console.log(`oracle_fnv1a_dec: ${oracle.checksum.toString(10)}`);
}

main();
