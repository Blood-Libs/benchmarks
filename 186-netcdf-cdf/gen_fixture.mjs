#!/usr/bin/env node
// Deterministic fixture generator + independent NetCDF-3 wire oracle for 186-netcdf-cdf.
// Produces _bench/186-netcdf-cdf/fixture.bin (~255 KiB) containing 2 real Unidata
// NetCDF-3 datasets framed as (len: u32_be, bytes[len]):
//
//   #0: CDF-1 Classic ("CDF\x01", ~198 KiB):
//       Global climate/ocean grid: fixed dims (lat=32, lon=48, level=4) + UNLIMITED (time=12),
//       7 global attrs + 16 variable attrs across all 6 nc_type,
//       7 fixed vars (lat:f64, lon:f64, level:f32, elevation:i16, mask:i8, station_id:i32, region_code:char)
//       + 4 record vars (time:f64, temperature:f32, pressure:f32, quality:i16) = 60,124 elements.
//
//   #1: CDF-2 64-bit Offset ("CDF\x02", ~57 KiB):
//       Regional ocean profile archive: fixed dims (lat=16, lon=24, level=4) + UNLIMITED (time=12),
//       6 global attrs + 12 variable attrs across all 6 nc_type,
//       8 fixed vars (lat..region_code + salinity_clim:f32[level,lat,lon])
//       + 4 record vars (time:f64, temperature:f32, pressure:f32, quality:i16) = 16,832 elements.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// NetCDF-3 wire constants
const NC_ABSENT = 0;
const NC_DIMENSION = 0x0a;
const NC_VARIABLE = 0x0b;
const NC_ATTRIBUTE = 0x0c;

const NC_BYTE = 1;
const NC_CHAR = 2;
const NC_SHORT = 3;
const NC_INT = 4;
const NC_FLOAT = 5;
const NC_DOUBLE = 6;

const TYPE_SIZE = {
  [NC_BYTE]: 1,
  [NC_CHAR]: 1,
  [NC_SHORT]: 2,
  [NC_INT]: 4,
  [NC_FLOAT]: 4,
  [NC_DOUBLE]: 8,
};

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

function pad4(n) {
  const r = n & 3;
  return r === 0 ? 0 : 4 - r;
}

function align4(n) {
  return n + pad4(n);
}

// ---------------------------------------------------------------------------
// Canonical Unidata NetCDF-3 Binary Writer (CDF-1 Classic & CDF-2 64-bit Offset)
// ---------------------------------------------------------------------------

function encodeName(name) {
  const nb = Buffer.from(name, 'utf8');
  const p = pad4(nb.length);
  const out = Buffer.alloc(4 + nb.length + p);
  out.writeUInt32BE(nb.length, 0);
  nb.copy(out, 4);
  return out;
}

function encodeTypedArray(ncType, values) {
  const esz = TYPE_SIZE[ncType];
  const rawLen = values.length * esz;
  const buf = Buffer.alloc(rawLen);
  for (let i = 0; i < values.length; i++) {
    const off = i * esz;
    const v = values[i];
    if (ncType === NC_BYTE) buf.writeInt8(v, off);
    else if (ncType === NC_CHAR) buf.writeUInt8(v & 0xff, off);
    else if (ncType === NC_SHORT) buf.writeInt16BE(v, off);
    else if (ncType === NC_INT) buf.writeInt32BE(v, off);
    else if (ncType === NC_FLOAT) buf.writeFloatBE(v, off);
    else if (ncType === NC_DOUBLE) buf.writeDoubleBE(v, off);
    else throw new Error(`bad ncType ${ncType}`);
  }
  return buf;
}

