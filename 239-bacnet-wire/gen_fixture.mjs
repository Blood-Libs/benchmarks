#!/usr/bin/env node
// Deterministic ASHRAE 135 BACnet/IP benchmark fixture generator and independent
// wire-level FNV-1a 64-bit oracle. Zero Math.random(), zero wall-clock reads.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x239bac01);
const pick = (n) => rng() % n;

// ---------------------------------------------------------------------------
// Low-level ASHRAE 135 wire builders
// ---------------------------------------------------------------------------

function pushU16BE(buf, v) {
  buf.push((v >>> 8) & 0xff, v & 0xff);
}
function pushU32BE(buf, v) {
  buf.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
}

function encodeTag(buf, isContext, num, lvtKind, length = 0) {
  const cls = isContext ? 0x08 : 0x00;
  const extNum = num > 14;
  const nibble = extNum ? 0x0f : num;
  let lvt;
  if (lvtKind === "open") lvt = 6;
  else if (lvtKind === "close") lvt = 7;
  else lvt = length <= 4 ? length : 5;
  buf.push((nibble << 4) | cls | lvt);
  if (extNum) buf.push(num & 0xff);
  if (lvtKind === "prim" && length > 4) {
    if (length <= 253) buf.push(length);
    else if (length <= 65535) {
      buf.push(254);
      pushU16BE(buf, length);
    } else {
      buf.push(255);
      pushU32BE(buf, length);
    }
  }
}

function minimalUnsignedBytes(val) {
  const b = BigInt.asUintN(64, BigInt(val));
  if (b === 0n) return [0];
  const out = [];
  let x = b;
  while (x > 0n) {
    out.push(Number(x & 0xffn));
    x >>= 8n;
  }
  out.reverse();
  return out;
}

function minimalSignedBytes(val) {
  const b = BigInt.asUintN(64, BigInt(val));
  const all = [];
  for (let shift = 56n; shift >= 0n; shift -= 8n) {
    all.push(Number((b >> shift) & 0xffn));
  }
  let start = 0;
  while (start < 7) {
    const cur = all[start];
    const nextNeg = (all[start + 1] & 0x80) !== 0;
    if ((cur === 0x00 && !nextNeg) || (cur === 0xff && nextNeg)) start++;
    else break;
  }
  return all.slice(start);
}

function encNull(buf) { buf.push(0x00); }
function encBool(buf, v) { buf.push(v ? 0x11 : 0x10); }
function encUnsigned(buf, v) {
  const bytes = minimalUnsignedBytes(v);
  encodeTag(buf, false, 2, "prim", bytes.length);
  buf.push(...bytes);
}
function encSigned(buf, v) {
  const bytes = minimalSignedBytes(v);
  encodeTag(buf, false, 3, "prim", bytes.length);
  buf.push(...bytes);
}
function encReal(buf, f) {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setFloat32(0, f, false);
  buf.push(0x44, dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
}
function encDouble(buf, f) {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, f, false);
  buf.push(0x55, 0x08);
  for (let i = 0; i < 8; i++) buf.push(dv.getUint8(i));
}
function encOctetString(buf, bytes) {
  encodeTag(buf, false, 6, "prim", bytes.length);
  buf.push(...bytes);
}
function encCharStringUtf8(buf, s) {
  const raw = Buffer.from(s, "utf8");
  encodeTag(buf, false, 7, "prim", 1 + raw.length);
  buf.push(0x00, ...raw);
}
function encCharStringDbcs(buf, cp, asciiStr) {
  const raw = Buffer.from(asciiStr, "ascii");
  encodeTag(buf, false, 7, "prim", 3 + raw.length);
  buf.push(0x01, (cp >>> 8) & 0xff, cp & 0xff, ...raw);
}
function encCharStringJis(buf, asciiStr) {
  const raw = Buffer.from(asciiStr, "ascii");
  encodeTag(buf, false, 7, "prim", 1 + raw.length);
  buf.push(0x02, ...raw);
}
function encCharStringUcs4(buf, asciiStr) {
  const units = [];
  for (let i = 0; i < asciiStr.length; i++) {
    const code = asciiStr.charCodeAt(i);
    units.push(0, 0, (code >>> 8) & 0xff, code & 0xff);
  }
  encodeTag(buf, false, 7, "prim", 1 + units.length);
  buf.push(0x03, ...units);
}
function encCharStringUcs2(buf, asciiStr) {
  const units = [];
  for (let i = 0; i < asciiStr.length; i++) {
    const code = asciiStr.charCodeAt(i);
    units.push((code >>> 8) & 0xff, code & 0xff);
  }
  encodeTag(buf, false, 7, "prim", 1 + units.length);
  buf.push(0x04, ...units);
}
function encCharStringLatin1(buf, rawBytes) {
  encodeTag(buf, false, 7, "prim", 1 + rawBytes.length);
  buf.push(0x05, ...rawBytes);
}
function encBitString(buf, unusedBits, octets) {
  encodeTag(buf, false, 8, "prim", 1 + octets.length);
  buf.push(unusedBits, ...octets);
}
function encEnumerated(buf, v) {
  const bytes = minimalUnsignedBytes(v);
  encodeTag(buf, false, 9, "prim", bytes.length);
  buf.push(...bytes);
}
function encDate(buf, year, month, day, weekday) {
  const yo = year === 255 ? 0xff : (year - 1900) & 0xff;
  buf.push(0xa4, yo, month & 0xff, day & 0xff, weekday & 0xff);
}
function encTime(buf, hour, minute, second, hundredths) {
  buf.push(0xb4, hour & 0xff, minute & 0xff, second & 0xff, hundredths & 0xff);
}
function packOid(type, inst) {
  return (((type & 0x3ff) << 22) | (inst & 0x3fffff)) >>> 0;
}
function encOid(buf, type, inst) {
  buf.push(0xc4);
  pushU32BE(buf, packOid(type, inst));
}

