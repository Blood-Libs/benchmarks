#!/usr/bin/env node
// Deterministic Valve VPK v2 fixture generator + independent wire oracle for 225-vpk-wad.
// Generates ~285 KiB canonical VPK v2 archive with 163 assets across 7 extensions + root/extensionless
// entries, combining inline preload bytes, embedded 0x7FFF payloads, IEEE CRC-32, and genuine VPK v2
// ArchiveMd5 + OtherMd5 (RFC 1321 MD5) + Signature sections.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const VPK_MAGIC = 0x55aa1234;
const VPK_VERSION = 2;
const VPK_DIR_ARCHIVE_INDEX = 0x7fff;
const VPK_ENTRY_TERMINATOR = 0xffff;

// ---------------------------------------------------------------------------
// Deterministic PRNG (Mulberry32, fixed seed — zero Math.random / Date)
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

// ---------------------------------------------------------------------------
// Independent IEEE 802.3 CRC-32 (0xEDB88320 reflected)
// ---------------------------------------------------------------------------
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i >>> 0;
  for (let b = 0; b < 8; b++) {
    c = (c & 1) ? ((c >>> 1) ^ 0xedb88320) >>> 0 : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32Ieee(buf, init = 0) {
  let c = (init ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = (CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Parity Checksum Helpers
// ---------------------------------------------------------------------------
const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix64(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function mixBytes(h, buf) {
  h = mix64(h, buf.length);
  for (let i = 0; i < buf.length; i++) {
    h = mix64(h, buf[i]);
  }
  return h;
}

// ---------------------------------------------------------------------------
// Realistic Source-Engine Asset Corpus Builder
// ---------------------------------------------------------------------------
function makeTextPayload(rng, headerLine, targetSize) {
  const lines = [headerLine];
  let len = Buffer.byteLength(headerLine);
  let idx = 0;
  while (len < targetSize) {
    const r = rng();
    const line = `  "param_${idx}" "${(r & 0xffff).toString(16).padStart(4, "0")}_${((r >>> 16) & 0xfff).toString(16)}"\n`;
    lines.push(line);
    len += Buffer.byteLength(line);
    idx++;
  }
  return Buffer.from(lines.join(""), "utf8").subarray(0, targetSize);
}

function makeBinaryPayload(rng, magicStr, targetSize) {
  const out = Buffer.alloc(targetSize);
  const m = Buffer.from(magicStr, "ascii");
  m.copy(out, 0, 0, Math.min(m.length, targetSize));
  let i = Math.min(m.length, targetSize);
  while (i + 4 <= targetSize) {
    out.writeUInt32LE(rng(), i);
    i += 4;
  }
  while (i < targetSize) {
    out[i] = rng() & 0xff;
    i++;
  }
  return out;
}

function buildAssetSpecs() {
  const rng = makeRng(0x225a7701);
  const specs = [];

  const groups = [
    {
      ext: "vmt",
      dirs: ["materials/brick", "materials/metal/rust", "materials/concrete", "materials/skybox"],
      count: 28,
      minSize: 180,
      maxSize: 900,
      mode: "text",
      header: "\"LightmappedGeneric\"\n{\n  \"$basetexture\" \"world/surface\"\n",
    },
    {
      ext: "vtf",
      dirs: ["materials/brick", "materials/metal/rust", "materials/effects/particles"],
      count: 24,
      minSize: 1400,
      maxSize: 4200,
      mode: "bin",
      header: "VTF\0",
    },
    {
      ext: "mdl",
      dirs: ["models/props/industrial", "models/characters/citizen", "models/weapons/view"],
      count: 24,
      minSize: 1600,
      maxSize: 4600,
      mode: "bin",
      header: "IDST",
    },
    {
      ext: "wav",
      dirs: ["sound/weapons/rifle", "sound/ambient/indoor", "sound/physics/metal"],
      count: 24,
      minSize: 1200,
      maxSize: 3800,
      mode: "bin",
      header: "RIFF",
    },
    {
      ext: "lua",
      dirs: ["scripts/vscripts/ai", "scripts/vscripts/gamemode", "scripts/autorun"],
      count: 22,
      minSize: 320,
      maxSize: 1600,
      mode: "text",
      header: "-- Source script module\nlocal M = {}\n",
    },
    {
      ext: "cfg",
      dirs: ["cfg/server", "cfg/client", " "],
      count: 20,
      minSize: 64,
      maxSize: 480,
      mode: "text",
      header: "// Engine configuration\nsv_gravity 600\n",
    },
    {
      ext: "txt",
      dirs: ["resource/ui", "scripts/talker", "docs/notes"],
      count: 18,
      minSize: 96,
      maxSize: 720,
      mode: "text",
      header: "\"Localization\"\n{\n  \"lang\" \"en\"\n",
    },
  ];

  let serial = 0;
  for (const g of groups) {
    for (let i = 0; i < g.count; i++) {
      const dir = g.dirs[i % g.dirs.length];
      const stem = `${g.ext}_asset_${String(i).padStart(3, "0")}`;
      const span = g.maxSize - g.minSize + 1;
      const size = g.minSize + (rng() % span);
      const data =
        g.mode === "text"
          ? makeTextPayload(rng, g.header, size)
          : makeBinaryPayload(rng, g.header, size);

      // Mix of preload-only, preload+embedded, and embedded-only
      let preloadLen = 0;
      const kind = serial % 4;
      if (kind === 0 && size <= 256) {
        preloadLen = size; // Preload-only
      } else if (kind === 0 || kind === 1) {
        preloadLen = Math.min(size, 16 + (rng() % 113)); // Preload + embedded tail
      } else if (kind === 2) {
        preloadLen = 0; // Embedded-only
      } else {
        preloadLen = Math.min(size, 32); // Fixed 32-byte header preload
      }

      const fullPath =
        dir === " " ? `${stem}.${g.ext}` : `${dir}/${stem}.${g.ext}`;
      specs.push({ path: fullPath, ext: g.ext, dir, name: stem, data, preloadLen });
      serial++;
    }
  }

  // Root-level, extensionless, and empty edge-case assets
  specs.push({
    path: "addon.json",
    ext: "json",
    dir: " ",
    name: "addon",
    data: Buffer.from('{"title":"Standard Asset Pack","type":"model","tags":["fun"]}\n', "utf8"),
    preloadLen: 63,
  });
  specs.push({
    path: "LICENSE",
    ext: " ",
    dir: " ",
    name: "LICENSE",
    data: Buffer.from("MIT License\nCopyright (c) 2026 Asset Pack Authors\n", "utf8"),
    preloadLen: 16,
  });
  specs.push({
    path: "docs/README",
    ext: " ",
    dir: "docs",
    name: "README",
    data: Buffer.alloc(0),
    preloadLen: 0,
  });

  return specs;
}

// ---------------------------------------------------------------------------
// Serialize Canonical VPK v2 Wire Buffer
// ---------------------------------------------------------------------------
function encodeVpkV2(specs) {
  // Sort deterministically by (ext, dir, name)
  const sorted = [...specs].sort((a, b) => {
    if (a.ext !== b.ext) return a.ext < b.ext ? -1 : 1;
    if (a.dir !== b.dir) return a.dir < b.dir ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  const treeChunks = [];
  const embeddedChunks = [];
  let embeddedCursor = 0;

  const pushCStr = (s) => {
    treeChunks.push(Buffer.from(s, "utf8"));
    treeChunks.push(Buffer.from([0]));
  };

  let i = 0;
  while (i < sorted.length) {
    const curExt = sorted[i].ext;
    pushCStr(curExt);

    while (i < sorted.length && sorted[i].ext === curExt) {
      const curDir = sorted[i].dir;
      pushCStr(curDir);

      while (i < sorted.length && sorted[i].ext === curExt && sorted[i].dir === curDir) {
        const s = sorted[i];
        const preLen = Math.min(s.preloadLen, s.data.length);
        const preload = s.data.subarray(0, preLen);
        const tail = s.data.subarray(preLen);
        const tailOff = tail.length === 0 ? 0 : embeddedCursor;
        if (tail.length > 0) {
          embeddedChunks.push(tail);
          embeddedCursor += tail.length;
        }
        const crc = crc32Ieee(s.data);

        pushCStr(s.name);
        const rec = Buffer.alloc(18);
        rec.writeUInt32LE(crc, 0);
        rec.writeUInt16LE(preLen, 4);
        rec.writeUInt16LE(VPK_DIR_ARCHIVE_INDEX, 6);
        rec.writeUInt32LE(tailOff, 8);
        rec.writeUInt32LE(tail.length, 12);
        rec.writeUInt16LE(VPK_ENTRY_TERMINATOR, 16);
        treeChunks.push(rec);
        if (preLen > 0) treeChunks.push(preload);
        i++;
      }
      treeChunks.push(Buffer.from([0]));
    }
    treeChunks.push(Buffer.from([0]));
  }
  treeChunks.push(Buffer.from([0]));

  const treeBuf = Buffer.concat(treeChunks);
  const embeddedBuf = Buffer.concat(embeddedChunks);

  // Build 4 deterministic ArchiveMd5 entries (4 * 28 = 112 bytes) covering embedded quarters
  const amChunks = [];
  const quarter = Math.floor(embeddedBuf.length / 4);
  for (let q = 0; q < 4; q++) {
    const start = q * quarter;
    const end = q === 3 ? embeddedBuf.length : (q + 1) * quarter;
    const slice = embeddedBuf.subarray(start, end);
    const rec = Buffer.alloc(28);
    rec.writeUInt32LE(VPK_DIR_ARCHIVE_INDEX, 0);
    rec.writeUInt32LE(start, 4);
    rec.writeUInt32LE(slice.length, 8);
    crypto.createHash("md5").update(slice).digest().copy(rec, 12);
    amChunks.push(rec);
  }
  const amBuf = Buffer.concat(amChunks);

  // Deterministic SignatureSection (4 + 64 + 4 + 64 = 136 bytes)
  const pk = Buffer.alloc(64);
  const sig = Buffer.alloc(64);
  for (let k = 0; k < 64; k++) {
    pk[k] = (k * 37 + 11) & 0xff;
    sig[k] = (k * 53 + 29) & 0xff;
  }
  const sigBuf = Buffer.alloc(8 + pk.length + sig.length);
  sigBuf.writeUInt32LE(pk.length, 0);
  pk.copy(sigBuf, 4);
  sigBuf.writeUInt32LE(sig.length, 4 + pk.length);
  sig.copy(sigBuf, 8 + pk.length);

  // 28-byte VPK v2 header
  const header = Buffer.alloc(28);
  header.writeUInt32LE(VPK_MAGIC, 0);
  header.writeUInt32LE(VPK_VERSION, 4);
  header.writeUInt32LE(treeBuf.length, 8);
  header.writeUInt32LE(embeddedBuf.length, 12);
  header.writeUInt32LE(amBuf.length, 16);
  header.writeUInt32LE(48, 20);
  header.writeUInt32LE(sigBuf.length, 24);

  // Authentic OtherMd5 (48 bytes): tree_md5 + archive_md5 + whole_file_md5
  const treeMd5 = crypto.createHash("md5").update(treeBuf).digest();
  const amMd5 = crypto.createHash("md5").update(amBuf).digest();
  const prefixBeforeWhole = Buffer.concat([header, treeBuf, embeddedBuf, amBuf, treeMd5, amMd5]);
  const wholeMd5 = crypto.createHash("md5").update(prefixBeforeWhole).digest();

  return Buffer.concat([prefixBeforeWhole, wholeMd5, sigBuf]);
}

// ---------------------------------------------------------------------------
// Independent Wire-Level JS Oracle (Re-parses Raw Bytes From Scratch!)
// ---------------------------------------------------------------------------
function oracleOneCall(data) {
  if (data.length < 12) return REJECTED;
  if (data.readUInt32LE(0) !== VPK_MAGIC) return REJECTED;
  const version = data.readUInt32LE(4);
  const treeSize = data.readUInt32LE(8);
  const headerSize = version === 1 ? 12 : version === 2 ? 28 : -1;
  if (headerSize < 0 || data.length < headerSize) return REJECTED;
  const treeEnd = headerSize + treeSize;
  if (treeEnd > data.length) return REJECTED;

  let pos = headerSize;
  const readCStr = () => {
    const nul = data.indexOf(0, pos);
    if (nul < 0 || nul >= treeEnd) throw new Error("unterminated cstr");
    const s = data.toString("utf8", pos, nul);
    pos = nul + 1;
    return s;
  };

  let count = 0n;
  let sum = 0n;
  let xorAcc = 0n;

  while (true) {
    const ext = readCStr();
    if (ext.length === 0) break;
    const normExt = ext === " " ? "" : ext;

    while (true) {
      const dir = readCStr();
      if (dir.length === 0) break;
      const normDir = dir === " " ? "" : dir;

      while (true) {
        const name = readCStr();
        if (name.length === 0) break;
        const normName = name === " " ? "" : name;

        if (pos + 18 > treeEnd) return REJECTED;
        const crc32 = data.readUInt32LE(pos);
        const preloadLen = data.readUInt16LE(pos + 4);
        const archiveIdx = data.readUInt16LE(pos + 6);
        const entryOffset = data.readUInt32LE(pos + 8);
        const entryLen = data.readUInt32LE(pos + 12);
        const term = data.readUInt16LE(pos + 16);
        pos += 18;
        if (term !== VPK_ENTRY_TERMINATOR) return REJECTED;
        if (pos + preloadLen > treeEnd) return REJECTED;
        const preload = data.subarray(pos, pos + preloadLen);
        pos += preloadLen;

        if (archiveIdx !== VPK_DIR_ARCHIVE_INDEX) return REJECTED;
        const embStart = treeEnd + entryOffset;
        const embEnd = embStart + entryLen;
        if (embEnd > data.length) return REJECTED;
        const embedded = data.subarray(embStart, embEnd);

        const actualCrc = crc32Ieee(embedded, crc32Ieee(preload, 0));
        if (actualCrc !== crc32) return REJECTED;

        let fullPath = normDir ? `${normDir}/${normName}` : normName;
        if (normExt) fullPath += `.${normExt}`;
        const pathBytes = Buffer.from(fullPath, "utf8");

        let eh = FNV_OFFSET;
        eh = mixBytes(eh, pathBytes);
        eh = mix64(eh, crc32);
        eh = mix64(eh, preload.length);
        eh = mix64(eh, embedded.length);
        eh = mixBytes(eh, preload);
        eh = mixBytes(eh, embedded);

        count = (count + 1n) & MASK64;
        sum = (sum + eh) & MASK64;
        xorAcc = (xorAcc ^ eh) & MASK64;
      }
    }
  }

  if (count === 0n) return REJECTED;
  let h = FNV_OFFSET;
  h = mix64(h, version);
  h = mix64(h, count);
  h = mix64(h, sum);
  h = mix64(h, xorAcc);
  return h === REJECTED ? (h ^ 1n) : h;
}

const specs = buildAssetSpecs();
const vpkBytes = encodeVpkV2(specs);
fs.writeFileSync(OUT_PATH, vpkBytes);

const sha256 = crypto.createHash("sha256").update(vpkBytes).digest("hex");
const checksum = oracleOneCall(vpkBytes);
const hexCs = `0x${checksum.toString(16).padStart(16, "0")}`;

console.log(`fixture=${OUT_PATH}`);
console.log(`bytes=${vpkBytes.length} (${(vpkBytes.length / 1024).toFixed(2)} KiB)`);
console.log(`entries=${specs.length}`);
console.log(`sha256=${sha256}`);
console.log(`fnv1a_hex=${hexCs}`);
console.log(`fnv1a_dec=${checksum.toString(10)}`);
