#!/usr/bin/env node
// Deterministic generator for _bench/108-pcap-ether/fixture.bin.
// Emits 2,000 realistic Ethernet II frames (~220 KiB) framed as u32-LE length-prefixed records:
//   - 600 IPv4 + TCP (with MSS/SACK-Permitted/Timestamp/NOP/WScale options)
//   - 450 IPv4 + UDP (DNS/QUIC-like payloads)
//   - 150 IPv4 + ICMPv4 (Echo Request/Reply)
//   - 350 802.1Q VLAN + IPv6 + TCP (with TCP options)
//   - 250 802.1Q VLAN + IPv6 + UDP
//   - 120 IPv6 + HopByHop + Routing extension headers + ICMPv6 (Echo Request/Reply)
//   -  40 802.1ad QinQ (double VLAN 0x88A8 + 0x8100) + IPv4 + TCP
//   -  40 ARP (Ethernet+IPv4 Request/Reply)
// Every IPv4/TCP/UDP/ICMPv4/ICMPv6 packet has mathematically valid lengths and RFC 1071 checksums.
// Also computes and prints the independent oracle FNV-1a 64-bit checksum for bit-exact parity.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG (no Math.random(), no wall clock)
let rngState = 0x1080_cafe >>> 0;
function nextU32() {
  rngState = (rngState + 0x6d2b79f5) >>> 0;
  let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (t ^ (t >>> 14)) >>> 0;
}
function nextU8() {
  return nextU32() & 0xff;
}
function nextU16() {
  return nextU32() & 0xffff;
}
function nextRange(min, maxIncl) {
  return min + (nextU32() % (maxIncl - min + 1));
}
function randBytes(len) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = nextU8();
  return out;
}

// --- RFC 1071 Internet Checksum helpers ---

function sum16Words(buf, acc = 0) {
  let s = acc;
  let i = 0;
  for (; i + 1 < buf.length; i += 2) {
    s += (buf[i] << 8) | buf[i + 1];
  }
  if (i < buf.length) {
    s += buf[i] << 8;
  }
  return s;
}

function finishOnesComplement(sum) {
  let s = sum;
  while (s > 0xffff) {
    s = (s & 0xffff) + (s >>> 16);
  }
  return (~s) & 0xffff;
}

function finishOnesComplementNonZero(sum) {
  const c = finishOnesComplement(sum);
  return c === 0 ? 0xffff : c;
}

function ipv4PseudoSum(src, dst, proto, len) {
  let s = 0;
  s += (src[0] << 8) | src[1];
  s += (src[2] << 8) | src[3];
  s += (dst[0] << 8) | dst[1];
  s += (dst[2] << 8) | dst[3];
  s += proto & 0xff;
  s += len & 0xffff;
  return s;
}

function ipv6PseudoSum(src, dst, nextHdr, len) {
  let s = sum16Words(src, 0);
  s = sum16Words(dst, s);
  s += (len >>> 16) & 0xffff;
  s += len & 0xffff;
  s += nextHdr & 0xff;
  return s;
}

function writeU16BE(buf, off, v) {
  buf[off] = (v >>> 8) & 0xff;
  buf[off + 1] = v & 0xff;
}
function writeU32BE(buf, off, v) {
  buf[off] = (v >>> 24) & 0xff;
  buf[off + 1] = (v >>> 16) & 0xff;
  buf[off + 2] = (v >>> 8) & 0xff;
  buf[off + 3] = v & 0xff;
}

