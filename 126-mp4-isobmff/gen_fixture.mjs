#!/usr/bin/env node
// Deterministic fixture generator and independent ISOBMFF (ISO/IEC 14496-12)
// oracle for 126-mp4-isobmff.
//
// Produces `fixture.bin` (~188 KiB): 12 complete `.mp4` files framed with a
// big-endian `u32` byte-length prefix. Each `.mp4` contains:
//   - `ftyp` (`isom`, minor 512, compatible brands `isom`, `iso2`, `avc1`, `mp41`)
//   - `moov`:
//       * `mvhd` (v0)
//       * Track 1: H.264/AVC video (`avc1` + `avcC` SPS/PPS) with 200 samples
//         in `stts`, `ctts`, `stsc` (multi-run), `stsz`, `stco`, `stss`
//       * Track 2: AAC-LC audio (`mp4a` + `esds`) with 240 samples
//         in `stts`, `stsc` (multi-run), `stsz`, `stco`
//       * `mvex` (`mehd` + `trex`)
//       * `udta` -> `meta` (`hdlr`=`mdir`) -> `ilst` (`©nam`, `©day`, `desc`)
//   - `moof` (`mfhd` + `traf` with `tfhd`, `tfdt` v1, `trun` of 32 samples;
//     even files fragment Track 2 so Track 1 resolves all 200 stbl video samples,
//     odd files fragment Track 1 so Track 2 resolves all 240 stbl audio samples)
//   - `mdat` holding all raw sample payloads for both `stbl` tracks and `moof`
//
// Also computes the independent FNV-1a 64-bit parity checksum expected from
// both Blood (`mp4_isobmff`) and Rust (`mp4 0.14.0`).

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG (zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x517cc1b727220a95n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}
function nextRange(max) {
  return nextU32() % max;
}
function randomBytes(len) {
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    buf[i] = nextU32() & 0xff;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit wrapping oracle
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & U64_MASK)) * FNV_PRIME) & U64_MASK;
}

function fourccU32(s) {
  return (
    ((s.charCodeAt(0) & 0xff) << 24) |
    ((s.charCodeAt(1) & 0xff) << 16) |
    ((s.charCodeAt(2) & 0xff) << 8) |
    (s.charCodeAt(3) & 0xff)
  ) >>> 0;
}

