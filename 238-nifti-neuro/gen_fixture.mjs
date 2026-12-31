#!/usr/bin/env node
// Deterministic generator + independent wire oracle for 238-nifti-neuro benchmark fixture.
// Produces a 100% NIH NIfTI-1 ("n+1\0", Little-Endian) 4D synthetic fMRI brain volume
// (32 x 32 x 24 x 3 = 73,728 Float32 voxels, 2 TLV extensions, vox_offset = 416,
// scl_slope = 0.5, scl_inter = 16.0, qform_code = 1, sform_code = 1) = 295,328 bytes.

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

function f32Bits(v) {
  const tmp = new ArrayBuffer(4);
  const dv = new DataView(tmp);
  dv.setFloat32(0, Math.fround(v), true);
  return dv.getUint32(0, true);
}

function writePaddedAscii(buf, offset, maxLen, str) {
  const bytes = Buffer.from(str, 'ascii');
  if (bytes.length > maxLen) {
    throw new Error(`string exceeds ${maxLen} bytes: ${str}`);
  }
  buf.fill(0, offset, offset + maxLen);
  bytes.copy(buf, offset);
}

function buildNifti1Fixture() {
  const nx = 32;
  const ny = 32;
  const nz = 24;
  const nt = 3;
  const voxelCount = nx * ny * nz * nt; // 73,728
  const dataBytes = voxelCount * 4;     // 294,912

  // Two 32-byte 16-byte-aligned TLV extensions (8B header + 24B data each = 64B total)
  const ext1Ecode = 6; // NIFTI_ECODE_COMMENT
  const ext1Payload = Buffer.alloc(24, 0);
  Buffer.from('TR=2.0s;TE=30ms;FA=70deg', 'ascii').copy(ext1Payload);

  const ext2Ecode = 20; // NIFTI_ECODE_BVALUE
  const ext2Payload = Buffer.alloc(24, 0);
  Buffer.from('b0=0;dir=3;synth=v1', 'ascii').copy(ext2Payload);

  const voxOffset = 348 + 4 + 32 + 32; // 416
  const totalBytes = voxOffset + dataBytes; // 295,328
  const buf = Buffer.alloc(totalBytes, 0);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // --- 348-byte NIfTI-1 Header (Little-Endian) ---
  dv.setInt32(0, 348, true); // sizeof_hdr
  buf[38] = 0x72; // regular = 'r'
  buf[39] = (3 << 4) | (2 << 2) | 1; // dim_info: freq=1, phase=2, slice=3

  // dim[8]: 4D fMRI volume 32 x 32 x 24 x 3
  const dims = [4, nx, ny, nz, nt, 1, 1, 1];
  for (let i = 0; i < 8; i++) {
    dv.setInt16(40 + i * 2, dims[i], true);
  }

  // intent params & code
  dv.setFloat32(56, 0.0, true);
  dv.setFloat32(60, 0.0, true);
  dv.setFloat32(64, 0.0, true);
  dv.setInt16(68, 2001, true); // NIFTI_INTENT_TIME_SERIES
  dv.setInt16(70, 16, true);   // NIFTI_TYPE_FLOAT32
  dv.setInt16(72, 32, true);   // bitpix = 32
  dv.setInt16(74, 0, true);    // slice_start

  // pixdim[8] (exact binary floats: qfac = +1.0, 2.0 x 2.0 x 2.5 mm, TR = 2.0 s)
  const pixdim = [1.0, 2.0, 2.0, 2.5, 2.0, 1.0, 1.0, 1.0];
  for (let i = 0; i < 8; i++) {
    dv.setFloat32(76 + i * 4, pixdim[i], true);
  }

  dv.setFloat32(108, voxOffset, true); // vox_offset = 416.0
  dv.setFloat32(112, 0.5, true);       // scl_slope = 0.5 (exact power of 2)
  dv.setFloat32(116, 16.0, true);      // scl_inter = 16.0 (exact power of 2)
  dv.setInt16(120, nz - 1, true);      // slice_end = 23
  buf[122] = 3;                        // slice_code = AltInc
  buf[123] = 2 | 8;                    // xyzt_units = Mm (2) | Sec (8) = 10
  dv.setFloat32(124, 1024.0, true);    // cal_max
  dv.setFloat32(128, 0.0, true);       // cal_min
  dv.setFloat32(132, 0.0625, true);    // slice_duration (exact dyadic 1/16)
  dv.setFloat32(136, 0.0, true);       // toffset

  writePaddedAscii(buf, 148, 80, 'Blood-Libs NIfTI-1 Synthetic Brain Volume');
  writePaddedAscii(buf, 228, 24, 'atlas_mni152.lut');

  // qform & sform (exact binary floats)
  dv.setInt16(252, 1, true);     // qform_code = ScannerAnat
  dv.setInt16(254, 1, true);     // sform_code = ScannerAnat
  dv.setFloat32(256, 0.0, true); // quatern_b
  dv.setFloat32(260, 0.0, true); // quatern_c
  dv.setFloat32(264, 0.5, true); // quatern_d (60 deg z-rotation, a = sqrt(0.75))
  dv.setFloat32(268, -32.0, true); // qoffset_x
  dv.setFloat32(272, -32.0, true); // qoffset_y
  dv.setFloat32(276, -30.0, true); // qoffset_z

  const srowX = [2.0, 0.0, 0.0, -32.0];
  const srowY = [0.0, 2.0, 0.0, -32.0];
  const srowZ = [0.0, 0.0, 2.5, -30.0];
  for (let i = 0; i < 4; i++) {
    dv.setFloat32(280 + i * 4, srowX[i], true);
    dv.setFloat32(296 + i * 4, srowY[i], true);
    dv.setFloat32(312 + i * 4, srowZ[i], true);
  }

  writePaddedAscii(buf, 328, 16, 'BOLD_fMRI');
  // Magic: "n+1\0"
  buf[344] = 0x6e;
  buf[345] = 0x2b;
  buf[346] = 0x31;
  buf[347] = 0x00;

  // --- Extender [1, 0, 0, 0] ---
  buf[348] = 1;
  buf[349] = 0;
  buf[350] = 0;
  buf[351] = 0;

  // --- TLV Extension 1 (32B at 352..384) ---
  dv.setInt32(352, 32, true);
  dv.setInt32(356, ext1Ecode, true);
  ext1Payload.copy(buf, 360);

  // --- TLV Extension 2 (32B at 384..416) ---
  dv.setInt32(384, 32, true);
  dv.setInt32(388, ext2Ecode, true);
  ext2Payload.copy(buf, 392);

  // --- Deterministic 4D fMRI Phantom Voxel Data (Fortran order: x + nx*(y + ny*(z + nz*t))) ---
  // Every raw voxel is an exact dyadic multiple of 0.25 in [-24.0, +511.75] so
  // `raw * 0.5 + 16.0` is strictly positive, finite, and IEEE-754 exact to the last bit.
  let state = 0x9e3779b9 >>> 0;
  for (let t = 0; t < nt; t++) {
    for (let z = 0; z < nz; z++) {
      const dz = z - 11.5;
      for (let y = 0; y < ny; y++) {
        const dy = y - 15.5;
        for (let x = 0; x < nx; x++) {
          const dx = x - 15.5;
          // Deterministic xorshift32
          state ^= (state << 13) >>> 0;
          state ^= (state >>> 17) >>> 0;
          state ^= (state << 5) >>> 0;
          const jitter = (state & 0x1f) - 16; // [-16, +15]

          const r2 = (dx * dx) / 169.0 + (dy * dy) / 196.0 + (dz * dz) / 100.0;
          let quarterUnits;
          if (r2 <= 1.0) {
            // Cortical/subcortical tissue signal + hemodynamic response across t=0..2
            const tissue = r2 > 0.64 ? 640 : 1024;
            const bold = ((x >= 18 && x <= 24 && y >= 10 && y <= 18 && z >= 8 && z <= 15) ? (t + 1) * 48 : (t * 8));
            const grad = ((x * 5 + y * 3 + z * 7) & 0xff);
            quarterUnits = tissue + bold + grad + jitter; // ~[624..1440] => [156.0..360.0]
          } else {
            // Low-intensity background noise (always > -24.0 so scaled > 4.0)
            quarterUnits = jitter * 2; // [-32..+30] => [-8.0..+7.5]
          }

          const rawF32 = Math.fround(quarterUnits * 0.25);
          const idx = x + nx * (y + ny * (z + nz * t));
          dv.setFloat32(voxOffset + idx * 4, rawF32, true);
        }
      }
    }
  }

  return buf;
}

