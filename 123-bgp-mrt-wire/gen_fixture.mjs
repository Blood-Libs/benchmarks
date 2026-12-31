#!/usr/bin/env node
// Deterministic RFC 6396 / RFC 4271 MRT fixture generator and independent FNV-1a wire oracle
// for 123-bgp-mrt-wire.
//
// Produces `fixture.bin` (~180-220 KiB), a standard concatenated RFC 6396 MRT binary stream:
//   - 1   TABLE_DUMP_V2 / PEER_INDEX_TABLE (16 peers: 8 IPv4 + 8 IPv6, 4-byte ASN)
//   - 120 TABLE_DUMP_V2 / RIB_IPV4_UNICAST (3-5 RibEntries each with full attributes)
//   - 80  TABLE_DUMP_V2 / RIB_IPV6_UNICAST (3-5 RibEntries each with abbreviated MP_REACH_NLRI + attrs)
//   - 120 BGP4MP / MESSAGE_AS4 (52 IPv4 UPDATE, 48 IPv6 UPDATE, 10 OPEN w/ caps, 5 KEEPALIVE, 5 NOTIFICATION)
// Total: 321 MRT records.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (SplitMix64, zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x517cc1b727220a95n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn) >>> 0;
}
function nextRange(max) {
  return nextU32() % max;
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Wrapping Hash Oracle (exact contract shared with Blood & Rust)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & U64_MASK)) * FNV_PRIME) & U64_MASK;
}
function foldBytes(h, bytes) {
  let acc = h;
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc ^ BigInt(bytes[i])) * FNV_PRIME) & U64_MASK;
  }
  return acc;
}
function foldIpv4(h, v4) {
  return mix(h, v4 >>> 0);
}
function foldIpv6(h, v6) {
  return mix(mix(h, v6.hi), v6.lo);
}
function foldIp(h, ip) {
  if (ip.kind === 4) return foldIpv4(mix(h, 4n), ip.v4);
  return foldIpv6(mix(h, 6n), ip.v6);
}
function foldPrefix(h, p) {
  if (p.kind === 4) return mix(foldIpv4(mix(h, 4n), p.v4), p.len);
  return mix(foldIpv6(mix(h, 6n), p.v6), p.len);
}
function foldNlriPrefix(h, np) {
  let acc = foldPrefix(h, np.prefix);
  const pidMix = np.pathId === null ? 0n : (1n << 32n) | BigInt(np.pathId >>> 0);
  return mix(acc, pidMix);
}
function foldNextHop(h, nh) {
  if (nh.kind === "none") return mix(h, 0n);
  if (nh.kind === "v4") return foldIpv4(mix(h, 4n), nh.v4);
  if (nh.kind === "v6") return foldIpv6(mix(h, 16n), nh.v6);
  if (nh.kind === "v6ll") return foldIpv6(foldIpv6(mix(h, 32n), nh.global), nh.linkLocal);
  throw new Error(`unexpected next hop kind ${nh.kind}`);
}
function foldAsPath(h, segs) {
  let acc = mix(h, segs.length);
  for (const s of segs) {
    acc = mix(mix(acc, s.type), s.asns.length);
    for (const a of s.asns) acc = mix(acc, a >>> 0);
  }
  return acc;
}
function foldAttributes(h, attrs) {
  let acc = mix(h, attrs.length);
  for (const a of attrs) {
    switch (a.type) {
      case 1: // ORIGIN
        acc = mix(mix(acc, 1n), a.origin);
        break;
      case 2: // AS_PATH
        acc = foldAsPath(mix(acc, 2n), a.segments);
        break;
      case 3: // NEXT_HOP
        acc = foldIpv4(mix(acc, 3n), a.v4);
        break;
      case 4: // MED
        acc = mix(mix(acc, 4n), a.med >>> 0);
        break;
      case 5: // LOCAL_PREF
        acc = mix(mix(acc, 5n), a.localPref >>> 0);
        break;
      case 6: // ATOMIC_AGGREGATE
        acc = mix(acc, 6n);
        break;
      case 7: // AGGREGATOR
        acc = foldIpv4(mix(mix(acc, 7n), a.asn >>> 0), a.ip);
        break;
      case 8: // COMMUNITIES
        acc = mix(mix(acc, 8n), a.communities.length);
        for (const c of a.communities) acc = mix(acc, c >>> 0);
        break;
      case 9: // ORIGINATOR_ID
        acc = foldIpv4(mix(acc, 9n), a.ip);
        break;
      case 10: // CLUSTER_LIST
        acc = mix(mix(acc, 10n), a.clusters.length);
        for (const id of a.clusters) acc = mix(acc, id >>> 0);
        break;
      case 14: // MP_REACH_NLRI
        acc = mix(mix(mix(acc, 14n), a.afi), a.safi);
        acc = foldNextHop(acc, a.nextHop);
        acc = mix(acc, a.prefixes.length);
        for (const p of a.prefixes) acc = foldNlriPrefix(acc, p);
        break;
      case 15: // MP_UNREACH_NLRI
        acc = mix(mix(mix(acc, 15n), a.afi), a.safi);
        acc = mix(acc, a.prefixes.length);
        for (const p of a.prefixes) acc = foldNlriPrefix(acc, p);
        break;
      case 16: // EXTENDED_COMMUNITIES
        acc = mix(mix(acc, 16n), a.extComms.length);
        for (const ec of a.extComms) acc = mix(acc, ec);
        break;
      case 32: // LARGE_COMMUNITIES
        acc = mix(mix(acc, 32n), a.largeComms.length);
        for (const lc of a.largeComms) {
          acc = mix(mix(mix(acc, lc.ga >>> 0), lc.ld1 >>> 0), lc.ld2 >>> 0);
        }
        break;
      default:
        throw new Error(`unhandled attr type ${a.type}`);
    }
  }
  return acc;
}

