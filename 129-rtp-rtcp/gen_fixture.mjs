#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 129-rtp-rtcp.
// Generates fixture.bin (~195 KiB): 1,200 u16_be length-prefixed WebRTC packets
// (900 RTP + 300 RTCP compound), demuxed cleanly via RFC 5761.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic xorshift32 PRNG
let rngState = 0x129a_5f3d;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}
function nextRange(n) {
  return nextU32() % n;
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = (1n << 64n) - 1n;

function mix(h, v) {
  return ((h ^ BigInt.asUintN(64, BigInt(v))) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function u16be(v) {
  return [(v >>> 8) & 0xff, v & 0xff];
}
function u24be(v) {
  return [(v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}
function u32be(v) {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}
function u64be(v) {
  const hi = Number((v >> 32n) & 0xffffffffn);
  const lo = Number(v & 0xffffffffn);
  return [...u32be(hi), ...u32be(lo)];
}
function asciiBytes(s) {
  return Array.from(Buffer.from(s, 'ascii'));
}

const MIDS = ['audio0', 'video0', 'screen1', 'cam-hd', 'main-a'];
const CNAMES = [
  'alice@sfu-01.rtc.net',
  'bob@edge-sa.rtc.net',
  'carol@media-eu.rtc.net',
  'dave@gw-us.rtc.net',
];
const TOOLS = ['blood-rtc/0.1', 'webrtc-rs/0.17', 'gst-rtp/1.24'];
const BYE_REASONS = ['SessionEnded', 'StreamClosed', 'IceRestart', 'TrackMuted'];

const SSRCS = [0x11223344, 0x22334455, 0x33445566, 0x44556677, 0x55667788, 0x66778899];

function buildRtpPacket(idx) {
  const kind = idx % 3; // 0=Opus(PT=111), 1=VP8(PT=96), 2=H264(PT=102)
  const pt = kind === 0 ? 111 : kind === 1 ? 96 : 102;
  const marker = kind === 0 ? (idx % 5 === 0) : (idx % 4 === 0);
  const seq = (1000 + idx) & 0xffff;
  const ts = ((0x10000000 + idx * (kind === 0 ? 960 : 3000)) >>> 0);
  const ssrc = SSRCS[kind];
  const csrcCount = idx % 5; // 0..4 CSRCs
  const csrcs = [];
  for (let i = 0; i < csrcCount; i++) {
    csrcs.push((0xa0000000 + ((idx * 17 + i * 31) & 0xffff)) >>> 0);
  }

  const useTwoByte = idx % 3 === 2;
  const hasExt = true;
  const appBits = idx & 0x0f;
  const extProfile = useTwoByte ? (0x1000 | appBits) : 0xbede;

  const voice = (idx & 1) === 0;
  const level = 10 + (idx % 90);
  const absSendTime = ((idx * 4129 + 0x12345) & 0xffffff) >>> 0;
  const twccSeq = (5000 + idx) & 0xffff;
  const midStr = MIDS[idx % MIDS.length];

  const extBody = [];
  if (!useTwoByte) {
    // One-Byte (0xBEDE): ID 1 (AudioLevel), ID 2 (AbsSendTime), ID 3 (TWCC), optional ID 5 (Mid)
    extBody.push((1 << 4) | 0, (voice ? 0x80 : 0) | level);
    extBody.push((2 << 4) | 2, ...u24be(absSendTime));
    extBody.push((3 << 4) | 1, ...u16be(twccSeq));
    if (idx % 2 === 0) {
      const mb = asciiBytes(midStr);
      extBody.push((5 << 4) | (mb.length - 1), ...mb);
    }
    // Insert an occasional 0x00 inter-element padding byte on every 5th packet
    if (idx % 5 === 0) {
      extBody.push(0x00);
    }
  } else {
    // Two-Byte (0x1000..0x100F): ID 1, ID 2, ID 3, ID 5, plus ID 17 (>14!)
    extBody.push(1, 1, (voice ? 0x80 : 0) | level);
    extBody.push(2, 3, ...u24be(absSendTime));
    extBody.push(3, 2, ...u16be(twccSeq));
    const mb = asciiBytes(midStr);
    extBody.push(5, mb.length, ...mb);
    extBody.push(17, 2, (idx >>> 8) & 0xff, idx & 0xff);
  }
  while (extBody.length % 4 !== 0) {
    extBody.push(0x00);
  }

  const payloadLen =
    kind === 0
      ? 64 + nextRange(48) // Opus 64..111 bytes
      : kind === 1
        ? 110 + nextRange(80) // VP8 110..189 bytes
        : 120 + nextRange(92); // H.264 120..211 bytes
  const payload = [];
  for (let i = 0; i < payloadLen; i++) {
    payload.push(nextU32() & 0xff);
  }

  const hasPad = idx % 3 === 1;
  const padLen = hasPad ? 2 + (idx % 7) : 0; // 2..8 bytes

  const b0 = (2 << 6) | (hasPad ? 0x20 : 0) | (hasExt ? 0x10 : 0) | csrcCount;
  const b1 = (marker ? 0x80 : 0) | pt;
  const out = [
    b0,
    b1,
    ...u16be(seq),
    ...u32be(ts),
    ...u32be(ssrc),
  ];
  for (const c of csrcs) out.push(...u32be(c));
  if (hasExt) {
    out.push(...u16be(extProfile), ...u16be(extBody.length / 4), ...extBody);
  }
  out.push(...payload);
  if (hasPad) {
    for (let i = 0; i < padLen - 1; i++) out.push(0x00);
    out.push(padLen);
  }
  return Uint8Array.from(out);
}

function buildReportBlock(seed) {
  const ssrc = SSRCS[seed % SSRCS.length];
  const frac = (seed * 13) & 0xff;
  const lost = (seed * 37) & 0x00ffffff;
  const lastSeq = ((1 << 16) + seed * 7) >>> 0;
  const jitter = (120 + (seed * 29) % 2000) >>> 0;
  const lsr = (0x88000000 + seed * 101) >>> 0;
  const dlsr = (65536 + (seed * 503) % 131072) >>> 0;
  return [
    ...u32be(ssrc),
    frac,
    ...u24be(lost),
    ...u32be(lastSeq),
    ...u32be(jitter),
    ...u32be(lsr),
    ...u32be(dlsr),
  ];
}

function finishRtcp(pt, count, body, padLen = 0) {
  const arr = [
    (2 << 6) | (padLen > 0 ? 0x20 : 0) | (count & 0x1f),
    pt,
    0,
    0,
    ...body,
  ];
  if (padLen > 0) {
    for (let i = 0; i < padLen - 1; i++) arr.push(0x00);
    arr.push(padLen);
  }
  if (arr.length % 4 !== 0) {
    throw new Error(`unaligned RTCP packet pt=${pt} len=${arr.length}`);
  }
  const words = arr.length / 4 - 1;
  arr[2] = (words >>> 8) & 0xff;
  arr[3] = words & 0xff;
  return arr;
}

function buildSr(idx) {
  const rc = 1 + (idx % 2); // 1 or 2 report blocks
  const ssrc = SSRCS[idx % SSRCS.length];
  const ntp = (0xe6a10000n + BigInt(idx)) << 32n | BigInt((idx * 0x9e3779b9) >>> 0);
  const rtpTs = (0x20000000 + idx * 48000) >>> 0;
  const pktCnt = (1000 + idx * 50) >>> 0;
  const octCnt = (pktCnt * 140) >>> 0;
  const body = [...u32be(ssrc), ...u64be(ntp), ...u32be(rtpTs), ...u32be(pktCnt), ...u32be(octCnt)];
  for (let i = 0; i < rc; i++) {
    body.push(...buildReportBlock(idx * 3 + i + 1));
  }
  return finishRtcp(200, rc, body, 0);
}

function buildRr(idx) {
  const rc = 1 + (idx % 2);
  const ssrc = SSRCS[(idx + 2) % SSRCS.length];
  const body = [...u32be(ssrc)];
  for (let i = 0; i < rc; i++) {
    body.push(...buildReportBlock(idx * 5 + i + 2));
  }
  return finishRtcp(201, rc, body, 0);
}

function buildSdes(idx) {
  const chunkCount = 1 + (idx % 2);
  const body = [];
  for (let c = 0; c < chunkCount; c++) {
    const chunk = [...u32be(SSRCS[(idx + c) % SSRCS.length])];
    const cname = asciiBytes(CNAMES[(idx + c) % CNAMES.length]);
    chunk.push(1, cname.length, ...cname);
    if (c === 0) {
      const tool = asciiBytes(TOOLS[idx % TOOLS.length]);
      chunk.push(6, tool.length, ...tool);
    }
    chunk.push(0); // END
    while (chunk.length % 4 !== 0) chunk.push(0);
    body.push(...chunk);
  }
  return finishRtcp(202, chunkCount, body, 0);
}

function buildNack(idx) {
  const sender = SSRCS[3];
  const media = SSRCS[idx % 3];
  const pairCount = 1 + (idx % 3); // 1..3 NACK pairs
  const body = [...u32be(sender), ...u32be(media)];
  let base = (4000 + idx * 37) & 0xffff;
  for (let i = 0; i < pairCount; i++) {
    const blp = ((0x0005 << (i * 2)) ^ (idx & 0xff)) & 0xffff;
    body.push(...u16be(base), ...u16be(blp));
    base = (base + 23) & 0xffff;
  }
  return finishRtcp(205, 1, body, 0);
}

function buildRemb(idx) {
  const sender = SSRCS[4];
  const ssrcCount = 1 + (idx % 3);
  const exp = 4 + (idx % 10); // 4..13
  const mantissa = (0x18000 + (idx * 7919) % 0x20000) & 0x3ffff;
  const body = [
    ...u32be(sender),
    ...u32be(0),
    0x52, 0x45, 0x4d, 0x42, // "REMB"
    ssrcCount,
    ((exp << 2) | ((mantissa >>> 16) & 0x03)) & 0xff,
    (mantissa >>> 8) & 0xff,
    mantissa & 0xff,
  ];
  for (let i = 0; i < ssrcCount; i++) {
    body.push(...u32be(SSRCS[(idx + i) % SSRCS.length]));
  }
  return finishRtcp(206, 15, body, 0);
}

function buildPli(idx) {
  const sender = SSRCS[5];
  const media = SSRCS[idx % 3];
  return finishRtcp(206, 1, [...u32be(sender), ...u32be(media)], 0);
}

function buildFir(idx) {
  const sender = SSRCS[5];
  const entryCount = 1 + (idx % 2);
  const body = [...u32be(sender), ...u32be(0)];
  for (let i = 0; i < entryCount; i++) {
    body.push(...u32be(SSRCS[(idx + i) % 3]), (idx + i) & 0xff, 0, 0, 0);
  }
  return finishRtcp(206, 4, body, 0);
}

function buildBye(idx) {
  const srcCount = 1 + (idx % 2);
  const body = [];
  for (let i = 0; i < srcCount; i++) {
    body.push(...u32be(SSRCS[(idx + i) % SSRCS.length]));
  }
  const hasReason = idx % 2 === 0;
  if (hasReason) {
    const r = asciiBytes(BYE_REASONS[idx % BYE_REASONS.length]);
    body.push(r.length, ...r);
    while (body.length % 4 !== 0) body.push(0x00);
  }
  // Optional 4-byte RTCP padding on final packet of compound (1/3 of BYE packets)
  const padLen = idx % 3 === 0 ? 4 : 0;
  return finishRtcp(203, srcCount, body, padLen);
}

function buildRtcpCompound(idx) {
  const kind = idx % 3;
  let bytes;
  if (kind === 0) {
    // SR + SDES
    bytes = [...buildSr(idx), ...buildSdes(idx)];
  } else if (kind === 1) {
    // RR + NACK + REMB
    bytes = [...buildRr(idx), ...buildNack(idx), ...buildRemb(idx)];
  } else {
    // PLI + FIR + BYE
    bytes = [...buildPli(idx), ...buildFir(idx), ...buildBye(idx)];
  }
  return Uint8Array.from(bytes);
}

// Generate 1,200 packets: interleaved 3 RTP + 1 RTCP compound (300 groups -> 900 RTP + 300 RTCP)
const frames = [];
let rtpIdx = 0;
let rtcpIdx = 0;
let rtpWireBytes = 0;
let rtcpWireBytes = 0;
for (let g = 0; g < 300; g++) {
  for (let r = 0; r < 3; r++) {
    const pkt = buildRtpPacket(rtpIdx++);
    rtpWireBytes += pkt.length;
    frames.push(pkt);
  }
  const comp = buildRtcpCompound(rtcpIdx++);
  rtcpWireBytes += comp.length;
  frames.push(comp);
}

const totalBytes = frames.reduce((acc, f) => acc + 2 + f.length, 0);
const out = Buffer.alloc(totalBytes);
let wpos = 0;
for (const f of frames) {
  out.writeUInt16BE(f.length, wpos);
  wpos += 2;
  Buffer.from(f).copy(out, wpos);
  wpos += f.length;
}
writeFileSync(OUT_PATH, out);

// Independent JS Wire Oracle (exact contract shared by Blood & Rust kernels)
function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let rtpCount = 0;
  let rtcpCount = 0;

  while (pos < data.length) {
    if (data.length - pos < 2) throw new Error('truncated frame len');
    const flen = data.readUInt16BE(pos);
    pos += 2;
    if (flen < 2 || data.length - pos < flen) throw new Error('truncated frame');
    const pkt = data.subarray(pos, pos + flen);
    pos += flen;

    const ver = pkt[0] >>> 6;
    if (ver !== 2) throw new Error('bad version');
    const b1 = pkt[1];
    const isRtcp = b1 >= 192 && b1 <= 223;

    if (!isRtcp) {
      // RTP
      if (pkt.length < 12) throw new Error('short rtp');
      const padBit = (pkt[0] & 0x20) !== 0;
      const extBit = (pkt[0] & 0x10) !== 0;
      const cc = pkt[0] & 0x0f;
      const marker = (b1 & 0x80) !== 0 ? 1 : 0;
      const pt = b1 & 0x7f;
      const seq = pkt.readUInt16BE(2);
      const ts = pkt.readUInt32BE(4);
      const ssrc = pkt.readUInt32BE(8);
      let off = 12 + cc * 4;
      if (off > pkt.length) throw new Error('short csrc');

      let extProfile = 0;
      let extStart = 0;
      let extEnd = 0;
      if (extBit) {
        if (off + 4 > pkt.length) throw new Error('short ext hdr');
        extProfile = pkt.readUInt16BE(off);
        const extBytes = pkt.readUInt16BE(off + 2) * 4;
        extStart = off + 4;
        extEnd = extStart + extBytes;
        if (extEnd > pkt.length) throw new Error('short ext body');
        off = extEnd;
      }

      let padLen = 0;
      if (padBit) {
        padLen = pkt[pkt.length - 1];
        if (padLen === 0 || off + padLen > pkt.length) throw new Error('bad rtp pad');
      }
      const payload = pkt.subarray(off, pkt.length - padLen);

      h = mix(h, 0x52545001n);
      h = mix(h, ver);
      h = mix(h, padLen);
      h = mix(h, marker);
      h = mix(h, pt);
      h = mix(h, seq);
      h = mix(h, ts);
      h = mix(h, ssrc);
      h = mix(h, cc);
      for (let i = 0; i < cc; i++) {
        h = mix(h, pkt.readUInt32BE(12 + i * 4));
      }
      if (extBit) {
        h = mix(h, extProfile);
        let ep = extStart;
        let extCount = 0;
        if (extProfile === 0xbede) {
          while (ep < extEnd) {
            const eb = pkt[ep];
            if (eb === 0) {
              ep++;
              continue;
            }
            const id = eb >>> 4;
            if (id === 15 || id === 0) break;
            const elen = (eb & 0x0f) + 1;
            const ed = pkt.subarray(ep + 1, ep + 1 + elen);
            ep += 1 + elen;
            h = foldExt(h, id, ed);
            extCount++;
          }
        } else if ((extProfile & 0xfff0) === 0x1000) {
          while (ep < extEnd) {
            const id = pkt[ep];
            if (id === 0) {
              ep++;
              continue;
            }
            const elen = pkt[ep + 1];
            const ed = pkt.subarray(ep + 2, ep + 2 + elen);
            ep += 2 + elen;
            h = foldExt(h, id, ed);
            extCount++;
          }
        } else {
          throw new Error(`unexpected ext profile 0x${extProfile.toString(16)}`);
        }
        h = mix(h, extCount);
      }
      h = mix(h, payload.length);
      if (payload.length > 0) {
        h = mix(h, payload[0]);
        h = mix(h, payload[payload.length >>> 1]);
        h = mix(h, payload[payload.length - 1]);
      }
      rtpCount++;
    } else {
      // RTCP Compound
      h = mix(h, 0x52544350n);
      let cp = 0;
      let subCount = 0;
      while (cp < pkt.length) {
        const subLen = (pkt.readUInt16BE(cp + 2) + 1) * 4;
        const sub = pkt.subarray(cp, cp + subLen);
        cp += subLen;
        const pbit = (sub[0] & 0x20) !== 0;
        const padLen = pbit ? sub[sub.length - 1] : 0;
        const cnt = sub[0] & 0x1f;
        const spt = sub[1];
        const contentLen = sub.length - padLen;

        if (spt === 200) {
          // SR
          h = mix(h, 200);
          h = mix(h, sub.readUInt32BE(4));
          h = mix(h, sub.readBigUInt64BE(8));
          h = mix(h, sub.readUInt32BE(16));
          h = mix(h, sub.readUInt32BE(20));
          h = mix(h, sub.readUInt32BE(24));
          h = mix(h, cnt);
          for (let i = 0; i < cnt; i++) {
            h = foldReportBlock(h, sub, 28 + i * 24);
          }
        } else if (spt === 201) {
          // RR
          h = mix(h, 201);
          h = mix(h, sub.readUInt32BE(4));
          h = mix(h, cnt);
          for (let i = 0; i < cnt; i++) {
            h = foldReportBlock(h, sub, 8 + i * 24);
          }
        } else if (spt === 202) {
          // SDES
          h = mix(h, 202);
          h = mix(h, cnt);
          let sp = 4;
          for (let c = 0; c < cnt; c++) {
            const cStart = sp;
            h = mix(h, sub.readUInt32BE(sp));
            sp += 4;
            let ic = 0;
            while (sp < contentLen) {
              const itype = sub[sp];
              if (itype === 0) {
                sp++;
                break;
              }
              const ilen = sub[sp + 1];
              const ival = sub.subarray(sp + 2, sp + 2 + ilen);
              sp += 2 + ilen;
              h = mix(h, itype);
              h = mix(h, ilen);
              h = foldBytes(h, ival);
              ic++;
            }
            while ((sp - cStart) % 4 !== 0) sp++;
            h = mix(h, ic);
          }
        } else if (spt === 203) {
          // BYE
          h = mix(h, 203);
          h = mix(h, cnt);
          for (let i = 0; i < cnt; i++) {
            h = mix(h, sub.readUInt32BE(4 + i * 4));
          }
          h = mix(h, padLen);
          const roff = 4 + cnt * 4;
          if (roff < contentLen) {
            const rlen = sub[roff];
            const r = sub.subarray(roff + 1, roff + 1 + rlen);
            h = mix(h, 1);
            h = mix(h, r.length);
            h = foldBytes(h, r);
          } else {
            h = mix(h, 0);
          }
        } else if (spt === 205 && cnt === 1) {
          // Generic NACK
          h = mix(h, 205);
          h = mix(h, 1);
          h = mix(h, sub.readUInt32BE(4));
          h = mix(h, sub.readUInt32BE(8));
          let nackCnt = 0;
          for (let off = 12; off + 4 <= contentLen; off += 4) {
            const pid = sub.readUInt16BE(off);
            const blp = sub.readUInt16BE(off + 2);
            h = mix(h, pid);
            nackCnt++;
            for (let bit = 0; bit < 16; bit++) {
              if ((blp & (1 << bit)) !== 0) {
                h = mix(h, (pid + bit + 1) & 0xffff);
                nackCnt++;
              }
            }
          }
          h = mix(h, nackCnt);
        } else if (spt === 206 && cnt === 1) {
          // PLI
          h = mix(h, 206);
          h = mix(h, 1);
          h = mix(h, sub.readUInt32BE(4));
          h = mix(h, sub.readUInt32BE(8));
        } else if (spt === 206 && cnt === 4) {
          // FIR
          h = mix(h, 206);
          h = mix(h, 4);
          h = mix(h, sub.readUInt32BE(4));
          h = mix(h, sub.readUInt32BE(8));
          let fcnt = 0;
          for (let off = 12; off + 8 <= contentLen; off += 8) {
            h = mix(h, sub.readUInt32BE(off));
            h = mix(h, sub[off + 4]);
            fcnt++;
          }
          h = mix(h, fcnt);
        } else if (spt === 206 && cnt === 15) {
          // REMB
          h = mix(h, 206);
          h = mix(h, 15);
          h = mix(h, sub.readUInt32BE(4));
          const sc = sub[16];
          const b17 = sub[17];
          const exp = BigInt(b17 >>> 2);
          const mant = BigInt(((b17 & 0x03) << 16) | (sub[18] << 8) | sub[19]);
          const bitrate = mant << exp;
          h = mix(h, bitrate);
          h = mix(h, sc);
          for (let i = 0; i < sc; i++) {
            h = mix(h, sub.readUInt32BE(20 + i * 4));
          }
        } else {
          throw new Error(`unexpected rtcp pt=${spt} fmt=${cnt}`);
        }
        subCount++;
      }
      h = mix(h, subCount);
      rtcpCount++;
    }
  }

  h = mix(h, rtpCount);
  h = mix(h, rtcpCount);
  return mix(h, rtpCount + rtcpCount);
}

function foldExt(h, id, ed) {
  h = mix(h, id);
  h = mix(h, ed.length);
  h = foldBytes(h, ed);
  if (id === 1 && ed.length === 1) {
    h = mix(h, (ed[0] & 0x80) !== 0 ? 1 : 0);
    h = mix(h, ed[0] & 0x7f);
  } else if (id === 2 && ed.length === 3) {
    h = mix(h, (ed[0] << 16) | (ed[1] << 8) | ed[2]);
  } else if (id === 3 && ed.length === 2) {
    h = mix(h, (ed[0] << 8) | ed[1]);
  } else if (id === 5) {
    h = mix(h, ed.length);
  }
  return h;
}

function foldReportBlock(h, buf, at) {
  h = mix(h, buf.readUInt32BE(at));
  h = mix(h, buf[at + 4]);
  h = mix(h, (buf[at + 5] << 16) | (buf[at + 6] << 8) | buf[at + 7]);
  h = mix(h, buf.readUInt32BE(at + 8));
  h = mix(h, buf.readUInt32BE(at + 12));
  h = mix(h, buf.readUInt32BE(at + 16));
  h = mix(h, buf.readUInt32BE(at + 20));
  return h;
}

const sha = createHash('sha256').update(out).digest('hex');
const cs = oracleOneCall(out);
console.log(
  JSON.stringify(
    {
      path: OUT_PATH,
      bytes: out.length,
      sha256: sha,
      frames: frames.length,
      rtpPackets: rtpIdx,
      rtcpCompounds: rtcpIdx,
      rtpWireBytes,
      rtcpWireBytes,
      checksumHex: '0x' + cs.toString(16).padStart(16, '0'),
      checksumDec: cs.toString(10),
    },
    null,
    2,
  ),
);
