#!/usr/bin/env node
// Deterministic fixture generator for 70-bencode-torrent benchmark (~120 KB).
// Generates 40 realistic canonical BEP-3/BEP-12/BEP-19/BEP-52 .torrent Bencode blobs
// (v1 single-file, v1 multi-file, v2 BEP-52 file-tree + piece layers, and hybrid v1+v2),
// concatenated with u32 little-endian length prefixes: [len: u32 LE][blob_bytes]...
// Zero Math.random(), zero wall-clock reads — 100% reproducible across runs.
// Compatible with both Blood `bencode_torrent` v0.1.0 and Rust `bendy` 0.6.1.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x70be4c0d);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

function detHash(algo, label) {
  return createHash(algo).update(label).digest();
}

// --- Canonical BEP-3 Bencode Encoder & Strict Decoder (independent JS oracle) ---
// Value representation:
//   - BigInt or integer Number -> Bencode integer
//   - Buffer or string -> Bencode byte string
//   - Array -> Bencode list
//   - Map<Buffer|string, Value> or { __dict: Array<[Buffer, Value]> } -> Bencode dict (sorted by raw bytes)

function toBuf(x) {
  if (Buffer.isBuffer(x)) return x;
  return Buffer.from(String(x), 'utf8');
}

function encodeBencode(val) {
  const parts = [];
  function emit(v) {
    if (typeof v === 'bigint' || typeof v === 'number') {
      parts.push(Buffer.from(`i${v.toString()}e`, 'ascii'));
    } else if (Buffer.isBuffer(v)) {
      parts.push(Buffer.from(`${v.length}:`, 'ascii'), v);
    } else if (typeof v === 'string') {
      const b = Buffer.from(v, 'utf8');
      parts.push(Buffer.from(`${b.length}:`, 'ascii'), b);
    } else if (Array.isArray(v)) {
      parts.push(Buffer.from('l', 'ascii'));
      for (const item of v) emit(item);
      parts.push(Buffer.from('e', 'ascii'));
    } else if (v && typeof v === 'object') {
      const pairs = v.__dict
        ? v.__dict.map(([k, val2]) => [toBuf(k), val2])
        : Object.entries(v).map(([k, val2]) => [toBuf(k), val2]);
      pairs.sort((a, b) => Buffer.compare(a[0], b[0]));
      for (let i = 1; i < pairs.length; i++) {
        if (Buffer.compare(pairs[i - 1][0], pairs[i][0]) === 0) {
          throw new Error('Duplicate bencode dict key');
        }
      }
      parts.push(Buffer.from('d', 'ascii'));
      for (const [kb, val2] of pairs) {
        parts.push(Buffer.from(`${kb.length}:`, 'ascii'), kb);
        emit(val2);
      }
      parts.push(Buffer.from('e', 'ascii'));
    } else {
      throw new Error(`Unsupported value: ${typeof v}`);
    }
  }
  emit(val);
  return Buffer.concat(parts);
}

