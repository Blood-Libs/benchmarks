#!/usr/bin/env node
// Deterministic SRT v1.5 broadcast-stream fixture generator & independent JS FNV-1a oracle
// for `_bench/188-srt-wire` (Blood `srt_wire` v0.1.0 vs Rust `srt-protocol` 0.5.1).
//
// Zero Math.random(), zero wall-clock reads — produces byte-identical `fixture.bin` every run.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG
// ---------------------------------------------------------------------------
let rngState = 0x5352_5431 >>> 0; // "SRT1"
function nextU32() {
  rngState = (rngState + 0x6D2B79F5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0);
}
function nextRange(min, max) {
  return min + (nextU32() % (max - min + 1));
}

// ---------------------------------------------------------------------------
// Wire Encoders (100% Haivision SRT v1.5 & srt-protocol 0.5.1 compliant)
// ---------------------------------------------------------------------------
const SEQ_MASK = 0x7FFFFFFF;
const MSG_MASK = 0x03FFFFFF;
const SRT_MAGIC_CODE = 0x4A17;
const KM_SIGN = 0x2029;

function u16be(v) {
  return Buffer.from([(v >>> 8) & 0xFF, v & 0xFF]);
}
function u32be(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}
function i32be(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeInt32BE(v | 0, 0);
  return b;
}

function encodeWordSwappedString(str) {
  const raw = Buffer.from(str, 'utf8');
  const words = Math.ceil(raw.length / 4);
  const out = Buffer.alloc(words * 4, 0);
  let i = 0;
  for (; i + 4 <= raw.length; i += 4) {
    out[i] = raw[i + 3];
    out[i + 1] = raw[i + 2];
    out[i + 2] = raw[i + 1];
    out[i + 3] = raw[i];
  }
  const rem = raw.length - i;
  if (rem === 1) {
    out[i + 3] = raw[i];
  } else if (rem === 2) {
    out[i + 2] = raw[i + 1];
    out[i + 3] = raw[i];
  } else if (rem === 3) {
    out[i + 1] = raw[i + 2];
    out[i + 2] = raw[i + 1];
    out[i + 3] = raw[i];
  }
  return out;
}

function makeDataPacket(seq, posBits, order, keyBits, rexmit, msgNo, ts, sockId, payload) {
  const b = Buffer.allocUnsafe(16 + payload.length);
  b.writeUInt32BE((seq & SEQ_MASK) >>> 0, 0);
  const flagsByte = ((posBits & 3) << 6) | (order ? 0x20 : 0) | ((keyBits & 3) << 3) | (rexmit ? 0x04 : 0);
  const w1 = (((flagsByte << 24) >>> 0) | (msgNo & MSG_MASK)) >>> 0;
  b.writeUInt32BE(w1, 4);
  b.writeUInt32BE(ts >>> 0, 8);
  b.writeUInt32BE(sockId >>> 0, 12);
  payload.copy(b, 16);
  return b;
}

function makeControlHeader(ctrlType, subtype, typeSpec, ts, sockId) {
  const b = Buffer.allocUnsafe(16);
  b.writeUInt16BE((0x8000 | (ctrlType & 0x7FFF)) & 0xFFFF, 0);
  b.writeUInt16BE(subtype & 0xFFFF, 2);
  b.writeUInt32BE(typeSpec >>> 0, 4);
  b.writeUInt32BE(ts >>> 0, 8);
  b.writeUInt32BE(sockId >>> 0, 12);
  return b;
}

function encodePeerIpv4(octets) {
  const b = Buffer.alloc(16, 0);
  // SRT encodes IPv4 as little-endian u32 in bytes 0..4
  b[0] = octets[3];
  b[1] = octets[2];
  b[2] = octets[1];
  b[3] = octets[0];
  return b;
}

function encodeHsExt(isRsp, major, minor, patch, flags, recvDelay, sendDelay) {
  const b = Buffer.allocUnsafe(16);
  b.writeUInt16BE(isRsp ? 2 : 1, 0);
  b.writeUInt16BE(3, 2);
  b.writeUInt32BE(((major << 16) | (minor << 8) | patch) >>> 0, 4);
  b.writeUInt32BE(flags >>> 0, 8);
  b.writeUInt16BE(recvDelay & 0xFFFF, 12);
  b.writeUInt16BE(sendDelay & 0xFFFF, 14);
  return b;
}

