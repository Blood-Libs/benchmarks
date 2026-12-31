#!/usr/bin/env node
// Deterministic NumPy .npy (NEP-1 v1.0 & v2.0) fixture generator + independent wire oracle
// for Project #153 (Blood `npy_tensor` v0.1.0 vs Rust `npyz` 0.9.1).
//
// Generates 10 length-prefixed (`u32_be`) canonical 64-byte-aligned `.npy` files totaling
// exactly 54,272 decoded elements across 7 dtypes (`<f4`, `>f8`, `<i4`, `>u8`, `<i2`, `|u1`,
// `|b1`), C-order and Fortran-order, Little-Endian and Big-Endian, and NEP-1 v1.0 & v2.0.
// All floats are exact finite dyadic fractions so `to_bits()` matches bit-for-bit across
// Blood, Rust `npyz`, and this independent JavaScript oracle.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

// Deterministic xorshift64* PRNG
function makeRng(seed) {
  let s = BigInt(seed) & MASK64;
  return {
    nextU64() {
      s ^= (s >> 12n) & MASK64;
      s ^= (s << 25n) & MASK64;
      s ^= (s >> 27n) & MASK64;
      return (s * 0x2545f4914f6cdd1dn) & MASK64;
    },
    nextU32() {
      return Number((this.nextU64() >> 32n) & 0xffffffffn);
    },
  };
}

function formatShape(shape) {
  if (shape.length === 0) return "()";
  if (shape.length === 1) return `(${shape[0]},)`;
  return `(${shape.join(", ")})`;
}

function buildNpyFile({ versionMajor, descr, fortranOrder, shape, payload }) {
  const dict = `{'descr': '${descr}', 'fortran_order': ${fortranOrder ? "True" : "False"}, 'shape': ${formatShape(shape)}, }`;
  const dictBytes = Buffer.from(dict, "ascii");
  const preambleLen = versionMajor === 1 ? 10 : 12;
  const rem = (preambleLen + dictBytes.length + 1) % 64;
  const padSpaces = rem === 0 ? 0 : 64 - rem;
  const headerLen = dictBytes.length + padSpaces + 1;
  const totalHeader = preambleLen + headerLen;
  if (totalHeader % 64 !== 0) {
    throw new Error(`alignment invariant violated: ${totalHeader}`);
  }
  if (versionMajor === 1 && headerLen > 0xffff) {
    throw new Error(`v1 header too large: ${headerLen}`);
  }

  const out = Buffer.allocUnsafe(totalHeader + payload.length);
  // Magic "\x93NUMPY"
  out[0] = 0x93;
  out[1] = 0x4e;
  out[2] = 0x55;
  out[3] = 0x4d;
  out[4] = 0x50;
  out[5] = 0x59;
  out[6] = versionMajor;
  out[7] = 0;
  if (versionMajor === 1) {
    out.writeUInt16LE(headerLen, 8);
  } else {
    out.writeUInt32LE(headerLen, 8);
  }
  dictBytes.copy(out, preambleLen);
  out.fill(0x20, preambleLen + dictBytes.length, totalHeader - 1);
  out[totalHeader - 1] = 0x0a;
  payload.copy(out, totalHeader);
  return out;
}

function buildPayload(spec, rng) {
  const count = spec.shape.reduce((a, b) => a * b, 1);
  const { descr } = spec;

  if (descr === "<f4") {
    const buf = Buffer.allocUnsafe(count * 4);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < count; i++) {
      // Exact dyadic float32 in [-2048.0, +2047.9375] step 1/16 (always finite, never -0.0)
      const raw = (rng.nextU32() & 0xffff) - 32768;
      const val = raw === 0 ? 0.0 : raw / 16.0;
      dv.setFloat32(i * 4, val, true);
    }
    return buf;
  }

  if (descr === ">f8") {
    const buf = Buffer.allocUnsafe(count * 8);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < count; i++) {
      // Exact dyadic float64 in [-16384.0, +16383.984375] step 1/64 (always finite, never -0.0)
      const raw = (rng.nextU32() & 0x1fffff) - 1048576;
      const val = raw === 0 ? 0.0 : raw / 64.0;
      dv.setFloat64(i * 8, val, false);
    }
    return buf;
  }

  if (descr === "<i4") {
    const buf = Buffer.allocUnsafe(count * 4);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < count; i++) {
      const val = rng.nextU32() | 0;
      dv.setInt32(i * 4, val, true);
    }
    return buf;
  }

  if (descr === ">u8") {
    const buf = Buffer.allocUnsafe(count * 8);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < count; i++) {
      dv.setBigUint64(i * 8, rng.nextU64(), false);
    }
    return buf;
  }

  if (descr === "<i2") {
    const buf = Buffer.allocUnsafe(count * 2);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < count; i++) {
      const u16 = rng.nextU32() & 0xffff;
      const i16 = u16 >= 0x8000 ? u16 - 0x10000 : u16;
      dv.setInt16(i * 2, i16, true);
    }
    return buf;
  }

  if (descr === "|u1") {
    const buf = Buffer.allocUnsafe(count);
    for (let i = 0; i < count; i++) {
      buf[i] = rng.nextU32() & 0xff;
    }
    return buf;
  }

  if (descr === "|b1") {
    const buf = Buffer.allocUnsafe(count);
    for (let i = 0; i < count; i++) {
      buf[i] = rng.nextU32() & 1;
    }
    return buf;
  }

  throw new Error(`unsupported descr: ${descr}`);
}

