#!/usr/bin/env node
// Deterministic RFC 3549 Linux Netlink multi-message stream generator + independent wire oracle
// for Benchmark 160 (`netlink_wire` v0.1.0 vs `netlink-packet-core` 1.0.0).
//
// Generates `_bench/160-netlink-wire/fixture.bin` (~210 KiB):
//   - 300 Route/Generic Netlink messages (`type >= 16`: 180 RTM_NEWLINK [16B],
//     30 RTM_NEWADDR [8B], 30 RTM_NEWROUTE [12B], 30 RTM_NEWNEIGH [12B],
//     30 Generic Netlink [4B]) carrying 6..12 top-level NLAs each (u8/u16/u32/u64/
//     cstr/ipv4/ipv6/mac, NLA_F_NET_BYTEORDER, and 2-level NLA_F_NESTED containers)
//   -  80 NLMSG_ERROR messages (30 ACKs code=0 + 25 negative errno + 25 extended ACK TLVs)
//   -  60 NLMSG_DONE messages (30 plain code=0 + 30 with extended ACK TLVs)
//   -  60 NLMSG_NOOP (30) / NLMSG_OVERRUN (30) messages
// Total: 500 Netlink messages, ~4,500 NLAs (including nested), ~210 KiB, 100% 4B aligned.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// Protocol constants (RFC 3549 & Linux UAPI)
const NLMSG_NOOP = 1;
const NLMSG_ERROR = 2;
const NLMSG_DONE = 3;
const NLMSG_OVERRUN = 4;

const RTM_NEWLINK = 16;
const RTM_NEWADDR = 20;
const RTM_NEWROUTE = 24;
const RTM_NEWNEIGH = 28;
const GENL_FAMILY_APP = 34;

const NLM_F_REQUEST = 0x0001;
const NLM_F_MULTI = 0x0002;
const NLM_F_ACK = 0x0004;
const NLM_F_ECHO = 0x0008;
const NLM_F_CAPPED = 0x0100;
const NLM_F_ACK_TLVS = 0x0200;

const NLA_F_NESTED = 0x8000;
const NLA_F_NET_BYTEORDER = 0x4000;
const NLA_TYPE_MASK = 0x3fff;

const NLMSGERR_ATTR_MSG = 1;
const NLMSGERR_ATTR_OFFS = 2;
const NLMSGERR_ATTR_COOKIE = 3;

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

// Deterministic PRNG (xorshift32)
class Rng {
  constructor(seed) {
    this.state = seed >>> 0;
  }
  u32() {
    let x = this.state;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this.state = x >>> 0;
    return this.state;
  }
  range(min, maxInclusive) {
    return min + (this.u32() % (maxInclusive - min + 1));
  }
  byte() {
    return this.u32() & 0xff;
  }
}

function align4(n) {
  return (n + 3) & ~3;
}

class Buf {
  constructor() {
    this.chunks = [];
    this.length = 0;
  }
  pushBytes(u8) {
    this.chunks.push(u8);
    this.length += u8.length;
  }
  pushU8(v) {
    const b = Buffer.allocUnsafe(1);
    b[0] = v & 0xff;
    this.pushBytes(b);
  }
  pushU16LE(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v & 0xffff, 0);
    this.pushBytes(b);
  }
  pushU16BE(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(v & 0xffff, 0);
    this.pushBytes(b);
  }
  pushU32LE(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.pushBytes(b);
  }
  pushI32LE(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32LE(v | 0, 0);
    this.pushBytes(b);
  }
  pushU32BE(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.pushBytes(b);
  }
  pushU64LE(hi, lo) {
    const b = Buffer.allocUnsafe(8);
    b.writeUInt32LE(lo >>> 0, 0);
    b.writeUInt32LE(hi >>> 0, 4);
    this.pushBytes(b);
  }
  pushU64BE(hi, lo) {
    const b = Buffer.allocUnsafe(8);
    b.writeUInt32BE(hi >>> 0, 0);
    b.writeUInt32BE(lo >>> 0, 4);
    this.pushBytes(b);
  }
  pushZeros(n) {
    if (n > 0) this.pushBytes(Buffer.alloc(n));
  }
  toBuffer() {
    return Buffer.concat(this.chunks, this.length);
  }
}

