#!/usr/bin/env node
// Deterministic ISO/IEC 13818-1 MPEG-2 Transport Stream fixture generator + independent JS wire oracle
// for Project #163 (Blood mpeg2ts_wire v0.1.0 vs Rust mpeg2ts-reader 0.18.2).
//
// Produces a 100% deterministic ~257 KiB (1,400 x 188B = 263,200 bytes) MPEG-2 TS stream containing:
// - PAT (PID 0x0000, valid CRC-32/MPEG-2) announcing NIT (0x0010) + Program 1 (PMT 0x0100) + Program 2 (PMT 0x0200)
// - PMT 1 (PID 0x0100, PCR PID 0x0101): MaxBitrate prog desc, H.264 (0x0101, AvcVideo + MaxBitrate), ADTS AAC (0x0102, ISO639 "eng")
// - PMT 2 (PID 0x0200, PCR PID 0x0201): MaxBitrate prog desc, HEVC (0x0201, HevcVideo tag 56), AC-3 (0x0202, ISO639 "por" + UserPrivate 0x80)
// - Multi-packet H.264 & HEVC video PES with Adaptation Field (PCR, OPCR, random_access, splice_countdown, private_data) + PTS/DTS/ESCR/ES_rate
// - Bounded AAC & AC-3 audio PES with PTS-only
// - Standalone Adaptation-Field-only PCR packets (AFC=2, af_len=183, unchanged CC)
// - Periodic PAT/PMT re-transmissions (same version), DVB NIT packets (PID 0x0010), and Null packets (PID 0x1FFF)

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const TS_PACKET_SIZE = 188;
const SYNC_BYTE = 0x47;
const PID_PAT = 0x0000;
const PID_NIT = 0x0010;
const PID_PMT1 = 0x0100;
const PID_P1_VID = 0x0101;
const PID_P1_AUD = 0x0102;
const PID_PMT2 = 0x0200;
const PID_P2_VID = 0x0201;
const PID_P2_AUD = 0x0202;
const PID_NULL = 0x1fff;

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

// Deterministic xorshift32 PRNG
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

// Independent bitwise CRC-32/MPEG-2 (poly 0x04C11DB7, init 0xFFFFFFFF, no reflect, no xor-out)
function crc32Mpeg2(bytes) {
  let crc = 0xffffffff >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc ^ ((bytes[i] << 24) >>> 0)) >>> 0;
    for (let b = 0; b < 8; b++) {
      if ((crc & 0x80000000) !== 0) {
        crc = (((crc << 1) >>> 0) ^ 0x04c11db7) >>> 0;
      } else {
        crc = (crc << 1) >>> 0;
      }
    }
  }
  return crc >>> 0;
}

// Sanity check CRC-32/MPEG-2 standard vector ("123456789" => 0x0376E6E7)
if (crc32Mpeg2(Buffer.from("123456789", "ascii")) !== 0x0376e6e7) {
  throw new Error("CRC-32/MPEG-2 self-test failed");
}

function encodePcr(baseBig, ext) {
  const b = BigInt(baseBig);
  const e = Number(ext) & 0x1ff;
  return Buffer.from([
    Number((b >> 25n) & 0xffn),
    Number((b >> 17n) & 0xffn),
    Number((b >> 9n) & 0xffn),
    Number((b >> 1n) & 0xffn),
    (Number(b & 1n) << 7) | 0x7e | ((e >> 8) & 1),
    e & 0xff,
  ]);
}

function encodeEscr(baseBig, ext) {
  const b = BigInt(baseBig);
  const e = Number(ext) & 0x1ff;
  return Buffer.from([
    0xc0 | (Number((b >> 30n) & 0x7n) << 3) | 0x04 | Number((b >> 28n) & 0x3n),
    Number((b >> 20n) & 0xffn),
    (Number((b >> 15n) & 0x1fn) << 3) | 0x04 | Number((b >> 13n) & 0x3n),
    Number((b >> 5n) & 0xffn),
    (Number(b & 0x1fn) << 3) | 0x04 | ((e >> 7) & 0x3),
    ((e & 0x7f) << 1) | 0x01,
  ]);
}

function encodeTs33(tsBig, prefix) {
  const ts = BigInt(tsBig);
  return Buffer.from([
    ((prefix & 0x0f) << 4) | (Number((ts >> 30n) & 0x7n) << 1) | 0x01,
    Number((ts >> 22n) & 0xffn),
    (Number((ts >> 15n) & 0x7fn) << 1) | 0x01,
    Number((ts >> 7n) & 0xffn),
    (Number(ts & 0x7fn) << 1) | 0x01,
  ]);
}