// Independent wire-level oracle decoder mirroring Blood & Rust `one_call(data)` bit-for-bit.
function oracleOneCall(data) {
  let h = FNV_OFFSET;
  let pos = 0;
  let fileCount = 0n;
  let totalElements = 0n;

  while (pos < data.length) {
    if (data.length - pos < 4) return REJECTED;
    const flen = data.readUInt32BE(pos);
    pos += 4;
    if (flen === 0 || flen > data.length - pos) return REJECTED;
    const fslice = data.subarray(pos, pos + flen);
    pos += flen;

    // Validate magic + version + header_len
    if (fslice.length < 10) return REJECTED;
    if (
      fslice[0] !== 0x93 ||
      fslice[1] !== 0x4e ||
      fslice[2] !== 0x55 ||
      fslice[3] !== 0x4d ||
      fslice[4] !== 0x50 ||
      fslice[5] !== 0x59
    ) {
      return REJECTED;
    }
    const major = fslice[6];
    const minor = fslice[7];
    if (minor !== 0 || (major !== 1 && major !== 2 && major !== 3)) return REJECTED;
    const preLen = major === 1 ? 10 : 12;
    if (fslice.length < preLen) return REJECTED;
    const hdrLen = major === 1 ? fslice.readUInt16LE(8) : fslice.readUInt32LE(8);
    const dataOffset = preLen + hdrLen;
    if (dataOffset > fslice.length) return REJECTED;

    const hdrText = fslice.subarray(preLen, dataOffset).toString("utf8").trim();
    const mDescr = /'descr'\s*:\s*'([^']+)'/.exec(hdrText);
    const mOrder = /'fortran_order'\s*:\s*(True|False)/.exec(hdrText);
    const mShape = /'shape'\s*:\s*\(([^)]*)\)/.exec(hdrText);
    if (!mDescr || !mOrder || !mShape) return REJECTED;

    const descr = mDescr[1];
    const fortranOrder = mOrder[1] === "True";
    const shapeParts = mShape[1]
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map((s) => BigInt(s));

    let elemCount = 1n;
    for (const d of shapeParts) elemCount *= d;

    h = mix(h, BigInt(fslice.length));
    h = mix(h, BigInt(shapeParts.length));
    for (const d of shapeParts) h = mix(h, d);
    h = mix(h, fortranOrder ? 1n : 0n);
    h = mix(h, elemCount);

    const payload = fslice.subarray(dataOffset);
    const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const n = Number(elemCount);
    const bigEndian = descr[0] === ">";
    const kind = descr[1];
    const size = Number(descr.slice(2));
    let count = 0n;

    if (kind === "f" && size === 4) {
      if (payload.length < n * 4) return REJECTED;
      h = mix(h, 1n);
      for (let i = 0; i < n; i++) {
        const f = dv.getFloat32(i * 4, !bigEndian);
        const tmp = new DataView(new ArrayBuffer(4));
        tmp.setFloat32(0, f, true);
        h = mix(h, BigInt(tmp.getUint32(0, true)));
        count += 1n;
      }
    } else if (kind === "f" && size === 8) {
      if (payload.length < n * 8) return REJECTED;
      h = mix(h, 2n);
      for (let i = 0; i < n; i++) {
        const d = dv.getFloat64(i * 8, !bigEndian);
        const tmp = new DataView(new ArrayBuffer(8));
        tmp.setFloat64(0, d, true);
        h = mix(h, tmp.getBigUint64(0, true));
        count += 1n;
      }
    } else if (kind === "i" && size === 4) {
      if (payload.length < n * 4) return REJECTED;
      h = mix(h, 3n);
      for (let i = 0; i < n; i++) {
        const x = dv.getInt32(i * 4, !bigEndian);
        h = mix(h, BigInt(x >>> 0));
        count += 1n;
      }
    } else if (kind === "u" && size === 8) {
      if (payload.length < n * 8) return REJECTED;
      h = mix(h, 4n);
      for (let i = 0; i < n; i++) {
        h = mix(h, dv.getBigUint64(i * 8, !bigEndian));
        count += 1n;
      }
    } else if (kind === "i" && size === 2) {
      if (payload.length < n * 2) return REJECTED;
      h = mix(h, 5n);
      for (let i = 0; i < n; i++) {
        const x = dv.getInt16(i * 2, !bigEndian);
        h = mix(h, BigInt(x & 0xffff));
        count += 1n;
      }
    } else if (kind === "u" && size === 1) {
      if (payload.length < n) return REJECTED;
      h = mix(h, 6n);
      for (let i = 0; i < n; i++) {
        h = mix(h, BigInt(payload[i]));
        count += 1n;
      }
    } else if (kind === "b" && size === 1) {
      if (payload.length < n) return REJECTED;
      h = mix(h, 7n);
      for (let i = 0; i < n; i++) {
        if (payload[i] >= 2) return REJECTED;
        h = mix(h, payload[i] !== 0 ? 1n : 0n);
        count += 1n;
      }
    } else {
      return REJECTED;
    }

    if (count !== elemCount) return REJECTED;
    h = mix(h, count);
    totalElements += count;
    fileCount += 1n;
  }

  if (fileCount === 0n) return REJECTED;
  h = mix(h, totalElements);
  h = mix(h, fileCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

const SPECS = [
  // 2x <f4 (8,192 floats)
  { versionMajor: 1, descr: "<f4", fortranOrder: false, shape: [64, 64] },
  { versionMajor: 1, descr: "<f4", fortranOrder: true, shape: [128, 32] },
  // 2x >f8 (3,072 doubles)
  { versionMajor: 1, descr: ">f8", fortranOrder: false, shape: [64, 32] },
  { versionMajor: 2, descr: ">f8", fortranOrder: true, shape: [32, 32] },
  // 2x <i4 (8,192 ints)
  { versionMajor: 1, descr: "<i4", fortranOrder: false, shape: [64, 64] },
  { versionMajor: 2, descr: "<i4", fortranOrder: true, shape: [128, 32] },
  // 1x >u8 (2,048 u64s)
  { versionMajor: 2, descr: ">u8", fortranOrder: false, shape: [64, 32] },
  // 1x <i2 (8,192 i16s)
  { versionMajor: 1, descr: "<i2", fortranOrder: false, shape: [128, 64] },
  // 1x |u1 (16,384 bytes)
  { versionMajor: 1, descr: "|u1", fortranOrder: false, shape: [256, 64] },
  // 1x |b1 (8,192 bools)
  { versionMajor: 1, descr: "|b1", fortranOrder: true, shape: [128, 64] },
];

const rng = makeRng(0x1530_4e50_5954_5352n);
const chunks = [];
let totalElems = 0;

for (const spec of SPECS) {
  const payload = buildPayload(spec, rng);
  const npy = buildNpyFile({ ...spec, payload });
  const lenPrefix = Buffer.allocUnsafe(4);
  lenPrefix.writeUInt32BE(npy.length, 0);
  chunks.push(lenPrefix, npy);
  totalElems += spec.shape.reduce((a, b) => a * b, 1);
}

const fixture = Buffer.concat(chunks);
const outPath = join(dirname(fileURLToPath(import.meta.url)), "fixture.bin");
writeFileSync(outPath, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
const checksum = oracleOneCall(fixture);

console.log(`Generated: ${outPath}`);
console.log(`Files:     ${SPECS.length}`);
console.log(`Elements:  ${totalElems}`);
console.log(`Bytes:     ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:   ${sha256}`);
console.log(`FNV-1a:    0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);