function encodeNla(typeRaw, valueBuf) {
  const rawLen = 4 + valueBuf.length;
  const pad = align4(rawLen) - rawLen;
  const out = Buffer.alloc(rawLen + pad);
  out.writeUInt16LE(rawLen, 0);
  out.writeUInt16LE(typeRaw & 0xffff, 2);
  valueBuf.copy(out, 4);
  return out;
}

function nlaU8(kind, v) {
  return encodeNla(kind, Buffer.from([v & 0xff]));
}
function nlaU16(kind, v) {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16LE(v & 0xffff, 0);
  return encodeNla(kind, b);
}
function nlaU16Be(kind, v) {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16BE(v & 0xffff, 0);
  return encodeNla(kind | NLA_F_NET_BYTEORDER, b);
}
function nlaU32(kind, v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(v >>> 0, 0);
  return encodeNla(kind, b);
}
function nlaU32Be(kind, v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(v >>> 0, 0);
  return encodeNla(kind | NLA_F_NET_BYTEORDER, b);
}
function nlaU64(kind, hi, lo) {
  const b = Buffer.allocUnsafe(8);
  b.writeUInt32LE(lo >>> 0, 0);
  b.writeUInt32LE(hi >>> 0, 4);
  return encodeNla(kind, b);
}
function nlaCStr(kind, str) {
  return encodeNla(kind, Buffer.from(str + "\0", "utf8"));
}
function nlaIpv4(kind, rng) {
  return encodeNla(kind, Buffer.from([10, rng.byte(), rng.byte(), rng.range(1, 254)]));
}
function nlaIpv6(kind, rng) {
  const b = Buffer.allocUnsafe(16);
  b[0] = 0x20;
  b[1] = 0x01;
  b[2] = 0x0d;
  b[3] = 0xb8;
  for (let i = 4; i < 16; i++) b[i] = rng.byte();
  return encodeNla(kind, b);
}
function nlaMac(kind, rng) {
  return encodeNla(kind, Buffer.from([0x02, rng.byte(), rng.byte(), rng.byte(), rng.byte(), rng.byte()]));
}
function nlaBytes(kind, len, rng) {
  const b = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) b[i] = rng.byte();
  return encodeNla(kind, b);
}
function nlaNested(kind, childBufs) {
  return encodeNla(kind | NLA_F_NESTED, Buffer.concat(childBufs));
}

function encodeNetlinkMsg(msgType, flags, seq, pid, payloadBuf) {
  const rawLen = 16 + payloadBuf.length;
  const pad = align4(rawLen) - rawLen;
  const out = Buffer.alloc(rawLen + pad);
  out.writeUInt32LE(rawLen >>> 0, 0);
  out.writeUInt16LE(msgType & 0xffff, 4);
  out.writeUInt16LE(flags & 0xffff, 6);
  out.writeUInt32LE(seq >>> 0, 8);
  out.writeUInt32LE(pid >>> 0, 12);
  payloadBuf.copy(out, 16);
  return out;
}

function buildNestedBlock(rng, idx) {
  // 2-level nested container: 3..4 direct children + 1 nested child carrying 2..3 leaves
  const leafCount = rng.range(2, 3);
  const leaves = [];
  for (let k = 0; k < leafCount; k++) {
    const mode = (idx + k) % 4;
    if (mode === 0) leaves.push(nlaU32Be(1 + k, 1024 + (rng.u32() % 60000)));
    else if (mode === 1) leaves.push(nlaU16Be(1 + k, 80 + (rng.u32() % 8000)));
    else if (mode === 2) leaves.push(nlaIpv4(1 + k, rng));
    else leaves.push(nlaCStr(1 + k, `sub${idx}_${k}`));
  }

  const children = [
    nlaCStr(1, (idx % 2 === 0) ? "vxlan" : "wireguard"),
    nlaU32(2, rng.u32()),
    nlaU8(3, rng.byte()),
    nlaNested(4, leaves),
  ];
  if (idx % 3 !== 0) {
    children.push(nlaU64(5, rng.u32(), rng.u32()));
  }
  return nlaNested(18, children);
}