function buildLongPsiSection(tableId, privateInd, extId, version, body) {
  const secLen = 5 + body.length + 4;
  const buf = Buffer.alloc(3 + secLen);
  buf[0] = tableId;
  buf[1] = 0x80 | (privateInd ? 0x40 : 0x00) | 0x30 | ((secLen >> 8) & 0x0f);
  buf[2] = secLen & 0xff;
  buf[3] = (extId >> 8) & 0xff;
  buf[4] = extId & 0xff;
  buf[5] = 0xc0 | ((version & 0x1f) << 1) | 0x01; // current_next = 1
  buf[6] = 0x00; // section_number
  buf[7] = 0x00; // last_section_number
  body.copy(buf, 8);
  const crc = crc32Mpeg2(buf.subarray(0, 3 + secLen - 4));
  buf.writeUInt32BE(crc, 3 + secLen - 4);
  if (crc32Mpeg2(buf) !== 0) {
    throw new Error("PSI section CRC residue != 0");
  }
  return buf;
}

function buildPatSection(tsId, version, entries) {
  const body = Buffer.alloc(entries.length * 4);
  for (let i = 0; i < entries.length; i++) {
    body.writeUInt16BE(entries[i].prog, i * 4);
    body[i * 4 + 2] = 0xe0 | ((entries[i].pid >> 8) & 0x1f);
    body[i * 4 + 3] = entries[i].pid & 0xff;
  }
  return buildLongPsiSection(0x00, false, tsId, version, body);
}

function buildPmtSection(progNum, version, pcrPid, progDescs, streams) {
  const parts = [];
  const hdr = Buffer.alloc(4);
  hdr[0] = 0xe0 | ((pcrPid >> 8) & 0x1f);
  hdr[1] = pcrPid & 0xff;
  hdr[2] = 0xf0 | ((progDescs.length >> 8) & 0x0f);
  hdr[3] = progDescs.length & 0xff;
  parts.push(hdr, progDescs);
  for (const s of streams) {
    const sh = Buffer.alloc(5);
    sh[0] = s.streamType;
    sh[1] = 0xe0 | ((s.pid >> 8) & 0x1f);
    sh[2] = s.pid & 0xff;
    sh[3] = 0xf0 | ((s.descs.length >> 8) & 0x0f);
    sh[4] = s.descs.length & 0xff;
    parts.push(sh, s.descs);
  }
  return buildLongPsiSection(0x02, false, progNum, version, Buffer.concat(parts));
}

function buildNitSection(netId, version, netName, tsId, origNetId) {
  const nameBuf = Buffer.from(netName, "ascii");
  const netDesc = Buffer.concat([Buffer.from([0x40, nameBuf.length]), nameBuf]);
  const tsEntry = Buffer.from([
    (tsId >> 8) & 0xff,
    tsId & 0xff,
    (origNetId >> 8) & 0xff,
    origNetId & 0xff,
    0xf0,
    0x00,
  ]);
  const body = Buffer.concat([
    Buffer.from([0xf0 | ((netDesc.length >> 8) & 0x0f), netDesc.length & 0xff]),
    netDesc,
    Buffer.from([0xf0 | ((tsEntry.length >> 8) & 0x0f), tsEntry.length & 0xff]),
    tsEntry,
  ]);
  return buildLongPsiSection(0x40, true, netId, version, body);
}

function buildAdaptationField(opts, minTotal) {
  const hasPcr = opts && opts.pcr != null;
  const hasOpcr = opts && opts.opcr != null;
  const hasSplice = opts && opts.spliceCountdown != null;
  const hasPriv = opts && opts.privateData != null;
  const flags =
    ((opts && opts.discontinuity ? 0x80 : 0) |
      (opts && opts.randomAccess ? 0x40 : 0) |
      (opts && opts.esPriority ? 0x20 : 0) |
      (hasPcr ? 0x10 : 0) |
      (hasOpcr ? 0x08 : 0) |
      (hasSplice ? 0x04 : 0) |
      (hasPriv ? 0x02 : 0)) &
    0xff;

  if (flags === 0 && minTotal === 1) {
    return Buffer.from([0x00]); // 1-byte stuffing (af_len = 0)
  }
  const parts = [Buffer.from([flags])];
  if (hasPcr) parts.push(encodePcr(opts.pcr.base, opts.pcr.ext));
  if (hasOpcr) parts.push(encodePcr(opts.opcr.base, opts.opcr.ext));
  if (hasSplice) parts.push(Buffer.from([opts.spliceCountdown & 0xff]));
  if (hasPriv) parts.push(Buffer.from([opts.privateData.length]), opts.privateData);
  const body = Buffer.concat(parts);
  const rawTotal = 1 + body.length;
  const finalTotal = Math.max(rawTotal, minTotal);
  const out = Buffer.alloc(finalTotal, 0xff);
  out[0] = finalTotal - 1;
  body.copy(out, 1);
  return out;
}

