#!/usr/bin/env node
// Deterministic fixture generator for 46-geohash-olc benchmark (Geohash + Open Location Code).
// Binary layout (little-endian):
//   Header (12 bytes):
//     [0..4]  u32 MAGIC = 0x4748_4F31 ("1OHG" / GHO1)
//     [4..8]  u32 n_geohash = 1000
//     [8..12] u32 n_olc     = 800
//   Section A (n_geohash * 17 bytes):
//     [f64 lon][f64 lat][u8 precision (5..=12)]
//   Section B (n_olc * 33 bytes):
//     [f64 lon][f64 lat][f64 ref_lon][f64 ref_lat][u8 code_len (8, 10, 11)]
//
// Every coordinate is placed strictly inside its target cell (with large margin from
// cell edges, poles, and shorten/recover thresholds) and cross-verified against exact
// IEEE-754 mirrors of both Blood `geohash_olc` and Rust `geohash` + `open-location-code`.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MAGIC = 0x4748_4f31;
const N_GEOHASH = 1000;
const N_OLC = 800;

// Deterministic xorshift32 PRNG
let rngState = 0x4667_6f6c;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}

function nextUnit() {
  return (nextU32() >>> 8) / 16777216.0; // exact dyadic in [0, 1)
}

function nextRange(lo, hi) {
  return lo + nextUnit() * (hi - lo);
}

// IEEE-754 f64 <-> u64 bit helpers
const f64Buf = new ArrayBuffer(8);
const f64View = new Float64Array(f64Buf);
const u64View = new BigUint64Array(f64Buf);
function f64ToBits(x) {
  f64View[0] = x;
  return u64View[0];
}
function bitsToF64(b) {
  u64View[0] = b;
  return f64View[0];
}

// ---- Exact Geohash mirrors (Blood `geohash.blood` & Rust `geohash/src/core.rs`) ----
const BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";
const BASE32_INV = new Map([...BASE32].map((c, i) => [c, i]));

function spread(x) {
  let v = BigInt(x >>> 0);
  v = (v | (v << 16n)) & 0x0000ffff0000ffffn;
  v = (v | (v << 8n)) & 0x00ff00ff00ff00ffn;
  v = (v | (v << 4n)) & 0x0f0f0f0f0f0f0f0fn;
  v = (v | (v << 2n)) & 0x3333333333333333n;
  v = (v | (v << 1n)) & 0x5555555555555555n;
  return v;
}

function squash(x) {
  let v = x & 0x5555555555555555n;
  v = (v | (v >> 1n)) & 0x3333333333333333n;
  v = (v | (v >> 2n)) & 0x0f0f0f0f0f0f0f0fn;
  v = (v | (v >> 4n)) & 0x00ff00ff00ff00ffn;
  v = (v | (v >> 8n)) & 0x0000ffff0000ffffn;
  v = (v | (v >> 16n)) & 0x00000000ffffffffn;
  return Number(v);
}

function interleave(evenBits, oddBits) {
  return spread(evenBits) | (spread(oddBits) << 1n);
}

function deinterleave(x) {
  return [squash(x), squash(x >> 1n)];
}

function decodeRange(x, r) {
  const p = bitsToF64((BigInt(x >>> 0) << 20n) | (1023n << 52n));
  return 2.0 * r * (p - 1.0) - r;
}

function coordToMorton64(lon, lat) {
  const latNorm = lat * 0.005555555555555556 + 1.5;
  const lonNorm = lon * 0.002777777777777778 + 1.5;
  const lat32 = Number((f64ToBits(latNorm) >> 20n) & 0xffffffffn);
  const lon32 = Number((f64ToBits(lonNorm) >> 20n) & 0xffffffffn);
  return interleave(lat32, lon32);
}

function geohashEncode(lon, lat, prec) {
  let full = coordToMorton64(lon, lat);
  let out = "";
  for (let i = 0; i < prec; i++) {
    out += BASE32[Number((full >> 59n) & 31n)];
    full = (full << 5n) & 0xffffffffffffffffn;
  }
  return out;
}

