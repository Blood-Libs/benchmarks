#!/usr/bin/env node
// Deterministic Protomaps PMTiles v3 fixture generator + independent wire oracle
// for 201-pmtiles (Blood `pmtiles 0.1.0` vs Rust `pmtiles 0.28.1`).
//
// Produces _bench/201-pmtiles/fixture.bin (~235 KiB):
//   Framing:
//     [pmtiles_len: u32 LE][pmtiles_bytes][num_queries: u32 LE][(z: u8, x: u32 LE, y: u32 LE)...]
//   Embedded canonical PMTiles v3 archive:
//     - 127-byte canonical header (version=3, clustered=true, internal_compression=None,
//       tile_compression=None, tile_type=Mvt, min_zoom=0, max_zoom=14)
//     - 1 root directory with 16 leaf directory pointers (run_length == 0)
//     - 16 leaf directories x 250 entries = 4,000 tile entries (including run_length > 1
//       for repeated tiles and contiguous offset==0 optimization)
//     - 256 unique synthetic MVT vector tile payloads (~200 KiB total tile_data)
//   Query workload:
//     - 1,500 deterministic (z, x, y) queries shuffled across all 16 leaf directories:
//       exact entry hits, run_length > 1 interior hits, and gap misses.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

// Cumulative tile counts before each zoom level (PMTiles v3 TZ_VALUES)
const TZ_VALUES = [];
{
  let acc = 0n;
  for (let z = 0; z < 32; z++) {
    TZ_VALUES.push(acc);
    acc += 1n << BigInt(2 * z);
  }
}

// Deterministic Mulberry32 PRNG (no Math.random, no Date.now)
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// Reference PMTiles v3 Hilbert curve bijection
function rot(n, rx, ry, x, y) {
  if (ry === 0n) {
    if (rx === 1n) {
      x = n - 1n - x;
      y = n - 1n - y;
    }
    return [y, x];
  }
  return [x, y];
}

function zxyToTileId(z, x, y) {
  if (z === 0) return 0n;
  const n = 1n << BigInt(z);
  let tx = BigInt(x);
  let ty = BigInt(y);
  let d = 0n;
  for (let s = n >> 1n; s > 0n; s >>= 1n) {
    const rx = (tx & s) > 0n ? 1n : 0n;
    const ry = (ty & s) > 0n ? 1n : 0n;
    d += s * s * ((3n * rx) ^ ry);
    [tx, ty] = rot(n, rx, ry, tx, ty);
  }
  return TZ_VALUES[z] + d;
}

function tileIdToZxy(id) {
  let z = 0;
  for (let i = 0; i < TZ_VALUES.length; i++) {
    if (id < TZ_VALUES[i]) break;
    z = i;
  }
  if (z === 0) return [0, 0, 0];
  let t = id - TZ_VALUES[z];
  const n = 1n << BigInt(z);
  let x = 0n;
  let y = 0n;
  for (let s = 1n; s < n; s <<= 1n) {
    const rx = 1n & (t >> 1n);
    const ry = 1n & (t ^ rx);
    [x, y] = rot(s, rx, ry, x, y);
    x += s * rx;
    y += s * ry;
    t >>= 2n;
  }
  return [z, Number(x), Number(y)];
}

// LEB128 unsigned varint encoder/decoder
function encodeVarint(val, out) {
  let v = BigInt(val);
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
}

function readVarint(buf, pos) {
  let val = 0n;
  let shift = 0n;
  let i = pos;
  while (i < buf.length) {
    const b = buf[i++];
    if (shift === 63n) {
      if (b > 1) throw new Error('varint overflow');
      val |= BigInt(b) << 63n;
      return [val, i];
    }
    val |= BigInt(b & 0x7f) << shift;
    if (b < 0x80) return [val, i];
    shift += 7n;
  }
  throw new Error('varint truncated');
}

function serializeDirectory(entries) {
  const bytes = [];
  encodeVarint(entries.length, bytes);
  let prevId = 0n;
  for (const e of entries) {
    if (e.tileId < prevId) throw new Error('unsorted directory');
    encodeVarint(e.tileId - prevId, bytes);
    prevId = e.tileId;
  }
  for (const e of entries) {
    encodeVarint(e.runLength, bytes);
  }
  for (const e of entries) {
    encodeVarint(e.length, bytes);
  }
  let prevOff = 0n;
  let prevLen = 0n;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (i > 0 && e.offset === prevOff + prevLen) {
      encodeVarint(0n, bytes);
    } else {
      encodeVarint(e.offset + 1n, bytes);
    }
    prevOff = e.offset;
    prevLen = BigInt(e.length);
  }
  return Buffer.from(bytes);
}