// Independent JS wire oracle implementing the exact parity checksum specification.
function oracleOneCall(buf) {
  if (buf.length < 352) return REJECTED;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const sizeofHdr = dv.getInt32(0, true);
  if (sizeofHdr !== 348) return REJECTED;
  if (buf[344] !== 0x6e || buf[345] !== 0x2b || buf[346] !== 0x31 || buf[347] !== 0x00) {
    return REJECTED;
  }

  const ndim = dv.getInt16(40, true);
  if (ndim < 1 || ndim > 7) return REJECTED;

  let h = FNV_OFFSET;
  h = mix(h, BigInt(ndim));
  let voxelCount = 1n;
  for (let i = 1; i <= ndim; i++) {
    const d = dv.getInt16(40 + i * 2, true);
    if (d <= 0) return REJECTED;
    h = mix(h, BigInt(d));
    voxelCount *= BigInt(d);
  }

  const datatype = dv.getUint16(70, true);
  const bitpix = dv.getUint16(72, true);
  const voxOffset = BigInt(Math.trunc(dv.getFloat32(108, true)));
  const slope = dv.getFloat32(112, true);
  const inter = dv.getFloat32(116, true);
  const qformCode = dv.getUint16(252, true);
  const sformCode = dv.getUint16(254, true);
  const xyztUnits = buf[123];
  const sliceCode = buf[122];
  const intentCode = dv.getUint16(68, true);

  h = mix(h, BigInt(datatype));
  h = mix(h, BigInt(bitpix));
  h = mix(h, voxOffset);
  h = mix(h, BigInt(dv.getUint32(112, true)));
  h = mix(h, BigInt(dv.getUint32(116, true)));
  h = mix(h, BigInt(qformCode));
  h = mix(h, BigInt(sformCode));
  h = mix(h, BigInt(xyztUnits));
  h = mix(h, BigInt(sliceCode));
  h = mix(h, BigInt(intentCode));

  // pixdim[0..8]
  for (let i = 0; i < 8; i++) {
    h = mix(h, BigInt(dv.getUint32(76 + i * 4, true)));
  }
  // quatern_b/c/d + qoffset_x/y/z
  for (let i = 0; i < 6; i++) {
    h = mix(h, BigInt(dv.getUint32(256 + i * 4, true)));
  }
  // srow_x/y/z (12 floats)
  for (let i = 0; i < 12; i++) {
    h = mix(h, BigInt(dv.getUint32(280 + i * 4, true)));
  }
  // descrip[80]
  h = foldBytes(h, buf.subarray(148, 228));

  // extender[4] + TLV extensions
  h = foldBytes(h, buf.subarray(348, 352));
  let extCount = 0n;
  if (buf[348] !== 0) {
    let pos = 352;
    const end = Number(voxOffset);
    while (pos < end) {
      const esize = dv.getInt32(pos, true);
      const ecode = dv.getInt32(pos + 4, true);
      const data = buf.subarray(pos + 8, pos + esize);
      extCount += 1n;
      h = mix(h, BigInt(esize >>> 0));
      h = mix(h, BigInt(ecode >>> 0));
      h = mix(h, BigInt(data.length));
      h = foldBytes(h, data);
      pos += esize;
    }
  }
  h = mix(h, extCount);

  // Scaled Float32 voxels
  if (datatype !== 16) return REJECTED;
  const applyScale = Number.isFinite(slope) && slope !== 0.0;
  const base = Number(voxOffset);
  const n = Number(voxelCount);
  for (let i = 0; i < n; i++) {
    const raw = dv.getFloat32(base + i * 4, true);
    const scaled = applyScale ? Math.fround(Math.fround(raw * slope) + inter) : raw;
    if (Object.is(scaled, -0)) {
      throw new Error(`unexpected -0.0 at voxel ${i}`);
    }
    h = mix(h, BigInt(f32Bits(scaled)));
  }
  h = mix(h, voxelCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

const fixture = buildNifti1Fixture();
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash('sha256').update(fixture).digest('hex');
const checksum = oracleOneCall(fixture);
console.log(`fixture.bin written: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256: ${sha256}`);
console.log(`FNV-1a hex: 0x${checksum.toString(16).padStart(16, '0')}`);
console.log(`FNV-1a dec: ${checksum.toString(10)}`);