function geohashHashToU64(hash) {
  let acc = 0n;
  for (let i = 0; i < hash.length; i++) {
    acc = (acc << 5n) | BigInt(BASE32_INV.get(hash[i]));
  }
  return acc;
}

function geohashU64ToStr(hash, prec) {
  let out = "";
  for (let i = prec - 1; i >= 0; i--) {
    out += BASE32[Number((hash >> BigInt(i * 5)) & 31n)];
  }
  return out;
}

function geohashDecode(hash) {
  const bits = hash.length * 5;
  const intHash = geohashHashToU64(hash);
  const full = intHash << BigInt(64 - bits);
  const [latInt, lonInt] = deinterleave(full);
  const latMin = decodeRange(latInt, 90.0);
  const lonMin = decodeRange(lonInt, 180.0);
  const latBits = bits >> 1;
  const lonBits = bits - latBits;
  const latSpan = 180.0 * Math.pow(2, -latBits);
  const lonSpan = 360.0 * Math.pow(2, -lonBits);
  const latMax = latMin + latSpan;
  const lonMax = lonMin + lonSpan;
  return {
    minLon: lonMin,
    maxLon: lonMax,
    minLat: latMin,
    maxLat: latMax,
    cx: (lonMin + lonMax) * 0.5,
    cy: (latMin + latMax) * 0.5,
    lonErr: (lonMax - lonMin) * 0.5,
    latErr: (latMax - latMin) * 0.5,
    latBits,
    lonBits,
  };
}

function remEuclid(x, rhs) {
  const r = x % rhs;
  return r < 0 ? r + Math.abs(rhs) : r;
}

const COMPASS_DIRS = [
  [1, 0],   // N
  [1, 1],   // NE
  [0, 1],   // E
  [-1, 1],  // SE
  [-1, 0],  // S
  [-1, -1], // SW
  [0, -1],  // W
  [1, -1],  // NW
];

function geohashNeighborsRust(hash) {
  const d = geohashDecode(hash);
  return COMPASS_DIRS.map(([dlat, dlng]) => {
    const nx = remEuclid(d.cx + 2.0 * Math.abs(d.lonErr) * dlng + 180.0, 360.0) - 180.0;
    const ny = remEuclid(d.cy + 2.0 * Math.abs(d.latErr) * dlat + 90.0, 180.0) - 90.0;
    return geohashEncode(nx, ny, hash.length);
  });
}

function geohashNeighborsBlood(hash) {
  const prec = hash.length;
  const bits = prec * 5;
  const latBits = bits >> 1;
  const lonBits = bits - latBits;
  const full = geohashHashToU64(hash) << BigInt(64 - bits);
  const [lat32, lon32] = deinterleave(full);
  const latShift = 32 - latBits;
  const lonShift = 32 - lonBits;
  const latGrid = BigInt(lat32 >>> latShift);
  const lonGrid = BigInt(lon32 >>> lonShift);
  const latMax = (1n << BigInt(latBits)) - 1n;
  const lonMax = (1n << BigInt(lonBits)) - 1n;
  return COMPASS_DIRS.map(([dlat, dlng]) => {
    const nLat =
      dlat < 0
        ? latGrid === 0n ? 0n : latGrid - 1n
        : dlat > 0
          ? latGrid === latMax ? latMax : latGrid + 1n
          : latGrid;
    const nLon =
      dlng < 0
        ? lonGrid === 0n ? lonMax : lonGrid - 1n
        : dlng > 0
          ? lonGrid === lonMax ? 0n : lonGrid + 1n
          : lonGrid;
    const nextFull = interleave(Number(nLat << BigInt(latShift)), Number(nLon << BigInt(lonShift)));
    return geohashU64ToStr(nextFull >> BigInt(64 - bits), prec);
  });
}

