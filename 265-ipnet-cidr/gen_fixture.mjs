#!/usr/bin/env node
// Deterministic generator for the 265-ipnet-cidr benchmark fixture (`fixture.bin`)
// plus independent BigInt JS oracle matching `ipnet 2.12.3` bit-for-bit.
//
// Bundle format ("IPN1"):
//   [0..4]   magic "IPN1"
//   [4..8]   n_v4_cidrs    (u32 LE, 2400)
//   [8..12]  n_v6_cidrs    (u32 LE, 1600)
//   [12..16] n_v4_addrs    (u32 LE, 2000)
//   [16..20] n_v6_addrs    (u32 LE, 2000)
//   [20]     subnet_delta  (u8, 3)
//   [21]     host_take     (u8, 16)
//   [22]     subnet_stride (u8, 8)
//   [23]     host_stride   (u8, 8)
//   [24..]   4 consecutive sections of length-prefixed ASCII entries (`[len: u8][bytes]`)

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG (no Math.random, no Date)
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

function nextU64(rng) {
  const hi = BigInt(rng());
  const lo = BigInt(rng());
  return (hi << 32n) | lo;
}

function nextU128(rng) {
  return (nextU64(rng) << 64n) | nextU64(rng);
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rng() % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
}

// ---------------------------------------------------------------------------
// IPv4 / IPv6 formatting helpers (with realistic textual diversity for IPv6)
// ---------------------------------------------------------------------------

function fmtV4(u32) {
  const a = (u32 >>> 24) & 0xff;
  const b = (u32 >>> 16) & 0xff;
  const c = (u32 >>> 8) & 0xff;
  const d = u32 & 0xff;
  return `${a}.${b}.${c}.${d}`;
}

function v6Segments(v) {
  const segs = new Array(8);
  for (let i = 0; i < 8; i++) {
    segs[7 - i] = Number((v >> BigInt(i * 16)) & 0xffffn);
  }
  return segs;
}

function fmtV6Canonical(v, upper = false) {
  const segs = v6Segments(v);
  let bestStart = 8;
  let bestLen = 0;
  let curStart = 0;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (segs[i] === 0) {
      if (curLen === 0) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    bestStart = 8;
    bestLen = 0;
  }
  let out = "";
  let idx = 0;
  while (idx < 8) {
    if (idx === bestStart) {
      out += "::";
      idx += bestLen;
      continue;
    }
    if (idx > 0 && !(bestLen > 0 && idx === bestStart + bestLen)) {
      out += ":";
    }
    const hex = segs[idx].toString(16);
    out += upper ? hex.toUpperCase() : hex;
    idx++;
  }
  return out;
}

function fmtV6Full(v, pad = false, mixedCase = false) {
  const segs = v6Segments(v);
  return segs
    .map((s, i) => {
      let h = s.toString(16);
      if (pad) h = h.padStart(4, "0");
      if (mixedCase && (i & 1) === 0) h = h.toUpperCase();
      return h;
    })
    .join(":");
}

function fmtV6Varied(v, mode) {
  // Check IPv4-mapped form
  if ((v >> 32n) === 0xffffn && (mode % 2 === 0)) {
    return `::ffff:${fmtV4(Number(v & 0xffffffffn))}`;
  }
  const m = mode % 5;
  if (m === 0) return fmtV6Canonical(v, false);
  if (m === 1) return fmtV6Canonical(v, true);
  if (m === 2) return fmtV6Full(v, false, false);
  if (m === 3) return fmtV6Full(v, true, true);
  return fmtV6Full(v, false, true);
}

// ---------------------------------------------------------------------------
// Exact `ipnet 2.12.3` BigInt reference implementation (oracle)
// ---------------------------------------------------------------------------

const MASK32 = 0xffffffffn;
const MASK64 = 0xffffffffffffffffn;
const MASK128 = (1n << 128n) - 1n;

function v4Netmask(p) {
  if (p === 0) return 0n;
  return (MASK32 << BigInt(32 - p)) & MASK32;
}

function v4Hostmask(p) {
  if (p === 32) return 0n;
  return MASK32 >> BigInt(p);
}

function v6Netmask(p) {
  if (p === 0) return 0n;
  return (MASK128 << BigInt(128 - p)) & MASK128;
}

function v6Hostmask(p) {
  if (p === 128) return 0n;
  return MASK128 >> BigInt(p);
}

