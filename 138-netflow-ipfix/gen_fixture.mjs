#!/usr/bin/env node
// Deterministic fixture generator and independent NetFlow/IPFIX wire oracle for 138-netflow-ipfix.
// Produces 180 realistic u16_be length-prefixed packets (~181 KiB):
//   - 60x NetFlow v5 (20 flows/packet = 1,200 flows)
//   - 60x NetFlow v9 (Template FlowSets + Data FlowSets IPv4 & IPv6 with 32-bit padding = 720 flows)
//   - 60x IPFIX v10  (Template Sets + Data Sets IPv4 & IPv6 with 32-bit padding = 720 flows)
// Total: 180 packets, 2,640 flows.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (SplitMix64, zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x1380_9e37_79b9_7f4an;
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
function nextU16() {
  return nextU32() & 0xffff;
}
function nextU8() {
  return nextU32() & 0xff;
}
function nextRange(max) {
  return nextU32() % max;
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
function foldBytes(h, bytes) {
  let acc = h;
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc ^ BigInt(bytes[i])) * FNV_PRIME) & U64_MASK;
  }
  return acc;
}

// ---------------------------------------------------------------------------
// Binary buffer writer helpers (big-endian)
// ---------------------------------------------------------------------------
class Writer {
  constructor() {
    this.chunks = [];
    this.len = 0;
  }
  u8(v) {
    const b = Buffer.allocUnsafe(1);
    b[0] = v & 0xff;
    this.chunks.push(b);
    this.len += 1;
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(v & 0xffff, 0);
    this.chunks.push(b);
    this.len += 2;
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.chunks.push(b);
    this.len += 4;
  }
  u64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64BE(BigInt(v) & U64_MASK, 0);
    this.chunks.push(b);
    this.len += 8;
  }
  bytes(buf) {
    this.chunks.push(Buffer.from(buf));
    this.len += buf.length;
  }
  toBuffer() {
    return Buffer.concat(this.chunks, this.len);
  }
}

// Realistic data generators
const PROTOS = [6, 17, 1, 58, 47, 50, 132];
const PORTS = [80, 443, 53, 22, 8080, 8443, 3306, 5432, 6379, 9090, 123, 500];
const ASNS = [13335, 15169, 16509, 32934, 8075, 2914, 3356, 65001, 65002, 64512];

function randomIpv4() {
  const net = nextRange(4);
  if (net === 0) return ((10 << 24) | (nextU8() << 16) | (nextU8() << 8) | (1 + nextRange(254))) >>> 0;
  if (net === 1) return ((172 << 24) | ((16 + nextRange(16)) << 16) | (nextU8() << 8) | (1 + nextRange(254))) >>> 0;
  if (net === 2) return ((192 << 24) | (168 << 16) | (nextU8() << 8) | (1 + nextRange(254))) >>> 0;
  return ((198 << 24) | (51 << 16) | (100 << 8) | (1 + nextRange(254))) >>> 0;
}

function randomIpv6Bytes() {
  const b = Buffer.allocUnsafe(16);
  b[0] = 0x20;
  b[1] = 0x01;
  b[2] = 0x0d;
  b[3] = 0xb8;
  for (let i = 4; i < 16; i++) b[i] = nextU8();
  return b;
}

function randomMacBytes() {
  const b = Buffer.allocUnsafe(6);
  b[0] = 0x02; // locally administered unicast
  for (let i = 1; i < 6; i++) b[i] = nextU8();
  return b;
}