// ---------------------------------------------------------------------------
// Wire Byte Builder
// ---------------------------------------------------------------------------
class Buf {
  constructor() {
    this.parts = [];
  }
  u8(v) {
    this.parts.push(Buffer.from([v & 0xff]));
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(v & 0xffff, 0);
    this.parts.push(b);
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.parts.push(b);
  }
  u64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64BE(v & U64_MASK, 0);
    this.parts.push(b);
  }
  bytes(b) {
    this.parts.push(Buffer.from(b));
  }
  ipv4(v4) {
    this.u32(v4);
  }
  ipv6(v6) {
    this.u64(v6.hi);
    this.u64(v6.lo);
  }
  ip(ip) {
    if (ip.kind === 4) this.ipv4(ip.v4);
    else this.ipv6(ip.v6);
  }
  prefix(p) {
    this.u8(p.len);
    const octets = Math.ceil(p.len / 8);
    if (p.kind === 4) {
      const b = Buffer.allocUnsafe(4);
      b.writeUInt32BE(p.v4 >>> 0, 0);
      this.bytes(b.subarray(0, octets));
    } else {
      const b = Buffer.allocUnsafe(16);
      b.writeBigUInt64BE(p.v6.hi, 0);
      b.writeBigUInt64BE(p.v6.lo, 8);
      this.bytes(b.subarray(0, octets));
    }
  }
  nlriPrefix(np) {
    if (np.pathId !== null) this.u32(np.pathId);
    this.prefix(np.prefix);
  }
  mpNextHop(nh) {
    if (nh.kind === "none") {
      this.u8(0);
    } else if (nh.kind === "v4") {
      this.u8(4);
      this.ipv4(nh.v4);
    } else if (nh.kind === "v6") {
      this.u8(16);
      this.ipv6(nh.v6);
    } else if (nh.kind === "v6ll") {
      this.u8(32);
      this.ipv6(nh.global);
      this.ipv6(nh.linkLocal);
    }
  }
  finish() {
    return Buffer.concat(this.parts);
  }
}