function leadingZerosBig(x, bits) {
  if (x === 0n) return bits;
  return bits - x.toString(2).length;
}

function trailingZerosBig(x, bits) {
  if (x === 0n) return bits;
  let tz = 0;
  let v = x;
  while ((v & 1n) === 0n) {
    tz++;
    v >>= 1n;
  }
  return tz;
}

function trailingOnesBig(x, bits, mask) {
  return trailingZerosBig(x ^ mask, bits);
}

function subnetsRange(start, end, minPrefix, bits, mask) {
  const out = [];
  let s = start;
  let e = end;
  while (s <= e) {
    const range = e - s;
    const rangeLz = leadingZerosBig(range, bits);
    const rangeTo = trailingOnesBig(range, bits, mask);
    const rangePl = rangeLz + rangeTo === bits ? rangeLz : rangeLz + 1;
    const startPl = bits - trailingZerosBig(s, bits);
    const pl = Math.max(rangePl, startPl, minPrefix);
    const hostmask = pl === bits ? 0n : mask >> BigInt(pl);
    const bcast = s | hostmask;
    out.push({ addr: s, prefix: pl });
    if (s === e || bcast === mask) {
      break;
    }
    s = bcast + 1n;
  }
  return out;
}

function aggregateIntervals(nets, bits, mask) {
  if (nets.length === 0) return [];
  const intervals = nets.map((n) => {
    const nm = n.prefix === 0 ? 0n : (mask << BigInt(bits - n.prefix)) & mask;
    const hm = n.prefix === bits ? 0n : mask >> BigInt(n.prefix);
    return [n.addr & nm, n.addr | hm];
  });
  intervals.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });
  const merged = [];
  for (const [s, e] of intervals) {
    if (merged.length > 0) {
      const last = merged[merged.length - 1];
      const nextAdj = last[1] === mask ? mask : last[1] + 1n;
      if (s <= nextAdj) {
        if (e > last[1]) last[1] = e;
        continue;
      }
    }
    merged.push([s, e]);
  }
  const res = [];
  for (const [s, e] of merged) {
    for (const sub of subnetsRange(s, e, 0, bits, mask)) {
      res.push(sub);
    }
  }
  return res;
}

// ---------------------------------------------------------------------------
// Corpus generation
// ---------------------------------------------------------------------------

const N_V4_CIDRS = 2400;
const N_V6_CIDRS = 1600;
const N_V4_ADDRS = 2000;
const N_V6_ADDRS = 2000;
const SUBNET_DELTA = 3;
const HOST_TAKE = 16;
const SUBNET_STRIDE = 8;
const HOST_STRIDE = 8;

const rng = makeRng(0x265c_1d41);

// 1. Generate 2,400 IPv4 CIDRs
const v4Raw = []; // { addr: BigInt, prefix: number, text: string }

function pushV4(addrU32, prefix) {
  const a = BigInt(addrU32 >>> 0);
  v4Raw.push({ addr: a, prefix, text: `${fmtV4(addrU32 >>> 0)}/${prefix}` });
}

// 1a. Cascade-mergeable sibling trees (640 entries)
// 16 complete /22 blocks each split into 4 /24s (64 entries), with occasional host bits
for (let b = 0; b < 16; b++) {
  const base = ((10 << 24) | ((10 + b * 2) << 16) | ((b * 4) << 8)) >>> 0;
  for (let s = 0; s < 4; s++) {
    const host = (s % 2 === 1) ? ((rng() % 250) + 1) : 0;
    pushV4((base + (s << 8) + host) >>> 0, 24);
  }
}
// 12 complete /21 blocks split into 8 /24s (96 entries)
for (let b = 0; b < 12; b++) {
  const base = ((172 << 24) | ((16 + (b % 12)) << 16) | ((b * 8) << 8)) >>> 0;
  for (let s = 0; s < 8; s++) {
    pushV4((base + (s << 8)) >>> 0, 24);
  }
}
// 8 complete /20 blocks split into 16 /24s (128 entries)
for (let b = 0; b < 8; b++) {
  const base = ((100 << 24) | ((64 + b) << 16) | ((b * 16) << 8)) >>> 0;
  for (let s = 0; s < 16; s++) {
    const host = (rng() % 4 === 0) ? (rng() % 255) : 0;
    pushV4((base + (s << 8) + host) >>> 0, 24);
  }
}
// 22 complete /28 blocks split into 16 /32s (352 entries)
for (let b = 0; b < 22; b++) {
  const base = ((192 << 24) | (168 << 16) | ((20 + b) << 8) | ((b % 12) * 16)) >>> 0;
  for (let s = 0; s < 16; s++) {
    pushV4((base + s) >>> 0, 32);
  }
}

