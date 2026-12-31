#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 148-modbus-wire.
// Generates 1,500 realistic Modbus request frames (600 TCP, 600 RTU, 300 ASCII)
// framed as (proto: u8 [0=TCP, 1=RTU, 2=ASCII], len: u16_be, frame_bytes),
// exercising FC01, FC02, FC03, FC04, FC05, FC06, FC0F, FC10 plus Exception PDUs
// (IllegalFunction 0x01, IllegalDataAddress 0x02, IllegalDataValue 0x03)
// with interleaved writes followed by reads over a shared 1,000-slot PLC storage.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

const UNIT_ID = 1;
const STORAGE_SIZE = 1000;
const PROTO_TCP = 0;
const PROTO_RTU = 1;
const PROTO_ASCII = 2;

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;

// Deterministic PRNG (xorshift32)
let rngState = 0x148a_b0d5 >>> 0;
function nextU32() {
  let x = rngState;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}
function nextRange(min, maxInclusive) {
  return min + (nextU32() % (maxInclusive - min + 1));
}

// Independent CRC-16/MODBUS (bit-by-bit reference, poly 0xA001, init 0xFFFF)
function crc16Modbus(bytes) {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc & 1) !== 0 ? ((crc >>> 1) ^ 0xa001) : (crc >>> 1);
    }
  }
  return crc & 0xffff;
}

// Independent LRC (two's complement of byte sum mod 256)
function lrcModbus(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) {
    sum = (sum + bytes[i]) & 0xff;
  }
  return (256 - sum) & 0xff;
}

const HEX_UPPER = "0123456789ABCDEF";
function encodeAsciiWire(bodyWithLrc) {
  const out = new Uint8Array(bodyWithLrc.length * 2 + 3);
  out[0] = 0x3a; // ':'
  let p = 1;
  for (let i = 0; i < bodyWithLrc.length; i++) {
    const b = bodyWithLrc[i];
    out[p++] = HEX_UPPER.charCodeAt((b >>> 4) & 0x0f);
    out[p++] = HEX_UPPER.charCodeAt(b & 0x0f);
  }
  out[p++] = 0x0d;
  out[p++] = 0x0a;
  return out;
}

function decodeAsciiWire(ascii) {
  if (ascii.length < 5 || ascii[0] !== 0x3a || ascii[ascii.length - 2] !== 0x0d || ascii[ascii.length - 1] !== 0x0a) {
    throw new Error("Invalid ASCII framing");
  }
  const hexLen = ascii.length - 3;
  if ((hexLen & 1) !== 0) throw new Error("Odd ASCII hex length");
  const out = new Uint8Array(hexLen >>> 1);
  for (let i = 0; i < out.length; i++) {
    const hi = parseHexUpper(ascii[1 + i * 2]);
    const lo = parseHexUpper(ascii[2 + i * 2]);
    out[i] = (hi << 4) | lo;
  }
  return out;
}

function parseHexUpper(ch) {
  if (ch >= 48 && ch <= 57) return ch - 48;
  if (ch >= 65 && ch <= 70) return ch - 55;
  throw new Error(`Invalid hex byte ${ch}`);
}

function wrapRequest(proto, trId, unitId, pdu) {
  if (proto === PROTO_TCP) {
    const out = new Uint8Array(7 + pdu.length);
    const len = 1 + pdu.length;
    out[0] = (trId >>> 8) & 0xff;
    out[1] = trId & 0xff;
    out[2] = 0;
    out[3] = 0;
    out[4] = (len >>> 8) & 0xff;
    out[5] = len & 0xff;
    out[6] = unitId;
    out.set(pdu, 7);
    return out;
  }
  if (proto === PROTO_RTU) {
    const body = new Uint8Array(1 + pdu.length);
    body[0] = unitId;
    body.set(pdu, 1);
    const crc = crc16Modbus(body);
    const out = new Uint8Array(body.length + 2);
    out.set(body, 0);
    out[body.length] = crc & 0xff;
    out[body.length + 1] = (crc >>> 8) & 0xff;
    return out;
  }
  const body = new Uint8Array(1 + pdu.length);
  body[0] = unitId;
  body.set(pdu, 1);
  const lrc = lrcModbus(body);
  const withLrc = new Uint8Array(body.length + 1);
  withLrc.set(body, 0);
  withLrc[body.length] = lrc;
  return encodeAsciiWire(withLrc);
}

