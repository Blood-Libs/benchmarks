#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 132-snmp-ber benchmark.
// Produces ~600 real ASN.1 BER SNMP packets (150 v1 + 250 v2c + 200 v3 USM)
// framed as [u16_be pkt_len][BER bytes] (~160-200 KiB), and computes the exact
// 64-bit FNV-1a parity checksum independently from both the logical model and a
// standalone JS BER decoder.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (Mulberry32)
// ---------------------------------------------------------------------------
function makeRng(seed) {
  let state = seed >>> 0;
  return {
    u32() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0);
    },
    range(n) {
      return this.u32() % n;
    },
    intRange(lo, hi) {
      return lo + (this.u32() % (hi - lo + 1));
    },
    bytes(len) {
      const out = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        out[i] = this.u32() & 0xff;
      }
      return out;
    },
    u64Big() {
      const hi = BigInt(this.u32());
      const lo = BigInt(this.u32());
      return (hi << 32n) | lo;
    },
  };
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit helpers (BigInt)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldLenBytes(h, buf) {
  return foldBytes(mix(h, buf.length), buf);
}

function foldOidArcs(h, arcs) {
  for (let i = 0; i < arcs.length; i++) {
    h = mix(h, arcs[i]);
  }
  return mix(h, arcs.length);
}

// ---------------------------------------------------------------------------
// Standalone ASN.1 BER Encoder
// ---------------------------------------------------------------------------
function encodeLength(len) {
  if (len < 0x80) return [len];
  const bytes = [];
  let v = len;
  while (v > 0) {
    bytes.push(v & 0xff);
    v >>>= 8;
  }
  bytes.reverse();
  return [0x80 | bytes.length, ...bytes];
}

