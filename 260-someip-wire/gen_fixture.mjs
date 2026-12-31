#!/usr/bin/env node
// Deterministic generator + independent wire oracle for 260-someip-wire benchmark fixture.
// Emits a concatenated AUTOSAR SOME/IP + SOME/IP-TP + SOME/IP-SD binary stream of
// 2,800 messages (200 cycles x 14 realistic automotive ADAS/Ethernet messages, ~271 KiB)
// exercising Requests, RequestNoReturn, Notifications, Responses, Errors, TP segments
// (offset + more_segments), and complete SOME/IP-SD packets (0xFFFF:0x8100) with all 4
// entry types and all 8 standard option types plus discardable unknown options.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt.asUintN(64, v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

class BeWriter {
  constructor() {
    this.chunks = [];
  }
  u8(v) {
    this.chunks.push(Buffer.from([v & 0xff]));
  }
  u16(v) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(v & 0xffff, 0);
    this.chunks.push(b);
  }
  u24(v) {
    this.chunks.push(Buffer.from([(v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]));
  }
  u32(v) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.chunks.push(b);
  }
  bytes(b) {
    this.chunks.push(Buffer.from(b));
  }
  finish() {
    return Buffer.concat(this.chunks);
  }
}

function makePayload(len, seed) {
  const b = Buffer.alloc(len);
  let x = (seed >>> 0) || 1;
  for (let i = 0; i < len; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    b[i] = (x >>> 24) & 0xff;
  }
  return b;
}

function emitSomeip(out, serviceId, methodOrEventId, clientId, sessionId, ifaceVer, msgType, returnCode, payload) {
  const length = 8 + payload.length;
  out.u16(serviceId);
  out.u16(methodOrEventId);
  out.u32(length);
  out.u16(clientId);
  out.u16(sessionId);
  out.u8(0x01); // protocol_version
  out.u8(ifaceVer);
  out.u8(msgType);
  out.u8(returnCode);
  out.bytes(payload);
}

function emitSomeipTp(out, serviceId, methodOrEventId, clientId, sessionId, ifaceVer, baseMsgType, returnCode, offset, moreSegs, payload) {
  if ((offset & 0x0f) !== 0) throw new Error(`misaligned tp offset ${offset}`);
  const length = 12 + payload.length;
  out.u16(serviceId);
  out.u16(methodOrEventId);
  out.u32(length);
  out.u16(clientId);
  out.u16(sessionId);
  out.u8(0x01);
  out.u8(ifaceVer);
  out.u8(baseMsgType | 0x20);
  out.u8(returnCode);
  out.u32(((offset & 0xfffffff0) | (moreSegs ? 1 : 0)) >>> 0);
  out.bytes(payload);
}

function encodeServiceEntry(type, idx1, idx2, num1, num2, serviceId, instanceId, majorVer, ttl, minorVer) {
  const w = new BeWriter();
  w.u8(type);
  w.u8(idx1);
  w.u8(idx2);
  w.u8(((num1 & 0x0f) << 4) | (num2 & 0x0f));
  w.u16(serviceId);
  w.u16(instanceId);
  w.u8(majorVer);
  w.u24(ttl);
  w.u32(minorVer);
  return w.finish();
}

function encodeEventgroupEntry(type, idx1, idx2, num1, num2, serviceId, instanceId, majorVer, ttl, initialData, counter, eventgroupId) {
  const w = new BeWriter();
  w.u8(type);
  w.u8(idx1);
  w.u8(idx2);
  w.u8(((num1 & 0x0f) << 4) | (num2 & 0x0f));
  w.u16(serviceId);
  w.u16(instanceId);
  w.u8(majorVer);
  w.u24(ttl);
  w.u8(0);
  w.u8((initialData ? 0x80 : 0x00) | (counter & 0x0f));
  w.u16(eventgroupId);
  return w.finish();
}

function encodeConfigOption(discardable, kvList) {
  const cfg = new BeWriter();
  for (const item of kvList) {
    const b = Buffer.from(item, 'ascii');
    cfg.u8(b.length);
    cfg.bytes(b);
  }
  cfg.u8(0);
  const cfgBuf = cfg.finish();
  const w = new BeWriter();
  w.u16(1 + cfgBuf.length);
  w.u8(0x01);
  w.u8(discardable ? 0x80 : 0x00);
  w.bytes(cfgBuf);
  return w.finish();
}

