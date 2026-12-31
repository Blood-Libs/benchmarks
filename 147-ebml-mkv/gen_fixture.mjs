#!/usr/bin/env node
// Deterministic generator + independent EBML wire oracle for benchmark 147-ebml-mkv.
// Produces a realistic ~210 KiB WebM / Matroska container (`fixture.bin`) containing:
// - EBML Header (`DocType = "webm"`, `EBMLVersion = 1`, `EBMLReadVersion = 1`,
//   `EBMLMaxIDLength = 4`, `EBMLMaxSizeLength = 8`, `DocTypeVersion = 4`, `DocTypeReadVersion = 2`)
// - Segment:
//   - Info (`TimestampScale = 1000000`, `Duration = 3600.5` [f64], `MuxingApp`, `WritingApp`)
//   - Tracks (3 TrackEntries: VP9 Video 1920x1080, Opus Audio 48000.0 Hz [f32] 2ch 16-bit + CodecPrivate, WebVTT Subtitle)
//   - Cues (40 CuePoints with exact Segment-relative `CueClusterPosition`s)
//   - 40 Clusters (each with `Timestamp`, 12 `SimpleBlock`s of 256..512 B payload,
//     1 `BlockGroup` containing `Block` + `BlockDuration` + negative signed `ReferenceBlock`,
//     and periodic `Void` padding -> 520 media blocks total)
//
// Usage: node gen_fixture.mjs [output_path]

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

// EBML / Matroska / WebM Element IDs (RFC 8794 / RFC 9559)
const ID_EBML = 0x1a45dfa3;
const ID_EBML_VERSION = 0x4286;
const ID_EBML_READ_VERSION = 0x42f7;
const ID_EBML_MAX_ID_LENGTH = 0x42f2;
const ID_EBML_MAX_SIZE_LENGTH = 0x42f3;
const ID_DOC_TYPE = 0x4282;
const ID_DOC_TYPE_VERSION = 0x4287;
const ID_DOC_TYPE_READ_VERSION = 0x4285;
const ID_VOID = 0xec;

const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_TIMESTAMP_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;
const ID_MUXING_APP = 0x4d80;
const ID_WRITING_APP = 0x5741;

const ID_TRACKS = 0x1654ae6b;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_UID = 0x73c5;
const ID_TRACK_TYPE = 0x83;
const ID_FLAG_ENABLED = 0xb9;
const ID_FLAG_DEFAULT = 0x88;
const ID_DEFAULT_DURATION = 0x23e383;
const ID_LANGUAGE = 0x22b59c;
const ID_CODEC_ID = 0x86;
const ID_CODEC_PRIVATE = 0x63a2;
const ID_VIDEO = 0xe0;
const ID_PIXEL_WIDTH = 0xb0;
const ID_PIXEL_HEIGHT = 0xba;
const ID_DISPLAY_WIDTH = 0x54b0;
const ID_DISPLAY_HEIGHT = 0x54ba;
const ID_AUDIO = 0xe1;
const ID_SAMPLING_FREQUENCY = 0xb5;
const ID_CHANNELS = 0x9f;
const ID_BIT_DEPTH = 0x6264;

const ID_CUES = 0x1c53bb6b;
const ID_CUE_POINT = 0xbb;
const ID_CUE_TIME = 0xb3;
const ID_CUE_TRACK_POSITIONS = 0xb7;
const ID_CUE_TRACK = 0xf7;
const ID_CUE_CLUSTER_POSITION = 0xf1;

const ID_CLUSTER = 0x1f43b675;
const ID_TIMESTAMP = 0xe7;
const ID_SIMPLE_BLOCK = 0xa3;
const ID_BLOCK_GROUP = 0xa0;
const ID_BLOCK = 0xa1;
const ID_BLOCK_DURATION = 0x9b;
const ID_REFERENCE_BLOCK = 0xfb;

// Deterministic PRNG (xorshift64*)
let rngState = 0x147eb_471c_9a23_5d01n;
function nextU64() {
  let x = rngState;
  x ^= (x >> 12n) & MASK64;
  x ^= (x << 25n) & MASK64;
  x ^= (x >> 27n) & MASK64;
  rngState = x;
  return (x * 0x2545f4914f6cdd1dn) & MASK64;
}
function nextRange(min, maxInclusive) {
  const span = BigInt(maxInclusive - min + 1);
  return min + Number(nextU64() % span);
}