function wrapResponseBody(proto, trId, body) {
  if (proto === PROTO_TCP) {
    const out = new Uint8Array(6 + body.length);
    out[0] = (trId >>> 8) & 0xff;
    out[1] = trId & 0xff;
    out[2] = 0;
    out[3] = 0;
    out[4] = (body.length >>> 8) & 0xff;
    out[5] = body.length & 0xff;
    out.set(body, 6);
    return out;
  }
  if (proto === PROTO_RTU) {
    const crc = crc16Modbus(body);
    const out = new Uint8Array(body.length + 2);
    out.set(body, 0);
    out[body.length] = crc & 0xff;
    out[body.length + 1] = (crc >>> 8) & 0xff;
    return out;
  }
  const lrc = lrcModbus(body);
  const withLrc = new Uint8Array(body.length + 1);
  withLrc.set(body, 0);
  withLrc[body.length] = lrc;
  return encodeAsciiWire(withLrc);
}

// Build 1,500 requests: 600 TCP, 600 RTU, 300 ASCII (interleaved cyclically in groups of 5:
// TCP, RTU, TCP, RTU, ASCII -> 300 cycles * 5 = 1,500 frames => exact 600 TCP, 600 RTU, 300 ASCII).
const frames = [];
let trId = 1;
const fcCounts = Object.create(null);

