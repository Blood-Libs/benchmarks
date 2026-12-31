#!/usr/bin/env node
// Deterministic Microsoft Windows Installer (.msi) benchmark fixture generator
// + independent raw-bytes wire oracle (FNV-1a 64-bit).
//
// Zero Math.random(), zero wall-clock calls -> 100% bit-for-bit reproducible.
// Produces a canonical MS-CFB v3 (.msi) installer (~235 KiB) containing:
// - Full \x05SummaryInformation OLE Property Set (UTF-8, arch x64, lang 1033)
// - _StringPool + _StringData (UTF-8, 16-bit refs)
// - _Tables + _Columns + 10 standard Windows Installer tables (1,215 user rows / 1,280 total rows)
//   covering Int16, Int32, negative ints, NULLs, and localizable/nullable/PK strings
// - 3 embedded binary streams (1 mini-stream < 4096 B + 2 multi-sector regular streams >= 4096 B)
// 100% compatible with Windows msiexec, Rust `msi 0.11.1`, and Blood `msi_installer`.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, 'fixture.bin');

// ---------------------------------------------------------------------------
// Deterministic xorshift32 PRNG (fixed seed)
// ---------------------------------------------------------------------------
let rngState = 0x230A_51E7 >>> 0;
function nextU32() {
  let x = rngState;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}