// 1b. Overlapping & nested VPC/cloud hierarchies + duplicates (600 entries)
const vpcRoots = [
  [0x0a800000, 12],
  [0x0ac00000, 14],
  [0xac1c0000, 16],
  [0xc0a88000, 18],
  [0x2c000000, 10],
  [0x34400000, 12],
  [0x36e00000, 15],
  [0x68100000, 16],
  [0x8e000000, 14],
  [0x98000000, 15],
  [0xa29e0000, 16],
  [0xc6336400, 24],
  [0xcb007100, 24],
  [0x23000000, 11],
  [0x17000000, 12],
];
for (const [base, p] of vpcRoots) {
  pushV4(base, p);
  pushV4(base, p); // duplicate
  for (let k = 0; k < 38; k++) {
    const subP = Math.min(32, p + 1 + (rng() % (32 - p)));
    const hostBits = rng() & ((1 << Math.min(30, 32 - p)) - 1);
    pushV4((base | hostBits) >>> 0, subP);
  }
}

// 1c. Edge cases (60 entries): /31 p2p, /32 hosts, high-boundary Issue #71, partial sibling triples
const edgeV4 = [
  [0xfffffffc, 31],
  [0xfffffffe, 32],
  [0xffffffff, 32],
  [0x01010100, 24],
  [0x01010101, 32],
  [0x08080800, 24],
  [0x08080400, 24],
  [0x7f000000, 8],
  [0x7f000001, 32],
  [0xa9fe0000, 16],
  [0xe0000000, 24],
  [0xc0000200, 24],
  [0xc0000201, 31],
  [0xc0000202, 31],
  [0xc0000204, 30],
  [0x00000000, 8],
  [0x05000000, 16],
  [0x05010000, 16],
  [0x05020000, 16],
  [0xfe000000, 24],
];
for (const [a, p] of edgeV4) pushV4(a, p);
for (let k = 0; k < 40; k++) {
  const a = ((198 << 24) | (18 << 16) | (k << 8) | ((k % 4) * 2)) >>> 0;
  pushV4(a, k % 2 === 0 ? 31 : 30);
}

// 1d. Fill remaining up to 2,400 with realistic diverse BGP/cloud prefixes (/12../32)
const bgpPrefixes = [12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 24, 24, 25, 26, 27, 28, 29, 30, 31, 32];
while (v4Raw.length < N_V4_CIDRS) {
  const firstOctet = 11 + (rng() % 210); // avoid 0/8 and 224+
  if (firstOctet === 127) continue;
  const addr = ((firstOctet << 24) | (rng() & 0x00ffffff)) >>> 0;
  const p = bgpPrefixes[rng() % bgpPrefixes.length];
  // 25% of the time insert an adjacent sibling pair to exercise merging
  if (v4Raw.length + 1 < N_V4_CIDRS && p >= 20 && p <= 30 && (rng() % 4 === 0)) {
    const step = (1 << (32 - p)) >>> 0;
    const base = (addr & (~((step * 2) - 1))) >>> 0;
    pushV4(base, p);
    pushV4((base + step) >>> 0, p);
  } else {
    pushV4(addr, p);
  }
}
shuffle(v4Raw, rng);

// 2. Generate 1,600 IPv6 CIDRs
const v6Raw = []; // { addr: BigInt, prefix: number, text: string }

function pushV6(addr128, prefix, mode) {
  const a = addr128 & MASK128;
  v6Raw.push({ addr: a, prefix, text: `${fmtV6Varied(a, mode)}/${prefix}` });
}

