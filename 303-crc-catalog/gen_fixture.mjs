#!/usr/bin/env node
// Deterministic binary fixture generator for `_bench/303-crc-catalog`.
// Produces `fixture.bin` (16-byte "CRC1" header + 128 KiB SplitMix64 payload)
// and prints its SHA-256 plus an independent BigInt JS CRC oracle checksum so
// Blood and Rust `one_call(fixture.bin)` can be cross-checked before native
// benchmarking. Zero randomness, zero timestamps.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const PAYLOAD_LEN = 131072; // 128 KiB -> 2.016 MiB total CRC work per one_call
const HEADER_LEN = 16;
const MASK64 = (1n << 64n) - 1n;

// Deterministic SplitMix64 generator (zero Math.random, zero Date)
let smState = 0x534e495045520303n;
function nextU64() {
  smState = (smState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = smState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

const buf = Buffer.alloc(HEADER_LEN + PAYLOAD_LEN);
// Header: magic "CRC1" + payload_len (u32 LE) + chunk_schedule_len (u32 LE = 16) + version (u32 LE = 1)
buf.write("CRC1", 0, 4, "ascii");
buf.writeUInt32LE(PAYLOAD_LEN, 4);
buf.writeUInt32LE(16, 8);
buf.writeUInt32LE(1, 12);

for (let off = 0; off < PAYLOAD_LEN; off += 8) {
  buf.writeBigUInt64LE(nextU64(), HEADER_LEN + off);
}

fs.writeFileSync(OUT_PATH, buf);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");

// ---------------------------------------------------------------------------
// Independent JS CRC Oracle (byte-table, matching `crc 3.4.0` semantics)
// ---------------------------------------------------------------------------

function reverseBits(val, bits) {
  let out = 0n;
  let v = val;
  for (let i = 0; i < bits; i++) {
    out = (out << 1n) | (v & 1n);
    v >>= 1n;
  }
  return out;
}

function makeCrcEngine(alg) {
  const B = BigInt(alg.bits);
  const mask = (1n << B) - 1n;
  const shift = BigInt(alg.bits - alg.width);
  const topBit = 1n << (B - 1n);
  const epoly = alg.refin
    ? reverseBits(alg.poly, alg.bits) >> shift
    : (alg.poly << shift) & mask;

  const table = new Array(256);
  for (let i = 0; i < 256; i++) {
    let v = BigInt(i);
    if (alg.refin) {
      for (let b = 0; b < 8; b++) {
        v = (v & 1n) !== 0n ? (v >> 1n) ^ epoly : v >> 1n;
      }
    } else {
      v = (v << (B - 8n)) & mask;
      for (let b = 0; b < 8; b++) {
        v = (v & topBit) !== 0n ? ((v << 1n) & mask) ^ epoly : (v << 1n) & mask;
      }
    }
    table[i] = v;
  }

  function initReg(initial) {
    return alg.refin
      ? reverseBits(initial, alg.bits) >> shift
      : (initial << shift) & mask;
  }

  function updateReg(raw, bytes) {
    let c = raw;
    if (alg.bits === 8) {
      for (let i = 0; i < bytes.length; i++) {
        c = table[Number(c ^ BigInt(bytes[i]))];
      }
    } else if (alg.refin) {
      for (let i = 0; i < bytes.length; i++) {
        c = table[Number((c ^ BigInt(bytes[i])) & 0xffn)] ^ (c >> 8n);
      }
    } else {
      const topShift = B - 8n;
      for (let i = 0; i < bytes.length; i++) {
        const idx = Number(((c >> topShift) ^ BigInt(bytes[i])) & 0xffn);
        c = table[idx] ^ ((c << 8n) & mask);
      }
    }
    return c;
  }

  function finalizeReg(raw) {
    let c = alg.refin !== alg.refout ? reverseBits(raw, alg.bits) : raw;
    if (!alg.refout) {
      c >>= shift;
    }
    return (c ^ alg.xorout) & mask;
  }

  return {
    checksum(bytes) {
      return finalizeReg(updateReg(initReg(alg.init), bytes));
    },
    checksumWithInitial(initial, bytes) {
      return finalizeReg(updateReg(initReg(initial), bytes));
    },
  };
}

const ALGS = {
  crc32_ieee: { bits: 32, width: 32, poly: 0x04c11db7n, init: 0xffffffffn, refin: true, refout: true, xorout: 0xffffffffn, check: 0xcbf43926n },
  crc32_iscsi: { bits: 32, width: 32, poly: 0x1edc6f41n, init: 0xffffffffn, refin: true, refout: true, xorout: 0xffffffffn, check: 0xe3069283n },
  crc64_xz: { bits: 64, width: 64, poly: 0x42f0e1eba9ea3693n, init: 0xffffffffffffffffn, refin: true, refout: true, xorout: 0xffffffffffffffffn, check: 0x995dc9bbdf1939fan },
  crc64_nvme: { bits: 64, width: 64, poly: 0xad93d23594c93659n, init: 0xffffffffffffffffn, refin: true, refout: true, xorout: 0xffffffffffffffffn, check: 0xae8b14860a799888n },
  crc16_modbus: { bits: 16, width: 16, poly: 0x8005n, init: 0xffffn, refin: true, refout: true, xorout: 0x0000n, check: 0x4b37n },
  crc16_xmodem: { bits: 16, width: 16, poly: 0x1021n, init: 0x0000n, refin: false, refout: false, xorout: 0x0000n, check: 0x31c3n },
  crc8_smbus: { bits: 8, width: 8, poly: 0x07n, init: 0x00n, refin: false, refout: false, xorout: 0x00n, check: 0xf4n },
  crc8_autosar: { bits: 8, width: 8, poly: 0x2fn, init: 0xffn, refin: false, refout: false, xorout: 0xffn, check: 0xdfn },
};

const engines = {};
const checkBytes = Buffer.from("123456789", "ascii");
for (const [name, alg] of Object.entries(ALGS)) {
  const eng = makeCrcEngine(alg);
  if (eng.checksum(checkBytes) !== alg.check) {
    throw new Error(`JS oracle self-check failed for ${name}`);
  }
  engines[name] = eng;
}

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function oracleOneCall(fullBuf) {
  const payload = fullBuf.subarray(HEADER_LEN);
  let h = FNV_OFFSET;
  const order = [
    "crc32_ieee",
    "crc32_iscsi",
    "crc64_xz",
    "crc64_nvme",
    "crc16_modbus",
    "crc16_xmodem",
    "crc8_smbus",
    "crc8_autosar",
  ];
  for (const name of order) {
    const c = engines[name].checksum(payload);
    // One-shot and chunked streaming are identical; both are folded in kernel
    h = mix(h, c);
    h = mix(h, c);
  }
  const subEnd = Math.min(4133, payload.length);
  const sub = payload.subarray(37, subEnd);
  h = mix(h, engines.crc32_ieee.checksumWithInitial(0x12345678n, sub));
  h = mix(h, engines.crc64_xz.checksumWithInitial(0x0123456789abcdefn, sub));
  h = mix(h, engines.crc16_xmodem.checksumWithInitial(0xbeefn, sub));
  h = mix(h, engines.crc8_smbus.checksumWithInitial(0x5an, sub));
  h = mix(h, BigInt(payload.length));
  return h;
}

const oracleCs = oracleOneCall(buf);
console.log(`wrote ${OUT_PATH} (${buf.length} bytes)`);
console.log(`sha256: ${sha256}`);
console.log(`js_oracle_one_call: ${oracleCs.toString()} (0x${oracleCs.toString(16).padStart(16, "0")})`);