function decodeBencodeStrict(buf) {
  let pos = 0;
  function parseAt() {
    if (pos >= buf.length) throw new Error('Unexpected EOF');
    const c = buf[pos];
    if (c === 0x69) {
      // 'i'
      pos++;
      const end = buf.indexOf(0x65, pos);
      if (end < 0) throw new Error('Unterminated int');
      const s = buf.slice(pos, end).toString('ascii');
      if (!/^(0|-?[1-9][0-9]*)$/.test(s)) throw new Error(`Bad int: ${s}`);
      pos = end + 1;
      return BigInt(s);
    }
    if (c >= 0x30 && c <= 0x39) {
      const colon = buf.indexOf(0x3a, pos);
      if (colon < 0) throw new Error('Missing colon');
      const ls = buf.slice(pos, colon).toString('ascii');
      if (!/^(0|[1-9][0-9]*)$/.test(ls)) throw new Error(`Bad len: ${ls}`);
      const len = Number(ls);
      pos = colon + 1;
      if (pos + len > buf.length) throw new Error('Truncated bytes');
      const out = buf.slice(pos, pos + len);
      pos += len;
      return out;
    }
    if (c === 0x6c) {
      pos++;
      const arr = [];
      while (pos < buf.length && buf[pos] !== 0x65) arr.push(parseAt());
      if (pos >= buf.length) throw new Error('Unterminated list');
      pos++;
      return arr;
    }
    if (c === 0x64) {
      pos++;
      const pairs = [];
      let prevKey = null;
      while (pos < buf.length && buf[pos] !== 0x65) {
        if (buf[pos] < 0x30 || buf[pos] > 0x39) throw new Error('Non-string key');
        const k = parseAt();
        if (prevKey !== null && Buffer.compare(prevKey, k) >= 0) {
          throw new Error('Unsorted or duplicate dict key');
        }
        prevKey = k;
        const v = parseAt();
        pairs.push([k, v]);
      }
      if (pos >= buf.length) throw new Error('Unterminated dict');
      pos++;
      return { __dict: pairs };
    }
    throw new Error(`Unexpected byte 0x${c.toString(16)} at ${pos}`);
  }
  const val = parseAt();
  if (pos !== buf.length) throw new Error(`Trailing bytes at ${pos}`);
  return val;
}

const DISTROS = [
  'ubuntu-24.04.2-server-amd64',
  'debian-12.9.0-amd64-netinst',
  'fedora-workstation-live-41',
  'archlinux-2026.12.01-x86_64',
  'alpine-extended-3.21.0-x86_64',
  'freebsd-14.2-release-amd64',
  'nixos-minimal-24.11-x86_64',
  'opensuse-tumbleweed-dvd',
  'void-live-x86_64-musl',
  'rockylinux-9.5-minimal',
];

const TRACKERS = [
  'https://tracker.alpha.example.org/announce',
  'udp://tracker.beta.example.net:6969/announce',
  'https://tracker.gamma.example.io:8443/announce',
  'udp://backup.delta.example.org:1337/announce',
];

function makePiecesV1(seedLabel, count) {
  const bufs = [];
  for (let i = 0; i < count; i++) {
    bufs.push(detHash('sha1', `${seedLabel}-piece-${i}`));
  }
  return Buffer.concat(bufs);
}

function makePieceLayerV2(seedLabel, count) {
  const bufs = [];
  for (let i = 0; i < count; i++) {
    bufs.push(detHash('sha256', `${seedLabel}-v2-hash-${i}`));
  }
  return Buffer.concat(bufs);
}

// Type 0: BEP-3 v1 single-file .torrent
function makeV1Single(idx) {
  const name = `${DISTROS[idx % DISTROS.length]}-${idx}.iso`;
  const pieceLen = 262144 * (1 << (idx % 4)); // 256 KiB .. 2 MiB
  const nPieces = 60 + (idx % 25); // 1200..1680 bytes of raw binary SHA-1 hashes
  const fileLen = BigInt(pieceLen) * BigInt(nPieces) - BigInt(randInt(1024, 65535));
  return encodeBencode({
    announce: TRACKERS[idx % TRACKERS.length],
    'announce-list': [
      [TRACKERS[idx % TRACKERS.length], TRACKERS[(idx + 1) % TRACKERS.length]],
      [TRACKERS[(idx + 2) % TRACKERS.length]],
    ],
    comment: `Official signed release image #${idx} (${name})`,
    'created by': 'blood-bencode-torrent/0.1.0',
    'creation date': 1767052800 + idx * 3600,
    encoding: 'UTF-8',
    info: {
      length: fileLen,
      name,
      'piece length': pieceLen,
      pieces: makePiecesV1(`v1s-${idx}`, nPieces),
      private: idx % 3 === 0 ? 1 : 0,
    },
    'url-list': [
      `https://mirror1.example.org/releases/${name}`,
      `https://mirror2.example.net/iso/${name}`,
    ],
  });
}

