#!/usr/bin/env node
// Deterministic OpenStreetMap PBF (*.osm.pbf) fixture generator & independent
// wire-level FNV-1a 64-bit oracle for Benchmark 202 (Blood osmpbf vs Rust osmpbf 0.3.8).
//
// Zero Math.random(), zero wall-clock timestamps — 100% reproducible SHA-256.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Checksum (must match Blood & Rust kernels bit-for-bit)
// ---------------------------------------------------------------------------
const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function mixBytes(h, buf) {
  h = mix(h, BigInt(buf.length));
  for (let i = 0; i < buf.length; i++) {
    h = mix(h, BigInt(buf[i]));
  }
  return h;
}

const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);
function f64Bits(v) {
  f64View.setFloat64(0, v, true);
  return f64View.getBigUint64(0, true);
}

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG
// ---------------------------------------------------------------------------
let rngState = 0x20200500b7f19a3dn;

function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}

function pick(arr) {
  return arr[nextU32() % arr.length];
}

// ---------------------------------------------------------------------------
// Minimal Protobuf v2 Encoder
// ---------------------------------------------------------------------------
function encodeVarint(v) {
  let x = BigInt(v) & MASK64;
  const out = [];
  while (x >= 0x80n) {
    out.push(Number((x & 0x7fn) | 0x80n));
    x >>= 7n;
  }
  out.push(Number(x));
  return Buffer.from(out);
}

function zz64(v) {
  const x = BigInt(v);
  return ((x << 1n) ^ (x >> 63n)) & MASK64;
}

function zz32(v) {
  const x = v | 0;
  return BigInt(((x << 1) ^ (x >> 31)) >>> 0);
}

class ProtoBuf {
  constructor() {
    this.parts = [];
    this.len = 0;
  }
  pushBytes(b) {
    if (b.length === 0) return;
    const buf = Buffer.isBuffer(b) ? b : Buffer.from(b);
    this.parts.push(buf);
    this.len += buf.length;
  }
  pushByte(b) {
    this.pushBytes(Buffer.from([b & 0xff]));
  }
  pushVarint(v) {
    this.pushBytes(encodeVarint(v));
  }
  pushTag(field, wire) {
    this.pushVarint((BigInt(field) << 3n) | BigInt(wire));
  }
  pushInt32(field, v) {
    this.pushTag(field, 0);
    this.pushVarint(BigInt(v | 0));
  }
  pushUInt32(field, v) {
    this.pushTag(field, 0);
    this.pushVarint(BigInt(v >>> 0));
  }
  pushInt64(field, v) {
    this.pushTag(field, 0);
    this.pushVarint(BigInt(v));
  }
  pushSInt64(field, v) {
    this.pushTag(field, 0);
    this.pushVarint(zz64(v));
  }
  pushLenBytes(field, b) {
    this.pushTag(field, 2);
    this.pushVarint(b.length);
    this.pushBytes(b);
  }
  pushStr(field, s) {
    this.pushLenBytes(field, Buffer.from(s, "utf8"));
  }
  toBuffer() {
    return Buffer.concat(this.parts, this.len);
  }
}

function frameRawBlob(blobType, rawPayload) {
  const blob = new ProtoBuf();
  blob.pushLenBytes(1, rawPayload);
  blob.pushInt32(2, rawPayload.length);
  const blobBytes = blob.toBuffer();

  const hdr = new ProtoBuf();
  hdr.pushStr(1, blobType);
  hdr.pushInt32(3, blobBytes.length);
  const hdrBytes = hdr.toBuffer();

  const prefix = Buffer.allocUnsafe(4);
  prefix.writeUInt32BE(hdrBytes.length, 0);
  return Buffer.concat([prefix, hdrBytes, blobBytes]);
}