function encCtxUnsigned(buf, tag, v) {
  const bytes = minimalUnsignedBytes(v);
  encodeTag(buf, true, tag, "prim", bytes.length);
  buf.push(...bytes);
}
function encCtxOid(buf, tag, type, inst) {
  encodeTag(buf, true, tag, "prim", 4);
  pushU32BE(buf, packOid(type, inst));
}
function encOpen(buf, tag) { encodeTag(buf, true, tag, "open"); }
function encClose(buf, tag) { encodeTag(buf, true, tag, "close"); }

function wrapBvlc(func, payload, origin = null) {
  const extra = origin ? 6 : 0;
  const total = 4 + extra + payload.length;
  const out = [0x81, func & 0xff, (total >>> 8) & 0xff, total & 0xff];
  if (origin) {
    out.push(origin[0], origin[1], origin[2], origin[3], (origin[4] >>> 8) & 0xff, origin[4] & 0xff);
  }
  out.push(...payload);
  return out;
}

function buildNpdu({ isNetMsg = false, expectingReply = false, priority = 0, dest = null, src = null, hop = 255 }, payload) {
  let ctrl = priority & 0x03;
  if (isNetMsg) ctrl |= 0x80;
  if (dest) ctrl |= 0x20;
  if (src) ctrl |= 0x08;
  if (expectingReply) ctrl |= 0x04;
  const out = [0x01, ctrl];
  if (dest) {
    pushU16BE(out, dest.net);
    out.push(dest.addr.length, ...dest.addr);
  }
  if (src) {
    pushU16BE(out, src.net);
    out.push(src.addr.length, ...src.addr);
  }
  if (dest) out.push(hop & 0xff);
  out.push(...payload);
  return out;
}

// ---------------------------------------------------------------------------
// Generate 100 BMS telemetry cycles x 16 frames = 1,600 real BACnet/IP packets
// Target total size: ~220-250 KiB (well within 1,476 B APDU MTU per frame)
// ---------------------------------------------------------------------------

const ZONE_NAMES = [
  "AHU-01 North Wing Supply Air Temperature Sensor",
  "VAV-204 Conference Room Zone Cooling Setpoint",
  "Chiller-02 Primary Evaporator Differential Flow",
  "Boiler-01 Condensing Plant Return Header Temp",
  "Lab-3B Cleanroom Corridor Differential Pressure",
  "Atrium Level-2 Demand Control CO2 Concentration",
  "Garage B2 Jet Exhaust Fan VFD Speed Command",
  "Rooftop Meteorological Pyranometer Solar Flux",
];

const MODEL_NAMES = [
  "BAC-Controller-FX80-Pro",
  "HVAC-Edge-Router-BIP4",
  "ChillerPlant-Supervisor-G3",
  "VAV-Zone-MicroNode-R22",
];

const LATIN1_LABELS = [
  [0x43, 0x61, 0x66, 0xe9, 0x2d, 0x5a, 0x6f, 0x6e, 0x65, 0x2d, 0x30, 0x31], // Café-Zone-01
  [0x53, 0x61, 0x6c, 0x61, 0x2d, 0x41, 0xe7, 0x6f, 0x2d, 0x4e, 0x6f, 0x72, 0x74, 0x65], // Sala-Aço-Norte
  [0x54, 0x65, 0x6d, 0x70, 0x2d, 0x53, 0x75, 0x70, 0x70, 0x6c, 0x79, 0x2d, 0xb0, 0x43], // Temp-Supply-°C
  [0xc9, 0x74, 0x61, 0x67, 0x65, 0x2d, 0x30, 0x32, 0x2d, 0x43, 0x56, 0x43], // Étage-02-CVC
];

const frames = [];
const CYCLES = 108;

