#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 182-win-lnk.
// Produces _bench/182-win-lnk/fixture.bin (~225 KiB) containing 200 real [MS-SHLLINK]
// Windows Shell Link (.lnk) files framed as (len: u32_be, bytes[len]):
//
//   5 realistic Windows shortcut archetypes × 40 each = 200 .lnk files:
//     Archetype 0 (40×): Unicode Local App (.lnk) — IDList (Root+Vol+2×FileEntry+0xBEEF0004),
//                        LinkInfo (UnicodeAll, VolLabel UTF-16LE), all 5 StringData (UTF-16LE),
//                        ExtraData: EnvironmentVariable + Tracker + KnownFolder.
//     Archetype 1 (40×): Unicode Console / PowerShell (.lnk) — IDList, LinkInfo (UnicodePaths),
//                        all 5 StringData (UTF-16LE),
//                        ExtraData: Console + IconEnvironment + SpecialFolder + Tracker.
//     Archetype 2 (40×): ANSI / Windows-1252 Local Shortcut — IDList, LinkInfo (AnsiOnly),
//                        all 5 StringData (CP1252 incl. €, ™, é, ç),
//                        ExtraData: Tracker + SpecialFolder + KnownFolder.
//     Archetype 3 (40×): Unicode Network Mapped Drive (CNRL VALID_DEVICE|VALID_NET_TYPE, SMB,
//                        Unicode NetName+DeviceName+Suffix), IDList, all 5 StringData (UTF-16LE),
//                        ExtraData: Tracker + Console + KnownFolder.
//     Archetype 4 (40×): ANSI / Windows-1252 Network UNC Share (CNRL VALID_NET_TYPE, SMB/DAV/DFS),
//                        IDList, all 5 StringData (CP1252),
//                        ExtraData: EnvironmentVariable + Tracker.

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

// WHATWG Windows-1252 table for 0x80..=0x9F (exact match with encoding_rs::WINDOWS_1252).
const CP1252_80_9F = [
  0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
  0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
  0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
];

const CP1252_REV = new Map();
for (let i = 0; i < 32; i++) {
  CP1252_REV.set(CP1252_80_9F[i], 0x80 + i);
}

function encodeCp1252(str) {
  const bytes = [];
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (cp < 0x80 || (cp >= 0xa0 && cp <= 0xff)) {
      bytes.push(cp);
    } else if (CP1252_REV.has(cp)) {
      bytes.push(CP1252_REV.get(cp));
    } else {
      throw new Error(`Not representable in CP1252: U+${cp.toString(16)}`);
    }
  }
  return Buffer.from(bytes);
}

function decodeCp1252(buf) {
  let out = '';
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    const cp = (b >= 0x80 && b <= 0x9f) ? CP1252_80_9F[b - 0x80] : b;
    out += String.fromCodePoint(cp);
  }
  return out;
}

function encodeUtf16LE(str) {
  return Buffer.from(str, 'utf16le');
}

function fixedAnsi(str, fixedLen) {
  const raw = encodeCp1252(str);
  if (raw.length >= fixedLen) throw new Error('ANSI string too long for fixed buffer');
  const buf = Buffer.alloc(fixedLen, 0);
  raw.copy(buf, 0);
  return buf;
}

function fixedUtf16LE(str, fixedBytes) {
  const buf = Buffer.alloc(fixedBytes, 0);
  if (str !== null && str.length > 0) {
    const raw = encodeUtf16LE(str);
    if (raw.length + 2 > fixedBytes) throw new Error('UTF-16LE string too long for fixed buffer');
    raw.copy(buf, 0);
  }
  return buf;
}

function randomGuidBytes(rng) {
  const b = Buffer.alloc(16);
  for (let i = 0; i < 16; i += 4) {
    b.writeUInt32LE(rng(), i);
  }
  return b;
}

function formatGuidWireLower(b) {
  const hex = (v) => v.toString(16).padStart(2, '0');
  const d1 = hex(b[3]) + hex(b[2]) + hex(b[1]) + hex(b[0]);
  const d2 = hex(b[5]) + hex(b[4]);
  const d3 = hex(b[7]) + hex(b[6]);
  const d4a = hex(b[8]) + hex(b[9]);
  const d4b = hex(b[10]) + hex(b[11]) + hex(b[12]) + hex(b[13]) + hex(b[14]) + hex(b[15]);
  return `${d1}-${d2}-${d3}-${d4a}-${d4b}`;
}

// ---------------------------------------------------------------------------
// [MS-SHLLINK] Wire Builders
// ---------------------------------------------------------------------------

const LINK_CLSID = Buffer.from([
  0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00,
  0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46,
]);

const MY_COMPUTER_CLSID = Buffer.from([
  0xe0, 0x4f, 0xd0, 0x20, 0xea, 0x3a, 0x69, 0x10,
  0xa2, 0xd8, 0x08, 0x00, 0x2b, 0x30, 0x30, 0x9d,
]);

const LF_HAS_IDLIST = 0x00000001;
const LF_HAS_LINK_INFO = 0x00000002;
const LF_HAS_NAME = 0x00000004;
const LF_HAS_REL_PATH = 0x00000008;
const LF_HAS_WORK_DIR = 0x00000010;
const LF_HAS_ARGS = 0x00000020;
const LF_HAS_ICON = 0x00000040;
const LF_IS_UNICODE = 0x00000080;
const LF_HAS_EXP_STRING = 0x00000200;
const LF_HAS_EXP_ICON = 0x00004000;
const LF_ENABLE_TARGET_METADATA = 0x00080000;

function buildRootItem(sortIdx, clsid) {
  const b = Buffer.alloc(18);
  b[0] = 0x1f;
  b[1] = sortIdx;
  clsid.copy(b, 2);
  return b;
}