// ---------------------------------------------------------------------------
// Raw Big-Endian Box Builder Helpers
// ---------------------------------------------------------------------------
function u8(v) {
  const b = Buffer.allocUnsafe(1);
  b[0] = v & 0xff;
  return b;
}
function u16(v) {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16BE(v & 0xffff, 0);
  return b;
}
function i16(v) {
  const b = Buffer.allocUnsafe(2);
  b.writeInt16BE(v, 0);
  return b;
}
function u24(v) {
  return Buffer.from([(v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
}
function u32(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}
function i32(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeInt32BE(v | 0, 0);
  return b;
}
function u64(v) {
  const b = Buffer.allocUnsafe(8);
  b.writeBigUInt64BE(BigInt(v), 0);
  return b;
}
function zeros(n) {
  return Buffer.alloc(n, 0);
}
function box(tag, parts) {
  const body = Buffer.concat(parts);
  const tagBuf = typeof tag === "number" ? u32(tag) : Buffer.from(tag, "latin1");
  return Buffer.concat([u32(8 + body.length), tagBuf, body]);
}
function fullBox(tag, version, flags, parts) {
  const vf = (((version & 0xff) << 24) | (flags & 0xffffff)) >>> 0;
  return box(tag, [u32(vf), ...parts]);
}

function matrixIdentity() {
  return Buffer.concat([
    u32(0x00010000), u32(0), u32(0),
    u32(0), u32(0x00010000), u32(0),
    u32(0), u32(0), u32(0x40000000),
  ]);
}

function packLang(lang) {
  const c0 = (lang.charCodeAt(0) - 0x60) & 0x1f;
  const c1 = (lang.charCodeAt(1) - 0x60) & 0x1f;
  const c2 = (lang.charCodeAt(2) - 0x60) & 0x1f;
  return (c0 << 10) | (c1 << 5) | c2;
}

// ---------------------------------------------------------------------------
// Box Constructors matching ISO/IEC 14496-12 & mp4 0.14.0
// ---------------------------------------------------------------------------
function makeFtyp(major, minor, compat) {
  return box("ftyp", [
    u32(fourccU32(major)),
    u32(minor),
    ...compat.map((c) => u32(fourccU32(c))),
  ]);
}

function makeMvhd(timescale, duration, nextTrackId) {
  return fullBox("mvhd", 0, 0, [
    u32(3800000000), // creation_time
    u32(3800000100), // modification_time
    u32(timescale),
    u32(duration),
    u32(0x00010000), // rate 1.0
    u16(0x0100),     // volume 1.0
    zeros(10),
    matrixIdentity(),
    zeros(24),
    u32(nextTrackId),
  ]);
}

function makeTkhd(trackId, duration, width, height, volume) {
  return fullBox("tkhd", 0, 0x000003, [
    u32(3800000000),
    u32(3800000100),
    u32(trackId),
    u32(0),
    u32(duration),
    zeros(8),
    u16(0),
    u16(0),
    u16(volume),
    u16(0),
    matrixIdentity(),
    u32((width << 16) >>> 0),
    u32((height << 16) >>> 0),
  ]);
}

function makeEdts(segDur) {
  const elst = fullBox("elst", 0, 0, [
    u32(1),
    u32(segDur),
    i32(0),
    i16(1),
    i16(0),
  ]);
  return box("edts", [elst]);
}

function makeMdhd(timescale, duration, lang) {
  return fullBox("mdhd", 0, 0, [
    u32(3800000000),
    u32(3800000100),
    u32(timescale),
    u32(duration),
    u16(packLang(lang)),
    u16(0),
  ]);
}

function makeHdlr(handlerType, name) {
  return fullBox("hdlr", 0, 0, [
    u32(0),
    u32(fourccU32(handlerType)),
    zeros(12),
    Buffer.from(name, "utf8"),
    u8(0),
  ]);
}

function makeDinf() {
  const url = fullBox("url ", 0, 1, []);
  const dref = fullBox("dref", 0, 0, [u32(1), url]);
  return box("dinf", [dref]);
}

function makeAvc1(width, height, sps, pps) {
  const avcc = box("avcC", [
    u8(1),          // configuration_version
    u8(sps[1]),     // avc_profile_indication
    u8(sps[2]),     // profile_compatibility
    u8(sps[3]),     // avc_level_indication
    u8(0xff),       // length_size_minus_one = 3
    u8(0xe1),       // 1 SPS
    u16(sps.length),
    sps,
    u8(1),          // 1 PPS
    u16(pps.length),
    pps,
  ]);
  return box("avc1", [
    zeros(6),
    u16(1), // data_reference_index
    zeros(16),
    u16(width),
    u16(height),
    u32(0x00480000),
    u32(0x00480000),
    u32(0),
    u16(1),
    zeros(32),
    u16(0x0018),
    i16(-1),
    avcc,
  ]);
}

function makeMp4a(bitrate, freqIndex, chanConf) {
  // AudioSpecificConfig: profile=2 (AAC-LC), freqIndex, chanConf
  const asc0 = ((2 & 0x1f) << 3) | ((freqIndex >> 1) & 0x07);
  const asc1 = ((freqIndex & 1) << 7) | ((chanConf & 0x0f) << 3);
  const decSpec = Buffer.concat([u8(0x05), u8(2), u8(asc0), u8(asc1)]);
  const decCfg = Buffer.concat([
    u8(0x04),
    u8(13 + decSpec.length),
    u8(0x40), // AAC
    u8(0x15), // audio stream_type=5, reserved=1
    u24(1536),
    u32(bitrate),
    u32(bitrate),
    decSpec,
  ]);
  const slCfg = Buffer.from([0x06, 0x01, 0x02]);
  const esDesc = Buffer.concat([
    u8(0x03),
    u8(3 + decCfg.length + slCfg.length),
    u16(2),
    u8(0), // flags = 0 (required by mp4 0.14.0)
    decCfg,
    slCfg,
  ]);
  const esds = fullBox("esds", 0, 0, [esDesc]);
  const srHz = freqIndex === 3 ? 48000 : 44100;
  return box("mp4a", [
    zeros(6),
    u16(1), // data_reference_index
    zeros(8),
    u16(chanConf),
    u16(16),
    u32(0),
    u32((srHz << 16) >>> 0),
    esds,
  ]);
}

function makeStts(entries) {
  return fullBox("stts", 0, 0, [
    u32(entries.length),
    ...entries.flatMap((e) => [u32(e.count), u32(e.delta)]),
  ]);
}

function makeCtts(entries) {
  return fullBox("ctts", 1, 0, [
    u32(entries.length),
    ...entries.flatMap((e) => [u32(e.count), i32(e.offset)]),
  ]);
}

function makeStsc(entries) {
  return fullBox("stsc", 0, 0, [
    u32(entries.length),
    ...entries.flatMap((e) => [u32(e.firstChunk), u32(e.spc), u32(1)]),
  ]);
}

function makeStsz(sizes) {
  return fullBox("stsz", 0, 0, [
    u32(0),
    u32(sizes.length),
    ...sizes.map((s) => u32(s)),
  ]);
}

function makeStco(offsets) {
  return fullBox("stco", 0, 0, [
    u32(offsets.length),
    ...offsets.map((o) => u32(o)),
  ]);
}

function makeStss(syncs) {
  return fullBox("stss", 0, 0, [
    u32(syncs.length),
    ...syncs.map((s) => u32(s)),
  ]);
}

function makeMvex(fragDur, trackId, defDur) {
  const mehd = fullBox("mehd", 0, 0, [u32(fragDur)]);
  const trex = fullBox("trex", 0, 0, [
    u32(trackId),
    u32(1),
    u32(defDur),
    u32(0),
    u32(0x01010000),
  ]);
  return box("mvex", [mehd, trex]);
}

function makeUdta(title, year, summary) {
  const item = (tagU32, text) => {
    const data = box("data", [u32(1), u32(0), Buffer.from(text, "utf8")]);
    return box(tagU32, [data]);
  };
  const ilst = box("ilst", [
    item(0xa96e616d, title),
    item(0xa9646179, year),
    item(0x64657363, summary),
  ]);
  const hdlr = makeHdlr("mdir", "");
  const meta = fullBox("meta", 0, 0, [hdlr, ilst]);
  return box("udta", [meta]);
}

function makeMoof(seqNum, trackId, baseDecodeTime, dataOffset, samples) {
  const mfhd = fullBox("mfhd", 0, 0, [u32(seqNum)]);
  // TFHD_FLAG_DEFAULT_BASE_IS_MOOF (0x20000) | TFHD_FLAG_DEFAULT_SAMPLE_DURATION (0x08)
  const tfhd = fullBox("tfhd", 0, 0x020008, [
    u32(trackId),
    u32(samples[0].duration),
  ]);
  const tfdt = fullBox("tfdt", 1, 0, [u64(baseDecodeTime)]);
  // TRUN_FLAG_DATA_OFFSET (0x01) | SAMPLE_DURATION (0x100) | SAMPLE_SIZE (0x200)
  // | SAMPLE_FLAGS (0x400) | SAMPLE_CTS (0x800) = 0x0f01
  const trunParts = [u32(samples.length), i32(dataOffset)];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    trunParts.push(u32(s.duration));
    trunParts.push(u32(s.bytes.length));
    trunParts.push(u32(s.flags));
    trunParts.push(u32(s.cts >>> 0));
  }
  const trun = fullBox("trun", 0, 0x0f01, trunParts);
  const traf = box("traf", [tfhd, tfdt, trun]);
  return box("moof", [mfhd, traf]);
}

// ---------------------------------------------------------------------------
// Generate 12 Complete `.mp4` Files + Compute Independent FNV-1a Oracle
// ---------------------------------------------------------------------------
const FILE_COUNT = 12;
const VID_STBL_COUNT = 200;
const AUD_STBL_COUNT = 240;
const FRAG_COUNT = 32;

const WIDTHS = [1280, 1920, 640, 854, 1440, 2560];
const HEIGHTS = [720, 1080, 360, 480, 900, 1440];
const LANGS = ["eng", "por", "und", "spa", "fra", "jpn"];
const COMPAT_LISTS = [
  ["isom", "iso2", "avc1", "mp41"],
  ["isom", "iso5", "iso6", "mp41"],
  ["isom", "iso2", "avc1", "dash"],
];

const SPS_BASE = Buffer.from([
  0x67, 0x64, 0x00, 0x1f, 0xac, 0xd9, 0x40, 0x50,
  0x05, 0xbb, 0x01, 0x10, 0x00, 0x00, 0x03, 0x00,
  0x10, 0x00, 0x00, 0x03, 0x03, 0xc0, 0xf1, 0x83,
]);
const PPS_BASE = Buffer.from([0x68, 0xeb, 0xe3, 0xcb, 0x22, 0xc0]);

function foldSample(h, startTime, duration, renderingOffset, isSync, bytes) {
  h = mix(h, BigInt(startTime));
  h = mix(h, BigInt(duration));
  h = mix(h, BigInt(renderingOffset >>> 0));
  h = mix(h, isSync ? 1n : 0n);
  const blen = bytes.length;
  h = mix(h, BigInt(blen));
  if (blen > 0) {
    h = mix(h, BigInt(bytes[0]));
    h = mix(h, BigInt(bytes[Math.floor(blen / 3)]));
    h = mix(h, BigInt(bytes[Math.floor((2 * blen) / 3)]));
    h = mix(h, BigInt(bytes[blen - 1]));
  }
  return h;
}

const framedChunks = [];
let oracleHash = FNV_OFFSET;
let totalSamplesOracle = 0;

for (let f = 0; f < FILE_COUNT; f++) {
  const majorBrand = "isom";
  const minorVersion = 512 + f * 16;
  const compatBrands = COMPAT_LISTS[f % COMPAT_LISTS.length];
  const width = WIDTHS[f % WIDTHS.length];
  const height = HEIGHTS[f % HEIGHTS.length];
  const lang = LANGS[f % LANGS.length];
  const movieTimescale = 1000;
  const movieDuration = 6667 + f * 250;
  const freqIndex = f % 2 === 0 ? 3 : 4; // 48000 or 44100 Hz
  const audTimescale = freqIndex === 3 ? 48000 : 44100;
  const vidTimescale = 90000;

  // Even files fragment Track 2 (so Track 1 exercises all 200 stbl video samples w/ ctts+stss);
  // Odd files fragment Track 1 (so Track 2 exercises all 240 stbl audio samples).
  const fragTrackId = f % 2 === 0 ? 2 : 1;

  // --- Track 1: Video (200 stbl samples across 37 chunks via 3 stsc runs) ---
  // Run 1: chunks 1..=20  -> 5 samples/chunk = 100 samples
  // Run 2: chunks 21..=35 -> 6 samples/chunk =  90 samples
  // Run 3: chunks 36..=37 -> 5 samples/chunk =  10 samples  (total 200)
  const vidStsc = [
    { firstChunk: 1, spc: 5 },
    { firstChunk: 21, spc: 6 },
    { firstChunk: 36, spc: 5 },
  ];
  const vidChunkSpc = [
    ...Array(20).fill(5),
    ...Array(15).fill(6),
    ...Array(2).fill(5),
  ];
  const vidSamples = [];
  const vidSizes = [];
  let vidRelOff = 0;
  const vidChunkRelOffsets = [];
  let vidDts = 0;
  // stts: 199 * 3000 + 1 * 1500
  const vidStts = [
    { count: 199, delta: 3000 },
    { count: 1, delta: 1500 },
  ];
  // ctts: 20 runs of 10 samples cycling [+3000, +6000, -1500, 0]
  const cttsPattern = [3000, 6000, -1500, 0];
  const vidCtts = [];
  for (let r = 0; r < 20; r++) {
    vidCtts.push({ count: 10, offset: cttsPattern[r % 4] });
  }
  const vidStss = [];
  for (let s = 1; s <= VID_STBL_COUNT; s += 20) {
    vidStss.push(s); // 1, 21, 41, ..., 181
  }
  const vidSyncSet = new Set(vidStss);

  let sIdx = 0;
  for (let c = 0; c < vidChunkSpc.length; c++) {
    vidChunkRelOffsets.push(vidRelOff);
    for (let k = 0; k < vidChunkSpc[c]; k++) {
      const sz = 20 + nextRange(25); // 20..44 B
      const payload = randomBytes(sz);
      const dur = sIdx < 199 ? 3000 : 1500;
      const cts = cttsPattern[Math.floor(sIdx / 10) % 4];
      const isSync = vidSyncSet.has(sIdx + 1);
      vidSamples.push({ startTime: vidDts, duration: dur, cts, isSync, bytes: payload });
      vidSizes.push(sz);
      vidRelOff += sz;
      vidDts += dur;
      sIdx++;
    }
  }
  const vidPayloadBuf = Buffer.concat(vidSamples.map((s) => s.bytes));

  // --- Track 2: Audio (240 stbl samples across 28 chunks via 2 stsc runs) ---
  // Run 1: chunks 1..=20  ->  8 samples/chunk = 160 samples
  // Run 2: chunks 21..=28 -> 10 samples/chunk =  80 samples  (total 240)
  const audStsc = [
    { firstChunk: 1, spc: 8 },
    { firstChunk: 21, spc: 10 },
  ];
  const audChunkSpc = [
    ...Array(20).fill(8),
    ...Array(8).fill(10),
  ];
  const audStts = [
    { count: 239, delta: 1024 },
    { count: 1, delta: 512 },
  ];
  const audSamples = [];
  const audSizes = [];
  let audRelOff = 0;
  const audChunkRelOffsets = [];
  let audDts = 0;

  let aIdx = 0;
  for (let c = 0; c < audChunkSpc.length; c++) {
    audChunkRelOffsets.push(audRelOff);
    for (let k = 0; k < audChunkSpc[c]; k++) {
      const sz = 10 + nextRange(13); // 10..22 B
      const payload = randomBytes(sz);
      const dur = aIdx < 239 ? 1024 : 512;
      audSamples.push({ startTime: audDts, duration: dur, cts: 0, isSync: true, bytes: payload });
      audSizes.push(sz);
      audRelOff += sz;
      audDts += dur;
      aIdx++;
    }
  }
  const audPayloadBuf = Buffer.concat(audSamples.map((s) => s.bytes));

  // --- Fragment (`moof`, 32 samples targeting `fragTrackId`) ---
  const seqNum = f + 1;
  const baseDecodeTime = fragTrackId === 1 ? 600000 + f * 96000 : 245760 + f * 32768;
  const fragSamples = [];
  let fragDts = baseDecodeTime;
  for (let i = 0; i < FRAG_COUNT; i++) {
    const dur = fragTrackId === 1 ? (i % 4 === 3 ? 3003 : 3000) : 1024;
    const sz = 20 + nextRange(25);
    const payload = randomBytes(sz);
    // Sync on sample 1 (idx 0) and sample 32 (idx 31) so ISO 14496-12 `sample_flags`
    // bit 16 (0x00010000) matches mp4 0.14.0's `sample_id == 1 || sample_id % 32 == 0`!
    const isSync = i === 0 || i === FRAG_COUNT - 1;
    const flags = isSync ? 0x02000000 : 0x01010000;
    const cts = fragTrackId === 1 ? ((i % 4) * 1500) : 0;
    fragSamples.push({ startTime: fragDts, duration: dur, cts, isSync, flags, bytes: payload });
    fragDts += dur;
  }
  const fragPayloadBuf = Buffer.concat(fragSamples.map((s) => s.bytes));

  // --- Assemble boxes (2-pass size measurement for exact `stco` & `trun.data_offset`) ---
  const ftypBox = makeFtyp(majorBrand, minorVersion, compatBrands);

  function buildMoov(vidBaseOff, audBaseOff) {
    const vidStbl = box("stbl", [
      fullBox("stsd", 0, 0, [u32(1), makeAvc1(width, height, SPS_BASE, PPS_BASE)]),
      makeStts(vidStts),
      makeCtts(vidCtts),
      makeStss(vidStss),
      makeStsc(vidStsc),
      makeStsz(vidSizes),
      makeStco(vidChunkRelOffsets.map((o) => vidBaseOff + o)),
    ]);
    const vidMinf = box("minf", [
      fullBox("vmhd", 0, 1, [u16(0), u16(0), u16(0), u16(0)]),
      makeDinf(),
      vidStbl,
    ]);
    const vidMdia = box("mdia", [
      makeMdhd(vidTimescale, vidDts, lang),
      makeHdlr("vide", "VideoHandler"),
      vidMinf,
    ]);
    const vidTrak = box("trak", [
      makeTkhd(1, movieDuration, width, height, 0),
      makeEdts(movieDuration),
      vidMdia,
    ]);

    const audStbl = box("stbl", [
      fullBox("stsd", 0, 0, [u32(1), makeMp4a(128000, freqIndex, 2)]),
      makeStts(audStts),
      makeStsc(audStsc),
      makeStsz(audSizes),
      makeStco(audChunkRelOffsets.map((o) => audBaseOff + o)),
    ]);
    const audMinf = box("minf", [
      fullBox("smhd", 0, 0, [i16(0), u16(0)]),
      makeDinf(),
      audStbl,
    ]);
    const audMdia = box("mdia", [
      makeMdhd(audTimescale, audDts, lang),
      makeHdlr("soun", "SoundHandler"),
      audMinf,
    ]);
    const audTrak = box("trak", [
      makeTkhd(2, movieDuration, 0, 0, 0x0100),
      audMdia,
    ]);

    const mvex = makeMvex(movieDuration, fragTrackId, fragTrackId === 1 ? 3000 : 1024);
    const udta = makeUdta(`Clip #${f + 1}`, `${2020 + (f % 7)}`, `ISOBMFF benchmark clip ${f + 1}`);
    return box("moov", [
      makeMvhd(movieTimescale, movieDuration, 3),
      vidTrak,
      audTrak,
      mvex,
      udta,
    ]);
  }

  const dryMoov = buildMoov(0, 0);
  const dryMoof = makeMoof(seqNum, fragTrackId, baseDecodeTime, 0, fragSamples);
  const moofOffset = ftypBox.length + dryMoov.length;
  const mdatDataStart = moofOffset + dryMoof.length + 8;
  const vidBaseOff = mdatDataStart;
  const audBaseOff = mdatDataStart + vidPayloadBuf.length;
  const fragBaseOff = audBaseOff + audPayloadBuf.length;
  const trunDataOffset = fragBaseOff - moofOffset;

  const moovBox = buildMoov(vidBaseOff, audBaseOff);
  const moofBox = makeMoof(seqNum, fragTrackId, baseDecodeTime, trunDataOffset, fragSamples);
  if (moovBox.length !== dryMoov.length || moofBox.length !== dryMoof.length) {
    throw new Error("box size mismatch between dry and patched passes");
  }
  const mdatBox = box("mdat", [vidPayloadBuf, audPayloadBuf, fragPayloadBuf]);
  const mp4Bytes = Buffer.concat([ftypBox, moovBox, moofBox, mdatBox]);

  framedChunks.push(u32(mp4Bytes.length));
  framedChunks.push(mp4Bytes);

  // --- Independent FNV-1a oracle folding (must match Blood & Rust bit-for-bit) ---
  oracleHash = mix(oracleHash, fourccU32(majorBrand));
  oracleHash = mix(oracleHash, minorVersion);
  oracleHash = mix(oracleHash, compatBrands.length);
  for (const cb of compatBrands) {
    oracleHash = mix(oracleHash, fourccU32(cb));
  }
  oracleHash = mix(oracleHash, movieTimescale);
  oracleHash = mix(oracleHash, movieDuration);
  oracleHash = mix(oracleHash, 1); // moofs.len()
  oracleHash = mix(oracleHash, seqNum);
  oracleHash = mix(oracleHash, 2); // tracks.len()

  // Track 1 (H264 = 1)
  const t1Samples = fragTrackId === 1 ? fragSamples : vidSamples;
  oracleHash = mix(oracleHash, 1); // track_id
  oracleHash = mix(oracleHash, 1); // MediaType::H264 = 1
  oracleHash = mix(oracleHash, width);
  oracleHash = mix(oracleHash, height);
  oracleHash = mix(oracleHash, t1Samples.length);
  for (const s of t1Samples) {
    oracleHash = foldSample(oracleHash, s.startTime, s.duration, s.cts, s.isSync, s.bytes);
    totalSamplesOracle++;
  }

  // Track 2 (AAC = 5)
  const t2Samples = fragTrackId === 2 ? fragSamples : audSamples;
  oracleHash = mix(oracleHash, 2); // track_id
  oracleHash = mix(oracleHash, 5); // MediaType::AAC = 5
  oracleHash = mix(oracleHash, 0); // audio width = 0
  oracleHash = mix(oracleHash, 0); // audio height = 0
  oracleHash = mix(oracleHash, t2Samples.length);
  for (const s of t2Samples) {
    oracleHash = foldSample(oracleHash, s.startTime, s.duration, s.cts, s.isSync, s.bytes);
    totalSamplesOracle++;
  }
}

oracleHash = mix(oracleHash, FILE_COUNT);

const fixture = Buffer.concat(framedChunks);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
console.log(`fixture_path: ${OUT_PATH}`);
console.log(`fixture_bytes: ${fixture.length}`);
console.log(`mp4_files: ${FILE_COUNT}`);
console.log(`total_samples_resolved: ${totalSamplesOracle}`);
console.log(`sha256: ${sha256}`);
console.log(`oracle_checksum_hex: 0x${oracleHash.toString(16).padStart(16, "0")}`);
console.log(`oracle_checksum_dec: ${oracleHash.toString(10)}`);