// ---------------------------------------------------------------------------
// NetFlow v5 packet builder (20 flows/packet)
// ---------------------------------------------------------------------------
function buildV5Packet(seqIdx) {
  const count = 20;
  const sysUptime = (1_000_000 + seqIdx * 5_000) >>> 0;
  const unixSecs = (1_735_600_000 + seqIdx * 5) >>> 0;
  const unixNsecs = (nextRange(1_000_000_000)) >>> 0;
  const flowSeq = (seqIdx * count) >>> 0;
  const engineType = seqIdx & 0x03;
  const engineId = (seqIdx >> 2) & 0x0f;
  const samplingInterval = (0x4000 | (100 + (seqIdx % 50))) & 0xffff;

  const w = new Writer();
  w.u16(5);
  w.u16(count);
  w.u32(sysUptime);
  w.u32(unixSecs);
  w.u32(unixNsecs);
  w.u32(flowSeq);
  w.u8(engineType);
  w.u8(engineId);
  w.u16(samplingInterval);

  for (let i = 0; i < count; i++) {
    const srcAddr = randomIpv4();
    const dstAddr = randomIpv4();
    const nextHop = randomIpv4();
    const input = 1 + nextRange(64);
    const output = 1 + nextRange(64);
    const dPkts = (1 + nextRange(5000)) >>> 0;
    const dOctets = (dPkts * (64 + nextRange(1400))) >>> 0;
    const first = (sysUptime - 10_000 + nextRange(5000)) >>> 0;
    const last = (first + nextRange(4000)) >>> 0;
    const srcPort = 1024 + nextRange(64000);
    const dstPort = PORTS[nextRange(PORTS.length)];
    const proto = PROTOS[nextRange(PROTOS.length)];
    const tcpFlags = proto === 6 ? (nextU8() & 0x3f) : 0;
    const tos = (nextRange(8) << 2) & 0xff;
    const srcAs = ASNS[nextRange(ASNS.length)] & 0xffff;
    const dstAs = ASNS[nextRange(ASNS.length)] & 0xffff;
    const srcMask = 16 + nextRange(17);
    const dstMask = 16 + nextRange(17);

    w.u32(srcAddr);
    w.u32(dstAddr);
    w.u32(nextHop);
    w.u16(input);
    w.u16(output);
    w.u32(dPkts);
    w.u32(dOctets);
    w.u32(first);
    w.u32(last);
    w.u16(srcPort);
    w.u16(dstPort);
    w.u8(0); // pad1
    w.u8(tcpFlags);
    w.u8(proto);
    w.u8(tos);
    w.u16(srcAs);
    w.u16(dstAs);
    w.u8(srcMask);
    w.u8(dstMask);
    w.u16(0); // pad2
  }
  return w.toBuffer();
}

// ---------------------------------------------------------------------------
// NetFlow v9 templates & packet builder
// ---------------------------------------------------------------------------
// Template 256: IPv4 (16 fields, 63 bytes/record -> triggers 1 or 3 bytes padding on 11/13 records)
const V9_TPL_IPV4_ID = 256;
const V9_TPL_IPV4_FIELDS = [
  [1, 8],  // IN_BYTES (u64)
  [2, 8],  // IN_PKTS (u64)
  [8, 4],  // IPV4_SRC_ADDR
  [12, 4], // IPV4_DST_ADDR
  [15, 4], // IPV4_NEXT_HOP
  [7, 2],  // L4_SRC_PORT
  [11, 2], // L4_DST_PORT
  [4, 1],  // PROTOCOL
  [6, 1],  // TCP_FLAGS (0..0x3F)
  [5, 1],  // SRC_TOS
  [16, 4], // SRC_AS
  [17, 4], // DST_AS
  [56, 6], // IN_SRC_MAC
  [57, 6], // OUT_DST_MAC
  [10, 4], // INPUT_SNMP
  [14, 4], // OUTPUT_SNMP
]; // sum = 63 bytes

// Template 257: IPv6 (16 fields, 99 bytes/record -> triggers 1 or 3 bytes padding on 11/13 records)
const V9_TPL_IPV6_ID = 257;
const V9_TPL_IPV6_FIELDS = [
  [1, 8],   // IN_BYTES (u64)
  [2, 8],   // IN_PKTS (u64)
  [27, 16], // IPV6_SRC_ADDR
  [28, 16], // IPV6_DST_ADDR
  [62, 16], // IPV6_NEXT_HOP
  [7, 2],   // L4_SRC_PORT
  [11, 2],  // L4_DST_PORT
  [4, 1],   // PROTOCOL
  [6, 1],   // TCP_FLAGS
  [5, 1],   // SRC_TOS
  [16, 4],  // SRC_AS
  [17, 4],  // DST_AS
  [56, 6],  // IN_SRC_MAC
  [57, 6],  // OUT_DST_MAC
  [10, 4],  // INPUT_SNMP
  [14, 4],  // OUTPUT_SNMP
]; // sum = 99 bytes