// ---- Exact OLC mirrors (Blood `olc.blood` & Rust `open-location-code/rust`) ----
const OLC_ALPHABET = "23456789CFGHJMPQRVWX";
const OLC_INV = new Map([...OLC_ALPHABET].map((c, i) => [c, i]));
const OLC_PAIR_RES = [20.0, 1.0, 0.05, 0.0025, 0.000125];
const OLC_LAT_MULT = 25_000_000n;
const OLC_LNG_MULT = 8_192_000n;
const OLC_LAT_HALF = 2_250_000_000n;
const OLC_LAT_FULL = 4_500_000_000n;
const OLC_LNG_HALF = 1_474_560_000n;
const OLC_LNG_FULL = 2_949_120_000n;

function olcPointToInts(lon, lat) {
  let latVal = BigInt(Math.floor(lat * 25_000_000.0)) + OLC_LAT_HALF;
  if (latVal < 0n) latVal = 0n;
  else if (latVal >= OLC_LAT_FULL) latVal = OLC_LAT_FULL - 1n;

  let lngVal = BigInt(Math.floor(lon * 8_192_000.0)) + OLC_LNG_HALF;
  let rem = lngVal % OLC_LNG_FULL;
  if (rem < 0n) rem += OLC_LNG_FULL;
  return [latVal, rem];
}

function olcEncode(lon, lat, codeLen) {
  let [latV, lngV] = olcPointToInts(lon, lat);
  const work = new Array(16).fill("");
  work[8] = "+";
  if (codeLen > 10) {
    for (let g = 5; g >= 1; g--) {
      const ld = latV % 5n;
      const gd = lngV % 4n;
      work[10 + g] = OLC_ALPHABET[Number(ld * 4n + gd)];
      latV /= 5n;
      lngV /= 4n;
    }
  } else {
    latV /= 3125n;
    lngV /= 1024n;
  }
  work[9] = OLC_ALPHABET[Number(latV % 20n)];
  work[10] = OLC_ALPHABET[Number(lngV % 20n)];
  latV /= 20n;
  lngV /= 20n;
  for (let p = 6; p >= 0; p -= 2) {
    work[p] = OLC_ALPHABET[Number(latV % 20n)];
    work[p + 1] = OLC_ALPHABET[Number(lngV % 20n)];
    latV /= 20n;
    lngV /= 20n;
  }
  return work.slice(0, codeLen + 1).join("");
}

function olcDecode(code) {
  const clean = code.replace("+", "").replace(/0/g, "").toUpperCase();
  const digits = [...clean].slice(0, 15).map((c) => BigInt(OLC_INV.get(c)));
  let latI = 0n;
  let lngI = 0n;
  let heightI = 1n;
  for (let i = 0; i < 10; i += 2) {
    latI *= 20n;
    lngI *= 20n;
    heightI *= 20n;
    if (i < digits.length) {
      latI += digits[i];
      lngI += digits[i + 1];
      heightI = 1n;
    }
  }
  let widthI = heightI;
  for (let j = 10; j < 15; j++) {
    latI *= 5n;
    heightI *= 5n;
    lngI *= 4n;
    widthI *= 4n;
    if (j < digits.length) {
      latI += digits[j] / 4n;
      lngI += digits[j] % 4n;
      heightI = 1n;
      widthI = 1n;
    }
  }
  const south = Number(latI - OLC_LAT_HALF) / 25_000_000.0;
  const west = Number(lngI - OLC_LNG_HALF) / 8_192_000.0;
  const north = Number(latI + heightI - OLC_LAT_HALF) / 25_000_000.0;
  const east = Number(lngI + widthI - OLC_LNG_HALF) / 8_192_000.0;
  return {
    south,
    west,
    north,
    east,
    centerLatRust: (south + north) / 2.0,
    centerLonRust: (west + east) / 2.0,
    centerLatBlood: Math.min(90.0, south + (north - south) * 0.5),
    centerLonBlood: Math.min(180.0, west + (east - west) * 0.5),
    codeLen: digits.length,
  };
}