function encodeLoadBalancingOption(discardable, priority, weight) {
  const w = new BeWriter();
  w.u16(5);
  w.u8(0x02);
  w.u8(discardable ? 0x80 : 0x00);
  w.u16(priority);
  w.u16(weight);
  return w.finish();
}

function encodeIpv4Option(type, discardable, addr, proto, port) {
  const w = new BeWriter();
  w.u16(9);
  w.u8(type);
  w.u8(discardable ? 0x80 : 0x00);
  w.bytes(Buffer.from(addr));
  w.u8(0);
  w.u8(proto);
  w.u16(port);
  return w.finish();
}

function encodeIpv6Option(type, discardable, addr, proto, port) {
  const w = new BeWriter();
  w.u16(21);
  w.u8(type);
  w.u8(discardable ? 0x80 : 0x00);
  w.bytes(Buffer.from(addr));
  w.u8(0);
  w.u8(proto);
  w.u16(port);
  return w.finish();
}

function encodeUnknownOption(type, discardable, extraBytes) {
  const w = new BeWriter();
  w.u16(1 + extraBytes.length);
  w.u8(type);
  w.u8(discardable ? 0x80 : 0x00);
  w.bytes(Buffer.from(extraBytes));
  return w.finish();
}

function emitSdPacket(out, sessionId, reboot, entries, options) {
  const entriesBuf = Buffer.concat(entries);
  const optionsBuf = Buffer.concat(options);
  const sd = new BeWriter();
  sd.u8((reboot ? 0x80 : 0x00) | 0x40); // reboot | unicast
  sd.u24(0);
  sd.u32(entriesBuf.length);
  sd.bytes(entriesBuf);
  sd.u32(optionsBuf.length);
  sd.bytes(optionsBuf);
  const sdPayload = sd.finish();
  emitSomeip(out, 0xffff, 0x8100, 0x0000, sessionId, 0x01, 0x02, 0x00, sdPayload);
}

const ERR_CODES = [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x12, 0x25];