function writeFlowSetPadded(w, setId, bodyBuf) {
  const rem = (4 + bodyBuf.length) % 4;
  const pad = rem === 0 ? 0 : 4 - rem;
  w.u16(setId);
  w.u16(4 + bodyBuf.length + pad);
  w.bytes(bodyBuf);
  for (let p = 0; p < pad; p++) w.u8(0);
}

function buildV9TemplateFlowSetBody() {
  const tw = new Writer();
  for (const [tid, fields] of [
    [V9_TPL_IPV4_ID, V9_TPL_IPV4_FIELDS],
    [V9_TPL_IPV6_ID, V9_TPL_IPV6_FIELDS],
  ]) {
    tw.u16(tid);
    tw.u16(fields.length);
    for (const [ft, fl] of fields) {
      tw.u16(ft);
      tw.u16(fl);
    }
  }
  return tw.toBuffer();
}

function buildV9Packet(idx) {
  const includeTemplates = idx % 20 === 0;
  const isV6 = idx % 2 === 1;
  // Alternate 11 and 13 flows so average is exactly 12 flows/packet (60 * 12 = 720 flows)
  // and every Data FlowSet exercises 32-bit padding alignment (1 or 3 padding bytes).
  const flowCount = (idx % 4 < 2) ? 11 : 13;
  const recordCount = (includeTemplates ? 2 : 0) + flowCount;

  const w = new Writer();
  w.u16(9);
  w.u16(recordCount);
  w.u32((2_000_000 + idx * 4_000) >>> 0);
  w.u32((1_735_601_000 + idx * 4) >>> 0);
  w.u32((idx + 1) >>> 0);
  w.u32(1); // source_id = 1

  if (includeTemplates) {
    writeFlowSetPadded(w, 0, buildV9TemplateFlowSetBody());
  }

  const dw = new Writer();
  for (let i = 0; i < flowCount; i++) {
    const pkts = BigInt(1 + nextRange(50_000));
    const octets = pkts * BigInt(64 + nextRange(1400));
    const proto = PROTOS[nextRange(PROTOS.length)];
    const flags = proto === 6 ? (nextU8() & 0x3f) : 0;
    const tos = (nextRange(8) << 2) & 0xff;
    const srcAs = ASNS[nextRange(ASNS.length)] >>> 0;
    const dstAs = ASNS[nextRange(ASNS.length)] >>> 0;
    dw.u64(octets);
    dw.u64(pkts);
    if (isV6) {
      dw.bytes(randomIpv6Bytes());
      dw.bytes(randomIpv6Bytes());
      dw.bytes(randomIpv6Bytes());
    } else {
      dw.u32(randomIpv4());
      dw.u32(randomIpv4());
      dw.u32(randomIpv4());
    }
    dw.u16(1024 + nextRange(64000));
    dw.u16(PORTS[nextRange(PORTS.length)]);
    dw.u8(proto);
    dw.u8(flags);
    dw.u8(tos);
    dw.u32(srcAs);
    dw.u32(dstAs);
    dw.bytes(randomMacBytes());
    dw.bytes(randomMacBytes());
    dw.u32(1 + nextRange(128));
    dw.u32(1 + nextRange(128));
  }
  writeFlowSetPadded(w, isV6 ? V9_TPL_IPV6_ID : V9_TPL_IPV4_ID, dw.toBuffer());
  return w.toBuffer();
}

// ---------------------------------------------------------------------------
// IPFIX (v10, RFC 7011) templates & packet builder
// ---------------------------------------------------------------------------
const IPFIX_TPL_IPV4_ID = 258;
const IPFIX_TPL_IPV4_FIELDS = [
  [1, 8],   // octetDeltaCount
  [2, 8],   // packetDeltaCount
  [8, 4],   // sourceIPv4Address
  [12, 4],  // destinationIPv4Address
  [15, 4],  // ipNextHopIPv4Address
  [7, 2],   // sourceTransportPort
  [11, 2],  // destinationTransportPort
  [4, 1],   // protocolIdentifier
  [6, 2],   // tcpControlBits (RFC 7011 2-byte, values <= 0x01FF)
  [16, 4],  // bgpSourceAsNumber
  [17, 4],  // bgpDestinationAsNumber
  [152, 8], // flowStartMilliseconds
  [153, 8], // flowEndMilliseconds
  [56, 6],  // sourceMacAddress
]; // sum = 65 bytes

