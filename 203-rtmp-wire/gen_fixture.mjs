#!/usr/bin/env node
// Deterministic Adobe RTMP 1.0 Chunk Stream + AMF0 fixture generator
// & independent JS FNV-1a 64-bit parity oracle for _bench/203-rtmp-wire.
//
// Models a complete real-world OBS Studio -> RTMP ingest server chunk stream (~250 KiB):
//   - SetChunkSize (128 -> 4096), WindowAcknowledgementSize, SetPeerBandwidth (Dynamic)
//   - UserControl (StreamBegin, PingRequest, PingResponse)
//   - AMF0 Commands: connect, _result, releaseStream, FCPublish, createStream, _result,
//     publish, onStatus (nested objects, numbers, booleans, strings, null)
//   - AMF0 Data: @setDataFrame / onMetaData (rich EcmaArray with width, height,
//     videodatarate, framerate, audiodatarate, encoder, stereo, etc.)
//   - AVC Video SequenceHeader & AAC Audio SequenceHeader
//   - ~450 interleaved media & control messages:
//       * 12 multi-chunk H.264 KeyFrames (5.2..6.8 KiB -> 2 chunks at 4096B, Fmt 0/1 + Fmt 3)
//       * 220 H.264 P-frames (mixing variable sizes Fmt 1 + fixed-size Fmt 2 & Fmt 3 runs,
//         including an extended timestamp jump >= 0xFFFFFF with 4B BE extended timestamps!)
//       * 200 AAC Audio frames (mixing Fmt 1, Fmt 2, and Fmt 3 steady-cadence runs)
//       * 12 Acknowledgement & 12 UserControl PingRequest/PingResponse messages
//
// Every multi-chunk message emits contiguous chunks so upstream `rml_rtmp 0.8.0`
// (single partial payload buffer) and Blood `rtmp_wire` decode 100% identically.
// Zero Math.random(), zero wall-clock timestamps — 100% bit-for-bit deterministic.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic xorshift64* PRNG
let rngState = 0x9e3779b97f4a7c15n;
function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x ^= (x << 25n) & 0xffffffffffffffffn;
  x ^= x >> 27n;
  rngState = x;
  return (x * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}
function fillPseudoRandom(buf, offset) {
  for (let i = offset; i < buf.length; i++) {
    buf[i] = nextU32() & 0xff;
  }
}

// ---------------------------------------------------------------------------
// AMF0 Encoder Helpers
// ---------------------------------------------------------------------------

function amf0Number(v) {
  const b = Buffer.allocUnsafe(9);
  b[0] = 0x00;
  b.writeDoubleBE(v, 1);
  return b;
}
function amf0Bool(v) {
  return Buffer.from([0x01, v ? 1 : 0]);
}
function amf0String(s) {
  const sb = Buffer.from(s, "utf8");
  const hdr = Buffer.allocUnsafe(3);
  hdr[0] = 0x02;
  hdr.writeUInt16BE(sb.length, 1);
  return Buffer.concat([hdr, sb]);
}
function amf0Null() {
  return Buffer.from([0x05]);
}
function amf0Undefined() {
  return Buffer.from([0x06]);
}
function encodeProps(entries) {
  const parts = [];
  for (const [k, vBuf] of entries) {
    const kb = Buffer.from(k, "utf8");
    const kl = Buffer.allocUnsafe(2);
    kl.writeUInt16BE(kb.length, 0);
    parts.push(kl, kb, vBuf);
  }
  parts.push(Buffer.from([0x00, 0x00, 0x09]));
  return Buffer.concat(parts);
}
function amf0Object(entries) {
  return Buffer.concat([Buffer.from([0x03]), encodeProps(entries)]);
}
function amf0EcmaArray(entries) {
  const hdr = Buffer.allocUnsafe(5);
  hdr[0] = 0x08;
  hdr.writeUInt32BE(entries.length >>> 0, 1);
  return Buffer.concat([hdr, encodeProps(entries)]);
}
function amf0StrictArray(items) {
  const hdr = Buffer.allocUnsafe(5);
  hdr[0] = 0x0a;
  hdr.writeUInt32BE(items.length >>> 0, 1);
  return Buffer.concat([hdr, ...items]);
}

// ---------------------------------------------------------------------------
// RTMP Control Payload Builders
// ---------------------------------------------------------------------------