function encodeKmExt(isRsp, kk, keki, cipher, auth, salt, wrappedKey, keyLen) {
  const bodyLen = 16 + salt.length + wrappedKey.length;
  const b = Buffer.allocUnsafe(4 + bodyLen);
  b.writeUInt16BE(isRsp ? 4 : 3, 0);
  b.writeUInt16BE(bodyLen / 4, 2);
  b[4] = (1 << 4) | 2; // version=1, PT=KeyingMaterial(2)
  b.writeUInt16BE(KM_SIGN, 5);
  b[7] = kk & 0x03;
  b.writeUInt32BE(keki >>> 0, 8);
  b[12] = cipher & 0xFF;
  b[13] = auth & 0xFF;
  b[14] = 2; // SE = SRT
  b[15] = 0; // resv1
  b.writeUInt16BE(0, 16); // resv2
  b[18] = salt.length / 4;
  b[19] = keyLen / 4;
  salt.copy(b, 20);
  wrappedKey.copy(b, 20 + salt.length);
  return b;
}

function encodeSidExt(sid) {
  const body = encodeWordSwappedString(sid);
  return Buffer.concat([u16be(5), u16be(body.length / 4), body]);
}

function makeHandshakeV5(ts, destSockId, encField, extField, initSeq, mss, flowWin, shakeType, sockId, cookie, ipv4, extBufs) {
  const hdr = makeControlHeader(0x0000, 0, 0, ts, destSockId);
  const fixed = Buffer.concat([
    u32be(5),
    u16be(encField),
    u16be(extField),
    u32be(initSeq & SEQ_MASK),
    u32be(mss),
    u32be(flowWin),
    i32be(shakeType),
    u32be(sockId),
    u32be(cookie),
    encodePeerIpv4(ipv4),
  ]);
  return Buffer.concat([hdr, fixed, ...extBufs]);
}

function makeFullAck(ts, destSockId, ackNo, lastSeq, rtt, rttVar, availBuf, prr, elc, drr) {
  return Buffer.concat([
    makeControlHeader(0x0002, 0, ackNo, ts, destSockId),
    u32be(lastSeq & SEQ_MASK),
    i32be(rtt),
    i32be(rttVar),
    u32be(availBuf),
    u32be(prr),
    u32be(elc),
    u32be(drr),
  ]);
}

function makeSmallAck(ts, destSockId, lastSeq, rtt, rttVar, availBuf) {
  return Buffer.concat([
    makeControlHeader(0x0002, 0, 0, ts, destSockId),
    u32be(lastSeq & SEQ_MASK),
    i32be(rtt),
    i32be(rttVar),
    u32be(availBuf),
  ]);
}

function makeLightAck(ts, destSockId, lastSeq) {
  return Buffer.concat([
    makeControlHeader(0x0002, 0, 0, ts, destSockId),
    u32be(lastSeq & SEQ_MASK),
  ]);
}

function makeNak(ts, destSockId, entries) {
  const parts = [makeControlHeader(0x0003, 0, 0, ts, destSockId)];
  for (const e of entries) {
    if (e.kind === 'single') {
      parts.push(u32be(e.seq & SEQ_MASK));
    } else {
      parts.push(u32be((0x80000000 | (e.start & SEQ_MASK)) >>> 0));
      parts.push(u32be(e.end & SEQ_MASK));
    }
  }
  return Buffer.concat(parts);
}

function makeAckAck(ts, destSockId, ackNo) {
  return Buffer.concat([makeControlHeader(0x0006, 0, ackNo, ts, destSockId), u32be(0)]);
}

function makeDropReq(ts, destSockId, msgId, firstSeq, lastSeq) {
  return Buffer.concat([
    makeControlHeader(0x0007, 0, msgId & MSG_MASK, ts, destSockId),
    u32be(firstSeq & SEQ_MASK),
    u32be(lastSeq & SEQ_MASK),
  ]);
}

function makeSimpleCtrl(ctrlType, ts, destSockId) {
  return Buffer.concat([makeControlHeader(ctrlType, 0, 0, ts, destSockId), u32be(0)]);
}

