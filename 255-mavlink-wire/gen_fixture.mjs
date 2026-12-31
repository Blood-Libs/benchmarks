#!/usr/bin/env node
// Deterministic MAVLink v1 (0xFE) & v2 (0xFD) binary telemetry stream generator +
// independent wire oracle for the 255-mavlink-wire Blood vs Rust benchmark.
//
// Zero Math.random(), zero wall-clock reads (Mulberry32 PRNG, seed 0x255a0101).
// Generates exactly 3,000 concatenated MAVLink v1 & v2 frames (~195 KiB) across
// 30 mission telemetry cycles covering all 19 canonical `common` dialect messages,
// authentic MAVLink v2 extension fields, and real MAVLink v2 zero-truncation.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (Mulberry32)
// ---------------------------------------------------------------------------

function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// ---------------------------------------------------------------------------
// CRC-16/MCRF4XX (X.25, poly 0x8408 reflected, init 0xFFFF, no final XOR)
// ---------------------------------------------------------------------------

const CRC_TABLE = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let b = 0; b < 8; b++) {
    c = (c & 1) !== 0 ? ((c >>> 1) ^ 0x8408) : (c >>> 1);
  }
  CRC_TABLE[i] = c;
}

function crc16WithExtra(bytes, crcExtra) {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
  }
  crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ crcExtra) & 0xff];
  return crc & 0xffff;
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Anti-Cheat Fold (wrapping u64 via BigInt)
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function mixI8(h, v) {
  return mix(h, BigInt(v & 0xff));
}

function mixI16(h, v) {
  return mix(h, BigInt(v & 0xffff));
}

function mixI32(h, v) {
  return mix(h, BigInt(v >>> 0));
}

const f32Buf = new ArrayBuffer(4);
const f32View = new DataView(f32Buf);

function f32ToBits(f) {
  f32View.setFloat32(0, f, true);
  return f32View.getUint32(0, true);
}

function f32Quant(val) {
  f32View.setFloat32(0, val, true);
  return f32View.getFloat32(0, true);
}

function mixF32(h, f) {
  return mix(h, BigInt(f32ToBits(f)));
}

function foldBytes(h0, bytes) {
  let h = h0;
  for (let i = 0; i < bytes.length; i++) {
    h = mix(h, BigInt(bytes[i]));
  }
  return h;
}

// ---------------------------------------------------------------------------
// MAVLink Common Dialect Metadata (exact common.xml / minimal.xml values)
// ---------------------------------------------------------------------------

const CRC_EXTRA = {
  0: 50,
  1: 124,
  2: 137,
  4: 237,
  20: 214,
  22: 220,
  24: 24,
  27: 144,
  30: 39,
  32: 185,
  33: 104,
  36: 222,
  73: 38,
  74: 20,
  76: 152,
  77: 143,
  105: 93,
  147: 154,
  253: 83,
};

function v2TrimmedLen(payload) {
  let n = payload.length;
  while (n > 1 && payload[n - 1] === 0) {
    n--;
  }
  return n;
}

function makeFixedAscii(str, len) {
  const out = new Uint8Array(len);
  const bytes = Buffer.from(str, "ascii");
  const n = Math.min(bytes.length, len);
  for (let i = 0; i < n; i++) out[i] = bytes[i];
  return out;
}

function framePacket(version, seq, sysId, compId, msgId, fullPayload, baseLen) {
  const extra = CRC_EXTRA[msgId];
  if (extra === undefined) throw new Error(`Unknown msgId ${msgId}`);

  if (version === 1) {
    const pay = fullPayload.subarray(0, baseLen);
    const frame = new Uint8Array(6 + baseLen + 2);
    frame[0] = 0xfe;
    frame[1] = baseLen;
    frame[2] = seq & 0xff;
    frame[3] = sysId & 0xff;
    frame[4] = compId & 0xff;
    frame[5] = msgId & 0xff;
    frame.set(pay, 6);
    const crc = crc16WithExtra(frame.subarray(1, 6 + baseLen), extra);
    frame[6 + baseLen] = crc & 0xff;
    frame[6 + baseLen + 1] = (crc >>> 8) & 0xff;
    return { frame, trimmed: false };
  }

  const trimmedLen = v2TrimmedLen(fullPayload);
  const pay = fullPayload.subarray(0, trimmedLen);
  const frame = new Uint8Array(10 + trimmedLen + 2);
  frame[0] = 0xfd;
  frame[1] = trimmedLen;
  frame[2] = 0x00; // incompat_flags
  frame[3] = 0x00; // compat_flags
  frame[4] = seq & 0xff;
  frame[5] = sysId & 0xff;
  frame[6] = compId & 0xff;
  frame[7] = msgId & 0xff;
  frame[8] = (msgId >>> 8) & 0xff;
  frame[9] = (msgId >>> 16) & 0xff;
  frame.set(pay, 10);
  const crc = crc16WithExtra(frame.subarray(1, 10 + trimmedLen), extra);
  frame[10 + trimmedLen] = crc & 0xff;
  frame[10 + trimmedLen + 1] = (crc >>> 8) & 0xff;
  return { frame, trimmed: trimmedLen < fullPayload.length };
}