function buildDataMessage(rng, idx, seq, pid) {
  // Distribution across 300 messages:
  //   0..179 (180): RTM_NEWLINK (16B ifinfomsg)
  // 180..209  (30): RTM_NEWADDR (8B ifaddrmsg)
  // 210..239  (30): RTM_NEWROUTE (12B rtmsg)
  // 240..269  (30): RTM_NEWNEIGH (12B ndmsg)
  // 270..299  (30): GENL_FAMILY_APP (4B genlmsghdr)
  let msgType;
  let subHdr;
  if (idx < 180) {
    msgType = RTM_NEWLINK;
    subHdr = Buffer.alloc(16);
    subHdr[0] = 0; // AF_UNSPEC
    subHdr[1] = 0;
    subHdr.writeUInt16LE(1, 2); // ARPHRD_ETHER
    subHdr.writeInt32LE(idx + 1, 4);
    subHdr.writeUInt32LE(0x0001_1043, 8);
    subHdr.writeUInt32LE(0xffffffff, 12);
  } else if (idx < 210) {
    msgType = RTM_NEWADDR;
    subHdr = Buffer.alloc(8);
    subHdr[0] = (idx % 2 === 0) ? 2 : 10; // AF_INET / AF_INET6
    subHdr[1] = (idx % 2 === 0) ? 24 : 64;
    subHdr[2] = 0x80;
    subHdr[3] = 0;
    subHdr.writeUInt32LE((idx % 64) + 1, 4);
  } else if (idx < 240) {
    msgType = RTM_NEWROUTE;
    subHdr = Buffer.alloc(12);
    subHdr[0] = 2; // AF_INET
    subHdr[1] = 24;
    subHdr[2] = 0;
    subHdr[3] = 0;
    subHdr[4] = 254; // RT_TABLE_MAIN
    subHdr[5] = 4;   // RTPROT_STATIC
    subHdr[6] = 0;   // RT_SCOPE_UNIVERSE
    subHdr[7] = 1;   // RTN_UNICAST
    subHdr.writeUInt32LE(rng.u32() & 0xff, 8);
  } else if (idx < 270) {
    msgType = RTM_NEWNEIGH;
    subHdr = Buffer.alloc(12);
    subHdr[0] = (idx % 2 === 0) ? 2 : 10;
    subHdr[1] = 0;
    subHdr.writeUInt16LE(0, 2);
    subHdr.writeInt32LE((idx % 32) + 1, 4);
    subHdr.writeUInt16LE(0x02, 8); // NUD_REACHABLE
    subHdr[10] = 0;
    subHdr[11] = 1;
  } else {
    msgType = GENL_FAMILY_APP;
    subHdr = Buffer.alloc(4);
    subHdr[0] = (idx % 10) + 1;
    subHdr[1] = 2;
    subHdr.writeUInt16LE(0, 2);
  }

  // Build 7..10 top-level NLAs (including 1..2 nested containers -> ~14-15 NLAs per message)
  const nlas = [
    nlaCStr(3, `eth${idx}_vrf${idx % 7}`),
    nlaU32(4, 1500 + (idx % 7500)),
    nlaU8(16, (idx % 7) & 0xff),
    nlaU16(12, 100 + (idx % 4000)),
    nlaU32Be(21, 0x0a000000 | (idx + 1)),
    nlaU64(25, rng.u32(), rng.u32()),
    nlaMac(1, rng),
    (idx % 2 === 0) ? nlaIpv4(2, rng) : nlaIpv6(2, rng),
    buildNestedBlock(rng, idx),
  ];

  // Realistic stats/telemetry blob so total fixture lands right around ~210 KiB
  const blobLen = 400 + (rng.u32() % 180);
  nlas.push(nlaBytes(23, blobLen, rng));

  // Add second smaller nested block on every 4th message to hit ~4,700 NLAs
  if (idx % 4 === 0) {
    nlas.push(
      nlaNested(26, [
        nlaU32(1, rng.u32()),
        nlaU16Be(2, 4789 + (idx % 200)),
        nlaCStr(3, `qdisc-fq-${idx % 16}`),
      ])
    );
  }

  const payload = Buffer.concat([subHdr, ...nlas]);
  return encodeNetlinkMsg(msgType, NLM_F_MULTI, seq, pid, payload);
}