function encodeAttr(a, abbreviateMpReach) {
  const body = new Buf();
  let flags = 0x40; // well-known transitive
  switch (a.type) {
    case 1:
      flags = 0x40;
      body.u8(a.origin);
      break;
    case 2:
      flags = 0x40;
      for (const s of a.segments) {
        body.u8(s.type);
        body.u8(s.asns.length);
        for (const asn of s.asns) body.u32(asn);
      }
      break;
    case 3:
      flags = 0x40;
      body.ipv4(a.v4);
      break;
    case 4:
      flags = 0x80; // optional non-transitive
      body.u32(a.med);
      break;
    case 5:
      flags = 0x40; // well-known discretionary
      body.u32(a.localPref);
      break;
    case 6:
      flags = 0x40;
      break;
    case 7:
      flags = 0xc0; // optional transitive
      body.u32(a.asn);
      body.ipv4(a.ip);
      break;
    case 8:
      flags = 0xc0;
      for (const c of a.communities) body.u32(c);
      break;
    case 9:
      flags = 0x80;
      body.ipv4(a.ip);
      break;
    case 10:
      flags = 0x80;
      for (const id of a.clusters) body.u32(id);
      break;
    case 14:
      flags = 0x80;
      if (abbreviateMpReach) {
        body.mpNextHop(a.nextHop);
      } else {
        body.u16(a.afi);
        body.u8(a.safi);
        body.mpNextHop(a.nextHop);
        body.u8(0); // reserved
        for (const p of a.prefixes) body.nlriPrefix(p);
      }
      break;
    case 15:
      flags = 0x80;
      body.u16(a.afi);
      body.u8(a.safi);
      for (const p of a.prefixes) body.nlriPrefix(p);
      break;
    case 16:
      flags = 0xc0;
      for (const ec of a.extComms) body.u64(ec);
      break;
    case 32:
      flags = 0xc0;
      for (const lc of a.largeComms) {
        body.u32(lc.ga);
        body.u32(lc.ld1);
        body.u32(lc.ld2);
      }
      break;
    default:
      throw new Error(`unexpected attr ${a.type}`);
  }
  const payload = body.finish();
  const out = new Buf();
  if (payload.length > 255) {
    out.u8(flags | 0x10);
    out.u8(a.type);
    out.u16(payload.length);
  } else {
    out.u8(flags);
    out.u8(a.type);
    out.u8(payload.length);
  }
  out.bytes(payload);
  return out.finish();
}

function encodeMrtRecord(timestamp, mrtType, subtype, bodyBuf) {
  const out = new Buf();
  out.u32(timestamp);
  out.u16(mrtType);
  out.u16(subtype);
  out.u32(bodyBuf.length);
  out.bytes(bodyBuf);
  return out.finish();
}

function encodeBgpMessage(msgType, bodyBuf) {
  const out = new Buf();
  out.bytes(Buffer.alloc(16, 0xff));
  out.u16(19 + bodyBuf.length);
  out.u8(msgType);
  out.bytes(bodyBuf);
  return out.finish();
}

// ---------------------------------------------------------------------------
// Realistic Internet BGP / RIS / RouteViews Data Generators
// ---------------------------------------------------------------------------
const TIER1_ASNS = [174, 2914, 3257, 3356, 6453, 6762, 6939, 1299, 13335, 15169, 32934, 396982, 400644, 20940, 2497, 7018];
const V4_LENS = [16, 19, 20, 22, 23, 24];
const V6_LENS = [29, 32, 36, 40, 44, 48];
const WELL_KNOWN_COMMS = [0xffffff01, 0xffffff02, 0xffffff03];

function ipv4(a, b, c, d) {
  return (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((c & 0xff) << 8) | (d & 0xff)) >>> 0;
}
function maskV4(bits, len) {
  if (len === 0) return 0;
  if (len >= 32) return bits >>> 0;
  return (bits & ((0xffffffff << (32 - len)) >>> 0)) >>> 0;
}
function maskV6(hi, lo, len) {
  let hm = 0n;
  if (len >= 64) hm = U64_MASK;
  else if (len > 0) hm = (U64_MASK << BigInt(64 - len)) & U64_MASK;
  let lm = 0n;
  if (len >= 128) lm = U64_MASK;
  else if (len > 64) lm = (U64_MASK << BigInt(128 - len)) & U64_MASK;
  return { hi: hi & hm, lo: lo & lm };
}
function genIpv4Prefix(idx) {
  const len = V4_LENS[idx % V4_LENS.length];
  const raw = ipv4(1 + (nextU32() % 220), nextU32() & 0xff, nextU32() & 0xff, 0);
  return { kind: 4, v4: maskV4(raw, len), len };
}
function genIpv6Prefix(idx) {
  const len = V6_LENS[idx % V6_LENS.length];
  const top = [0x2001n, 0x2400n, 0x2600n, 0x2606n, 0x2800n, 0x2a00n][idx % 6];
  const hiRaw = (top << 48n) | (nextU64() & 0x0000ffffffffffffn);
  return { kind: 6, v6: maskV6(hiRaw, 0n, len), len };
}
function genIpv6Addr(seedWord) {
  const hi = (0x20010db8n << 32n) | BigInt((seedWord >>> 0) & 0xffff);
  const lo = BigInt(1 + (seedWord % 65000));
  return { hi, lo };
}
function genLinkLocal(seedWord) {
  return { hi: 0xfe80000000000000n, lo: BigInt(1 + (seedWord % 65000)) };
}