// ---------------------------------------------------------------------------
// Payload Encoders + Independent Oracle Decoder/Folder
// ---------------------------------------------------------------------------

function makePayloadBuffer(size) {
  const buf = new Uint8Array(size);
  const dv = new DataView(buf.buffer);
  return { buf, dv };
}

const PARAM_NAMES = [
  "MPC_XY_VEL_MAX",
  "MPC_Z_VEL_MAX_UP",
  "RTL_RETURN_ALT",
  "BAT1_R_INTERNAL",
  "EKF2_HGT_REF",
  "NAV_ACC_RAD",
  "COM_DISARM_LAND",
  "MC_ROLL_P",
  "MC_PITCH_P",
  "MC_YAW_P",
];

const STATUS_MESSAGES = [
  "EKF3 IMU0 is using GPS",
  "PreArm: Ready to fly",
  "Takeoff complete at 45m AGL",
  "Reached waypoint 3, cruising 14.2m/s",
  "Battery 1 cell balance nominal (6S)",
  "RTL engaged: returning to launch pad",
  "GPS RTK Fixed: 18 sats, HDOP 0.72",
  "Wind compensation active: 6.4m/s NE",
];

function buildMissionStream() {
  const rng = makeRng(0x255a0101);
  const randInt = (lo, hi) => lo + (rng() % (hi - lo + 1));
  const randF32 = (lo, hi) => {
    const t = (rng() % 100000) / 100000;
    return f32Quant(lo + t * (hi - lo));
  };

  // 100-frame realistic UAV telemetry schedule x 30 cycles = 3,000 frames (~195 KiB)
  const schedule = [
    ...Array(55).fill(105), // HIGHRES_IMU (100Hz IMU)
    ...Array(13).fill(147), // BATTERY_STATUS (smart battery)
    ...Array(9).fill(24),   // GPS_RAW_INT
    ...Array(5).fill(253),  // STATUSTEXT
    ...Array(3).fill(1),    // SYS_STATUS
    ...Array(2).fill(30),   // ATTITUDE
    0, 2, 4, 20, 22, 27, 32, 33, 36, 73, 74, 76, 77, // 13 remaining common messages
  ];
  if (schedule.length !== 100) throw new Error("Schedule must have 100 frames/cycle");

  const frames = [];
  let seq = 0;
  let v1Count = 0;
  let v2Count = 0;
  let v2TruncatedCount = 0;
  const countsById = new Map();

  const CYCLES = 30;
  for (let cycle = 0; cycle < CYCLES; cycle++) {
    for (let slot = 0; slot < schedule.length; slot++) {
      const idx = cycle * 100 + slot;
      const msgId = schedule[slot];
      const sysId = (msgId === 4 || msgId === 20 || msgId === 73 || msgId === 76) ? 255 : 1;
      const compId = sysId === 255 ? 190 : 1;
      // ~22% V1 frames, ~78% V2 frames
      const version = (idx % 9 === 0 || idx % 13 === 0) ? 1 : 2;
      const bootMs = (10000 + idx * 20) >>> 0;
      const usec = BigInt(1735689600000000) + BigInt(idx) * 20000n;

      let fullPayload;
      let baseLen;

      if (msgId === 0) {
        baseLen = 9;
        const { buf, dv } = makePayloadBuffer(9);
        dv.setUint32(0, randInt(0, 6), true);
        buf[4] = 2; // MAV_TYPE_QUADROTOR
        buf[5] = (cycle % 2 === 0) ? 12 : 3; // PX4 / ArduPilot
        buf[6] = 0x81 | ((cycle % 3) << 2);
        buf[7] = (cycle < 2) ? 3 : 4; // STANDBY -> ACTIVE
        buf[8] = 3;
        fullPayload = buf;
      } else if (msgId === 1) {
        baseLen = 31;
        const { buf, dv } = makePayloadBuffer(43);
        dv.setUint32(0, 0x8003ffff >>> 0, true);
        dv.setUint32(4, 0x0001ffff >>> 0, true);
        dv.setUint32(8, 0x0001ffef >>> 0, true);
        dv.setUint16(12, randInt(180, 650), true);
        dv.setUint16(14, randInt(14400, 16800), true);
        dv.setInt16(16, randInt(800, 3200), true);
        dv.setUint16(18, randInt(0, 50), true);
        dv.setUint16(20, randInt(0, 10), true);
        dv.setUint16(22, randInt(0, 3), true);
        dv.setUint16(24, randInt(0, 3), true);
        dv.setUint16(26, 0, true);
        dv.setUint16(28, randInt(0, 2), true);
        buf[30] = (randInt(25, 100)) & 0xff;
        // Zero-truncate extended fields on every 3rd V2 frame
        const hasExt = (idx % 3 !== 0);
        dv.setUint32(31, hasExt ? 0x0000000f : 0, true);
        dv.setUint32(35, hasExt ? 0x00000007 : 0, true);
        dv.setUint32(39, hasExt ? 0x00000005 : 0, true);
        fullPayload = buf;
      } else if (msgId === 2) {
        baseLen = 12;
        const { buf, dv } = makePayloadBuffer(12);
        dv.setBigUint64(0, usec, true);
        dv.setUint32(8, (idx % 2 === 0) ? bootMs : 0, true);
        fullPayload = buf;
      } else if (msgId === 4) {
        baseLen = 14;
        const { buf, dv } = makePayloadBuffer(14);
        dv.setBigUint64(0, usec, true);
        dv.setUint32(8, cycle >>> 0, true);
        buf[12] = 1;
        buf[13] = (idx % 2 === 0) ? 1 : 0;
        fullPayload = buf;
      } else if (msgId === 20) {
        baseLen = 20;
        const { buf, dv } = makePayloadBuffer(20);
        dv.setInt16(0, -1, true);
        buf[2] = 1;
        buf[3] = 1;
        buf.set(makeFixedAscii(PARAM_NAMES[idx % PARAM_NAMES.length], 16), 4);
        fullPayload = buf;
      } else if (msgId === 22) {
        baseLen = 25;
        const { buf, dv } = makePayloadBuffer(25);
        dv.setFloat32(0, randF32(-50.0, 250.0), true);
        dv.setUint16(4, 850, true);
        dv.setUint16(6, (idx % 850), true);
        buf.set(makeFixedAscii(PARAM_NAMES[idx % PARAM_NAMES.length], 16), 8);
        buf[24] = 9; // MAV_PARAM_TYPE_REAL32
        fullPayload = buf;
      } else if (msgId === 24) {
        baseLen = 30;
        const { buf, dv } = makePayloadBuffer(52);
        dv.setBigUint64(0, usec, true);
        dv.setInt32(8, -235505200 + randInt(-20000, 20000), true);
        dv.setInt32(12, -466333080 + randInt(-20000, 20000), true);
        dv.setInt32(16, 760000 + randInt(0, 120000), true);
        dv.setUint16(20, randInt(70, 180), true);
        dv.setUint16(22, randInt(90, 240), true);
        dv.setUint16(24, randInt(0, 1800), true);
        dv.setUint16(26, randInt(0, 35999), true);
        buf[28] = (idx % 5 === 0) ? 6 : 3; // RTK_FIXED / 3D_FIX
        buf[29] = randInt(10, 22);
        const hasYaw = (idx % 3 !== 0);
        dv.setInt32(30, 755000 + randInt(0, 120000), true);
        dv.setUint32(34, randInt(80, 900), true);
        dv.setUint32(38, randInt(100, 1200), true);
        dv.setUint32(42, randInt(20, 200), true);
        dv.setUint32(46, hasYaw ? randInt(5000, 30000) : 0, true);
        dv.setUint16(50, hasYaw ? randInt(1, 36000) : 0, true);
        fullPayload = buf;
      } else if (msgId === 27) {
        baseLen = 26;
        const { buf, dv } = makePayloadBuffer(29);
        dv.setBigUint64(0, usec, true);
        for (let k = 0; k < 9; k++) {
          dv.setInt16(8 + k * 2, randInt(-1200, 1200), true);
        }
        buf[26] = (idx % 3);
        dv.setInt16(27, (idx % 4 === 0) ? 0 : randInt(2400, 4200), true);
        fullPayload = buf;
      } else if (msgId === 30) {
        baseLen = 28;
        const { buf, dv } = makePayloadBuffer(28);
        dv.setUint32(0, bootMs, true);
        dv.setFloat32(4, randF32(-0.5, 0.5), true);
        dv.setFloat32(8, randF32(-0.5, 0.5), true);
        dv.setFloat32(12, randF32(-3.14, 3.14), true);
        dv.setFloat32(16, randF32(-1.0, 1.0), true);
        dv.setFloat32(20, randF32(-1.0, 1.0), true);
        dv.setFloat32(24, (idx % 4 === 0) ? 0.0 : randF32(-1.0, 1.0), true);
        fullPayload = buf;
      } else if (msgId === 32) {
        baseLen = 28;
        const { buf, dv } = makePayloadBuffer(28);
        dv.setUint32(0, bootMs, true);
        dv.setFloat32(4, randF32(-500.0, 500.0), true);
        dv.setFloat32(8, randF32(-500.0, 500.0), true);
        dv.setFloat32(12, randF32(-120.0, 0.0), true);
        dv.setFloat32(16, randF32(-15.0, 15.0), true);
        dv.setFloat32(20, randF32(-15.0, 15.0), true);
        dv.setFloat32(24, (idx % 3 === 0) ? 0.0 : randF32(-5.0, 5.0), true);
        fullPayload = buf;
      } else if (msgId === 33) {
        baseLen = 28;
        const { buf, dv } = makePayloadBuffer(28);
        dv.setUint32(0, bootMs, true);
        dv.setInt32(4, -235505200 + randInt(-20000, 20000), true);
        dv.setInt32(8, -466333080 + randInt(-20000, 20000), true);
        dv.setInt32(12, 810000 + randInt(0, 80000), true);
        dv.setInt32(16, 45000 + randInt(0, 80000), true);
        dv.setInt16(20, randInt(-1500, 1500), true);
        dv.setInt16(22, randInt(-1500, 1500), true);
        dv.setInt16(24, randInt(-400, 400), true);
        dv.setUint16(26, randInt(0, 35999), true);
        fullPayload = buf;
      } else if (msgId === 36) {
        baseLen = 21;
        const { buf, dv } = makePayloadBuffer(37);
        dv.setUint32(0, (bootMs * 1000) >>> 0, true);
        for (let k = 0; k < 8; k++) {
          dv.setUint16(4 + k * 2, randInt(1000, 2000), true);
        }
        buf[20] = idx % 2;
        // Quadrotor often leaves servo9..16 zero -> strong v2 zero-truncation
        const hasAux = (idx % 2 === 0);
        for (let k = 0; k < 8; k++) {
          dv.setUint16(21 + k * 2, hasAux ? randInt(1000, 1900) : 0, true);
        }
        fullPayload = buf;
      } else if (msgId === 73) {
        baseLen = 37;
        const { buf, dv } = makePayloadBuffer(38);
        dv.setFloat32(0, 0.0, true);
        dv.setFloat32(4, 2.0, true);
        dv.setFloat32(8, 0.0, true);
        dv.setFloat32(12, randF32(0.0, 360.0), true);
        dv.setInt32(16, -235505200 + randInt(-10000, 10000), true);
        dv.setInt32(20, -466333080 + randInt(-10000, 10000), true);
        dv.setFloat32(24, randF32(20.0, 120.0), true);
        dv.setUint16(28, cycle, true);
        dv.setUint16(30, 16, true); // MAV_CMD_NAV_WAYPOINT
        buf[32] = 1;
        buf[33] = 1;
        buf[34] = 6; // MAV_FRAME_GLOBAL_RELATIVE_ALT_INT
        buf[35] = (cycle === 0) ? 1 : 0;
        buf[36] = 1;
        buf[37] = (idx % 3 === 0) ? 1 : 0; // mission_type (0 truncates!)
        fullPayload = buf;
      } else if (msgId === 74) {
        baseLen = 20;
        const { buf, dv } = makePayloadBuffer(20);
        dv.setFloat32(0, randF32(0.0, 22.0), true);
        dv.setFloat32(4, randF32(0.0, 20.0), true);
        dv.setFloat32(8, randF32(0.0, 120.0), true);
        dv.setFloat32(12, randF32(-4.0, 4.0), true);
        dv.setInt16(16, randInt(0, 359), true);
        dv.setUint16(18, randInt(0, 100), true);
        fullPayload = buf;
      } else if (msgId === 76) {
        baseLen = 33;
        const { buf, dv } = makePayloadBuffer(33);
        dv.setFloat32(0, 1.0, true);
        dv.setFloat32(4, randF32(0.0, 100.0), true);
        dv.setFloat32(8, 0.0, true);
        dv.setFloat32(12, 0.0, true);
        dv.setFloat32(16, 0.0, true);
        dv.setFloat32(20, 0.0, true);
        dv.setFloat32(24, 0.0, true);
        dv.setUint16(28, (idx % 2 === 0) ? 400 : 511, true);
        buf[30] = 1;
        buf[31] = 1;
        buf[32] = (idx % 3 === 0) ? 1 : 0;
        fullPayload = buf;
      } else if (msgId === 77) {
        baseLen = 3;
        const { buf, dv } = makePayloadBuffer(10);
        dv.setUint16(0, (idx % 2 === 0) ? 400 : 511, true);
        buf[2] = (idx % 4 === 0) ? 5 : 0; // IN_PROGRESS / ACCEPTED
        const hasExt = (idx % 2 === 0);
        buf[3] = hasExt ? 100 : 0;
        dv.setInt32(4, hasExt ? randInt(0, 50) : 0, true);
        buf[8] = hasExt ? 255 : 0;
        buf[9] = hasExt ? 190 : 0;
        fullPayload = buf;
      } else if (msgId === 105) {
        baseLen = 62;
        const { buf, dv } = makePayloadBuffer(63);
        dv.setBigUint64(0, usec, true);
        dv.setFloat32(8, randF32(-2.0, 2.0), true);
        dv.setFloat32(12, randF32(-2.0, 2.0), true);
        dv.setFloat32(16, randF32(-11.0, -8.5), true);
        dv.setFloat32(20, randF32(-0.5, 0.5), true);
        dv.setFloat32(24, randF32(-0.5, 0.5), true);
        dv.setFloat32(28, randF32(-0.5, 0.5), true);
        dv.setFloat32(32, randF32(-0.8, 0.8), true);
        dv.setFloat32(36, randF32(-0.8, 0.8), true);
        dv.setFloat32(40, randF32(-0.8, 0.8), true);
        dv.setFloat32(44, randF32(990.0, 1025.0), true);
        dv.setFloat32(48, randF32(0.0, 4.0), true);
        dv.setFloat32(52, randF32(700.0, 900.0), true);
        dv.setFloat32(56, randF32(20.0, 45.0), true);
        dv.setUint16(60, 0x1fff, true);
        // Half of IMU0 frames have id == 0 -> real 1-byte v2 zero-truncation
        buf[62] = (idx % 2 === 0) ? 0 : 1;
        fullPayload = buf;
      } else if (msgId === 147) {
        baseLen = 36;
        const { buf, dv } = makePayloadBuffer(54);
        dv.setInt32(0, 400 + idx, true);
        dv.setInt32(4, 250 + idx, true);
        dv.setInt16(8, randInt(2600, 3800), true);
        for (let k = 0; k < 10; k++) {
          dv.setUint16(10 + k * 2, k < 6 ? randInt(3850, 4200) : 65535, true);
        }
        dv.setInt16(30, randInt(900, 2800), true);
        buf[32] = 0;
        buf[33] = 2; // PROPULSION
        buf[34] = 1; // LIPO
        buf[35] = randInt(20, 98) & 0xff;
        dv.setInt32(36, randInt(120, 1800), true);
        buf[40] = 1; // OK
        const hasFault = (idx % 2 === 0);
        for (let k = 0; k < 4; k++) {
          dv.setUint16(41 + k * 2, hasFault ? randInt(3800, 4150) : 0, true);
        }
        buf[49] = hasFault ? 1 : 0;
        dv.setUint32(50, hasFault ? 0x00000008 : 0, true);
        fullPayload = buf;
      } else if (msgId === 253) {
        baseLen = 51;
        const { buf, dv } = makePayloadBuffer(54);
        buf[0] = (idx % 4 === 0) ? 4 : 6; // WARNING / INFO
        buf.set(makeFixedAscii(STATUS_MESSAGES[idx % STATUS_MESSAGES.length], 50), 1);
        const chunked = (idx % 2 === 0);
        dv.setUint16(51, chunked ? (100 + (idx % 50)) : 0, true);
        buf[53] = chunked ? 1 : 0;
        fullPayload = buf;
      } else {
        throw new Error(`Unhandled msgId ${msgId}`);
      }

      const { frame, trimmed } = framePacket(version, seq, sysId, compId, msgId, fullPayload, baseLen);
      frames.push(frame);
      seq = (seq + 1) & 0xff;
      if (version === 1) v1Count++;
      else {
        v2Count++;
        if (trimmed) v2TruncatedCount++;
      }
      countsById.set(msgId, (countsById.get(msgId) || 0) + 1);
    }
  }

  const totalLen = frames.reduce((acc, f) => acc + f.length, 0);
  const out = new Uint8Array(totalLen);
  let off = 0;
  for (const f of frames) {
    out.set(f, off);
    off += f.length;
  }

  return { bytes: out, frameCount: frames.length, v1Count, v2Count, v2TruncatedCount, countsById };
}