// ---------------------------------------------------------------------------
// Realistic Urban OpenStreetMap Vocabulary
// ---------------------------------------------------------------------------
const STREETS = [
  "Avenida Paulista", "Rua Augusta", "Rua Oscar Freire", "Avenida Reboucas",
  "Rua da Consolacao", "Avenida Faria Lima", "Rua Haddock Lobo", "Alameda Santos",
  "Rua Bela Cintra", "Avenida Brasil", "Rua Teodoro Sampaio", "Avenida Ipiranga",
  "Rua Vergueiro", "Avenida Liberdade", "Rua 25 de Marco", "Avenida Sao Joao",
  "Rua Maria Antonia", "Alameda Itu", "Rua Frei Caneca", "Avenida Angelica",
  "Rua Cardeal Arcoverde", "Avenida Sumare", "Rua Fradique Coutinho", "Rua Mourato Coelho",
];
const AMENITIES = [
  "cafe", "restaurant", "pharmacy", "bank", "school", "hospital",
  "fuel", "parking", "bench", "post_box", "bicycle_parking", "library",
];
const HIGHWAYS_NODE = ["crossing", "traffic_signals", "bus_stop", "street_lamp", "turning_circle"];
const HIGHWAYS_WAY = ["residential", "primary", "secondary", "tertiary", "footway", "cycleway", "service"];
const BUILDINGS = ["yes", "apartments", "commercial", "retail", "house", "office", "school"];
const SURFACES = ["asphalt", "paving_stones", "concrete", "cobblestone", "compacted"];
const SHOPS = ["supermarket", "bakery", "books", "clothes", "convenience", "hairdresser"];
const USERS = ["mapper_sp", "osm_br_01", "carto_dev", "geo_import", "urban_bot", "field_survey", "route_qa", "transit_edit"];
const ROLES = ["outer", "inner", "stop", "platform", "forward", "backward", "via", "from", "to", ""];
const REL_TYPES = ["multipolygon", "route", "restriction", "boundary"];
const ROUTES = ["bus", "subway", "bicycle", "foot", "road"];
const HOURS = ["Mo-Fr 08:00-18:00", "24/7", "Mo-Sa 09:00-21:00", "Tu-Su 10:00-22:00"];