function buildErrorMessage(rng, idx, seq, pid) {
  const errnos = [-2, -13, -17, -22];
  const origHdr = Buffer.alloc(16);
  origHdr.writeUInt32LE(32, 0);
  origHdr.writeUInt16LE(RTM_NEWROUTE, 4);
  origHdr.writeUInt16LE(NLM_F_REQUEST | NLM_F_ACK, 6);
  origHdr.writeUInt32LE(seq >>> 0, 8);
  origHdr.writeUInt32LE(pid >>> 0, 12);

  if (idx < 30) {
    // ACK (code = 0) with 16B original request header
    const p = new Buf();
    p.pushI32LE(0);
    p.pushBytes(origHdr);
    return encodeNetlinkMsg(NLMSG_ERROR, 0, seq, pid, p.toBuffer());
  } else if (idx < 55) {
    // Plain negative errno with 16B original request header
    const code = errnos[idx % errnos.length];
    const p = new Buf();
    p.pushI32LE(code);
    p.pushBytes(origHdr);
    return encodeNetlinkMsg(NLMSG_ERROR, 0, seq, pid, p.toBuffer());
  } else {
    // Negative errno with NLM_F_CAPPED | NLM_F_ACK_TLVS + extended ACK NLAs
    const code = errnos[idx % errnos.length];
    const msgs = [
      "Invalid nexthop gateway attribute",
      "Specified interface does not exist",
      "File exists in routing table",
      "Permission denied for CAP_NET_ADMIN",
    ];
    const ext = Buffer.concat([
      nlaCStr(NLMSGERR_ATTR_MSG, msgs[idx % msgs.length]),
      nlaU32(NLMSGERR_ATTR_OFFS, 20 + (idx % 4) * 8),
      nlaBytes(NLMSGERR_ATTR_COOKIE, 8, rng),
    ]);
    const p = new Buf();
    p.pushI32LE(code);
    p.pushBytes(origHdr);
    p.pushBytes(ext);
    return encodeNetlinkMsg(NLMSG_ERROR, NLM_F_CAPPED | NLM_F_ACK_TLVS, seq, pid, p.toBuffer());
  }
}

function buildDoneMessage(rng, idx, seq, pid) {
  if (idx < 30) {
    const p = new Buf();
    p.pushI32LE(0);
    return encodeNetlinkMsg(NLMSG_DONE, NLM_F_MULTI, seq, pid, p.toBuffer());
  } else {
    const code = (idx % 5 === 0) ? -22 : 0;
    const ext = Buffer.concat([
      nlaCStr(NLMSGERR_ATTR_MSG, code === 0 ? "dump complete" : "dump filtered by strict check"),
      nlaBytes(NLMSGERR_ATTR_COOKIE, 4, rng),
    ]);
    const p = new Buf();
    p.pushI32LE(code);
    p.pushBytes(ext);
    return encodeNetlinkMsg(NLMSG_DONE, NLM_F_MULTI | NLM_F_ACK_TLVS, seq, pid, p.toBuffer());
  }
}

function buildNoopOrOverrun(rng, idx, seq, pid) {
  if (idx < 30) {
    return encodeNetlinkMsg(NLMSG_NOOP, (idx % 2 === 0) ? NLM_F_ECHO : 0, seq, pid, Buffer.alloc(0));
  } else {
    const len = 13 + (idx % 24); // includes unaligned lengths padded to 4B in stream
    const data = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) data[i] = rng.byte();
    return encodeNetlinkMsg(NLMSG_OVERRUN, 0, seq, pid, data);
  }
}