// ---------------------------------------------------------------------------
// Independent Wire Oracle (parses fixture.bin from scratch and computes FNV-1a)
// ---------------------------------------------------------------------------

function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let frameCount = 0;
  const padded = new Uint8Array(64);
  const pdv = new DataView(padded.buffer);

  while (pos < data.length) {
    const stx = data[pos];
    let seq, sysId, compId, msgId, plen, payOff, crcOff, frameLen;
    if (stx === 0xfe) {
      if (pos + 8 > data.length) return REJECTED;
      plen = data[pos + 1];
      seq = data[pos + 2];
      sysId = data[pos + 3];
      compId = data[pos + 4];
      msgId = data[pos + 5];
      payOff = pos + 6;
      crcOff = payOff + plen;
      frameLen = 6 + plen + 2;
      if (pos + frameLen > data.length) return REJECTED;
    } else if (stx === 0xfd) {
      if (pos + 12 > data.length) return REJECTED;
      plen = data[pos + 1];
      const incompat = data[pos + 2];
      if ((incompat & ~0x01) !== 0) return REJECTED;
      const sigLen = (incompat & 0x01) !== 0 ? 13 : 0;
      seq = data[pos + 4];
      sysId = data[pos + 5];
      compId = data[pos + 6];
      msgId = data[pos + 7] | (data[pos + 8] << 8) | (data[pos + 9] << 16);
      payOff = pos + 10;
      crcOff = payOff + plen;
      frameLen = 10 + plen + 2 + sigLen;
      if (pos + frameLen > data.length) return REJECTED;
    } else {
      return REJECTED;
    }

    const extra = CRC_EXTRA[msgId];
    if (extra === undefined) return REJECTED;
    const expectedCrc = data[crcOff] | (data[crcOff + 1] << 8);
    const actualCrc = crc16WithExtra(data.subarray(pos + 1, crcOff), extra);
    if (actualCrc !== expectedCrc) return REJECTED;

    // Zero-pad payload to 64 bytes for uniform V1 / V2 zero-truncation decoding
    padded.fill(0);
    const copyLen = Math.min(plen, 64);
    padded.set(data.subarray(payOff, payOff + copyLen), 0);

    // Header fold
    h = mix(h, BigInt(seq));
    h = mix(h, BigInt(sysId));
    h = mix(h, BigInt(compId));
    h = mix(h, BigInt(msgId));

    // Message field fold (exact same order as Blood and Rust)
    switch (msgId) {
      case 0:
        h = mix(h, BigInt(pdv.getUint32(0, true)));
        h = mix(h, BigInt(padded[4]));
        h = mix(h, BigInt(padded[5]));
        h = mix(h, BigInt(padded[6]));
        h = mix(h, BigInt(padded[7]));
        h = mix(h, BigInt(padded[8]));
        break;
      case 1:
        h = mix(h, BigInt(pdv.getUint32(0, true)));
        h = mix(h, BigInt(pdv.getUint32(4, true)));
        h = mix(h, BigInt(pdv.getUint32(8, true)));
        h = mix(h, BigInt(pdv.getUint16(12, true)));
        h = mix(h, BigInt(pdv.getUint16(14, true)));
        h = mixI16(h, pdv.getInt16(16, true));
        h = mix(h, BigInt(pdv.getUint16(18, true)));
        h = mix(h, BigInt(pdv.getUint16(20, true)));
        h = mix(h, BigInt(pdv.getUint16(22, true)));
        h = mix(h, BigInt(pdv.getUint16(24, true)));
        h = mix(h, BigInt(pdv.getUint16(26, true)));
        h = mix(h, BigInt(pdv.getUint16(28, true)));
        h = mixI8(h, pdv.getInt8(30));
        h = mix(h, BigInt(pdv.getUint32(31, true)));
        h = mix(h, BigInt(pdv.getUint32(35, true)));
        h = mix(h, BigInt(pdv.getUint32(39, true)));
        break;
      case 2:
        h = mix(h, pdv.getBigUint64(0, true));
        h = mix(h, BigInt(pdv.getUint32(8, true)));
        break;
      case 4:
        h = mix(h, pdv.getBigUint64(0, true));
        h = mix(h, BigInt(pdv.getUint32(8, true)));
        h = mix(h, BigInt(padded[12]));
        h = mix(h, BigInt(padded[13]));
        break;
      case 20:
        h = mixI16(h, pdv.getInt16(0, true));
        h = mix(h, BigInt(padded[2]));
        h = mix(h, BigInt(padded[3]));
        h = foldBytes(h, padded.subarray(4, 20));
        break;
      case 22:
        h = mix(h, BigInt(pdv.getUint32(0, true)));
        h = mix(h, BigInt(pdv.getUint16(4, true)));
        h = mix(h, BigInt(pdv.getUint16(6, true)));
        h = foldBytes(h, padded.subarray(8, 24));
        h = mix(h, BigInt(padded[24]));
        break;
      case 24:
        h = mix(h, pdv.getBigUint64(0, true));
        h = mixI32(h, pdv.getInt32(8, true));
        h = mixI32(h, pdv.getInt32(12, true));
        h = mixI32(h, pdv.getInt32(16, true));
        h = mix(h, BigInt(pdv.getUint16(20, true)));
        h = mix(h, BigInt(pdv.getUint16(22, true)));
        h = mix(h, BigInt(pdv.getUint16(24, true)));
        h = mix(h, BigInt(pdv.getUint16(26, true)));
        h = mix(h, BigInt(padded[28]));
        h = mix(h, BigInt(padded[29]));
        h = mixI32(h, pdv.getInt32(30, true));
        h = mix(h, BigInt(pdv.getUint32(34, true)));
        h = mix(h, BigInt(pdv.getUint32(38, true)));
        h = mix(h, BigInt(pdv.getUint32(42, true)));
        h = mix(h, BigInt(pdv.getUint32(46, true)));
        h = mix(h, BigInt(pdv.getUint16(50, true)));
        break;
      case 27:
        h = mix(h, pdv.getBigUint64(0, true));
        for (let k = 0; k < 9; k++) h = mixI16(h, pdv.getInt16(8 + k * 2, true));
        h = mix(h, BigInt(padded[26]));
        h = mixI16(h, pdv.getInt16(27, true));
        break;
      case 30:
        h = mix(h, BigInt(pdv.getUint32(0, true)));
        for (let k = 0; k < 6; k++) h = mix(h, BigInt(pdv.getUint32(4 + k * 4, true)));
        break;
      case 32:
        h = mix(h, BigInt(pdv.getUint32(0, true)));
        for (let k = 0; k < 6; k++) h = mix(h, BigInt(pdv.getUint32(4 + k * 4, true)));
        break;
      case 33:
        h = mix(h, BigInt(pdv.getUint32(0, true)));
        h = mixI32(h, pdv.getInt32(4, true));
        h = mixI32(h, pdv.getInt32(8, true));
        h = mixI32(h, pdv.getInt32(12, true));
        h = mixI32(h, pdv.getInt32(16, true));
        h = mixI16(h, pdv.getInt16(20, true));
        h = mixI16(h, pdv.getInt16(22, true));
        h = mixI16(h, pdv.getInt16(24, true));
        h = mix(h, BigInt(pdv.getUint16(26, true)));
        break;
      case 36:
        h = mix(h, BigInt(pdv.getUint32(0, true)));
        for (let k = 0; k < 8; k++) h = mix(h, BigInt(pdv.getUint16(4 + k * 2, true)));
        h = mix(h, BigInt(padded[20]));
        for (let k = 0; k < 8; k++) h = mix(h, BigInt(pdv.getUint16(21 + k * 2, true)));
        break;
      case 73:
        for (let k = 0; k < 4; k++) h = mix(h, BigInt(pdv.getUint32(k * 4, true)));
        h = mixI32(h, pdv.getInt32(16, true));
        h = mixI32(h, pdv.getInt32(20, true));
        h = mix(h, BigInt(pdv.getUint32(24, true)));
        h = mix(h, BigInt(pdv.getUint16(28, true)));
        h = mix(h, BigInt(pdv.getUint16(30, true)));
        h = mix(h, BigInt(padded[32]));
        h = mix(h, BigInt(padded[33]));
        h = mix(h, BigInt(padded[34]));
        h = mix(h, BigInt(padded[35]));
        h = mix(h, BigInt(padded[36]));
        h = mix(h, BigInt(padded[37]));
        break;
      case 74:
        for (let k = 0; k < 4; k++) h = mix(h, BigInt(pdv.getUint32(k * 4, true)));
        h = mixI16(h, pdv.getInt16(16, true));
        h = mix(h, BigInt(pdv.getUint16(18, true)));
        break;
      case 76:
        for (let k = 0; k < 7; k++) h = mix(h, BigInt(pdv.getUint32(k * 4, true)));
        h = mix(h, BigInt(pdv.getUint16(28, true)));
        h = mix(h, BigInt(padded[30]));
        h = mix(h, BigInt(padded[31]));
        h = mix(h, BigInt(padded[32]));
        break;
      case 77:
        h = mix(h, BigInt(pdv.getUint16(0, true)));
        h = mix(h, BigInt(padded[2]));
        h = mix(h, BigInt(padded[3]));
        h = mixI32(h, pdv.getInt32(4, true));
        h = mix(h, BigInt(padded[8]));
        h = mix(h, BigInt(padded[9]));
        break;
      case 105:
        h = mix(h, pdv.getBigUint64(0, true));
        for (let k = 0; k < 13; k++) h = mix(h, BigInt(pdv.getUint32(8 + k * 4, true)));
        h = mix(h, BigInt(pdv.getUint16(60, true)));
        h = mix(h, BigInt(padded[62]));
        break;
      case 147:
        h = mixI32(h, pdv.getInt32(0, true));
        h = mixI32(h, pdv.getInt32(4, true));
        h = mixI16(h, pdv.getInt16(8, true));
        for (let k = 0; k < 10; k++) h = mix(h, BigInt(pdv.getUint16(10 + k * 2, true)));
        h = mixI16(h, pdv.getInt16(30, true));
        h = mix(h, BigInt(padded[32]));
        h = mix(h, BigInt(padded[33]));
        h = mix(h, BigInt(padded[34]));
        h = mixI8(h, pdv.getInt8(35));
        h = mixI32(h, pdv.getInt32(36, true));
        h = mix(h, BigInt(padded[40]));
        for (let k = 0; k < 4; k++) h = mix(h, BigInt(pdv.getUint16(41 + k * 2, true)));
        h = mix(h, BigInt(padded[49]));
        h = mix(h, BigInt(pdv.getUint32(50, true)));
        break;
      case 253:
        h = mix(h, BigInt(padded[0]));
        h = foldBytes(h, padded.subarray(1, 51));
        h = mix(h, BigInt(pdv.getUint16(51, true)));
        h = mix(h, BigInt(padded[53]));
        break;
      default:
        return REJECTED;
    }

    frameCount++;
    pos += frameLen;
  }

  if (frameCount === 0) return REJECTED;
  h = mix(h, BigInt(frameCount));
  return h === REJECTED ? (h ^ 1n) : h;
}

const built = buildMissionStream();
fs.writeFileSync(OUT_PATH, built.bytes);

const sha256 = crypto.createHash("sha256").update(built.bytes).digest("hex");
const checksum = oracleOneCall(built.bytes);
const hexCs = "0x" + checksum.toString(16).padStart(16, "0");

console.log(`fixture.bin: ${built.bytes.length} bytes (${(built.bytes.length / 1024).toFixed(2)} KiB)`);
console.log(`frames:      ${built.frameCount} (V1=${built.v1Count}, V2=${built.v2Count}, V2_zero_truncated=${built.v2TruncatedCount})`);
console.log(`sha256:      ${sha256}`);
console.log(`oracle_fnv:  ${hexCs} (${checksum.toString(10)})`);