function buildPesHeader(opts, payloadLen) {
  const optParts = [];
  let ptsDtsFlags = 0;
  if (opts.pts != null && opts.dts != null) {
    ptsDtsFlags = 3;
    optParts.push(encodeTs33(opts.pts, 0x03), encodeTs33(opts.dts, 0x01));
  } else if (opts.pts != null) {
    ptsDtsFlags = 2;
    optParts.push(encodeTs33(opts.pts, 0x02));
  }
  let escrBit = 0;
  if (opts.escr != null) {
    escrBit = 0x20;
    optParts.push(encodeEscr(opts.escr.base, opts.escr.ext));
  }
  let esRateBit = 0;
  if (opts.esRate != null) {
    esRateBit = 0x10;
    const r = opts.esRate & 0x3fffff;
    optParts.push(
      Buffer.from([
        0x80 | ((r >> 15) & 0x7f),
        (r >> 7) & 0xff,
        ((r & 0x7f) << 1) | 0x01,
      ])
    );
  }
  const optBuf = Buffer.concat(optParts);
  const pesLen = opts.bounded ? 3 + optBuf.length + payloadLen : 0;
  const hdr = Buffer.alloc(9 + optBuf.length);
  hdr[0] = 0x00;
  hdr[1] = 0x00;
  hdr[2] = 0x01;
  hdr[3] = opts.streamId;
  hdr.writeUInt16BE(pesLen, 4);
  hdr[6] =
    0x80 |
    (opts.priority ? 0x08 : 0) |
    (opts.dataAlignment ? 0x04 : 0) |
    (opts.original ? 0x01 : 0);
  hdr[7] = (ptsDtsFlags << 6) | escrBit | esRateBit;
  hdr[8] = optBuf.length;
  optBuf.copy(hdr, 9);
  return hdr;
}

class TsMuxer {
  constructor() {
    this.packets = [];
    this.cc = new Map();
  }
  nextCc(pid, advance) {
    if (!this.cc.has(pid)) {
      this.cc.set(pid, advance ? 1 : 0);
      return 0;
    }
    const cur = this.cc.get(pid);
    if (advance) {
      this.cc.set(pid, (cur + 1) & 0x0f);
      return cur;
    }
    return (cur + 15) & 0x0f;
  }
  pushHeader(pid, pusi, priority, afc, cc) {
    const pkt = Buffer.alloc(TS_PACKET_SIZE, 0xff);
    pkt[0] = SYNC_BYTE;
    pkt[1] = (pusi ? 0x40 : 0) | (priority ? 0x20 : 0) | ((pid >> 8) & 0x1f);
    pkt[2] = pid & 0xff;
    pkt[3] = ((afc & 0x03) << 4) | (cc & 0x0f);
    return pkt;
  }
  writePsi(pid, section) {
    const cc = this.nextCc(pid, true);
    const pkt = this.pushHeader(pid, true, false, 1, cc);
    pkt[4] = 0x00; // pointer_field
    section.copy(pkt, 5);
    this.packets.push(pkt);
  }
  writeNull() {
    const pkt = this.pushHeader(PID_NULL, false, false, 1, 0);
    this.packets.push(pkt);
  }
  writeAfOnly(pid, afOpts) {
    const cc = this.nextCc(pid, false);
    const pkt = this.pushHeader(pid, false, false, 2, cc);
    const af = buildAdaptationField(afOpts, 184);
    af.copy(pkt, 4);
    this.packets.push(pkt);
  }
  writePes(pid, pesOpts, firstAfOpts, payload) {
    const pesHdr = buildPesHeader(pesOpts, payload.length);
    const total = Buffer.concat([pesHdr, payload]);
    let pos = 0;
    let first = true;
    while (pos < total.length) {
      const rem = total.length - pos;
      const cc = this.nextCc(pid, true);
      if (first && firstAfOpts != null) {
        const minAf = buildAdaptationField(firstAfOpts, 0);
        const maxPay = 184 - minAf.length;
        if (rem < maxPay) {
          const af = buildAdaptationField(firstAfOpts, 184 - rem);
          const pkt = this.pushHeader(pid, true, !!pesOpts.priority, 3, cc);
          af.copy(pkt, 4);
          total.copy(pkt, 4 + af.length, pos, total.length);
          this.packets.push(pkt);
          pos = total.length;
        } else {
          const pkt = this.pushHeader(pid, true, !!pesOpts.priority, 3, cc);
          minAf.copy(pkt, 4);
          total.copy(pkt, 4 + minAf.length, pos, pos + maxPay);
          this.packets.push(pkt);
          pos += maxPay;
        }
        first = false;
      } else if (rem < 184) {
        const af = buildAdaptationField(null, 184 - rem);
        const pkt = this.pushHeader(pid, first, !!pesOpts.priority, 3, cc);
        af.copy(pkt, 4);
        total.copy(pkt, 4 + af.length, pos, total.length);
        this.packets.push(pkt);
        pos = total.length;
        first = false;
      } else {
        const pkt = this.pushHeader(pid, first, !!pesOpts.priority, 1, cc);
        total.copy(pkt, 4, pos, pos + 184);
        this.packets.push(pkt);
        pos += 184;
        first = false;
      }
    }
  }
  finish() {
    return Buffer.concat(this.packets);
  }
}