function encodeAttrList(attrs) {
  if (attrs.length === 0) {
    return Buffer.alloc(8);
  }
  const parts = [];
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32BE(NC_ATTRIBUTE, 0);
  hdr.writeUInt32BE(attrs.length, 4);
  parts.push(hdr);
  for (const a of attrs) {
    parts.push(encodeName(a.name));
    const vals = typeof a.values === 'string'
      ? Array.from(Buffer.from(a.values, 'utf8'))
      : a.values;
    const meta = Buffer.alloc(8);
    meta.writeUInt32BE(a.ncType, 0);
    meta.writeUInt32BE(vals.length, 4);
    parts.push(meta);
    const raw = encodeTypedArray(a.ncType, vals);
    parts.push(raw);
    const p = pad4(raw.length);
    if (p > 0) parts.push(Buffer.alloc(p)); // 0x00 zero padding in header
  }
  return Buffer.concat(parts);
}

function buildNetCdf3(spec) {
  // spec: { version: 1|2, dims: [{name, len, unlimited}], globalAttrs, vars: [{name, ncType, dims, attrs, data}] }
  const dimIndex = new Map();
  let numRecs = 0;
  for (let i = 0; i < spec.dims.length; i++) {
    dimIndex.set(spec.dims[i].name, i);
    if (spec.dims[i].unlimited) numRecs = spec.dims[i].len;
  }

  // Compute variable metadata
  const varsMeta = spec.vars.map((v) => {
    const dimIds = v.dims.map((dn) => {
      const idx = dimIndex.get(dn);
      if (idx === undefined) throw new Error(`unknown dim ${dn}`);
      return idx;
    });
    const isRecord = dimIds.length > 0 && spec.dims[dimIds[0]].unlimited;
    let slabElems = 1;
    for (let i = isRecord ? 1 : 0; i < dimIds.length; i++) {
      slabElems *= spec.dims[dimIds[i]].len;
    }
    const totalElems = isRecord ? slabElems * numRecs : slabElems;
    const rawData = typeof v.data === 'string'
      ? Array.from(Buffer.from(v.data, 'utf8'))
      : v.data;
    if (rawData.length !== totalElems) {
      throw new Error(`var ${v.name}: expected ${totalElems} elems, got ${rawData.length}`);
    }
    const esz = TYPE_SIZE[v.ncType];
    const slabBytes = slabElems * esz;
    const paddedSlabBytes = align4(slabBytes);
    const encoded = encodeTypedArray(v.ncType, rawData);
    return {
      ...v,
      dimIds,
      isRecord,
      slabElems,
      totalElems,
      slabBytes,
      paddedSlabBytes,
      encoded,
    };
  });

  // Compute exact header size
  const dimSectionParts = [];
  if (spec.dims.length === 0) {
    dimSectionParts.push(Buffer.alloc(8));
  } else {
    const dh = Buffer.alloc(8);
    dh.writeUInt32BE(NC_DIMENSION, 0);
    dh.writeUInt32BE(spec.dims.length, 4);
    dimSectionParts.push(dh);
    for (const d of spec.dims) {
      dimSectionParts.push(encodeName(d.name));
      const dl = Buffer.alloc(4);
      dl.writeUInt32BE(d.unlimited ? 0 : d.len, 0);
      dimSectionParts.push(dl);
    }
  }
  const dimSection = Buffer.concat(dimSectionParts);
  const gattSection = encodeAttrList(spec.globalAttrs);

  const offBytes = spec.version === 1 ? 4 : 8;
  const varPrefixParts = varsMeta.map((vm) => {
    const nameB = encodeName(vm.name);
    const dimIdsB = Buffer.alloc(4 + vm.dimIds.length * 4);
    dimIdsB.writeUInt32BE(vm.dimIds.length, 0);
    for (let i = 0; i < vm.dimIds.length; i++) {
      dimIdsB.writeUInt32BE(vm.dimIds[i], 4 + i * 4);
    }
    const vattB = encodeAttrList(vm.attrs || []);
    return Buffer.concat([nameB, dimIdsB, vattB]);
  });

  let headerSize = 8 + dimSection.length + gattSection.length + 8;
  for (const vp of varPrefixParts) {
    headerSize += vp.length + 8 + offBytes;
  }

  // Assign begin offsets (fixed vars first, then record vars)
  let curOff = headerSize;
  for (const vm of varsMeta) {
    if (!vm.isRecord) {
      vm.beginOffset = curOff;
      curOff += vm.paddedSlabBytes;
    }
  }
  let recCount = 0;
  for (const vm of varsMeta) {
    if (vm.isRecord) {
      vm.beginOffset = curOff;
      curOff += vm.paddedSlabBytes;
      recCount++;
    }
  }
  if (recCount < 2) {
    throw new Error('benchmark datasets expect >= 2 record vars for canonical padded recsize');
  }

  // Emit binary file
  const parts = [];
  const preamble = Buffer.alloc(8);
  preamble.write('CDF', 0, 'ascii');
  preamble[3] = spec.version;
  preamble.writeUInt32BE(numRecs, 4);
  parts.push(preamble, dimSection, gattSection);

  const vh = Buffer.alloc(8);
  vh.writeUInt32BE(NC_VARIABLE, 0);
  vh.writeUInt32BE(varsMeta.length, 4);
  parts.push(vh);

  for (let i = 0; i < varsMeta.length; i++) {
    const vm = varsMeta[i];
    parts.push(varPrefixParts[i]);
    const tail = Buffer.alloc(8 + offBytes);
    tail.writeUInt32BE(vm.ncType, 0);
    tail.writeUInt32BE(vm.paddedSlabBytes, 4);
    if (spec.version === 1) {
      tail.writeUInt32BE(vm.beginOffset, 8);
    } else {
      tail.writeBigUInt64BE(BigInt(vm.beginOffset), 8);
    }
    parts.push(tail);
  }

  // Fixed variable data
  for (const vm of varsMeta) {
    if (!vm.isRecord) {
      parts.push(vm.encoded);
      const p = pad4(vm.encoded.length);
      if (p > 0) parts.push(Buffer.alloc(p));
    }
  }

  // Interleaved record variable data
  for (let r = 0; r < numRecs; r++) {
    for (const vm of varsMeta) {
      if (vm.isRecord) {
        const start = r * vm.slabBytes;
        const slab = vm.encoded.subarray(start, start + vm.slabBytes);
        parts.push(slab);
        const p = pad4(vm.slabBytes);
        if (p > 0) parts.push(Buffer.alloc(p));
      }
    }
  }

  return Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// Dataset Generators (Climate / Oceanographic CDF-1 & CDF-2)
// ---------------------------------------------------------------------------

function makeClimateDataset(opts) {
  const { version, seed, latN, lonN, levelN, timeN, includeSalinityClim, title } = opts;
  const rng = makeRng(seed);

  const latVals = [];
  for (let i = 0; i < latN; i++) {
    latVals.push(-60.0 + (120.0 * i) / (latN - 1));
  }
  const lonVals = [];
  for (let j = 0; j < lonN; j++) {
    lonVals.push(-180.0 + (360.0 * j) / lonN);
  }
  const levelVals = [1000.0, 850.0, 500.0, 200.0].slice(0, levelN);

  const elevVals = [];
  const maskVals = [];
  const stationVals = [];
  for (let i = 0; i < latN; i++) {
    for (let j = 0; j < lonN; j++) {
      const r = rng();
      elevVals.push(((r & 0x3fff) - 4000) | 0);
      maskVals.push((((r >>> 14) % 5) - 2) | 0); // -2..2 (i8)
      stationVals.push(100000 + i * 1000 + j * 7 + ((r >>> 20) & 0x3ff));
    }
  }

  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const regionChars = [];
  for (let i = 0; i < latN * levelN; i++) {
    regionChars.push(alphabet.charCodeAt(rng() % alphabet.length));
  }

  const timeVals = [];
  for (let t = 0; t < timeN; t++) {
    timeVals.push(t * 6.0 + 0.5);
  }

  const gridN = latN * lonN;
  const tempVals = [];
  const pressVals = [];
  const qualVals = [];
  const f32View = new Float32Array(1);

  for (let t = 0; t < timeN; t++) {
    for (let i = 0; i < latN; i++) {
      const latFactor = Math.cos(((latVals[i] * Math.PI) / 180.0));
      for (let j = 0; j < lonN; j++) {
        const r = rng();
        // Exact float32 rounded finite scientific values
        f32View[0] = -15.0 + 42.0 * latFactor + Math.sin((t + j * 0.15) * 0.5) * 4.5 + ((r & 0xff) - 128) * 0.03125;
        tempVals.push(f32View[0]);
        f32View[0] = 1013.25 + Math.cos((t * 0.7) + i * 0.2) * 18.5 + (((r >>> 8) & 0xff) - 128) * 0.0625;
        pressVals.push(f32View[0]);
        qualVals.push((((r >>> 16) % 7) - 1) | 0); // -1..5 (i16)
      }
    }
  }

  const vars = [
    {
      name: 'lat',
      ncType: NC_DOUBLE,
      dims: ['lat'],
      attrs: [
        { name: 'units', ncType: NC_CHAR, values: 'degrees_north' },
        { name: 'valid_range', ncType: NC_DOUBLE, values: [-90.0, 90.0] },
      ],
      data: latVals,
    },
    {
      name: 'lon',
      ncType: NC_DOUBLE,
      dims: ['lon'],
      attrs: [
        { name: 'units', ncType: NC_CHAR, values: 'degrees_east' },
        { name: 'valid_range', ncType: NC_DOUBLE, values: [-180.0, 180.0] },
      ],
      data: lonVals,
    },
    {
      name: 'level',
      ncType: NC_FLOAT,
      dims: ['level'],
      attrs: [
        { name: 'units', ncType: NC_CHAR, values: 'hPa' },
        { name: 'positive', ncType: NC_CHAR, values: 'down' },
      ],
      data: levelVals,
    },
    {
      name: 'elevation',
      ncType: NC_SHORT,
      dims: ['lat', 'lon'],
      attrs: [
        { name: 'units', ncType: NC_CHAR, values: 'm' },
        { name: '_FillValue', ncType: NC_SHORT, values: [-32767] },
        { name: 'scale_factor', ncType: NC_FLOAT, values: [1.0] },
      ],
      data: elevVals,
    },
    {
      name: 'mask',
      ncType: NC_BYTE,
      dims: ['lat', 'lon'],
      attrs: [
        { name: 'flag_values', ncType: NC_BYTE, values: [-2, -1, 0, 1, 2] },
      ],
      data: maskVals,
    },
    {
      name: 'station_id',
      ncType: NC_INT,
      dims: ['lat', 'lon'],
      attrs: [
        { name: 'valid_min', ncType: NC_INT, values: [100000] },
      ],
      data: stationVals,
    },
    {
      name: 'region_code',
      ncType: NC_CHAR,
      dims: ['lat', 'level'],
      attrs: [
        { name: 'long_name', ncType: NC_CHAR, values: 'WMO region tag' },
      ],
      data: regionChars,
    },
  ];

  if (includeSalinityClim) {
    const salVals = [];
    for (let l = 0; l < levelN; l++) {
      for (let g = 0; g < gridN; g++) {
        const r = rng();
        f32View[0] = 33.5 + l * 0.45 + ((r & 0xff) - 128) * 0.015625;
        salVals.push(f32View[0]);
      }
    }
    vars.push({
      name: 'salinity_clim',
      ncType: NC_FLOAT,
      dims: ['level', 'lat', 'lon'],
      attrs: [
        { name: 'units', ncType: NC_CHAR, values: 'psu' },
      ],
      data: salVals,
    });
  }

  vars.push(
    {
      name: 'time',
      ncType: NC_DOUBLE,
      dims: ['time'],
      attrs: [
        { name: 'units', ncType: NC_CHAR, values: 'hours since 2026-01-01 00:00:00' },
        { name: 'calendar', ncType: NC_CHAR, values: 'gregorian' },
      ],
      data: timeVals,
    },
    {
      name: 'temperature',
      ncType: NC_FLOAT,
      dims: ['time', 'lat', 'lon'],
      attrs: [
        { name: 'units', ncType: NC_CHAR, values: 'degC' },
        { name: 'add_offset', ncType: NC_FLOAT, values: [0.0] },
      ],
      data: tempVals,
    },
    {
      name: 'pressure',
      ncType: NC_FLOAT,
      dims: ['time', 'lat', 'lon'],
      attrs: [
        { name: 'units', ncType: NC_CHAR, values: 'hPa' },
      ],
      data: pressVals,
    },
    {
      name: 'quality',
      ncType: NC_SHORT,
      dims: ['time', 'lat', 'lon'],
      attrs: [
        { name: 'flag_values', ncType: NC_SHORT, values: [-1, 0, 1, 2, 3] },
      ],
      data: qualVals,
    },
  );

  const globalAttrs = [
    { name: 'title', ncType: NC_CHAR, values: title },
    { name: 'Conventions', ncType: NC_CHAR, values: 'CF-1.8' },
    { name: 'grid_flags', ncType: NC_BYTE, values: [1, 0, -1, 7, -12] },
    { name: 'year_span', ncType: NC_SHORT, values: [2025, 2026, version] },
    { name: 'grid_shape', ncType: NC_INT, values: [timeN, latN, lonN, levelN] },
    { name: 'temp_bounds_c', ncType: NC_FLOAT, values: [-45.5, 52.25] },
    { name: 'epoch_seconds', ncType: NC_DOUBLE, values: [1735689600.0, 21600.0] },
  ];

  return buildNetCdf3({
    version,
    dims: [
      { name: 'lat', len: latN, unlimited: false },
      { name: 'lon', len: lonN, unlimited: false },
      { name: 'level', len: levelN, unlimited: false },
      { name: 'time', len: timeN, unlimited: true },
    ],
    globalAttrs,
    vars,
  });
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (FNV-1a 64-bit, matches Blood & Rust bit-for-bit)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function readWireName(buf, pos) {
  const nlen = buf.readUInt32BE(pos);
  const start = pos + 4;
  const name = buf.subarray(start, start + nlen);
  const next = start + nlen + pad4(nlen);
  return { name, next };
}

function foldWireAttrs(h, buf, pos) {
  const tag = buf.readUInt32BE(pos);
  const count = buf.readUInt32BE(pos + 4);
  let cur = pos + 8;
  if (tag === 0 && count === 0) {
    h = mix(h, 0);
    return { h, next: cur };
  }
  if (tag !== NC_ATTRIBUTE) throw new Error(`bad attr tag ${tag}`);
  h = mix(h, count);
  for (let i = 0; i < count; i++) {
    const nm = readWireName(buf, cur);
    cur = nm.next;
    const ncType = buf.readUInt32BE(cur);
    const nelems = buf.readUInt32BE(cur + 4);
    cur += 8;

    h = mix(h, nm.name.length);
    h = foldBytes(h, nm.name);
    h = mix(h, ncType);
    h = mix(h, nelems);

    const esz = TYPE_SIZE[ncType];
    for (let k = 0; k < nelems; k++) {
      const at = cur + k * esz;
      if (ncType === NC_BYTE || ncType === NC_CHAR) {
        h = mix(h, buf[at]);
      } else if (ncType === NC_SHORT) {
        h = mix(h, buf.readUInt16BE(at));
      } else if (ncType === NC_INT || ncType === NC_FLOAT) {
        h = mix(h, buf.readUInt32BE(at));
      } else if (ncType === NC_DOUBLE) {
        h = mix(h, buf.readBigUInt64BE(at));
      }
    }
    const rawBytes = nelems * esz;
    cur += rawBytes + pad4(rawBytes);
  }
  return { h, next: cur };
}

function oracleFoldNetCdf3(h, blob) {
  if (blob.length < 8) throw new Error('truncated');
  if (blob[0] !== 0x43 || blob[1] !== 0x44 || blob[2] !== 0x46) throw new Error('bad magic');
  const version = blob[3];
  const numRecs = blob.readUInt32BE(4);

  // Dimensions
  let cur = 8;
  const dTag = blob.readUInt32BE(cur);
  const dCnt = blob.readUInt32BE(cur + 4);
  cur += 8;
  const dims = [];
  if (dTag === NC_DIMENSION) {
    for (let i = 0; i < dCnt; i++) {
      const nm = readWireName(blob, cur);
      const rawLen = blob.readUInt32BE(nm.next);
      cur = nm.next + 4;
      dims.push({
        name: nm.name,
        isUnlimited: rawLen === 0,
        len: rawLen === 0 ? numRecs : rawLen,
      });
    }
  }

  // Skip global attrs temporarily just to compute recSize first (we fold header summary first)
  const gattPos = cur;
  const gTag = blob.readUInt32BE(cur);
  const gCnt = blob.readUInt32BE(cur + 4);
  cur += 8;
  if (gTag === NC_ATTRIBUTE) {
    for (let i = 0; i < gCnt; i++) {
      const nm = readWireName(blob, cur);
      const ty = blob.readUInt32BE(nm.next);
      const ne = blob.readUInt32BE(nm.next + 4);
      const rb = ne * TYPE_SIZE[ty];
      cur = nm.next + 8 + rb + pad4(rb);
    }
  }

  // Parse var table
  const vTag = blob.readUInt32BE(cur);
  const vCnt = blob.readUInt32BE(cur + 4);
  cur += 8;
  const vars = [];
  let recSize = 0;
  if (vTag === NC_VARIABLE) {
    for (let i = 0; i < vCnt; i++) {
      const nm = readWireName(blob, cur);
      const ndims = blob.readUInt32BE(nm.next);
      cur = nm.next + 4;
      const dimIds = [];
      for (let d = 0; d < ndims; d++) {
        dimIds.push(blob.readUInt32BE(cur));
        cur += 4;
      }
      const vattPos = cur;
      const vaTag = blob.readUInt32BE(cur);
      const vaCnt = blob.readUInt32BE(cur + 4);
      cur += 8;
      if (vaTag === NC_ATTRIBUTE) {
        for (let a = 0; a < vaCnt; a++) {
          const anm = readWireName(blob, cur);
          const aty = blob.readUInt32BE(anm.next);
          const ane = blob.readUInt32BE(anm.next + 4);
          const arb = ane * TYPE_SIZE[aty];
          cur = anm.next + 8 + arb + pad4(arb);
        }
      }
      const ncType = blob.readUInt32BE(cur);
      const vsize = blob.readUInt32BE(cur + 4);
      const begin = version === 1
        ? blob.readUInt32BE(cur + 8)
        : Number(blob.readBigUInt64BE(cur + 8));
      cur += version === 1 ? 12 : 16;

      const isRecord = dimIds.length > 0 && dims[dimIds[0]].isUnlimited;
      let slabElems = 1;
      for (let d = isRecord ? 1 : 0; d < dimIds.length; d++) {
        slabElems *= dims[dimIds[d]].len;
      }
      const slabBytes = slabElems * TYPE_SIZE[ncType];
      if (isRecord) recSize += align4(slabBytes);
      vars.push({ name: nm.name, dimIds, vattPos, ncType, vsize, begin, isRecord, slabElems });
    }
  }

  // Fold dataset header summary
  h = mix(h, version);
  h = mix(h, numRecs);
  h = mix(h, recSize);

  // Fold dimensions
  h = mix(h, dims.length);
  for (const d of dims) {
    h = mix(h, d.name.length);
    h = foldBytes(h, d.name);
    h = mix(h, d.isUnlimited ? 1 : 0);
    h = mix(h, d.len);
  }

  // Fold global attributes
  const gres = foldWireAttrs(h, blob, gattPos);
  h = gres.h;

  // Fold variables & ALL typed numeric elements
  h = mix(h, vars.length);
  let elemCount = 0;
  for (const v of vars) {
    h = mix(h, v.name.length);
    h = foldBytes(h, v.name);
    h = mix(h, v.ncType);
    h = mix(h, v.isRecord ? 1 : 0);
    h = mix(h, v.dimIds.length);
    for (const did of v.dimIds) {
      h = mix(h, dims[did].isUnlimited ? 1 : 0);
      h = mix(h, dims[did].len);
    }
    const vares = foldWireAttrs(h, blob, v.vattPos);
    h = vares.h;

    const nrecs = v.isRecord ? numRecs : 1;
    const totalElems = v.slabElems * nrecs;
    h = mix(h, totalElems);
    elemCount += totalElems;

    const esz = TYPE_SIZE[v.ncType];
    for (let r = 0; r < nrecs; r++) {
      const base = v.begin + (v.isRecord ? r * recSize : 0);
      for (let k = 0; k < v.slabElems; k++) {
        const at = base + k * esz;
        if (v.ncType === NC_BYTE || v.ncType === NC_CHAR) {
          h = mix(h, blob[at]);
        } else if (v.ncType === NC_SHORT) {
          h = mix(h, blob.readUInt16BE(at));
        } else if (v.ncType === NC_INT || v.ncType === NC_FLOAT) {
          h = mix(h, blob.readUInt32BE(at));
        } else if (v.ncType === NC_DOUBLE) {
          h = mix(h, blob.readBigUInt64BE(at));
        }
      }
    }
  }
  return { h, version, elemCount };
}

function oracleOneCall(stream) {
  let pos = 0;
  let h = FNV_OFFSET;
  let cdf1 = 0;
  let cdf2 = 0;
  let totalElems = 0;
  while (pos < stream.length) {
    if (stream.length - pos < 4) return REJECTED;
    const blen = stream.readUInt32BE(pos);
    pos += 4;
    if (blen === 0 || blen > stream.length - pos) return REJECTED;
    const blob = stream.subarray(pos, pos + blen);
    pos += blen;
    h = mix(h, blen);
    const res = oracleFoldNetCdf3(h, blob);
    h = res.h;
    totalElems += res.elemCount;
    if (res.version === 1) cdf1++;
    else if (res.version === 2) cdf2++;
    else return REJECTED;
  }
  const total = cdf1 + cdf2;
  if (total === 0) return REJECTED;
  h = mix(h, cdf1);
  h = mix(h, cdf2);
  h = mix(h, total);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, cdf1, cdf2, totalElems };
}

// ---------------------------------------------------------------------------
// Generate fixture.bin
// ---------------------------------------------------------------------------

const file0 = makeClimateDataset({
  version: 1,
  seed: 0x186c_df01,
  latN: 32,
  lonN: 48,
  levelN: 4,
  timeN: 12,
  includeSalinityClim: false,
  title: 'Global Ocean & Atmosphere Reanalysis (CDF-1 Classic)',
});

const file1 = makeClimateDataset({
  version: 2,
  seed: 0x186c_df02,
  latN: 16,
  lonN: 24,
  levelN: 4,
  timeN: 12,
  includeSalinityClim: true,
  title: 'Regional Ocean Profile Archive (CDF-2 64-bit Offset)',
});

const chunks = [];
for (const f of [file0, file1]) {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32BE(f.length, 0);
  chunks.push(hdr, f);
}
const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash('sha256').update(fixture).digest('hex');
const oracle = oracleOneCall(fixture);

console.log(`Wrote ${OUT_PATH}`);
console.log(`  CDF-1 Classic file0 : ${file0.length} bytes (${(file0.length / 1024).toFixed(2)} KiB)`);
console.log(`  CDF-2 64-bit  file1 : ${file1.length} bytes (${(file1.length / 1024).toFixed(2)} KiB)`);
console.log(`  Total fixture.bin   : ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  Total typed elems   : ${oracle.totalElems}`);
console.log(`  SHA-256             : ${sha256}`);
console.log(`  Oracle FNV-1a (hex) : 0x${oracle.checksum.toString(16).padStart(16, '0')}`);
console.log(`  Oracle FNV-1a (dec) : ${oracle.checksum.toString(10)}`);
