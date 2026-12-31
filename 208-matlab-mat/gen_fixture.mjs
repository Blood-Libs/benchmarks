#!/usr/bin/env node
// Deterministic fixture generator + independent MATLAB Level 5 wire oracle for 208-matlab-mat.
// Produces _bench/208-matlab-mat/fixture.bin (~235 KiB, 16 scientific N-D arrays, 70,917 values)
// as a real, spec-compliant MathWorks MATLAB Level 5 (.mat) Little-Endian ("IM") binary file
// with uncompressed miMATRIX elements, Small Data Elements (SDE) for short names & 4B payloads,
// real & complex f64/f32 tensors, integer matrices, and MATLAB automatic numeric downcasting.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// MathWorks MAT-File Level 5 constants
const miINT8 = 1;
const miUINT8 = 2;
const miINT16 = 3;
const miUINT16 = 4;
const miINT32 = 5;
const miUINT32 = 6;
const miSINGLE = 7;
const miDOUBLE = 9;
const miINT64 = 12;
const miUINT64 = 13;
const miMATRIX = 14;

const mxDOUBLE_CLASS = 6;
const mxSINGLE_CLASS = 7;
const mxINT8_CLASS = 8;
const mxUINT8_CLASS = 9;
const mxINT16_CLASS = 10;
const mxUINT16_CLASS = 11;
const mxINT32_CLASS = 12;
const mxUINT32_CLASS = 13;
const mxINT64_CLASS = 14;
const mxUINT64_CLASS = 15;

const FLAG_COMPLEX = 0x08;

// Deterministic Mulberry32 PRNG (zero Math.random / Date.now).
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function pad8(n) {
  const r = n & 7;
  return r === 0 ? 0 : 8 - r;
}

function encodeElementLE(dt, dataBuf, allowSde = true) {
  const len = dataBuf.length;
  if (allowSde && len >= 1 && len <= 4 && dt !== miMATRIX) {
    const out = Buffer.alloc(8);
    const w0 = (((len & 0xffff) << 16) | (dt & 0xffff)) >>> 0;
    out.writeUInt32LE(w0, 0);
    dataBuf.copy(out, 4);
    return out;
  }
  const pad = pad8(len);
  const out = Buffer.alloc(8 + len + pad);
  out.writeUInt32LE(dt >>> 0, 0);
  out.writeUInt32LE(len >>> 0, 4);
  dataBuf.copy(out, 8);
  return out;
}

function encodeNumericPayloadLE(dt, values) {
  if (dt === miINT8) {
    const b = Buffer.alloc(values.length);
    for (let i = 0; i < values.length; i++) b.writeInt8(values[i], i);
    return b;
  }
  if (dt === miUINT8) {
    const b = Buffer.alloc(values.length);
    for (let i = 0; i < values.length; i++) b.writeUInt8(values[i] & 0xff, i);
    return b;
  }
  if (dt === miINT16) {
    const b = Buffer.alloc(values.length * 2);
    for (let i = 0; i < values.length; i++) b.writeInt16LE(values[i], i * 2);
    return b;
  }
  if (dt === miUINT16) {
    const b = Buffer.alloc(values.length * 2);
    for (let i = 0; i < values.length; i++) b.writeUInt16LE(values[i] & 0xffff, i * 2);
    return b;
  }
  if (dt === miINT32) {
    const b = Buffer.alloc(values.length * 4);
    for (let i = 0; i < values.length; i++) b.writeInt32LE(values[i] | 0, i * 4);
    return b;
  }
  if (dt === miUINT32) {
    const b = Buffer.alloc(values.length * 4);
    for (let i = 0; i < values.length; i++) b.writeUInt32LE(values[i] >>> 0, i * 4);
    return b;
  }
  if (dt === miSINGLE) {
    const b = Buffer.alloc(values.length * 4);
    for (let i = 0; i < values.length; i++) b.writeFloatLE(values[i], i * 4);
    return b;
  }
  if (dt === miDOUBLE) {
    const b = Buffer.alloc(values.length * 8);
    for (let i = 0; i < values.length; i++) b.writeDoubleLE(values[i], i * 8);
    return b;
  }
  if (dt === miINT64) {
    const b = Buffer.alloc(values.length * 8);
    for (let i = 0; i < values.length; i++) b.writeBigInt64LE(BigInt(values[i]), i * 8);
    return b;
  }
  if (dt === miUINT64) {
    const b = Buffer.alloc(values.length * 8);
    for (let i = 0; i < values.length; i++) b.writeBigUInt64LE(BigInt(values[i]), i * 8);
    return b;
  }
  throw new Error(`unsupported dt ${dt}`);
}