// EBML wire encoders
function encodeId(id) {
  if (id <= 0xff) return Buffer.from([id]);
  if (id <= 0xffff) return Buffer.from([(id >> 8) & 0xff, id & 0xff]);
  if (id <= 0xffffff) return Buffer.from([(id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff]);
  return Buffer.from([(id >>> 24) & 0xff, (id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff]);
}

function encodeDataSize(val) {
  const v = BigInt(val);
  let width = 1;
  while (width <= 8) {
    const limit = (1n << BigInt(7 * width)) - 1n;
    if (v < limit) break;
    width++;
  }
  if (width > 8) throw new Error(`VINT overflow: ${val}`);
  const out = Buffer.alloc(width);
  let rem = v;
  for (let i = width - 1; i >= 0; i--) {
    out[i] = Number(rem & 0xffn);
    rem >>= 8n;
  }
  out[0] |= 1 << (8 - width);
  return out;
}

function elem(id, body) {
  return Buffer.concat([encodeId(id), encodeDataSize(body.length), body]);
}

function elemMaster(id, children) {
  return elem(id, Buffer.concat(children));
}

function elemUint(id, val) {
  const v = BigInt(val);
  if (v < 0n) throw new Error(`Negative uint: ${val}`);
  const bytes = [];
  if (v === 0n) {
    bytes.push(0);
  } else {
    let rem = v;
    while (rem > 0n) {
      bytes.unshift(Number(rem & 0xffn));
      rem >>= 8n;
    }
  }
  return elem(id, Buffer.from(bytes));
}

function elemInt(id, val) {
  const v = BigInt(val);
  let len = 1;
  while (len < 8) {
    const half = 1n << BigInt(len * 8 - 1);
    if (v >= -half && v < half) break;
    len++;
  }
  const out = Buffer.alloc(len);
  let rem = v;
  for (let i = len - 1; i >= 0; i--) {
    out[i] = Number(rem & 0xffn);
    rem >>= 8n;
  }
  return elem(id, out);
}

function elemFloat32(id, val) {
  const b = Buffer.alloc(4);
  b.writeFloatBE(val, 0);
  return elem(id, b);
}

function elemFloat64(id, val) {
  const b = Buffer.alloc(8);
  b.writeDoubleBE(val, 0);
  return elem(id, b);
}

function elemStr(id, s) {
  return elem(id, Buffer.from(s, "utf8"));
}

function elemBinary(id, buf) {
  return elem(id, buf);
}

function makeMediaBlockPayload(trackNum, timecodeOffset, flags, bodyLen) {
  const hdr = Buffer.alloc(4);
  // Track number 1..3 fits in 1-byte VINT (0x80 | trackNum)
  hdr[0] = 0x80 | trackNum;
  hdr.writeInt16BE(timecodeOffset, 1);
  hdr[3] = flags;
  const body = Buffer.alloc(bodyLen);
  for (let i = 0; i < bodyLen; i += 8) {
    const r = nextU64();
    const remain = Math.min(8, bodyLen - i);
    for (let j = 0; j < remain; j++) {
      body[i + j] = Number((r >> BigInt(j * 8)) & 0xffn);
    }
  }
  return Buffer.concat([hdr, body]);
}

function buildFixture() {
  // 1. EBML Header
  const ebmlHeader = elemMaster(ID_EBML, [
    elemUint(ID_EBML_VERSION, 1),
    elemUint(ID_EBML_READ_VERSION, 1),
    elemUint(ID_EBML_MAX_ID_LENGTH, 4),
    elemUint(ID_EBML_MAX_SIZE_LENGTH, 8),
    elemStr(ID_DOC_TYPE, "webm"),
    elemUint(ID_DOC_TYPE_VERSION, 4),
    elemUint(ID_DOC_TYPE_READ_VERSION, 2),
  ]);

  // 2. Segment Info
  const info = elemMaster(ID_INFO, [
    elemUint(ID_TIMESTAMP_SCALE, 1_000_000),
    elemFloat64(ID_DURATION, 3600.5),
    elemStr(ID_MUXING_APP, "Blood-EBML-Muxer 0.1.0"),
    elemStr(ID_WRITING_APP, "ebml_mkv-bench-v1"),
  ]);

  // 3. Tracks (3 TrackEntries: VP9 Video, Opus Audio, WebVTT Subtitle)
  const opusHead = Buffer.from([
    0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64,
    0x01, 0x02, 0x38, 0x01, 0x80, 0xbb, 0x00, 0x00,
    0x00, 0x00, 0x00,
  ]);

  const tracks = elemMaster(ID_TRACKS, [
    elemMaster(ID_TRACK_ENTRY, [
      elemUint(ID_TRACK_NUMBER, 1),
      elemUint(ID_TRACK_UID, 100001),
      elemUint(ID_TRACK_TYPE, 1),
      elemUint(ID_FLAG_ENABLED, 1),
      elemUint(ID_FLAG_DEFAULT, 1),
      elemUint(ID_DEFAULT_DURATION, 33333333),
      elemStr(ID_LANGUAGE, "und"),
      elemStr(ID_CODEC_ID, "V_VP9"),
      elemMaster(ID_VIDEO, [
        elemUint(ID_PIXEL_WIDTH, 1920),
        elemUint(ID_PIXEL_HEIGHT, 1080),
        elemUint(ID_DISPLAY_WIDTH, 1920),
        elemUint(ID_DISPLAY_HEIGHT, 1080),
      ]),
    ]),
    elemMaster(ID_TRACK_ENTRY, [
      elemUint(ID_TRACK_NUMBER, 2),
      elemUint(ID_TRACK_UID, 100002),
      elemUint(ID_TRACK_TYPE, 2),
      elemUint(ID_FLAG_ENABLED, 1),
      elemUint(ID_FLAG_DEFAULT, 1),
      elemStr(ID_LANGUAGE, "eng"),
      elemStr(ID_CODEC_ID, "A_OPUS"),
      elemBinary(ID_CODEC_PRIVATE, opusHead),
      elemMaster(ID_AUDIO, [
        elemFloat32(ID_SAMPLING_FREQUENCY, 48000.0),
        elemUint(ID_CHANNELS, 2),
        elemUint(ID_BIT_DEPTH, 16),
      ]),
    ]),
    elemMaster(ID_TRACK_ENTRY, [
      elemUint(ID_TRACK_NUMBER, 3),
      elemUint(ID_TRACK_UID, 100003),
      elemUint(ID_TRACK_TYPE, 17),
      elemUint(ID_FLAG_ENABLED, 1),
      elemUint(ID_FLAG_DEFAULT, 0),
      elemStr(ID_LANGUAGE, "por"),
      elemStr(ID_CODEC_ID, "D_WEBVTT/SUBTITLES"),
    ]),
  ]);

  // 4. Build 40 Clusters (each: Timestamp + 12 SimpleBlocks [256..512 B] + 1 BlockGroup [Block + BlockDuration + ReferenceBlock])
  const NUM_CLUSTERS = 40;
  const SIMPLE_BLOCKS_PER_CLUSTER = 12;
  const clusters = [];
  for (let c = 0; c < NUM_CLUSTERS; c++) {
    const children = [elemUint(ID_TIMESTAMP, c * 1000)];
    for (let b = 0; b < SIMPLE_BLOCKS_PER_CLUSTER; b++) {
      const trackNum = b % 3 === 2 ? 2 : 1;
      const tcOff = b * 80;
      const flags = b === 0 ? 0x80 : 0x00;
      const payLen = nextRange(256, 512);
      const sbPayload = makeMediaBlockPayload(trackNum, tcOff, flags, payLen);
      children.push(elemBinary(ID_SIMPLE_BLOCK, sbPayload));
    }
    // 1 BlockGroup per Cluster (Block + BlockDuration + negative signed ReferenceBlock)
    const bgPayLen = nextRange(320, 448);
    const blkPayload = makeMediaBlockPayload(1, 960, 0x00, bgPayLen);
    const refOffset = -((c % 3) + 1) * 33; // -33, -66, -99
    children.push(
      elemMaster(ID_BLOCK_GROUP, [
        elemBinary(ID_BLOCK, blkPayload),
        elemUint(ID_BLOCK_DURATION, 33),
        elemInt(ID_REFERENCE_BLOCK, refOffset),
      ])
    );
    if (c % 5 === 0) {
      children.push(elemBinary(ID_VOID, Buffer.alloc(16, 0)));
    }
    clusters.push(elemMaster(ID_CLUSTER, children));
  }

  // 5. Build 40 CuePoints with exact converged Segment-relative CueClusterPositions
  function buildCues(baseClusterOffset) {
    const cuePoints = [];
    let rel = baseClusterOffset;
    for (let c = 0; c < NUM_CLUSTERS; c++) {
      cuePoints.push(
        elemMaster(ID_CUE_POINT, [
          elemUint(ID_CUE_TIME, c * 1000),
          elemMaster(ID_CUE_TRACK_POSITIONS, [
            elemUint(ID_CUE_TRACK, 1),
            elemUint(ID_CUE_CLUSTER_POSITION, rel),
          ]),
        ])
      );
      rel += clusters[c].length;
    }
    return elemMaster(ID_CUES, cuePoints);
  }

  let cues = buildCues(info.length + tracks.length + 1024);
  for (let pass = 0; pass < 4; pass++) {
    const nextCues = buildCues(info.length + tracks.length + cues.length);
    if (nextCues.length === cues.length) {
      cues = nextCues;
      break;
    }
    cues = nextCues;
  }

  const segment = elemMaster(ID_SEGMENT, [info, tracks, cues, ...clusters]);
  return Buffer.concat([ebmlHeader, segment]);
}

// ---------------------------------------------------------------------------
// Independent JS EBML Wire Oracle (exact parity with Blood & Rust kernels)
// ---------------------------------------------------------------------------

const TAG_TYPES = new Map([
  [ID_EBML, "Master"],
  [ID_EBML_VERSION, "Uint"],
  [ID_EBML_READ_VERSION, "Uint"],
  [ID_EBML_MAX_ID_LENGTH, "Uint"],
  [ID_EBML_MAX_SIZE_LENGTH, "Uint"],
  [ID_DOC_TYPE, "Utf8"],
  [ID_DOC_TYPE_VERSION, "Uint"],
  [ID_DOC_TYPE_READ_VERSION, "Uint"],
  [ID_VOID, "Binary"],
  [ID_SEGMENT, "Master"],
  [ID_INFO, "Master"],
  [ID_TIMESTAMP_SCALE, "Uint"],
  [ID_DURATION, "Float"],
  [ID_MUXING_APP, "Utf8"],
  [ID_WRITING_APP, "Utf8"],
  [ID_TRACKS, "Master"],
  [ID_TRACK_ENTRY, "Master"],
  [ID_TRACK_NUMBER, "Uint"],
  [ID_TRACK_UID, "Uint"],
  [ID_TRACK_TYPE, "Uint"],
  [ID_FLAG_ENABLED, "Uint"],
  [ID_FLAG_DEFAULT, "Uint"],
  [ID_DEFAULT_DURATION, "Uint"],
  [ID_LANGUAGE, "Utf8"],
  [ID_CODEC_ID, "Utf8"],
  [ID_CODEC_PRIVATE, "Binary"],
  [ID_VIDEO, "Master"],
  [ID_PIXEL_WIDTH, "Uint"],
  [ID_PIXEL_HEIGHT, "Uint"],
  [ID_DISPLAY_WIDTH, "Uint"],
  [ID_DISPLAY_HEIGHT, "Uint"],
  [ID_AUDIO, "Master"],
  [ID_SAMPLING_FREQUENCY, "Float"],
  [ID_CHANNELS, "Uint"],
  [ID_BIT_DEPTH, "Uint"],
  [ID_CUES, "Master"],
  [ID_CUE_POINT, "Master"],
  [ID_CUE_TIME, "Uint"],
  [ID_CUE_TRACK_POSITIONS, "Master"],
  [ID_CUE_TRACK, "Uint"],
  [ID_CUE_CLUSTER_POSITION, "Uint"],
  [ID_CLUSTER, "Master"],
  [ID_TIMESTAMP, "Uint"],
  [ID_SIMPLE_BLOCK, "Binary"],
  [ID_BLOCK_GROUP, "Master"],
  [ID_BLOCK, "Binary"],
  [ID_BLOCK_DURATION, "Uint"],
  [ID_REFERENCE_BLOCK, "Int"],
]);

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

function readVintId(buf, pos) {
  const b0 = buf[pos];
  let w = 1;
  while (w <= 4 && (b0 & (1 << (8 - w))) === 0) w++;
  let id = 0;
  for (let i = 0; i < w; i++) id = id * 256 + buf[pos + i];
  return { id, w };
}

function readVintSize(buf, pos) {
  const b0 = buf[pos];
  let w = 1;
  while (w <= 8 && (b0 & (1 << (8 - w))) === 0) w++;
  let val = BigInt(b0 & ((1 << (8 - w)) - 1));
  for (let i = 1; i < w; i++) val = (val << 8n) | BigInt(buf[pos + i]);
  return { val: Number(val), w };
}

function decodeUintBe(buf) {
  let v = 0n;
  for (let i = 0; i < buf.length; i++) v = (v << 8n) | BigInt(buf[i]);
  return v;
}

function decodeIntBe(buf) {
  if (buf.length === 0) return 0n;
  let v = decodeUintBe(buf);
  if ((buf[0] & 0x80) !== 0 && buf.length < 8) {
    v |= MASK64 << BigInt(buf.length * 8);
  }
  return v & MASK64;
}

function decodeFloatBitsBe(buf) {
  const f64View = new DataView(new ArrayBuffer(8));
  if (buf.length === 0) return 0n;
  if (buf.length === 4) {
    const f32 = buf.readFloatBE(0);
    f64View.setFloat64(0, f32, false);
    return f64View.getBigUint64(0, false);
  }
  if (buf.length === 8) {
    return buf.readBigUInt64BE(0);
  }
  throw new Error(`Invalid float len: ${buf.length}`);
}

function oracleOneCall(buf) {
  let pos = 0;
  const stack = [];
  let h = FNV_OFFSET;
  let events = 0n;
  let starts = 0n;
  let ends = 0n;
  let simpleBlocks = 0;
  let blocks = 0;
  let clusters = 0;
  let cuePoints = 0;

  while (true) {
    if (stack.length > 0 && pos >= stack[stack.length - 1].end) {
      const top = stack.pop();
      h = mix(h, 2n);
      h = mix(h, BigInt(top.id));
      ends++;
      events++;
      continue;
    }
    if (pos >= buf.length) {
      if (stack.length > 0) throw new Error("Unclosed master at EOF");
      break;
    }
    const { id, w: iw } = readVintId(buf, pos);
    const { val: sz, w: sw } = readVintSize(buf, pos + iw);
    const dataStart = pos + iw + sw;
    const dtype = TAG_TYPES.get(id);
    if (!dtype) throw new Error(`Unknown ID 0x${id.toString(16)} at ${pos}`);

    if (dtype === "Master") {
      stack.push({ id, end: dataStart + sz });
      pos = dataStart;
      h = mix(h, 1n);
      h = mix(h, BigInt(id));
      starts++;
      events++;
      if (id === ID_CLUSTER) clusters++;
      if (id === ID_CUE_POINT) cuePoints++;
    } else {
      const payload = buf.subarray(dataStart, dataStart + sz);
      pos = dataStart + sz;
      events++;
      if (dtype === "Uint") {
        h = mix(h, 3n);
        h = mix(h, BigInt(id));
        h = mix(h, decodeUintBe(payload));
      } else if (dtype === "Int") {
        h = mix(h, 4n);
        h = mix(h, BigInt(id));
        h = mix(h, decodeIntBe(payload));
      } else if (dtype === "Float") {
        h = mix(h, 5n);
        h = mix(h, BigInt(id));
        h = mix(h, decodeFloatBitsBe(payload));
      } else if (dtype === "Utf8") {
        h = mix(h, 6n);
        h = mix(h, BigInt(id));
        h = mix(h, BigInt(payload.length));
        h = foldBytes(h, payload);
      } else if (dtype === "Binary") {
        h = mix(h, 7n);
        h = mix(h, BigInt(id));
        h = mix(h, BigInt(payload.length));
        h = foldBytes(h, payload);
        if (id === ID_SIMPLE_BLOCK) simpleBlocks++;
        if (id === ID_BLOCK) blocks++;
      }
    }
  }

  if (events === 0n || starts !== ends) return { checksum: REJECTED };
  h = mix(h, events);
  if (h === REJECTED) h ^= 1n;
  return {
    checksum: h,
    events: Number(events),
    starts: Number(starts),
    ends: Number(ends),
    clusters,
    cuePoints,
    simpleBlocks,
    blocks,
  };
}

const outPath = process.argv[2] || path.join(path.dirname(new URL(import.meta.url).pathname), "fixture.bin");
const data = buildFixture();
fs.writeFileSync(outPath, data);
const sha256 = crypto.createHash("sha256").update(data).digest("hex");
const stats = oracleOneCall(data);
console.log(`fixture: ${outPath}`);
console.log(`size: ${data.length} bytes (${(data.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256: ${sha256}`);
console.log(
  `stats: events=${stats.events} masters=${stats.starts}/${stats.ends} cues=${stats.cuePoints} clusters=${stats.clusters} simple_blocks=${stats.simpleBlocks} blocks=${stats.blocks} total_blocks=${stats.simpleBlocks + stats.blocks}`
);
console.log(`oracle_fnv1a_hex: 0x${stats.checksum.toString(16).padStart(16, "0")}`);
console.log(`oracle_fnv1a_dec: ${stats.checksum.toString(10)}`);