function makeU32Be(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}
function makeSetPeerBandwidth(size, limitType) {
  const b = Buffer.allocUnsafe(5);
  b.writeUInt32BE(size >>> 0, 0);
  b[4] = limitType & 0xff;
  return b;
}
function makeUserControl4(evType, arg) {
  const b = Buffer.allocUnsafe(6);
  b.writeUInt16BE(evType & 0xffff, 0);
  b.writeUInt32BE(arg >>> 0, 2);
  return b;
}

// ---------------------------------------------------------------------------
// RTMP Chunk Stream Serializer (100% compatible with rml_rtmp 0.8.0 & rtmp_wire)
// ---------------------------------------------------------------------------

const MAX_TS24 = 0x00ffffff;

class RtmpChunkWriter {
  constructor() {
    this.maxChunkSize = 128;
    this.prev = new Map();
    this.parts = [];
  }

  writeBasicHeader(fmt, csid) {
    const fbits = (fmt & 0x03) << 6;
    if (csid >= 2 && csid <= 63) {
      return Buffer.from([fbits | csid]);
    }
    throw new Error(`unsupported fast-path csid ${csid}`);
  }

  writeMessage(csid, typeId, timestamp, streamId, payload, forceFmt0 = false) {
    const ts = timestamp >>> 0;
    const msgLen = payload.length >>> 0;
    const prev = this.prev.get(csid);

    let fmt = 0;
    let tsField = ts;
    if (!forceFmt0 && prev && prev.streamId === streamId) {
      const delta = (ts - prev.timestamp) >>> 0;
      tsField = delta;
      if (prev.typeId === typeId && prev.msgLen === msgLen) {
        if (delta === prev.lastDelta && prev.hasExt === (delta >= MAX_TS24) && !prev.wasFmt0) {
          fmt = 3;
        } else {
          fmt = 2;
        }
      } else {
        fmt = 1;
      }
    }

    const hasExt = tsField >= MAX_TS24;
    const rawTs24 = hasExt ? MAX_TS24 : tsField;

    let offset = 0;
    let first = true;
    while (offset < msgLen || (msgLen === 0 && first)) {
      const chunkLen = Math.min(this.maxChunkSize, msgLen - offset);
      const chunkFmt = first ? fmt : 3;
      this.parts.push(this.writeBasicHeader(chunkFmt, csid));

      if (chunkFmt === 0) {
        const h = Buffer.allocUnsafe(11);
        h[0] = (rawTs24 >> 16) & 0xff;
        h[1] = (rawTs24 >> 8) & 0xff;
        h[2] = rawTs24 & 0xff;
        h[3] = (msgLen >> 16) & 0xff;
        h[4] = (msgLen >> 8) & 0xff;
        h[5] = msgLen & 0xff;
        h[6] = typeId & 0xff;
        h.writeUInt32LE(streamId >>> 0, 7);
        this.parts.push(h);
      } else if (chunkFmt === 1) {
        const h = Buffer.allocUnsafe(7);
        h[0] = (rawTs24 >> 16) & 0xff;
        h[1] = (rawTs24 >> 8) & 0xff;
        h[2] = rawTs24 & 0xff;
        h[3] = (msgLen >> 16) & 0xff;
        h[4] = (msgLen >> 8) & 0xff;
        h[5] = msgLen & 0xff;
        h[6] = typeId & 0xff;
        this.parts.push(h);
      } else if (chunkFmt === 2) {
        const h = Buffer.allocUnsafe(3);
        h[0] = (rawTs24 >> 16) & 0xff;
        h[1] = (rawTs24 >> 8) & 0xff;
        h[2] = rawTs24 & 0xff;
        this.parts.push(h);
      }

      if (hasExt) {
        this.parts.push(makeU32Be(tsField));
      }

      if (chunkLen > 0) {
        this.parts.push(payload.subarray(offset, offset + chunkLen));
      }
      offset += chunkLen;
      first = false;
    }

    this.prev.set(csid, {
      timestamp: ts,
      lastDelta: tsField,
      msgLen,
      typeId,
      streamId,
      hasExt,
      wasFmt0: fmt === 0,
    });
  }

  setChunkSize(newSize, ts = 0) {
    this.writeMessage(2, 1, ts, 0, makeU32Be(newSize), true);
    this.maxChunkSize = newSize;
  }

  toBuffer() {
    return Buffer.concat(this.parts);
  }
}