// ---------------------------------------------------------------------------
// Generate Deterministic OSM PBF Fixture
// ---------------------------------------------------------------------------
function buildFixture() {
  const frames = [];

  // 1. OSMHeader
  const bbox = new ProtoBuf();
  bbox.pushSInt64(1, -46_750_000_000n); // left  (-46.75 deg)
  bbox.pushSInt64(2, -46_500_000_000n); // right (-46.50 deg)
  bbox.pushSInt64(3, -23_500_000_000n); // top   (-23.50 deg)
  bbox.pushSInt64(4, -23_750_000_000n); // bottom(-23.75 deg)

  const header = new ProtoBuf();
  header.pushLenBytes(1, bbox.toBuffer());
  header.pushStr(4, "OsmSchema-V0.6");
  header.pushStr(4, "DenseNodes");
  header.pushStr(5, "Sort.Type_then_ID");
  header.pushStr(16, "osmpbf-bench-gen/0.1.0");
  header.pushStr(17, "https://openstreetmap.org/copyright");
  header.pushInt64(32, 1_767_139_200n);
  header.pushInt64(33, 6_500_001n);
  frames.push(frameRawBlob("OSMHeader", header.toBuffer()));

  // 2. 6 OSMData PrimitiveBlocks:
  //    10,000 DenseNodes (1667*4 + 1666*2), 1,200 Ways (200*6), 120 Relations (20*6) = 11,320 elements
  const nodesPerBlock = [1667, 1667, 1667, 1667, 1666, 1666];
  const waysPerBlock = 200;
  const relsPerBlock = 20;

  let nextNodeId = 100_000_000n;
  let nextWayId = 50_000_000n;
  let nextRelId = 10_000_000n;

  for (let blk = 0; blk < 6; blk++) {
    const strings = [""];
    const strMap = new Map([["", 0]]);
    function intern(s) {
      let id = strMap.get(s);
      if (id === undefined) {
        id = strings.length;
        strings.push(s);
        strMap.set(s, id);
      }
      return id;
    }

    const nNodes = nodesPerBlock[blk];
    const blockNodeIds = [];

    // Group 0: DenseNodes
    const idBuf = new ProtoBuf();
    const latBuf = new ProtoBuf();
    const lonBuf = new ProtoBuf();
    const kvBuf = new ProtoBuf();
    const verBuf = new ProtoBuf();
    const tsBuf = new ProtoBuf();
    const csBuf = new ProtoBuf();
    const uidBuf = new ProtoBuf();
    const usidBuf = new ProtoBuf();

    let prevId = 0n;
    let prevLat = 0n;
    let prevLon = 0n;
    let prevTs = 0n;
    let prevCs = 0n;
    let prevUid = 0;
    let prevUsid = 0;

    // Base grid cell for this block (raw units of granularity=100 nanodegrees)
    const baseLat = -236_500_000n + BigInt(blk) * 200_000n;
    const baseLon = -467_000_000n + BigInt(blk) * 350_000n;

    for (let i = 0; i < nNodes; i++) {
      const step = BigInt(1 + (nextU32() % 11));
      const nid = nextNodeId + step;
      nextNodeId = nid;
      blockNodeIds.push(nid);

      const curLat = baseLat + BigInt((i % 40) * 180 + (nextU32() % 95) - 47);
      const curLon = baseLon + BigInt(Math.floor(i / 40) * 210 + (nextU32() % 95) - 47);

      idBuf.pushVarint(zz64(nid - prevId));
      latBuf.pushVarint(zz64(curLat - prevLat));
      lonBuf.pushVarint(zz64(curLon - prevLon));
      prevId = nid;
      prevLat = curLat;
      prevLon = curLon;

      // DenseInfo
      const ver = 1 + (nextU32() % 9);
      const ts = 1_700_000_000n + BigInt(blk * 100_000 + i * 3 + (nextU32() % 17));
      const cs = 140_000_000n + BigInt(blk * 500 + Math.floor(i / 16));
      const uidx = nextU32() % USERS.length;
      const uid = 1000 + uidx * 137;
      const usid = intern(USERS[uidx]);

      verBuf.pushVarint(BigInt(ver));
      tsBuf.pushVarint(zz64(ts - prevTs));
      csBuf.pushVarint(zz64(cs - prevCs));
      uidBuf.pushVarint(zz32(uid - prevUid));
      usidBuf.pushVarint(zz32(usid - prevUsid));
      prevTs = ts;
      prevCs = cs;
      prevUid = uid;
      prevUsid = usid;

      // Tags in keys_vals (0-delimited): ~45% tagless, ~35% 1-2 tags, ~20% 3 tags
      const bucket = nextU32() % 20;
      if (bucket >= 9 && bucket < 16) {
        if ((bucket & 1) === 0) {
          kvBuf.pushVarint(BigInt(intern("highway")));
          kvBuf.pushVarint(BigInt(intern(pick(HIGHWAYS_NODE))));
        } else {
          kvBuf.pushVarint(BigInt(intern("amenity")));
          kvBuf.pushVarint(BigInt(intern(pick(AMENITIES))));
          kvBuf.pushVarint(BigInt(intern("addr:street")));
          kvBuf.pushVarint(BigInt(intern(pick(STREETS))));
        }
      } else if (bucket >= 16) {
        kvBuf.pushVarint(BigInt(intern("shop")));
        kvBuf.pushVarint(BigInt(intern(pick(SHOPS))));
        kvBuf.pushVarint(BigInt(intern("name")));
        kvBuf.pushVarint(BigInt(intern(`Local ${(blk * 100 + (i % 64))}`)));
        kvBuf.pushVarint(BigInt(intern("opening_hours")));
        kvBuf.pushVarint(BigInt(intern(pick(HOURS))));
      }
      kvBuf.pushByte(0);
    }

    const denseInfo = new ProtoBuf();
    denseInfo.pushLenBytes(1, verBuf.toBuffer());
    denseInfo.pushLenBytes(2, tsBuf.toBuffer());
    denseInfo.pushLenBytes(3, csBuf.toBuffer());
    denseInfo.pushLenBytes(4, uidBuf.toBuffer());
    denseInfo.pushLenBytes(5, usidBuf.toBuffer());

    const denseNodes = new ProtoBuf();
    denseNodes.pushLenBytes(1, idBuf.toBuffer());
    denseNodes.pushLenBytes(5, denseInfo.toBuffer());
    denseNodes.pushLenBytes(8, latBuf.toBuffer());
    denseNodes.pushLenBytes(9, lonBuf.toBuffer());
    denseNodes.pushLenBytes(10, kvBuf.toBuffer());

    const grpDense = new ProtoBuf();
    grpDense.pushLenBytes(2, denseNodes.toBuffer());

    // Group 1: Ways (200 per block)
    const grpWays = new ProtoBuf();
    const blockWayIds = [];
    for (let w = 0; w < waysPerBlock; w++) {
      const wid = nextWayId + BigInt(1 + (nextU32() % 7));
      nextWayId = wid;
      blockWayIds.push(wid);

      const wb = new ProtoBuf();
      wb.pushInt64(1, wid);

      // Tags (2-4 tags)
      const kb = new ProtoBuf();
      const vb = new ProtoBuf();
      const isBuilding = (w % 3) === 0;
      const tags = isBuilding
        ? [
            ["building", pick(BUILDINGS)],
            ["addr:street", pick(STREETS)],
            ["building:levels", String(1 + (w % 12))],
          ]
        : [
            ["highway", pick(HIGHWAYS_WAY)],
            ["name", pick(STREETS)],
            ["surface", pick(SURFACES)],
            ["lanes", String(1 + (w % 4))],
          ];
      for (const [k, v] of tags) {
        kb.pushVarint(BigInt(intern(k)));
        vb.pushVarint(BigInt(intern(v)));
      }
      wb.pushLenBytes(2, kb.toBuffer());
      wb.pushLenBytes(3, vb.toBuffer());

      // Info
      const ib = new ProtoBuf();
      const uidx = nextU32() % USERS.length;
      ib.pushInt32(1, 1 + (w % 5));
      ib.pushInt64(2, 1_700_500_000n + BigInt(blk * 10_000 + w * 19));
      ib.pushInt64(3, 141_000_000n + BigInt(blk * 100 + Math.floor(w / 4)));
      ib.pushInt32(4, 1000 + uidx * 137);
      ib.pushUInt32(5, intern(USERS[uidx]));
      wb.pushLenBytes(4, ib.toBuffer());

      // Refs (4-12 delta-encoded node refs; closed ring on buildings for negative deltas)
      const nRefs = 4 + (nextU32() % 9);
      const rb = new ProtoBuf();
      let prevRef = 0n;
      const startIdx = (w * 7) % (blockNodeIds.length - 16);
      for (let r = 0; r < nRefs; r++) {
        const refId = isBuilding && r === nRefs - 1
          ? blockNodeIds[startIdx]
          : blockNodeIds[startIdx + r];
        rb.pushVarint(zz64(refId - prevRef));
        prevRef = refId;
      }
      wb.pushLenBytes(8, rb.toBuffer());

      grpWays.pushLenBytes(3, wb.toBuffer());
    }

    // Group 2: Relations (20 per block)
    const grpRels = new ProtoBuf();
    for (let rl = 0; rl < relsPerBlock; rl++) {
      const rid = nextRelId + BigInt(1 + (nextU32() % 5));
      nextRelId = rid;

      const relb = new ProtoBuf();
      relb.pushInt64(1, rid);

      const kb = new ProtoBuf();
      const vb = new ProtoBuf();
      const rtype = pick(REL_TYPES);
      const tags = [
        ["type", rtype],
        ["name", `Corridor ${blk}-${rl}`],
      ];
      if (rtype === "route") {
        tags.push(["route", pick(ROUTES)]);
      } else if (rtype === "multipolygon") {
        tags.push(["building", "yes"]);
      }
      for (const [k, v] of tags) {
        kb.pushVarint(BigInt(intern(k)));
        vb.pushVarint(BigInt(intern(v)));
      }
      relb.pushLenBytes(2, kb.toBuffer());
      relb.pushLenBytes(3, vb.toBuffer());

      const ib = new ProtoBuf();
      const uidx = nextU32() % USERS.length;
      ib.pushInt32(1, 1 + (rl % 4));
      ib.pushInt64(2, 1_700_800_000n + BigInt(blk * 5_000 + rl * 23));
      ib.pushInt64(3, 142_000_000n + BigInt(blk * 50 + rl));
      ib.pushInt32(4, 1000 + uidx * 137);
      ib.pushUInt32(5, intern(USERS[uidx]));
      relb.pushLenBytes(4, ib.toBuffer());

      // Members (4-10 members mixing Node=0, Way=1, Relation=2 + negative/positive delta memids)
      const nMems = 4 + (nextU32() % 7);
      const roleB = new ProtoBuf();
      const memB = new ProtoBuf();
      const typeB = new ProtoBuf();
      let prevMem = 0n;
      for (let m = 0; m < nMems; m++) {
        const mtype = m === 0 ? 0 : (m === nMems - 1 && rl > 0 ? 2 : 1);
        let mid;
        if (mtype === 0) {
          mid = blockNodeIds[(rl * 29 + m * 3) % blockNodeIds.length];
        } else if (mtype === 1) {
          mid = blockWayIds[(rl * 9 + m * 5) % blockWayIds.length];
        } else {
          mid = rid - 1n;
        }
        roleB.pushVarint(BigInt(intern(pick(ROLES))));
        memB.pushVarint(zz64(mid - prevMem));
        typeB.pushVarint(BigInt(mtype));
        prevMem = mid;
      }
      relb.pushLenBytes(8, roleB.toBuffer());
      relb.pushLenBytes(9, memB.toBuffer());
      relb.pushLenBytes(10, typeB.toBuffer());

      grpRels.pushLenBytes(4, relb.toBuffer());
    }

    // StringTable
    const st = new ProtoBuf();
    for (const s of strings) {
      st.pushStr(1, s);
    }

    const pblock = new ProtoBuf();
    pblock.pushLenBytes(1, st.toBuffer());
    pblock.pushLenBytes(2, grpDense.toBuffer());
    pblock.pushLenBytes(2, grpWays.toBuffer());
    pblock.pushLenBytes(2, grpRels.toBuffer());
    // default granularity=100, date_granularity=1000, offsets=0 (also emit explicitly on block 0)
    if (blk === 0) {
      pblock.pushInt32(17, 100);
      pblock.pushInt32(18, 1000);
    }

    frames.push(frameRawBlob("OSMData", pblock.toBuffer()));
  }

  return Buffer.concat(frames);
}