function makeDeterministicPayload(len, seed) {
  const buf = Buffer.alloc(len);
  let s = seed >>> 0;
  for (let i = 0; i < len; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    buf[i] = ((s >>> 24) ^ (i & 0xff)) & 0xff;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// MSI 6-bit Compressed Stream Name Codec
// ---------------------------------------------------------------------------
const TABLE_PREFIX = 0x4840;

function toB64(cp) {
  if (cp >= 48 && cp <= 57) return cp - 48;
  if (cp >= 65 && cp <= 90) return 10 + (cp - 65);
  if (cp >= 97 && cp <= 122) return 36 + (cp - 97);
  if (cp === 46) return 62; // '.'
  if (cp === 95) return 63; // '_'
  return -1;
}

function fromB64(v) {
  if (v < 10) return String.fromCharCode(48 + v);
  if (v < 36) return String.fromCharCode(65 + v - 10);
  if (v < 62) return String.fromCharCode(97 + v - 36);
  return v === 62 ? '.' : '_';
}

function encodeStreamNameUtf16Units(name, isTable) {
  const units = [];
  if (isTable) units.push(TABLE_PREFIX);
  let i = 0;
  while (i < name.length) {
    const c1 = name.charCodeAt(i);
    const v1 = toB64(c1);
    if (v1 >= 0) {
      if (i + 1 < name.length) {
        const v2 = toB64(name.charCodeAt(i + 1));
        if (v2 >= 0) {
          units.push(0x3800 + (v2 << 6) + v1);
          i += 2;
          continue;
        }
      }
      units.push(0x4800 + v1);
      i += 1;
    } else {
      units.push(c1);
      i += 1;
    }
  }
  if (units.length > 31) {
    throw new Error(`Encoded stream name too long (${units.length} > 31): ${name}`);
  }
  return units;
}

function decodeStreamNameUtf16Units(units) {
  let isTable = false;
  let idx = 0;
  if (units.length > 0 && units[0] === TABLE_PREFIX) {
    isTable = true;
    idx = 1;
  }
  let out = '';
  for (; idx < units.length; idx++) {
    const u = units[idx];
    if (u >= 0x3800 && u < 0x4800) {
      const v = u - 0x3800;
      out += fromB64(v & 0x3f);
      out += fromB64(v >> 6);
    } else if (u >= 0x4800 && u < 0x4840) {
      out += fromB64(u - 0x4800);
    } else {
      out += String.fromCharCode(u);
    }
  }
  return { name: out, isTable };
}

function asciiToUtf16Units(s) {
  const units = [];
  for (let i = 0; i < s.length; i++) units.push(s.charCodeAt(i));
  return units;
}

// ---------------------------------------------------------------------------
// MS-CFB v3 Canonical Container Builder (512B sectors, balanced Red-Black BST)
// ---------------------------------------------------------------------------
const CFB_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const INSTALLER_CLSID = Buffer.from([
  0x84, 0x10, 0x0c, 0x00, 0x00, 0x00, 0x00, 0x00,
  0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46,
]);
const NO_STREAM = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
const FREESECT = 0xffffffff;

function cfbUpperU16(u) {
  if (u >= 97 && u <= 122) return u - 32;
  return u;
}

function cfbCompareUnits(a, b) {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  for (let i = 0; i < a.length; i++) {
    const au = cfbUpperU16(a[i]);
    const bu = cfbUpperU16(b[i]);
    if (au !== bu) return au < bu ? -1 : 1;
  }
  return 0;
}

function bstMaxDepth(count) {
  if (count <= 1) return 0;
  const mid = count >> 1;
  return 1 + Math.max(bstMaxDepth(mid), bstMaxDepth(count - mid - 1));
}

function buildCfbV3(rootClsid, rawStreams) {
  const streams = rawStreams.map((s) => ({
    units: s.units,
    data: s.data,
    startSector: ENDOFCHAIN,
    left: NO_STREAM,
    right: NO_STREAM,
    color: 1,
  }));
  streams.sort((a, b) => cfbCompareUnits(a.units, b.units));

  const maxDepth = bstMaxDepth(streams.length);
  function buildRb(lo, hi, depth) {
    if (lo >= hi) return NO_STREAM;
    const mid = lo + ((hi - lo) >> 1);
    streams[mid].left = buildRb(lo, mid, depth + 1);
    streams[mid].right = buildRb(mid + 1, hi, depth + 1);
    streams[mid].color = maxDepth > 0 && depth === maxDepth ? 0 : 1;
    return mid + 1;
  }
  const rootChild = buildRb(0, streams.length, 0);

  // Pack mini-streams (< 4096 B, > 0 B)
  const minifat = [];
  const miniChunks = [];
  for (const st of streams) {
    const len = st.data.length;
    if (len > 0 && len < 4096) {
      const startMs = minifat.length;
      st.startSector = startMs;
      const nMs = (len + 63) >> 6;
      for (let m = 0; m < nMs; m++) {
        minifat.push(m + 1 < nMs ? startMs + m + 1 : ENDOFCHAIN);
      }
      miniChunks.push(st.data);
      const pad = (nMs << 6) - len;
      if (pad > 0) miniChunks.push(Buffer.alloc(pad));
    }
  }
  const miniData = Buffer.concat(miniChunks);

  const numDirSecs = Math.ceil((1 + streams.length) / 4);
  const numMiniFatSecs = minifat.length === 0 ? 0 : Math.ceil(minifat.length / 128);
  const numMiniStreamSecs = miniData.length === 0 ? 0 : Math.ceil(miniData.length / 512);

  const fat = [];
  const firstDirSec = 0;
  for (let d = 0; d < numDirSecs; d++) fat.push(d + 1 < numDirSecs ? d + 1 : ENDOFCHAIN);

  const firstMiniFatSec = numMiniFatSecs === 0 ? ENDOFCHAIN : fat.length;
  for (let i = 0; i < numMiniFatSecs; i++) {
    const cur = fat.length;
    fat.push(i + 1 < numMiniFatSecs ? cur + 1 : ENDOFCHAIN);
  }

  const rootStartSec = numMiniStreamSecs === 0 ? ENDOFCHAIN : fat.length;
  for (let i = 0; i < numMiniStreamSecs; i++) {
    const cur = fat.length;
    fat.push(i + 1 < numMiniStreamSecs ? cur + 1 : ENDOFCHAIN);
  }

  for (const st of streams) {
    const len = st.data.length;
    if (len >= 4096) {
      const startS = fat.length;
      st.startSector = startS;
      const nSec = (len + 511) >> 9;
      for (let s = 0; s < nSec; s++) {
        const cur = fat.length;
        fat.push(s + 1 < nSec ? cur + 1 : ENDOFCHAIN);
      }
    }
  }

  const baseSecs = fat.length;
  let numFatSecs = 1;
  let numDifatSecs = 0;
  for (;;) {
    const total = baseSecs + numFatSecs + numDifatSecs;
    const nf = Math.ceil(total / 128);
    const nd = nf <= 109 ? 0 : Math.ceil((nf - 109) / 127);
    if (nf === numFatSecs && nd === numDifatSecs) break;
    numFatSecs = nf;
    numDifatSecs = nd;
  }

  const firstFatSec = fat.length;
  for (let i = 0; i < numFatSecs; i++) fat.push(FATSECT);
  const firstDifatSec = numDifatSecs === 0 ? ENDOFCHAIN : fat.length;
  for (let i = 0; i < numDifatSecs; i++) fat.push(DIFSECT);

  const out = Buffer.alloc((fat.length + 1) * 512);
  CFB_MAGIC.copy(out, 0);
  out.writeUInt16LE(0x003e, 24);
  out.writeUInt16LE(3, 26);
  out.writeUInt16LE(0xfffe, 28);
  out.writeUInt16LE(9, 30);
  out.writeUInt16LE(6, 32);
  out.writeUInt32LE(0, 40); // num_dir_sectors MUST be 0 in V3
  out.writeUInt32LE(numFatSecs, 44);
  out.writeUInt32LE(firstDirSec, 48);
  out.writeUInt32LE(0, 52);
  out.writeUInt32LE(4096, 56);
  out.writeUInt32LE(firstMiniFatSec >>> 0, 60);
  out.writeUInt32LE(numMiniFatSecs, 64);
  out.writeUInt32LE(firstDifatSec >>> 0, 68);
  out.writeUInt32LE(numDifatSecs, 72);
  for (let i = 0; i < 109; i++) {
    out.writeUInt32LE((i < numFatSecs ? firstFatSec + i : FREESECT) >>> 0, 76 + i * 4);
  }

  function writeDirEntry(slotIdx, units, objType, color, left, right, child, clsid, startSec, slen) {
    const off = (firstDirSec + 1) * 512 + slotIdx * 128;
    for (let i = 0; i < units.length; i++) out.writeUInt16LE(units[i], off + i * 2);
    out.writeUInt16LE((units.length + 1) * 2, off + 64);
    out[off + 66] = objType;
    out[off + 67] = color;
    out.writeUInt32LE(left >>> 0, off + 68);
    out.writeUInt32LE(right >>> 0, off + 72);
    out.writeUInt32LE(child >>> 0, off + 76);
    if (clsid) clsid.copy(out, off + 80);
    out.writeUInt32LE(startSec >>> 0, off + 116);
    out.writeBigUInt64LE(BigInt(slen), off + 120);
  }

  writeDirEntry(0, asciiToUtf16Units('Root Entry'), 5, 1, NO_STREAM, NO_STREAM, rootChild, rootClsid, rootStartSec, miniData.length);
  for (let i = 0; i < streams.length; i++) {
    const st = streams[i];
    writeDirEntry(i + 1, st.units, 2, st.color, st.left, st.right, NO_STREAM, null, st.startSector, st.data.length);
  }
  const dirCap = numDirSecs * 4;
  for (let pad = 1 + streams.length; pad < dirCap; pad++) {
    const off = (firstDirSec + 1) * 512 + pad * 128;
    out.writeUInt32LE(NO_STREAM >>> 0, off + 68);
    out.writeUInt32LE(NO_STREAM >>> 0, off + 72);
    out.writeUInt32LE(NO_STREAM >>> 0, off + 76);
  }

  if (numMiniFatSecs > 0) {
    const base = (firstMiniFatSec + 1) * 512;
    for (let i = 0; i < numMiniFatSecs * 128; i++) {
      out.writeUInt32LE((i < minifat.length ? minifat[i] : FREESECT) >>> 0, base + i * 4);
    }
  }
  if (miniData.length > 0) {
    miniData.copy(out, (rootStartSec + 1) * 512);
  }
  for (const st of streams) {
    if (st.data.length >= 4096) {
      st.data.copy(out, (st.startSector + 1) * 512);
    }
  }
  const fatBase = (firstFatSec + 1) * 512;
  for (let i = 0; i < numFatSecs * 128; i++) {
    out.writeUInt32LE((i < fat.length ? fat[i] : FREESECT) >>> 0, fatBase + i * 4);
  }
  if (numDifatSecs > 0) {
    let fatCur = 109;
    for (let d = 0; d < numDifatSecs; d++) {
      const db = (firstDifatSec + d + 1) * 512;
      for (let s = 0; s < 127; s++) {
        out.writeUInt32LE((fatCur < numFatSecs ? firstFatSec + fatCur++ : FREESECT) >>> 0, db + s * 4);
      }
      out.writeUInt32LE((d + 1 < numDifatSecs ? firstDifatSec + d + 1 : ENDOFCHAIN) >>> 0, db + 127 * 4);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// SummaryInformation OLE Property Set Builder
// ---------------------------------------------------------------------------
const SUMMARY_FMTID = Buffer.from([
  0xe0, 0x85, 0x9f, 0xf2, 0xf9, 0x4f, 0x68, 0x10,
  0xab, 0x91, 0x08, 0x00, 0x2b, 0x27, 0xb3, 0xd9,
]);

function encodePropLpstr(s) {
  const raw = Buffer.from(s, 'utf8');
  const lenWithNul = raw.length + 1;
  const padded = (lenWithNul + 3) & ~3;
  const b = Buffer.alloc(8 + padded);
  b.writeUInt32LE(30, 0); // VT_LPSTR
  b.writeUInt32LE(lenWithNul, 4);
  raw.copy(b, 8);
  return b;
}

function encodePropI2(u16) {
  const b = Buffer.alloc(8);
  b.writeUInt32LE(2, 0);
  b.writeUInt16LE(u16 & 0xffff, 4);
  return b;
}

function encodePropI4(i32) {
  const b = Buffer.alloc(8);
  b.writeUInt32LE(3, 0);
  b.writeInt32LE(i32, 4);
  return b;
}

function encodePropFileTime(ftBigInt) {
  const b = Buffer.alloc(12);
  b.writeUInt32LE(64, 0);
  b.writeBigUInt64LE(ftBigInt, 4);
  return b;
}

function buildSummaryInfo(propsList) {
  const numProps = propsList.length;
  let secSize = 8 + 8 * numProps;
  const offsets = [];
  for (const p of propsList) {
    offsets.push(secSize);
    secSize += p.body.length;
  }
  const out = Buffer.alloc(48 + secSize);
  out.writeUInt16LE(0xfffe, 0);
  out.writeUInt16LE(0, 2);
  out.writeUInt16LE(10, 4);
  out.writeUInt16LE(2, 6);
  out.writeUInt32LE(1, 24);
  SUMMARY_FMTID.copy(out, 28);
  out.writeUInt32LE(48, 44);
  out.writeUInt32LE(secSize, 48);
  out.writeUInt32LE(numProps, 52);
  for (let i = 0; i < numProps; i++) {
    out.writeUInt32LE(propsList[i].pid, 56 + i * 8);
    out.writeUInt32LE(offsets[i], 60 + i * 8);
    propsList[i].body.copy(out, 48 + offsets[i]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// MSI Relational Schema, StringPool & Transposed Columnar Table Encoder
// ---------------------------------------------------------------------------
class MsiStringPool {
  constructor() {
    this.entries = []; // { text, refcount }
    this.map = new Map();
  }
  incref(text) {
    const existing = this.map.get(text);
    if (existing !== undefined) {
      const e = this.entries[existing - 1];
      if (e.refcount < 0xffff) {
        e.refcount++;
        return existing;
      }
    }
    const id = this.entries.length + 1;
    this.entries.push({ text, refcount: 1 });
    this.map.set(text, id);
    return id;
  }
  encode() {
    const poolBuf = Buffer.alloc(4 + this.entries.length * 4);
    poolBuf.writeUInt32LE(65001, 0); // UTF-8, 16-bit string refs
    const dataChunks = [];
    for (let i = 0; i < this.entries.length; i++) {
      const raw = Buffer.from(this.entries[i].text, 'utf8');
      if (raw.length > 65535) throw new Error('unexpected >64K string in fixture');
      poolBuf.writeUInt16LE(raw.length, 4 + i * 4);
      poolBuf.writeUInt16LE(this.entries[i].refcount, 6 + i * 4);
      dataChunks.push(raw);
    }
    return { poolBuf, dataBuf: Buffer.concat(dataChunks) };
  }
}

function colBitfield(col) {
  let bits = 0x0100; // COL_VALID_BIT
  if (col.type === 'Int16') bits |= 0x0002 | 0x0400;
  else if (col.type === 'Int32') bits |= 0x0004;
  else if (col.type === 'Str') bits |= 0x0800 | (col.maxLen & 0xff) | 0x0400;
  else if (col.type === 'Binary') bits |= 0x0800;
  if (col.localizable) bits |= 0x0200;
  if (col.nullable) bits |= 0x1000;
  if (col.pk) bits |= 0x2000;
  return bits;
}

function compareVRef(a, b) {
  const ta = a === null ? 0 : typeof a === 'number' ? 1 : a.kind === 'str' ? 2 : 3;
  const tb = b === null ? 0 : typeof b === 'number' ? 1 : b.kind === 'str' ? 2 : 3;
  if (ta !== tb) return ta - tb;
  if (ta === 1) return a - b;
  if (ta === 2) return a.id - b.id;
  return 0;
}

function encodeTransposedTable(cols, rowsVref) {
  const sorted = rowsVref.slice().sort((r1, r2) => {
    for (let c = 0; c < cols.length; c++) {
      if (cols[c].type === 'Binary') continue;
      const d = compareVRef(r1[c], r2[c]);
      if (d !== 0) return d;
    }
    return 0;
  });
  const chunks = [];
  for (let c = 0; c < cols.length; c++) {
    const col = cols[c];
    const width = col.type === 'Int32' ? 4 : 2;
    const cb = Buffer.alloc(sorted.length * width);
    for (let r = 0; r < sorted.length; r++) {
      const v = sorted[r][c];
      if (col.type === 'Int16') {
        if (v === null) cb.writeUInt16LE(0, r * 2);
        else cb.writeUInt16LE(((v & 0xffff) ^ 0x8000) & 0xffff, r * 2);
      } else if (col.type === 'Int32') {
        if (v === null) cb.writeUInt32LE(0, r * 4);
        else cb.writeUInt32LE(((v >>> 0) ^ 0x80000000) >>> 0, r * 4);
      } else if (col.type === 'Str') {
        cb.writeUInt16LE(v === null ? 0 : v.id, r * 2);
      } else {
        cb.writeUInt16LE(1, r * 2);
      }
    }
    chunks.push(cb);
  }
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Generate Realistic 10-Table Windows Installer Package
// ---------------------------------------------------------------------------
function generateMsiFixture() {
  const pool = new MsiStringPool();

  const tables = [];
  function addTable(name, columns, rows) {
    tables.push({ name, columns, rows });
  }

  // 1. Property (40 rows)
  const propRows = [
    ['ProductName', 'Apex Workstation Suite 4.2'],
    ['ProductVersion', '4.2.1800'],
    ['Manufacturer', 'Blood-Libs'],
    ['ProductCode', '{4A8F2E10-7C31-4E5A-9B02-11D48C6F309A}'],
    ['UpgradeCode', '{91D0C4B2-5E18-4A92-B734-8E22F104C6D1}'],
    ['ProductLanguage', '1033'],
    ['ALLUSERS', '1'],
    ['ARPHELPLINK', 'https://example.org/docs/apex'],
    ['ARPURLINFOABOUT', 'https://example.org/apex'],
    ['ARPNOMODIFY', '0'],
    ['ARPNOREPAIR', '0'],
    ['INSTALLLEVEL', '100'],
    ['REBOOT', 'ReallySuppress'],
    ['MSIRESTARTMANAGERCONTROL', 'Disable'],
    ['MSIINSTALLPERUSER', '0'],
    ['SecureCustomProperties', 'WIX_UPGRADE_DETECTED;WIX_DOWNGRADE_DETECTED;INSTALLFOLDER'],
  ];
  for (let i = propRows.length; i < 40; i++) {
    propRows.push([
      `APEX_CFG_${String(i).padStart(2, '0')}`,
      `profile=release;tier=${i % 4};workers=${2 + (i % 8)};cache_mb=${64 * (1 + (i % 4))}`,
    ]);
  }
  addTable(
    'Property',
    [
      { name: 'Property', type: 'Str', maxLen: 72, pk: true },
      { name: 'Value', type: 'Str', maxLen: 0, localizable: true },
    ],
    propRows
  );

  // 2. Directory (60 rows)
  const dirRows = [
    ['TARGETDIR', null, 'SourceDir'],
    ['ProgramFiles64Folder', 'TARGETDIR', 'PFiles64'],
    ['ProgramMenuFolder', 'TARGETDIR', 'Programs'],
    ['CommonAppDataFolder', 'TARGETDIR', 'AppData'],
    ['INSTALLFOLDER', 'ProgramFiles64Folder', 'ApexSuite'],
    ['AppMenuDir', 'ProgramMenuFolder', 'ApexSuite'],
    ['BinDir', 'INSTALLFOLDER', 'bin'],
    ['LibDir', 'INSTALLFOLDER', 'lib'],
    ['PluginDir', 'INSTALLFOLDER', 'plugins'],
    ['DocsDir', 'INSTALLFOLDER', 'docs'],
    ['LocaleDir', 'INSTALLFOLDER', 'locale'],
    ['SamplesDir', 'INSTALLFOLDER', 'samples'],
  ];
  const parentDirs = ['BinDir', 'LibDir', 'PluginDir', 'DocsDir', 'LocaleDir', 'SamplesDir'];
  for (let i = dirRows.length; i < 60; i++) {
    const parent = parentDirs[i % parentDirs.length];
    dirRows.push([`SubDir_${String(i).padStart(2, '0')}`, parent, `mod_${String(i).padStart(2, '0')}`]);
  }
  addTable(
    'Directory',
    [
      { name: 'Directory', type: 'Str', maxLen: 72, pk: true },
      { name: 'Directory_Parent', type: 'Str', maxLen: 72, nullable: true },
      { name: 'DefaultDir', type: 'Str', maxLen: 255, localizable: true },
    ],
    dirRows
  );

  // 3. Feature (25 rows)
  const featRows = [
    ['CoreFeature', null, 'Core Runtime', 'Required Apex Workstation runtime binaries', 1, 1, 'INSTALLFOLDER', 0],
    ['CliTools', 'CoreFeature', 'CLI Tools', 'Command-line utilities and diagnostics', 3, 1, 'BinDir', 0],
    ['PluginsFeature', 'CoreFeature', 'Plugin Pack', 'First-party codec and format extensions', 5, 1, 'PluginDir', 8],
    ['DocsFeature', 'CoreFeature', 'Documentation', 'Offline HTML/Markdown technical manuals', 7, 10, 'DocsDir', 0],
    ['SamplesFeature', 'CoreFeature', 'Sample Projects', 'Starter templates and benchmarks', 9, 50, 'SamplesDir', 16],
  ];
  for (let i = featRows.length; i < 25; i++) {
    const pid = i % 2 === 0 ? 'PluginsFeature' : 'DocsFeature';
    featRows.push([
      `FeatExt_${String(i).padStart(2, '0')}`,
      pid,
      `Extension Module ${i}`,
      i % 5 === 0 ? null : `Optional workstation module #${i} with UTF-8 café notes`,
      i % 4 === 0 ? null : 10 + i * 2,
      i % 3 === 0 ? 1 : 100,
      `SubDir_${String(12 + (i % 48)).padStart(2, '0')}`,
      (i % 3) * 8,
    ]);
  }
  addTable(
    'Feature',
    [
      { name: 'Feature', type: 'Str', maxLen: 38, pk: true },
      { name: 'Feature_Parent', type: 'Str', maxLen: 38, nullable: true },
      { name: 'Title', type: 'Str', maxLen: 64, nullable: true, localizable: true },
      { name: 'Description', type: 'Str', maxLen: 255, nullable: true, localizable: true },
      { name: 'Display', type: 'Int16', nullable: true },
      { name: 'Level', type: 'Int16' },
      { name: 'Directory_', type: 'Str', maxLen: 72, nullable: true },
      { name: 'Attributes', type: 'Int16' },
    ],
    featRows
  );

  // 4. Component (220 rows)
  const compRows = [];
  for (let i = 0; i < 220; i++) {
    const hexA = ((0x10000000 + i * 0x13579) >>> 0).toString(16).toUpperCase().padStart(8, '0');
    const hexB = ((0x2000 + i * 37) & 0xffff).toString(16).toUpperCase().padStart(4, '0');
    const hexC = ((0x4000 + (i & 0x0fff)) & 0xffff).toString(16).toUpperCase().padStart(4, '0');
    const hexD = ((0x8000 + (i * 19)) & 0xffff).toString(16).toUpperCase().padStart(4, '0');
    const hexE = (0x100000000000 + i * 9973).toString(16).toUpperCase().padStart(12, '0');
    const dirName = i < 12 ? parentDirs[i % parentDirs.length] : `SubDir_${String(12 + (i % 48)).padStart(2, '0')}`;
    compRows.push([
      `Comp_${String(i).padStart(3, '0')}`,
      `{${hexA}-${hexB}-${hexC}-${hexD}-${hexE}}`,
      dirName,
      i % 7 === 0 ? 256 : 0, // 256 = msidbComponentAttributes64bit
      i % 9 === 0 ? 'VersionNT64 >= 603' : null,
      i % 11 === 0 ? null : `File_${String(i).padStart(3, '0')}`,
    ]);
  }
  addTable(
    'Component',
    [
      { name: 'Component', type: 'Str', maxLen: 72, pk: true },
      { name: 'ComponentId', type: 'Str', maxLen: 38, nullable: true },
      { name: 'Directory_', type: 'Str', maxLen: 72 },
      { name: 'Attributes', type: 'Int16' },
      { name: 'Condition', type: 'Str', maxLen: 255, nullable: true },
      { name: 'KeyPath', type: 'Str', maxLen: 72, nullable: true },
    ],
    compRows
  );

  // 5. FeatureComponents (240 rows)
  const fcRows = [];
  const fcSeen = new Set();
  for (let i = 0; i < 220; i++) {
    const feat = featRows[i % featRows.length][0];
    const comp = `Comp_${String(i).padStart(3, '0')}`;
    fcSeen.add(`${feat}|${comp}`);
    fcRows.push([feat, comp]);
  }
  for (let i = 0; i < 20; i++) {
    const feat = 'CoreFeature';
    const comp = `Comp_${String(10 + i * 7).padStart(3, '0')}`;
    const k = `${feat}|${comp}`;
    if (!fcSeen.has(k)) {
      fcSeen.add(k);
      fcRows.push([feat, comp]);
    }
  }
  addTable(
    'FeatureComponents',
    [
      { name: 'Feature_', type: 'Str', maxLen: 38, pk: true },
      { name: 'Component_', type: 'Str', maxLen: 72, pk: true },
    ],
    fcRows
  );

  // 6. File (260 rows)
  const exts = ['dll', 'exe', 'dat', 'json', 'toml', 'md', 'ico', 'bin'];
  const fileRows = [];
  for (let i = 0; i < 260; i++) {
    const ext = exts[i % exts.length];
    const isExe = ext === 'dll' || ext === 'exe';
    const size = 512 + ((nextU32() >>> 0) % 4_500_000);
    fileRows.push([
      `File_${String(i).padStart(3, '0')}`,
      `Comp_${String(i % 220).padStart(3, '0')}`,
      `APX${String(i).padStart(3, '0')}.${ext}|apex_module_${String(i).padStart(3, '0')}.${ext}`,
      size,
      isExe ? `4.2.${100 + (i % 900)}.0` : null,
      isExe ? '1033' : null,
      i % 6 === 0 ? null : 512, // msidbFileAttributesVital
      i + 1,
    ]);
  }
  addTable(
    'File',
    [
      { name: 'File', type: 'Str', maxLen: 72, pk: true },
      { name: 'Component_', type: 'Str', maxLen: 72 },
      { name: 'FileName', type: 'Str', maxLen: 255, localizable: true },
      { name: 'FileSize', type: 'Int32' },
      { name: 'Version', type: 'Str', maxLen: 72, nullable: true },
      { name: 'Language', type: 'Str', maxLen: 20, nullable: true },
      { name: 'Attributes', type: 'Int16', nullable: true },
      { name: 'Sequence', type: 'Int16' },
    ],
    fileRows
  );

  // 7. Registry (180 rows: exercises negative Int16 Root = -1 HKMU + 0..3 + NULL Name/Value)
  const regRows = [];
  const roots = [-1, 0, 1, 2, 3];
  for (let i = 0; i < 180; i++) {
    regRows.push([
      `Reg_${String(i).padStart(3, '0')}`,
      roots[i % roots.length],
      `Software\\Blood-Libs\\ApexSuite\\Section_${i % 18}`,
      i % 5 === 0 ? null : `Entry_${i}`,
      i % 7 === 0 ? null : i % 3 === 0 ? `#${1000 + i * 13}` : `[INSTALLFOLDER]bin\\apex_${i % 24}.dll`,
      `Comp_${String(i % 220).padStart(3, '0')}`,
    ]);
  }
  addTable(
    'Registry',
    [
      { name: 'Registry', type: 'Str', maxLen: 72, pk: true },
      { name: 'Root', type: 'Int16' },
      { name: 'Key', type: 'Str', maxLen: 255, localizable: true },
      { name: 'Name', type: 'Str', maxLen: 255, nullable: true, localizable: true },
      { name: 'Value', type: 'Str', maxLen: 0, nullable: true, localizable: true },
      { name: 'Component_', type: 'Str', maxLen: 72 },
    ],
    regRows
  );

  // 8. Shortcut (45 rows: negative IconIndex, NULLs, Int16)
  const scRows = [];
  for (let i = 0; i < 45; i++) {
    scRows.push([
      `Shortcut_${String(i).padStart(2, '0')}`,
      'AppMenuDir',
      `APEX${i}|Apex Tool ${i}`,
      `Comp_${String(i % 220).padStart(3, '0')}`,
      'CoreFeature',
      i % 3 === 0 ? null : `--profile=mode_${i % 5}`,
      i % 4 === 0 ? null : `Launch Apex Workstation Tool #${i}`,
      i % 6 === 0 ? null : 0,
      i % 2 === 0 ? 'Icon.AppIcon.ico' : null,
      i % 5 === 0 ? -1 : i % 4,
      i % 3 === 0 ? null : 1,
      'BinDir',
    ]);
  }
  addTable(
    'Shortcut',
    [
      { name: 'Shortcut', type: 'Str', maxLen: 72, pk: true },
      { name: 'Directory_', type: 'Str', maxLen: 72 },
      { name: 'Name', type: 'Str', maxLen: 128, localizable: true },
      { name: 'Component_', type: 'Str', maxLen: 72 },
      { name: 'Target', type: 'Str', maxLen: 72 },
      { name: 'Arguments', type: 'Str', maxLen: 255, nullable: true },
      { name: 'Description', type: 'Str', maxLen: 255, nullable: true, localizable: true },
      { name: 'Hotkey', type: 'Int16', nullable: true },
      { name: 'Icon_', type: 'Str', maxLen: 72, nullable: true },
      { name: 'IconIndex', type: 'Int16', nullable: true },
      { name: 'ShowCmd', type: 'Int16', nullable: true },
      { name: 'WkDir', type: 'Str', maxLen: 72, nullable: true },
    ],
    scRows
  );

  // 9. InstallExecuteSequence (90 rows: negative error/exit sequences -1..-4 + standard + NULL)
  const iesRows = [
    ['ExitDialog', null, -1],
    ['UserExit', null, -2],
    ['FatalError', null, -3],
    ['FilesInUse', null, -4],
    ['FindRelatedProducts', null, 25],
    ['AppSearch', null, 50],
    ['LaunchConditions', null, 100],
    ['ValidateProductID', null, 700],
    ['CostInitialize', null, 800],
    ['FileCost', null, 900],
    ['CostFinalize', null, 1000],
    ['InstallValidate', null, 1400],
    ['InstallInitialize', null, 1500],
    ['ProcessComponents', null, 1600],
    ['UnpublishFeatures', null, 1800],
    ['RemoveRegistryValues', null, 2600],
    ['RemoveShortcuts', null, 3200],
    ['RemoveFiles', null, 3500],
    ['InstallFiles', null, 4000],
    ['CreateShortcuts', null, 4500],
    ['WriteRegistryValues', null, 5000],
    ['RegisterUser', null, 6000],
    ['RegisterProduct', null, 6100],
    ['PublishFeatures', null, 6300],
    ['PublishProduct', null, 6400],
    ['InstallFinalize', null, 6600],
  ];
  for (let i = iesRows.length; i < 90; i++) {
    iesRows.push([
      `ApexStep_${String(i).padStart(2, '0')}`,
      i % 4 === 0 ? null : `NOT Installed AND APEX_CFG_00`,
      i % 9 === 0 ? null : 1650 + i * 35,
    ]);
  }
  addTable(
    'InstallExecuteSequence',
    [
      { name: 'Action', type: 'Str', maxLen: 72, pk: true },
      { name: 'Condition', type: 'Str', maxLen: 255, nullable: true },
      { name: 'Sequence', type: 'Int16', nullable: true },
    ],
    iesRows
  );

  // 10. CustomAction (55 rows: Int16 Type + Int32 positive & negative ExtendedType + NULL)
  const caRows = [];
  for (let i = 0; i < 55; i++) {
    const extType =
      i % 5 === 0
        ? null
        : i % 3 === 0
          ? -(1000 + i * 17321)
          : 0x0010_0000 + i * 4097;
    caRows.push([
      `CA_Action_${String(i).padStart(2, '0')}`,
      i % 2 === 0 ? 51 : 3073,
      i % 4 === 0 ? null : `File_${String(i % 40).padStart(3, '0')}`,
      i % 6 === 0 ? null : `INIT_STAGE_${i}=[INSTALLFOLDER]`,
      extType,
    ]);
  }
  addTable(
    'CustomAction',
    [
      { name: 'Action', type: 'Str', maxLen: 72, pk: true },
      { name: 'Type', type: 'Int16' },
      { name: 'Source', type: 'Str', maxLen: 72, nullable: true },
      { name: 'Target', type: 'Str', maxLen: 255, nullable: true },
      { name: 'ExtendedType', type: 'Int32', nullable: true },
    ],
    caRows
  );

  // Intern _Tables, _Columns, and all user table rows into StringPool
  const tablesVref = [];
  const columnsVref = [];
  const encodedUserTables = [];

  for (const t of tables) {
    tablesVref.push([{ kind: 'str', id: pool.incref(t.name) }]);
    for (let ci = 0; ci < t.columns.length; ci++) {
      const c = t.columns[ci];
      columnsVref.push([
        { kind: 'str', id: pool.incref(t.name) },
        ci + 1,
        { kind: 'str', id: pool.incref(c.name) },
        colBitfield(c),
      ]);
    }
    const vrefs = t.rows.map((row) =>
      row.map((val, ci) => {
        if (val === null) return null;
        const ct = t.columns[ci].type;
        if (ct === 'Str') return { kind: 'str', id: pool.incref(val) };
        if (ct === 'Binary') return { kind: 'bin' };
        return val;
      })
    );
    encodedUserTables.push({
      name: t.name,
      buf: encodeTransposedTable(t.columns, vrefs),
    });
  }

  const tablesColDef = [{ name: 'Name', type: 'Str', maxLen: 64, pk: true }];
  const columnsColDef = [
    { name: 'Table', type: 'Str', maxLen: 64, pk: true },
    { name: 'Number', type: 'Int16', pk: true },
    { name: 'Name', type: 'Str', maxLen: 64 },
    { name: 'Type', type: 'Int16' },
  ];

  const tablesBuf = encodeTransposedTable(tablesColDef, tablesVref);
  const columnsBuf = encodeTransposedTable(columnsColDef, columnsVref);
  const { poolBuf, dataBuf } = pool.encode();

  const summaryBuf = buildSummaryInfo([
    { pid: 1, body: encodePropI2(65001) }, // UTF-8
    { pid: 2, body: encodePropLpstr('Installation Database') },
    { pid: 3, body: encodePropLpstr('Apex Workstation Suite 4.2') },
    { pid: 4, body: encodePropLpstr('Blood-Libs') },
    { pid: 5, body: encodePropLpstr('Installer; MSI; Workstation') },
    { pid: 6, body: encodePropLpstr('Deterministic Windows Installer benchmark package') },
    { pid: 7, body: encodePropLpstr('x64;1033') },
    { pid: 8, body: encodePropLpstr('Blood-Libs Release Pipeline') },
    { pid: 9, body: encodePropLpstr('{4A8F2E10-7C31-4E5A-9B02-11D48C6F309A}') },
    { pid: 12, body: encodePropFileTime(133_800_000_000_000_000n) },
    { pid: 13, body: encodePropFileTime(133_800_000_000_000_000n) },
    { pid: 14, body: encodePropI4(500) },
    { pid: 15, body: encodePropI4(2) },
    { pid: 18, body: encodePropLpstr('Blood-Libs MSI Builder 1.0') },
    { pid: 19, body: encodePropI4(2) },
  ]);

  const cfbStreams = [
    { units: asciiToUtf16Units('\x05SummaryInformation'), data: summaryBuf },
    { units: encodeStreamNameUtf16Units('_StringPool', true), data: poolBuf },
    { units: encodeStreamNameUtf16Units('_StringData', true), data: dataBuf },
    { units: encodeStreamNameUtf16Units('_Tables', true), data: tablesBuf },
    { units: encodeStreamNameUtf16Units('_Columns', true), data: columnsBuf },
  ];

  for (const ut of encodedUserTables) {
    cfbStreams.push({
      units: encodeStreamNameUtf16Units(ut.name, true),
      data: ut.buf,
    });
  }

  // 3 embedded binary streams: 1 mini-stream (<4096 B) + 2 regular streams (>=4096 B)
  const binStreams = [
    { name: 'Icon.AppIcon.ico', data: makeDeterministicPayload(2816, 0x11223344) },
    { name: 'Binary.InstallBanner.bmp', data: makeDeterministicPayload(28672, 0x55667788) },
    { name: 'media1.cab', data: makeDeterministicPayload(106496, 0x99aabbcc) },
  ];
  for (const bs of binStreams) {
    cfbStreams.push({
      units: encodeStreamNameUtf16Units(bs.name, false),
      data: bs.data,
    });
  }

  const msiBytes = buildCfbV3(INSTALLER_CLSID, cfbStreams);
  return { msiBytes, numStrings: pool.entries.length, userTableCount: tables.length };
}

// ---------------------------------------------------------------------------
// Independent Raw-Bytes JS Wire Oracle (exact FNV-1a 64-bit parity check)
// ---------------------------------------------------------------------------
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
function foldOptStr(h, s) {
  if (s === null || s === undefined) return mix(h, 0n);
  const b = Buffer.from(s, 'utf8');
  h = mix(h, 1n);
  h = mix(h, BigInt(b.length));
  return foldBytes(h, b);
}
function foldOptI32(h, v) {
  if (v === null || v === undefined) return mix(h, 0n);
  h = mix(h, 1n);
  return mix(h, BigInt(v >>> 0));
}

function parseAndHashMsiOracle(buf) {
  // Parse CFB v3 header
  if (buf.length < 512 || !buf.subarray(0, 8).equals(CFB_MAGIC)) throw new Error('bad magic');
  const major = buf.readUInt16LE(26);
  const secLen = major === 3 ? 512 : 4096;
  const numFat = buf.readUInt32LE(44);
  const firstDir = buf.readUInt32LE(48);
  const firstMiniFat = buf.readUInt32LE(60);
  const numMiniFat = buf.readUInt32LE(64);
  const fatSectors = [];
  for (let i = 0; i < numFat; i++) fatSectors.push(buf.readUInt32LE(76 + i * 4));

  function fatNext(s) {
    const per = secLen / 4;
    const fsec = fatSectors[Math.floor(s / per)];
    return buf.readUInt32LE((fsec + 1) * secLen + (s % per) * 4);
  }
  function readRegChain(start, len) {
    const out = Buffer.alloc(len);
    let cur = start;
    let pos = 0;
    while (pos < len) {
      const take = Math.min(secLen, len - pos);
      buf.copy(out, pos, (cur + 1) * secLen, (cur + 1) * secLen + take);
      pos += take;
      if (pos < len) cur = fatNext(cur);
    }
    return out;
  }

  // Read directory sectors
  const dirChunks = [];
  let dc = firstDir;
  while (dc !== ENDOFCHAIN && dc <= 0xfffffffa) {
    dirChunks.push(buf.subarray((dc + 1) * secLen, (dc + 2) * secLen));
    dc = fatNext(dc);
  }
  const dirBuf = Buffer.concat(dirChunks);
  const rootStart = dirBuf.readUInt32LE(116);
  const rootLen = Number(dirBuf.readBigUInt64LE(120) & 0xffffffffn);
  const rootClsid = dirBuf.subarray(80, 96);
  const pkgTypeTag = rootClsid.equals(INSTALLER_CLSID) ? 1n : 0n;
  if (pkgTypeTag === 0n) throw new Error('bad clsid');

  const miniStream = rootLen > 0 ? readRegChain(rootStart, rootLen) : Buffer.alloc(0);
  const miniFatRaw = numMiniFat > 0 ? readRegChain(firstMiniFat, numMiniFat * secLen) : Buffer.alloc(0);
  function readMiniChain(start, len) {
    const out = Buffer.alloc(len);
    let cur = start;
    let pos = 0;
    while (pos < len) {
      const take = Math.min(64, len - pos);
      miniStream.copy(out, pos, cur * 64, cur * 64 + take);
      pos += take;
      if (pos < len) cur = miniFatRaw.readUInt32LE(cur * 4);
    }
    return out;
  }

  const streamMap = new Map();
  const entriesCount = dirBuf.length / 128;
  for (let ei = 1; ei < entriesCount; ei++) {
    const off = ei * 128;
    const objType = dirBuf[off + 66];
    if (objType !== 2) continue;
    const nbytes = dirBuf.readUInt16LE(off + 64);
    const units = [];
    for (let k = 0; k < Math.max(0, nbytes / 2 - 1); k++) units.push(dirBuf.readUInt16LE(off + k * 2));
    const startSec = dirBuf.readUInt32LE(off + 116);
    const slen = Number(dirBuf.readBigUInt64LE(off + 120) & 0xffffffffn);
    const payload = slen === 0 ? Buffer.alloc(0) : slen < 4096 ? readMiniChain(startSec, slen) : readRegChain(startSec, slen);
    const key = String.fromCharCode(...units);
    streamMap.set(key, { units, payload });
  }

  // Parse SummaryInformation
  const sumRaw = streamMap.get('\x05SummaryInformation').payload;
  const secOff = sumRaw.readUInt32LE(44);
  const numProps = sumRaw.readUInt32LE(secOff + 4);
  const props = new Map();
  for (let i = 0; i < numProps; i++) {
    const pid = sumRaw.readUInt32LE(secOff + 8 + i * 8);
    const rel = sumRaw.readUInt32LE(secOff + 12 + i * 8);
    const voff = secOff + rel;
    const vt = sumRaw.readUInt32LE(voff);
    if (vt === 30) {
      const l = sumRaw.readUInt32LE(voff + 4);
      props.set(pid, sumRaw.subarray(voff + 8, voff + 8 + Math.max(0, l - 1)).toString('utf8'));
    } else if (vt === 3) {
      props.set(pid, sumRaw.readInt32LE(voff + 4));
    } else if (vt === 2) {
      props.set(pid, sumRaw.readUInt16LE(voff + 4));
    }
  }
  const tpl = props.get(7) || '';
  const arch = tpl.includes(';') ? tpl.split(';')[0] : tpl;

  // Parse _StringPool & _StringData
  const spKey = String.fromCharCode(...encodeStreamNameUtf16Units('_StringPool', true));
  const sdKey = String.fromCharCode(...encodeStreamNameUtf16Units('_StringData', true));
  const spRaw = streamMap.get(spKey).payload;
  const sdRaw = streamMap.get(sdKey).payload;
  const hdr = spRaw.readUInt32LE(0);
  const cpId = hdr & 0x7fffffff;
  const strings = [''];
  let pos = 4;
  let dpos = 0;
  while (pos + 4 <= spRaw.length) {
    let l = spRaw.readUInt16LE(pos);
    const rc = spRaw.readUInt16LE(pos + 2);
    pos += 4;
    if (l === 0 && rc > 0) {
      l = spRaw.readUInt32LE(pos);
      pos += 4;
    }
    strings.push(sdRaw.subarray(dpos, dpos + l).toString('utf8'));
    dpos += l;
  }

  function readRows(tableName, cols) {
    const key = String.fromCharCode(...encodeStreamNameUtf16Units(tableName, true));
    const entry = streamMap.get(key);
    if (!entry) return [];
    const raw = entry.payload;
    const widths = cols.map((c) => (c.kind === 'Int32' ? 4 : 2));
    const rowSize = widths.reduce((a, b) => a + b, 0);
    const nrows = Math.floor(raw.length / rowSize);
    const rows = Array.from({ length: nrows }, () => []);
    let off = 0;
    for (let ci = 0; ci < cols.length; ci++) {
      const c = cols[ci];
      for (let ri = 0; ri < nrows; ri++) {
        if (c.kind === 'Int16') {
          const w = raw.readUInt16LE(off + ri * 2);
          if (w === 0) rows[ri].push({ t: 'Null' });
          else {
            const u = (w ^ 0x8000) & 0xffff;
            const s16 = u >= 0x8000 ? u - 0x10000 : u;
            rows[ri].push({ t: 'Int', v: s16 });
          }
        } else if (c.kind === 'Int32') {
          const w = raw.readUInt32LE(off + ri * 4);
          if (w === 0) rows[ri].push({ t: 'Null' });
          else rows[ri].push({ t: 'Int', v: (w ^ 0x80000000) | 0 });
        } else if (c.kind === 'Str') {
          const id = raw.readUInt16LE(off + ri * 2);
          if (id === 0) rows[ri].push({ t: 'Null' });
          else rows[ri].push({ t: 'Str', v: strings[id] || '' });
        } else {
          rows[ri].push({ t: 'Binary' });
        }
      }
      off += nrows * widths[ci];
    }
    return rows;
  }

  const tablesSchema = new Map();
  tablesSchema.set('_Tables', [{ name: 'Name', kind: 'Str', maxLen: 64, nullable: false, localizable: false, pk: true }]);
  tablesSchema.set('_Columns', [
    { name: 'Table', kind: 'Str', maxLen: 64, nullable: false, localizable: false, pk: true },
    { name: 'Number', kind: 'Int16', maxLen: 0, nullable: false, localizable: false, pk: true },
    { name: 'Name', kind: 'Str', maxLen: 64, nullable: false, localizable: false, pk: false },
    { name: 'Type', kind: 'Int16', maxLen: 0, nullable: false, localizable: false, pk: false },
  ]);
  const tRows = readRows('_Tables', tablesSchema.get('_Tables'));
  for (const r of tRows) tablesSchema.set(r[0].v, []);
  const cRows = readRows('_Columns', tablesSchema.get('_Columns'));
  for (const r of cRows) {
    const tn = r[0].v;
    const num = r[1].v;
    const cname = r[2].v;
    const bits = r[3].v;
    const fsz = bits & 0xff;
    let kind;
    let maxLen = 0;
    if ((bits & ~0x1000) === 0x0900) kind = 'Binary';
    else if ((bits & 0x0800) !== 0) {
      kind = 'Str';
      maxLen = fsz;
    } else if (fsz === 4) kind = (bits & 0x0400) === 0 ? 'Int32' : 'Binary';
    else kind = 'Int16';
    tablesSchema.get(tn)[num - 1] = {
      name: cname,
      kind,
      maxLen,
      nullable: (bits & 0x1000) !== 0,
      localizable: (bits & 0x0200) !== 0,
      pk: (bits & 0x2000) !== 0,
    };
  }

  // Exact FNV-1a parity fold
  let h = FNV_OFFSET;
  h = mix(h, pkgTypeTag);
  h = mix(h, BigInt(cpId));
  h = foldOptStr(h, props.get(2) ?? null);
  h = foldOptStr(h, props.get(3) ?? null);
  h = foldOptStr(h, props.get(4) ?? null);
  h = foldOptStr(h, props.get(6) ?? null);
  h = foldOptStr(h, props.get(18) ?? null);
  h = foldOptStr(h, arch.length > 0 ? arch : null);
  h = foldOptI32(h, props.get(14) ?? null);
  h = foldOptI32(h, props.get(15) ?? null);

  const sortedTables = Array.from(tablesSchema.keys()).sort((a, b) =>
    Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
  );
  h = mix(h, BigInt(sortedTables.length));
  let totalRows = 0n;
  for (const tn of sortedTables) {
    const tnb = Buffer.from(tn, 'utf8');
    h = mix(h, BigInt(tnb.length));
    h = foldBytes(h, tnb);
    const cols = tablesSchema.get(tn);
    h = mix(h, BigInt(cols.length));
    for (const c of cols) {
      const cnb = Buffer.from(c.name, 'utf8');
      h = mix(h, BigInt(cnb.length));
      h = foldBytes(h, cnb);
      if (c.kind === 'Int16') h = mix(h, 1n);
      else if (c.kind === 'Int32') h = mix(h, 2n);
      else if (c.kind === 'Str') {
        h = mix(h, 3n);
        h = mix(h, BigInt(c.maxLen));
      } else h = mix(h, 4n);
      const fl = (c.nullable ? 1n : 0n) | (c.localizable ? 2n : 0n) | (c.pk ? 4n : 0n);
      h = mix(h, fl);
    }
    const rows = readRows(tn, cols);
    h = mix(h, BigInt(rows.length));
    totalRows += BigInt(rows.length);
    for (const row of rows) {
      for (const cell of row) {
        if (cell.t === 'Null') h = mix(h, 0n);
        else if (cell.t === 'Int') {
          h = mix(h, 1n);
          h = mix(h, BigInt(cell.v >>> 0));
        } else if (cell.t === 'Str') {
          const sb = Buffer.from(cell.v, 'utf8');
          h = mix(h, 2n);
          h = mix(h, BigInt(sb.length));
          h = foldBytes(h, sb);
        } else {
          h = mix(h, 3n);
        }
      }
    }
  }
  h = mix(h, totalRows);

  const binEntries = [];
  for (const [k, v] of streamMap.entries()) {
    if (k.startsWith('\x05')) continue;
    const dec = decodeStreamNameUtf16Units(v.units);
    if (!dec.isTable) binEntries.push({ name: dec.name, payload: v.payload });
  }
  binEntries.sort((a, b) =>
    Buffer.compare(Buffer.from(a.name, 'utf8'), Buffer.from(b.name, 'utf8'))
  );
  h = mix(h, BigInt(binEntries.length));
  let totalBinBytes = 0n;
  for (const bs of binEntries) {
    const sb = Buffer.from(bs.name, 'utf8');
    h = mix(h, BigInt(sb.length));
    h = foldBytes(h, sb);
    h = foldBytes(h, bs.payload);
    h = mix(h, BigInt(bs.payload.length));
    totalBinBytes += BigInt(bs.payload.length);
  }
  h = mix(h, totalBinBytes);
  if (h === REJECTED) h ^= 1n;
  return {
    checksum: h,
    tableCount: sortedTables.length,
    totalRows: Number(totalRows),
    streamCount: binEntries.length,
    totalStreamBytes: Number(totalBinBytes),
  };
}

const { msiBytes, numStrings } = generateMsiFixture();
writeFileSync(OUT_PATH, msiBytes);
const sha256 = createHash('sha256').update(msiBytes).digest('hex');
const oracle = parseAndHashMsiOracle(msiBytes);

console.log(`fixture: ${OUT_PATH}`);
console.log(`bytes:   ${msiBytes.length} (${(msiBytes.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:  ${sha256}`);
console.log(`strings: ${numStrings}`);
console.log(`tables:  ${oracle.tableCount} (${oracle.totalRows} total rows)`);
console.log(`streams: ${oracle.streamCount} (${oracle.totalStreamBytes} bytes)`);
console.log(`fnv1a:   0x${oracle.checksum.toString(16).padStart(16, '0')} (${oracle.checksum.toString(10)})`);