function decodeDirectory(buf) {
  const [nBig, p0] = readVarint(buf, 0);
  const n = Number(nBig);
  const entries = new Array(n);
  let pos = p0;
  let accId = 0n;
  for (let i = 0; i < n; i++) {
    const [d, np] = readVarint(buf, pos);
    pos = np;
    accId += d;
    entries[i] = { tileId: accId, runLength: 0, length: 0, offset: 0n };
  }
  for (let i = 0; i < n; i++) {
    const [rl, np] = readVarint(buf, pos);
    pos = np;
    entries[i].runLength = Number(rl);
  }
  for (let i = 0; i < n; i++) {
    const [ln, np] = readVarint(buf, pos);
    pos = np;
    entries[i].length = Number(ln);
  }
  for (let i = 0; i < n; i++) {
    const [rawOff, np] = readVarint(buf, pos);
    pos = np;
    if (rawOff === 0n) {
      if (i === 0) throw new Error('offset 0 at entry 0');
      entries[i].offset = entries[i - 1].offset + BigInt(entries[i - 1].length);
    } else {
      entries[i].offset = rawOff - 1n;
    }
  }
  return entries;
}

function findTileInEntries(entries, tileId) {
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (entries[mid].tileId <= tileId) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo === 0) return null;
  const cand = entries[lo - 1];
  if (cand.runLength === 0) return cand;
  if (tileId - cand.tileId < BigInt(cand.runLength)) return cand;
  return null;
}

// Generate 256 realistic deterministic synthetic MVT protobuf tile payloads (~600-900B each)
function buildUniqueMvtTiles(rng, count) {
  const layerNames = ['roads', 'buildings', 'water', 'landuse', 'pois', 'transit', 'boundaries', 'labels'];
  const tiles = [];
  let offset = 0n;
  for (let i = 0; i < count; i++) {
    const size = 600 + (rng() % 320); // ~760B average => ~195 KiB total for 256 tiles
    const buf = Buffer.alloc(size);
    const lname = layerNames[i % layerNames.length];
    // Synthetic MVT Layer header prefix (field 3 length-delimited + version 2 + name + extent 4096)
    let p = 0;
    buf[p++] = 0x1a;
    buf[p++] = 0x7f;
    buf[p++] = 0x78; buf[p++] = 0x02; // version = 2
    buf[p++] = 0x0a; buf[p++] = lname.length;
    for (let k = 0; k < lname.length; k++) buf[p++] = lname.charCodeAt(k);
    buf[p++] = 0x28; buf[p++] = 0x80; buf[p++] = 0x20; // extent = 4096
    // Fill deterministic feature geometry/property payload bytes
    while (p + 4 <= size) {
      buf.writeUInt32LE(rng(), p);
      p += 4;
    }
    while (p < size) {
      buf[p++] = rng() & 0xff;
    }
    tiles.push({ offset, length: size, bytes: buf });
    offset += BigInt(size);
  }
  return { tiles, tileDataBuf: Buffer.concat(tiles.map((t) => t.bytes)) };
}