function encodeMatrixLE({ name, mxClass, storageType, dims, real, imag = null }) {
  const expected = dims.reduce((a, b) => a * b, 1);
  if (real.length !== expected) {
    throw new Error(`${name}: real len ${real.length} != ${expected}`);
  }
  if (imag !== null && imag.length !== expected) {
    throw new Error(`${name}: imag len ${imag.length} != ${expected}`);
  }

  // 1. Array Flags (Normal miUINT32, len=8)
  const flagsBuf = Buffer.alloc(8);
  const flagByte = imag !== null ? FLAG_COMPLEX : 0;
  flagsBuf.writeUInt32LE((mxClass & 0xff) | ((flagByte & 0xff) << 8), 0);
  flagsBuf.writeUInt32LE(0, 4);
  const sFlags = encodeElementLE(miUINT32, flagsBuf, false);

  // 2. Dimensions Array (Normal miINT32, len >= 8)
  const dimsBuf = Buffer.alloc(dims.length * 4);
  for (let i = 0; i < dims.length; i++) dimsBuf.writeInt32LE(dims[i], i * 4);
  const sDims = encodeElementLE(miINT32, dimsBuf, false);

  // 3. Array Name (miINT8; automatic SDE when 1..=4 bytes)
  const nameBuf = Buffer.from(name, 'utf8');
  const sName = encodeElementLE(miINT8, nameBuf, true);

  // 4. Real part (automatic SDE when 1..=4 bytes)
  const prBuf = encodeNumericPayloadLE(storageType, real);
  const sPr = encodeElementLE(storageType, prBuf, true);

  // 5. Optional Imaginary part
  const parts = [sFlags, sDims, sName, sPr];
  if (imag !== null) {
    const piBuf = encodeNumericPayloadLE(storageType, imag);
    parts.push(encodeElementLE(storageType, piBuf, true));
  }

  const payload = Buffer.concat(parts);
  return encodeElementLE(miMATRIX, payload, false);
}

function buildHeaderLE(desc) {
  const hdr = Buffer.alloc(128, 0x20);
  const db = Buffer.from(desc, 'ascii');
  db.copy(hdr, 0, 0, Math.min(db.length, 116));
  // 116..124: subsystem data offset = 0
  hdr.fill(0x00, 116, 124);
  // 124..126: version 0x0100 LE
  hdr.writeUInt16LE(0x0100, 124);
  // 126..128: "IM"
  hdr.write('IM', 126, 2, 'ascii');
  return hdr;
}