function genAsPath(idx) {
  const seqLen = 3 + (idx % 5); // 3..7 ASNs
  const asns = [];
  for (let i = 0; i < seqLen; i++) {
    const base = TIER1_ASNS[(idx + i * 3 + nextRange(TIER1_ASNS.length)) % TIER1_ASNS.length];
    asns.push(i === seqLen - 1 && idx % 3 === 0 ? 196608 + (idx * 73) : base);
  }
  const segments = [{ type: 2, asns }];
  if (idx % 7 === 0) {
    segments.push({ type: 1, asns: [64512 + (idx % 100), 64600 + (idx % 100)] });
  }
  return segments;
}

function genCommunities(idx, count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    if (i === 0 && idx % 4 === 0) {
      out.push(WELL_KNOWN_COMMS[idx % WELL_KNOWN_COMMS.length]);
    } else {
      const asn = [174, 1299, 2914, 3356, 6939, 13335][(idx + i) % 6];
      const val = (100 + ((idx * 31 + i * 17) % 60000)) & 0xffff;
      out.push(((asn << 16) | val) >>> 0);
    }
  }
  return out;
}

function genExtComms(idx, count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    if (i % 3 === 0) {
      // Transitive 2-octet AS Route Target (0x0002)
      const ga = BigInt(65000 + ((idx + i) % 500));
      const la = BigInt(1000 + idx * 13 + i);
      out.push((0x0002n << 48n) | (ga << 32n) | la);
    } else if (i % 3 === 1) {
      // Transitive 4-octet AS Route Target (0x0202)
      const ga = BigInt(396982 + (idx % 1000));
      const la = BigInt((100 + idx + i) & 0xffff);
      out.push((0x0202n << 48n) | (ga << 16n) | la);
    } else {
      // Transitive IPv4 Route Origin (0x0103)
      const ga = BigInt(ipv4(192, 0, 2, 1 + ((idx + i) % 250)));
      const la = BigInt((200 + idx + i) & 0xffff);
      out.push((0x0103n << 48n) | (ga << 16n) | la);
    }
  }
  return out;
}