function buildStream(cycles) {
  const out = new BeWriter();
  let sdSession = 1;

  for (let c = 0; c < cycles; c++) {
    const sessBase = (c * 16 + 1) & 0xffff || 1;
    const ecuClient = 0x0100 + (c % 16);

    // 0. Request: ADAS Steering/Motion Control RPC (20B payload)
    emitSomeip(out, 0x1001, 0x0010 + (c % 8), ecuClient, sessBase, 1, 0x00, 0x00, makePayload(20, c * 14 + 1));

    // 1. Response: ADAS Steering/Motion Control Reply (32B payload)
    emitSomeip(out, 0x1001, 0x0010 + (c % 8), ecuClient, sessBase, 1, 0x80, 0x00, makePayload(32, c * 14 + 2));

    // 2. RequestNoReturn: Brake/Powertrain actuation command (24B payload)
    emitSomeip(out, 0x1002, 0x0021, ecuClient, sessBase + 1, 2, 0x01, 0x00, makePayload(24, c * 14 + 3));

    // 3. Notification: Front Radar Object Track (64B payload)
    emitSomeip(out, 0x2010, 0x8001, 0x0000, sessBase + 2, 1, 0x02, 0x00, makePayload(64, c * 14 + 4));

    // 4. Notification: IMU / Odometry 100Hz Telemetry (48B payload)
    emitSomeip(out, 0x2011, 0x8002, 0x0000, sessBase + 3, 1, 0x02, 0x00, makePayload(48, c * 14 + 5));

    // 5. Notification + TP seg 0: Front Camera Frame (160B payload, offset 0, more=true)
    emitSomeipTp(out, 0x3001, 0x8101, 0x0000, sessBase + 4, 1, 0x02, 0x00, 0, true, makePayload(160, c * 14 + 6));

    // 6. Notification + TP seg 1: Front Camera Frame (160B payload, offset 160, more=true)
    emitSomeipTp(out, 0x3001, 0x8101, 0x0000, sessBase + 4, 1, 0x02, 0x00, 160, true, makePayload(160, c * 14 + 7));

    // 7. Notification + TP seg 2 (final): Front Camera Frame (96B payload, offset 320, more=false)
    emitSomeipTp(out, 0x3001, 0x8101, 0x0000, sessBase + 4, 1, 0x02, 0x00, 320, false, makePayload(96, c * 14 + 8));

    // 8. Request + TP seg 0: HD-Map Tile Query (128B payload, offset 0, more=true)
    emitSomeipTp(out, 0x4001, 0x0050, ecuClient, sessBase + 5, 3, 0x00, 0x00, 0, true, makePayload(128, c * 14 + 9));

    // 9. Response + TP final: HD-Map Tile Reply (112B payload, offset 128, more=false)
    emitSomeipTp(out, 0x4001, 0x0050, ecuClient, sessBase + 5, 3, 0x80, 0x00, 128, false, makePayload(112, c * 14 + 10));

    // 10. Error: Rotating AUTOSAR ReturnCodes (16B payload)
    const rc = ERR_CODES[c % ERR_CODES.length];
    emitSomeip(out, 0x5001, 0x0090 + (c % 4), ecuClient, sessBase + 6, 1, 0x81, rc, makePayload(16, c * 14 + 11));

    // 11. Notification: LiDAR Point-Cloud Cluster Summary (56B payload)
    emitSomeip(out, 0x2020, 0x8010, 0x0000, sessBase + 7, 2, 0x02, 0x00, makePayload(56, c * 14 + 12));

    // 12. SOME/IP-SD Packet A: OfferService + SubscribeEventgroupAck with Config, LoadBalancing, IPv4Endpoint, IPv4Multicast
    emitSdPacket(
      out,
      sdSession++,
      c < 4,
      [
        encodeServiceEntry(0x01, 0, 2, 2, 1, 0x2010 + (c % 8), 0x0001, 1, 300 + c, 0x00010000 + c),
        encodeEventgroupEntry(0x07, 3, 0, 1, 0, 0x2010 + (c % 8), 0x0001, 1, 300 + c, c % 2 === 0, c & 0x0f, 0x0010 + (c % 4)),
      ],
      [
        encodeConfigOption(c % 2 === 0, [`ecu=adas${c % 8}`, `zone=front`]),
        encodeLoadBalancingOption(false, 10 + (c % 5), 100 + (c % 50)),
        encodeIpv4Option(0x04, false, [10, 10, (c >> 4) & 0xff, (c & 0x0f) + 10], 0x06, 30500 + (c % 32)),
        encodeIpv4Option(0x14, false, [239, 255, 1, (c % 64) + 1], 0x11, 30600 + (c % 32)),
      ],
    );

    // 13. SOME/IP-SD Packet B: FindService + SubscribeEventgroup with IPv6Endpoint, IPv6Multicast, IPv4SdEndpoint, IPv6SdEndpoint, Unknown(discardable)
    emitSdPacket(
      out,
      sdSession++,
      c < 4,
      [
        encodeServiceEntry(0x00, 0, 2, 1, 2, 0x3001 + (c % 4), 0xffff, 1, 60, 0xffffffff),
        encodeEventgroupEntry(0x06, 1, 4, 1, 1, 0x3001 + (c % 4), 0x0001, 1, 60, true, (c + 3) & 0x0f, 0x0020 + (c % 4)),
      ],
      [
        encodeIpv6Option(0x06, false, [0xfd, 0x00, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, (c >> 8) & 0xff, (c & 0xff) || 1], 0x11, 30700 + (c % 32)),
        encodeIpv6Option(0x16, false, [0xff, 0x14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10, (c % 64) + 1], 0x11, 30800 + (c % 32)),
        encodeIpv4Option(0x24, false, [10, 20, 0, (c % 100) + 1], 0x11, 30490),
        encodeIpv6Option(0x26, false, [0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, (c % 100) + 1], 0x06, 30490),
        encodeUnknownOption(0xfe, true, [0xaa, c & 0xff]),
      ],
    );
  }

  return out.finish();
}

// ---------------------------------------------------------------------------
// Independent Wire-Level JS Oracle (mirrors kernel.blood & kernel.rs 1:1)
// ---------------------------------------------------------------------------

function parseSdOptionAt(optBuf, off) {
  if (off + 3 > optBuf.length) return null;
  const optLen = optBuf.readUInt16BE(off);
  if (optLen < 1) return null;
  const optType = optBuf[off + 2];
  const total = 3 + optLen;
  if (off + total > optBuf.length) return null;
  const payload = optBuf.subarray(off + 3, off + total);
  return { optType, payload, nextOff: off + total };
}