function buildVolumeItem(drive) {
  const b = Buffer.alloc(23, 0);
  b[0] = 0x2f;
  encodeCp1252(drive).copy(b, 1);
  return b;
}

function buildFileEntryItem(isDir, fileSize, dosDate, dosTime, attrs, shortName, longName) {
  const sraw = encodeCp1252(shortName);
  const baseLen = 12 + sraw.length + 1 + ((12 + sraw.length + 1) & 1);
  const lraw = encodeUtf16LE(longName);
  const extLen = 46 + lraw.length + 2 + 2;
  const b = Buffer.alloc(baseLen + extLen, 0);
  b[0] = isDir ? 0x31 : 0x32;
  b[1] = 0x00;
  b.writeUInt32LE(fileSize >>> 0, 2);
  b.writeUInt16LE(dosDate & 0xffff, 6);
  b.writeUInt16LE(dosTime & 0xffff, 8);
  b.writeUInt16LE(attrs & 0xffff, 10);
  sraw.copy(b, 12);

  // 0xBEEF0004 v9 extension block
  let e = baseLen;
  b.writeUInt16LE(extLen, e);
  b.writeUInt16LE(9, e + 2);
  b.writeUInt32LE(0xbeef0004, e + 4);
  b.writeUInt16LE(dosDate & 0xffff, e + 8);
  b.writeUInt16LE(dosTime & 0xffff, e + 10);
  b.writeUInt16LE(dosDate & 0xffff, e + 12);
  b.writeUInt16LE(dosTime & 0xffff, e + 14);
  b.writeUInt16LE(0x002e, e + 16);
  lraw.copy(b, e + 46);
  b.writeUInt16LE(baseLen + 2, e + extLen - 2);
  return b;
}

function buildLinkTargetIdList(items) {
  const parts = [];
  let bodyLen = 2; // 0x0000 terminator
  for (const data of items) {
    const sz = Buffer.alloc(2);
    sz.writeUInt16LE(data.length + 2, 0);
    parts.push(sz, data);
    bodyLen += data.length + 2;
  }
  parts.push(Buffer.from([0, 0]));
  const hdr = Buffer.alloc(2);
  hdr.writeUInt16LE(bodyLen, 0);
  return Buffer.concat([hdr, ...parts]);
}

function buildVolumeId(driveType, serial, label, unicodeLabel) {
  if (unicodeLabel) {
    const raw = encodeUtf16LE(label);
    const sz = 20 + raw.length + 2;
    const b = Buffer.alloc(sz, 0);
    b.writeUInt32LE(sz, 0);
    b.writeUInt32LE(driveType, 4);
    b.writeUInt32LE(serial >>> 0, 8);
    b.writeUInt32LE(0x14, 12);
    b.writeUInt32LE(0x14, 16);
    raw.copy(b, 20);
    return b;
  } else {
    const raw = encodeCp1252(label);
    const sz = 16 + raw.length + 1;
    const b = Buffer.alloc(sz, 0);
    b.writeUInt32LE(sz, 0);
    b.writeUInt32LE(driveType, 4);
    b.writeUInt32LE(serial >>> 0, 8);
    b.writeUInt32LE(0x10, 12);
    raw.copy(b, 16);
    return b;
  }
}

function buildCnrl(flags, providerType, netName, deviceName, includeUnicode) {
  const hdrLen = includeUnicode ? 0x1c : 0x14;
  const nnAnsi = Buffer.concat([encodeCp1252(netName), Buffer.from([0])]);
  const dnAnsi = (flags & 1) ? Buffer.concat([encodeCp1252(deviceName), Buffer.from([0])]) : Buffer.alloc(0);
  const nnUni = includeUnicode ? Buffer.concat([encodeUtf16LE(netName), Buffer.from([0, 0])]) : Buffer.alloc(0);
  const dnUni = (includeUnicode && (flags & 1))
    ? Buffer.concat([encodeUtf16LE(deviceName), Buffer.from([0, 0])])
    : Buffer.alloc(0);

  const netNameOff = hdrLen;
  const devNameOff = (flags & 1) ? (netNameOff + nnAnsi.length) : 0;
  const nnUniOff = includeUnicode ? (netNameOff + nnAnsi.length + dnAnsi.length) : 0;
  const dnUniOff = (includeUnicode && (flags & 1)) ? (nnUniOff + nnUni.length) : 0;
  const total = hdrLen + nnAnsi.length + dnAnsi.length + nnUni.length + dnUni.length;

  const hdr = Buffer.alloc(hdrLen, 0);
  hdr.writeUInt32LE(total, 0);
  hdr.writeUInt32LE(flags, 4);
  hdr.writeUInt32LE(netNameOff, 8);
  hdr.writeUInt32LE(devNameOff, 12);
  hdr.writeUInt32LE(providerType, 16);
  if (includeUnicode) {
    hdr.writeUInt32LE(nnUniOff, 20);
    hdr.writeUInt32LE(dnUniOff, 24);
  }
  return Buffer.concat([hdr, nnAnsi, dnAnsi, nnUni, dnUni]);
}