function olcShortenRust(code, refLon, refLat) {
  const area = olcDecode(code);
  const range = Math.max(
    Math.abs(area.centerLatRust - refLat),
    Math.abs(area.centerLonRust - refLon),
  );
  for (let i = 0; i < 3; i++) {
    const idx = 3 - i;
    if (range < OLC_PAIR_RES[idx] * 0.3) {
      return code.slice((idx + 1) * 2);
    }
  }
  return code;
}

function olcShortenBlood(code, refLon, refLat) {
  const area = olcDecode(code);
  const range = Math.max(
    Math.abs(area.centerLatBlood - refLat),
    Math.abs(area.centerLonBlood - refLon),
  );
  for (let idx = 3; idx >= 1; idx--) {
    const trim = (idx + 1) * 2;
    if (trim + 1 < code.length && range < OLC_PAIR_RES[idx] * 0.3) {
      return code.slice(trim);
    }
  }
  return code;
}

function olcRecoverRust(shortCode, refLon, refLat) {
  const spos = shortCode.indexOf("+");
  if (spos === 8) return shortCode.toUpperCase();
  const prefixLen = 8 - spos;
  const resolution = Math.pow(20, Math.floor(prefixLen / -2 + 2));
  const halfRes = resolution / 2.0;
  const prefix = olcEncode(
    Math.floor(refLon / resolution) * resolution,
    Math.floor(refLat / resolution) * resolution,
    10,
  ).slice(0, prefixLen);
  const area = olcDecode(prefix + shortCode);
  let lat = area.centerLatRust;
  let lon = area.centerLonRust;
  if (refLat + halfRes < lat && lat - resolution >= -90.0) lat -= resolution;
  else if (refLat - halfRes > lat && lat + resolution <= 90.0) lat += resolution;
  if (refLon + halfRes < lon) lon -= resolution;
  else if (refLon - halfRes > lon) lon += resolution;
  return olcEncode(lon, lat, area.codeLen);
}

function olcRecoverBlood(shortCode, refLon, refLat) {
  const spos = shortCode.indexOf("+");
  if (spos === 8) return shortCode.toUpperCase();
  const padLen = 8 - spos;
  const resolution = padLen === 2 ? 20.0 : padLen === 4 ? 1.0 : padLen === 6 ? 0.05 : 0.0025;
  const halfRes = resolution * 0.5;
  const prefix = olcEncode(refLon, refLat, 10).slice(0, padLen);
  const area = olcDecode(prefix + shortCode);
  let lat = area.centerLatBlood;
  let lon = area.centerLonBlood;
  if (refLat + halfRes < lat && lat - resolution >= -90.0) lat -= resolution;
  else if (refLat - halfRes > lat && lat + resolution <= 90.0) lat += resolution;
  if (refLon + halfRes < lon) lon -= resolution;
  else if (refLon - halfRes > lon) lon += resolution;
  return olcEncode(lon, lat, area.codeLen);
}

// Curated global cities [lon, lat] across all continents & hemispheres
const CITIES = [
  [-46.6333, -23.5505], // Sao Paulo
  [-43.1729, -22.9068], // Rio de Janeiro
  [-47.9292, -15.7801], // Brasilia
  [-74.006, 40.7128],   // New York
  [-122.4194, 37.7749], // San Francisco
  [-120.6623, 35.3003], // San Luis Obispo (georust canonical)
  [-0.1278, 51.5074],   // London
  [2.3522, 48.8566],    // Paris
  [8.5417, 47.3769],    // Zurich (Google OLC canonical)
  [139.6917, 35.6895],  // Tokyo
  [151.2093, -33.8688], // Sydney
  [103.8198, 1.3521],   // Singapore
  [31.2357, 30.0444],   // Cairo
  [18.4241, -33.9249],  // Cape Town
  [-21.9426, 64.1466],  // Reykjavik
  [-68.303, -54.8019],  // Ushuaia
  [-149.9003, 61.2181], // Anchorage
  [72.8777, 19.076],    // Mumbai
  [126.978, 37.5665],   // Seoul
  [-99.1332, 19.4326],  // Mexico City
  [-58.3816, -34.6037], // Buenos Aires
  [-79.3832, 43.6532],  // Toronto
  [13.405, 52.52],      // Berlin
  [-9.1393, 38.7223],   // Lisbon
  [55.2708, 25.2048],   // Dubai
  [36.8219, -1.2921],   // Nairobi
  [174.7633, -36.8485], // Auckland
  [178.4419, -18.1416], // Suva (near antimeridian)
  [-157.8583, 21.3069], // Honolulu
  [3.3792, 6.5244],     // Lagos
  [-77.0428, -12.0464], // Lima
  [-74.0721, 4.711],    // Bogota
  [-70.6693, -33.4489], // Santiago
  [18.0686, 59.3293],   // Stockholm
  [21.0122, 52.2297],   // Warsaw
  [28.9784, 41.0082],   // Istanbul
  [100.5018, 13.7563],  // Bangkok
  [106.8456, -6.2088],  // Jakarta
  [121.5654, 25.033],   // Taipei
  [-104.9903, 39.7392], // Denver
];