function makePduForStep(idx, proto) {
  // Rich realistic PLC traffic pattern: writes immediately followed by reads on overlapping ranges,
  // sized so total fixture.bin lands squarely in ~150-170 KiB and all payloads stay within
  // rmodbus 0.13.0 buffer bounds (MBAP length <= 250, ASCII decoded binary <= 254).
  const slot = idx % 20;
  const maxWriteRegs = proto === PROTO_ASCII ? 110 : 120;
  const minWriteRegs = proto === PROTO_ASCII ? 76 : 86;
  const maxReadRegs = proto === PROTO_ASCII ? 110 : 120;

  // Periodic exception probes (~3% of traffic) matching both spec and rmodbus 0.13.0
  if (idx % 50 === 49) {
    const kind = ((idx / 50) | 0) % 3;
    if (kind === 0) {
      // IllegalDataAddress (0x02): FC03 OOB address
      fcCounts["EXC_02"] = (fcCounts["EXC_02"] || 0) + 1;
      return Uint8Array.from([0x03, 0x03, 0xE4, 0x00, 0x0A]); // start=996, qty=10 (> 1000)
    }
    if (kind === 1) {
      // IllegalDataValue (0x03): FC05 invalid coil value 0x1234
      fcCounts["EXC_03"] = (fcCounts["EXC_03"] || 0) + 1;
      return Uint8Array.from([0x05, 0x00, 0x05, 0x12, 0x34]);
    }
    // IllegalFunction (0x01): unknown FC 0x42
    fcCounts["EXC_01"] = (fcCounts["EXC_01"] || 0) + 1;
    return Uint8Array.from([0x42, 0x00, 0x00, 0x00, 0x01]);
  }

  switch (slot) {
    case 0:
    case 4:
    case 8:
    case 12:
    case 16:
    case 18: {
      // FC10 WriteMultipleRegisters (bulk PLC setpoint/recipe writes, minWriteRegs..maxWriteRegs regs)
      const qty = nextRange(minWriteRegs, maxWriteRegs);
      const start = nextRange(0, STORAGE_SIZE - qty);
      const bc = qty * 2;
      const pdu = new Uint8Array(6 + bc);
      pdu[0] = 0x10;
      pdu[1] = (start >>> 8) & 0xff;
      pdu[2] = start & 0xff;
      pdu[3] = (qty >>> 8) & 0xff;
      pdu[4] = qty & 0xff;
      pdu[5] = bc;
      for (let i = 0; i < qty; i++) {
        const v = nextU32() & 0xffff;
        pdu[6 + i * 2] = (v >>> 8) & 0xff;
        pdu[7 + i * 2] = v & 0xff;
      }
      fcCounts["FC10"] = (fcCounts["FC10"] || 0) + 1;
      return pdu;
    }
    case 1:
    case 5:
    case 9:
    case 13:
    case 17: {
      // FC03 ReadHoldingRegisters (reads back freshly written ranges)
      const qty = nextRange(16, maxReadRegs);
      const start = nextRange(0, STORAGE_SIZE - qty);
      fcCounts["FC03"] = (fcCounts["FC03"] || 0) + 1;
      return Uint8Array.from([
        0x03, (start >>> 8) & 0xff, start & 0xff, (qty >>> 8) & 0xff, qty & 0xff,
      ]);
    }
    case 2:
    case 10:
    case 14: {
      // FC0F WriteMultipleCoils (bulk actuator bank writes, 560..960 coils => 70..120 bytes)
      const qty = nextRange(560, 960);
      const start = nextRange(0, STORAGE_SIZE - qty);
      const bc = (qty + 7) >>> 3;
      const pdu = new Uint8Array(6 + bc);
      pdu[0] = 0x0f;
      pdu[1] = (start >>> 8) & 0xff;
      pdu[2] = start & 0xff;
      pdu[3] = (qty >>> 8) & 0xff;
      pdu[4] = qty & 0xff;
      pdu[5] = bc;
      for (let i = 0; i < bc; i++) {
        pdu[6 + i] = nextU32() & 0xff;
      }
      fcCounts["FC0F"] = (fcCounts["FC0F"] || 0) + 1;
      return pdu;
    }
    case 3:
    case 11: {
      // FC01 ReadCoils
      const qty = nextRange(32, 760);
      const start = nextRange(0, STORAGE_SIZE - qty);
      fcCounts["FC01"] = (fcCounts["FC01"] || 0) + 1;
      return Uint8Array.from([
        0x01, (start >>> 8) & 0xff, start & 0xff, (qty >>> 8) & 0xff, qty & 0xff,
      ]);
    }
    case 6:
    case 15: {
      // FC04 ReadInputRegisters (sensor telemetry reads)
      const qty = nextRange(12, maxReadRegs);
      const start = nextRange(0, STORAGE_SIZE - qty);
      fcCounts["FC04"] = (fcCounts["FC04"] || 0) + 1;
      return Uint8Array.from([
        0x04, (start >>> 8) & 0xff, start & 0xff, (qty >>> 8) & 0xff, qty & 0xff,
      ]);
    }
    case 7: {
      // FC02 ReadDiscreteInputs (limit switch / alarm reads)
      const qty = nextRange(48, 800);
      const start = nextRange(0, STORAGE_SIZE - qty);
      fcCounts["FC02"] = (fcCounts["FC02"] || 0) + 1;
      return Uint8Array.from([
        0x02, (start >>> 8) & 0xff, start & 0xff, (qty >>> 8) & 0xff, qty & 0xff,
      ]);
    }
    case 19: {
      // Alternate FC05 WriteSingleCoil and FC06 WriteSingleRegister
      if (((idx / 20) | 0) % 2 === 0) {
        const addr = nextRange(0, STORAGE_SIZE - 1);
        const on = (nextU32() & 1) === 1;
        fcCounts["FC05"] = (fcCounts["FC05"] || 0) + 1;
        return Uint8Array.from([0x05, (addr >>> 8) & 0xff, addr & 0xff, on ? 0xff : 0x00, 0x00]);
      }
      const addr = nextRange(0, STORAGE_SIZE - 1);
      const val = nextU32() & 0xffff;
      fcCounts["FC06"] = (fcCounts["FC06"] || 0) + 1;
      return Uint8Array.from([0x06, (addr >>> 8) & 0xff, addr & 0xff, (val >>> 8) & 0xff, val & 0xff]);
    }
    default:
      throw new Error(`Unhandled slot ${slot}`);
  }
}

const PROTO_PATTERN = [PROTO_TCP, PROTO_RTU, PROTO_TCP, PROTO_RTU, PROTO_ASCII];
const protoCounts = [0, 0, 0];