// ---------------------------------------------------------------------------
// Generate 1,000 Realistic Live Broadcast SRT v1.5 Packets
// ---------------------------------------------------------------------------
const STREAM_IDS = [
  '#!::r=live/cam1,m=publish',
  '#!::r=live/studio-main,u=ingest,m=publish',
  '#!::r=vod/feed04,m=request',
  '#!::h=edge1.cdn.example,r=live/ch07,m=publish',
  '#!::r=live/pgma,m=publish,s=hd1080',
  '#!::u=encoder02,r=sports/arena-a,m=publish',
  '#!::r=backup/cam9,m=publish',
  '#!::r=news/desk1,m=request,t=stream',
];

const KEY_LENGTHS = [16, 24, 32];
const ENC_FIELDS = [0, 2, 3, 4];
const PAYLOAD_PROFILES = [
  16, 48, 188, 376, 376, 440, 480, 500, 512, 512, 512, 512, 512, 512, 512, 512,
];

const packets = [];
let ts = 1_000_000;
let dataSeq = 0x1020_3000;
let dataMsg = 0x0001_0000;
let ackSeqNo = 1;

// Build all 1,000 packets by exact required category counts, then deterministically interleave
const byType = [];

// 1. 550 Data Packets (16..512 B payloads, Single/First/Middle/Last, order, unenc/even/odd, rexmit)
for (let i = 0; i < 550; i++) {
  ts = (ts + nextRange(800, 4500)) >>> 0;
  const sockId = 0x4100_0000 + (i % 8);
  const baseLen = PAYLOAD_PROFILES[i % PAYLOAD_PROFILES.length];
  const jitter = (nextU32() % 29) - 14;
  const plen = Math.max(16, Math.min(512, baseLen + jitter));
  const payload = Buffer.allocUnsafe(plen);
  payload[0] = 0x47; // MPEG-TS sync byte flavor
  for (let j = 1; j < plen; j++) {
    payload[j] = (nextU32() + j * 13) & 0xFF;
  }
  const posCycle = i % 10;
  let posBits;
  if (posCycle < 4) posBits = 3;      // Single (11)
  else if (posCycle === 4) posBits = 2; // First (10)
  else if (posCycle === 5) posBits = 0; // Middle (00)
  else if (posCycle === 6) posBits = 1; // Last (01)
  else posBits = posCycle & 3;

  const order = (i % 3) !== 0;
  const keyBits = i % 3; // 0=Unencrypted, 1=Even, 2=Odd
  const rexmit = (i % 7) === 0;
  const seq = (dataSeq + i) & SEQ_MASK;
  if (posBits === 3 || posBits === 2) {
    dataMsg = (dataMsg + 1) & MSG_MASK;
  }
  byType.push(makeDataPacket(seq, posBits, order, keyBits, rexmit, dataMsg, ts, sockId, payload));
}