const IPFIX_TPL_IPV6_ID = 259;
const IPFIX_TPL_IPV6_FIELDS = [
  [1, 8],   // octetDeltaCount
  [2, 8],   // packetDeltaCount
  [27, 16], // sourceIPv6Address
  [28, 16], // destinationIPv6Address
  [62, 16], // ipNextHopIPv6Address
  [7, 2],   // sourceTransportPort
  [11, 2],  // destinationTransportPort
  [4, 1],   // protocolIdentifier
  [6, 2],   // tcpControlBits (2-byte)
  [16, 4],  // bgpSourceAsNumber
  [17, 4],  // bgpDestinationAsNumber
  [152, 8], // flowStartMilliseconds
  [153, 8], // flowEndMilliseconds
  [56, 6],  // sourceMacAddress
]; // sum = 101 bytes

function buildIpfixTemplateSetBody() {
  const tw = new Writer();
  for (const [tid, fields] of [
    [IPFIX_TPL_IPV4_ID, IPFIX_TPL_IPV4_FIELDS],
    [IPFIX_TPL_IPV6_ID, IPFIX_TPL_IPV6_FIELDS],
  ]) {
    tw.u16(tid);
    tw.u16(fields.length);
    for (const [ft, fl] of fields) {
      tw.u16(ft);
      tw.u16(fl);
    }
  }
  return tw.toBuffer();
}

function buildIpfixPacket(idx) {
  const includeTemplates = idx % 20 === 0;
  const isV6 = idx % 2 === 1;
  const flowCount = (idx % 4 < 2) ? 11 : 13;

  const setsW = new Writer();
  if (includeTemplates) {
    writeFlowSetPadded(setsW, 2, buildIpfixTemplateSetBody());
  }

  const dw = new Writer();
  const baseMs = 1_735_602_000_000n + BigInt(idx) * 3000n;
  for (let i = 0; i < flowCount; i++) {
    const pkts = BigInt(1 + nextRange(80_000));
    const octets = pkts * BigInt(64 + nextRange(1400));
    const proto = PROTOS[nextRange(PROTOS.length)];
    // Keep within 9-bit TCP control bitmask (0x01FF) for exact RFC 7011 / netflow_parser parity
    const tcpBits = proto === 6 ? (nextU16() & 0x01ff) : 0;
    const srcAs = ASNS[nextRange(ASNS.length)] >>> 0;
    const dstAs = ASNS[nextRange(ASNS.length)] >>> 0;
    const startMs = baseMs + BigInt(nextRange(1500));
    const endMs = startMs + BigInt(nextRange(1500));

    dw.u64(octets);
    dw.u64(pkts);
    if (isV6) {
      dw.bytes(randomIpv6Bytes());
      dw.bytes(randomIpv6Bytes());
      dw.bytes(randomIpv6Bytes());
    } else {
      dw.u32(randomIpv4());
      dw.u32(randomIpv4());
      dw.u32(randomIpv4());
    }
    dw.u16(1024 + nextRange(64000));
    dw.u16(PORTS[nextRange(PORTS.length)]);
    dw.u8(proto);
    dw.u16(tcpBits);
    dw.u32(srcAs);
    dw.u32(dstAs);
    dw.u64(startMs);
    dw.u64(endMs);
    dw.bytes(randomMacBytes());
  }
  writeFlowSetPadded(setsW, isV6 ? IPFIX_TPL_IPV6_ID : IPFIX_TPL_IPV4_ID, dw.toBuffer());

  const setsBuf = setsW.toBuffer();
  const totalLen = 16 + setsBuf.length;
  const w = new Writer();
  w.u16(10);
  w.u16(totalLen);
  w.u32((1_735_602_000 + idx * 3) >>> 0);
  w.u32((idx + 1) >>> 0);
  w.u32(100); // observation_domain_id = 100
  w.bytes(setsBuf);
  return w.toBuffer();
}