for (let i = 0; i < 1500; i++) {
  const proto = PROTO_PATTERN[i % 5];
  protoCounts[proto]++;
  const pdu = makePduForStep(i, proto);
  const tid = proto === PROTO_TCP ? (trId++ & 0xffff) : 0;
  const wire = wrapRequest(proto, tid, UNIT_ID, pdu);
  frames.push({ proto, wire });
}

let totalLen = 0;
for (const f of frames) {
  totalLen += 3 + f.wire.length;
}

const fixture = new Uint8Array(totalLen);
let off = 0;
for (const f of frames) {
  fixture[off++] = f.proto;
  fixture[off++] = (f.wire.length >>> 8) & 0xff;
  fixture[off++] = f.wire.length & 0xff;
  fixture.set(f.wire, off);
  off += f.wire.length;
}

writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (computes exact expected FNV-1a 64-bit checksum)
// ---------------------------------------------------------------------------

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}
function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function oracleOneCall(data) {
  const coils = new Uint8Array(STORAGE_SIZE);
  const discretes = new Uint8Array(STORAGE_SIZE);
  const holdings = new Uint16Array(STORAGE_SIZE);
  const inputs = new Uint16Array(STORAGE_SIZE);
  for (let i = 0; i < STORAGE_SIZE; i++) {
    coils[i] = ((i * 7 + 3) % 5) < 2 ? 1 : 0;
    discretes[i] = ((i * 11 + 5) % 7) < 3 ? 1 : 0;
    holdings[i] = (i * 257 + 0x1357) & 0xffff;
    inputs[i] = (i * 521 + 0x2468) & 0xffff;
  }

  let h = FNV_OFFSET;
  let pos = 0;
  let count = 0;
  let totalRespBytes = 0;

  while (pos < data.length) {
    const proto = data[pos];
    const len = (data[pos + 1] << 8) | data[pos + 2];
    pos += 3;
    const req = data.subarray(pos, pos + len);
    pos += len;

    let trIdVal = 0;
    let adu;
    if (proto === PROTO_TCP) {
      trIdVal = (req[0] << 8) | req[1];
      const pid = (req[2] << 8) | req[3];
      const mlen = (req[4] << 8) | req[5];
      if (pid !== 0 || 6 + mlen !== req.length) throw new Error("Bad TCP frame");
      adu = req.subarray(6);
    } else if (proto === PROTO_RTU) {
      const pay = req.subarray(0, req.length - 2);
      const got = req[req.length - 2] | (req[req.length - 1] << 8);
      if (crc16Modbus(pay) !== got) throw new Error("Bad RTU CRC");
      adu = pay;
    } else if (proto === PROTO_ASCII) {
      const bin = decodeAsciiWire(req);
      const pay = bin.subarray(0, bin.length - 1);
      if (lrcModbus(pay) !== bin[bin.length - 1]) throw new Error("Bad ASCII LRC");
      adu = pay;
    } else {
      throw new Error(`Bad proto ${proto}`);
    }

    const unit = adu[0];
    if (unit !== UNIT_ID) throw new Error(`Unexpected unit ${unit}`);
    const fc = adu[1];
    let respBody;

    if (fc === 0x01 || fc === 0x02) {
      const start = (adu[2] << 8) | adu[3];
      const qty = (adu[4] << 8) | adu[5];
      const bank = fc === 0x01 ? coils : discretes;
      if (qty === 0 || qty > 2000) {
        respBody = Uint8Array.from([unit, fc | 0x80, 0x03]);
      } else if (start + qty > STORAGE_SIZE) {
        respBody = Uint8Array.from([unit, fc | 0x80, 0x02]);
      } else {
        const bc = (qty + 7) >>> 3;
        respBody = new Uint8Array(3 + bc);
        respBody[0] = unit;
        respBody[1] = fc;
        respBody[2] = bc;
        for (let bi = 0; bi < bc; bi++) {
          let acc = 0;
          for (let bit = 0; bit < 8 && bi * 8 + bit < qty; bit++) {
            if (bank[start + bi * 8 + bit]) acc |= 1 << bit;
          }
          respBody[3 + bi] = acc;
        }
      }
    } else if (fc === 0x03 || fc === 0x04) {
      const start = (adu[2] << 8) | adu[3];
      const qty = (adu[4] << 8) | adu[5];
      const bank = fc === 0x03 ? holdings : inputs;
      if (qty === 0 || qty > 125) {
        respBody = Uint8Array.from([unit, fc | 0x80, 0x03]);
      } else if (start + qty > STORAGE_SIZE) {
        respBody = Uint8Array.from([unit, fc | 0x80, 0x02]);
      } else {
        const bc = qty * 2;
        respBody = new Uint8Array(3 + bc);
        respBody[0] = unit;
        respBody[1] = fc;
        respBody[2] = bc;
        for (let i = 0; i < qty; i++) {
          const v = bank[start + i];
          respBody[3 + i * 2] = (v >>> 8) & 0xff;
          respBody[4 + i * 2] = v & 0xff;
        }
      }
    } else if (fc === 0x05) {
      const addr = (adu[2] << 8) | adu[3];
      const raw = (adu[4] << 8) | adu[5];
      if (raw !== 0xff00 && raw !== 0x0000) {
        respBody = Uint8Array.from([unit, fc | 0x80, 0x03]);
      } else if (addr >= STORAGE_SIZE) {
        respBody = Uint8Array.from([unit, fc | 0x80, 0x02]);
      } else {
        coils[addr] = raw === 0xff00 ? 1 : 0;
        respBody = adu.slice(0, 6);
      }
    } else if (fc === 0x06) {
      const addr = (adu[2] << 8) | adu[3];
      const val = (adu[4] << 8) | adu[5];
      if (addr >= STORAGE_SIZE) {
        respBody = Uint8Array.from([unit, fc | 0x80, 0x02]);
      } else {
        holdings[addr] = val;
        respBody = adu.slice(0, 6);
      }
    } else if (fc === 0x0f) {
      const start = (adu[2] << 8) | adu[3];
      const qty = (adu[4] << 8) | adu[5];
      const bc = adu[6];
      if (qty === 0 || qty > 1968 || bc !== ((qty + 7) >>> 3)) {
        respBody = Uint8Array.from([unit, fc | 0x80, 0x03]);
      } else if (start + qty > STORAGE_SIZE) {
        respBody = Uint8Array.from([unit, fc | 0x80, 0x02]);
      } else {
        for (let i = 0; i < qty; i++) {
          coils[start + i] = ((adu[7 + (i >>> 3)] >>> (i & 7)) & 1);
        }
        respBody = adu.slice(0, 6);
      }
    } else if (fc === 0x10) {
      const start = (adu[2] << 8) | adu[3];
      const qty = (adu[4] << 8) | adu[5];
      const bc = adu[6];
      if (qty === 0 || qty > 123 || bc !== qty * 2) {
        respBody = Uint8Array.from([unit, fc | 0x80, 0x03]);
      } else if (start + qty > STORAGE_SIZE) {
        respBody = Uint8Array.from([unit, fc | 0x80, 0x02]);
      } else {
        for (let i = 0; i < qty; i++) {
          holdings[start + i] = (adu[7 + i * 2] << 8) | adu[8 + i * 2];
        }
        respBody = adu.slice(0, 6);
      }
    } else {
      respBody = Uint8Array.from([unit, fc | 0x80, 0x01]);
    }

    const respWire = wrapResponseBody(proto, trIdVal, respBody);
    totalRespBytes += respWire.length;
    h = mix(h, BigInt(proto));
    h = mix(h, BigInt(respWire.length));
    h = foldBytes(h, respWire);
    count++;
  }

  h = mix(h, BigInt(count));
  return { hash: h, count, totalRespBytes };
}

const sha256 = createHash("sha256").update(fixture).digest("hex");
const oracle = oracleOneCall(fixture);

console.log(`fixture: ${OUT_PATH}`);
console.log(`size:    ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:  ${sha256}`);
console.log(`frames:  ${oracle.count} (TCP=${protoCounts[0]}, RTU=${protoCounts[1]}, ASCII=${protoCounts[2]})`);
console.log(`fcs:     ${JSON.stringify(fcCounts)}`);
console.log(`resp:    ${oracle.totalRespBytes} total wire response bytes`);
console.log(`oracle:  0x${oracle.hash.toString(16).padStart(16, "0")} (${oracle.hash.toString(10)})`);