// 2. 80 Handshakes v5 (20 Induction + 60 Conclusion with HSREQ/HSRSP, SID, KMREQ/KMRSP)
for (let i = 0; i < 80; i++) {
  ts = (ts + nextRange(500, 3000)) >>> 0;
  const sockId = 0x5200_0000 + i;
  const destSockId = (i % 2 === 0) ? 0 : (0x6200_0000 + i);
  const initSeq = nextU32() & SEQ_MASK;
  const mss = (i % 2 === 0) ? 1500 : 1456;
  const flowWin = (i % 3 === 0) ? 25600 : 8192;
  const cookie = nextU32();
  const ipv4 = [10, 20 + (i & 7), 1 + ((i >>> 3) & 15), 10 + (i % 200)];

  if (i < 20) {
    // HSv5 Induction (no extensions, SRT_MAGIC_CODE)
    const encField = ENC_FIELDS[i % ENC_FIELDS.length];
    byType.push(makeHandshakeV5(ts, destSockId, encField, SRT_MAGIC_CODE, initSeq, mss, flowWin, 1, sockId, cookie, ipv4, []));
  } else {
    // HSv5 Conclusion (mix of Caller HSREQ and Listener HSRSP, SID, and KMREQ/KMRSP)
    const isRsp = (i % 2) === 1;
    const hasKm = (i % 3) !== 0;
    const hasSid = !isRsp || (i % 4 === 1);
    const flagsPool = [0xBF, 0x3F, 0x2F, 0x27, 0x7F];
    const flags = flagsPool[i % flagsPool.length];
    const recvDelay = 120 + (i % 5) * 40;
    const sendDelay = 80 + (i % 4) * 30;
    const hsExt = encodeHsExt(isRsp, 1, 5, 4, flags, recvDelay, sendDelay);

    let extField = 0x0001; // HS_EXT_HSREQ
    let encField = 0;
    const exts = [hsExt];

    let kmExt = null;
    if (hasKm) {
      const keyLen = KEY_LENGTHS[i % KEY_LENGTHS.length];
      encField = keyLen / 8;
      const useGcm = (i % 4) === 0;
      const cipher = useGcm ? 4 : 2; // AES-GCM or AES-CTR
      const auth = useGcm ? 1 : 0;
      const kk = 1 + (i % 3); // 1=Even, 2=Odd, 3=Both
      const numKeys = (kk & 1) + ((kk >>> 1) & 1);
      const salt = Buffer.allocUnsafe(16);
      for (let s = 0; s < 16; s++) salt[s] = nextU32() & 0xFF;
      const wlen = numKeys * keyLen + 8;
      const wrap = Buffer.allocUnsafe(wlen);
      for (let w = 0; w < wlen; w++) wrap[w] = nextU32() & 0xFF;
      kmExt = encodeKmExt(isRsp, kk, i % 5, cipher, auth, salt, wrap, keyLen);
      extField |= 0x0002; // HS_EXT_KMREQ
    }

    let sidExt = null;
    if (hasSid) {
      const sid = STREAM_IDS[i % STREAM_IDS.length];
      sidExt = encodeSidExt(sid);
      extField |= 0x0004; // HS_EXT_CONFIG
    }

    // Vary wire order of SID vs KMREQ (like FFmpeg vs libsrt) to test order-independent parity
    if ((i & 1) === 0) {
      if (kmExt) exts.push(kmExt);
      if (sidExt) exts.push(sidExt);
    } else {
      if (sidExt) exts.push(sidExt);
      if (kmExt) exts.push(kmExt);
    }

    byType.push(makeHandshakeV5(ts, destSockId, encField, extField, initSeq, mss, flowWin, -1, sockId, cookie, ipv4, exts));
  }
}

// 3. 120 ACKs (80 Full ACK, 15 Small ACK, 25 Light ACK)
for (let i = 0; i < 120; i++) {
  ts = (ts + nextRange(400, 2000)) >>> 0;
  const destSockId = 0x4100_0000 + (i % 8);
  const lastSeq = (dataSeq + i * 5) & SEQ_MASK;
  if (i < 80) {
    byType.push(makeFullAck(
      ts, destSockId, ackSeqNo++, lastSeq,
      12_000 + (i * 137) % 45_000,
      800 + (i * 53) % 4_000,
      4096 + (i * 17) % 4096,
      500 + (i * 19) % 2_000,
      5_000 + (i * 97) % 15_000,
      1_200_000 + (i * 1021) % 3_000_000,
    ));
  } else if (i < 95) {
    byType.push(makeSmallAck(
      ts, destSockId, lastSeq,
      10_000 + i * 200,
      1_200 + i * 15,
      6144 + i,
    ));
  } else {
    byType.push(makeLightAck(ts, destSockId, lastSeq));
  }
}

// 4. 100 NAKs (singles + ranges, including 2^31 wrap-crossing ranges!)
for (let i = 0; i < 100; i++) {
  ts = (ts + nextRange(500, 2500)) >>> 0;
  const destSockId = 0x4100_0000 + (i % 8);
  const entryCount = 2 + (i % 8);
  const entries = [];
  let cur = (i % 10 === 0) ? (0x7FFF_FFFC) : ((0x2000_0000 + i * 1024) & SEQ_MASK);
  for (let e = 0; e < entryCount; e++) {
    if ((e + i) % 3 === 0) {
      entries.push({ kind: 'single', seq: cur });
      cur = (cur + 2 + (e % 5)) & SEQ_MASK;
    } else {
      const span = 1 + ((i + e * 3) % 14);
      const end = (cur + span) & SEQ_MASK;
      entries.push({ kind: 'range', start: cur, end });
      cur = (end + 2 + (e % 4)) & SEQ_MASK;
    }
  }
  byType.push(makeNak(ts, destSockId, entries));
}