// ---------------------------------------------------------------------------
// Independent Wire-Level JS Oracle (parses raw bytes from scratch)
// ---------------------------------------------------------------------------
function readVarint(buf, p) {
  let r = 0n;
  let s = 0n;
  while (true) {
    if (p >= buf.length) throw new Error("truncated varint");
    const b = buf[p++];
    r |= BigInt(b & 0x7f) << s;
    if ((b & 0x80) === 0) return [r, p];
    s += 7n;
  }
}

function unzz64(u) {
  const half = u >> 1n;
  const sign = (0n - (u & 1n)) & MASK64;
  return BigInt.asIntN(64, half ^ sign);
}

function parseFields(buf) {
  let p = 0;
  const out = [];
  while (p < buf.length) {
    const [tag, p1] = readVarint(buf, p);
    p = p1;
    const f = Number(tag >> 3n);
    const w = Number(tag & 7n);
    if (w === 0) {
      const [v, p2] = readVarint(buf, p);
      p = p2;
      out.push([f, w, v]);
    } else if (w === 2) {
      const [l, p2] = readVarint(buf, p);
      p = p2;
      const len = Number(l);
      out.push([f, w, buf.subarray(p, p + len)]);
      p += len;
    } else if (w === 1) {
      out.push([f, w, buf.subarray(p, p + 8)]);
      p += 8;
    } else if (w === 5) {
      out.push([f, w, buf.subarray(p, p + 4)]);
      p += 4;
    } else {
      throw new Error(`bad wire ${w}`);
    }
  }
  return out;
}