function buildLinkInfo(spec) {
  const includeUni = spec.includeUnicode;
  const hdrLen = includeUni ? 0x24 : 0x1c;
  const parts = [];
  let off = hdrLen;

  let liFlags = 0;
  let volOff = 0;
  let lbpOff = 0;
  let cnrlOff = 0;
  let lbpUniOff = 0;
  let cpsUniOff = 0;

  if (spec.local) {
    liFlags |= 1;
    volOff = off;
    const vid = buildVolumeId(spec.local.driveType, spec.local.serial, spec.local.label, spec.local.unicodeLabel);
    parts.push(vid);
    off += vid.length;

    lbpOff = off;
    const lbp = Buffer.concat([encodeCp1252(spec.local.basePath), Buffer.from([0])]);
    parts.push(lbp);
    off += lbp.length;
  }

  if (spec.network) {
    liFlags |= 2;
    cnrlOff = off;
    const cnrl = buildCnrl(
      spec.network.flags,
      spec.network.provider,
      spec.network.netName,
      spec.network.deviceName,
      spec.network.includeUnicode,
    );
    parts.push(cnrl);
    off += cnrl.length;
  }

  const cpsOff = off;
  const cps = Buffer.concat([encodeCp1252(spec.commonPathSuffix), Buffer.from([0])]);
  parts.push(cps);
  off += cps.length;

  if (includeUni) {
    if (spec.local) {
      lbpUniOff = off;
      const lbpu = Buffer.concat([encodeUtf16LE(spec.local.basePath), Buffer.from([0, 0])]);
      parts.push(lbpu);
      off += lbpu.length;
    }
    cpsUniOff = off;
    const cpsu = Buffer.concat([encodeUtf16LE(spec.commonPathSuffix), Buffer.from([0, 0])]);
    parts.push(cpsu);
    off += cpsu.length;
  }

  const hdr = Buffer.alloc(hdrLen, 0);
  hdr.writeUInt32LE(off, 0);
  hdr.writeUInt32LE(hdrLen, 4);
  hdr.writeUInt32LE(liFlags, 8);
  hdr.writeUInt32LE(volOff, 12);
  hdr.writeUInt32LE(lbpOff, 16);
  hdr.writeUInt32LE(cnrlOff, 20);
  hdr.writeUInt32LE(cpsOff, 24);
  if (includeUni) {
    hdr.writeUInt32LE(lbpUniOff, 28);
    hdr.writeUInt32LE(cpsUniOff, 32);
  }
  return Buffer.concat([hdr, ...parts]);
}

function buildCountedString(str, isUnicode) {
  if (isUnicode) {
    const raw = encodeUtf16LE(str);
    const hdr = Buffer.alloc(2);
    hdr.writeUInt16LE(raw.length / 2, 0);
    return Buffer.concat([hdr, raw]);
  } else {
    const raw = encodeCp1252(str);
    const hdr = Buffer.alloc(2);
    hdr.writeUInt16LE(raw.length, 0);
    return Buffer.concat([hdr, raw]);
  }
}

function buildAnsiUniExtraBlock(sig, ansiStr, uniStr) {
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32LE(0x0314, 0);
  hdr.writeUInt32LE(sig >>> 0, 4);
  return Buffer.concat([hdr, fixedAnsi(ansiStr, 260), fixedUtf16LE(uniStr, 520)]);
}

function buildTrackerBlock(machineId, d0, d1, b0, b1) {
  const hdr = Buffer.alloc(16);
  hdr.writeUInt32LE(0x60, 0);
  hdr.writeUInt32LE(0xa0000003, 4);
  hdr.writeUInt32LE(0x58, 8);
  hdr.writeUInt32LE(0, 12);
  return Buffer.concat([hdr, fixedAnsi(machineId, 16), d0, d1, b0, b1]);
}

function buildKnownFolderBlock(guidBytes, offset) {
  const b = Buffer.alloc(28);
  b.writeUInt32LE(0x1c, 0);
  b.writeUInt32LE(0xa000000b, 4);
  guidBytes.copy(b, 8);
  b.writeUInt32LE(offset >>> 0, 24);
  return b;
}

function buildSpecialFolderBlock(folderId, offset) {
  const b = Buffer.alloc(16);
  b.writeUInt32LE(0x10, 0);
  b.writeUInt32LE(0xa0000005, 4);
  b.writeUInt32LE(folderId >>> 0, 8);
  b.writeUInt32LE(offset >>> 0, 12);
  return b;
}

function buildConsoleBlock(opts) {
  const b = Buffer.alloc(0xcc, 0);
  b.writeUInt32LE(0xcc, 0);
  b.writeUInt32LE(0xa0000002, 4);
  b.writeUInt16LE(opts.fillAttrs & 0xff, 8);
  b.writeUInt16LE(opts.popupAttrs & 0xff, 10);
  b.writeInt16LE(opts.bufX, 12);
  b.writeInt16LE(opts.bufY, 14);
  b.writeInt16LE(opts.winX, 16);
  b.writeInt16LE(opts.winY, 18);
  b.writeInt16LE(opts.origX, 20);
  b.writeInt16LE(opts.origY, 22);
  b.writeUInt32LE(0, 24);
  b.writeUInt32LE(0, 28);
  b.writeUInt32LE(opts.fontSize >>> 0, 32);
  b.writeUInt32LE(opts.fontFamily & 0x7f, 36);
  b.writeUInt32LE(opts.fontWeight >>> 0, 40);
  fixedUtf16LE(opts.faceName, 64).copy(b, 44);
  b.writeUInt32LE(opts.cursorSize >>> 0, 108);
  b.writeUInt32LE(opts.fullScreen ? 1 : 0, 112);
  b.writeUInt32LE(opts.quickEdit ? 1 : 0, 116);
  b.writeUInt32LE(opts.insertMode ? 1 : 0, 120);
  b.writeUInt32LE(opts.autoPosition ? 1 : 0, 124);
  b.writeUInt32LE(opts.historySize >>> 0, 128);
  b.writeUInt32LE(opts.numHistory >>> 0, 132);
  b.writeUInt32LE(opts.historyNoDup ? 1 : 0, 136);
  for (let i = 0; i < 16; i++) {
    b.writeUInt32LE(opts.colors[i] >>> 0, 140 + i * 4);
  }
  return b;
}