// 2a. Cascade-mergeable IPv6 sibling trees (480 entries)
// 20 /48 blocks split into 8 /51s (160 entries)
for (let b = 0; b < 20; b++) {
  const base = (0x2001_0db8n << 96n) | (BigInt(0x1000 + b * 4) << 80n);
  for (let s = 0; s < 8; s++) {
    const sub = base | (BigInt(s) << 77n);
    const host = (s % 3 === 1) ? BigInt((rng() % 65535) + 1) : 0n;
    pushV6(sub | host, 51, b + s);
  }
}
// 20 /64 blocks split into 8 /67s crossing the hi/lo boundary (160 entries)
for (let b = 0; b < 20; b++) {
  const base = (0x2606_4700n << 96n) | (BigInt(0x2000 + b) << 64n);
  for (let s = 0; s < 8; s++) {
    const sub = base | (BigInt(s) << 61n);
    pushV6(sub, 67, b * 3 + s);
  }
}
// 20 /124 blocks split into 8 /127s (160 entries)
for (let b = 0; b < 20; b++) {
  const base = (0xfd00_1234_5678n << 80n) | (BigInt(b) << 16n);
  for (let s = 0; s < 8; s++) {
    pushV6(base | BigInt(s * 2), 127, b + s * 2);
  }
}

// 2b. Overlapping & nested IPv6 hierarchies + duplicates (400 entries)
const v6Roots = [
  [0x2400_cb00n << 96n, 32],
  [0x2600_1f18n << 96n, 32],
  [0x2800_03f0n << 96n, 32],
  [0x2a00_1450n << 96n, 32],
  [0x2a01_04f8n << 96n, 32],
  [0xfd10n << 112n, 24],
  [0xfd20n << 112n, 28],
  [0x2001_4860n << 96n, 32],
  [0x2607_f8b0n << 96n, 32],
  [0x2620_00fen << 96n, 48],
];
for (let ri = 0; ri < v6Roots.length; ri++) {
  const [base, p] = v6Roots[ri];
  pushV6(base, p, ri);
  pushV6(base, p, ri + 1); // duplicate in different textual format
  for (let k = 0; k < 38; k++) {
    const subP = p + 1 + (rng() % (128 - p));
    const mask = v6Hostmask(p);
    const randHost = nextU128(rng) & mask;
    pushV6(base | randHost, subP, ri + k);
  }
}

// 2c. Edge cases & IPv4-mapped IPv6 CIDRs (60 entries)
const edgeV6 = [
  [MASK128 - 3n, 127],
  [MASK128 - 1n, 128],
  [MASK128, 128],
  [1n, 128],
  [0xfe80n << 112n, 64],
  [0xff02n << 112n, 16],
  [(0xffffn << 32n) | 0xc0000200n, 120],
  [(0xffffn << 32n) | 0xc0000280n, 121],
  [(0xffffn << 32n) | 0x0a141e28n, 128],
  [(0x0064_ff9bn << 96n) | 0xc0000200n, 120],
];
for (let ei = 0; ei < edgeV6.length; ei++) {
  pushV6(edgeV6[ei][0], edgeV6[ei][1], ei * 2);
}
for (let k = 0; k < 50; k++) {
  const v4Bits = BigInt(((192 << 24) | (0 << 16) | (2 << 8) | ((k * 4) & 0xff)) >>> 0);
  pushV6((0xffffn << 32n) | v4Bits, 126 + (k % 3), 0); // ::ffff:a.b.c.d/p
}

// 2d. Fill remaining up to 1,600 with diverse global & ULA IPv6 routes
const v6Prefixes = [24, 28, 29, 32, 36, 40, 44, 48, 48, 52, 56, 60, 64, 64, 64, 80, 96, 112, 120, 126, 127, 128];
const v6GlobalHi = [0x2001, 0x2003, 0x2401, 0x2404, 0x2601, 0x2603, 0x2804, 0x2a02, 0x2a06, 0x2c0f, 0xfc00, 0xfd42];
while (v6Raw.length < N_V6_CIDRS) {
  const top16 = BigInt(v6GlobalHi[rng() % v6GlobalHi.length]);
  const a = (top16 << 112n) | (nextU128(rng) & ((1n << 112n) - 1n));
  const p = v6Prefixes[rng() % v6Prefixes.length];
  if (v6Raw.length + 1 < N_V6_CIDRS && p >= 32 && p <= 126 && (rng() % 4 === 0)) {
    const step = 1n << BigInt(128 - p);
    const pairMask = ~((step << 1n) - 1n) & MASK128;
    const base = a & pairMask;
    pushV6(base, p, v6Raw.length);
    pushV6(base | step, p, v6Raw.length + 1);
  } else {
    // Half zeroed host bits for canonical compression variety
    const val = (rng() % 2 === 0) ? (a & v6Netmask(p)) : a;
    pushV6(val, p, v6Raw.length);
  }
}
shuffle(v6Raw, rng);

