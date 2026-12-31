#!/usr/bin/env node
// Deterministic Microsoft Cabinet (.cab, MS-CAB v1.3) benchmark fixture generator.
// Emits _bench/154-cab-archive/fixture.bin as 2 u32-BE length-prefixed .cab archives:
//   0) Uncompressed (None): 2 folders, 24 files (~90 KiB) with exact CSUMCompute checksums
//   1) Solid MSZIP (DEFLATE "CK"): 3 folders, 30 files (~90 KiB compressed / ~280 KiB uncompressed)
// Total: 5 folders, 54 files (~180 KiB compressed / ~370 KiB uncompressed).
// Zero Math.random(), zero Date.now() — 100% bit-for-bit deterministic across runs.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// ---------------------------------------------------------------------------
// Deterministic xorshift64* PRNG (BigInt)
// ---------------------------------------------------------------------------
const MASK64 = 0xFFFFFFFFFFFFFFFFn;
class Rng {
  constructor(seed) {
    this.state = BigInt(seed) & MASK64;
    if (this.state === 0n) this.state = 0x9E3779B97F4A7C15n;
  }
  nextU64() {
    let x = this.state;
    x ^= (x >> 12n) & MASK64;
    x ^= (x << 25n) & MASK64;
    x ^= (x >> 27n) & MASK64;
    this.state = x & MASK64;
    return (this.state * 0x2545F4914F6CDD1Dn) & MASK64;
  }
  nextU32() {
    return Number((this.nextU64() >> 32n) & 0xFFFFFFFFn);
  }
  nextByte() {
    return this.nextU32() & 0xFF;
  }
  pick(arr) {
    return arr[this.nextU32() % arr.length];
  }
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Reference Oracle (identical to Blood & Rust kernels)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;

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

// ---------------------------------------------------------------------------
// MS-CAB CSUMCompute 32-bit XOR Checksum (MS-CAB v1.3 §3.4)
// ---------------------------------------------------------------------------
function csumCompute(buf, seed = 0) {
  let v = seed >>> 0;
  let i = 0;
  const n = buf.length;
  while (i + 4 <= n) {
    const w = (buf[i] | (buf[i + 1] << 8) | (buf[i + 2] << 16) | (buf[i + 3] << 24)) >>> 0;
    v = (v ^ w) >>> 0;
    i += 4;
  }
  const rem = n - i;
  if (rem === 1) {
    v = (v ^ buf[i]) >>> 0;
  } else if (rem === 2) {
    v = (v ^ ((buf[i] << 8) | buf[i + 1])) >>> 0;
  } else if (rem === 3) {
    v = (v ^ ((buf[i] << 16) | (buf[i + 1] << 8) | buf[i + 2])) >>> 0;
  }
  return v >>> 0;
}

function cfdataChecksum(cbData, cbUncomp, payload) {
  const hdrWord = ((cbData & 0xFFFF) | ((cbUncomp & 0xFFFF) << 16)) >>> 0;
  return csumCompute(payload, hdrWord);
}

// ---------------------------------------------------------------------------
// MS-DOS Date & Time Encoding
// ---------------------------------------------------------------------------
function dosDate(year, month, day) {
  return (((year - 1980) & 0x7F) << 9) | ((month & 0x0F) << 5) | (day & 0x1F);
}
function dosTime(hour, minute, second) {
  return ((hour & 0x1F) << 11) | ((minute & 0x3F) << 5) | ((second >> 1) & 0x1F);
}

const ATTR_RDONLY = 0x01;
const ATTR_HIDDEN = 0x02;
const ATTR_SYSTEM = 0x04;
const ATTR_ARCH = 0x20;
const ATTR_EXEC = 0x40;
const ATTR_NAME_IS_UTF = 0x80;

const CTYPE_NONE = 0;
const CTYPE_MSZIP = 1;
const MAX_BLOCK_UNCOMP = 32768;

// ---------------------------------------------------------------------------
// Canonical MS-CAB v1.3 Builder
// ---------------------------------------------------------------------------
function buildCabinet({ setId, iCabinet, folders }) {
  const encodedFolders = [];
  const allFiles = [];

  for (let fi = 0; fi < folders.length; fi++) {
    const folder = folders[fi];
    const parts = [];
    let offsetInFolder = 0;

    for (const file of folder.files) {
      const nameBuf = Buffer.from(file.name, 'utf8');
      let attrs = file.attrs & 0xE7;
      for (const b of nameBuf) {
        if (b > 0x7F) {
          attrs |= ATTR_NAME_IS_UTF;
          break;
        }
      }
      allFiles.push({
        folderIndex: fi,
        folderOffset: offsetInFolder,
        name: file.name,
        nameBuf,
        data: file.data,
        date: file.date,
        time: file.time,
        attrs,
      });
      parts.push(file.data);
      offsetInFolder += file.data.length;
    }

    const concat = Buffer.concat(parts);
    const blocks = [];
    for (let pos = 0; pos < concat.length; pos += MAX_BLOCK_UNCOMP) {
      const chunk = concat.subarray(pos, Math.min(pos + MAX_BLOCK_UNCOMP, concat.length));
      let payload;
      if (folder.ctype === CTYPE_MSZIP) {
        const deflated = deflateRawSync(chunk, { level: 6 });
        if (deflated.length + 2 <= chunk.length + 7) {
          payload = Buffer.concat([Buffer.from('CK', 'ascii'), deflated]);
        } else {
          // Stored fallback: "CK" + BFINAL=1,BTYPE=0 + len + ~len + raw
          const hdr = Buffer.alloc(7);
          hdr[0] = 0x43;
          hdr[1] = 0x4B;
          hdr[2] = 0x01;
          hdr.writeUInt16LE(chunk.length, 3);
          hdr.writeUInt16LE(chunk.length ^ 0xFFFF, 5);
          payload = Buffer.concat([hdr, chunk]);
        }
      } else {
        payload = chunk;
      }
      const cbData = payload.length;
      const cbUncomp = chunk.length;
      const csum = cfdataChecksum(cbData, cbUncomp, payload);
      blocks.push({ csum, cbData, cbUncomp, payload });
    }

    encodedFolders.push({
      ctype: folder.ctype,
      blocks,
      uncompBytes: concat.length,
    });
  }

  const headerLen = 36;
  const foldersLen = encodedFolders.length * 8;
  const coffFiles = headerLen + foldersLen;

  let filesLen = 0;
  for (const f of allFiles) {
    filesLen += 16 + f.nameBuf.length + 1;
  }

  let curDataOff = coffFiles + filesLen;
  const folderDataOffsets = [];
  for (const ef of encodedFolders) {
    folderDataOffsets.push(curDataOff);
    for (const blk of ef.blocks) {
      curDataOff += 8 + blk.cbData;
    }
  }
  const totalSize = curDataOff;

  const out = Buffer.alloc(totalSize);
  let p = 0;

  // CFHEADER (36 B)
  out.write('MSCF', p, 'ascii'); p += 4;
  out.writeUInt32LE(0, p); p += 4;
  out.writeUInt32LE(totalSize, p); p += 4;
  out.writeUInt32LE(0, p); p += 4;
  out.writeUInt32LE(coffFiles, p); p += 4;
  out.writeUInt32LE(0, p); p += 4;
  out[p++] = 3; // versionMinor
  out[p++] = 1; // versionMajor
  out.writeUInt16LE(encodedFolders.length, p); p += 2;
  out.writeUInt16LE(allFiles.length, p); p += 2;
  out.writeUInt16LE(0, p); p += 2; // flags
  out.writeUInt16LE(setId, p); p += 2;
  out.writeUInt16LE(iCabinet, p); p += 2;

  // CFFOLDER[]
  for (let fi = 0; fi < encodedFolders.length; fi++) {
    const ef = encodedFolders[fi];
    out.writeUInt32LE(folderDataOffsets[fi], p); p += 4;
    out.writeUInt16LE(ef.blocks.length, p); p += 2;
    out.writeUInt16LE(ef.ctype, p); p += 2;
  }

  // CFFILE[]
  for (const f of allFiles) {
    out.writeUInt32LE(f.data.length, p); p += 4;
    out.writeUInt32LE(f.folderOffset, p); p += 4;
    out.writeUInt16LE(f.folderIndex, p); p += 2;
    out.writeUInt16LE(f.date, p); p += 2;
    out.writeUInt16LE(f.time, p); p += 2;
    out.writeUInt16LE(f.attrs, p); p += 2;
    f.nameBuf.copy(out, p); p += f.nameBuf.length;
    out[p++] = 0;
  }

  // CFDATA[][]
  for (const ef of encodedFolders) {
    for (const blk of ef.blocks) {
      out.writeUInt32LE(blk.csum, p); p += 4;
      out.writeUInt16LE(blk.cbData, p); p += 2;
      out.writeUInt16LE(blk.cbUncomp, p); p += 2;
      blk.payload.copy(out, p); p += blk.cbData;
    }
  }

  if (p !== totalSize) {
    throw new Error(`internal size mismatch: ${p} != ${totalSize}`);
  }
  return { bytes: out, encodedFolders, allFiles };
}

// ---------------------------------------------------------------------------
// Realistic Payload Generators (Firmware, Config, Logs, JSON, Source, Binary)
// ---------------------------------------------------------------------------
function makeFirmwareBlob(rng, size, tag) {
  const buf = Buffer.alloc(size);
  const hdr = Buffer.from(`FWIMG:${tag}:v1.3\0`, 'ascii');
  hdr.copy(buf, 0, 0, Math.min(hdr.length, size));
  for (let i = hdr.length; i < size; i++) {
    // Mix structured opcode-like words and PRNG bytes
    buf[i] = (i & 3) === 0 ? ((i >> 2) & 0xFF) : rng.nextByte();
  }
  return buf;
}

function makeConfigIni(rng, targetSize, section) {
  const keys = ['mode', 'threads', 'cache_kb', 'timeout_ms', 'retry', 'endpoint', 'level', 'driver'];
  const vals = ['release', 'fast', 'strict', '4096', '1500', 'enabled', 'pci_gen4', 'verified'];
  const chunks = [`[${section}]\n`];
  let len = chunks[0].length;
  let line = 0;
  while (len < targetSize) {
    const s = `${keys[line % keys.length]}_${line} = ${rng.pick(vals)}_${(rng.nextU32() & 0xFFFF).toString(16)}\n`;
    chunks.push(s);
    len += s.length;
    line++;
  }
  return Buffer.from(chunks.join('')).subarray(0, targetSize);
}

function makeStructuredJson(rng, targetSize, service) {
  // Semi-compressible JSON with unique hex IDs so MSZIP reaches ~3:1 ratio
  const states = ['healthy', 'degraded', 'warming', 'draining', 'active'];
  const regions = ['us-east-1', 'eu-west-1', 'sa-east-1', 'ap-northeast-1'];
  const parts = [`{"service":"${service}","records":[`];
  let len = parts[0].length;
  let idx = 0;
  while (len + 120 < targetSize) {
    const hexA = rng.nextU32().toString(16).padStart(8, '0');
    const hexB = rng.nextU32().toString(16).padStart(8, '0');
    const lat = 10 + (rng.nextU32() % 950);
    const sep = idx === 0 ? '' : ',';
    const rec = `${sep}{"id":"${hexA}-${hexB}","seq":${idx},"region":"${rng.pick(regions)}","state":"${rng.pick(states)}","p99_us":${lat}}`;
    parts.push(rec);
    len += rec.length;
    idx++;
  }
  parts.push(']}');
  const full = Buffer.from(parts.join(''));
  if (full.length >= targetSize) return full.subarray(0, targetSize);
  const pad = Buffer.alloc(targetSize, 0x20);
  full.copy(pad);
  pad[targetSize - 1] = 0x0A;
  return pad;
}

function makeServerLog(rng, targetSize, host) {
  const levels = ['INFO', 'WARN', 'DEBUG', 'TRACE'];
  const paths = ['/api/v2/bundles', '/api/v2/verify', '/healthz', '/metrics/cab', '/v1/packages'];
  const parts = [];
  let len = 0;
  let seq = 1000;
  while (len < targetSize) {
    const req = rng.nextU32().toString(16).padStart(8, '0');
    const tok = rng.nextU32().toString(16).padStart(8, '0');
    const ms = (rng.nextU32() % 420) + 1;
    const line = `2026-12-31T05:${String(seq % 60).padStart(2, '0')}:${String((seq * 7) % 60).padStart(2, '0')}Z ${rng.pick(levels)} ${host} req=${req}${tok} path=${rng.pick(paths)} status=200 dur_ms=${ms}\n`;
    parts.push(line);
    len += line.length;
    seq++;
  }
  return Buffer.from(parts.join('')).subarray(0, targetSize);
}

function makeMixedBinaryTable(rng, targetSize) {
  // Structured 32-byte records: 12-byte repeating header/schema + 20-byte high-entropy payload (~2.2:1)
  const buf = Buffer.alloc(targetSize);
  for (let off = 0; off < targetSize; off += 32) {
    const recLen = Math.min(32, targetSize - off);
    for (let j = 0; j < recLen; j++) {
      if (j < 12) {
        buf[off + j] = (j === 0 ? 0xCA : j === 1 ? 0xB1 : ((off >> 5) + j) & 0x0F);
      } else {
        buf[off + j] = rng.nextByte();
      }
    }
  }
  return buf;
}

function makeSourceFile(rng, targetSize, modName) {
  const parts = [`// Generated driver module: ${modName}\n`];
  let len = parts[0].length;
  let fnIdx = 0;
  while (len < targetSize) {
    const c1 = rng.nextU32().toString(16).padStart(8, '0');
    const c2 = rng.nextU32().toString(16).padStart(8, '0');
    const fn = `pub fn dispatch_${fnIdx}(acc: u64, x: u32) -> u64 { let k = 0x${c1}u64 ^ 0x${c2}u64; ((acc ^ x.to_u64()) + k) ^ (k >> 7) }\n`;
    parts.push(fn);
    len += fn.length;
    fnIdx++;
  }
  return Buffer.from(parts.join('')).subarray(0, targetSize);
}

// ---------------------------------------------------------------------------
// Build Both Cabinets
// ---------------------------------------------------------------------------
const rng = new Rng(0x00154CAB20261231n);

// Cabinet 0: Uncompressed (None), 2 folders, 24 files (~90 KiB total)
const noneSizesF0 = [128, 384, 1024, 2304, 4096, 6144, 8192, 5120, 7680, 4608, 3584, 2048]; // 45,296 B
const noneSizesF1 = [256, 768, 1536, 3072, 4608, 7168, 8192, 6656, 4096, 3584, 2816, 2048]; // 44,800 B
const attrCycle = [
  ATTR_ARCH,
  ATTR_ARCH | ATTR_RDONLY,
  ATTR_ARCH | ATTR_SYSTEM,
  ATTR_ARCH | ATTR_HIDDEN,
  ATTR_ARCH | ATTR_EXEC,
  ATTR_RDONLY | ATTR_SYSTEM | ATTR_ARCH,
];

const cab0Folder0Files = noneSizesF0.map((sz, i) => ({
  name: i === 5 ? `fw/módulo_${i}.bin` : `fw/stage_${String(i).padStart(2, '0')}.bin`,
  data: makeFirmwareBlob(rng, sz, `F0_${i}`),
  date: dosDate(2025, 1 + (i % 12), 1 + (i * 2) % 28),
  time: dosTime(8 + (i % 12), (i * 7) % 60, (i * 4) % 58),
  attrs: attrCycle[i % attrCycle.length],
}));

const cab0Folder1Files = noneSizesF1.map((sz, i) => ({
  name: `cfg/profile_${String(i).padStart(2, '0')}.ini`,
  data: makeConfigIni(rng, sz, `profile_${i}`),
  date: dosDate(2026, 1 + (i % 12), 2 + (i * 2) % 27),
  time: dosTime(10 + (i % 10), (i * 5) % 60, (i * 2) % 58),
  attrs: attrCycle[(i + 2) % attrCycle.length],
}));

const cab0 = buildCabinet({
  setId: 0x1540,
  iCabinet: 0,
  folders: [
    { ctype: CTYPE_NONE, files: cab0Folder0Files },
    { ctype: CTYPE_NONE, files: cab0Folder1Files },
  ],
});

// Cabinet 1: MSZIP solid-compressed, 3 folders × 10 files = 30 files (~280 KiB uncompressed -> ~95 KiB compressed)
// Each folder ~93.5 KiB uncompressed => 3 CFDATA blocks (32768 + 32768 + ~28000),
// with files deliberately straddling both 32768 and 65536 block boundaries!
const zipSizesF0 = [8500, 9200, 11400, 9800, 7600, 12300, 9100, 8800, 8200, 8600]; // 93,500 B
const zipSizesF1 = [7800, 10500, 11200, 8900, 10400, 9600, 11800, 7900, 8400, 7500]; // 94,000 B
const zipSizesF2 = [9100, 8700, 10200, 9500, 8800, 11000, 8600, 9300, 8900, 8400]; // 92,500 B

const cab1Folder0Files = zipSizesF0.map((sz, i) => ({
  name: i === 3 ? `logs/relatório_${i}.log` : `logs/service_${String(i).padStart(2, '0')}.log`,
  data: i % 3 === 0 ? makeStructuredJson(rng, sz, `svc-${i}`) : makeServerLog(rng, sz, `node-${i}`),
  date: dosDate(2026, 4 + (i % 8), 5 + i),
  time: dosTime(1 + i, 15 + i * 3, (i * 6) % 58),
  attrs: attrCycle[i % attrCycle.length],
}));

const cab1Folder1Files = zipSizesF1.map((sz, i) => ({
  name: `src/driver_${String(i).padStart(2, '0')}.blood`,
  data: i % 2 === 0 ? makeSourceFile(rng, sz, `drv_${i}`) : makeStructuredJson(rng, sz, `meta-${i}`),
  date: dosDate(2026, 6 + (i % 6), 10 + i),
  time: dosTime(12 + (i % 10), 4 + i * 4, (i * 4) % 58),
  attrs: attrCycle[(i + 1) % attrCycle.length],
}));

const cab1Folder2Files = zipSizesF2.map((sz, i) => ({
  name: `data/table_${String(i).padStart(2, '0')}.dat`,
  data: i % 2 === 0 ? makeMixedBinaryTable(rng, sz) : makeServerLog(rng, sz, `edge-${i}`),
  date: dosDate(2026, 9 + (i % 4), 12 + i),
  time: dosTime(6 + i, 20 + i * 2, (i * 2) % 58),
  attrs: attrCycle[(i + 3) % attrCycle.length],
}));

const cab1 = buildCabinet({
  setId: 0x1541,
  iCabinet: 0,
  folders: [
    { ctype: CTYPE_MSZIP, files: cab1Folder0Files },
    { ctype: CTYPE_MSZIP, files: cab1Folder1Files },
    { ctype: CTYPE_MSZIP, files: cab1Folder2Files },
  ],
});

// ---------------------------------------------------------------------------
// Frame Both Cabinets with u32 BE Lengths & Compute Exact FNV-1a Oracle
// ---------------------------------------------------------------------------
function u32be(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

const fixture = Buffer.concat([
  u32be(cab0.bytes.length),
  cab0.bytes,
  u32be(cab1.bytes.length),
  cab1.bytes,
]);

writeFileSync(OUT_PATH, fixture);

// Compute exact FNV-1a 64-bit oracle matching Blood & Rust kernels
function foldCabinetOracle(h0, setId, iCab, cabObj) {
  let h = h0;
  h = mix(h, setId);
  h = mix(h, iCab);
  h = mix(h, cabObj.encodedFolders.length);
  let cabFiles = 0;
  for (let fi = 0; fi < cabObj.encodedFolders.length; fi++) {
    const ef = cabObj.encodedFolders[fi];
    h = mix(h, ef.ctype);
    h = mix(h, ef.blocks.length);
    for (const f of cabObj.allFiles) {
      if (f.folderIndex !== fi) continue;
      h = mix(h, f.nameBuf.length);
      h = foldBytes(h, f.nameBuf);
      h = mix(h, f.data.length);
      h = mix(h, f.attrs);
      h = foldBytes(h, f.data);
      cabFiles++;
    }
  }
  h = mix(h, cabFiles);
  return { h, cabFiles };
}

let oracle = FNV_OFFSET;
let totalFiles = 0;
const r0 = foldCabinetOracle(oracle, 0x1540, 0, cab0);
oracle = r0.h;
totalFiles += r0.cabFiles;
const r1 = foldCabinetOracle(oracle, 0x1541, 0, cab1);
oracle = r1.h;
totalFiles += r1.cabFiles;
oracle = mix(oracle, totalFiles);

const sha256 = createHash('sha256').update(fixture).digest('hex');
const cab0Uncomp = cab0.encodedFolders.reduce((a, f) => a + f.uncompBytes, 0);
const cab1Uncomp = cab1.encodedFolders.reduce((a, f) => a + f.uncompBytes, 0);

console.log(`fixture.bin written: ${OUT_PATH}`);
console.log(`  total size     : ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  SHA-256        : ${sha256}`);
console.log(`  cab0 (None)    : ${cab0.bytes.length} B raw / ${cab0Uncomp} B uncomp, ${cab0.encodedFolders.length} folders, ${cab0.allFiles.length} files, blocks=${cab0.encodedFolders.map(f => f.blocks.length).join('+')}`);
console.log(`  cab1 (MsZip)   : ${cab1.bytes.length} B raw / ${cab1Uncomp} B uncomp, ${cab1.encodedFolders.length} folders, ${cab1.allFiles.length} files, blocks=${cab1.encodedFolders.map(f => f.blocks.length).join('+')}`);
console.log(`  total files    : ${totalFiles}, total uncomp: ${cab0Uncomp + cab1Uncomp} bytes (${((cab0Uncomp + cab1Uncomp) / 1024).toFixed(2)} KiB)`);
console.log(`  FNV-1a oracle  : 0x${oracle.toString(16).padStart(16, '0')} (${oracle.toString(10)})`);