// 5. 60 ACKACKs
for (let i = 0; i < 60; i++) {
  ts = (ts + nextRange(300, 1500)) >>> 0;
  byType.push(makeAckAck(ts, 0x4100_0000 + (i % 8), 1 + i));
}

// 6. 40 DropReqs
for (let i = 0; i < 40; i++) {
  ts = (ts + nextRange(500, 2000)) >>> 0;
  const first = (0x3000_0000 + i * 32) & SEQ_MASK;
  const last = (first + 3 + (i % 12)) & SEQ_MASK;
  byType.push(makeDropReq(ts, 0x4100_0000 + (i % 8), (1000 + i) & MSG_MASK, first, last));
}

// 7. 30 KeepAlives
for (let i = 0; i < 30; i++) {
  ts = (ts + nextRange(1000, 5000)) >>> 0;
  byType.push(makeSimpleCtrl(0x0001, ts, 0x4100_0000 + (i % 8)));
}

// 8. 20 Shutdowns
for (let i = 0; i < 20; i++) {
  ts = (ts + nextRange(1000, 5000)) >>> 0;
  byType.push(makeSimpleCtrl(0x0005, ts, 0x4100_0000 + (i % 8)));
}

// Deterministic Fisher-Yates shuffle so all packet classes are interleaved realistically
for (let i = byType.length - 1; i > 0; i--) {
  const j = nextU32() % (i + 1);
  const tmp = byType[i];
  byType[i] = byType[j];
  byType[j] = tmp;
}

const framedParts = [];
for (const pkt of byType) {
  if (pkt.length === 0 || pkt.length > 65535) {
    throw new Error(`Invalid packet length: ${pkt.length}`);
  }
  framedParts.push(u16be(pkt.length));
  framedParts.push(pkt);
}
const fixture = Buffer.concat(framedParts);
writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (FNV-1a 64-bit)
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
function foldOptU32(h, val) {
  if (val === null || val === undefined) {
    return mix(h, 0);
  }
  h = mix(h, 1);
  return mix(h, val >>> 0);
}
function decodeWordSwapped(buf) {
  if (buf.length === 0) return Buffer.alloc(0);
  if ((buf.length & 3) !== 0) throw new Error('misaligned word-swapped str');
  const out = [];
  for (let i = 0; i < buf.length - 4; i += 4) {
    out.push(buf[i + 3], buf[i + 2], buf[i + 1], buf[i]);
  }
  const base = buf.length - 4;
  const a = buf[base + 3], b = buf[base + 2], c = buf[base + 1], d = buf[base];
  if (d !== 0) out.push(a, b, c, d);
  else if (c !== 0) out.push(a, b, c);
  else if (b !== 0) out.push(a, b);
  else out.push(a);
  if (out.includes(0)) throw new Error('embedded NUL');
  return Buffer.from(out);
}