function genLargeComms(idx, count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({
      ga: TIER1_ASNS[(idx + i) % TIER1_ASNS.length],
      ld1: (idx * 7 + i * 11) >>> 0,
      ld2: (10000 + idx * 97 + i * 53) >>> 0,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Build Complete MRT Stream + Compute Independent Oracle FNV-1a Checksum
// ---------------------------------------------------------------------------
const records = [];
let oracle = FNV_OFFSET;
let recordCount = 0;

function foldHeader(ts, us, mrtType, subtype) {
  oracle = mix(oracle, ts >>> 0);
  oracle = mix(oracle, us >>> 0);
  oracle = mix(oracle, mrtType);
  oracle = mix(oracle, subtype);
}

const BASE_TS = 1735603200; // 2024-12-31T00:00:00Z

// 1) TABLE_DUMP_V2 / PEER_INDEX_TABLE (16 peers: 8 IPv4 + 8 IPv6, 4-byte ASN)
{
  const collectorId = ipv4(195, 66, 224, 1);
  const viewName = "route-views.linx";
  const viewBytes = Buffer.from(viewName, "utf8");
  const peers = [];
  for (let p = 0; p < 16; p++) {
    const isV6 = p >= 8;
    const peerType = (isV6 ? 0x01 : 0x00) | 0x02; // 4-byte ASN
    const bgpId = ipv4(198, 51, 100, 1 + p);
    const peerIp = isV6
      ? { kind: 6, v6: genIpv6Addr(100 + p) }
      : { kind: 4, v4: ipv4(195, 66, 224, 10 + p) };
    const asn = TIER1_ASNS[p % TIER1_ASNS.length];
    peers.push({ peerType, bgpId, peerIp, asn });
  }

  const body = new Buf();
  body.ipv4(collectorId);
  body.u16(viewBytes.length);
  body.bytes(viewBytes);
  body.u16(peers.length);
  for (const peer of peers) {
    body.u8(peer.peerType);
    body.ipv4(peer.bgpId);
    body.ip(peer.peerIp);
    body.u32(peer.asn);
  }
  records.push(encodeMrtRecord(BASE_TS, 13, 1, body.finish()));

  // Fold into oracle
  foldHeader(BASE_TS, 0, 13, 1);
  oracle = foldIpv4(mix(oracle, 0x101n), collectorId);
  oracle = foldBytes(mix(oracle, viewBytes.length), viewBytes);
  oracle = mix(oracle, peers.length);
  for (const peer of peers) {
    oracle = mix(oracle, peer.peerType);
    oracle = foldIpv4(oracle, peer.bgpId);
    oracle = foldIp(oracle, peer.peerIp);
    oracle = mix(oracle, peer.asn >>> 0);
  }
  recordCount += 1;
}

// 2) 120 TABLE_DUMP_V2 / RIB_IPV4_UNICAST (subtype 2), 3-5 RibEntries each
for (let i = 0; i < 120; i++) {
  const ts = BASE_TS + 1 + i;
  const seq = i;
  const pfx = genIpv4Prefix(i);
  const entryCount = 3 + (i % 3); // 3, 4, or 5
  const entries = [];
  for (let e = 0; e < entryCount; e++) {
    const seed = i * 11 + e;
    const peerIndex = (i + e) % 8;
    const origTime = BASE_TS - 3600 + seed * 7;
    const attrs = [
      { type: 1, origin: seed % 3 },
      { type: 2, segments: genAsPath(seed) },
      { type: 3, v4: ipv4(195, 66, 224, 10 + peerIndex) },
      { type: 4, med: (seed * 100) >>> 0 },
      { type: 5, localPref: 100 + (e * 10) },
      { type: 8, communities: genCommunities(seed, 5 + (seed % 4)) },
    ];
    if (e % 2 === 0) {
      attrs.push({ type: 16, extComms: genExtComms(seed, 3) });
    }
    attrs.push({ type: 32, largeComms: genLargeComms(seed, 3 + (seed % 3)) });
    entries.push({ peerIndex, origTime, attrs });
  }

  const body = new Buf();
  body.u32(seq);
  body.prefix(pfx);
  body.u16(entries.length);
  for (const ent of entries) {
    body.u16(ent.peerIndex);
    body.u32(ent.origTime);
    const ab = new Buf();
    for (const a of ent.attrs) ab.bytes(encodeAttr(a, false));
    const attrBytes = ab.finish();
    body.u16(attrBytes.length);
    body.bytes(attrBytes);
  }
  records.push(encodeMrtRecord(ts, 13, 2, body.finish()));

  // Fold into oracle
  foldHeader(ts, 0, 13, 2);
  oracle = mix(mix(oracle, 0x102n), seq >>> 0);
  oracle = foldPrefix(oracle, pfx);
  oracle = mix(oracle, entries.length);
  for (const ent of entries) {
    oracle = mix(oracle, ent.peerIndex);
    oracle = mix(oracle, ent.origTime >>> 0);
    oracle = mix(oracle, 0n); // path_id = None
    oracle = foldAttributes(oracle, ent.attrs);
  }
  recordCount += 1;
}

// 3) 80 TABLE_DUMP_V2 / RIB_IPV6_UNICAST (subtype 4), 3-5 RibEntries each
for (let i = 0; i < 80; i++) {
  const ts = BASE_TS + 200 + i;
  const seq = 120 + i;
  const pfx = genIpv6Prefix(i);
  const entryCount = 3 + (i % 3); // 3, 4, or 5
  const entries = [];
  for (let e = 0; e < entryCount; e++) {
    const seed = 1000 + i * 13 + e;
    const peerIndex = 8 + ((i + e) % 8);
    const origTime = BASE_TS - 1800 + seed * 5;
    const nextHop = e % 2 === 0
      ? { kind: "v6ll", global: genIpv6Addr(100 + peerIndex), linkLocal: genLinkLocal(peerIndex) }
      : { kind: "v6", v6: genIpv6Addr(100 + peerIndex) };
    const attrs = [
      { type: 1, origin: seed % 3 },
      { type: 2, segments: genAsPath(seed) },
      {
        type: 14,
        afi: 2,
        safi: 1,
        nextHop,
        prefixes: [{ prefix: pfx, pathId: null }],
      },
      { type: 4, med: (seed * 50) >>> 0 },
      { type: 5, localPref: 120 + (e * 5) },
      { type: 8, communities: genCommunities(seed, 5 + (seed % 4)) },
      { type: 16, extComms: genExtComms(seed, 2) },
      { type: 32, largeComms: genLargeComms(seed, 3 + (seed % 3)) },
    ];
    entries.push({ peerIndex, origTime, attrs });
  }

  const body = new Buf();
  body.u32(seq);
  body.prefix(pfx);
  body.u16(entries.length);
  for (const ent of entries) {
    body.u16(ent.peerIndex);
    body.u32(ent.origTime);
    const ab = new Buf();
    for (const a of ent.attrs) ab.bytes(encodeAttr(a, true)); // RFC 6396 §4.3.4 abbreviated MP_REACH_NLRI
    const attrBytes = ab.finish();
    body.u16(attrBytes.length);
    body.bytes(attrBytes);
  }
  records.push(encodeMrtRecord(ts, 13, 4, body.finish()));

  // Fold into oracle
  foldHeader(ts, 0, 13, 4);
  oracle = mix(mix(oracle, 0x102n), seq >>> 0);
  oracle = foldPrefix(oracle, pfx);
  oracle = mix(oracle, entries.length);
  for (const ent of entries) {
    oracle = mix(oracle, ent.peerIndex);
    oracle = mix(oracle, ent.origTime >>> 0);
    oracle = mix(oracle, 0n); // path_id = None
    oracle = foldAttributes(oracle, ent.attrs);
  }
  recordCount += 1;
}

// 4) 120 BGP4MP / MESSAGE_AS4 (type 16, subtype 4)
//    - 52 IPv4 UPDATEs (announcements + withdrawals + full attributes)
//    - 48 IPv6 UPDATEs (MP_REACH + MP_UNREACH + full attributes)
//    - 10 OPENs (capabilities: Multiprotocol, RouteRefresh, ExtendedNextHop, GracefulRestart, FourOctetAs, AddPath)
//    - 5  KEEPALIVEs
//    - 5  NOTIFICATIONs
for (let i = 0; i < 120; i++) {
  const ts = BASE_TS + 400 + i;
  const isV6Peer = i >= 52 && i < 100;
  const peerAs = TIER1_ASNS[i % TIER1_ASNS.length];
  const localAs = 64496;
  const ifIdx = i % 4;
  const peerIp = isV6Peer
    ? { kind: 6, v6: genIpv6Addr(200 + (i % 16)) }
    : { kind: 4, v4: ipv4(195, 66, 224, 30 + (i % 32)) };
  const localIp = isV6Peer
    ? { kind: 6, v6: genIpv6Addr(1) }
    : { kind: 4, v4: ipv4(195, 66, 224, 1) };

  const mpBuf = new Buf();
  mpBuf.u32(peerAs);
  mpBuf.u32(localAs);
  mpBuf.u16(ifIdx);
  mpBuf.u16(isV6Peer ? 2 : 1);
  mpBuf.ip(peerIp);
  mpBuf.ip(localIp);

  foldHeader(ts, 0, 16, 4);
  oracle = mix(oracle, 0x201n);
  oracle = mix(oracle, peerAs >>> 0);
  oracle = mix(oracle, localAs >>> 0);
  oracle = mix(oracle, ifIdx);
  oracle = foldIp(oracle, peerIp);
  oracle = foldIp(oracle, localIp);

  if (i < 52) {
    // IPv4 UPDATE with withdrawals, full attributes, and announcements
    const seed = 3000 + i;
    const wdCount = 3 + (i % 4);
    const withdrawn = [];
    for (let w = 0; w < wdCount; w++) withdrawn.push({ prefix: genIpv4Prefix(seed + w), pathId: null });

    const attrs = [
      { type: 1, origin: i % 3 },
      { type: 2, segments: genAsPath(seed) },
      { type: 3, v4: peerIp.v4 },
      { type: 4, med: (i * 25) >>> 0 },
      { type: 5, localPref: 150 },
    ];
    if (i % 3 === 0) attrs.push({ type: 6 }); // ATOMIC_AGGREGATE
    if (i % 2 === 0) attrs.push({ type: 7, asn: peerAs, ip: ipv4(10, 0, i & 0xff, 1) });
    attrs.push({ type: 8, communities: genCommunities(seed, 5) });
    if (i % 4 === 0) {
      attrs.push({ type: 9, ip: ipv4(198, 51, 100, 1 + (i % 200)) });
      attrs.push({ type: 10, clusters: [ipv4(10, 10, 0, 1), ipv4(10, 10, 0, 2)] });
    }
    attrs.push({ type: 16, extComms: genExtComms(seed, 3) });
    attrs.push({ type: 32, largeComms: genLargeComms(seed, 3) });

    const annCount = 8 + (i % 5);
    const announced = [];
    for (let a = 0; a < annCount; a++) announced.push({ prefix: genIpv4Prefix(seed + 100 + a), pathId: null });

    const wdBuf = new Buf();
    for (const p of withdrawn) wdBuf.nlriPrefix(p);
    const wdBytes = wdBuf.finish();
    const attrBuf = new Buf();
    for (const a of attrs) attrBuf.bytes(encodeAttr(a, false));
    const attrBytes = attrBuf.finish();
    const updBody = new Buf();
    updBody.u16(wdBytes.length);
    updBody.bytes(wdBytes);
    updBody.u16(attrBytes.length);
    updBody.bytes(attrBytes);
    for (const p of announced) updBody.nlriPrefix(p);

    mpBuf.bytes(encodeBgpMessage(2, updBody.finish()));

    oracle = mix(oracle, 2n); // UPDATE
    oracle = mix(oracle, withdrawn.length);
    for (const p of withdrawn) oracle = foldNlriPrefix(oracle, p);
    oracle = foldAttributes(oracle, attrs);
    oracle = mix(oracle, announced.length);
    for (const p of announced) oracle = foldNlriPrefix(oracle, p);
  } else if (i < 100) {
    // IPv6 UPDATE with full RFC 4760 MP_REACH_NLRI + MP_UNREACH_NLRI + full attributes
    const seed = 5000 + i;
    const reachCount = 7 + (i % 5);
    const reachPfxs = [];
    for (let r = 0; r < reachCount; r++) reachPfxs.push({ prefix: genIpv6Prefix(seed + r), pathId: null });
    const unreachCount = 3 + (i % 3);
    const unreachPfxs = [];
    for (let u = 0; u < unreachCount; u++) unreachPfxs.push({ prefix: genIpv6Prefix(seed + 200 + u), pathId: null });

    const nh = i % 2 === 0
      ? { kind: "v6ll", global: peerIp.v6, linkLocal: genLinkLocal(i) }
      : { kind: "v6", v6: peerIp.v6 };

    const attrs = [
      { type: 1, origin: i % 3 },
      { type: 2, segments: genAsPath(seed) },
      { type: 4, med: (i * 40) >>> 0 },
      { type: 5, localPref: 180 },
      { type: 14, afi: 2, safi: 1, nextHop: nh, prefixes: reachPfxs },
      { type: 15, afi: 2, safi: 1, prefixes: unreachPfxs },
      { type: 8, communities: genCommunities(seed, 4) },
      { type: 16, extComms: genExtComms(seed, 2) },
      { type: 32, largeComms: genLargeComms(seed, 3) },
    ];

    const attrBuf = new Buf();
    for (const a of attrs) attrBuf.bytes(encodeAttr(a, false));
    const attrBytes = attrBuf.finish();
    const updBody = new Buf();
    updBody.u16(0); // withdrawn_len
    updBody.u16(attrBytes.length);
    updBody.bytes(attrBytes);

    mpBuf.bytes(encodeBgpMessage(2, updBody.finish()));

    oracle = mix(oracle, 2n); // UPDATE
    oracle = mix(oracle, 0n); // classic withdrawn = 0
    oracle = foldAttributes(oracle, attrs);
    oracle = mix(oracle, 0n); // classic nlri = 0
  } else if (i < 110) {
    // OPEN with RFC 5492 capabilities
    const myAs16 = peerAs > 65535 ? 23456 : peerAs;
    const holdTime = 90;
    const bgpId = ipv4(198, 51, 100, i);

    const capsBuf = new Buf();
    // Cap 1: Multiprotocol IPv4 Unicast
    capsBuf.u8(1); capsBuf.u8(4); capsBuf.u16(1); capsBuf.u8(0); capsBuf.u8(1);
    // Cap 1: Multiprotocol IPv6 Unicast
    capsBuf.u8(1); capsBuf.u8(4); capsBuf.u16(2); capsBuf.u8(0); capsBuf.u8(1);
    // Cap 2: Route Refresh
    capsBuf.u8(2); capsBuf.u8(0);
    // Cap 5: Extended Next Hop (IPv4 Unicast -> IPv6 next hop)
    capsBuf.u8(5); capsBuf.u8(6); capsBuf.u16(1); capsBuf.u16(1); capsBuf.u16(2);
    // Cap 64: Graceful Restart (R=1, time=120, IPv4/1 fwd=1)
    capsBuf.u8(64); capsBuf.u8(6); capsBuf.u16(0x8000 | 120); capsBuf.u16(1); capsBuf.u8(1); capsBuf.u8(0x80);
    // Cap 65: 4-Octet ASN
    capsBuf.u8(65); capsBuf.u8(4); capsBuf.u32(peerAs);
    // Cap 69: ADD-PATH (IPv4/1 SendReceive=3, IPv6/1 Receive=1)
    capsBuf.u8(69); capsBuf.u8(8); capsBuf.u16(1); capsBuf.u8(1); capsBuf.u8(3); capsBuf.u16(2); capsBuf.u8(1); capsBuf.u8(1);
    const capsBytes = capsBuf.finish();

    const optBuf = new Buf();
    optBuf.u8(2); // param_type = Capabilities
    optBuf.u8(capsBytes.length);
    optBuf.bytes(capsBytes);
    const optBytes = optBuf.finish();

    const openBody = new Buf();
    openBody.u8(4); // version = 4
    openBody.u16(myAs16);
    openBody.u16(holdTime);
    openBody.ipv4(bgpId);
    openBody.u8(optBytes.length);
    openBody.bytes(optBytes);

    mpBuf.bytes(encodeBgpMessage(1, openBody.finish()));

    // Fold OPEN into oracle
    oracle = mix(mix(mix(mix(oracle, 1n), 4n), myAs16), holdTime);
    oracle = foldIpv4(oracle, bgpId);
    oracle = mix(oracle, 1n); // 1 opt_param
    oracle = mix(mix(oracle, 2n), 7n); // Capabilities param, 7 caps
    // Cap 1 IPv4/1
    oracle = mix(mix(mix(oracle, 1n), 1n), 1n);
    // Cap 1 IPv6/1
    oracle = mix(mix(mix(oracle, 1n), 2n), 1n);
    // Cap 2 RouteRefresh
    oracle = mix(oracle, 2n);
    // Cap 5 ExtendedNextHop (1 entry: 1, 1, 2)
    oracle = mix(mix(oracle, 5n), 1n);
    oracle = mix(mix(mix(oracle, 1n), 1n), 2n);
    // Cap 64 GracefulRestart (rs=1, time=120, 1 af: 1, 1, fwd=1)
    oracle = mix(mix(mix(mix(oracle, 64n), 1n), 120n), 1n);
    oracle = mix(mix(mix(oracle, 1n), 1n), 1n);
    // Cap 65 FourOctetAs
    oracle = mix(mix(oracle, 65n), peerAs >>> 0);
    // Cap 69 AddPath (2 entries: (1,1,3), (2,1,1))
    oracle = mix(mix(oracle, 69n), 2n);
    oracle = mix(mix(mix(oracle, 1n), 1n), 3n);
    oracle = mix(mix(mix(oracle, 2n), 1n), 1n);
  } else if (i < 115) {
    // KEEPALIVE
    mpBuf.bytes(encodeBgpMessage(4, Buffer.alloc(0)));
    oracle = mix(oracle, 4n);
  } else {
    // NOTIFICATION
    const codes = [
      [2, 2],
      [3, 1],
      [4, 0],
      [6, 2],
      [6, 4],
    ];
    const [errCode, errSub] = codes[i - 115];
    const data = Buffer.from([0x04, 0x62, 0x67, 0x70, 0x30 + (i - 115)]);
    const nBody = new Buf();
    nBody.u8(errCode);
    nBody.u8(errSub);
    nBody.bytes(data);
    mpBuf.bytes(encodeBgpMessage(3, nBody.finish()));

    oracle = mix(mix(mix(oracle, 3n), errCode), errSub);
    oracle = foldBytes(mix(oracle, data.length), data);
  }

  records.push(encodeMrtRecord(ts, 16, 4, mpBuf.finish()));
  recordCount += 1;
}

oracle = mix(oracle, recordCount);

const fixture = Buffer.concat(records);
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash("sha256").update(fixture).digest("hex");

console.log(`fixture=${OUT_PATH}`);
console.log(`bytes=${fixture.length}`);
console.log(`records=${recordCount}`);
console.log(`sha256=${sha256}`);
console.log(`oracle_hex=0x${oracle.toString(16).padStart(16, "0")}`);
console.log(`oracle_dec=${oracle.toString(10)}`);