function readPackedVarints(buf) {
  const out = [];
  let p = 0;
  while (p < buf.length) {
    const [v, p1] = readVarint(buf, p);
    out.push(v);
    p = p1;
  }
  return out;
}

function oracleChecksum(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let headerCount = 0n;
  let blockCount = 0n;
  let denseCount = 0n;
  let nodeCount = 0n;
  let wayCount = 0n;
  let relCount = 0n;

  while (pos < data.length) {
    const hlen = data.readUInt32BE(pos);
    pos += 4;
    const hdrFields = parseFields(data.subarray(pos, pos + hlen));
    pos += hlen;
    const type = hdrFields.find((x) => x[0] === 1)[2].toString("utf8");
    const dsize = Number(hdrFields.find((x) => x[0] === 3)[2]);
    const blobFields = parseFields(data.subarray(pos, pos + dsize));
    pos += dsize;
    const raw = blobFields.find((x) => x[0] === 1)[2];

    if (type === "OSMHeader") {
      headerCount += 1n;
      const hf = parseFields(raw);
      const bboxF = hf.find((x) => x[0] === 1);
      if (bboxF) {
        const bf = parseFields(bboxF[2]);
        const left = unzz64(bf.find((x) => x[0] === 1)[2]);
        const right = unzz64(bf.find((x) => x[0] === 2)[2]);
        const top = unzz64(bf.find((x) => x[0] === 3)[2]);
        const bottom = unzz64(bf.find((x) => x[0] === 4)[2]);
        h = mix(h, 1n);
        h = mix(h, f64Bits(Number(left) * 1e-9));
        h = mix(h, f64Bits(Number(right) * 1e-9));
        h = mix(h, f64Bits(Number(top) * 1e-9));
        h = mix(h, f64Bits(Number(bottom) * 1e-9));
      } else {
        h = mix(h, 0n);
      }
      const reqs = hf.filter((x) => x[0] === 4).map((x) => x[2]);
      h = mix(h, BigInt(reqs.length));
      for (const r of reqs) h = mixBytes(h, r);

      const opts = hf.filter((x) => x[0] === 5).map((x) => x[2]);
      h = mix(h, BigInt(opts.length));
      for (const o of opts) h = mixBytes(h, o);

      const wp = hf.find((x) => x[0] === 16);
      if (wp) {
        h = mix(h, 1n);
        h = mixBytes(h, wp[2]);
      } else {
        h = mix(h, 0n);
      }
    } else if (type === "OSMData") {
      blockCount += 1n;
      const pf = parseFields(raw);
      const stRaw = pf.find((x) => x[0] === 1)[2];
      const st = parseFields(stRaw).filter((x) => x[0] === 1).map((x) => x[2]);
      const granF = pf.find((x) => x[0] === 17);
      const gran = granF ? BigInt.asIntN(32, granF[2]) : 100n;
      const latOffF = pf.find((x) => x[0] === 19);
      const lonOffF = pf.find((x) => x[0] === 20);
      const latOff = latOffF ? BigInt.asIntN(64, latOffF[2]) : 0n;
      const lonOff = lonOffF ? BigInt.asIntN(64, lonOffF[2]) : 0n;

      for (const gEntry of pf.filter((x) => x[0] === 2)) {
        const gf = parseFields(gEntry[2]);
        for (const [fnum, , payload] of gf) {
          if (fnum === 2) {
            // DenseNodes
            const df = parseFields(payload);
            const dids = readPackedVarints(df.find((x) => x[0] === 1)[2]).map(unzz64);
            const dlats = readPackedVarints(df.find((x) => x[0] === 8)[2]).map(unzz64);
            const dlons = readPackedVarints(df.find((x) => x[0] === 9)[2]).map(unzz64);
            const kvF = df.find((x) => x[0] === 10);
            const kvs = kvF ? readPackedVarints(kvF[2]).map((x) => Number(BigInt.asIntN(32, x))) : [];

            let cid = 0n, clat = 0n, clon = 0n;
            let kvIdx = 0;
            for (let i = 0; i < dids.length; i++) {
              cid += dids[i];
              clat += dlats[i];
              clon += dlons[i];
              const nlat = latOff + gran * clat;
              const nlon = lonOff + gran * clon;
              h = mix(h, 1n);
              h = mix(h, cid);
              h = mix(h, nlat);
              h = mix(h, nlon);
              while (kvIdx < kvs.length && kvs[kvIdx] !== 0) {
                const ks = kvs[kvIdx++];
                const vs = kvs[kvIdx++];
                h = mix(h, 1n);
                h = mixBytes(h, st[ks]);
                h = mixBytes(h, st[vs]);
              }
              if (kvIdx < kvs.length && kvs[kvIdx] === 0) kvIdx++;
              h = mix(h, 0n);
              denseCount += 1n;
            }
          } else if (fnum === 1) {
            // Node
            const nf = parseFields(payload);
            const nid = unzz64(nf.find((x) => x[0] === 1)[2]);
            const nlat = latOff + gran * unzz64(nf.find((x) => x[0] === 8)[2]);
            const nlon = lonOff + gran * unzz64(nf.find((x) => x[0] === 9)[2]);
            const ksF = nf.find((x) => x[0] === 2);
            const vsF = nf.find((x) => x[0] === 3);
            const ks = ksF ? readPackedVarints(ksF[2]).map(Number) : [];
            const vs = vsF ? readPackedVarints(vsF[2]).map(Number) : [];
            h = mix(h, 2n);
            h = mix(h, nid);
            h = mix(h, nlat);
            h = mix(h, nlon);
            for (let i = 0; i < ks.length; i++) {
              h = mix(h, 1n);
              h = mixBytes(h, st[ks[i]]);
              h = mixBytes(h, st[vs[i]]);
            }
            h = mix(h, 0n);
            nodeCount += 1n;
          } else if (fnum === 3) {
            // Way
            const wf = parseFields(payload);
            const wid = BigInt.asIntN(64, wf.find((x) => x[0] === 1)[2]);
            const ksF = wf.find((x) => x[0] === 2);
            const vsF = wf.find((x) => x[0] === 3);
            const refsF = wf.find((x) => x[0] === 8);
            const ks = ksF ? readPackedVarints(ksF[2]).map(Number) : [];
            const vs = vsF ? readPackedVarints(vsF[2]).map(Number) : [];
            const drefs = refsF ? readPackedVarints(refsF[2]).map(unzz64) : [];
            h = mix(h, 3n);
            h = mix(h, wid);
            let cref = 0n;
            for (const dr of drefs) {
              cref += dr;
              h = mix(h, 1n);
              h = mix(h, cref);
            }
            h = mix(h, 0n);
            for (let i = 0; i < ks.length; i++) {
              h = mix(h, 1n);
              h = mixBytes(h, st[ks[i]]);
              h = mixBytes(h, st[vs[i]]);
            }
            h = mix(h, 0n);
            wayCount += 1n;
          } else if (fnum === 4) {
            // Relation
            const rf = parseFields(payload);
            const rid = BigInt.asIntN(64, rf.find((x) => x[0] === 1)[2]);
            const ksF = rf.find((x) => x[0] === 2);
            const vsF = rf.find((x) => x[0] === 3);
            const rolesF = rf.find((x) => x[0] === 8);
            const memsF = rf.find((x) => x[0] === 9);
            const typesF = rf.find((x) => x[0] === 10);
            const ks = ksF ? readPackedVarints(ksF[2]).map(Number) : [];
            const vs = vsF ? readPackedVarints(vsF[2]).map(Number) : [];
            const roles = rolesF ? readPackedVarints(rolesF[2]).map((x) => Number(BigInt.asIntN(32, x))) : [];
            const dmems = memsF ? readPackedVarints(memsF[2]).map(unzz64) : [];
            const types = typesF ? readPackedVarints(typesF[2]).map(Number) : [];
            h = mix(h, 4n);
            h = mix(h, rid);
            let cmid = 0n;
            for (let i = 0; i < roles.length; i++) {
              cmid += dmems[i];
              h = mix(h, 1n);
              h = mix(h, cmid);
              h = mix(h, BigInt(types[i]));
              h = mixBytes(h, st[roles[i]]);
            }
            h = mix(h, 0n);
            for (let i = 0; i < ks.length; i++) {
              h = mix(h, 1n);
              h = mixBytes(h, st[ks[i]]);
              h = mixBytes(h, st[vs[i]]);
            }
            h = mix(h, 0n);
            relCount += 1n;
          }
        }
      }
    }
  }

  const totalElems = denseCount + nodeCount + wayCount + relCount;
  h = mix(h, headerCount);
  h = mix(h, blockCount);
  h = mix(h, totalElems);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, headerCount, blockCount, denseCount, nodeCount, wayCount, relCount, totalElems };
}

const bin = buildFixture();
fs.writeFileSync(OUT_PATH, bin);
const sha = crypto.createHash("sha256").update(bin).digest("hex");
const res = oracleChecksum(bin);

console.log(`Generated ${OUT_PATH}`);
console.log(`Size:      ${bin.length} bytes (${(bin.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:   ${sha}`);
console.log(`Blocks:    ${res.headerCount} OSMHeader + ${res.blockCount} OSMData`);
console.log(`Elements:  ${res.totalElems} (${res.denseCount} DenseNodes, ${res.nodeCount} Nodes, ${res.wayCount} Ways, ${res.relCount} Relations)`);
console.log(`Checksum:  0x${res.checksum.toString(16).padStart(16, "0")} (${res.checksum.toString(10)})`);