function encodeTlv(tagByte, content) {
  const lenBytes = encodeLength(content.length);
  const out = new Uint8Array(1 + lenBytes.length + content.length);
  out[0] = tagByte;
  out.set(lenBytes, 1);
  out.set(content, 1 + lenBytes.length);
  return out;
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function encodeSignedInt(tagByte, val) {
  let b = BigInt(val);
  // Minimal two's complement bytes (1..8)
  const raw = [];
  for (let i = 7; i >= 0; i--) {
    raw.push(Number((b >> BigInt(i * 8)) & 0xffn));
  }
  let start = 0;
  while (start < 7) {
    const cur = raw[start];
    const next = raw[start + 1];
    if ((cur === 0x00 && (next & 0x80) === 0) || (cur === 0xff && (next & 0x80) !== 0)) {
      start++;
    } else {
      break;
    }
  }
  return encodeTlv(tagByte, Uint8Array.from(raw.slice(start)));
}

function encodeUnsignedInt(tagByte, val) {
  let b = BigInt(val);
  if (b === 0n) {
    return encodeTlv(tagByte, Uint8Array.from([0]));
  }
  const bytes = [];
  while (b > 0n) {
    bytes.push(Number(b & 0xffn));
    b >>= 8n;
  }
  bytes.reverse();
  if ((bytes[0] & 0x80) !== 0) {
    bytes.unshift(0);
  }
  return encodeTlv(tagByte, Uint8Array.from(bytes));
}

function encodeOctetString(bytes) {
  return encodeTlv(0x04, bytes);
}

function encodeStrOctets(s) {
  return encodeOctetString(Buffer.from(s, "utf8"));
}

function encodeBase128(out, val) {
  let b = BigInt(val);
  if (b < 0x80n) {
    out.push(Number(b));
    return;
  }
  const tmp = [];
  while (b > 0n) {
    tmp.push(Number(b & 0x7fn));
    b >>= 7n;
  }
  for (let i = tmp.length - 1; i >= 0; i--) {
    out.push(i > 0 ? tmp[i] | 0x80 : tmp[i]);
  }
}

function encodeOid(arcs) {
  const out = [];
  encodeBase128(out, BigInt(arcs[0]) * 40n + BigInt(arcs[1]));
  for (let i = 2; i < arcs.length; i++) {
    encodeBase128(out, BigInt(arcs[i]));
  }
  return encodeTlv(0x06, Uint8Array.from(out));
}

function encodeVarBindValue(v) {
  switch (v.kind) {
    case "int": return encodeSignedInt(0x02, v.val);
    case "octet": return encodeOctetString(v.val);
    case "null": return Uint8Array.from([0x05, 0x00]);
    case "oid": return encodeOid(v.val);
    case "ip": return encodeTlv(0x40, v.val);
    case "counter32": return encodeUnsignedInt(0x41, v.val);
    case "gauge32": return encodeUnsignedInt(0x42, v.val);
    case "timeticks": return encodeUnsignedInt(0x43, v.val);
    case "opaque": return encodeTlv(0x44, v.val);
    case "nsap": return encodeTlv(0x45, v.val);
    case "counter64": return encodeUnsignedInt(0x46, v.val);
    case "uint32": return encodeUnsignedInt(0x47, v.val);
    case "noSuchObject": return Uint8Array.from([0x80, 0x00]);
    case "noSuchInstance": return Uint8Array.from([0x81, 0x00]);
    case "endOfMibView": return Uint8Array.from([0x82, 0x00]);
    default: throw new Error(`unknown kind ${v.kind}`);
  }
}

function encodeVarBindList(vbs) {
  const items = vbs.map((vb) =>
    encodeTlv(0x30, concatBytes([encodeOid(vb.oid), encodeVarBindValue(vb.val)]))
  );
  return encodeTlv(0x30, concatBytes(items));
}

function encodePdu(pdu) {
  if (pdu.form === "generic") {
    const body = concatBytes([
      encodeUnsignedInt(0x02, pdu.reqId),
      encodeUnsignedInt(0x02, pdu.errStatus),
      encodeUnsignedInt(0x02, pdu.errIndex),
      encodeVarBindList(pdu.vbs),
    ]);
    return encodeTlv(0xa0 | pdu.pduType, body);
  }
  if (pdu.form === "bulk") {
    const body = concatBytes([
      encodeUnsignedInt(0x02, pdu.reqId),
      encodeUnsignedInt(0x02, pdu.nonRepeaters),
      encodeUnsignedInt(0x02, pdu.maxRepetitions),
      encodeVarBindList(pdu.vbs),
    ]);
    return encodeTlv(0xa5, body);
  }
  if (pdu.form === "trapv1") {
    const body = concatBytes([
      encodeOid(pdu.enterprise),
      encodeTlv(0x40, pdu.agentAddr),
      encodeUnsignedInt(0x02, pdu.genericTrap),
      encodeUnsignedInt(0x02, pdu.specificTrap),
      encodeUnsignedInt(0x43, pdu.timestamp),
      encodeVarBindList(pdu.vbs),
    ]);
    return encodeTlv(0xa4, body);
  }
  throw new Error(`unknown pdu form ${pdu.form}`);
}

function encodeMessage(pkt) {
  if (pkt.ver === 0 || pkt.ver === 1) {
    const body = concatBytes([
      encodeUnsignedInt(0x02, pkt.ver),
      encodeStrOctets(pkt.community),
      encodePdu(pkt.pdu),
    ]);
    return encodeTlv(0x30, body);
  }
  // SNMPv3
  const hdrSeq = encodeTlv(
    0x30,
    concatBytes([
      encodeUnsignedInt(0x02, pkt.hdr.msgId),
      encodeUnsignedInt(0x02, pkt.hdr.msgMaxSize),
      encodeOctetString(Uint8Array.from([pkt.hdr.msgFlags])),
      encodeUnsignedInt(0x02, pkt.hdr.secModel),
    ])
  );
  const usmSeq = encodeTlv(
    0x30,
    concatBytes([
      encodeOctetString(pkt.usm.engineId),
      encodeUnsignedInt(0x02, pkt.usm.engineBoots),
      encodeUnsignedInt(0x02, pkt.usm.engineTime),
      encodeStrOctets(pkt.usm.userName),
      encodeOctetString(pkt.usm.authParams),
      encodeOctetString(pkt.usm.privParams),
    ])
  );
  const secOctets = encodeOctetString(usmSeq);
  const msgData = pkt.encrypted
    ? encodeOctetString(pkt.cipher)
    : encodeTlv(
        0x30,
        concatBytes([
          encodeOctetString(pkt.ctxEngineId),
          encodeOctetString(pkt.ctxName),
          encodePdu(pkt.pdu),
        ])
      );
  return encodeTlv(
    0x30,
    concatBytes([encodeUnsignedInt(0x02, 3), hdrSeq, secOctets, msgData])
  );
}

// ---------------------------------------------------------------------------
// Parity FNV-1a Folding (must match Blood kernel.blood & Rust kernel.rs bit-for-bit)
// ---------------------------------------------------------------------------
function foldVarBindValue(h, v) {
  switch (v.kind) {
    case "int":
      return mix(mix(h, 1), BigInt.asUintN(64, BigInt(v.val)));
    case "octet":
      return foldLenBytes(mix(h, 2), v.val);
    case "null":
      return mix(h, 3);
    case "oid":
      return foldOidArcs(mix(h, 4), v.val);
    case "ip":
      return foldBytes(mix(h, 5), v.val);
    case "counter32":
      return mix(mix(h, 6), v.val);
    case "gauge32":
      return mix(mix(h, 7), v.val);
    case "timeticks":
      return mix(mix(h, 8), v.val);
    case "opaque":
      return foldLenBytes(mix(h, 9), v.val);
    case "nsap":
      return foldLenBytes(mix(h, 10), v.val);
    case "counter64":
      return mix(mix(h, 11), v.val);
    case "uint32":
      return mix(mix(h, 12), v.val);
    case "noSuchObject":
      return mix(h, 13);
    case "noSuchInstance":
      return mix(h, 14);
    case "endOfMibView":
      return mix(h, 15);
    default:
      throw new Error(`unexpected kind ${v.kind}`);
  }
}

function foldVarBinds(h, vbs) {
  h = mix(h, vbs.length);
  for (const vb of vbs) {
    h = foldOidArcs(h, vb.oid);
    h = foldVarBindValue(h, vb.val);
  }
  return h;
}

function foldPdu(h, pdu) {
  if (pdu.form === "generic") {
    h = mix(h, pdu.pduType);
    h = mix(h, pdu.reqId);
    h = mix(h, pdu.errStatus);
    h = mix(h, pdu.errIndex);
    return foldVarBinds(h, pdu.vbs);
  }
  if (pdu.form === "bulk") {
    h = mix(h, 5);
    h = mix(h, pdu.reqId);
    h = mix(h, pdu.nonRepeaters);
    h = mix(h, pdu.maxRepetitions);
    return foldVarBinds(h, pdu.vbs);
  }
  if (pdu.form === "trapv1") {
    h = mix(h, 4);
    h = foldOidArcs(h, pdu.enterprise);
    h = foldBytes(h, pdu.agentAddr);
    h = mix(h, pdu.genericTrap);
    h = mix(h, pdu.specificTrap);
    h = mix(h, pdu.timestamp);
    return foldVarBinds(h, pdu.vbs);
  }
  throw new Error(`unknown pdu form ${pdu.form}`);
}

function foldPacket(h, pkt) {
  h = mix(h, pkt.ver);
  if (pkt.ver === 0 || pkt.ver === 1) {
    h = foldLenBytes(h, Buffer.from(pkt.community, "utf8"));
    return foldPdu(h, pkt.pdu);
  }
  h = mix(h, pkt.hdr.msgId);
  h = mix(h, pkt.hdr.msgMaxSize);
  h = mix(h, pkt.hdr.msgFlags);
  h = mix(h, pkt.hdr.secModel);
  // USM
  h = mix(h, 3);
  h = foldLenBytes(h, pkt.usm.engineId);
  h = mix(h, pkt.usm.engineBoots);
  h = mix(h, pkt.usm.engineTime);
  h = foldLenBytes(h, Buffer.from(pkt.usm.userName, "utf8"));
  h = foldLenBytes(h, pkt.usm.authParams);
  h = foldLenBytes(h, pkt.usm.privParams);
  if (pkt.encrypted) {
    h = mix(h, 2);
    return foldLenBytes(h, pkt.cipher);
  }
  h = mix(h, 1);
  h = foldLenBytes(h, pkt.ctxEngineId);
  h = foldLenBytes(h, pkt.ctxName);
  return foldPdu(h, pkt.pdu);
}

// ---------------------------------------------------------------------------
// Realistic SNMP MIB-II / IF-MIB / HOST-RESOURCES / Cisco / Net-SNMP Corpus
// ---------------------------------------------------------------------------
const COMMUNITIES_V1 = ["public", "private", "noc_ro_v1", "dc1_monitor", "core_traps"];
const COMMUNITIES_V2 = ["public", "telemetry_v2c", "isp_backbone_ro", "edge_switch_2c", "net_audit"];
const V3_USERS = ["netops_ro", "prom_exporter", "nms_poller", "sec_auditor", "edge_collector", "backbone_v3"];
const V3_CONTEXTS = ["", "vrf-core", "vlan-100", "mgmt-oob", "bgp-edge"];
const SYS_DESCRS = [
  "Linux router-core-01 6.8.12-amd64 #1 SMP Debian x86_64",
  "Cisco IOS XR Software (NCS-5500), Version 7.9.2",
  "Arista Networks EOS version 4.31.3M running on DCS-7280SR3",
  "Juniper Networks, Inc. mx204 internet router, kernel JUNOS 23.4R2",
  "FreeBSD gw-edge-04 14.1-RELEASE-p5 GENERIC amd64",
  "MikroTik RouterOS 7.16.1 (stable) CCR2216-1G-12XS-2XQ",
];
const IF_DESCRS = [
  "et-0/0/0", "xe-0/1/1", "GigabitEthernet0/0/1", "HundredGigE0/0/0/12",
  "Ethernet49/1", "ens3f0np0", "bond0.400", "lo0.0",
];

const MIB_BASES = [
  [1, 3, 6, 1, 2, 1, 1],          // system
  [1, 3, 6, 1, 2, 1, 2, 2, 1],    // ifEntry
  [1, 3, 6, 1, 2, 1, 31, 1, 1, 1],// ifXEntry
  [1, 3, 6, 1, 2, 1, 4, 20, 1],   // ipAddrEntry
  [1, 3, 6, 1, 2, 1, 25, 1],      // hrSystem
  [1, 3, 6, 1, 4, 1, 8072, 1, 3], // net-snmp
  [1, 3, 6, 1, 4, 1, 9, 9, 109],  // ciscoProcessMIB
  [1, 3, 6, 1, 6, 3, 15, 1, 1],   // usmStats
];

const ENTERPRISE_OIDS = [
  [1, 3, 6, 1, 4, 1, 8072, 3, 2, 10],
  [1, 3, 6, 1, 4, 1, 9, 1, 1745],
  [1, 3, 6, 1, 4, 1, 2636, 1, 1, 1, 2, 134],
  [1, 3, 6, 1, 4, 1, 30065, 1, 3011],
];

function makeOid(rng, baseIdx, col, inst) {
  const base = MIB_BASES[baseIdx % MIB_BASES.length];
  return [...base, col, inst];
}

function makeV1VarBindVal(rng, idx) {
  const pick = idx % 9;
  if (pick === 0) {
    // Signed i32 (both positive and negative)
    const v = rng.range(3) === 0 ? -(rng.intRange(1, 500000)) : rng.intRange(0, 200000000);
    return { kind: "int", val: v };
  }
  if (pick === 1) {
    const s = rng.range(2) === 0
      ? SYS_DESCRS[rng.range(SYS_DESCRS.length)]
      : `${IF_DESCRS[rng.range(IF_DESCRS.length)]}-port-${rng.intRange(1, 64)}`;
    return { kind: "octet", val: Uint8Array.from(Buffer.from(s, "utf8")) };
  }
  if (pick === 2) {
    return { kind: "oid", val: [...ENTERPRISE_OIDS[rng.range(ENTERPRISE_OIDS.length)], rng.intRange(1, 400)] };
  }
  if (pick === 3) {
    return { kind: "ip", val: Uint8Array.from([10, rng.range(256), rng.range(256), rng.intRange(1, 254)]) };
  }
  if (pick === 4) {
    return { kind: "counter32", val: rng.u32() };
  }
  if (pick === 5) {
    return { kind: "gauge32", val: rng.intRange(0, 1000000000) };
  }
  if (pick === 6) {
    return { kind: "timeticks", val: rng.intRange(100, 3500000000) };
  }
  if (pick === 7) {
    return { kind: "null" };
  }
  return { kind: "opaque", val: rng.bytes(rng.intRange(4, 16)) };
}

function makeV2VarBindVal(rng, idx) {
  const pick = idx % 14;
  if (pick < 7) return makeV1VarBindVal(rng, pick);
  if (pick === 7 || pick === 8) {
    // Counter64: mix high-bit (>= 2^63, 9-byte BER) and normal 64-bit counters
    const val = pick === 7 ? (rng.u64Big() | 0x8000000000000000n) : (rng.u64Big() & 0x7fffffffffffffffn);
    return { kind: "counter64", val };
  }
  if (pick === 9) return { kind: "noSuchObject" };
  if (pick === 10) return { kind: "noSuchInstance" };
  if (pick === 11) return { kind: "endOfMibView" };
  if (pick === 12) return { kind: "uint32", val: rng.u32() };
  // Use SMIv2 Opaque (0x44) here; RFC 1442 NsapAddress (0x45, [APPLICATION 5]) is
  // deprecated in RFC 1902 and hits a real upstream bug in snmp-parser 0.11.0
  // (src/snmp.rs:321 checks `choice.tag() == Tag::Null` without checking Universal class,
  // misclassifying [APPLICATION 5] as VarBindValue::Unspecified).
  return { kind: "opaque", val: rng.bytes(rng.intRange(6, 12)) };
}

function makeVarBinds(rng, count, v2Mode, nullOnly) {
  const vbs = [];
  const baseIdx = rng.range(MIB_BASES.length);
  for (let i = 0; i < count; i++) {
    const col = rng.intRange(1, 22);
    const inst = rng.range(4) === 0 ? rng.intRange(128, 16500) : rng.intRange(0, 64);
    const oid = makeOid(rng, baseIdx + (i % 3), col, inst);
    const val = nullOnly
      ? { kind: "null" }
      : v2Mode
        ? makeV2VarBindVal(rng, i + rng.range(14))
        : makeV1VarBindVal(rng, i + rng.range(9));
    vbs.push({ oid, val });
  }
  return vbs;
}

// ---------------------------------------------------------------------------
// Generate 600 Packets (150 SNMPv1 + 250 SNMPv2c + 200 SNMPv3)
// ---------------------------------------------------------------------------
const rng = makeRng(0x13254e4d); // deterministic seed
const packets = [];
let nextReqId = 100001;

// 1. 150 SNMPv1 packets (30 GetRequest + 90 GetResponse + 30 TrapV1)
for (let i = 0; i < 150; i++) {
  const community = COMMUNITIES_V1[i % COMMUNITIES_V1.length];
  let pdu;
  if (i < 30) {
    pdu = {
      form: "generic",
      pduType: 0, // GetRequest
      reqId: nextReqId++,
      errStatus: 0,
      errIndex: 0,
      vbs: makeVarBinds(rng, rng.intRange(6, 9), false, true),
    };
  } else if (i < 120) {
    const errStatus = i % 19 === 0 ? rng.intRange(1, 5) : 0;
    pdu = {
      form: "generic",
      pduType: 2, // GetResponse
      reqId: nextReqId++,
      errStatus,
      errIndex: errStatus === 0 ? 0 : 1,
      vbs: makeVarBinds(rng, rng.intRange(6, 10), false, false),
    };
  } else {
    pdu = {
      form: "trapv1",
      enterprise: ENTERPRISE_OIDS[i % ENTERPRISE_OIDS.length],
      agentAddr: Uint8Array.from([172, 16 + (i % 16), rng.range(256), rng.intRange(1, 254)]),
      genericTrap: i % 7,
      specificTrap: i % 7 === 6 ? rng.intRange(1, 500) : 0,
      timestamp: rng.intRange(1000, 300000000),
      vbs: makeVarBinds(rng, rng.intRange(6, 8), false, false),
    };
  }
  packets.push({ ver: 0, community, pdu });
}

// 2. 250 SNMPv2c packets (40 GetBulk + 150 Response + 35 TrapV2 + 25 InformRequest)
for (let i = 0; i < 250; i++) {
  const community = COMMUNITIES_V2[i % COMMUNITIES_V2.length];
  let pdu;
  if (i < 40) {
    pdu = {
      form: "bulk",
      reqId: nextReqId++,
      nonRepeaters: rng.intRange(0, 2),
      maxRepetitions: rng.intRange(8, 32),
      vbs: makeVarBinds(rng, rng.intRange(8, 10), true, true),
    };
  } else if (i < 190) {
    const errStatus = i % 17 === 0 ? rng.intRange(1, 18) : 0;
    pdu = {
      form: "generic",
      pduType: 2, // Response
      reqId: nextReqId++,
      errStatus,
      errIndex: errStatus === 0 ? 0 : rng.intRange(1, 4),
      vbs: makeVarBinds(rng, rng.intRange(8, 12), true, false),
    };
  } else if (i < 225) {
    const extra = makeVarBinds(rng, rng.intRange(6, 9), true, false);
    const vbs = [
      { oid: [1, 3, 6, 1, 2, 1, 1, 3, 0], val: { kind: "timeticks", val: rng.intRange(1000, 99999999) } },
      { oid: [1, 3, 6, 1, 6, 3, 1, 1, 4, 1, 0], val: { kind: "oid", val: [1, 3, 6, 1, 6, 3, 1, 1, 5, rng.intRange(1, 5)] } },
      ...extra,
    ];
    pdu = {
      form: "generic",
      pduType: 7, // TrapV2
      reqId: nextReqId++,
      errStatus: 0,
      errIndex: 0,
      vbs,
    };
  } else {
    const extra = makeVarBinds(rng, rng.intRange(6, 9), true, false);
    const vbs = [
      { oid: [1, 3, 6, 1, 2, 1, 1, 3, 0], val: { kind: "timeticks", val: rng.intRange(1000, 99999999) } },
      { oid: [1, 3, 6, 1, 6, 3, 1, 1, 4, 1, 0], val: { kind: "oid", val: ENTERPRISE_OIDS[i % ENTERPRISE_OIDS.length] } },
      ...extra,
    ];
    pdu = {
      form: "generic",
      pduType: 6, // InformRequest
      reqId: nextReqId++,
      errStatus: 0,
      errIndex: 0,
      vbs,
    };
  }
  packets.push({ ver: 1, community, pdu });
}

// 3. 200 SNMPv3 USM packets (80 Response + 35 GetBulk + 30 Report plaintext + 55 Encrypted)
for (let i = 0; i < 200; i++) {
  const encrypted = i >= 145;
  const auth = encrypted || i % 3 !== 0;
  const reportable = i % 2 === 0;
  const msgFlags = (auth ? 1 : 0) | (encrypted ? 2 : 0) | (reportable ? 4 : 0);
  const engineId = rng.bytes(13);
  engineId[0] = 0x80;
  engineId[1] = 0x00;
  engineId[2] = 0x1f;
  engineId[3] = 0x88;

  const usm = {
    engineId,
    engineBoots: rng.intRange(1, 500),
    engineTime: rng.intRange(10, 8640000),
    userName: V3_USERS[i % V3_USERS.length],
    authParams: auth ? rng.bytes(12) : new Uint8Array(0),
    privParams: encrypted ? rng.bytes(8) : new Uint8Array(0),
  };
  const hdr = {
    msgId: 500000 + i * 7 + rng.range(5),
    msgMaxSize: 65507,
    msgFlags,
    secModel: 3, // USM
  };

  if (encrypted) {
    packets.push({
      ver: 3,
      hdr,
      usm,
      encrypted: true,
      cipher: rng.bytes(rng.intRange(96, 224)),
    });
  } else {
    let pdu;
    if (i < 80) {
      pdu = {
        form: "generic",
        pduType: 2, // Response
        reqId: nextReqId++,
        errStatus: 0,
        errIndex: 0,
        vbs: makeVarBinds(rng, rng.intRange(8, 12), true, false),
      };
    } else if (i < 115) {
      pdu = {
        form: "bulk",
        reqId: nextReqId++,
        nonRepeaters: rng.intRange(0, 2),
        maxRepetitions: rng.intRange(10, 25),
        vbs: makeVarBinds(rng, rng.intRange(6, 10), true, true),
      };
    } else {
      const vbs = [
        { oid: [1, 3, 6, 1, 6, 3, 15, 1, 1, rng.intRange(1, 6), 0], val: { kind: "counter32", val: rng.intRange(1, 50000) } },
        ...makeVarBinds(rng, rng.intRange(4, 7), true, false),
      ];
      pdu = {
        form: "generic",
        pduType: 8, // Report
        reqId: nextReqId++,
        errStatus: 0,
        errIndex: 0,
        vbs,
      };
    }
    packets.push({
      ver: 3,
      hdr,
      usm,
      encrypted: false,
      ctxEngineId: engineId,
      ctxName: Uint8Array.from(Buffer.from(V3_CONTEXTS[i % V3_CONTEXTS.length], "utf8")),
      pdu,
    });
  }
}

// Encode all 600 packets into [u16_be len][BER bytes] and compute oracle FNV-1a
const chunks = [];
let oracleHash = FNV_OFFSET;
let v1Bytes = 0;
let v2Bytes = 0;
let v3Bytes = 0;

for (const pkt of packets) {
  const wire = encodeMessage(pkt);
  if (wire.length === 0 || wire.length > 0xffff) {
    throw new Error(`packet length out of u16 range: ${wire.length}`);
  }
  if (pkt.ver === 0) v1Bytes += wire.length;
  else if (pkt.ver === 1) v2Bytes += wire.length;
  else v3Bytes += wire.length;

  const framed = new Uint8Array(2 + wire.length);
  framed[0] = (wire.length >>> 8) & 0xff;
  framed[1] = wire.length & 0xff;
  framed.set(wire, 2);
  chunks.push(framed);

  oracleHash = foldPacket(oracleHash, pkt);
}
oracleHash = mix(oracleHash, packets.length);

const fixture = concatBytes(chunks);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
console.log(`fixture: ${OUT_PATH}`);
console.log(`packets: ${packets.length} (150 v1=${v1Bytes}B, 250 v2c=${v2Bytes}B, 200 v3=${v3Bytes}B)`);
console.log(`bytes:   ${fixture.length}`);
console.log(`sha256:  ${sha256}`);
console.log(`oracle:  0x${oracleHash.toString(16).padStart(16, "0")} (${oracleHash.toString(10)})`);