function buildLnk(spec) {
  const hdr = Buffer.alloc(76, 0);
  hdr.writeUInt32LE(0x4c, 0);
  LINK_CLSID.copy(hdr, 4);
  hdr.writeUInt32LE(spec.linkFlags >>> 0, 20);
  hdr.writeUInt32LE(spec.fileAttrs >>> 0, 24);
  hdr.writeBigUInt64LE(spec.creationTime, 28);
  hdr.writeBigUInt64LE(spec.accessTime, 36);
  hdr.writeBigUInt64LE(spec.writeTime, 44);
  hdr.writeUInt32LE(spec.fileSize >>> 0, 52);
  hdr.writeInt32LE(spec.iconIndex | 0, 56);
  hdr.writeUInt32LE(spec.showCommand >>> 0, 60);
  hdr[64] = spec.hotkeyKey & 0xff;
  hdr[65] = spec.hotkeyMods & 0x07;

  const parts = [hdr];
  if (spec.linkFlags & LF_HAS_IDLIST) {
    parts.push(buildLinkTargetIdList(spec.items));
  }
  if (spec.linkFlags & LF_HAS_LINK_INFO) {
    parts.push(buildLinkInfo(spec.linkInfo));
  }
  const isUni = (spec.linkFlags & LF_IS_UNICODE) !== 0;
  if (spec.linkFlags & LF_HAS_NAME) parts.push(buildCountedString(spec.strings.name, isUni));
  if (spec.linkFlags & LF_HAS_REL_PATH) parts.push(buildCountedString(spec.strings.relPath, isUni));
  if (spec.linkFlags & LF_HAS_WORK_DIR) parts.push(buildCountedString(spec.strings.workDir, isUni));
  if (spec.linkFlags & LF_HAS_ARGS) parts.push(buildCountedString(spec.strings.args, isUni));
  if (spec.linkFlags & LF_HAS_ICON) parts.push(buildCountedString(spec.strings.icon, isUni));

  for (const eb of spec.extraBlocks) {
    parts.push(eb);
  }
  parts.push(Buffer.alloc(4, 0)); // TerminalBlock = 0x00000000
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// Generate 200 Diverse, Realistic Windows .lnk Files (~225 KiB)
// ---------------------------------------------------------------------------

const APPS = [
  ['Code', 'CODE.EXE', 'Visual Studio Code', '--reuse-window --locale=pt-BR'],
  ['PowerShell', 'PWSH.EXE', 'PowerShell 7', '-NoLogo -ExecutionPolicy Bypass'],
  ['Notepad', 'NOTEPAD.EXE', 'Bloco de Notas — Café', '/W C:\\Docs\\relatório.txt'],
  ['Terminal', 'WT.EXE', 'Windows Terminal €', '-p "Ubuntu" --title "Build"'],
  ['Explorer', 'EXPLORER.EXE', 'File Explorer™', '/e,/select,C:\\Projetos'],
  ['WinDbg', 'WINDBG.EXE', 'WinDbg Preview', '-z dump.dmp -c "!analyze -v"'],
  ['GitBash', 'SH.EXE', 'Git Bash — Ação', '--cd-to-home --login -i'],
  ['Python', 'PYTHON.EXE', 'Python 3.13 REPL', '-u -X utf8 main.py'],
];

const FACES = ['Cascadia Mono', 'Consolas', 'Lucida Console', 'JetBrains Mono'];
const SHOW_CMDS = [1, 3, 7];
const HOTKEY_KEYS = [0x00, 0x31, 0x35, 0x41, 0x43, 0x4e, 0x54, 0x70, 0x7b, 0x90];
const NET_PROVIDERS = [0x00020000, 0x002e0000, 0x003b0000]; // SMB, WebDAV, DFS

function generateAll() {
  const rng = makeRng(0x182b100d);
  const lnkBlobs = [];
  const baseFt = 133_400_000_000_000_000n;

  for (let i = 0; i < 200; i++) {
    const arch = i % 5;
    const app = APPS[i % APPS.length];
    const [dirName, shortExe, dispName, cliArgs] = app;
    const driveChar = ['C', 'D', 'E', 'F'][i % 4];
    const driveStr = `${driveChar}:\\`;
    const serial = (0x10203040 + i * 0x01010101) >>> 0;
    const fsize = 16384 + (rng() % 8_000_000);
    const ftC = baseFt + BigInt(i) * 864_000_000_000n;
    const ftA = ftC + BigInt(100 + (rng() % 5000)) * 10_000_000n;
    const ftW = ftC + BigInt(50 + (rng() % 2000)) * 10_000_000n;
    const dosDate = ((46 & 0x7f) << 9) | (((1 + (i % 12)) & 0x0f) << 5) | ((1 + (i % 28)) & 0x1f);
    const dosTime = (((8 + (i % 14)) & 0x1f) << 11) | (((i * 7) % 60) << 5) | ((i * 3) % 30);

    const items = [
      buildRootItem(0x50, MY_COMPUTER_CLSID),
      buildVolumeItem(driveStr),
      buildFileEntryItem(true, 0, dosDate, dosTime, 0x10, dirName.toUpperCase(), `${dirName}_v${i % 9}`),
      buildFileEntryItem(false, fsize, dosDate, dosTime, 0x20, shortExe, `${dirName.toLowerCase()}_${i}.exe`),
    ];

    const d0 = randomGuidBytes(rng);
    const d1 = randomGuidBytes(rng);
    const b0 = randomGuidBytes(rng);
    const b1 = randomGuidBytes(rng);
    const kfGuid = randomGuidBytes(rng);
    const mach = `WIN11-WS${String(i % 99).padStart(2, '0')}`;

    const baseFlags = LF_HAS_IDLIST | LF_HAS_LINK_INFO | LF_HAS_NAME | LF_HAS_REL_PATH
      | LF_HAS_WORK_DIR | LF_HAS_ARGS | LF_HAS_ICON | LF_ENABLE_TARGET_METADATA;

    const colors = [];
    for (let c = 0; c < 16; c++) {
      colors.push(((c * 17) | ((c * 31 & 0xff) << 8) | ((255 - c * 15) << 16)) >>> 0);
    }
    const consoleOpts = {
      fillAttrs: 0x07 | ((i % 4) << 4),
      popupAttrs: 0xf5,
      bufX: 80 + (i % 4) * 20,
      bufY: 300 + (i % 5) * 100,
      winX: 80 + (i % 4) * 20,
      winY: 25 + (i % 3) * 10,
      origX: (i % 2 === 0) ? (i % 100) : -(i % 40),
      origY: 10 + (i % 80),
      fontSize: 0x00100000 + ((i % 4) << 16),
      fontFamily: 0x34,
      fontWeight: (i % 2 === 0) ? 400 : 700,
      faceName: FACES[i % FACES.length],
      cursorSize: 25 + (i % 3) * 25,
      fullScreen: (i % 7) === 0,
      quickEdit: true,
      insertMode: (i % 2) === 0,
      autoPosition: true,
      historySize: 50,
      numHistory: 4,
      historyNoDup: (i % 3) === 0,
      colors,
    };

    let linkFlags = baseFlags;
    let linkInfo;
    let strings;
    let extraBlocks;

    if (arch === 0) {
      // Unicode Local App + EnvironmentVariable (2/3) or SpecialFolder (1/3) + Tracker + KnownFolder
      const hasEnv = (i % 3) !== 2;
      linkFlags |= LF_IS_UNICODE | (hasEnv ? LF_HAS_EXP_STRING : 0);
      linkInfo = {
        includeUnicode: true,
        local: {
          driveType: 3,
          serial,
          label: `SYS_${driveChar}_É`,
          unicodeLabel: true,
          basePath: `${driveStr}Program Files\\${dirName}\\${dirName.toLowerCase()}_${i}.exe`,
        },
        network: null,
        commonPathSuffix: `cfg\\profile_${i}.ini`,
      };
      strings = {
        name: `${dispName} #${i}`,
        relPath: `.\\${dirName}\\${shortExe}`,
        workDir: `${driveStr}Users\\Léo\\${dirName}`,
        args: cliArgs,
        icon: `%ProgramFiles%\\${dirName}\\${shortExe}`,
      };
      extraBlocks = hasEnv
        ? [
            buildAnsiUniExtraBlock(0xa0000001, `%ProgramFiles%\\${dirName}\\${shortExe}`, `%ProgramFiles%\\${dirName}\\${shortExe}`),
            buildTrackerBlock(mach, d0, d1, b0, b1),
            buildKnownFolderBlock(kfGuid, 45),
          ]
        : [
            buildSpecialFolderBlock(0x26, 45),
            buildTrackerBlock(mach, d0, d1, b0, b1),
            buildKnownFolderBlock(kfGuid, 45),
          ];
    } else if (arch === 1) {
      // Unicode Console + IconEnvironment (2/3) or KnownFolder (1/3) + SpecialFolder + Tracker
      const hasIconEnv = (i % 3) !== 2;
      linkFlags |= LF_IS_UNICODE | (hasIconEnv ? LF_HAS_EXP_ICON : 0);
      linkInfo = {
        includeUnicode: true,
        local: {
          driveType: 3,
          serial,
          label: `WORK_${driveChar}`,
          unicodeLabel: false,
          basePath: `${driveStr}Windows\\System32\\${shortExe}`,
        },
        network: null,
        commonPathSuffix: '',
      };
      strings = {
        name: `Console ${dispName} #${i}`,
        relPath: `..\\System32\\${shortExe}`,
        workDir: `${driveStr}Projects\\Console_${i}`,
        args: cliArgs,
        icon: `%SystemRoot%\\System32\\imageres.dll`,
      };
      extraBlocks = hasIconEnv
        ? [
            buildConsoleBlock(consoleOpts),
            buildAnsiUniExtraBlock(0xa0000007, `%SystemRoot%\\System32\\imageres.dll`, `%SystemRoot%\\System32\\imageres.dll`),
            buildSpecialFolderBlock(0x25, 45),
            buildTrackerBlock(mach, d0, d1, b0, b1),
          ]
        : [
            buildConsoleBlock(consoleOpts),
            buildKnownFolderBlock(kfGuid, 45),
            buildSpecialFolderBlock(0x25, 45),
            buildTrackerBlock(mach, d0, d1, b0, b1),
          ];
    } else if (arch === 2) {
      // ANSI / Windows-1252 Local + Tracker + SpecialFolder + KnownFolder
      linkInfo = {
        includeUnicode: false,
        local: {
          driveType: (i % 2 === 0) ? 3 : 2,
          serial,
          label: `DISK_${driveChar}`,
          unicodeLabel: false,
          basePath: `${driveStr}Apps\\${dirName}\\${shortExe}`,
        },
        network: null,
        commonPathSuffix: `dados\\item_${i}.dat`,
      };
      strings = {
        name: `${dispName} €99 — #${i}`,
        relPath: `.\\${shortExe}`,
        workDir: `${driveStr}Apps\\${dirName}`,
        args: `--out="café_${i}.log"`,
        icon: `${driveStr}Apps\\${dirName}\\app.ico`,
      };
      extraBlocks = [
        buildTrackerBlock(mach, d0, d1, b0, b1),
        buildSpecialFolderBlock(0x26, 45),
        buildKnownFolderBlock(kfGuid, 45),
      ];
    } else if (arch === 3) {
      // Unicode Network Mapped Drive (VALID_DEVICE | VALID_NET_TYPE) + Tracker + Console + KnownFolder
      linkFlags |= LF_IS_UNICODE;
      linkInfo = {
        includeUnicode: true,
        local: null,
        network: {
          flags: 3, // VALID_DEVICE | VALID_NET_TYPE
          provider: NET_PROVIDERS[i % NET_PROVIDERS.length],
          netName: `\\\\filesrv0${(i % 4) + 1}\\share_${dirName}`,
          deviceName: `${['X', 'Y', 'Z'][i % 3]}:`,
          includeUnicode: true,
        },
        commonPathSuffix: `releases\\v${i}\\${shortExe}`,
      };
      strings = {
        name: `Net ${dispName} #${i}`,
        relPath: `.\\releases\\${shortExe}`,
        workDir: `${['X', 'Y', 'Z'][i % 3]}:\\releases\\v${i}`,
        args: cliArgs,
        icon: `%SystemRoot%\\System32\\shell32.dll`,
      };
      extraBlocks = [
        buildTrackerBlock(mach, d0, d1, b0, b1),
        buildConsoleBlock(consoleOpts),
        buildKnownFolderBlock(kfGuid, 45),
      ];
    } else {
      // ANSI / Windows-1252 Network Share (VALID_NET_TYPE only) + Env/IconEnv/Folders + Tracker
      const sub = Math.floor(i / 5) % 4;
      if (sub < 2) linkFlags |= LF_HAS_EXP_STRING;
      else if (sub === 2) linkFlags |= LF_HAS_EXP_ICON;
      linkInfo = {
        includeUnicode: false,
        local: null,
        network: {
          flags: 2, // VALID_NET_TYPE only
          provider: NET_PROVIDERS[i % NET_PROVIDERS.length],
          netName: `\\\\nas-corp\\public_${dirName}`,
          deviceName: null,
          includeUnicode: false,
        },
        commonPathSuffix: `tools\\${shortExe}`,
      };
      strings = {
        name: `Share ${dispName}™ #${i}`,
        relPath: `.\\tools\\${shortExe}`,
        workDir: `\\\\nas-corp\\public_${dirName}\\tools`,
        args: `--env=prod --id=${i}`,
        icon: `%SystemRoot%\\System32\\shell32.dll`,
      };
      if (sub < 2) {
        extraBlocks = [
          buildAnsiUniExtraBlock(0xa0000001, `%USERPROFILE%\\Tools\\${shortExe}`, `%USERPROFILE%\\Tools\\${shortExe}`),
          buildTrackerBlock(mach, d0, d1, b0, b1),
        ];
      } else if (sub === 2) {
        extraBlocks = [
          buildAnsiUniExtraBlock(0xa0000007, `%SystemRoot%\\System32\\shell32.dll`, null),
          buildTrackerBlock(mach, d0, d1, b0, b1),
        ];
      } else {
        extraBlocks = [
          buildSpecialFolderBlock(0x28, 45),
          buildKnownFolderBlock(kfGuid, 45),
          buildTrackerBlock(mach, d0, d1, b0, b1),
        ];
      }
    }

    const blob = buildLnk({
      linkFlags,
      fileAttrs: (i % 3 === 0) ? 0x20 : 0x21,
      creationTime: ftC,
      accessTime: ftA,
      writeTime: ftW,
      fileSize: fsize,
      iconIndex: (i % 5 === 0) ? -(i + 1) : (i % 12),
      showCommand: SHOW_CMDS[i % SHOW_CMDS.length],
      hotkeyKey: HOTKEY_KEYS[i % HOTKEY_KEYS.length],
      hotkeyMods: (HOTKEY_KEYS[i % HOTKEY_KEYS.length] === 0) ? 0 : (1 + (i % 7)),
      items,
      linkInfo,
      strings,
      extraBlocks,
    });
    lnkBlobs.push(blob);
  }

  // Frame as (len: u32_be, bytes[len])
  const framed = [];
  for (const blob of lnkBlobs) {
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32BE(blob.length, 0);
    framed.push(hdr, blob);
  }
  return { count: lnkBlobs.length, stream: Buffer.concat(framed) };
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (FNV-1a 64-bit, exact parity with Blood & Rust)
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

function foldStr(h, str) {
  const b = Buffer.from(str, 'utf8');
  h = mix(h, b.length);
  return foldBytes(h, b);
}

function foldOptStr(h, str) {
  if (str === null || str === undefined) {
    return mix(h, 0);
  }
  h = mix(h, 1);
  return foldStr(h, str);
}

function readNulAnsi(buf, off, limit) {
  let p = off;
  while (p < limit && buf[p] !== 0) p++;
  if (p >= limit) throw new Error('oracle: unterminated ansi');
  return { str: decodeCp1252(buf.subarray(off, p)), end: p + 1 };
}

function readNulUtf16(buf, off, limit) {
  let p = off;
  while (p + 2 <= limit && !(buf[p] === 0 && buf[p + 1] === 0)) p += 2;
  if (p + 2 > limit) throw new Error('oracle: unterminated utf16');
  return { str: buf.subarray(off, p).toString('utf16le'), end: p + 2 };
}

function trimFixedAnsi(buf) {
  const z = buf.indexOf(0);
  return decodeCp1252(z >= 0 ? buf.subarray(0, z) : buf);
}

function trimFixedUtf16(buf) {
  let p = 0;
  while (p + 2 <= buf.length && !(buf[p] === 0 && buf[p + 1] === 0)) p += 2;
  return buf.subarray(0, p).toString('utf16le');
}

function oracleLnk(h, buf) {
  if (buf.length < 76) throw new Error('oracle: truncated header');
  const hdrSize = buf.readUInt32LE(0);
  if (hdrSize !== 0x4c || !buf.subarray(4, 20).equals(LINK_CLSID)) {
    throw new Error('oracle: bad header');
  }
  const linkFlags = buf.readUInt32LE(20);
  const fileAttrs = buf.readUInt32LE(24);
  const cTime = buf.readBigUInt64LE(28);
  const aTime = buf.readBigUInt64LE(36);
  const wTime = buf.readBigUInt64LE(44);
  const fileSize = buf.readUInt32LE(52);
  const iconIdxU32 = buf.readUInt32LE(56);
  const showCmd = buf.readUInt32LE(60);
  const hkKey = buf[64];
  const hkMods = buf[65];

  h = mix(h, hdrSize);
  h = mix(h, linkFlags);
  h = mix(h, fileAttrs);
  h = mix(h, cTime);
  h = mix(h, aTime);
  h = mix(h, wTime);
  h = mix(h, fileSize);
  h = mix(h, iconIdxU32);
  h = mix(h, showCmd);
  h = mix(h, hkKey);
  h = mix(h, hkMods);

  let pos = 76;

  // LinkTargetIDList
  if (linkFlags & LF_HAS_IDLIST) {
    h = mix(h, 1);
    const idListSize = buf.readUInt16LE(pos);
    h = mix(h, idListSize);
    pos += 2;
    const end = pos + idListSize;
    let p = pos;
    let itemCount = 0;
    while (p < end) {
      const itemSize = buf.readUInt16LE(p);
      if (itemSize === 0) break;
      const itemData = buf.subarray(p + 2, p + itemSize);
      h = mix(h, itemSize);
      h = mix(h, itemData.length);
      h = foldBytes(h, itemData);
      p += itemSize;
      itemCount++;
    }
    h = mix(h, itemCount);
    pos = end;
  } else {
    h = mix(h, 0);
  }

  // LinkInfo
  if (linkFlags & LF_HAS_LINK_INFO) {
    h = mix(h, 1);
    const liSize = buf.readUInt32LE(pos);
    const liHdrSize = buf.readUInt32LE(pos + 4);
    const liFlags = buf.readUInt32LE(pos + 8);
    const volOff = buf.readUInt32LE(pos + 12);
    const lbpOff = buf.readUInt32LE(pos + 16);
    const cnrlOff = buf.readUInt32LE(pos + 20);
    const cpsOff = buf.readUInt32LE(pos + 24);
    const hasUni = liHdrSize >= 0x24;
    const lbpUniOff = hasUni ? buf.readUInt32LE(pos + 28) : 0;
    const cpsUniOff = hasUni ? buf.readUInt32LE(pos + 32) : 0;
    const liEnd = pos + liSize;

    h = mix(h, liSize);
    h = mix(h, liHdrSize);
    h = mix(h, liFlags);

    // VolumeID
    if (liFlags & 1) {
      h = mix(h, 1);
      const vbase = pos + volOff;
      const vsz = buf.readUInt32LE(vbase);
      const dtype = buf.readUInt32LE(vbase + 4);
      const dser = buf.readUInt32LE(vbase + 8);
      const loff = buf.readUInt32LE(vbase + 12);
      let vlabel;
      if (loff === 0x14) {
        const uoff = buf.readUInt32LE(vbase + 16);
        vlabel = readNulUtf16(buf, vbase + uoff, vbase + vsz).str;
      } else {
        vlabel = readNulAnsi(buf, vbase + loff, vbase + vsz).str;
      }
      h = mix(h, vsz);
      h = mix(h, dtype);
      h = mix(h, dser);
      h = foldStr(h, vlabel);
    } else {
      h = mix(h, 0);
    }

    // LocalBasePath (ANSI)
    if (liFlags & 1) {
      h = mix(h, 1);
      h = foldStr(h, readNulAnsi(buf, pos + lbpOff, liEnd).str);
    } else {
      h = mix(h, 0);
    }

    // LocalBasePathUnicode
    if (hasUni && (liFlags & 1) && lbpUniOff !== 0) {
      h = mix(h, 1);
      h = foldStr(h, readNulUtf16(buf, pos + lbpUniOff, liEnd).str);
    } else {
      h = mix(h, 0);
    }

    // CommonNetworkRelativeLink
    if (liFlags & 2) {
      h = mix(h, 1);
      const cbase = pos + cnrlOff;
      const csz = buf.readUInt32LE(cbase);
      const cflags = buf.readUInt32LE(cbase + 4);
      const nnOff = buf.readUInt32LE(cbase + 8);
      const dnOff = buf.readUInt32LE(cbase + 12);
      const cend = cbase + csz;
      const hasCnrlUni = nnOff > 0x14;
      const nnUniOff = hasCnrlUni ? buf.readUInt32LE(cbase + 20) : 0;
      const dnUniOff = hasCnrlUni ? buf.readUInt32LE(cbase + 24) : 0;
      let resolved;
      if (cflags & 1) {
        resolved = (hasCnrlUni && dnUniOff !== 0)
          ? readNulUtf16(buf, cbase + dnUniOff, cend).str
          : readNulAnsi(buf, cbase + dnOff, cend).str;
      } else {
        resolved = (hasCnrlUni && nnUniOff !== 0)
          ? readNulUtf16(buf, cbase + nnUniOff, cend).str
          : readNulAnsi(buf, cbase + nnOff, cend).str;
      }
      h = foldStr(h, resolved);
    } else {
      h = mix(h, 0);
    }

    // CommonPathSuffix (ANSI)
    h = foldStr(h, cpsOff !== 0 ? readNulAnsi(buf, pos + cpsOff, liEnd).str : '');

    // CommonPathSuffixUnicode
    if (hasUni && cpsUniOff !== 0) {
      h = mix(h, 1);
      h = foldStr(h, readNulUtf16(buf, pos + cpsUniOff, liEnd).str);
    } else {
      h = mix(h, 0);
    }

    pos = liEnd;
  } else {
    h = mix(h, 0);
  }

  // StringData (5 fields)
  const isUni = (linkFlags & LF_IS_UNICODE) !== 0;
  for (const bit of [LF_HAS_NAME, LF_HAS_REL_PATH, LF_HAS_WORK_DIR, LF_HAS_ARGS, LF_HAS_ICON]) {
    if (linkFlags & bit) {
      const cnt = buf.readUInt16LE(pos);
      pos += 2;
      let s;
      if (isUni) {
        s = buf.subarray(pos, pos + cnt * 2).toString('utf16le');
        pos += cnt * 2;
      } else {
        s = decodeCp1252(buf.subarray(pos, pos + cnt));
        pos += cnt;
      }
      h = foldOptStr(h, s);
    } else {
      h = foldOptStr(h, null);
    }
  }

  // ExtraData
  let blkCount = 0;
  while (pos + 4 <= buf.length) {
    const bsz = buf.readUInt32LE(pos);
    if (bsz < 4) break;
    const sig = buf.readUInt32LE(pos + 4);
    const body = buf.subarray(pos + 8, pos + bsz);
    h = mix(h, sig);
    if (sig === 0xa0000001 || sig === 0xa0000006 || sig === 0xa0000007) {
      const ansi = trimFixedAnsi(body.subarray(0, 260));
      const uni = trimFixedUtf16(body.subarray(260, 780));
      h = foldStr(h, ansi);
      h = foldOptStr(h, uni.length > 0 ? uni : null);
    } else if (sig === 0xa0000002) {
      h = mix(h, body.readUInt16LE(0));
      h = mix(h, body.readUInt16LE(2));
      h = mix(h, body.readUInt16LE(4));
      h = mix(h, body.readUInt16LE(6));
      h = mix(h, body.readUInt16LE(8));
      h = mix(h, body.readUInt16LE(10));
      h = mix(h, body.readUInt16LE(12));
      h = mix(h, body.readUInt16LE(14));
      h = mix(h, body.readUInt32LE(24));
      h = mix(h, body.readUInt32LE(28));
      h = mix(h, body.readUInt32LE(32));
      h = foldStr(h, trimFixedUtf16(body.subarray(36, 100)));
      h = mix(h, body.readUInt32LE(100));
      h = mix(h, body.readUInt32LE(104) !== 0 ? 1 : 0);
      h = mix(h, body.readUInt32LE(108) !== 0 ? 1 : 0);
      h = mix(h, body.readUInt32LE(112) !== 0 ? 1 : 0);
      h = mix(h, body.readUInt32LE(116) !== 0 ? 1 : 0);
      h = mix(h, body.readUInt32LE(120));
      h = mix(h, body.readUInt32LE(124));
      h = mix(h, body.readUInt32LE(128) !== 0 ? 1 : 0);
      for (let ci = 0; ci < 16; ci++) {
        h = mix(h, body.readUInt32LE(132 + ci * 4));
      }
    } else if (sig === 0xa0000003) {
      h = mix(h, body.readUInt32LE(0)); // length (0x58)
      h = mix(h, body.readUInt32LE(4)); // version (0)
      h = foldStr(h, trimFixedAnsi(body.subarray(8, 24)));
      h = foldStr(h, formatGuidWireLower(body.subarray(24, 40)));
      h = foldStr(h, formatGuidWireLower(body.subarray(40, 56)));
      h = foldStr(h, formatGuidWireLower(body.subarray(56, 72)));
      h = foldStr(h, formatGuidWireLower(body.subarray(72, 88)));
    } else if (sig === 0xa0000004) {
      h = mix(h, body.readUInt32LE(0));
    } else if (sig === 0xa0000005) {
      h = mix(h, body.readUInt32LE(0));
      h = mix(h, body.readUInt32LE(4));
    } else if (sig === 0xa0000008) {
      h = foldStr(h, trimFixedUtf16(body));
    } else if (sig === 0xa0000009) {
      h = mix(h, body.length);
      h = foldBytes(h, body);
    } else if (sig === 0xa000000b) {
      h = foldStr(h, formatGuidWireLower(body.subarray(0, 16)));
      h = mix(h, body.readUInt32LE(16));
    } else {
      throw new Error(`oracle: unexpected extra sig 0x${sig.toString(16)}`);
    }
    pos += bsz;
    blkCount++;
  }
  h = mix(h, blkCount);
  return h;
}

function oracleOneCall(stream) {
  let h = FNV_OFFSET;
  let pos = 0;
  let count = 0;
  while (pos < stream.length) {
    const blen = stream.readUInt32BE(pos);
    pos += 4;
    const blob = stream.subarray(pos, pos + blen);
    pos += blen;
    h = mix(h, blen);
    h = oracleLnk(h, blob);
    count++;
  }
  h = mix(h, count);
  return (h === REJECTED) ? (h ^ 1n) : h;
}

const { count, stream } = generateAll();
writeFileSync(OUT_PATH, stream);

const sha256 = createHash('sha256').update(stream).digest('hex');
const checksum = oracleOneCall(stream);

console.log(`fixture:  ${OUT_PATH}`);
console.log(`records:  ${count} .lnk files`);
console.log(`size:     ${stream.length} bytes (${(stream.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:   ${sha256}`);
console.log(`checksum: 0x${checksum.toString(16).padStart(16, '0')} (${checksum.toString(10)})`);