function stabilizeGeohashCoord(rawLon, rawLat, prec) {
  // Snap candidate strictly into the interior [25%, 75%] of its cell so neither
  // rounding nor precision-12 bit quantization sits near a boundary.
  const clampedLat = Math.max(-84.5, Math.min(84.5, rawLat));
  const clampedLon = Math.max(-179.95, Math.min(179.95, rawLon));
  const initialHash = geohashEncode(clampedLon, clampedLat, prec);
  const cell = geohashDecode(initialHash);
  const fx = 0.25 + 0.5 * nextUnit();
  const fy = 0.25 + 0.5 * nextUnit();
  const lon = cell.minLon + fx * (cell.maxLon - cell.minLon);
  const lat = cell.minLat + fy * (cell.maxLat - cell.minLat);

  const gh = geohashEncode(lon, lat, prec);
  if (gh !== initialHash) {
    throw new Error(`geohash stabilization drift: ${initialHash} != ${gh}`);
  }
  const dec = geohashDecode(gh);
  if (Math.abs(dec.cx - lon) > dec.lonErr * 0.8 || Math.abs(dec.cy - lat) > dec.latErr * 0.8) {
    throw new Error(`geohash point too close to edge: ${gh}`);
  }
  const nbRust = geohashNeighborsRust(gh);
  const nbBlood = geohashNeighborsBlood(gh);
  for (let d = 0; d < 8; d++) {
    if (nbRust[d] !== nbBlood[d]) {
      throw new Error(`geohash neighbor mismatch dir=${d} hash=${gh}: rust=${nbRust[d]} blood=${nbBlood[d]}`);
    }
  }
  return { lon, lat, prec, gh, nb: nbRust };
}