function foldSdOption(h, opt) {
  const disc = (opt.payload[0] & 0x80) !== 0 ? 1n : 0n;
  switch (opt.optType) {
    case 0x01: {
      const cfg = opt.payload.subarray(1);
      h = mix(h, 0x01n);
      h = mix(h, disc);
      h = mix(h, BigInt(cfg.length));
      return foldBytes(h, cfg);
    }
    case 0x02: {
      h = mix(h, 0x02n);
      h = mix(h, disc);
      h = mix(h, BigInt(opt.payload.readUInt16BE(1)));
      h = mix(h, BigInt(opt.payload.readUInt16BE(3)));
      return h;
    }
    case 0x04:
    case 0x14:
    case 0x24: {
      h = mix(h, BigInt(opt.optType));
      h = foldBytes(h, opt.payload.subarray(1, 5));
      h = mix(h, BigInt(opt.payload[6]));
      h = mix(h, BigInt(opt.payload.readUInt16BE(7)));
      return h;
    }
    case 0x06:
    case 0x16:
    case 0x26: {
      h = mix(h, BigInt(opt.optType));
      h = foldBytes(h, opt.payload.subarray(1, 17));
      h = mix(h, BigInt(opt.payload[18]));
      h = mix(h, BigInt(opt.payload.readUInt16BE(19)));
      return h;
    }
    default: {
      h = mix(h, BigInt(opt.optType));
      h = mix(h, disc);
      h = mix(h, BigInt(opt.payload.length));
      return foldBytes(h, opt.payload);
    }
  }
}