function concatBytes(...parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// --- Layer builders ---

function makeEth(dst, src, ethertype) {
  const b = new Uint8Array(14);
  b.set(dst, 0);
  b.set(src, 6);
  writeU16BE(b, 12, ethertype);
  return b;
}

function makeVlan(pcp, dei, vid, innerEthertype) {
  const b = new Uint8Array(4);
  const tci = ((pcp & 7) << 13) | (dei ? 0x1000 : 0) | (vid & 0x0fff);
  writeU16BE(b, 0, tci);
  writeU16BE(b, 2, innerEthertype);
  return b;
}

function makeIpv4(src, dst, ttl, proto, upperPayload) {
  const totalLen = 20 + upperPayload.length;
  const hdr = new Uint8Array(20);
  hdr[0] = 0x45; // v4, IHL=5
  hdr[1] = 0x00;
  writeU16BE(hdr, 2, totalLen);
  writeU16BE(hdr, 4, nextU16());
  writeU16BE(hdr, 6, 0x4000); // DF=1
  hdr[8] = ttl;
  hdr[9] = proto;
  writeU16BE(hdr, 10, 0);
  hdr.set(src, 12);
  hdr.set(dst, 16);
  writeU16BE(hdr, 10, finishOnesComplement(sum16Words(hdr)));
  return concatBytes(hdr, upperPayload);
}

function makeIpv6(src, dst, hopLimit, firstNextHeader, body) {
  const hdr = new Uint8Array(40);
  const tc = nextU8();
  const fl = nextU32() & 0x000fffff;
  const v = ((6 << 28) | (tc << 20) | fl) >>> 0;
  writeU32BE(hdr, 0, v);
  writeU16BE(hdr, 4, body.length);
  hdr[6] = firstNextHeader;
  hdr[7] = hopLimit;
  hdr.set(src, 8);
  hdr.set(dst, 24);
  return concatBytes(hdr, body);
}

function makeTcp(isV6, srcIp, dstIp, sport, dport, seq, ack, flags, withOpts, payload) {
  // Options (12 bytes when withOpts): NOP, NOP, Timestamp(10) OR MSS(4) + SACK-Perm(2) + NOP + WScale(3) + NOP + NOP (12B)
  let opts = new Uint8Array(0);
  if (withOpts) {
    if ((seq & 1) === 0) {
      // 20 bytes of options: MSS(4) + SACK-Perm(2) + Timestamp(10) + NOP(1) + WScale(3)
      opts = new Uint8Array(20);
      opts[0] = 2; opts[1] = 4; writeU16BE(opts, 2, 1460);
      opts[4] = 4; opts[5] = 2;
      opts[6] = 8; opts[7] = 10; writeU32BE(opts, 8, seq >>> 0); writeU32BE(opts, 12, ack >>> 0);
      opts[16] = 1;
      opts[17] = 3; opts[18] = 3; opts[19] = 7;
    } else {
      // 12 bytes of options: NOP + NOP + Timestamp(10)
      opts = new Uint8Array(12);
      opts[0] = 1; opts[1] = 1;
      opts[2] = 8; opts[3] = 10; writeU32BE(opts, 4, seq >>> 0); writeU32BE(opts, 8, ack >>> 0);
    }
  }
  const hdrLen = 20 + opts.length;
  const seg = new Uint8Array(hdrLen + payload.length);
  writeU16BE(seg, 0, sport);
  writeU16BE(seg, 2, dport);
  writeU32BE(seg, 4, seq);
  writeU32BE(seg, 8, ack);
  const offFlags = ((hdrLen / 4) << 12) | (flags & 0x01ff);
  writeU16BE(seg, 12, offFlags);
  writeU16BE(seg, 14, 65535);
  writeU16BE(seg, 16, 0);
  writeU16BE(seg, 18, 0);
  seg.set(opts, 20);
  seg.set(payload, hdrLen);
  const pseudo = isV6
    ? ipv6PseudoSum(srcIp, dstIp, 6, seg.length)
    : ipv4PseudoSum(srcIp, dstIp, 6, seg.length);
  writeU16BE(seg, 16, finishOnesComplement(sum16Words(seg, pseudo)));
  return seg;
}

function makeUdp(isV6, srcIp, dstIp, sport, dport, payload) {
  const len = 8 + payload.length;
  const dgram = new Uint8Array(len);
  writeU16BE(dgram, 0, sport);
  writeU16BE(dgram, 2, dport);
  writeU16BE(dgram, 4, len);
  writeU16BE(dgram, 6, 0);
  dgram.set(payload, 8);
  const pseudo = isV6
    ? ipv6PseudoSum(srcIp, dstIp, 17, len)
    : ipv4PseudoSum(srcIp, dstIp, 17, len);
  writeU16BE(dgram, 6, finishOnesComplementNonZero(sum16Words(dgram, pseudo)));
  return dgram;
}

function makeIcmpv4(type, code, id, seq, payload) {
  const pkt = new Uint8Array(8 + payload.length);
  pkt[0] = type;
  pkt[1] = code;
  writeU16BE(pkt, 2, 0);
  writeU16BE(pkt, 4, id);
  writeU16BE(pkt, 6, seq);
  pkt.set(payload, 8);
  writeU16BE(pkt, 2, finishOnesComplement(sum16Words(pkt)));
  return pkt;
}

function makeIcmpv6(srcIp, dstIp, type, code, id, seq, payload) {
  const pkt = new Uint8Array(8 + payload.length);
  pkt[0] = type;
  pkt[1] = code;
  writeU16BE(pkt, 2, 0);
  writeU16BE(pkt, 4, id);
  writeU16BE(pkt, 6, seq);
  pkt.set(payload, 8);
  const pseudo = ipv6PseudoSum(srcIp, dstIp, 58, pkt.length);
  writeU16BE(pkt, 2, finishOnesComplement(sum16Words(pkt, pseudo)));
  return pkt;
}

function makeArp(oper, sha, spa, tha, tpa) {
  const pkt = new Uint8Array(28);
  writeU16BE(pkt, 0, 1);      // Ethernet
  writeU16BE(pkt, 2, 0x0800); // IPv4
  pkt[4] = 6;
  pkt[5] = 4;
  writeU16BE(pkt, 6, oper);
  pkt.set(sha, 8);
  pkt.set(spa, 14);
  pkt.set(tha, 18);
  pkt.set(tpa, 24);
  return pkt;
}

function randMac() {
  const m = randBytes(6);
  m[0] = (m[0] & 0xfe) | 0x02; // locally administered unicast
  return m;
}
function randIpv4() {
  return new Uint8Array([10, nextU8(), nextU8(), 1 + (nextU8() % 253)]);
}
function randIpv6() {
  const a = randBytes(16);
  a[0] = 0x20; a[1] = 0x01; a[2] = 0x0d; a[3] = 0xb8;
  return a;
}

// --- Generate 2,000 mixed frames (~220 KiB) ---

const frames = [];
const TOTAL_FRAMES = 2000;

for (let i = 0; i < TOTAL_FRAMES; i++) {
  const bucket = i % 100;
  const srcMac = randMac();
  const dstMac = randMac();

  if (bucket < 30) {
    // 600 frames: IPv4 + TCP (with options)
    const srcIp = randIpv4();
    const dstIp = randIpv4();
    const sport = nextRange(1024, 65000);
    const dport = [80, 443, 8443, 22, 5432, 6379][i % 6];
    const flags = [0x0018, 0x0010, 0x0002, 0x0012, 0x0011][i % 5];
    const pay = randBytes(nextRange(24, 88));
    const tcp = makeTcp(false, srcIp, dstIp, sport, dport, nextU32(), nextU32(), flags, true, pay);
    const ip = makeIpv4(srcIp, dstIp, nextRange(32, 128), 6, tcp);
    frames.push(concatBytes(makeEth(dstMac, srcMac, 0x0800), ip));
  } else if (bucket < 52 || (bucket === 52 && i < 1000)) {
    // 450 frames: IPv4 + UDP (DNS/QUIC-like)
    const srcIp = randIpv4();
    const dstIp = randIpv4();
    const sport = nextRange(1024, 65000);
    const dport = [53, 443, 123, 5353, 853][i % 5];
    const pay = randBytes(nextRange(24, 84));
    const udp = makeUdp(false, srcIp, dstIp, sport, dport, pay);
    const ip = makeIpv4(srcIp, dstIp, nextRange(32, 128), 17, udp);
    frames.push(concatBytes(makeEth(dstMac, srcMac, 0x0800), ip));
  } else if (bucket < 60) {
    // 150 frames: IPv4 + ICMPv4 (Echo Request/Reply)
    const srcIp = randIpv4();
    const dstIp = randIpv4();
    const icmpType = (i & 1) === 0 ? 8 : 0;
    const pay = randBytes(nextRange(24, 56));
    const icmp = makeIcmpv4(icmpType, 0, nextU16(), i & 0xffff, pay);
    const ip = makeIpv4(srcIp, dstIp, 64, 1, icmp);
    frames.push(concatBytes(makeEth(dstMac, srcMac, 0x0800), ip));
  } else if (bucket < 78 && !(bucket === 77 && i >= 1000)) {
    // 350 frames: 802.1Q VLAN + IPv6 + TCP (with options)
    const srcIp = randIpv6();
    const dstIp = randIpv6();
    const vid = nextRange(1, 4094);
    const sport = nextRange(1024, 65000);
    const dport = [443, 80, 9090, 4433][i % 4];
    const flags = [0x0018, 0x0010, 0x0012, 0x0050][i % 4];
    const pay = randBytes(nextRange(16, 68));
    const tcp = makeTcp(true, srcIp, dstIp, sport, dport, nextU32(), nextU32(), flags, true, pay);
    const ip6 = makeIpv6(srcIp, dstIp, nextRange(48, 255), 6, tcp);
    frames.push(concatBytes(
      makeEth(dstMac, srcMac, 0x8100),
      makeVlan(nextRange(0, 7), (i & 1) === 1, vid, 0x86dd),
      ip6,
    ));
  } else if (bucket < 90) {
    // 250 frames: 802.1Q VLAN + IPv6 + UDP
    const srcIp = randIpv6();
    const dstIp = randIpv6();
    const vid = nextRange(1, 4094);
    const sport = nextRange(1024, 65000);
    const dport = [443, 53, 51820, 3478][i % 4];
    const pay = randBytes(nextRange(20, 72));
    const udp = makeUdp(true, srcIp, dstIp, sport, dport, pay);
    const ip6 = makeIpv6(srcIp, dstIp, 64, 17, udp);
    frames.push(concatBytes(
      makeEth(dstMac, srcMac, 0x8100),
      makeVlan(nextRange(0, 7), false, vid, 0x86dd),
      ip6,
    ));
  } else if (bucket < 96) {
    // 120 frames: IPv6 + HopByHop(8B) + Routing(16B) + ICMPv6
    const srcIp = randIpv6();
    const dstIp = randIpv6();
    const hbh = new Uint8Array([43, 0, 1, 4, 0, 0, 0, 0]);
    const route = new Uint8Array(16);
    route[0] = 58; // ICMPv6
    route[1] = 1;  // (1+1)*8 = 16 bytes
    const icmpType = (i & 1) === 0 ? 128 : 129;
    const pay = randBytes(nextRange(16, 48));
    const icmp6 = makeIcmpv6(srcIp, dstIp, icmpType, 0, nextU16(), i & 0xffff, pay);
    const ip6 = makeIpv6(srcIp, dstIp, 255, 0, concatBytes(hbh, route, icmp6));
    frames.push(concatBytes(makeEth(dstMac, srcMac, 0x86dd), ip6));
  } else if (bucket < 98) {
    // 40 frames: 802.1ad QinQ (0x88A8 + 0x8100) + IPv4 + TCP
    const srcIp = randIpv4();
    const dstIp = randIpv4();
    const pay = randBytes(nextRange(20, 64));
    const tcp = makeTcp(false, srcIp, dstIp, nextRange(1024, 65000), 443, nextU32(), nextU32(), 0x0018, false, pay);
    const ip = makeIpv4(srcIp, dstIp, 64, 6, tcp);
    frames.push(concatBytes(
      makeEth(dstMac, srcMac, 0x88a8),
      makeVlan(5, true, nextRange(100, 999), 0x8100),
      makeVlan(2, false, nextRange(10, 99), 0x0800),
      ip,
    ));
  } else {
    // 40 frames: ARP Request/Reply
    const oper = (i & 1) === 0 ? 1 : 2;
    const arp = makeArp(oper, srcMac, randIpv4(), oper === 1 ? new Uint8Array(6) : dstMac, randIpv4());
    frames.push(concatBytes(makeEth(oper === 1 ? new Uint8Array(6).fill(0xff) : dstMac, srcMac, 0x0806), arp));
  }
}

// Frame as u32-LE length-prefixed binary stream.
let totalBytes = 0;
for (const f of frames) totalBytes += 4 + f.length;
const out = new Uint8Array(totalBytes);
let cursor = 0;
for (const f of frames) {
  const len = f.length;
  out[cursor] = len & 0xff;
  out[cursor + 1] = (len >>> 8) & 0xff;
  out[cursor + 2] = (len >>> 16) & 0xff;
  out[cursor + 3] = (len >>> 24) & 0xff;
  out.set(f, cursor + 4);
  cursor += 4 + len;
}

writeFileSync(OUT_PATH, out);
const sha256 = createHash("sha256").update(out).digest("hex");

// --- Independent Oracle FNV-1a 64-bit Checksum (matches kernel.blood & kernel.rs) ---
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}
function foldMac(h, b, off) {
  const v =
    (BigInt(b[off]) << 40n) |
    (BigInt(b[off + 1]) << 32n) |
    (BigInt(b[off + 2]) << 24n) |
    (BigInt(b[off + 3]) << 16n) |
    (BigInt(b[off + 4]) << 8n) |
    BigInt(b[off + 5]);
  return mix(h, v);
}
function foldIpv4(h, b, off) {
  const v =
    (BigInt(b[off]) << 24n) |
    (BigInt(b[off + 1]) << 16n) |
    (BigInt(b[off + 2]) << 8n) |
    BigInt(b[off + 3]);
  return mix(h, v);
}
function foldIpv6(h, b, off) {
  let hi = 0n;
  let lo = 0n;
  for (let k = 0; k < 8; k++) hi = (hi << 8n) | BigInt(b[off + k]);
  for (let k = 8; k < 16; k++) lo = (lo << 8n) | BigInt(b[off + k]);
  h = mix(h, hi);
  return mix(h, lo);
}
function foldPayload(h, b, start, len) {
  h = mix(h, BigInt(len));
  if (len > 0) {
    const first = BigInt(b[start]);
    const mid = BigInt(b[start + (len >>> 1)]);
    const last = BigInt(b[start + len - 1]);
    h = mix(h, (first << 16n) | (mid << 8n) | last);
  }
  return h;
}
function readU16BE(b, off) {
  return (b[off] << 8) | b[off + 1];
}
function readU32BE(b, off) {
  return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
}