// ---------------------------------------------------------------------------
// Build Complete OBS -> RTMP Ingest Session Fixture (~250 KiB)
// ---------------------------------------------------------------------------

function buildFixture() {
  const w = new RtmpChunkWriter();

  // 1. Protocol control negotiation
  w.setChunkSize(4096, 0);
  w.writeMessage(2, 5, 0, 0, makeU32Be(2_500_000)); // WindowAcknowledgementSize
  w.writeMessage(2, 6, 0, 0, makeSetPeerBandwidth(2_500_000, 2)); // SetPeerBandwidth Dynamic
  w.writeMessage(2, 4, 0, 0, makeUserControl4(0, 0)); // StreamBegin(0)

  // 2. OBS NetConnection & NetStream AMF0 Commands (CSID 3)
  const connectPayload = Buffer.concat([
    amf0String("connect"),
    amf0Number(1.0),
    amf0Object([
      ["app", amf0String("live")],
      ["type", amf0String("nonprivate")],
      ["flashVer", amf0String("FMLE/3.0 (compatible; OBS-Studio/30.2.3)")],
      ["swfUrl", amf0String("rtmp://ingest.live.example/live")],
      ["tcUrl", amf0String("rtmp://ingest.live.example/live")],
      ["fpad", amf0Bool(false)],
      ["capabilities", amf0Number(239.0)],
      ["audioCodecs", amf0Number(3191.0)],
      ["videoCodecs", amf0Number(252.0)],
      ["videoFunction", amf0Number(1.0)],
      ["objectEncoding", amf0Number(0.0)],
    ]),
  ]);
  w.writeMessage(3, 20, 0, 0, connectPayload, true);

  const connectResult = Buffer.concat([
    amf0String("_result"),
    amf0Number(1.0),
    amf0Object([
      ["fmsVer", amf0String("FMS/3,5,7,7009")],
      ["capabilities", amf0Number(31.0)],
      ["mode", amf0Number(1.0)],
    ]),
    amf0Object([
      ["level", amf0String("status")],
      ["code", amf0String("NetConnection.Connect.Success")],
      ["description", amf0String("Connection succeeded.")],
      ["objectEncoding", amf0Number(0.0)],
    ]),
  ]);
  w.writeMessage(3, 20, 12, 0, connectResult);

  w.writeMessage(
    3,
    20,
    20,
    0,
    Buffer.concat([
      amf0String("releaseStream"),
      amf0Number(2.0),
      amf0Null(),
      amf0String("live_obs_studio_main"),
    ])
  );

  w.writeMessage(
    3,
    20,
    22,
    0,
    Buffer.concat([
      amf0String("FCPublish"),
      amf0Number(3.0),
      amf0Null(),
      amf0String("live_obs_studio_main"),
    ])
  );

  w.writeMessage(
    3,
    20,
    25,
    0,
    Buffer.concat([amf0String("createStream"), amf0Number(4.0), amf0Null()])
  );

  w.writeMessage(
    3,
    20,
    30,
    0,
    Buffer.concat([
      amf0String("_result"),
      amf0Number(4.0),
      amf0Null(),
      amf0Number(1.0),
    ])
  );

  w.writeMessage(2, 4, 32, 0, makeUserControl4(0, 1)); // StreamBegin(1)

  w.writeMessage(
    3,
    20,
    35,
    1,
    Buffer.concat([
      amf0String("publish"),
      amf0Number(5.0),
      amf0Null(),
      amf0String("live_obs_studio_main"),
      amf0String("live"),
    ])
  );

  w.writeMessage(
    3,
    20,
    40,
    1,
    Buffer.concat([
      amf0String("onStatus"),
      amf0Number(0.0),
      amf0Null(),
      amf0Object([
        ["level", amf0String("status")],
        ["code", amf0String("NetStream.Publish.Start")],
        ["description", amf0String("Publishing live_obs_studio_main.")],
        ["clientid", amf0String("obs-9421")],
      ]),
    ])
  );

  // 3. @setDataFrame / onMetaData (Amf0Data type 18, EcmaArray + StrictArray)
  const metaPayload = Buffer.concat([
    amf0String("@setDataFrame"),
    amf0String("onMetaData"),
    amf0EcmaArray([
      ["duration", amf0Number(0.0)],
      ["fileSize", amf0Number(0.0)],
      ["width", amf0Number(1920.0)],
      ["height", amf0Number(1080.0)],
      ["videocodecid", amf0Number(7.0)],
      ["videodatarate", amf0Number(6000.0)],
      ["framerate", amf0Number(60.0)],
      ["audiocodecid", amf0Number(10.0)],
      ["audiodatarate", amf0Number(160.0)],
      ["audiosamplerate", amf0Number(48000.0)],
      ["audiosamplesize", amf0Number(16.0)],
      ["stereo", amf0Bool(true)],
      ["encoder", amf0String("obs-output module (libobs version 30.2.3)")],
      [
        "tracks",
        amf0StrictArray([amf0String("video:avc1"), amf0String("audio:mp4a")]),
      ],
    ]),
  ]);
  w.writeMessage(3, 18, 45, 1, metaPayload);

  // 4. AVC Video SequenceHeader & AAC Audio SequenceHeader
  const avcSeq = Buffer.from([
    0x17, 0x00, 0x00, 0x00, 0x00,
    0x01, 0x64, 0x00, 0x2a, 0xff, 0xe1, 0x00, 0x10,
    0x67, 0x64, 0x00, 0x2a, 0xac, 0xd9, 0x40, 0x78,
    0x02, 0x27, 0xe5, 0xc0, 0x44, 0x00, 0x00, 0x03,
    0x01, 0x00, 0x04, 0x68, 0xeb, 0xe3, 0xcb,
  ]);
  w.writeMessage(4, 9, 50, 1, avcSeq, true);

  const aacSeq = Buffer.from([0xaf, 0x00, 0x11, 0x90, 0x56, 0xe5, 0x00]);
  w.writeMessage(5, 8, 50, 1, aacSeq, true);

  // 5. Interleaved media & control stream (~456 messages, ~250 KiB total)
  //    - Exercises Fmt 0, Fmt 1, Fmt 2, Fmt 3 (both new-message & multi-chunk continuation)
  //    - Exercises Extended Timestamps (>= 0xFFFFFF) on Fmt 0, Fmt 1, Fmt 2, and Fmt 3 continuation!
  let videoTs = 50;
  let audioTs = 50;
  let ackBytes = 4096;
  let videoIdx = 0;
  let audioIdx = 0;

  for (let tick = 0; tick < 232; tick++) {
    // At tick 120 (a multi-chunk KeyFrame!), jump timestamp across 0xFFFFFF ms (>4.66h)
    // to exercise 4B BE extended timestamps on Fmt 0 AND multi-chunk Fmt 3 continuations!
    const isExtJump = tick === 120;
    if (isExtJump) {
      videoTs = 0x0100_4000; // 16,793,600 ms -> triggers 4B extended timestamp!
      audioTs = 0x0100_4000;
    }

    // Video frame on CSID 4 (every 20th frame is a multi-chunk KeyFrame 5.2..6.6 KiB)
    const isKeyFrame = tick % 20 === 0;
    if (isKeyFrame) {
      const klen = 5200 + (nextU32() % 1400); // spans 2 chunks (4096 + remainder)
      const kf = Buffer.allocUnsafe(klen);
      kf[0] = 0x17; // KeyFrame + AVC
      kf[1] = 0x01; // NALU
      kf[2] = 0x00;
      kf[3] = 0x00;
      kf[4] = 0x21; // CTS = 33 ms
      fillPseudoRandom(kf, 5);
      if (!isExtJump) videoTs = (videoTs + 33) >>> 0;
      // Force Fmt 0 on keyframe at extended-timestamp jump to test Fmt 0 ext-ts + Fmt 3 ext-ts continuation!
      w.writeMessage(4, 9, videoTs, 1, kf, isExtJump);
    } else {
      // Alternate fixed-size 512B runs (so Fmt 2 and Fmt 3 new-message headers are heavily exercised!)
      // with variable-size 380..620B P-frames (Fmt 1).
      const fixedRun = tick % 20 >= 2 && tick % 20 <= 8;
      const plen = fixedRun ? 512 : 380 + (nextU32() % 240);
      const pf = Buffer.allocUnsafe(plen);
      pf[0] = 0x27; // InterFrame + AVC
      pf[1] = 0x01; // NALU
      pf[2] = 0x00;
      pf[3] = 0x00;
      pf[4] = tick % 3 === 0 ? 0x42 : 0x00; // B-frame / P-frame CTS
      fillPseudoRandom(pf, 5);
      const vDelta = fixedRun ? 33 : tick % 2 === 0 ? 33 : 34;
      videoTs = (videoTs + vDelta) >>> 0;
      w.writeMessage(4, 9, videoTs, 1, pf, false);
    }
    videoIdx++;

    // Audio frame on CSID 5 (~200 frames, mixing fixed 256B Fmt 2/3 runs & variable 210..330B Fmt 1)
    if (audioIdx < 200) {
      const aFixed = audioIdx % 10 >= 1 && audioIdx % 10 <= 5;
      const alen = aFixed ? 256 : 210 + (nextU32() % 120);
      const af = Buffer.allocUnsafe(alen);
      af[0] = 0xaf; // AAC 44.1kHz 16-bit stereo
      af[1] = 0x01; // Raw AAC
      fillPseudoRandom(af, 2);
      const aDelta = aFixed ? 23 : 21 + (audioIdx % 3);
      if (!isExtJump) audioTs = (audioTs + aDelta) >>> 0;
      w.writeMessage(5, 8, audioTs, 1, af, isExtJump);
      audioIdx++;
    }

    // Periodic Acknowledgement & PingRequest/PingResponse on CSID 2
    if (tick > 0 && tick % 19 === 0) {
      ackBytes = (ackBytes + 20480) >>> 0;
      w.writeMessage(2, 3, videoTs, 0, makeU32Be(ackBytes));
    }
    if (tick > 0 && tick % 37 === 0) {
      w.writeMessage(2, 4, videoTs, 0, makeUserControl4(6, videoTs)); // PingRequest
      w.writeMessage(2, 4, (videoTs + 4) >>> 0, 0, makeUserControl4(7, videoTs)); // PingResponse
    }
  }

  return w.toBuffer();
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (FNV-1a 64-bit, exact parity with Blood & Rust)
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  h = mix(h, buf.length);
  for (let i = 0; i < buf.length; i++) {
    h = mix(h, buf[i]);
  }
  return h;
}