function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let dataCount = 0;
  let hsCount = 0;
  let ackCount = 0;
  let nakCount = 0;
  let ctrlCount = 0;

  while (pos < data.length) {
    if (data.length - pos < 2) return REJECTED;
    const plen = data.readUInt16BE(pos);
    pos += 2;
    if (plen < 16 || plen > data.length - pos) return REJECTED;
    const pkt = data.subarray(pos, pos + plen);
    pos += plen;

    h = mix(h, plen);
    if ((pkt[0] & 0x80) === 0) {
      // Data packet
      const seq = pkt.readUInt32BE(0) & SEQ_MASK;
      const w1 = pkt.readUInt32BE(4);
      const b4 = pkt[4];
      const posBits = (b4 >>> 6) & 3;
      const order = (b4 & 0x20) !== 0 ? 1 : 0;
      const keyBits = (b4 >>> 3) & 3;
      if (keyBits === 3) return REJECTED;
      const rexmit = (b4 & 0x04) !== 0 ? 1 : 0;
      const msgNo = w1 & MSG_MASK;
      const pTs = pkt.readUInt32BE(8);
      const dst = pkt.readUInt32BE(12);
      const payload = pkt.subarray(16);

      h = mix(h, 1);
      h = mix(h, seq);
      h = mix(h, posBits);
      h = mix(h, order);
      h = mix(h, keyBits);
      h = mix(h, rexmit);
      h = mix(h, msgNo);
      h = mix(h, pTs);
      h = mix(h, dst);
      h = mix(h, payload.length);
      h = foldBytes(h, payload);
      dataCount++;
    } else {
      // Control packet
      const ctype = pkt.readUInt16BE(0) & 0x7FFF;
      const subtype = pkt.readUInt16BE(2);
      const typeSpec = pkt.readUInt32BE(4);
      const pTs = pkt.readUInt32BE(8);
      const dst = pkt.readUInt32BE(12);
      const cif = pkt.subarray(16);

      h = mix(h, 2);
      h = mix(h, pTs);
      h = mix(h, dst);

      if (ctype === 0x0000) {
        if (cif.length < 48) return REJECTED;
        const ver = cif.readInt32BE(0);
        const encField = cif.readUInt16BE(4);
        const extField = cif.readUInt16BE(6);
        const initSeq = cif.readUInt32BE(8) & SEQ_MASK;
        const mss = cif.readUInt32BE(12);
        const flow = cif.readUInt32BE(16);
        const shakeType = cif.readUInt32BE(20);
        const sockId = cif.readUInt32BE(24);
        const cookie = cif.readUInt32BE(28);
        const ipOcts = [cif[35], cif[34], cif[33], cif[32]];

        h = mix(h, 10);
        h = mix(h, ver >>> 0);
        h = mix(h, initSeq);
        h = mix(h, mss);
        h = mix(h, flow);
        h = mix(h, shakeType);
        h = mix(h, sockId);
        h = mix(h, cookie);
        h = mix(h, 4);
        h = foldBytes(h, ipOcts);

        if (ver === 4) {
          h = mix(h, 4);
          h = mix(h, extField);
        } else if (ver === 5) {
          const keyBytes = (encField === 2 || encField === 3 || encField === 4) ? (encField << 3) : 0;
          h = mix(h, 5);
          h = mix(h, keyBytes);

          let hsExt = null;
          let kmExt = null;
          let sidBuf = null;
          if (shakeType !== 1) {
            let epos = 48;
            while (epos < cif.length) {
              const et = cif.readUInt16BE(epos);
              const ewords = cif.readUInt16BE(epos + 2);
              const ebody = cif.subarray(epos + 4, epos + 4 + ewords * 4);
              epos += 4 + ewords * 4;
              if (et === 1 || et === 2) {
                hsExt = {
                  tag: et,
                  ver: ebody.readUInt32BE(0),
                  flags: ebody.readUInt32BE(4) & 0xFF,
                  recvDelay: ebody.readUInt16BE(8),
                  sendDelay: ebody.readUInt16BE(10),
                };
              } else if (et === 3 || et === 4) {
                const pt = ebody[0] & 0x0F;
                const kk = ebody[3] & 0x03;
                const keki = ebody.readUInt32BE(4);
                const cipher = ebody[8];
                const auth = ebody[9];
                const slen = ebody[14] * 4;
                const klen = ebody[15] * 4;
                const numKeys = (kk & 1) + ((kk >>> 1) & 1);
                const wlen = numKeys * klen + 8;
                kmExt = {
                  tag: et,
                  pt,
                  kk,
                  keki,
                  cipher,
                  auth,
                  salt: ebody.subarray(16, 16 + slen),
                  wrap: ebody.subarray(16 + slen, 16 + slen + wlen),
                };
              } else if (et === 5) {
                const decoded = decodeWordSwapped(ebody);
                sidBuf = decoded.length > 0 ? decoded : null;
              }
            }
          }

          if (hsExt) {
            h = mix(h, hsExt.tag);
            h = mix(h, hsExt.ver);
            h = mix(h, hsExt.flags);
            h = mix(h, hsExt.recvDelay);
            h = mix(h, hsExt.sendDelay);
          } else {
            h = mix(h, 0);
          }
          if (kmExt) {
            h = mix(h, kmExt.tag);
            h = mix(h, kmExt.pt);
            h = mix(h, kmExt.kk);
            h = mix(h, kmExt.keki);
            h = mix(h, kmExt.cipher);
            h = mix(h, kmExt.auth);
            h = mix(h, kmExt.salt.length);
            h = foldBytes(h, kmExt.salt);
            h = mix(h, kmExt.wrap.length);
            h = foldBytes(h, kmExt.wrap);
          } else {
            h = mix(h, 0);
          }
          if (sidBuf) {
            h = mix(h, 5);
            h = mix(h, sidBuf.length);
            h = foldBytes(h, sidBuf);
          } else {
            h = mix(h, 0);
          }
        } else {
          return REJECTED;
        }
        hsCount++;
      } else if (ctype === 0x0001) {
        h = mix(h, 11);
      } else if (ctype === 0x0002) {
        h = mix(h, 12);
        const lastSeq = cif.readUInt32BE(0) & SEQ_MASK;
        if (cif.length < 16) {
          h = mix(h, 1);
          h = mix(h, lastSeq);
        } else {
          const rtt = cif.readUInt32BE(4);
          const rttVar = cif.readUInt32BE(8);
          const availBuf = cif.readUInt32BE(12);
          const prr = cif.length >= 20 ? cif.readUInt32BE(16) : null;
          const elc = cif.length >= 24 ? cif.readUInt32BE(20) : null;
          const drr = cif.length >= 28 ? cif.readUInt32BE(24) : null;
          if (typeSpec === 0) {
            h = mix(h, 2);
          } else {
            h = mix(h, 3);
            h = mix(h, typeSpec);
          }
          h = mix(h, lastSeq);
          h = mix(h, rtt);
          h = mix(h, rttVar);
          h = mix(h, availBuf);
          h = foldOptU32(h, prr);
          h = foldOptU32(h, elc);
          h = foldOptU32(h, drr);
        }
        ackCount++;
      } else if (ctype === 0x0003) {
        h = mix(h, 13);
        let npos = 0;
        let ecount = 0;
        while (npos < cif.length) {
          const w0 = cif.readUInt32BE(npos);
          if ((w0 & 0x80000000) !== 0) {
            const w1 = cif.readUInt32BE(npos + 4);
            h = mix(h, w0 & SEQ_MASK);
            h = mix(h, w1 & SEQ_MASK);
            npos += 8;
          } else {
            const s = w0 & SEQ_MASK;
            h = mix(h, s);
            h = mix(h, s);
            npos += 4;
          }
          ecount++;
        }
        h = mix(h, ecount);
        nakCount++;
      } else if (ctype === 0x0004) {
        h = mix(h, 14);
      } else if (ctype === 0x0005) {
        h = mix(h, 15);
      } else if (ctype === 0x0006) {
        h = mix(h, 16);
        h = mix(h, typeSpec);
      } else if (ctype === 0x0007) {
        h = mix(h, 17);
        h = mix(h, typeSpec & MSG_MASK);
        h = mix(h, cif.readUInt32BE(0) & SEQ_MASK);
        h = mix(h, cif.readUInt32BE(4) & SEQ_MASK);
      } else if (ctype === 0x0008) {
        h = mix(h, 18);
        h = mix(h, typeSpec);
      } else if (ctype === 0x7FFF) {
        h = mix(h, 19);
        h = mix(h, subtype);
      } else {
        return REJECTED;
      }
      ctrlCount++;
    }
  }

  const total = dataCount + ctrlCount;
  if (total === 0) return REJECTED;
  h = mix(h, dataCount);
  h = mix(h, hsCount);
  h = mix(h, ackCount);
  h = mix(h, nakCount);
  h = mix(h, ctrlCount);
  h = mix(h, total);
  return h === REJECTED ? (h ^ 1n) : h;
}

const sha256 = createHash('sha256').update(fixture).digest('hex');
const checksum = oracleOneCall(fixture);
console.log(JSON.stringify({
  path: OUT_PATH,
  bytes: fixture.length,
  kib: Number((fixture.length / 1024).toFixed(2)),
  packets: byType.length,
  sha256,
  checksum_hex: '0x' + checksum.toString(16).padStart(16, '0'),
  checksum_dec: checksum.toString(10),
}, null, 2));