function generateFixture() {
  const rng = makeRng(0x2080_cafe);
  const randF64 = () => (((rng() | 0) / 65536.0) * 0.25);
  const randF32 = () => Math.fround(((rng() | 0) / 131072.0) * 0.125);

  const specs = [
    // 0: A — 2D 64x64 f64 stiffness matrix (SDE 1B name)
    {
      name: 'A',
      mxClass: mxDOUBLE_CLASS,
      storageType: miDOUBLE,
      dims: [64, 64],
      real: Array.from({ length: 64 * 64 }, (_, i) => (i % 65 === 0 ? 4.0 : 0.0) + randF64()),
    },
    // 1: psi — 3D 32x32x2 complex f64 quantum wavefunction (SDE 3B name)
    {
      name: 'psi',
      mxClass: mxDOUBLE_CLASS,
      storageType: miDOUBLE,
      dims: [32, 32, 2],
      real: Array.from({ length: 32 * 32 * 2 }, () => randF64()),
      imag: Array.from({ length: 32 * 32 * 2 }, () => randF64()),
    },
    // 2: vel_field — 3D 24x24x16 f32 CFD velocity tensor (Normal 9B name)
    {
      name: 'vel_field',
      mxClass: mxSINGLE_CLASS,
      storageType: miSINGLE,
      dims: [24, 24, 16],
      real: Array.from({ length: 24 * 24 * 16 }, () => randF32()),
    },
    // 3: fft_bins — 3D 32x32x4 complex f32 spectrum (Normal 8B name)
    {
      name: 'fft_bins',
      mxClass: mxSINGLE_CLASS,
      storageType: miSINGLE,
      dims: [32, 32, 4],
      real: Array.from({ length: 32 * 32 * 4 }, () => randF32()),
      imag: Array.from({ length: 32 * 32 * 4 }, () => randF32()),
    },
    // 4: grid_x — 1D [1, 1024] f64 coordinate axis
    {
      name: 'grid_x',
      mxClass: mxDOUBLE_CLASS,
      storageType: miDOUBLE,
      dims: [1, 1024],
      real: Array.from({ length: 1024 }, (_, i) => -5.0 + (i * 10.0) / 1023.0),
    },
    // 5: dt — scalar [1, 1] f64 timestep (SDE 2B name)
    {
      name: 'dt',
      mxClass: mxDOUBLE_CLASS,
      storageType: miDOUBLE,
      dims: [1, 1],
      real: [0.0009765625],
    },
    // 6: dem_q16 — 2D 64x64 mxDOUBLE stored downcast as miINT16
    {
      name: 'dem_q16',
      mxClass: mxDOUBLE_CLASS,
      storageType: miINT16,
      dims: [64, 64],
      real: Array.from({ length: 64 * 64 }, () => ((rng() % 65536) - 32768)),
    },
    // 7: lut8 — 3D 16x16x4 mxDOUBLE stored downcast as miUINT8 (SDE 4B name)
    {
      name: 'lut8',
      mxClass: mxDOUBLE_CLASS,
      storageType: miUINT8,
      dims: [16, 16, 4],
      real: Array.from({ length: 16 * 16 * 4 }, () => rng() & 0xff),
    },
    // 8: counts_d — 2D 32x64 mxDOUBLE stored downcast as miINT32
    {
      name: 'counts_d',
      mxClass: mxDOUBLE_CLASS,
      storageType: miINT32,
      dims: [32, 64],
      real: Array.from({ length: 32 * 64 }, () => (rng() | 0) >> 4),
    },
    // 9: idx — 2D 48x48 mxINT32 stored downcast as miINT16 (SDE 3B name; exercises widening
    //          AND remains 100% compatible with matfile 0.5.0's ArrayType::Int32 parser!)
    {
      name: 'idx',
      mxClass: mxINT32_CLASS,
      storageType: miINT16,
      dims: [48, 48],
      real: Array.from({ length: 48 * 48 }, () => ((rng() % 65536) - 32768)),
    },
    // 10: node_ids — 2D 64x64 mxUINT32
    {
      name: 'node_ids',
      mxClass: mxUINT32_CLASS,
      storageType: miUINT32,
      dims: [64, 64],
      real: Array.from({ length: 64 * 64 }, () => rng() >>> 0),
    },
    // 11: adc_raw — 3D 64x64x2 mxUINT16
    {
      name: 'adc_raw',
      mxClass: mxUINT16_CLASS,
      storageType: miUINT16,
      dims: [64, 64, 2],
      real: Array.from({ length: 64 * 64 * 2 }, () => rng() & 0xffff),
    },
    // 12: imu — 3D 32x64x2 mxINT16 (SDE 3B name)
    {
      name: 'imu',
      mxClass: mxINT16_CLASS,
      storageType: miINT16,
      dims: [32, 64, 2],
      real: Array.from({ length: 32 * 64 * 2 }, () => ((rng() % 65536) - 32768)),
    },
    // 13: mask_img — 2D 128x128 mxUINT8
    {
      name: 'mask_img',
      mxClass: mxUINT8_CLASS,
      storageType: miUINT8,
      dims: [128, 128],
      real: Array.from({ length: 128 * 128 }, () => rng() & 0xff),
    },
    // 14: tag4 — 1D [1, 4] mxINT8 (BOTH SDE 4B name AND SDE 4B numeric payload!)
    {
      name: 'tag4',
      mxClass: mxINT8_CLASS,
      storageType: miINT8,
      dims: [1, 4],
      real: [-128, -1, 0, 127],
    },
    // 15: epoch_ns — 1D [1, 2048] mxINT64 timestamps
    {
      name: 'epoch_ns',
      mxClass: mxINT64_CLASS,
      storageType: miINT64,
      dims: [1, 2048],
      real: Array.from({ length: 2048 }, (_, i) => 1_767_225_600_000_000_000n + BigInt(i) * 1000n + BigInt(rng() & 0x3ff)),
    },
  ];

  const chunks = [
    buildHeaderLE('MATLAB 5.0 MAT-file, Platform: Benchmark, Created by: 208-matlab-mat gen_fixture'),
    ...specs.map(encodeMatrixLE),
  ];
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Independent MATLAB Level 5 Wire Oracle (FNV-1a 64-bit)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = mix(h, buf[i]);
  }
  return h;
}