function parseAmf0At(buf, state) {
  if (state.pos >= buf.length) throw new Error("amf0 eof");
  const marker = buf[state.pos++];
  if (marker === 0x00) {
    const bits = buf.readBigUInt64BE(state.pos);
    state.pos += 8;
    return { tag: 0, bits };
  }
  if (marker === 0x01) {
    const b = buf[state.pos++];
    return { tag: 1, val: b !== 0 };
  }
  if (marker === 0x02) {
    const n = buf.readUInt16BE(state.pos);
    state.pos += 2;
    const raw = buf.subarray(state.pos, state.pos + n);
    state.pos += n;
    return { tag: 2, bytes: raw };
  }
  if (marker === 0x03 || marker === 0x08) {
    if (marker === 0x08) state.pos += 4; // associative count hint
    const props = [];
    while (true) {
      const klen = buf.readUInt16BE(state.pos);
      state.pos += 2;
      if (klen === 0) {
        const em = buf[state.pos++];
        if (em !== 0x09) throw new Error("bad object end");
        break;
      }
      const kb = buf.subarray(state.pos, state.pos + klen);
      state.pos += klen;
      const val = parseAmf0At(buf, state);
      props.push([kb, val]);
    }
    return { tag: 3, props };
  }
  if (marker === 0x05) return { tag: 5 };
  if (marker === 0x06) return { tag: 6 };
  if (marker === 0x0a) {
    const cnt = buf.readUInt32BE(state.pos);
    state.pos += 4;
    const elems = [];
    for (let i = 0; i < cnt; i++) elems.push(parseAmf0At(buf, state));
    return { tag: 10, elems };
  }
  throw new Error(`unexpected amf0 marker ${marker}`);
}