for (let c = 0; c < CYCLES; c++) {
  const invokeBase = (c * 13) & 0xff;
  const devInst = 1000 + c * 17;
  const aiInst = 1 + (c % 64);
  const aoInst = 1 + ((c + 5) % 32);
  const bvInst = 1 + ((c + 9) % 32);
  const msvInst = 1 + ((c + 3) % 16);
  const originIp = [10, 20, 1 + (c % 12), 10 + (c % 200), 47808 + (c % 3)];
  const dnet = 100 + (c % 40);
  const snet = 200 + (c % 30);
  const dmac = [1 + (c % 120)];
  const smac = [192, 168, 10 + (c % 20), 20 + (c % 180), 0xba, 0xc0];

  // 1. OriginalBroadcastNpdu + Global Broadcast NPDU + Unconfirmed Who-Is
  {
    const apdu = [0x10, 0x08];
    if (c % 3 !== 0) {
      encCtxUnsigned(apdu, 0, devInst);
      encCtxUnsigned(apdu, 1, devInst + 250);
    }
    const npdu = buildNpdu({ dest: { net: 0xffff, addr: [] }, hop: 255 }, apdu);
    frames.push(wrapBvlc(0x0b, npdu));
  }

  // 2. ForwardedNpdu + Routed SNET NPDU + Unconfirmed I-Am
  {
    const apdu = [0x10, 0x00];
    encOid(apdu, 8, devInst);
    encUnsigned(apdu, c % 2 === 0 ? 1476 : 480);
    encEnumerated(apdu, c % 4);
    encUnsigned(apdu, 260 + (c % 120));
    const npdu = buildNpdu({ src: { net: snet, addr: smac } }, apdu);
    frames.push(wrapBvlc(0x04, npdu, originIp));
  }

  // 3. OriginalUnicastNpdu + Local NPDU + ConfirmedRequest ReadProperty
  {
    const apdu = [0x02, 0x45, (invokeBase + 1) & 0xff, 12];
    encCtxOid(apdu, 0, 0, aiInst);
    encCtxUnsigned(apdu, 1, 85);
    if (c % 4 === 0) encCtxUnsigned(apdu, 2, c % 16);
    const npdu = buildNpdu({ expectingReply: true, priority: c % 4 }, apdu);
    frames.push(wrapBvlc(0x0a, npdu));
  }

  // 4. OriginalUnicastNpdu + Routed DNET+SNET NPDU + ComplexAck ReadProperty (ObjectList of 32 ObjectIdentifiers)
  {
    const apdu = [0x30, (invokeBase + 1) & 0xff, 12];
    encCtxOid(apdu, 0, 8, devInst);
    encCtxUnsigned(apdu, 1, 76); // ObjectList
    encOpen(apdu, 3);
    encOid(apdu, 8, devInst);
    for (let k = 0; k < 31; k++) {
      encOid(apdu, k % 8, 1 + ((c * 3 + k) % 256));
    }
    encClose(apdu, 3);
    const npdu = buildNpdu(
      { dest: { net: dnet, addr: dmac }, src: { net: snet, addr: smac }, hop: 250 - (c % 16) },
      apdu,
    );
    frames.push(wrapBvlc(0x0a, npdu));
  }

  // 5. OriginalUnicastNpdu + Local NPDU + ComplexAck ReadProperty exercising ALL 13 ASN.1 primitives + 6 charsets + ext-len OctetString
  {
    const apdu = [0x30, (invokeBase + 2) & 0xff, 12];
    encCtxOid(apdu, 0, 8, devInst);
    encCtxUnsigned(apdu, 1, 131); // LogBuffer / rich mixed property values
    encOpen(apdu, 3);
    encNull(apdu);
    encBool(apdu, (c & 1) === 1);
    encBool(apdu, (c & 2) === 2);
    encUnsigned(apdu, BigInt(100000 + pick(5000000)) + (c % 5 === 0 ? 0x100000000n : 0n));
    encSigned(apdu, -((1 + pick(900000)) * (c % 2 === 0 ? 1 : -1)));
    encReal(apdu, 18.25 + (pick(400) * 0.125));
    encDouble(apdu, 101.325 + (pick(10000) * 0.0001));
    // Every 2nd cycle exercises 16-bit extended length (264 bytes, marker 254); others use 128 bytes (marker 5)
    const octLen = c % 2 === 0 ? 264 : 128;
    const octs = new Array(octLen);
    for (let k = 0; k < octLen; k++) octs[k] = (c * 17 + k * 31) & 0xff;
    encOctetString(apdu, octs);
    encCharStringUtf8(apdu, `${ZONE_NAMES[c % ZONE_NAMES.length]} [Dev ${devInst}]`);
    encCharStringDbcs(apdu, 850, `CP850-Node-${c}`);
    encCharStringJis(apdu, `JIS-Zone-${c}`);
    encCharStringUcs4(apdu, `U4-${aiInst}`);
    encBitString(apdu, 0, [0xaa, 0x55, 0xf0, (c * 7) & 0xff, 0x0f]); // 40-bit ProtocolServicesSupported
    encEnumerated(apdu, 62 + (c % 12));
    encDate(apdu, 2024 + (c % 5), 1 + (c % 12), 1 + (c % 28), 1 + (c % 7));
    encTime(apdu, c % 24, (c * 7) % 60, (c * 13) % 60, (c * 11) % 100);
    encOid(apdu, 19, msvInst);
    encClose(apdu, 3);
    const npdu = buildNpdu({}, apdu);
    frames.push(wrapBvlc(0x0a, npdu));
  }

  // 6. OriginalUnicastNpdu + Routed DNET NPDU + ConfirmedRequest WriteProperty (with priority & payload)
  {
    const apdu = [0x02, 0x25, (invokeBase + 3) & 0xff, 15];
    encCtxOid(apdu, 0, 1, aoInst);
    encCtxUnsigned(apdu, 1, c % 3 === 0 ? 28 : 85); // Description or PresentValue
    if (c % 4 === 0) encCtxUnsigned(apdu, 2, 1 + (c % 8));
    encOpen(apdu, 3);
    if (c % 3 === 0) {
      encCharStringUtf8(apdu, `Setpoint Override Cycle ${c} — ${ZONE_NAMES[c % ZONE_NAMES.length]}`);
    } else if (c % 5 === 0) {
      encNull(apdu);
    } else {
      encReal(apdu, 20.0 + (c % 15) * 0.5);
    }
    encClose(apdu, 3);
    encCtxUnsigned(apdu, 4, 1 + (c % 16));
    const npdu = buildNpdu({ expectingReply: true, dest: { net: dnet, addr: dmac }, hop: 254 }, apdu);
    frames.push(wrapBvlc(0x0a, npdu));
  }

  // 7. OriginalUnicastNpdu + SimpleAck (WriteProperty / SubscribeCOV)
  {
    const apdu = [0x20, (invokeBase + 3) & 0xff, c % 2 === 0 ? 15 : 5];
    const npdu = buildNpdu({}, apdu);
    frames.push(wrapBvlc(0x0a, npdu));
  }

  // 8. OriginalUnicastNpdu + Rich ComplexAck ReadPropertyMultiple (4 objects, 14 properties total, [4] values & [5] errors, multi-charset)
  {
    const apdu = [0x30, (invokeBase + 4) & 0xff, 14];

    // Object 1: Device metadata
    encCtxOid(apdu, 0, 8, devInst);
    encOpen(apdu, 1);
    encCtxUnsigned(apdu, 2, 77); // ObjectName
    encOpen(apdu, 4);
    encCharStringUtf8(apdu, `BMS-Controller-${devInst}-Floor-${1 + (c % 10)}`);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 70); // ModelName
    encOpen(apdu, 4);
    encCharStringUcs2(apdu, MODEL_NAMES[c % MODEL_NAMES.length]);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 44); // FirmwareRevision
    encOpen(apdu, 4);
    encCharStringUtf8(apdu, `v4.12.${c % 30}-rel`);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 121); // VendorName
    encOpen(apdu, 4);
    encCharStringLatin1(apdu, LATIN1_LABELS[c % LATIN1_LABELS.length]);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 155); // DatabaseRevision
    encOpen(apdu, 4);
    encUnsigned(apdu, 1000 + c * 3);
    encClose(apdu, 4);
    encClose(apdu, 1);

    // Object 2: AnalogInput telemetry
    encCtxOid(apdu, 0, 0, aiInst);
    encOpen(apdu, 1);
    encCtxUnsigned(apdu, 2, 77);
    encOpen(apdu, 4);
    encCharStringUtf8(apdu, ZONE_NAMES[c % ZONE_NAMES.length]);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 85); // PresentValue
    encOpen(apdu, 4);
    encReal(apdu, 21.5 + (c % 20) * 0.25);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 111); // StatusFlags
    encOpen(apdu, 4);
    encBitString(apdu, 4, [(pick(16) << 4) & 0xf0]);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 117); // Units
    encOpen(apdu, 4);
    encEnumerated(apdu, 62); // degrees-celsius
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 28); // Description -> [5] Property Error
    encOpen(apdu, 5);
    encEnumerated(apdu, 2);
    encEnumerated(apdu, 32);
    encClose(apdu, 5);
    encClose(apdu, 1);

    // Object 3: AnalogOutput with 16-slot PriorityArray
    encCtxOid(apdu, 0, 1, aoInst);
    encOpen(apdu, 1);
    encCtxUnsigned(apdu, 2, 87); // PriorityArray
    encOpen(apdu, 4);
    for (let slot = 0; slot < 16; slot++) {
      if (slot === 7) encReal(apdu, 45.0 + (c % 30));
      else if (slot === 15) encReal(apdu, 25.0);
      else encNull(apdu);
    }
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 104); // RelinquishDefault
    encOpen(apdu, 4);
    encReal(apdu, 22.0);
    encClose(apdu, 4);
    encClose(apdu, 1);

    // Object 4: BinaryValue
    encCtxOid(apdu, 0, 5, bvInst);
    encOpen(apdu, 1);
    encCtxUnsigned(apdu, 2, 85);
    encCtxUnsigned(apdu, 3, 1);
    encOpen(apdu, 4);
    encEnumerated(apdu, c & 1);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 111);
    encOpen(apdu, 4);
    encBitString(apdu, 4, [0x20]);
    encClose(apdu, 4);
    encClose(apdu, 1);

    // Object 5: AnalogValue setpoint & limits
    encCtxOid(apdu, 0, 2, 1 + (c % 32));
    encOpen(apdu, 1);
    encCtxUnsigned(apdu, 2, 77); // ObjectName
    encOpen(apdu, 4);
    encCharStringUtf8(apdu, `AV-Zone-Setpoint-${1 + (c % 32)}-Building-North`);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 85); // PresentValue
    encOpen(apdu, 4);
    encReal(apdu, 21.0 + (c % 12) * 0.5);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 45); // HighLimit
    encOpen(apdu, 4);
    encReal(apdu, 28.0);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 59); // LowLimit
    encOpen(apdu, 4);
    encReal(apdu, 16.0);
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 25); // Deadband
    encOpen(apdu, 4);
    encReal(apdu, 0.5);
    encClose(apdu, 4);
    encClose(apdu, 1);

    // Object 6: MultiStateValue with StateText array
    encCtxOid(apdu, 0, 19, msvInst);
    encOpen(apdu, 1);
    encCtxUnsigned(apdu, 2, 85);
    encOpen(apdu, 4);
    encUnsigned(apdu, 1 + (c % 4));
    encClose(apdu, 4);
    encCtxUnsigned(apdu, 2, 110); // StateText
    encOpen(apdu, 4);
    encCharStringUtf8(apdu, "Unoccupied-Night-Setback");
    encCharStringUtf8(apdu, "Occupied-Comfort-Mode");
    encCharStringUtf8(apdu, "Standby-Eco-Ventilation");
    encCharStringUtf8(apdu, "Manual-Override-Purge");
    encClose(apdu, 4);
    encClose(apdu, 1);

    const npdu = buildNpdu({ src: { net: snet, addr: smac } }, apdu);
    frames.push(wrapBvlc(0x0a, npdu));
  }

  // 9. DistributeBroadcastToNetwork + Rich Unconfirmed COVNotification (5 properties)
  {
    const apdu = [0x10, 0x02];
    encCtxUnsigned(apdu, 0, 10 + (c % 50));
    encCtxOid(apdu, 1, 8, devInst);
    encCtxOid(apdu, 2, 0, aiInst);
    encCtxUnsigned(apdu, 3, 600 + c * 5);
    encOpen(apdu, 4);
    // Prop 1: PresentValue + priority
    encCtxUnsigned(apdu, 0, 85);
    encOpen(apdu, 2);
    encReal(apdu, 22.0 + (pick(100) * 0.1));
    encClose(apdu, 2);
    encCtxUnsigned(apdu, 3, 8);
    // Prop 2: StatusFlags (with array index on even cycles)
    encCtxUnsigned(apdu, 0, 111);
    if (c % 2 === 0) encCtxUnsigned(apdu, 1, 0);
    encOpen(apdu, 2);
    encBitString(apdu, 4, [(pick(8) << 4) & 0xf0]);
    encClose(apdu, 2);
    // Prop 3: Description (UTF-8)
    encCtxUnsigned(apdu, 0, 28);
    encOpen(apdu, 2);
    encCharStringUtf8(apdu, ZONE_NAMES[(c + 1) % ZONE_NAMES.length]);
    encClose(apdu, 2);
    // Prop 4: Reliability
    encCtxUnsigned(apdu, 0, 103);
    encOpen(apdu, 2);
    encEnumerated(apdu, 0);
    encClose(apdu, 2);
    // Prop 5: Timestamp (Date + Time)
    encCtxUnsigned(apdu, 0, 130);
    encOpen(apdu, 2);
    encDate(apdu, 2026, 1 + (c % 12), 1 + (c % 28), 1 + (c % 7));
    encTime(apdu, c % 24, (c * 5) % 60, (c * 11) % 60, 0);
    encClose(apdu, 2);
    encClose(apdu, 4);
    const npdu = buildNpdu({}, apdu);
    frames.push(wrapBvlc(0x09, npdu));
  }

  // 10. OriginalUnicastNpdu + Confirmed COVNotification (3 properties)
  {
    const apdu = [0x02, 0x35, (invokeBase + 5) & 0xff, 1];
    encCtxUnsigned(apdu, 0, 99 + c);
    encCtxOid(apdu, 1, 8, devInst);
    encCtxOid(apdu, 2, 19, msvInst);
    encCtxUnsigned(apdu, 3, 1200);
    encOpen(apdu, 4);
    encCtxUnsigned(apdu, 0, 85);
    encOpen(apdu, 2);
    encUnsigned(apdu, 1 + (c % 4));
    encClose(apdu, 2);
    encCtxUnsigned(apdu, 0, 110); // StateText
    encOpen(apdu, 2);
    encCharStringUtf8(apdu, ["Unoccupied", "Occupied", "Standby", "Bypass"][c % 4]);
    encClose(apdu, 2);
    encCtxUnsigned(apdu, 0, 111);
    encOpen(apdu, 2);
    encBitString(apdu, 4, [0x00]);
    encClose(apdu, 2);
    encClose(apdu, 4);
    const npdu = buildNpdu({ expectingReply: true }, apdu);
    frames.push(wrapBvlc(0x0a, npdu));
  }

  // 11. ForwardedNpdu + Unconfirmed TimeSynchronization / UTCTimeSynchronization
  {
    const apdu = [0x10, c % 2 === 0 ? 0x06 : 0x09];
    if (c % 8 === 0) {
      encDate(apdu, 255, 255, 255, 255);
      encTime(apdu, 255, 255, 255, 255);
    } else {
      encDate(apdu, 2026, 1 + (c % 12), 1 + (c % 28), 1 + (c % 7));
      encTime(apdu, c % 24, (c * 3) % 60, (c * 9) % 60, (c * 5) % 100);
    }
    const npdu = buildNpdu({ dest: { net: 0xffff, addr: [] }, hop: 255 }, apdu);
    frames.push(wrapBvlc(0x04, npdu, originIp));
  }

  // 12. OriginalUnicastNpdu + Segmented ComplexAck ReadProperty (Trend batch: 24 Doubles + 24 Signed ints)
  {
    const apdu = [0x3c, (invokeBase + 6) & 0xff, c % 8, 16, 12]; // SEG=1, MOR=1
    encCtxOid(apdu, 0, 20, 1 + (c % 16)); // TrendLog
    encCtxUnsigned(apdu, 1, 131); // LogBuffer
    encOpen(apdu, 3);
    for (let k = 0; k < 24; k++) {
      encDouble(apdu, -40.5 + c * 1.25 + k * 0.375);
      encSigned(apdu, -100000 + c * 777 - k * 12345);
    }
    encClose(apdu, 3);
    const npdu = buildNpdu({}, apdu);
    frames.push(wrapBvlc(0x0a, npdu));
  }

  // 13. OriginalUnicastNpdu + SegmentAck PDU (type 4)
  {
    const pdu0 = 0x40 | ((c % 3 === 0 ? 0x02 : 0) | (c % 2 === 0 ? 0x01 : 0));
    const apdu = [pdu0, (invokeBase + 6) & 0xff, c % 8, 16];
    const npdu = buildNpdu({}, apdu);
    frames.push(wrapBvlc(0x0a, npdu));
  }

  // 14. OriginalUnicastNpdu + Error PDU (type 5) / Reject PDU (type 6) / Abort PDU (type 7)
  {
    let apdu;
    if (c % 3 === 0) {
      apdu = [0x50, (invokeBase + 7) & 0xff, 12];
      encEnumerated(apdu, c % 8);
      encEnumerated(apdu, 25 + (c % 20));
    } else if (c % 3 === 1) {
      apdu = [0x60, (invokeBase + 7) & 0xff, c % 11];
    } else {
      apdu = [0x70 | (c & 1), (invokeBase + 7) & 0xff, c % 12];
    }
    const npdu = buildNpdu({}, apdu);
    frames.push(wrapBvlc(0x0a, npdu));
  }

  // 15. OriginalBroadcastNpdu + Network Layer Message (WhoIsRouter / IAmRouter / WhatIsNetworkNumber / NetworkNumberIs)
  {
    let netPayload;
    if (c % 4 === 0) netPayload = [0x00, (dnet >>> 8) & 0xff, dnet & 0xff];
    else if (c % 4 === 1) netPayload = [0x01, (dnet >>> 8) & 0xff, dnet & 0xff, (snet >>> 8) & 0xff, snet & 0xff, 0x01, 0x90, 0x02, 0x58];
    else if (c % 4 === 2) netPayload = [0x12];
    else netPayload = [0x13, (snet >>> 8) & 0xff, snet & 0xff, 0x01];
    const npdu = buildNpdu({ isNetMsg: true }, netPayload);
    frames.push(wrapBvlc(0x0b, npdu));
  }

  // 16. BVLC Control Frame (BVLC-Result 0x00 or Register-Foreign-Device 0x05)
  {
    if (c % 2 === 0) {
      frames.push(wrapBvlc(0x00, [0x00, (c % 4) * 0x10]));
    } else {
      const ttl = 120 + (c % 10) * 60;
      frames.push(wrapBvlc(0x05, [(ttl >>> 8) & 0xff, ttl & 0xff]));
    }
  }
}