let h = FNV_OFFSET;
let pos = 0;
let count = 0;
while (pos < out.length) {
  const flen = (out[pos] | (out[pos + 1] << 8) | (out[pos + 2] << 16) | (out[pos + 3] << 24)) >>> 0;
  pos += 4;
  const f = out.subarray(pos, pos + flen);
  pos += flen;

  // Ethernet II
  h = foldMac(h, f, 0);
  h = foldMac(h, f, 6);
  let et = readU16BE(f, 12);
  h = mix(h, BigInt(et));
  let off = 14;

  // VLANs
  const vlans = [];
  while (et === 0x8100 || et === 0x88a8 || et === 0x9100) {
    const vid = readU16BE(f, off) & 0x0fff;
    et = readU16BE(f, off + 2);
    vlans.push([vid, et]);
    off += 4;
  }
  h = mix(h, BigInt(vlans.length));
  for (const [vid, iet] of vlans) {
    h = mix(h, BigInt(vid));
    h = mix(h, BigInt(iet));
  }

  let proto = 0;
  let trStart = 0;
  let trLen = 0;
  let hasTransport = false;

  if (et === 0x0800) {
    const ihl = f[off] & 0x0f;
    const hdrLen = ihl * 4;
    const totalLen = readU16BE(f, off + 2);
    const ttl = f[off + 8];
    proto = f[off + 9];
    h = mix(h, 4n);
    h = foldIpv4(h, f, off + 12);
    h = foldIpv4(h, f, off + 16);
    h = mix(h, (BigInt(ttl) << 16n) | (BigInt(proto) << 8n) | BigInt(ihl));
    trStart = off + hdrLen;
    trLen = totalLen - hdrLen;
    hasTransport = true;
  } else if (et === 0x86dd) {
    const payLen = readU16BE(f, off + 4);
    const nh0 = f[off + 6];
    const hopLimit = f[off + 7];
    let p = off + 40;
    const end = p + payLen;
    let cur = nh0;
    while (cur === 0 || cur === 43 || cur === 60 || cur === 44 || cur === 51) {
      if (cur === 44) {
        cur = f[p];
        p += 8;
      } else if (cur === 51) {
        const l = (f[p + 1] + 2) * 4;
        cur = f[p];
        p += l;
      } else {
        const l = (f[p + 1] + 1) * 8;
        cur = f[p];
        p += l;
      }
    }
    proto = cur;
    h = mix(h, 6n);
    h = foldIpv6(h, f, off + 8);
    h = foldIpv6(h, f, off + 24);
    h = mix(h, (BigInt(hopLimit) << 16n) | (BigInt(proto) << 8n) | BigInt(nh0));
    trStart = p;
    trLen = end - p;
    hasTransport = true;
  } else if (et === 0x0806) {
    const oper = readU16BE(f, off + 6);
    h = mix(h, 2n);
    h = mix(h, BigInt(oper));
    h = foldMac(h, f, off + 8);
    h = foldIpv4(h, f, off + 14);
    h = foldIpv4(h, f, off + 24);
  } else {
    h = mix(h, 0n);
  }

  if (hasTransport && proto === 6) {
    const sp = readU16BE(f, trStart);
    const dp = readU16BE(f, trStart + 2);
    const seq = readU32BE(f, trStart + 4);
    const ack = readU32BE(f, trStart + 8);
    const doff = f[trStart + 12] >>> 4;
    const tcpHdrLen = doff * 4;
    const flags = readU16BE(f, trStart + 12) & 0x01ff;
    const optsLen = tcpHdrLen - 20;
    h = mix(h, 6n);
    h = mix(h, (BigInt(sp) << 16n) | BigInt(dp));
    h = mix(h, (BigInt(seq) << 32n) | BigInt(ack));
    h = mix(h, (BigInt(flags) << 16n) | (BigInt(doff) << 8n) | BigInt(optsLen));
    h = foldPayload(h, f, trStart + tcpHdrLen, trLen - tcpHdrLen);
  } else if (hasTransport && proto === 17) {
    const sp = readU16BE(f, trStart);
    const dp = readU16BE(f, trStart + 2);
    const ulen = readU16BE(f, trStart + 4);
    const ucsum = readU16BE(f, trStart + 6);
    h = mix(h, 17n);
    h = mix(h, (BigInt(sp) << 16n) | BigInt(dp));
    h = mix(h, (BigInt(ulen) << 16n) | BigInt(ucsum));
    h = foldPayload(h, f, trStart + 8, ulen - 8);
  } else if (hasTransport && proto === 1) {
    const it = f[trStart];
    const ic = f[trStart + 1];
    const ics = readU16BE(f, trStart + 2);
    h = mix(h, 1n);
    h = mix(h, (BigInt(it) << 24n) | (BigInt(ic) << 16n) | BigInt(ics));
    h = foldPayload(h, f, trStart + 8, trLen - 8);
  } else if (hasTransport && proto === 58) {
    const it = f[trStart];
    const ic = f[trStart + 1];
    const ics = readU16BE(f, trStart + 2);
    h = mix(h, 58n);
    h = mix(h, (BigInt(it) << 24n) | (BigInt(ic) << 16n) | BigInt(ics));
    h = foldPayload(h, f, trStart + 8, trLen - 8);
  } else {
    h = mix(h, 0n);
  }

  count++;
}
const oracle = mix(h, BigInt(count));

console.log(`fixture=${OUT_PATH}`);
console.log(`frames=${count} bytes=${out.length} avg=${(out.length / count).toFixed(1)}B`);
console.log(`sha256=${sha256}`);
console.log(`oracle_fnv1a=0x${oracle.toString(16).padStart(16, "0")} (${oracle.toString(10)})`);