// Type 1: BEP-3 v1 multi-file .torrent
function makeV1Multi(idx) {
  const rootName = `dataset-pack-${DISTROS[idx % DISTROS.length]}-${idx}`;
  const pieceLen = 524288;
  const nFiles = 12 + (idx % 8);
  const files = [];
  let totalLen = 0n;
  for (let f = 0; f < nFiles; f++) {
    const flen = BigInt(randInt(4096, 8 * 1024 * 1024));
    totalLen += flen;
    const sub = f % 3 === 0 ? ['docs', `guide_${f}.md`] : f % 3 === 1 ? ['shards', `part_${f}`, `data_${f}.bin`] : [`manifest_${f}.json`];
    files.push({
      length: flen,
      path: sub,
    });
  }
  const nPieces = 75 + (idx % 20);
  return encodeBencode({
    announce: TRACKERS[(idx + 1) % TRACKERS.length],
    'announce-list': [
      [TRACKERS[0], TRACKERS[1]],
      [TRACKERS[2], TRACKERS[3]],
    ],
    comment: `Multi-file archive #${idx} (${nFiles} files, ${totalLen.toString()} bytes)`,
    'created by': 'blood-bencode-torrent/0.1.0',
    'creation date': 1767100000 + idx * 1800,
    encoding: 'UTF-8',
    info: {
      files,
      name: rootName,
      'piece length': pieceLen,
      pieces: makePiecesV1(`v1m-${idx}`, nPieces),
    },
    'url-list': `https://cdn.example.org/packs/${rootName}/`,
  });
}

// Type 2: BEP-52 v2-only .torrent with deep nested `file tree` & binary-keyed `piece layers`
function makeV2Only(idx) {
  const rootName = `bep52-release-${DISTROS[idx % DISTROS.length]}-${idx}`;
  const pieceLen = 65536 * (1 << (idx % 3)); // 64..256 KiB
  const pieceLayersPairs = [];
  const srcDir = {};
  const dataDir = {};

  for (let f = 0; f < 6; f++) {
    const flen = BigInt(pieceLen * (8 + f) + randInt(1, 4095));
    const rootHash = detHash('sha256', `v2-root-${idx}-src-${f}`);
    srcDir[`module_${f}.rs`] = {
      '': {
        length: flen,
        'pieces root': rootHash,
      },
    };
    pieceLayersPairs.push([rootHash, makePieceLayerV2(`v2-layer-${idx}-src-${f}`, 6 + (f % 4))]);
  }
  for (let f = 0; f < 4; f++) {
    const flen = BigInt(pieceLen * (5 + f) + randInt(1, 1023));
    const rootHash = detHash('sha256', `v2-root-${idx}-data-${f}`);
    dataDir[`shard_${f}.parquet`] = {
      '': {
        length: flen,
        'pieces root': rootHash,
      },
    };
    pieceLayersPairs.push([rootHash, makePieceLayerV2(`v2-layer-${idx}-data-${f}`, 5 + (f % 3))]);
  }

  return encodeBencode({
    announce: TRACKERS[(idx + 2) % TRACKERS.length],
    'announce-list': [[TRACKERS[0], TRACKERS[2]], [TRACKERS[3]]],
    comment: `BitTorrent v2 BEP-52 merkle archive #${idx}`,
    'created by': 'blood-bencode-torrent/0.1.0',
    'creation date': 1767200000 + idx * 900,
    info: {
      'file tree': {
        'README.txt': { '': { length: 1024 } }, // small single-block file (no pieces root required)
        data: dataDir,
        src: {
          core: srcDir,
        },
      },
      'meta version': 2,
      name: rootName,
      'piece length': pieceLen,
    },
    'piece layers': { __dict: pieceLayersPairs },
  });
}