const maxFrame = frames.reduce((m, f) => Math.max(m, f.length), 0);
const totalBytes = frames.reduce((acc, f) => acc + f.length, 0);
const fixture = Buffer.allocUnsafe(totalBytes);
let off = 0;
for (const f of frames) {
  for (let i = 0; i < f.length; i++) fixture[off++] = f[i];
}
writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// Independent JS Wire-Level FNV-1a 64-bit Oracle (parses fixture.bin from scratch)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

const mix = (h, v) => ((h ^ BigInt.asUintN(64, BigInt(v))) * FNV_PRIME) & MASK64;
function foldBytes(h, buf, start, end) {
  for (let i = start; i < end; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function foldSlice(h, buf, start, end) {
  return foldBytes(mix(h, end - start), buf, start, end);
}

function decTag(buf, pos) {
  const b0 = buf[pos++];
  const isCtx = (b0 & 0x08) !== 0;
  let num = (b0 >>> 4) & 0x0f;
  if (num === 0x0f) num = buf[pos++];
  const lvt = b0 & 0x07;
  if (lvt === 6) return { isCtx, num, kind: "open", len: 0, next: pos };
  if (lvt === 7) return { isCtx, num, kind: "close", len: 0, next: pos };
  let len = lvt;
  if (lvt === 5) {
    const lb = buf[pos++];
    if (lb < 254) len = lb;
    else if (lb === 254) { len = (buf[pos] << 8) | buf[pos + 1]; pos += 2; }
    else { len = buf.readUInt32BE(pos); pos += 4; }
  }
  return { isCtx, num, kind: "prim", len, next: pos };
}

function decU64(buf, s, e) {
  let v = 0n;
  for (let i = s; i < e; i++) v = (v << 8n) | BigInt(buf[i]);
  return v;
}
function decI64(buf, s, e) {
  let v = (buf[s] & 0x80) ? -1n : 0n;
  for (let i = s; i < e; i++) v = (v << 8n) | BigInt(buf[i]);
  return BigInt.asUintN(64, v);
}
function foldOid(h, packed) {
  return mix(mix(h, (packed >>> 22) & 0x3ff), packed & 0x3fffff);
}

function decAndFoldAppValue(h, buf, pos) {
  const t = decTag(buf, pos);
  if (t.isCtx || t.kind !== "prim") throw new Error("expected app primitive");
  const s = t.next;
  switch (t.num) {
    case 0: return [mix(h, 0), s];
    case 1: return [mix(mix(h, 1), t.len ? 1 : 0), s];
    case 2: return [mix(mix(h, 2), decU64(buf, s, s + t.len)), s + t.len];
    case 3: return [mix(mix(h, 3), decI64(buf, s, s + t.len)), s + t.len];
    case 4: return [mix(mix(h, 4), buf.readUInt32BE(s)), s + 4];
    case 5: return [mix(mix(h, 5), buf.readBigUInt64BE(s)), s + 8];
    case 6: return [foldSlice(mix(h, 6), buf, s, s + t.len), s + t.len];
    case 7: {
      const cs = buf[s];
      let cp = 0;
      let dstart = s + 1;
      if (cs === 1) { cp = buf.readUInt16BE(s + 1); dstart = s + 3; }
      h = mix(mix(mix(h, 7), cs), cp);
      return [foldSlice(h, buf, dstart, s + t.len), s + t.len];
    }
    case 8: {
      const unused = buf[s];
      const octLen = t.len - 1;
      const bitLen = octLen === 0 ? 0 : octLen * 8 - unused;
      h = mix(mix(h, 8), bitLen);
      for (let bi = 0; bi < bitLen; bi++) {
        const bit = (buf[s + 1 + (bi >>> 3)] >>> (7 - (bi & 7))) & 1;
        h = mix(h, bit);
      }
      return [h, s + t.len];
    }
    case 9: return [mix(mix(h, 9), decU64(buf, s, s + t.len)), s + t.len];
    case 10: {
      const yo = buf[s];
      const year = yo === 0xff ? 255 : 1900 + yo;
      h = mix(mix(mix(mix(mix(h, 10), year), buf[s + 1]), buf[s + 2]), buf[s + 3]);
      return [h, s + 4];
    }
    case 11: {
      h = mix(mix(mix(mix(mix(h, 11), buf[s]), buf[s + 1]), buf[s + 2]), buf[s + 3]);
      return [h, s + 4];
    }
    case 12: return [foldOid(mix(h, 12), buf.readUInt32BE(s)), s + 4];
    default: throw new Error(`unexpected app tag ${t.num}`);
  }
}

function foldAppValuesUntilClose(h, buf, pos, end, closeNum) {
  let count = 0;
  while (pos < end) {
    const peek = decTag(buf, pos);
    if (peek.isCtx && peek.kind === "close" && peek.num === closeNum) {
      return [mix(h, count), peek.next];
    }
    [h, pos] = decAndFoldAppValue(h, buf, pos);
    count++;
  }
  throw new Error(`missing closing tag ${closeNum}`);
}

function foldCov(h, buf, pos, end) {
  let t = decTag(buf, pos);
  h = mix(h, decU64(buf, t.next, t.next + t.len)); pos = t.next + t.len;
  t = decTag(buf, pos);
  h = foldOid(h, buf.readUInt32BE(t.next)); pos = t.next + 4;
  t = decTag(buf, pos);
  h = foldOid(h, buf.readUInt32BE(t.next)); pos = t.next + 4;
  t = decTag(buf, pos);
  h = mix(h, decU64(buf, t.next, t.next + t.len)); pos = t.next + t.len;
  t = decTag(buf, pos);
  pos = t.next;
  let propCount = 0;
  while (pos < end) {
    const p = decTag(buf, pos);
    if (p.isCtx && p.kind === "close" && p.num === 4) { pos = p.next; break; }
    h = mix(h, decU64(buf, p.next, p.next + p.len)); pos = p.next + p.len;
    let nx = decTag(buf, pos);
    if (nx.isCtx && nx.kind === "prim" && nx.num === 1) {
      h = mix(mix(h, 1), decU64(buf, nx.next, nx.next + nx.len));
      pos = nx.next + nx.len;
      nx = decTag(buf, pos);
    } else {
      h = mix(h, 0);
    }
    [h, pos] = foldAppValuesUntilClose(h, buf, nx.next, end, 2);
    if (pos < end) {
      const pr = decTag(buf, pos);
      if (pr.isCtx && pr.kind === "prim" && pr.num === 3) {
        h = mix(mix(h, 1), decU64(buf, pr.next, pr.next + pr.len));
        pos = pr.next + pr.len;
      } else {
        h = mix(h, 0);
      }
    } else {
      h = mix(h, 0);
    }
    propCount++;
  }
  return mix(h, propCount);
}

function oracleOneCall(buf) {
  let h = FNV_OFFSET;
  let pos = 0;
  let frameCount = 0;
  while (pos < buf.length) {
    const btype = buf[pos];
    const func = buf[pos + 1];
    const flen = buf.readUInt16BE(pos + 2);
    const fend = pos + flen;
    h = mix(mix(mix(h, btype), func), flen);

    let npduStart = -1;
    if (func === 0x00 || func === 0x05) {
      h = mix(h, buf.readUInt16BE(pos + 4));
    } else if (func === 0x04) {
      h = foldSlice(h, buf, pos + 4, pos + 10);
      npduStart = pos + 10;
    } else if (func === 0x09 || func === 0x0a || func === 0x0b) {
      npduStart = pos + 4;
    } else {
      throw new Error(`unexpected bvlc func ${func}`);
    }

    if (npduStart >= 0) {
      let np = npduStart;
      const ver = buf[np++];
      const ctrl = buf[np++];
      h = mix(mix(h, ver), ctrl);
      const isNet = (ctrl & 0x80) !== 0;
      const hasDest = (ctrl & 0x20) !== 0;
      const hasSrc = (ctrl & 0x08) !== 0;
      if (hasDest) {
        const dn = buf.readUInt16BE(np); np += 2;
        const dl = buf[np++];
        h = foldSlice(mix(mix(h, 1), dn), buf, np, np + dl);
        np += dl;
      } else {
        h = mix(h, 0);
      }
      if (hasSrc) {
        const sn = buf.readUInt16BE(np); np += 2;
        const sl = buf[np++];
        h = foldSlice(mix(mix(h, 1), sn), buf, np, np + sl);
        np += sl;
      } else {
        h = mix(h, 0);
      }
      if (hasDest) {
        h = mix(mix(h, 1), buf[np++]);
      } else {
        h = mix(h, 0);
      }

      if (isNet) {
        h = mix(h, 0x100);
        const mt = buf[np++];
        h = mix(h, mt);
        h = foldSlice(h, buf, np, fend);
      } else {
        h = mix(h, 0x200);
        const pdu0 = buf[np++];
        const pduType = (pdu0 >>> 4) & 0x0f;
        h = mix(h, pduType);
        if (pduType === 0) {
          const seg = (pdu0 & 0x08) !== 0;
          const more = (pdu0 & 0x04) !== 0;
          const sa = (pdu0 & 0x02) !== 0;
          const mi = buf[np++];
          const inv = buf[np++];
          h = mix(mix(mix(h, seg ? 1 : 0), more ? 1 : 0), sa ? 1 : 0);
          h = mix(mix(mix(h, (mi >>> 4) & 7), mi & 0x0f), inv);
          if (seg) { h = mix(mix(mix(mix(h, 1), buf[np++]), 1), buf[np++]); }
          else { h = mix(mix(h, 0), 0); }
          const sc = buf[np++];
          h = mix(h, sc);
          if (sc === 12) {
            let t = decTag(buf, np);
            h = foldOid(h, buf.readUInt32BE(t.next)); np = t.next + 4;
            t = decTag(buf, np);
            h = mix(h, decU64(buf, t.next, t.next + t.len)); np = t.next + t.len;
            if (np < fend) {
              t = decTag(buf, np);
              h = mix(mix(h, 1), decU64(buf, t.next, t.next + t.len));
            } else h = mix(h, 0);
          } else if (sc === 15) {
            let t = decTag(buf, np);
            h = foldOid(h, buf.readUInt32BE(t.next)); np = t.next + 4;
            t = decTag(buf, np);
            h = mix(h, decU64(buf, t.next, t.next + t.len)); np = t.next + t.len;
            let nx = decTag(buf, np);
            if (nx.isCtx && nx.kind === "prim" && nx.num === 2) {
              h = mix(mix(h, 1), decU64(buf, nx.next, nx.next + nx.len));
              np = nx.next + nx.len;
              nx = decTag(buf, np);
            } else h = mix(h, 0);
            [h, np] = foldAppValuesUntilClose(h, buf, nx.next, fend, 3);
            if (np < fend) {
              const pr = decTag(buf, np);
              h = mix(mix(h, 1), decU64(buf, pr.next, pr.next + pr.len));
            } else h = mix(h, 0);
          } else if (sc === 1) {
            h = foldCov(h, buf, np, fend);
          } else {
            h = foldSlice(h, buf, np, fend);
          }
        } else if (pduType === 1) {
          const sc = buf[np++];
          h = mix(h, sc);
          if (sc === 8) {
            if (np < fend) {
              let t = decTag(buf, np);
              h = mix(mix(h, 1), decU64(buf, t.next, t.next + t.len)); np = t.next + t.len;
              t = decTag(buf, np);
              h = mix(mix(h, 1), decU64(buf, t.next, t.next + t.len));
            } else {
              h = mix(mix(h, 0), 0);
            }
          } else if (sc === 0) {
            let t = decTag(buf, np); h = foldOid(h, buf.readUInt32BE(t.next)); np = t.next + 4;
            t = decTag(buf, np); h = mix(h, decU64(buf, t.next, t.next + t.len)); np = t.next + t.len;
            t = decTag(buf, np); h = mix(h, decU64(buf, t.next, t.next + t.len)); np = t.next + t.len;
            t = decTag(buf, np); h = mix(h, decU64(buf, t.next, t.next + t.len));
          } else if (sc === 2) {
            h = foldCov(h, buf, np, fend);
          } else if (sc === 6 || sc === 9) {
            const yo = buf[np + 1];
            const yr = yo === 0xff ? 255 : 1900 + yo;
            h = mix(mix(mix(mix(h, yr), buf[np + 2]), buf[np + 3]), buf[np + 4]);
            h = mix(mix(mix(mix(h, buf[np + 6]), buf[np + 7]), buf[np + 8]), buf[np + 9]);
          } else {
            h = foldSlice(h, buf, np, fend);
          }
        } else if (pduType === 2) {
          h = mix(mix(h, buf[np++]), buf[np++]);
        } else if (pduType === 3) {
          const seg = (pdu0 & 0x08) !== 0;
          const more = (pdu0 & 0x04) !== 0;
          const inv = buf[np++];
          h = mix(mix(mix(h, seg ? 1 : 0), more ? 1 : 0), inv);
          if (seg) { h = mix(mix(mix(mix(h, 1), buf[np++]), 1), buf[np++]); }
          else { h = mix(mix(h, 0), 0); }
          const sc = buf[np++];
          h = mix(h, sc);
          if (sc === 12) {
            let t = decTag(buf, np);
            h = foldOid(h, buf.readUInt32BE(t.next)); np = t.next + 4;
            t = decTag(buf, np);
            h = mix(h, decU64(buf, t.next, t.next + t.len)); np = t.next + t.len;
            let nx = decTag(buf, np);
            if (nx.isCtx && nx.kind === "prim" && nx.num === 2) {
              h = mix(mix(h, 1), decU64(buf, nx.next, nx.next + nx.len));
              np = nx.next + nx.len;
              nx = decTag(buf, np);
            } else h = mix(h, 0);
            [h, np] = foldAppValuesUntilClose(h, buf, nx.next, fend, 3);
          } else if (sc === 14) {
            let objCount = 0;
            while (np < fend) {
              let t = decTag(buf, np);
              h = foldOid(h, buf.readUInt32BE(t.next)); np = t.next + 4;
              t = decTag(buf, np);
              np = t.next;
              let prCount = 0;
              while (np < fend) {
                const p = decTag(buf, np);
                if (p.isCtx && p.kind === "close" && p.num === 1) { np = p.next; break; }
                h = mix(h, decU64(buf, p.next, p.next + p.len)); np = p.next + p.len;
                let nx = decTag(buf, np);
                if (nx.isCtx && nx.kind === "prim" && nx.num === 3) {
                  h = mix(mix(h, 1), decU64(buf, nx.next, nx.next + nx.len));
                  np = nx.next + nx.len;
                  nx = decTag(buf, np);
                } else h = mix(h, 0);
                if (nx.num === 4) {
                  h = mix(h, 1);
                  [h, np] = foldAppValuesUntilClose(h, buf, nx.next, fend, 4);
                } else if (nx.num === 5) {
                  let ep = nx.next;
                  const ec = decTag(buf, ep);
                  const ecv = decU64(buf, ec.next, ec.next + ec.len); ep = ec.next + ec.len;
                  const cd = decTag(buf, ep);
                  const cdv = decU64(buf, cd.next, cd.next + cd.len); ep = cd.next + cd.len;
                  const cl = decTag(buf, ep);
                  np = cl.next;
                  h = mix(mix(mix(h, 2), ecv), cdv);
                } else throw new Error(`bad rpm tag ${nx.num}`);
                prCount++;
              }
              h = mix(h, prCount);
              objCount++;
            }
            h = mix(h, objCount);
          } else {
            h = foldSlice(h, buf, np, fend);
          }
        } else if (pduType === 4) {
          h = mix(mix(mix(mix(mix(h, (pdu0 & 2) ? 1 : 0), (pdu0 & 1) ? 1 : 0), buf[np++]), buf[np++]), buf[np++]);
        } else if (pduType === 5) {
          const inv = buf[np++];
          const sc = buf[np++];
          const ec = decTag(buf, np);
          const ecv = decU64(buf, ec.next, ec.next + ec.len); np = ec.next + ec.len;
          const cd = decTag(buf, np);
          const cdv = decU64(buf, cd.next, cd.next + cd.len);
          h = mix(mix(mix(mix(h, inv), sc), ecv), cdv);
        } else if (pduType === 6) {
          h = mix(mix(h, buf[np++]), buf[np++]);
        } else if (pduType === 7) {
          h = mix(mix(mix(h, pdu0 & 1), buf[np++]), buf[np++]);
        }
      }
    }

    pos = fend;
    frameCount++;
  }
  h = mix(h, frameCount);
  if (h === REJECTED) h ^= 1n;
  return { frameCount, checksum: h };
}

const sha256 = createHash("sha256").update(fixture).digest("hex");
const { frameCount, checksum } = oracleOneCall(fixture);
console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB), frames=${frameCount}, max_frame=${maxFrame}B`);
console.log(`SHA-256: ${sha256}`);
console.log(`FNV-1a64: 0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);