const f64Tmp = new ArrayBuffer(8);
const f64View = new DataView(f64Tmp);
function f64Bits(x) {
  f64View.setFloat64(0, x, true);
  return f64View.getBigUint64(0, true);
}
function f32Bits(x) {
  f64View.setFloat32(0, x, true);
  return BigInt(f64View.getUint32(0, true));
}

function parseTagOracle(buf, pos, le) {
  const w0 = le ? buf.readUInt32LE(pos) : buf.readUInt32BE(pos);
  if ((w0 & 0xffff0000) !== 0) {
    const dt = w0 & 0xffff;
    const len = w0 >>> 16;
    if (len > 4) throw new Error('bad SDE');
    return { dt, dataOff: pos + 4, dataLen: len, nextOff: pos + 8 };
  }
  const dt = w0;
  const len = le ? buf.readUInt32LE(pos + 4) : buf.readUInt32BE(pos + 4);
  const pad = dt === 15 ? 0 : pad8(len);
  return { dt, dataOff: pos + 8, dataLen: len, nextOff: pos + 8 + len + pad };
}

function readWidenedValue(buf, off, storageDt, le) {
  switch (storageDt) {
    case miINT8: return buf.readInt8(off);
    case miUINT8: return buf.readUInt8(off);
    case miINT16: return le ? buf.readInt16LE(off) : buf.readInt16BE(off);
    case miUINT16: return le ? buf.readUInt16LE(off) : buf.readUInt16BE(off);
    case miINT32: return le ? buf.readInt32LE(off) : buf.readInt32BE(off);
    case miUINT32: return le ? buf.readUInt32LE(off) : buf.readUInt32BE(off);
    case miSINGLE: return le ? buf.readFloatLE(off) : buf.readFloatBE(off);
    case miDOUBLE: return le ? buf.readDoubleLE(off) : buf.readDoubleBE(off);
    case miINT64: return le ? buf.readBigInt64LE(off) : buf.readBigInt64BE(off);
    case miUINT64: return le ? buf.readBigUInt64LE(off) : buf.readBigUInt64BE(off);
    default: throw new Error(`bad storageDt ${storageDt}`);
  }
}

const DT_SIZE = {
  [miINT8]: 1, [miUINT8]: 1,
  [miINT16]: 2, [miUINT16]: 2,
  [miINT32]: 4, [miUINT32]: 4, [miSINGLE]: 4,
  [miDOUBLE]: 8, [miINT64]: 8, [miUINT64]: 8,
};

function foldNumericPart(h, mxClass, buf, dataOff, dataLen, storageDt, le) {
  const step = DT_SIZE[storageDt];
  const n = dataLen / step;
  for (let i = 0; i < n; i++) {
    const val = readWidenedValue(buf, dataOff + i * step, storageDt, le);
    let bits;
    switch (mxClass) {
      case mxDOUBLE_CLASS: bits = f64Bits(Number(val)); break;
      case mxSINGLE_CLASS: bits = f32Bits(Math.fround(Number(val))); break;
      case mxINT8_CLASS: bits = BigInt(Number(val) & 0xff); break;
      case mxUINT8_CLASS: bits = BigInt(Number(val) & 0xff); break;
      case mxINT16_CLASS: bits = BigInt(Number(val) & 0xffff); break;
      case mxUINT16_CLASS: bits = BigInt(Number(val) & 0xffff); break;
      case mxINT32_CLASS: bits = BigInt((Number(val) | 0) >>> 0); break;
      case mxUINT32_CLASS: bits = BigInt(Number(val) >>> 0); break;
      case mxINT64_CLASS: bits = BigInt(val) & MASK64; break;
      case mxUINT64_CLASS: bits = BigInt(val) & MASK64; break;
      default: throw new Error(`bad mxClass ${mxClass}`);
    }
    h = mix(h, bits);
  }
  return { h, n };
}