// Type 3: Hybrid v1+v2 .torrent (BEP-3 + BEP-47 padding + BEP-52 file tree & piece layers)
function makeHybrid(idx) {
  const rootName = `hybrid-pack-${DISTROS[idx % DISTROS.length]}-${idx}`;
  const pieceLen = 131072;
  const files = [];
  const treeFiles = {};
  const pieceLayersPairs = [];

  for (let f = 0; f < 5; f++) {
    const flen = pieceLen * (3 + f) + 12345;
    const padLen = pieceLen - (flen % pieceLen);
    const fname = `asset_${f}.tar.zst`;
    files.push({ length: flen, path: ['assets', fname] });
    files.push({ attr: 'p', length: padLen, path: ['.pad', String(padLen)] });

    const rootHash = detHash('sha256', `hyb-root-${idx}-${f}`);
    treeFiles[fname] = {
      '': {
        length: flen,
        'pieces root': rootHash,
      },
    };
    pieceLayersPairs.push([rootHash, makePieceLayerV2(`hyb-layer-${idx}-${f}`, 4 + f)]);
  }

  return encodeBencode({
    announce: TRACKERS[(idx + 3) % TRACKERS.length],
    'announce-list': [[TRACKERS[1], TRACKERS[3]]],
    comment: `Hybrid v1+v2 aligned torrent #${idx}`,
    'created by': 'blood-bencode-torrent/0.1.0',
    'creation date': 1767300000 + idx * 1200,
    encoding: 'UTF-8',
    info: {
      'file tree': { assets: treeFiles },
      files,
      'meta version': 2,
      name: rootName,
      'piece length': pieceLen,
      pieces: makePiecesV1(`hyb-${idx}`, 48 + (idx % 12)),
      private: 1,
    },
    'piece layers': { __dict: pieceLayersPairs },
    'url-list': [`https://hybrid-cdn.example.org/${rootName}/`],
  });
}

const MAKERS = [makeV1Single, makeV1Multi, makeV2Only, makeHybrid];
const NUM_TORRENTS = 40;
const blobs = [];
for (let i = 0; i < NUM_TORRENTS; i++) {
  const blob = MAKERS[i % MAKERS.length](i);
  // Strict canonical roundtrip verification in JS oracle
  const decoded = decodeBencodeStrict(blob);
  const reencoded = encodeBencode(decoded);
  if (!reencoded.equals(blob)) {
    throw new Error(`Torrent #${i} failed canonical roundtrip in JS oracle!`);
  }
  blobs.push(blob);
}

// Concatenate with u32 LE length prefixes: [len: u32 LE][blob_bytes]...
const frameParts = [];
for (const blob of blobs) {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(blob.length, 0);
  frameParts.push(hdr, blob);
}
const fixtureBuf = Buffer.concat(frameParts);
writeFileSync(OUT_PATH, fixtureBuf);

// --- Independent JS Oracle computing exact FNV-1a checksum ---
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK = (1n << 64n) - 1n;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK;
  }
  return h;
}

let h = FNV_OFFSET;
let totalEncoded = 0;
for (const blob of blobs) {
  const decoded = decodeBencodeStrict(blob);
  const reencoded = encodeBencode(decoded);
  if (reencoded.length !== blob.length) throw new Error('Length mismatch');
  h = mix(h, reencoded.length);
  h = foldBytes(h, reencoded);
  totalEncoded += reencoded.length;
}
h = mix(h, blobs.length);
h = mix(h, totalEncoded);

const sha = createHash('sha256').update(fixtureBuf).digest('hex');
console.log(
  `70-bencode-torrent fixture.bin: ${fixtureBuf.length} bytes, ${blobs.length} torrents, ${totalEncoded} payload bytes`
);
console.log(`SHA-256: ${sha}`);
console.log(`Oracle FNV-1a: 0x${h.toString(16).padStart(16, '0')} (${h.toString()})`);