// Assemble deterministic interleaved stream of 500 messages:
// 60 groups × (5 data + 1 DONE) = 360 msgs + 80 ERROR + 60 NOOP/OVERRUN = 500 msgs
function generateFixture() {
  const rng = new Rng(0x5246_4335); // "RFC5" (RFC 3549)
  const parts = [];
  let dataIdx = 0;
  let errIdx = 0;
  let doneIdx = 0;
  let miscIdx = 0;
  let seq = 1000;
  const pid = 4242;

  for (let g = 0; g < 60; g++) {
    for (let d = 0; d < 5; d++) {
      parts.push(buildDataMessage(rng, dataIdx++, seq++, pid));
    }
    parts.push(buildDoneMessage(rng, doneIdx++, seq++, pid));
    parts.push(buildErrorMessage(rng, errIdx++, seq++, pid));
    if (g < 20) {
      parts.push(buildErrorMessage(rng, errIdx++, seq++, pid));
    }
    parts.push(buildNoopOrOverrun(rng, miscIdx++, seq++, pid));
  }

  if (dataIdx !== 300 || errIdx !== 80 || doneIdx !== 60 || miscIdx !== 60) {
    throw new Error(`count mismatch: ${dataIdx}/${errIdx}/${doneIdx}/${miscIdx}`);
  }
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (exact FNV-1a 64-bit contract)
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

function foldNlas(h, buf, depth) {
  if (depth > 8) throw new Error("depth");
  let pos = 0;
  let count = 0;
  while (pos < buf.length) {
    const rem = buf.length - pos;
    if (rem < 4) throw new Error("trunc nla");
    const rawLen = buf.readUInt16LE(pos);
    const typeRaw = buf.readUInt16LE(pos + 2);
    if (rawLen < 4 || rawLen > rem) throw new Error("bad nla len");
    const kind = typeRaw & NLA_TYPE_MASK;
    const isNested = (typeRaw & NLA_F_NESTED) !== 0;
    const isNetBo = (typeRaw & NLA_F_NET_BYTEORDER) !== 0;
    const val = buf.subarray(pos + 4, pos + rawLen);

    h = mix(h, kind);
    h = mix(h, isNested ? 1 : 0);
    h = mix(h, isNetBo ? 1 : 0);
    h = mix(h, val.length);
    count += 1;

    if (isNested) {
      const sub = foldNlas(h, val, depth + 1);
      h = mix(sub.h, sub.count);
      count += sub.count;
    } else {
      h = foldBytes(h, val);
    }

    const step = align4(rawLen);
    pos = step >= rem ? buf.length : pos + step;
  }
  return { h, count };
}

function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let msgCount = 0;
  let totalNlas = 0;
  let dataCount = 0;
  let errCount = 0;
  let doneCount = 0;
  let noopCount = 0;
  let overrunCount = 0;

  while (pos < data.length) {
    const rem = data.length - pos;
    if (rem < 16) return { checksum: REJECTED };
    const len = data.readUInt32LE(pos);
    const mtype = data.readUInt16LE(pos + 4);
    const flags = data.readUInt16LE(pos + 6);
    const seq = data.readUInt32LE(pos + 8);
    const pid = data.readUInt32LE(pos + 12);
    if (len < 16 || len > rem) return { checksum: REJECTED };

    const payload = data.subarray(pos + 16, pos + len);
    h = mix(h, len);
    h = mix(h, mtype);
    h = mix(h, flags);
    h = mix(h, seq);
    h = mix(h, pid);

    if (mtype === NLMSG_NOOP) {
      h = mix(h, 1);
      h = mix(h, payload.length);
      noopCount += 1;
    } else if (mtype === NLMSG_ERROR) {
      if (payload.length < 4) return { checksum: REJECTED };
      const codeU32 = payload.readUInt32LE(0);
      const rest = payload.subarray(4);
      let orig, ext;
      if ((flags & NLM_F_ACK_TLVS) === 0) {
        orig = rest;
        ext = Buffer.alloc(0);
      } else {
        if (rest.length < 16) return { checksum: REJECTED };
        const origLen = (flags & NLM_F_CAPPED) !== 0 ? 16 : rest.readUInt32LE(0);
        if (origLen < 16 || origLen > rest.length) return { checksum: REJECTED };
        const aligned = align4(origLen);
        if (aligned > rest.length) {
          if (origLen === rest.length) {
            orig = rest;
            ext = Buffer.alloc(0);
          } else {
            return { checksum: REJECTED };
          }
        } else {
          orig = rest.subarray(0, origLen);
          ext = rest.subarray(aligned);
        }
      }
      h = mix(h, 2);
      h = mix(h, codeU32);
      h = mix(h, orig.length);
      h = foldBytes(h, orig);
      h = mix(h, ext.length);
      if (ext.length > 0) {
        const res = foldNlas(h, ext, 0);
        h = mix(res.h, res.count);
        totalNlas += res.count;
      }
      errCount += 1;
    } else if (mtype === NLMSG_DONE) {
      if (payload.length !== 0 && payload.length < 4) return { checksum: REJECTED };
      const hasCode = payload.length >= 4 ? 1 : 0;
      const codeU32 = hasCode ? payload.readUInt32LE(0) : 0;
      const ext = hasCode ? payload.subarray(4) : Buffer.alloc(0);
      h = mix(h, 3);
      h = mix(h, hasCode);
      h = mix(h, codeU32);
      h = mix(h, ext.length);
      if (ext.length > 0) {
        const res = foldNlas(h, ext, 0);
        h = mix(res.h, res.count);
        totalNlas += res.count;
      }
      doneCount += 1;
    } else if (mtype === NLMSG_OVERRUN) {
      h = mix(h, 4);
      h = mix(h, payload.length);
      h = foldBytes(h, payload);
      overrunCount += 1;
    } else if (mtype === RTM_NEWLINK) {
      if (payload.length < 16) return { checksum: REJECTED };
      h = mix(h, payload[0]);
      h = mix(h, payload[1]);
      h = mix(h, payload.readUInt16LE(2));
      h = mix(h, payload.readUInt32LE(4));
      h = mix(h, payload.readUInt32LE(8));
      h = mix(h, payload.readUInt32LE(12));
      const res = foldNlas(h, payload.subarray(16), 0);
      h = mix(res.h, res.count);
      totalNlas += res.count;
      dataCount += 1;
    } else if (mtype === RTM_NEWADDR) {
      if (payload.length < 8) return { checksum: REJECTED };
      h = mix(h, payload[0]);
      h = mix(h, payload[1]);
      h = mix(h, payload[2]);
      h = mix(h, payload[3]);
      h = mix(h, payload.readUInt32LE(4));
      const res = foldNlas(h, payload.subarray(8), 0);
      h = mix(res.h, res.count);
      totalNlas += res.count;
      dataCount += 1;
    } else if (mtype === RTM_NEWROUTE) {
      if (payload.length < 12) return { checksum: REJECTED };
      for (let i = 0; i < 8; i++) h = mix(h, payload[i]);
      h = mix(h, payload.readUInt32LE(8));
      const res = foldNlas(h, payload.subarray(12), 0);
      h = mix(res.h, res.count);
      totalNlas += res.count;
      dataCount += 1;
    } else if (mtype === RTM_NEWNEIGH) {
      if (payload.length < 12) return { checksum: REJECTED };
      h = mix(h, payload[0]);
      h = mix(h, payload[1]);
      h = mix(h, payload.readUInt16LE(2));
      h = mix(h, payload.readUInt32LE(4));
      h = mix(h, payload.readUInt16LE(8));
      h = mix(h, payload[10]);
      h = mix(h, payload[11]);
      const res = foldNlas(h, payload.subarray(12), 0);
      h = mix(res.h, res.count);
      totalNlas += res.count;
      dataCount += 1;
    } else if (mtype === GENL_FAMILY_APP) {
      if (payload.length < 4) return { checksum: REJECTED };
      h = mix(h, payload[0]);
      h = mix(h, payload[1]);
      h = mix(h, payload.readUInt16LE(2));
      const res = foldNlas(h, payload.subarray(4), 0);
      h = mix(res.h, res.count);
      totalNlas += res.count;
      dataCount += 1;
    } else {
      return { checksum: REJECTED };
    }

    msgCount += 1;
    const step = align4(len);
    if (step <= rem) {
      pos += step;
    } else if (len === rem) {
      pos = data.length;
    } else {
      return { checksum: REJECTED };
    }
  }

  if (msgCount === 0) return { checksum: REJECTED };
  h = mix(h, msgCount);
  h = mix(h, totalNlas);
  if (h === REJECTED) h = h ^ 1n;
  return { checksum: h, msgCount, totalNlas, dataCount, errCount, doneCount, noopCount, overrunCount };
}

const fixture = generateFixture();
writeFileSync(OUT_PATH, fixture);
const sha = createHash("sha256").update(fixture).digest("hex");
const res = oracleOneCall(fixture);
console.log(
  `wrote ${OUT_PATH}: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB), sha256=${sha}`
);
console.log(
  `msgs=${res.msgCount} (data=${res.dataCount}, error=${res.errCount}, done=${res.doneCount}, noop=${res.noopCount}, overrun=${res.overrunCount}), nlas=${res.totalNlas}`
);
console.log(`oracle checksum: 0x${res.checksum.toString(16).padStart(16, "0")} (${res.checksum.toString(10)})`);