function stabilizeOlcRecord(rawLon, rawLat, codeLen, tier) {
  const baseLat = Math.max(-83.0, Math.min(83.0, rawLat));
  const baseLon = Math.max(-177.0, Math.min(177.0, rawLon));
  const initCode = olcEncode(baseLon, baseLat, codeLen);
  const initArea = olcDecode(initCode);

  const fx = 0.25 + 0.5 * nextUnit();
  const fy = 0.25 + 0.5 * nextUnit();
  const lon = initArea.west + fx * (initArea.east - initArea.west);
  const lat = initArea.south + fy * (initArea.north - initArea.south);
  const full = olcEncode(lon, lat, codeLen);
  if (full !== initCode) {
    throw new Error(`olc stabilization drift: ${initCode} != ${full}`);
  }
  const area = olcDecode(full);
  if (area.codeLen !== codeLen) {
    throw new Error(`olc code_len mismatch: ${area.codeLen} != ${codeLen}`);
  }

  // Pick a deterministic reference offset firmly inside the desired shortening tier,
  // avoiding all threshold boundaries (0.00075, 0.015, 0.3), avoiding trim=8 on code_len=8
  // (upstream Rust open-location-code 0.2.0 bug), and verifying exact Rust == Blood parity.
  let minOff, maxOff;
  if (tier === 8) {
    minOff = 0.00015;
    maxOff = 0.00045;
  } else if (tier === 6) {
    minOff = 0.004;
    maxOff = 0.010;
  } else if (tier === 4) {
    minOff = 0.05;
    maxOff = 0.20;
  } else {
    minOff = 0.55;
    maxOff = 1.20;
  }

  for (let attempt = 0; attempt < 64; attempt++) {
    const signLon = (nextU32() & 1) === 0 ? 1.0 : -1.0;
    const signLat = (nextU32() & 1) === 0 ? 1.0 : -1.0;
    // Make at least one axis dominate inside [minOff, maxOff], the other smaller
    const major = nextRange(minOff, maxOff);
    const minor = nextRange(minOff * 0.2, major * 0.9);
    const swapAxes = (nextU32() & 1) === 1;
    const dLon = signLon * (swapAxes ? minor : major);
    const dLat = signLat * (swapAxes ? major : minor);
    const refLon = area.centerLonRust + dLon;
    const refLat = area.centerLatRust + dLat;
    if (refLat < -85.0 || refLat > 85.0 || refLon < -179.0 || refLon > 179.0) {
      continue;
    }

    const range = Math.max(Math.abs(area.centerLatRust - refLat), Math.abs(area.centerLonRust - refLon));
    // Verify huge margin from all shorten thresholds (0.00075, 0.015, 0.3)
    if (
      Math.abs(range - 0.00075) < 0.0002 ||
      Math.abs(range - 0.015) < 0.003 ||
      Math.abs(range - 0.3) < 0.05
    ) {
      continue;
    }

    const shortRust = olcShortenRust(full, refLon, refLat);
    const shortBlood = olcShortenBlood(full, refLon, refLat);
    if (shortRust !== shortBlood) continue;

    const recRust = olcRecoverRust(shortRust, refLon, refLat);
    const recBlood = olcRecoverBlood(shortBlood, refLon, refLat);
    if (recRust !== full || recBlood !== full) continue;

    // Also confirm Rust prefix_by_reference doesn't sit near a resolution boundary
    const spos = shortRust.indexOf("+");
    if (spos < 8) {
      const prefixLen = 8 - spos;
      const res = Math.pow(20, Math.floor(prefixLen / -2 + 2));
      const fracLon = Math.abs(refLon / res - Math.round(refLon / res));
      const fracLat = Math.abs(refLat / res - Math.round(refLat / res));
      if (fracLon < 0.02 || fracLat < 0.02) continue;
    }

    return { lon, lat, refLon, refLat, codeLen, full, shortCode: shortRust, recovered: recRust };
  }
  throw new Error(`failed to stabilize OLC ref for code=${full} tier=${tier}`);
}

// Build Section A: 1,000 Geohash records (precisions 5..=12)
const geohashRecords = [];
for (let i = 0; i < N_GEOHASH; i++) {
  const prec = 5 + (i % 8); // 125 records per precision 5..=12
  let rawLon, rawLat;
  if (i < 320) {
    // Real world cities + local metropolitan jitter
    const [clon, clat] = CITIES[i % CITIES.length];
    const jitter = i < CITIES.length ? 0.0 : 0.35;
    rawLon = clon + (jitter > 0 ? nextRange(-jitter, jitter) : 0.0);
    rawLat = clat + (jitter > 0 ? nextRange(-jitter, jitter) : 0.0);
  } else if (i < 344) {
    // Antimeridian cells near ±180° to exercise wraparound neighbors in both Blood and Rust
    const side = i % 2 === 0 ? -179.97 : 179.97;
    rawLon = side;
    rawLat = nextRange(-60.0, 60.0);
  } else {
    // Global deterministic grid covering all 4 hemispheres
    const g = i - 344;
    const col = g % 32;
    const row = Math.floor(g / 32);
    rawLon = -175.0 + (col + nextUnit()) * (350.0 / 32.0);
    rawLat = -80.0 + ((row % 21) + nextUnit()) * (160.0 / 21.0);
  }
  geohashRecords.push(stabilizeGeohashCoord(rawLon, rawLat, prec));
}