function generateFixture() {
  const rng = makeRng(0x1630cafe);
  const mux = new TsMuxer();

  const patSec = buildPatSection(0x0163, 1, [
    { prog: 0, pid: PID_NIT },
    { prog: 1, pid: PID_PMT1 },
    { prog: 2, pid: PID_PMT2 },
  ]);

  // Program 1 descriptors: MaximumBitrate (tag 14, rate=25000 => 10 Mbps)
  const p1ProgDesc = Buffer.from([0x0e, 0x03, 0xc0 | ((25000 >> 16) & 0x3f), (25000 >> 8) & 0xff, 25000 & 0xff]);
  // H.264 ES descriptors: AvcVideo (tag 40, profile=100, flags=0, level=41, flags2=0x3F) + MaxBitrate (20000)
  const p1VidDesc = Buffer.from([
    0x28, 0x04, 100, 0x00, 41, 0x3f,
    0x0e, 0x03, 0xc0 | ((20000 >> 16) & 0x3f), (20000 >> 8) & 0xff, 20000 & 0xff,
  ]);
  // AAC ES descriptor: ISO639Language (tag 10, "eng", Undefined=0)
  const p1AudDesc = Buffer.from([0x0a, 0x04, 0x65, 0x6e, 0x67, 0x00]);

  const pmt1Sec = buildPmtSection(1, 1, PID_P1_VID, p1ProgDesc, [
    { streamType: 0x1b, pid: PID_P1_VID, descs: p1VidDesc },
    { streamType: 0x0f, pid: PID_P1_AUD, descs: p1AudDesc },
  ]);

  // Program 2 descriptors: MaximumBitrate (tag 14, rate=30000 => 12 Mbps)
  const p2ProgDesc = Buffer.from([0x0e, 0x03, 0xc0 | ((30000 >> 16) & 0x3f), (30000 >> 8) & 0xff, 30000 & 0xff]);
  // HEVC ES descriptor: HevcVideo (tag 56 = 0x38, 13 bytes per ISO/IEC 13818-1)
  const p2VidDesc = Buffer.from([
    0x38, 0x0d,
    0x01, 0x60, 0x00, 0x00, 0x00, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00, 0x78, 0x0f,
  ]);
  // AC-3 ES descriptors: ISO639Language (tag 10, "por", CleanEffects=1) + UserPrivate (tag 0x80, 4B)
  const p2AudDesc = Buffer.from([
    0x0a, 0x04, 0x70, 0x6f, 0x72, 0x01,
    0x80, 0x04, 0x41, 0x43, 0x2d, 0x33,
  ]);

  const pmt2Sec = buildPmtSection(2, 1, PID_P2_VID, p2ProgDesc, [
    { streamType: 0x24, pid: PID_P2_VID, descs: p2VidDesc },
    { streamType: 0x81, pid: PID_P2_AUD, descs: p2AudDesc },
  ]);

  const nitSec = buildNitSection(0x2100, 1, "BloodTV", 0x0163, 0x2100);

  function makePayload(len, nalHeader) {
    const b = Buffer.alloc(len);
    for (let i = 0; i < nalHeader.length && i < len; i++) {
      b[i] = nalHeader[i];
    }
    for (let i = nalHeader.length; i < len; i++) {
      b[i] = rng() & 0xff;
    }
    return b;
  }

  // Initial PSI tables: PAT, PMT1, PMT2, NIT
  mux.writePsi(PID_PAT, patSec);
  mux.writePsi(PID_PMT1, pmt1Sec);
  mux.writePsi(PID_PMT2, pmt2Sec);
  mux.writePsi(PID_NIT, nitSec);

  // Generate 75 realistic frame cycles (~1,400 TS packets = ~263 KiB)
  const CYCLES = 75;
  let basePts = 90000n;

  for (let c = 0; c < CYCLES; c++) {
    const isKeyframe = c % 15 === 0;
    const pcrBase = basePts - 1800n;
    const pcrExt = (c * 37) % 300;

    // Periodic PAT/PMT/NIT refresh every 15 cycles (same version = 1)
    if (c > 0 && isKeyframe) {
      mux.writePsi(PID_PAT, patSec);
      mux.writePsi(PID_PMT1, pmt1Sec);
      mux.writePsi(PID_PMT2, pmt2Sec);
      mux.writePsi(PID_NIT, nitSec);
    }

    // Program 1 H.264 video access unit (unbounded PES, PTS + DTS, keyframe gets OPCR + ESCR + ES_rate + private)
    const p1VidLen = isKeyframe ? 1280 + (rng() % 180) : 920 + (rng() % 220);
    const p1Af = isKeyframe
      ? {
          randomAccess: true,
          esPriority: true,
          pcr: { base: pcrBase, ext: pcrExt },
          opcr: { base: pcrBase - 900n, ext: (pcrExt + 17) % 300 },
          spliceCountdown: 15,
          privateData: Buffer.from([0x42, 0x4c, 0x44, c & 0xff]),
        }
      : c % 3 === 0
      ? {
          pcr: { base: pcrBase, ext: pcrExt },
        }
      : null;
    mux.writePes(
      PID_P1_VID,
      {
        streamId: 0xe0,
        bounded: false,
        priority: isKeyframe,
        dataAlignment: true,
        original: true,
        pts: basePts + 3600n,
        dts: basePts,
        escr: isKeyframe ? { base: pcrBase + 90n, ext: 45 } : null,
        esRate: isKeyframe ? 20000 : null,
      },
      p1Af,
      makePayload(p1VidLen, isKeyframe ? [0x00, 0x00, 0x00, 0x01, 0x65] : [0x00, 0x00, 0x00, 0x01, 0x41])
    );

    // Program 1 ADTS AAC audio frame (bounded PES, PTS-only, 1-2 TS packets, exercises 1B & >=2B stuffing)
    const p1AudLen = 190 + (c % 5) * 17;
    mux.writePes(
      PID_P1_AUD,
      {
        streamId: 0xc0,
        bounded: true,
        priority: false,
        dataAlignment: true,
        original: true,
        pts: basePts,
      },
      null,
      makePayload(p1AudLen, [0xff, 0xf1, 0x50, 0x80])
    );

    // Program 2 HEVC video access unit (unbounded PES, PTS + DTS, PCR)
    const p2VidLen = isKeyframe ? 1050 + (rng() % 160) : 780 + (rng() % 200);
    const p2Af = isKeyframe
      ? {
          randomAccess: true,
          pcr: { base: pcrBase + 450n, ext: (pcrExt + 100) % 300 },
          opcr: { base: pcrBase, ext: pcrExt },
        }
      : c % 4 === 0
      ? { pcr: { base: pcrBase + 450n, ext: (pcrExt + 100) % 300 } }
      : null;
    mux.writePes(
      PID_P2_VID,
      {
        streamId: 0xe1,
        bounded: false,
        priority: isKeyframe,
        dataAlignment: true,
        original: true,
        pts: basePts + 7200n,
        dts: basePts + 3600n,
      },
      p2Af,
      makePayload(p2VidLen, [0x00, 0x00, 0x00, 0x01, 0x26, 0x01])
    );

    // Program 2 AC-3 audio frame (private_stream_1 = 0xBD, bounded PES, PTS-only)
    const p2AudLen = 210 + (c % 4) * 23;
    mux.writePes(
      PID_P2_AUD,
      {
        streamId: 0xbd,
        bounded: true,
        priority: false,
        dataAlignment: true,
        original: false,
        pts: basePts + 1800n,
      },
      null,
      makePayload(p2AudLen, [0x0b, 0x77, 0x00, 0x00])
    );

    // Periodic standalone Adaptation-Field-only PCR packet (AFC=2, unchanged CC)
    if (c % 10 === 5) {
      mux.writeAfOnly(PID_P1_VID, {
        pcr: { base: pcrBase + 1500n, ext: (c * 13) % 300 },
      });
    }
    if (c % 12 === 7) {
      mux.writeAfOnly(PID_P2_VID, {
        pcr: { base: pcrBase + 1900n, ext: (c * 19) % 300 },
      });
    }

    // Periodic Null stuffing packets (PID 0x1FFF)
    if (c % 5 === 0) {
      mux.writeNull();
    }

    basePts += 3003n; // ~29.97 fps in 90 kHz ticks
  }

  return mux.finish();
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (mirrors exact FNV-1a 64-bit contract)
// ---------------------------------------------------------------------------

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function decodePcr(buf, off) {
  const base =
    (BigInt(buf[off]) << 25n) |
    (BigInt(buf[off + 1]) << 17n) |
    (BigInt(buf[off + 2]) << 9n) |
    (BigInt(buf[off + 3]) << 1n) |
    (BigInt(buf[off + 4]) >> 7n);
  const ext = ((buf[off + 4] & 1) << 8) | buf[off + 5];
  return { base, ext, ticks: base * 300n + BigInt(ext) };
}

function decodeTs33(buf, off) {
  if ((buf[off] & 1) === 0 || (buf[off + 2] & 1) === 0 || (buf[off + 4] & 1) === 0) {
    return null;
  }
  return (
    (BigInt(buf[off] & 0x0e) << 29n) |
    (BigInt(buf[off + 1]) << 22n) |
    (BigInt(buf[off + 2] & 0xfe) << 14n) |
    (BigInt(buf[off + 3]) << 7n) |
    (BigInt(buf[off + 4]) >> 1n)
  );
}

function decodeEscr(buf, off) {
  const b0 = buf[off], b1 = buf[off + 1], b2 = buf[off + 2], b3 = buf[off + 3], b4 = buf[off + 4], b5 = buf[off + 5];
  const base =
    (BigInt(b0 & 0x38) << 27n) |
    (BigInt(b0 & 0x03) << 28n) |
    (BigInt(b1) << 20n) |
    (BigInt(b2 & 0xf8) << 12n) |
    (BigInt(b2 & 0x03) << 13n) |
    (BigInt(b3) << 5n) |
    (BigInt(b4 & 0xf8) >> 3n);
  const ext = ((b4 & 0x03) << 7) | ((b5 & 0xfe) >> 1);
  return { base, ext };
}

function foldDescriptors(h, buf) {
  let pos = 0;
  let count = 0;
  while (pos < buf.length) {
    if (pos + 2 > buf.length) return null;
    const tag = buf[pos];
    const len = buf[pos + 1];
    pos += 2;
    if (pos + len > buf.length) return null;
    const payload = buf.subarray(pos, pos + len);
    pos += len;
    if (tag === 14) {
      if (len < 3) return null;
      const rate = ((payload[0] & 0x3f) << 16) | (payload[1] << 8) | payload[2];
      h = mix(h, 14);
      h = mix(h, rate);
      h = mix(h, rate * 400);
    } else if (tag === 40) {
      if (len < 4) return null;
      h = mix(h, 40);
      h = mix(h, payload[0]);
      h = mix(h, payload[2]);
      h = mix(h, (payload[3] & 0x80) !== 0 ? 1 : 0);
    } else if (tag === 10) {
      h = mix(h, 10);
      for (let lp = 0; lp < len; lp += 4) {
        if (lp + 4 > len) return null;
        h = foldBytes(h, payload.subarray(lp, lp + 3));
        h = mix(h, payload[lp + 3]);
      }
    } else {
      h = mix(h, tag);
      h = mix(h, payload.length);
      h = foldBytes(h, payload);
    }
    count++;
  }
  return mix(h, count);
}

function oracleOneCall(data) {
  if (data.length < TS_PACKET_SIZE || data.length % TS_PACKET_SIZE !== 0) {
    return { checksum: REJECTED };
  }
  const expectedPkts = data.length / TS_PACKET_SIZE;
  let h = FNV_OFFSET;
  let pktCount = 0;
  let patPrograms = 0;
  let pmtStreams = 0;
  let pcrCount = 0;
  let pesPackets = 0;
  let ptsCount = 0;
  let dtsCount = 0;
  let nullPackets = 0;
  let esBytes = 0;
  let continuityErrors = 0;

  let patVersion = -1;
  const pmtVersions = new Map();
  const esState = new Map(); // pid -> { cc: null|num, started: bool }

  for (let off = 0; off < data.length; off += TS_PACKET_SIZE) {
    const pk = data.subarray(off, off + TS_PACKET_SIZE);
    if (pk[0] !== SYNC_BYTE) break;
    const tei = (pk[1] & 0x80) !== 0;
    const pusi = (pk[1] & 0x40) !== 0;
    const prio = (pk[1] & 0x20) !== 0;
    const pid = ((pk[1] & 0x1f) << 8) | pk[2];
    const tsc = pk[3] >> 6;
    const afc = (pk[3] >> 4) & 3;
    const cc = pk[3] & 0x0f;
    if (tei || tsc !== 0) continue;

    // 1. Packet header + adaptation field fold
    pktCount++;
    h = mix(h, pid);
    h = mix(h, pusi ? 1 : 0);
    h = mix(h, prio ? 1 : 0);
    h = mix(h, cc);
    h = mix(h, afc);

    let af = null;
    let payload = null;
    if (afc === 1) {
      payload = pk.subarray(4);
    } else if (afc === 2) {
      const afLen = pk[4];
      if (afLen === 183) af = pk.subarray(5, 188);
    } else if (afc === 3) {
      const afLen = pk[4];
      if (afLen <= 182) {
        if (afLen > 0) af = pk.subarray(5, 5 + afLen);
        payload = pk.subarray(5 + afLen);
      }
    }

    if (af !== null) {
      h = mix(h, 1);
      const flags = af[0];
      h = mix(h, (flags & 0x80) !== 0 ? 1 : 0);
      h = mix(h, (flags & 0x40) !== 0 ? 1 : 0);
      h = mix(h, (flags & 0x20) !== 0 ? 1 : 0);
      let apos = 1;
      if ((flags & 0x10) !== 0 && apos + 6 <= af.length) {
        const pcr = decodePcr(af, apos);
        h = mix(h, 1);
        h = mix(h, pcr.base);
        h = mix(h, pcr.ext);
        h = mix(h, pcr.ticks);
        pcrCount++;
        apos += 6;
      } else {
        h = mix(h, 0);
      }
      if ((flags & 0x08) !== 0 && apos + 6 <= af.length) {
        const opcr = decodePcr(af, apos);
        h = mix(h, 1);
        h = mix(h, opcr.base);
        h = mix(h, opcr.ext);
        apos += 6;
      } else {
        h = mix(h, 0);
      }
      if ((flags & 0x04) !== 0 && apos + 1 <= af.length) {
        h = mix(h, 1);
        h = mix(h, af[apos]);
        apos += 1;
      } else {
        h = mix(h, 0);
      }
      if ((flags & 0x02) !== 0 && apos + 1 <= af.length) {
        const plen = af[apos];
        apos += 1;
        if (apos + plen <= af.length) {
          const pd = af.subarray(apos, apos + plen);
          h = mix(h, 1);
          h = mix(h, pd.length);
          h = foldBytes(h, pd);
          apos += plen;
        } else {
          h = mix(h, 0);
        }
      } else {
        h = mix(h, 0);
      }
    } else {
      h = mix(h, 0);
    }

    // 2. Dispatch
    if (pid === PID_PAT && pusi && payload !== null) {
      const ptr = payload[0];
      const sec = payload.subarray(1 + ptr);
      const slen = ((sec[1] & 0x0f) << 8) | sec[2];
      const full = sec.subarray(0, 3 + slen);
      const ver = (full[5] >> 1) & 0x1f;
      if (ver !== patVersion) {
        if (crc32Mpeg2(full) !== 0) return { checksum: REJECTED };
        patVersion = ver;
        const body = full.subarray(8, full.length - 4);
        for (let i = 0; i + 4 <= body.length; i += 4) {
          const prog = body.readUInt16BE(i);
          const epid = ((body[i + 2] & 0x1f) << 8) | body[i + 3];
          if (prog === 0) {
            h = mix(h, 0x1002);
            h = mix(h, epid);
          } else {
            h = mix(h, 0x1001);
            h = mix(h, prog);
            h = mix(h, epid);
            patPrograms++;
            pmtVersions.set(epid, -1);
          }
        }
      }
    } else if (pmtVersions.has(pid) && pusi && payload !== null) {
      const ptr = payload[0];
      const sec = payload.subarray(1 + ptr);
      const slen = ((sec[1] & 0x0f) << 8) | sec[2];
      const full = sec.subarray(0, 3 + slen);
      const ver = (full[5] >> 1) & 0x1f;
      if (ver !== pmtVersions.get(pid)) {
        if (crc32Mpeg2(full) !== 0) return { checksum: REJECTED };
        pmtVersions.set(pid, ver);
        const body = full.subarray(8, full.length - 4);
        const pcrPid = ((body[0] & 0x1f) << 8) | body[1];
        const progInfoLen = ((body[2] & 0x0f) << 8) | body[3];
        const progDescBytes = body.subarray(4, 4 + progInfoLen);
        let sp = 4 + progInfoLen;
        while (sp + 5 <= body.length) {
          const stype = body[sp];
          const epid = ((body[sp + 1] & 0x1f) << 8) | body[sp + 2];
          const esLen = ((body[sp + 3] & 0x0f) << 8) | body[sp + 4];
          const esDescBytes = body.subarray(sp + 5, sp + 5 + esLen);
          sp += 5 + esLen;

          h = mix(h, 0x2001);
          h = mix(h, pid);
          h = mix(h, pcrPid);
          h = mix(h, stype);
          h = mix(h, epid);
          h = foldDescriptors(h, progDescBytes);
          if (h === null) return { checksum: REJECTED };
          h = foldDescriptors(h, esDescBytes);
          if (h === null) return { checksum: REJECTED };
          pmtStreams++;
          esState.set(epid, { cc: null, started: false });
        }
      }
    } else if (esState.has(pid)) {
      const st = esState.get(pid);
      const hasPayload = (afc & 1) !== 0;
      if (st.cc !== null) {
        const ok = hasPayload ? ((st.cc + 1) & 0x0f) === cc : st.cc === cc;
        if (!ok) continuityErrors++;
      }
      st.cc = cc;
      if (pusi) {
        if (!st.started) {
          h = mix(h, 0x3001);
          h = mix(h, pid);
          st.started = true;
        }
        if (payload !== null && payload.length >= 6 && payload[0] === 0 && payload[1] === 0 && payload[2] === 1) {
          pesPackets++;
          const sid = payload[3];
          const pesLen = payload.readUInt16BE(4);
          h = mix(h, 0x3002);
          h = mix(h, pid);
          h = mix(h, pesLen);
          const parsed = ![0xbc, 0xbe, 0xbf, 0xf0, 0xf1, 0xf2, 0xf8, 0xff].includes(sid);
          if (parsed) {
            const b6 = payload[6];
            const b7 = payload[7];
            const hlen = payload[8];
            h = mix(h, 1);
            h = mix(h, (b6 >> 3) & 1);
            h = mix(h, (b6 & 0x04) !== 0 ? 1 : 0);
            h = mix(h, (b6 & 0x01) !== 0 ? 1 : 0);
            let hp = 9;
            const pdFlags = b7 >> 6;
            if (pdFlags === 2) {
              const pts = decodeTs33(payload, hp);
              if (pts === null) return { checksum: REJECTED };
              h = mix(h, 2);
              h = mix(h, pts);
              ptsCount++;
              hp += 5;
            } else if (pdFlags === 3) {
              const pts = decodeTs33(payload, hp);
              const dts = decodeTs33(payload, hp + 5);
              if (pts === null || dts === null) return { checksum: REJECTED };
              h = mix(h, 3);
              h = mix(h, pts);
              h = mix(h, dts);
              ptsCount++;
              dtsCount++;
              hp += 10;
            } else {
              h = mix(h, 0);
            }
            if ((b7 & 0x20) !== 0) {
              const escr = decodeEscr(payload, hp);
              h = mix(h, 1);
              h = mix(h, escr.base);
              h = mix(h, escr.ext);
              hp += 6;
            } else {
              h = mix(h, 0);
            }
            if ((b7 & 0x10) !== 0) {
              const rate = ((payload[hp] & 0x7f) << 15) | (payload[hp + 1] << 7) | (payload[hp + 2] >> 1);
              h = mix(h, 1);
              h = mix(h, rate);
              hp += 3;
            } else {
              h = mix(h, 0);
            }
            const esPay = payload.subarray(9 + hlen);
            h = mix(h, esPay.length);
            h = foldBytes(h, esPay);
            esBytes += esPay.length;
          } else {
            const esPay = payload.subarray(6);
            h = mix(h, 2);
            h = mix(h, esPay.length);
            h = foldBytes(h, esPay);
            esBytes += esPay.length;
          }
        }
      } else if (st.started && payload !== null && payload.length > 0) {
        h = mix(h, 0x3003);
        h = mix(h, pid);
        h = mix(h, payload.length);
        h = foldBytes(h, payload);
        esBytes += payload.length;
      }
    } else if (pid === PID_NULL) {
      nullPackets++;
    }
  }

  if (
    pktCount !== expectedPkts ||
    patPrograms === 0 ||
    pmtStreams === 0 ||
    pesPackets === 0 ||
    continuityErrors !== 0
  ) {
    return { checksum: REJECTED };
  }
  h = mix(h, pktCount);
  h = mix(h, patPrograms);
  h = mix(h, pmtStreams);
  h = mix(h, pcrCount);
  h = mix(h, pesPackets);
  h = mix(h, ptsCount);
  h = mix(h, dtsCount);
  h = mix(h, nullPackets);
  h = mix(h, esBytes);
  if (h === REJECTED) h ^= 1n;

  return {
    checksum: h,
    pktCount,
    patPrograms,
    pmtStreams,
    pcrCount,
    pesPackets,
    ptsCount,
    dtsCount,
    nullPackets,
    esBytes,
    continuityErrors,
  };
}

const bytes = generateFixture();
fs.writeFileSync(OUT_PATH, bytes);
const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
const res = oracleOneCall(bytes);

console.log(`fixture.bin written: ${bytes.length} bytes (${(bytes.length / 1024).toFixed(2)} KiB, ${bytes.length / 188} packets)`);
console.log(`SHA-256:  ${sha256}`);
console.log(`Checksum: 0x${res.checksum.toString(16).padStart(16, "0")} (${res.checksum.toString(10)})`);
console.log(`Stats:    pkts=${res.pktCount} pat_progs=${res.patPrograms} pmt_streams=${res.pmtStreams} pcrs=${res.pcrCount} pes=${res.pesPackets} pts=${res.ptsCount} dts=${res.dtsCount} nulls=${res.nullPackets} es_bytes=${res.esBytes} cc_err=${res.continuityErrors}`);