function oracleChecksum(buf) {
  if (buf.length < 128) return REJECTED;
  const endianStr = buf.subarray(126, 128).toString('ascii');
  const le = endianStr === 'IM';
  if (!le && endianStr !== 'MI') return REJECTED;
  const ver = le ? buf.readUInt16LE(124) : buf.readUInt16BE(124);
  if (ver !== 0x0100) return REJECTED;

  let h = FNV_OFFSET;
  let pos = 128;
  let arrCount = 0;
  let totalValues = 0;

  while (pos < buf.length) {
    const top = parseTagOracle(buf, pos, le);
    pos = top.nextOff;
    if (top.dt !== miMATRIX) continue;
    const pay = buf.subarray(top.dataOff, top.dataOff + top.dataLen);

    const tFlags = parseTagOracle(pay, 0, le);
    const w0 = le ? pay.readUInt32LE(tFlags.dataOff) : pay.readUInt32BE(tFlags.dataOff);
    const mxClass = w0 & 0xff;
    const isComplex = ((w0 >> 8) & FLAG_COMPLEX) !== 0;

    const tDims = parseTagOracle(pay, tFlags.nextOff, le);
    const ndims = tDims.dataLen / 4;
    const dims = [];
    for (let i = 0; i < ndims; i++) {
      dims.push(le ? pay.readInt32LE(tDims.dataOff + i * 4) : pay.readInt32BE(tDims.dataOff + i * 4));
    }

    const tName = parseTagOracle(pay, tDims.nextOff, le);
    const nameBuf = pay.subarray(tName.dataOff, tName.dataOff + tName.dataLen);

    const tPr = parseTagOracle(pay, tName.nextOff, le);

    arrCount++;
    h = mix(h, nameBuf.length);
    h = foldBytes(h, nameBuf);
    h = mix(h, ndims);
    for (const d of dims) h = mix(h, d);
    h = mix(h, mxClass);
    h = mix(h, isComplex ? 1 : 0);

    const elemCount = dims.reduce((a, b) => a * b, 1);
    h = mix(h, elemCount);

    const r1 = foldNumericPart(h, mxClass, pay, tPr.dataOff, tPr.dataLen, tPr.dt, le);
    h = r1.h;
    totalValues += r1.n;

    if (isComplex) {
      const tPi = parseTagOracle(pay, tPr.nextOff, le);
      const r2 = foldNumericPart(h, mxClass, pay, tPi.dataOff, tPi.dataLen, tPi.dt, le);
      h = r2.h;
      totalValues += r2.n;
    }
  }

  if (arrCount === 0) return REJECTED;
  h = mix(h, arrCount);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, arrCount, totalValues };
}

const bin1 = generateFixture();
const bin2 = generateFixture();
const sha1 = createHash('sha256').update(bin1).digest('hex');
const sha2 = createHash('sha256').update(bin2).digest('hex');
if (sha1 !== sha2 || !bin1.equals(bin2)) {
  throw new Error('non-deterministic fixture!');
}

writeFileSync(OUT_PATH, bin1);
const res = oracleChecksum(bin1);
console.log(`wrote ${OUT_PATH}`);
console.log(`size=${bin1.length} bytes (${(bin1.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256=${sha1}`);
console.log(`arrays=${res.arrCount} total_numeric_values=${res.totalValues}`);
console.log(`checksum_hex=0x${res.checksum.toString(16).padStart(16, '0')}`);
console.log(`checksum_dec=${res.checksum.toString(10)}`);