// Compute aggregated tables to generate realistic hit/miss query addresses
const aggV4 = aggregateIntervals(v4Raw, 32, MASK32);
const aggV6 = aggregateIntervals(v6Raw, 128, MASK128);

// 3. Generate 2,000 IPv4 query addresses (~60% hits, ~40% misses/boundaries)
const v4Queries = [];
for (let i = 0; i < N_V4_ADDRS; i++) {
  let addr;
  if (i % 5 < 3) {
    // Pick inside an aggregated prefix
    const net = aggV4[(i * 7 + (rng() % aggV4.length)) % aggV4.length];
    const hm = v4Hostmask(net.prefix);
    const off = hm === 0n ? 0n : (BigInt(rng()) & hm);
    addr = net.addr | off;
  } else if (i % 5 === 3) {
    // Boundary probe (network - 1 or broadcast + 1)
    const net = aggV4[rng() % aggV4.length];
    const bcast = net.addr | v4Hostmask(net.prefix);
    addr = (rng() % 2 === 0)
      ? (net.addr > 0n ? net.addr - 1n : 0n)
      : (bcast < MASK32 ? bcast + 1n : MASK32);
  } else {
    addr = BigInt(rng());
  }
  v4Queries.push({ addr, text: fmtV4(Number(addr)) });
}

// 4. Generate 2,000 IPv6 query addresses (~60% hits, ~40% misses/boundaries)
const v6Queries = [];
for (let i = 0; i < N_V6_ADDRS; i++) {
  let addr;
  if (i % 5 < 3) {
    const net = aggV6[(i * 11 + (rng() % aggV6.length)) % aggV6.length];
    const hm = v6Hostmask(net.prefix);
    const off = hm === 0n ? 0n : (nextU128(rng) & hm);
    addr = net.addr | off;
  } else if (i % 5 === 3) {
    const net = aggV6[rng() % aggV6.length];
    const bcast = net.addr | v6Hostmask(net.prefix);
    addr = (rng() % 2 === 0)
      ? (net.addr > 0n ? net.addr - 1n : 0n)
      : (bcast < MASK128 ? bcast + 1n : MASK128);
  } else {
    addr = nextU128(rng);
  }
  v6Queries.push({ addr, text: fmtV6Varied(addr, i) });
}

// ---------------------------------------------------------------------------
// Serialize binary bundle "IPN1"
// ---------------------------------------------------------------------------

const chunks = [];
const hdr = Buffer.alloc(24);
hdr.write("IPN1", 0, 4, "ascii");
hdr.writeUInt32LE(N_V4_CIDRS, 4);
hdr.writeUInt32LE(N_V6_CIDRS, 8);
hdr.writeUInt32LE(N_V4_ADDRS, 12);
hdr.writeUInt32LE(N_V6_ADDRS, 16);
hdr.writeUInt8(SUBNET_DELTA, 20);
hdr.writeUInt8(HOST_TAKE, 21);
hdr.writeUInt8(SUBNET_STRIDE, 22);
hdr.writeUInt8(HOST_STRIDE, 23);
chunks.push(hdr);

function pushRecords(list) {
  for (const item of list) {
    const b = Buffer.from(item.text, "ascii");
    if (b.length > 255) throw new Error(`record too long: ${item.text}`);
    chunks.push(Buffer.from([b.length]), b);
  }
}

pushRecords(v4Raw);
pushRecords(v6Raw);
pushRecords(v4Queries);
pushRecords(v6Queries);

const bundle = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, bundle);
const sha256 = crypto.createHash("sha256").update(bundle).digest("hex");

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Oracle Checksum (exact parity with Rust + Blood)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function foldV4(h, ip) {
  return mix(h, ip & MASK32);
}

function foldV6(h, ip) {
  const hi = (ip >> 64n) & MASK64;
  const lo = ip & MASK64;
  return mix(mix(h, hi), lo);
}