function oracleOneCall(buf) {
  if (buf.length === 0) return REJECTED;
  let pos = 0;
  let h = FNV_OFFSET;
  let msgCount = 0n;
  let tpCount = 0n;
  let sdCount = 0n;

  while (pos < buf.length) {
    if (pos + 16 > buf.length) return REJECTED;
    const msgId = buf.readUInt32BE(pos);
    const serviceId = (msgId >>> 16) & 0xffff;
    const evOrMethod = msgId & 0xffff;
    const isEvent = (evOrMethod & 0x8000) !== 0;
    const lenField = buf.readUInt32BE(pos + 4);
    if (lenField < 8) return REJECTED;
    const totalLen = lenField + 8;
    if (pos + totalLen > buf.length) return REJECTED;
    const reqId = buf.readUInt32BE(pos + 8);
    const protoVer = buf[pos + 12];
    if (protoVer !== 0x01) return REJECTED;
    const ifaceVer = buf[pos + 13];
    const mtRaw = buf[pos + 14];
    const retCode = buf[pos + 15];
    const isTp = (mtRaw & 0x20) !== 0;
    if (isTp && lenField < 12) return REJECTED;
    const baseMt = mtRaw & ~0x20;
    if (baseMt !== 0x00 && baseMt !== 0x01 && baseMt !== 0x02 && baseMt !== 0x80 && baseMt !== 0x81) {
      return REJECTED;
    }

    msgCount += 1n;
    h = mix(h, BigInt(msgId));
    h = mix(h, BigInt(serviceId));
    h = mix(h, BigInt(evOrMethod));
    h = mix(h, isEvent ? 1n : 0n);
    h = mix(h, BigInt(lenField));
    h = mix(h, BigInt(reqId));
    h = mix(h, BigInt(protoVer));
    h = mix(h, BigInt(ifaceVer));
    h = mix(h, BigInt(mtRaw));
    h = mix(h, BigInt(retCode));

    let payloadOff = pos + 16;
    if (isTp) {
      const tpWord = buf.readUInt32BE(pos + 16);
      const tpOff = (tpWord & 0xfffffff0) >>> 0;
      const more = (tpWord & 0x01) !== 0;
      tpCount += 1n;
      h = mix(h, 0x5450n);
      h = mix(h, BigInt(tpOff));
      h = mix(h, more ? 1n : 0n);
      payloadOff += 4;
    }

    const payload = buf.subarray(payloadOff, pos + totalLen);
    if (msgId === 0xffff8100) {
      if ((reqId >>> 16) !== 0 || (reqId & 0xffff) === 0 || ifaceVer !== 1 || mtRaw !== 0x02 || retCode !== 0) {
        return REJECTED;
      }
      if (payload.length < 12 || payload.length > 1400) return REJECTED;
      sdCount += 1n;
      const fByte = payload[0];
      const fb = ((fByte & 0x80) ? 4n : 0n) | ((fByte & 0x40) ? 2n : 0n) | ((fByte & 0x20) ? 1n : 0n);
      h = mix(h, 0x5344n);
      h = mix(h, fb);

      const entriesLen = payload.readUInt32BE(4);
      if (entriesLen > 1388 || entriesLen % 16 !== 0) return REJECTED;
      const optLenOff = 8 + entriesLen;
      if (optLenOff + 4 > payload.length) return REJECTED;
      const optionsLen = payload.readUInt32BE(optLenOff);
      if (optionsLen > 1388 || optLenOff + 4 + optionsLen !== payload.length) return REJECTED;
      const entriesBuf = payload.subarray(8, optLenOff);
      const optionsBuf = payload.subarray(optLenOff + 4);

      const opts = [];
      let op = 0;
      while (op < optionsBuf.length) {
        const parsed = parseSdOptionAt(optionsBuf, op);
        if (!parsed) return REJECTED;
        opts.push(parsed);
        op = parsed.nextOff;
      }

      for (let ep = 0; ep < entriesBuf.length; ep += 16) {
        const etype = entriesBuf[ep];
        const idx1 = entriesBuf[ep + 1];
        const idx2 = entriesBuf[ep + 2];
        const num1 = entriesBuf[ep + 3] >>> 4;
        const num2 = entriesBuf[ep + 3] & 0x0f;
        const esid = entriesBuf.readUInt16BE(ep + 4);
        const eiid = entriesBuf.readUInt16BE(ep + 6);
        const emaj = entriesBuf[ep + 8];
        const ettl = (entriesBuf[ep + 9] << 16) | (entriesBuf[ep + 10] << 8) | entriesBuf[ep + 11];
        if (num1 > 0 && idx1 + num1 > opts.length) return REJECTED;
        if (num2 > 0 && idx2 + num2 > opts.length) return REJECTED;

        h = mix(h, BigInt(etype));
        h = mix(h, BigInt(idx1));
        h = mix(h, BigInt(idx2));
        h = mix(h, BigInt(num1));
        h = mix(h, BigInt(num2));
        h = mix(h, BigInt(esid));
        h = mix(h, BigInt(eiid));
        h = mix(h, BigInt(emaj));
        h = mix(h, BigInt(ettl));

        if (etype === 0x00 || etype === 0x01) {
          h = mix(h, BigInt(entriesBuf.readUInt32BE(ep + 12)));
        } else if (etype === 0x06 || etype === 0x07) {
          const initData = (entriesBuf[ep + 13] & 0x80) !== 0 ? 1n : 0n;
          const counter = entriesBuf[ep + 13] & 0x0f;
          const egId = entriesBuf.readUInt16BE(ep + 14);
          h = mix(h, initData);
          h = mix(h, BigInt(counter));
          h = mix(h, BigInt(egId));
        } else {
          return REJECTED;
        }

        for (let k = 0; k < num1; k++) h = foldSdOption(h, opts[idx1 + k]);
        for (let k = 0; k < num2; k++) h = foldSdOption(h, opts[idx2 + k]);
      }
    } else {
      h = mix(h, BigInt(payload.length));
      h = foldBytes(h, payload);
    }

    pos += totalLen;
  }

  if (msgCount === 0n) return REJECTED;
  h = mix(h, msgCount);
  h = mix(h, tpCount);
  h = mix(h, sdCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

const stream = buildStream(200); // 200 * 14 = 2,800 messages
writeFileSync(OUT_PATH, stream);
const sha256 = createHash('sha256').update(stream).digest('hex');
const checksum = oracleOneCall(stream);
console.log(`fixture=${OUT_PATH}`);
console.log(`messages=2800`);
console.log(`bytes=${stream.length} (${(stream.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256=${sha256}`);
console.log(`checksum_hex=0x${checksum.toString(16).padStart(16, '0')}`);
console.log(`checksum_dec=${checksum.toString(10)}`);