// Build Section B: 800 OLC records (code_len in {8, 10, 11})
const OLC_LENS = [8, 10, 11];
const olcRecords = [];
let olcTierCounts = { 0: 0, 4: 0, 6: 0, 8: 0 };
for (let i = 0; i < N_OLC; i++) {
  const codeLen = OLC_LENS[i % OLC_LENS.length];
  let tier;
  if (codeLen === 8) {
    const m = i % 10;
    tier = m < 5 ? 6 : m < 9 ? 4 : 0; // never tier 8 on code_len=8
  } else {
    const m = i % 10;
    tier = m < 3 ? 8 : m < 6 ? 6 : m < 9 ? 4 : 0;
  }

  let rawLon, rawLat;
  if (i < 240) {
    const [clon, clat] = CITIES[i % CITIES.length];
    const jitter = i < CITIES.length ? 0.0 : 0.25;
    rawLon = clon + (jitter > 0 ? nextRange(-jitter, jitter) : 0.0);
    rawLat = clat + (jitter > 0 ? nextRange(-jitter, jitter) : 0.0);
  } else {
    const g = i - 240;
    const col = g % 28;
    const row = Math.floor(g / 28);
    rawLon = -174.0 + (col + nextUnit()) * (348.0 / 28.0);
    rawLat = -78.0 + ((row % 20) + nextUnit()) * (156.0 / 20.0);
  }
  const rec = stabilizeOlcRecord(rawLon, rawLat, codeLen, tier);
  olcRecords.push(rec);
  const trimmed = rec.full.length - rec.shortCode.length;
  olcTierCounts[trimmed] = (olcTierCounts[trimmed] || 0) + 1;
}

// Compute expected FNV-1a reference checksum (for sanity & logging)
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;
function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & U64_MASK;
}
function foldStr(h, s) {
  let acc = mix(h, s.length);
  for (let i = 0; i < s.length; i++) {
    acc = ((acc ^ BigInt(s.charCodeAt(i))) * FNV_PRIME) & U64_MASK;
  }
  return acc;
}

let refHash = FNV_OFFSET;
for (const r of geohashRecords) {
  refHash = foldStr(refHash, r.gh);
  for (const nb of r.nb) {
    refHash = foldStr(refHash, nb);
  }
}
for (const r of olcRecords) {
  refHash = foldStr(refHash, r.full);
  refHash = foldStr(refHash, r.shortCode);
  refHash = foldStr(refHash, r.recovered);
}
refHash = mix(mix(refHash, N_GEOHASH), N_OLC);

// Serialize fixture.bin
const totalSize = 12 + N_GEOHASH * 17 + N_OLC * 33;
const out = Buffer.alloc(totalSize);
let pos = 0;
out.writeUInt32LE(MAGIC, pos); pos += 4;
out.writeUInt32LE(N_GEOHASH, pos); pos += 4;
out.writeUInt32LE(N_OLC, pos); pos += 4;

for (const r of geohashRecords) {
  out.writeDoubleLE(r.lon, pos); pos += 8;
  out.writeDoubleLE(r.lat, pos); pos += 8;
  out.writeUInt8(r.prec, pos); pos += 1;
}

for (const r of olcRecords) {
  out.writeDoubleLE(r.lon, pos); pos += 8;
  out.writeDoubleLE(r.lat, pos); pos += 8;
  out.writeDoubleLE(r.refLon, pos); pos += 8;
  out.writeDoubleLE(r.refLat, pos); pos += 8;
  out.writeUInt8(r.codeLen, pos); pos += 1;
}

if (pos !== totalSize) {
  throw new Error(`write length mismatch: ${pos} != ${totalSize}`);
}

const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, out);
console.log(
  `wrote ${outPath}: ${out.length} bytes (geohash=${N_GEOHASH}, olc=${N_OLC}, olc_trim=${JSON.stringify(olcTierCounts)}, ref_fnv1a=0x${refHash.toString(16).padStart(16, "0")} / ${refHash.toString()})`,
);