// ---------------------------------------------------------------------------
// Independent wire-level oracle (parses fixture.bin from scratch & computes FNV-1a)
// ---------------------------------------------------------------------------
function foldFieldBytes(h, fieldId, slice) {
  h = mix(h, fieldId);
  const len = slice.length;
  if (fieldId === 8 || fieldId === 12 || fieldId === 15) {
    return mix(h, slice.readUInt32BE(0));
  }
  if (fieldId === 27 || fieldId === 28 || fieldId === 62 || fieldId === 56 || fieldId === 57) {
    return foldBytes(h, slice);
  }
  if (len === 1) return mix(h, slice[0]);
  if (len === 2) return mix(h, slice.readUInt16BE(0));
  if (len === 4) return mix(h, slice.readUInt32BE(0));
  if (len === 8) return mix(h, slice.readBigUInt64BE(0));
  return foldBytes(h, slice);
}

function oracleOneCall(stream) {
  let h = FNV_OFFSET;
  let pos = 0;
  let pktCount = 0;
  let totalFlows = 0;
  const v9Templates = new Map();
  const ipfixTemplates = new Map();

  while (pos < stream.length) {
    if (pos + 2 > stream.length) throw new Error("truncated u16_be length prefix");
    const pktLen = stream.readUInt16BE(pos);
    pos += 2;
    if (pos + pktLen > stream.length) throw new Error("truncated packet body");
    const pkt = stream.subarray(pos, pos + pktLen);
    pos += pktLen;
    pktCount++;

    const ver = pkt.readUInt16BE(0);
    if (ver === 5) {
      const count = pkt.readUInt16BE(2);
      h = mix(h, 5);
      h = mix(h, count);
      h = mix(h, pkt.readUInt32BE(4));
      h = mix(h, pkt.readUInt32BE(8));
      h = mix(h, pkt.readUInt32BE(12));
      h = mix(h, pkt.readUInt32BE(16));
      h = mix(h, pkt[20]);
      h = mix(h, pkt[21]);
      h = mix(h, pkt.readUInt16BE(22));
      let off = 24;
      for (let i = 0; i < count; i++) {
        h = mix(h, pkt.readUInt32BE(off));
        h = mix(h, pkt.readUInt32BE(off + 4));
        h = mix(h, pkt.readUInt32BE(off + 8));
        h = mix(h, pkt.readUInt16BE(off + 12));
        h = mix(h, pkt.readUInt16BE(off + 14));
        h = mix(h, pkt.readUInt32BE(off + 16));
        h = mix(h, pkt.readUInt32BE(off + 20));
        h = mix(h, pkt.readUInt32BE(off + 24));
        h = mix(h, pkt.readUInt32BE(off + 28));
        h = mix(h, pkt.readUInt16BE(off + 32));
        h = mix(h, pkt.readUInt16BE(off + 34));
        h = mix(h, pkt[off + 37]); // tcp_flags
        h = mix(h, pkt[off + 38]); // protocol
        h = mix(h, pkt[off + 39]); // tos
        h = mix(h, pkt.readUInt16BE(off + 40)); // src_as
        h = mix(h, pkt.readUInt16BE(off + 42)); // dst_as
        h = mix(h, pkt[off + 44]); // src_mask
        h = mix(h, pkt[off + 45]); // dst_mask
        off += 48;
        totalFlows++;
      }
    } else if (ver === 9) {
      const count = pkt.readUInt16BE(2);
      const sysUptime = pkt.readUInt32BE(4);
      const unixSecs = pkt.readUInt32BE(8);
      const seqNum = pkt.readUInt32BE(12);
      const sourceId = pkt.readUInt32BE(16);
      h = mix(h, 9);
      h = mix(h, count);
      h = mix(h, sysUptime);
      h = mix(h, unixSecs);
      h = mix(h, seqNum);
      h = mix(h, sourceId);
      let off = 20;
      while (off < pkt.length) {
        const fsId = pkt.readUInt16BE(off);
        const fsLen = pkt.readUInt16BE(off + 2);
        const body = pkt.subarray(off + 4, off + fsLen);
        off += fsLen;
        if (fsId === 0) {
          h = mix(h, 0);
          let tp = 0;
          while (body.length - tp >= 4) {
            const tid = body.readUInt16BE(tp);
            const fc = body.readUInt16BE(tp + 2);
            tp += 4;
            const fields = [];
            let recLen = 0;
            for (let f = 0; f < fc; f++) {
              const ft = body.readUInt16BE(tp);
              const fl = body.readUInt16BE(tp + 2);
              fields.push([ft, fl]);
              recLen += fl;
              tp += 4;
            }
            v9Templates.set(`${sourceId}:${tid}`, { fields, recLen });
          }
        } else if (fsId >= 256) {
          const tpl = v9Templates.get(`${sourceId}:${fsId}`);
          if (!tpl) throw new Error(`missing v9 template ${sourceId}:${fsId}`);
          h = mix(h, fsId);
          let rp = 0;
          while (body.length - rp >= tpl.recLen) {
            for (const [ft, fl] of tpl.fields) {
              h = foldFieldBytes(h, ft, body.subarray(rp, rp + fl));
              rp += fl;
            }
            totalFlows++;
          }
        }
      }
    } else if (ver === 10) {
      const msgLen = pkt.readUInt16BE(2);
      const exportTime = pkt.readUInt32BE(4);
      const seqNum = pkt.readUInt32BE(8);
      const domainId = pkt.readUInt32BE(12);
      h = mix(h, 10);
      h = mix(h, msgLen);
      h = mix(h, exportTime);
      h = mix(h, seqNum);
      h = mix(h, domainId);
      let off = 16;
      while (off < msgLen) {
        const setId = pkt.readUInt16BE(off);
        const setLen = pkt.readUInt16BE(off + 2);
        const body = pkt.subarray(off + 4, off + setLen);
        off += setLen;
        if (setId === 2) {
          h = mix(h, 2);
          let tp = 0;
          while (body.length - tp >= 4) {
            const tid = body.readUInt16BE(tp);
            const fc = body.readUInt16BE(tp + 2);
            if (tid === 0 && fc === 0) break;
            tp += 4;
            const fields = [];
            let recLen = 0;
            for (let f = 0; f < fc; f++) {
              const ft = body.readUInt16BE(tp);
              const fl = body.readUInt16BE(tp + 2);
              fields.push([ft, fl]);
              recLen += fl;
              tp += 4;
            }
            ipfixTemplates.set(`${domainId}:${tid}`, { fields, recLen });
          }
        } else if (setId >= 256) {
          const tpl = ipfixTemplates.get(`${domainId}:${setId}`);
          if (!tpl) throw new Error(`missing IPFIX template ${domainId}:${setId}`);
          h = mix(h, setId);
          let rp = 0;
          while (body.length - rp >= tpl.recLen) {
            for (const [ft, fl] of tpl.fields) {
              h = foldFieldBytes(h, ft, body.subarray(rp, rp + fl));
              rp += fl;
            }
            totalFlows++;
          }
        }
      }
    } else {
      throw new Error(`unexpected version ${ver}`);
    }
  }
  h = mix(h, pktCount);
  h = mix(h, totalFlows);
  return { checksum: h, pktCount, totalFlows };
}