function generateFixture() {
  const rng = makeRng(0x201_CAFE);

  const NUM_UNIQUE_TILES = 256;
  const NUM_LEAVES = 16;
  const ENTRIES_PER_LEAF = 250;
  const TOTAL_ENTRIES = NUM_LEAVES * ENTRIES_PER_LEAF; // 4,000 entries
  const NUM_QUERIES = 1500;

  const { tiles, tileDataBuf } = buildUniqueMvtTiles(rng, NUM_UNIQUE_TILES);

  // Build 4,000 sorted Hilbert directory entries spanning z=0..=14!
  // Zoom allocation summing to 4,000 entries:
  //   z=0:1, z=1:4, z=2:16, z=3:64, z=4:96, z=5:179, z=6:240, z=7:300,
  //   z=8:350, z=9:380, z=10:420, z=11:450, z=12:475, z=13:500, z=14:525  (total = 4000)
  const zoomCounts = [1, 4, 16, 64, 96, 179, 240, 300, 350, 380, 420, 450, 475, 500, 525];
  const entries = [];
  const gapMissIds = [];
  let nAddressedTiles = 0n;

  for (let z = 0; z <= 14; z++) {
    const count = zoomCounts[z];
    const zStart = TZ_VALUES[z];
    const zEnd = TZ_VALUES[z + 1];
    let cur = zStart;

    for (let i = 0; i < count; i++) {
      const remainingAfter = BigInt(count - 1 - i);
      const slack = (zEnd - cur) - (remainingAfter + 1n);

      // Decide run_length: z<=3 dense pyramid (rl=1), z>=4 ~25% have run_length 2..=6
      let rl = 1;
      if (z >= 4 && (rng() % 4) === 0 && slack >= 1n) {
        const want = 2 + (rng() % 5);
        const maxRl = Number(slack + 1n < 6n ? slack + 1n : 6n);
        rl = want <= maxRl ? want : maxRl;
      }

      // Assign one of 256 unique tiles; alternate sequential (contiguous offset==0) and deduplicated reuse
      let tileIdx;
      if ((entries.length % 3) === 0) {
        tileIdx = entries.length % NUM_UNIQUE_TILES;
      } else if ((entries.length % 3) === 1 && entries.length > 0) {
        // Adjacent unique tile to produce contiguous offset == prev_off + prev_len -> encoded as 0!
        const prevIdx = (entries.length - 1) % NUM_UNIQUE_TILES;
        tileIdx = (prevIdx + 1) % NUM_UNIQUE_TILES;
      } else {
        tileIdx = rng() % NUM_UNIQUE_TILES;
      }
      const tile = tiles[tileIdx];

      entries.push({
        tileId: cur,
        offset: tile.offset,
        length: tile.length,
        runLength: rl,
      });
      nAddressedTiles += BigInt(rl);

      // Advance cur by runLength + bounded gap so all remaining entries stay strictly < zEnd
      const nextBase = cur + BigInt(rl);
      let gap = 0n;
      if (z >= 4 && remainingAfter > 0n) {
        const availForGaps = (zEnd - nextBase) - remainingAfter;
        const avgGap = availForGaps / remainingAfter;
        const maxGap = avgGap > 400n ? 400n : avgGap;
        if (maxGap >= 1n) {
          gap = 1n + BigInt(rng() % Number(maxGap));
          gapMissIds.push(nextBase);
        }
      }
      cur = nextBase + gap;
    }
  }

  if (entries.length !== TOTAL_ENTRIES) {
    throw new Error(`Expected ${TOTAL_ENTRIES} entries, got ${entries.length}`);
  }

  // Split into 16 leaf directories of 250 entries each + 1 root directory of 16 leaf pointers
  const leafBufs = [];
  const rootEntries = [];
  let leafOffset = 0n;
  for (let l = 0; l < NUM_LEAVES; l++) {
    const chunk = entries.slice(l * ENTRIES_PER_LEAF, (l + 1) * ENTRIES_PER_LEAF);
    const leafBuf = serializeDirectory(chunk);
    leafBufs.push(leafBuf);
    rootEntries.push({
      tileId: chunk[0].tileId,
      offset: leafOffset,
      length: leafBuf.length,
      runLength: 0, // leaf directory pointer
    });
    leafOffset += BigInt(leafBuf.length);
  }
  const rootBuf = serializeDirectory(rootEntries);
  const leavesBuf = Buffer.concat(leafBufs);

  const metaJson = JSON.stringify({
    name: 'Blood-Libs 201-pmtiles Benchmark',
    description: 'Deterministic PMTiles v3 MVT benchmark archive (z0-z14, 16 leaves, 4000 entries, 256 unique tiles)',
    vector_layers: [
      { id: 'roads', minzoom: 0, maxzoom: 14 },
      { id: 'buildings', minzoom: 10, maxzoom: 14 },
    ],
  });
  const metaBuf = Buffer.from(metaJson, 'utf8');

  // Canonical PMTiles v3 header (127 bytes)
  const HEADER_SIZE = 127;
  const rootOff = BigInt(HEADER_SIZE);
  const metaOff = rootOff + BigInt(rootBuf.length);
  const leafOff = metaOff + BigInt(metaBuf.length);
  const dataOff = leafOff + BigInt(leavesBuf.length);

  const hdr = Buffer.alloc(HEADER_SIZE);
  hdr.write('PMTiles', 0, 'ascii');
  hdr[7] = 3; // spec_version = 3
  hdr.writeBigUInt64LE(rootOff, 8);
  hdr.writeBigUInt64LE(BigInt(rootBuf.length), 16);
  hdr.writeBigUInt64LE(metaOff, 24);
  hdr.writeBigUInt64LE(BigInt(metaBuf.length), 32);
  hdr.writeBigUInt64LE(leafOff, 40);
  hdr.writeBigUInt64LE(BigInt(leavesBuf.length), 48);
  hdr.writeBigUInt64LE(dataOff, 56);
  hdr.writeBigUInt64LE(BigInt(tileDataBuf.length), 64);
  hdr.writeBigUInt64LE(nAddressedTiles, 72);
  hdr.writeBigUInt64LE(BigInt(entries.length), 80);
  hdr.writeBigUInt64LE(BigInt(NUM_UNIQUE_TILES), 88);
  hdr[96] = 1; // clustered = true
  hdr[97] = 1; // internal_compression = None
  hdr[98] = 1; // tile_compression = None
  hdr[99] = 1; // tile_type = Mvt
  hdr[100] = 0; // min_zoom = 0
  hdr[101] = 14; // max_zoom = 14
  hdr.writeInt32LE(-470000000, 102); // min_lon_e7 (-47.0)
  hdr.writeInt32LE(-238000000, 106); // min_lat_e7 (-23.8)
  hdr.writeInt32LE(-462000000, 110); // max_lon_e7 (-46.2)
  hdr.writeInt32LE(-232000000, 114); // max_lat_e7 (-23.2)
  hdr[118] = 10; // center_zoom = 10
  hdr.writeInt32LE(-466333080, 119); // center_lon_e7
  hdr.writeInt32LE(-235505200, 123); // center_lat_e7

  const pmtilesBuf = Buffer.concat([hdr, rootBuf, metaBuf, leavesBuf, tileDataBuf]);

  // Build 1,500 deterministic queries (z, x, y):
  //   - 900 exact entry hits covering all 16 leaves (at least 56 per leaf)
  //   - 350 run-length > 1 interior hits
  //   - 250 gap misses (plus past-end miss)
  const runEntries = entries.filter((e) => e.runLength > 1);
  const queryIds = [];

  for (let i = 0; i < 900; i++) {
    const leaf = i % NUM_LEAVES;
    const idxInLeaf = rng() % ENTRIES_PER_LEAF;
    const e = entries[leaf * ENTRIES_PER_LEAF + idxInLeaf];
    queryIds.push(e.tileId);
  }
  for (let i = 0; i < 350; i++) {
    const e = runEntries[rng() % runEntries.length];
    const sub = 1 + (rng() % (e.runLength - 1));
    queryIds.push(e.tileId + BigInt(sub));
  }
  for (let i = 0; i < 250; i++) {
    const mid = gapMissIds[rng() % gapMissIds.length];
    queryIds.push(mid);
  }

  // Deterministic Fisher-Yates shuffle across all 1,500 queries
  for (let i = queryIds.length - 1; i > 0; i--) {
    const j = rng() % (i + 1);
    const tmp = queryIds[i];
    queryIds[i] = queryIds[j];
    queryIds[j] = tmp;
  }

  const queryBuf = Buffer.alloc(4 + queryIds.length * 9);
  queryBuf.writeUInt32LE(queryIds.length, 0);
  for (let i = 0; i < queryIds.length; i++) {
    const [z, x, y] = tileIdToZxy(queryIds[i]);
    const base = 4 + i * 9;
    queryBuf[base] = z;
    queryBuf.writeUInt32LE(x >>> 0, base + 1);
    queryBuf.writeUInt32LE(y >>> 0, base + 5);
  }

  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(pmtilesBuf.length, 0);

  const fixture = Buffer.concat([prefix, pmtilesBuf, queryBuf]);
  return {
    fixture,
    stats: {
      pmtilesBytes: pmtilesBuf.length,
      rootDirBytes: rootBuf.length,
      metaBytes: metaBuf.length,
      leafDirsBytes: leavesBuf.length,
      tileDataBytes: tileDataBuf.length,
      nAddressedTiles: Number(nAddressedTiles),
      nTileEntries: entries.length,
      nTileContents: NUM_UNIQUE_TILES,
      runEntryCount: runEntries.length,
      numQueries: queryIds.length,
    },
  };
}