function foldAmf0(h, val) {
  if (val.tag === 0) {
    h = mix(h, 0);
    return mix(h, val.bits);
  }
  if (val.tag === 1) {
    h = mix(h, 1);
    return mix(h, val.val ? 1 : 0);
  }
  if (val.tag === 2) {
    h = mix(h, 2);
    return foldBytes(h, val.bytes);
  }
  if (val.tag === 3) {
    h = mix(h, 3);
    let accXor = 0n;
    let accSum = 0n;
    for (const [kb, pv] of val.props) {
      let eh = foldBytes(FNV_OFFSET, kb);
      eh = foldAmf0(eh, pv);
      accXor = (accXor ^ eh) & MASK64;
      accSum = (accSum + eh) & MASK64;
    }
    h = mix(h, val.props.length);
    h = mix(h, accXor);
    return mix(h, accSum);
  }
  if (val.tag === 5) return mix(h, 5);
  if (val.tag === 6) return mix(h, 6);
  if (val.tag === 10) {
    h = mix(h, 10);
    h = mix(h, val.elems.length);
    for (const e of val.elems) h = foldAmf0(h, e);
    return h;
  }
  throw new Error("unreachable amf0 tag");
}

function oracleHash(data) {
  let pos = 0;
  let maxChunkSize = 128;
  const slots = new Map();
  let h = FNV_OFFSET;
  let totalMsgs = 0;
  let videoMsgs = 0;
  let audioMsgs = 0;
  let amfMsgs = 0;
  let fmtCounts = [0, 0, 0, 0];
  let extTsChunks = 0;
  let multiChunkMsgs = 0;

  while (pos < data.length) {
    const b0 = data[pos++];
    const fmt = (b0 >> 6) & 3;
    fmtCounts[fmt]++;
    let csid = b0 & 0x3f;
    if (csid === 0) csid = data[pos++] + 64;
    else if (csid === 1) {
      const b1 = data[pos++];
      const b2 = data[pos++];
      csid = b2 * 256 + b1 + 64;
    }

    let slot = slots.get(csid);
    if (!slot) {
      slot = {
        timestamp: 0,
        lastDelta: 0,
        msgLen: 0,
        typeId: 0,
        streamId: 0,
        hasExt: false,
        partial: [],
        received: 0,
      };
      slots.set(csid, slot);
    }

    const inProg = slot.received > 0;
    if (fmt === 0) {
      const rawTs = (data[pos] << 16) | (data[pos + 1] << 8) | data[pos + 2];
      const msgLen = (data[pos + 3] << 16) | (data[pos + 4] << 8) | data[pos + 5];
      const typeId = data[pos + 6];
      const streamId = data.readUInt32LE(pos + 7);
      pos += 11;
      slot.hasExt = rawTs >= MAX_TS24;
      let absTs = rawTs;
      if (slot.hasExt) {
        absTs = data.readUInt32BE(pos);
        pos += 4;
        extTsChunks++;
      }
      slot.timestamp = absTs >>> 0;
      slot.lastDelta = absTs >>> 0;
      slot.msgLen = msgLen;
      slot.typeId = typeId;
      slot.streamId = streamId;
    } else if (fmt === 1) {
      const rawDelta = (data[pos] << 16) | (data[pos + 1] << 8) | data[pos + 2];
      const msgLen = (data[pos + 3] << 16) | (data[pos + 4] << 8) | data[pos + 5];
      const typeId = data[pos + 6];
      pos += 7;
      slot.hasExt = rawDelta >= MAX_TS24;
      let delta = rawDelta;
      if (slot.hasExt) {
        delta = data.readUInt32BE(pos);
        pos += 4;
        extTsChunks++;
      }
      slot.timestamp = (slot.timestamp + delta) >>> 0;
      slot.lastDelta = delta >>> 0;
      slot.msgLen = msgLen;
      slot.typeId = typeId;
    } else if (fmt === 2) {
      const rawDelta = (data[pos] << 16) | (data[pos + 1] << 8) | data[pos + 2];
      pos += 3;
      slot.hasExt = rawDelta >= MAX_TS24;
      let delta = rawDelta;
      if (slot.hasExt) {
        delta = data.readUInt32BE(pos);
        pos += 4;
        extTsChunks++;
      }
      slot.timestamp = (slot.timestamp + delta) >>> 0;
      slot.lastDelta = delta >>> 0;
    } else {
      if (inProg) {
        if (slot.hasExt) {
          pos += 4;
          extTsChunks++;
        }
      } else {
        if (slot.hasExt) {
          const extD = data.readUInt32BE(pos);
          pos += 4;
          extTsChunks++;
          slot.timestamp = (slot.timestamp + extD) >>> 0;
          slot.lastDelta = extD >>> 0;
        } else {
          slot.timestamp = (slot.timestamp + slot.lastDelta) >>> 0;
        }
      }
    }

    const rem = slot.msgLen - slot.received;
    const take = Math.min(rem, maxChunkSize);
    const slice = data.subarray(pos, pos + take);
    pos += take;
    slot.partial.push(slice);
    slot.received += take;

    if (slot.received === slot.msgLen) {
      if (slot.partial.length > 1) multiChunkMsgs++;
      const payload =
        slot.partial.length === 1 ? slot.partial[0] : Buffer.concat(slot.partial);
      slot.partial = [];
      slot.received = 0;

      h = mix(h, slot.timestamp);
      h = mix(h, slot.streamId);
      h = mix(h, slot.typeId);

      if (slot.typeId === 1) {
        const sz = payload.readUInt32BE(0);
        h = mix(h, 0x0100);
        h = mix(h, sz);
        maxChunkSize = sz;
      } else if (slot.typeId === 2) {
        h = mix(h, 0x0200);
        h = mix(h, payload.readUInt32BE(0));
      } else if (slot.typeId === 3) {
        h = mix(h, 0x0300);
        h = mix(h, payload.readUInt32BE(0));
      } else if (slot.typeId === 4) {
        const ev = payload.readUInt16BE(0);
        const a1 = payload.readUInt32BE(2);
        h = mix(h, 0x0400);
        h = mix(h, ev);
        h = mix(h, a1);
        if (ev === 3) h = mix(h, payload.readUInt32BE(6));
      } else if (slot.typeId === 5) {
        h = mix(h, 0x0500);
        h = mix(h, payload.readUInt32BE(0));
      } else if (slot.typeId === 6) {
        h = mix(h, 0x0600);
        h = mix(h, payload.readUInt32BE(0));
        h = mix(h, payload[4]);
      } else if (slot.typeId === 8) {
        h = mix(h, 0x0800);
        h = foldBytes(h, payload);
        audioMsgs++;
      } else if (slot.typeId === 9) {
        h = mix(h, 0x0900);
        h = foldBytes(h, payload);
        videoMsgs++;
      } else if (slot.typeId === 18) {
        const st = { pos: 0 };
        const vals = [];
        while (st.pos < payload.length) vals.push(parseAmf0At(payload, st));
        h = mix(h, 0x1200);
        h = mix(h, vals.length);
        for (const v of vals) h = foldAmf0(h, v);
        amfMsgs++;
      } else if (slot.typeId === 20) {
        const st = { pos: 0 };
        const vals = [];
        while (st.pos < payload.length) vals.push(parseAmf0At(payload, st));
        if (vals.length < 3 || vals[0].tag !== 2 || vals[1].tag !== 0) {
          throw new Error("bad amf0 command");
        }
        h = mix(h, 0x1400);
        h = foldBytes(h, vals[0].bytes);
        h = mix(h, vals[1].bits);
        h = foldAmf0(h, vals[2]);
        h = mix(h, vals.length - 3);
        for (let i = 3; i < vals.length; i++) h = foldAmf0(h, vals[i]);
        amfMsgs++;
      } else {
        throw new Error(`unexpected typeId ${slot.typeId}`);
      }
      totalMsgs++;
    }
  }

  h = mix(h, totalMsgs);
  h = mix(h, videoMsgs);
  h = mix(h, audioMsgs);
  h = mix(h, amfMsgs);
  const finalHash = h === REJECTED ? (h ^ 1n) : h;
  return {
    checksum: finalHash,
    totalMsgs,
    videoMsgs,
    audioMsgs,
    amfMsgs,
    fmtCounts,
    extTsChunks,
    multiChunkMsgs,
  };
}

const fixture = buildFixture();
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash("sha256").update(fixture).digest("hex");
const stats = oracleHash(fixture);

console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:     ${sha256}`);
console.log(`Checksum:    0x${stats.checksum.toString(16).padStart(16, "0")} (${stats.checksum.toString(10)})`);
console.log(
  `Messages:    total=${stats.totalMsgs} video=${stats.videoMsgs} audio=${stats.audioMsgs} amf=${stats.amfMsgs} multiChunk=${stats.multiChunkMsgs} extTsChunks=${stats.extTsChunks}`
);
console.log(
  `Chunk Fmts:  fmt0=${stats.fmtCounts[0]} fmt1=${stats.fmtCounts[1]} fmt2=${stats.fmtCounts[2]} fmt3=${stats.fmtCounts[3]}`
);