function runOracle() {
  let h = FNV_OFFSET;

  // Phase 1a: IPv4 CIDRs
  for (const n of v4Raw) {
    const nm = v4Netmask(n.prefix);
    const hm = v4Hostmask(n.prefix);
    const net = n.addr & nm;
    const bcast = n.addr | hm;
    h = foldV4(h, n.addr);
    h = mix(h, BigInt(n.prefix));
    h = foldV4(h, net);
    h = foldV4(h, bcast);
    h = foldV4(h, nm);
    h = foldV4(h, hm);
    if (n.prefix > 0) {
      const sp = n.prefix - 1;
      const sn = n.addr & v4Netmask(sp);
      h = mix(h, 1n);
      h = foldV4(h, sn);
      h = mix(h, BigInt(sp));
    } else {
      h = mix(h, 0n);
    }
  }

  // Phase 1b: IPv6 CIDRs
  for (const n of v6Raw) {
    const nm = v6Netmask(n.prefix);
    const hm = v6Hostmask(n.prefix);
    const net = n.addr & nm;
    const bcast = n.addr | hm;
    h = foldV6(h, n.addr);
    h = mix(h, BigInt(n.prefix));
    h = foldV6(h, net);
    h = foldV6(h, bcast);
    h = foldV6(h, nm);
    h = foldV6(h, hm);
    if (n.prefix > 0) {
      const sp = n.prefix - 1;
      const sn = n.addr & v6Netmask(sp);
      h = mix(h, 1n);
      h = foldV6(h, sn);
      h = mix(h, BigInt(sp));
    } else {
      h = mix(h, 0n);
    }
  }

  // Phase 2a: Aggregated IPv4
  h = mix(h, BigInt(aggV4.length));
  for (const n of aggV4) {
    h = foldV4(h, n.addr);
    h = mix(h, BigInt(n.prefix));
  }

  // Phase 2b: Aggregated IPv6
  h = mix(h, BigInt(aggV6.length));
  for (const n of aggV6) {
    h = foldV6(h, n.addr);
    h = mix(h, BigInt(n.prefix));
  }

  // Helper: contains for truncated aggregated nets
  function v4ContainsIp(net, ip) {
    const bcast = net.addr | v4Hostmask(net.prefix);
    return net.addr <= ip && ip <= bcast;
  }
  function v4ContainsNet(outer, inner) {
    const onet = outer.addr & v4Netmask(outer.prefix);
    const obc = outer.addr | v4Hostmask(outer.prefix);
    const inet = inner.addr & v4Netmask(inner.prefix);
    const ibc = inner.addr | v4Hostmask(inner.prefix);
    return onet <= inet && ibc <= obc;
  }
  function v6ContainsIp(net, ip) {
    const bcast = net.addr | v6Hostmask(net.prefix);
    return net.addr <= ip && ip <= bcast;
  }
  function v6ContainsNet(outer, inner) {
    const onet = outer.addr & v6Netmask(outer.prefix);
    const obc = outer.addr | v6Hostmask(outer.prefix);
    const inet = inner.addr & v6Netmask(inner.prefix);
    const ibc = inner.addr | v6Hostmask(inner.prefix);
    return onet <= inet && ibc <= obc;
  }

  // Phase 3a: IPv4 contains_ip & contains_net
  let v4Hits = 0n;
  for (let i = 0; i < v4Queries.length; i++) {
    const ip = v4Queries[i].addr;
    let lo = 0;
    let hi = aggV4.length;
    while (lo < hi) {
      const mid = lo + ((hi - lo) >> 1);
      if (aggV4[mid].addr <= ip) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && v4ContainsIp(aggV4[lo - 1], ip)) {
      v4Hits++;
      h = mix(h, (BigInt(lo - 1) << 8n) | BigInt(aggV4[lo - 1].prefix));
    } else {
      h = mix(h, 0n);
    }
    let mask = 0n;
    for (let k = 0; k < 8; k++) {
      const j = (i * 17 + k * 73) % aggV4.length;
      if (v4ContainsIp(aggV4[j], ip)) mask |= (1n << BigInt(k));
    }
    h = mix(h, mask);
  }
  h = mix(h, v4Hits);

  let v4NetHits = 0n;
  for (const n of v4Raw) {
    const netAddr = n.addr & v4Netmask(n.prefix);
    let lo = 0;
    let hi = aggV4.length;
    while (lo < hi) {
      const mid = lo + ((hi - lo) >> 1);
      if (aggV4[mid].addr <= netAddr) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && v4ContainsNet(aggV4[lo - 1], n)) v4NetHits++;
  }
  h = mix(h, v4NetHits);

  // Phase 3b: IPv6 contains_ip & contains_net
  let v6Hits = 0n;
  for (let i = 0; i < v6Queries.length; i++) {
    const ip = v6Queries[i].addr;
    let lo = 0;
    let hi = aggV6.length;
    while (lo < hi) {
      const mid = lo + ((hi - lo) >> 1);
      if (aggV6[mid].addr <= ip) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && v6ContainsIp(aggV6[lo - 1], ip)) {
      v6Hits++;
      h = mix(h, (BigInt(lo - 1) << 8n) | BigInt(aggV6[lo - 1].prefix));
    } else {
      h = mix(h, 0n);
    }
    let mask = 0n;
    for (let k = 0; k < 8; k++) {
      const j = (i * 17 + k * 73) % aggV6.length;
      if (v6ContainsIp(aggV6[j], ip)) mask |= (1n << BigInt(k));
    }
    h = mix(h, mask);
  }
  h = mix(h, v6Hits);

  let v6NetHits = 0n;
  for (const n of v6Raw) {
    const netAddr = n.addr & v6Netmask(n.prefix);
    let lo = 0;
    let hi = aggV6.length;
    while (lo < hi) {
      const mid = lo + ((hi - lo) >> 1);
      if (aggV6[mid].addr <= netAddr) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && v6ContainsNet(aggV6[lo - 1], n)) v6NetHits++;
  }
  h = mix(h, v6NetHits);

  // Phase 3c: subnets(prefix + SUBNET_DELTA) sample
  for (let i = 0; i < aggV4.length; i += SUBNET_STRIDE) {
    const net = aggV4[i];
    if (net.prefix + SUBNET_DELTA <= 32) {
      const bcast = net.addr | v4Hostmask(net.prefix);
      for (const sub of subnetsRange(net.addr, bcast, net.prefix + SUBNET_DELTA, 32, MASK32)) {
        h = foldV4(h, sub.addr);
        h = mix(h, BigInt(sub.prefix));
      }
    }
  }
  for (let i = 0; i < aggV6.length; i += SUBNET_STRIDE) {
    const net = aggV6[i];
    if (net.prefix + SUBNET_DELTA <= 128) {
      const bcast = net.addr | v6Hostmask(net.prefix);
      for (const sub of subnetsRange(net.addr, bcast, net.prefix + SUBNET_DELTA, 128, MASK128)) {
        h = foldV6(h, sub.addr);
        h = mix(h, BigInt(sub.prefix));
      }
    }
  }

  // Phase 3d: hosts().take(HOST_TAKE) sample
  for (let i = 0; i < aggV4.length; i += HOST_STRIDE) {
    const net = aggV4[i];
    let start = net.addr;
    let end = net.addr | v4Hostmask(net.prefix);
    if (net.prefix < 31) {
      start = start < MASK32 ? start + 1n : MASK32;
      end = end > 0n ? end - 1n : 0n;
    }
    let cnt = 0n;
    let cur = start;
    while (cur <= end && cnt < BigInt(HOST_TAKE)) {
      h = foldV4(h, cur);
      cnt++;
      if (cur === MASK32) break;
      cur++;
    }
    h = mix(h, cnt);
  }
  for (let i = 0; i < aggV6.length; i += HOST_STRIDE) {
    const net = aggV6[i];
    const start = net.addr;
    const end = net.addr | v6Hostmask(net.prefix);
    let cnt = 0n;
    let cur = start;
    while (cur <= end && cnt < BigInt(HOST_TAKE)) {
      h = foldV6(h, cur);
      cnt++;
      if (cur === MASK128) break;
      cur++;
    }
    h = mix(h, cnt);
  }

  if (h === REJECTED) h ^= 1n;
  return { checksum: h, v4Hits, v4NetHits, v6Hits, v6NetHits };
}

const oracle = runOracle();
console.log(JSON.stringify({
  bytes: bundle.length,
  kib: Number((bundle.length / 1024).toFixed(2)),
  sha256,
  v4_cidrs: N_V4_CIDRS,
  v6_cidrs: N_V6_CIDRS,
  v4_addrs: N_V4_ADDRS,
  v6_addrs: N_V6_ADDRS,
  agg_v4: aggV4.length,
  agg_v6: aggV6.length,
  v4_hits: oracle.v4Hits.toString(),
  v4_net_hits: oracle.v4NetHits.toString(),
  v6_hits: oracle.v6Hits.toString(),
  v6_net_hits: oracle.v6NetHits.toString(),
  checksum_hex: "0x" + oracle.checksum.toString(16).padStart(16, "0"),
  checksum_dec: oracle.checksum.toString(),
}, null, 2));