// Independent JS Wire Oracle (must match Blood & Rust kernels bit-for-bit!)
function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function oracleOneCall(data) {
  if (data.length < 8) return REJECTED;
  const pmLen = data.readUInt32LE(0);
  if (pmLen < 127 || 4 + pmLen + 4 > data.length) return REJECTED;
  const pm = data.subarray(4, 4 + pmLen);
  const numQueries = data.readUInt32LE(4 + pmLen);
  if (numQueries === 0 || 4 + pmLen + 4 + numQueries * 9 !== data.length) return REJECTED;

  if (pm.subarray(0, 7).toString('ascii') !== 'PMTiles') return REJECTED;
  const specVersion = pm[7];
  if (specVersion !== 3) return REJECTED;
  const rootOff = pm.readBigUInt64LE(8);
  const rootLen = pm.readBigUInt64LE(16);
  const metaOff = pm.readBigUInt64LE(24);
  const metaLen = pm.readBigUInt64LE(32);
  const leafOff = pm.readBigUInt64LE(40);
  const leafLen = pm.readBigUInt64LE(48);
  const dataOff = pm.readBigUInt64LE(56);
  const dataLen = pm.readBigUInt64LE(64);
  const nAddr = pm.readBigUInt64LE(72);
  const nEnt = pm.readBigUInt64LE(80);
  const nCont = pm.readBigUInt64LE(88);
  const clustered = pm[96] === 1;
  const intComp = pm[97];
  const tileComp = pm[98];
  const tileType = pm[99];
  const minZoom = pm[100];
  const maxZoom = pm[101];

  if (intComp !== 1 || tileComp !== 1 || tileType !== 1) return REJECTED;
  const pmLenBig = BigInt(pm.length);
  if (rootOff + rootLen > pmLenBig || metaOff + metaLen > pmLenBig ||
      leafOff + leafLen > pmLenBig || dataOff + dataLen > pmLenBig) {
    return REJECTED;
  }

  let h = FNV_OFFSET;
  h = mix(h, BigInt(specVersion));
  h = mix(h, rootLen);
  h = mix(h, leafLen);
  h = mix(h, dataLen);
  h = mix(h, nAddr);
  h = mix(h, nEnt);
  h = mix(h, nCont);
  h = mix(h, clustered ? 1n : 0n);
  h = mix(h, BigInt(minZoom));
  h = mix(h, BigInt(maxZoom));

  const rootDir = decodeDirectory(pm.subarray(Number(rootOff), Number(rootOff + rootLen)));
  const leafCache = new Map();
  let foundCount = 0n;
  let missCount = 0n;
  let totalTileBytes = 0n;

  const qBase = 4 + pmLen + 4;
  for (let q = 0; q < numQueries; q++) {
    const off = qBase + q * 9;
    const z = data[off];
    const x = data.readUInt32LE(off + 1);
    const y = data.readUInt32LE(off + 5);
    const tid = zxyToTileId(z, x, y);
    const [bz, bx, by] = tileIdToZxy(tid);
    if (bz !== z || bx !== x || by !== y) return REJECTED;

    h = mix(h, tid);
    let entry = findTileInEntries(rootDir, tid);
    if (entry !== null && entry.runLength === 0) {
      const key = `${entry.offset}:${entry.length}`;
      let leafDir = leafCache.get(key);
      if (leafDir === undefined) {
        const absStart = Number(leafOff + entry.offset);
        const absEnd = absStart + entry.length;
        leafDir = decodeDirectory(pm.subarray(absStart, absEnd));
        leafCache.set(key, leafDir);
      }
      entry = findTileInEntries(leafDir, tid);
      if (entry !== null && entry.runLength === 0) return REJECTED;
    }

    if (entry !== null) {
      const tStart = Number(dataOff + entry.offset);
      const tEnd = tStart + entry.length;
      if (tEnd > pm.length) return REJECTED;
      h = mix(h, 1n);
      h = mix(h, entry.offset);
      h = mix(h, BigInt(entry.length));
      h = foldBytes(h, pm.subarray(tStart, tEnd));
      foundCount += 1n;
      totalTileBytes += BigInt(entry.length);
    } else {
      h = mix(h, 0n);
      missCount += 1n;
    }
  }

  if (foundCount === 0n) return REJECTED;
  h = mix(h, BigInt(numQueries));
  h = mix(h, foundCount);
  h = mix(h, missCount);
  h = mix(h, BigInt(leafCache.size));
  h = mix(h, totalTileBytes);
  return {
    checksum: h === REJECTED ? (h ^ 1n) : h,
    foundCount: Number(foundCount),
    missCount: Number(missCount),
    decodedLeaves: leafCache.size,
    totalTileBytes: Number(totalTileBytes),
  };
}

const { fixture, stats } = generateFixture();
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash('sha256').update(fixture).digest('hex');
const oracle = oracleOneCall(fixture);

console.log(JSON.stringify({
  path: OUT_PATH,
  sizeBytes: fixture.length,
  sizeKiB: Number((fixture.length / 1024).toFixed(2)),
  sha256,
  stats,
  oracle: {
    checksumHex: '0x' + oracle.checksum.toString(16).padStart(16, '0'),
    checksumDec: oracle.checksum.toString(10),
    foundCount: oracle.foundCount,
    missCount: oracle.missCount,
    decodedLeaves: oracle.decodedLeaves,
    totalTileBytes: oracle.totalTileBytes,
  },
}, null, 2));