// ---------------------------------------------------------------------------
// Assemble 180 interleaved packets (60 v5 + 60 v9 + 60 IPFIX)
// ---------------------------------------------------------------------------
const out = new Writer();
let v5Bytes = 0;
let v9Bytes = 0;
let ipfixBytes = 0;

for (let round = 0; round < 60; round++) {
  const p5 = buildV5Packet(round);
  out.u16(p5.length);
  out.bytes(p5);
  v5Bytes += p5.length;

  const p9 = buildV9Packet(round);
  out.u16(p9.length);
  out.bytes(p9);
  v9Bytes += p9.length;

  const p10 = buildIpfixPacket(round);
  out.u16(p10.length);
  out.bytes(p10);
  ipfixBytes += p10.length;
}

const fixture = out.toBuffer();
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash("sha256").update(fixture).digest("hex");
const oracle = oracleOneCall(fixture);

console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  wire payload: v5=${v5Bytes} B, v9=${v9Bytes} B, ipfix=${ipfixBytes} B (+ ${180 * 2} B u16_be framing)`);
console.log(`  packets=${oracle.pktCount}, total_flows=${oracle.totalFlows}`);
console.log(`  SHA-256: ${sha256}`);
console.log(`  Oracle FNV-1a hex: 0x${oracle.checksum.toString(16).padStart(16, "0")}`);
console.log(`  Oracle FNV-1a dec: ${oracle.checksum.toString(10)}`);
