#!/usr/bin/env node
// Deterministic fixture generator + independent RFC 1035 / RFC 6891 DNS wire oracle for 73-dns-wire.
// Zero Math.random(), zero wall-clock reads.
// Binary framing: repeated [len: u16 LE][dns_wire_packet: len] (~100-130 KB total).
// Input packets use genuine RFC 1035 name compression pointers (0xC0..);
// the oracle independently encodes the exact uncompressed canonical wire message + header/RR folds.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

function mix(h, v) {
  return ((h ^ (BigInt.asUintN(64, BigInt(v)))) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// DNS Record Types
const RT = {
  A: 1,
  NS: 2,
  CNAME: 5,
  SOA: 6,
  MX: 15,
  TXT: 16,
  AAAA: 28,
  SRV: 33,
  OPT: 41,
  CAA: 257,
};

// RFC 3597 §4: only classic RFC 1035 RRtypes allow wire name compression in RDATA
const COMPRESSIBLE_RDATA = new Set([RT.NS, RT.CNAME, RT.SOA, RT.MX]);

class WireWriter {
  constructor(compress) {
    this.bytes = [];
    this.compress = compress;
    this.suffixes = new Map();
  }
  u8(v) { this.bytes.push(v & 0xff); }
  u16(v) { this.bytes.push((v >>> 8) & 0xff, v & 0xff); }
  u32(v) { this.bytes.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff); }
  raw(arr) { for (let i = 0; i < arr.length; i++) this.bytes.push(arr[i] & 0xff); }

  name(fqdn, allowCompress = true) {
    const clean = fqdn.endsWith('.') ? fqdn.slice(0, -1) : fqdn;
    if (clean.length === 0) {
      this.u8(0);
      return;
    }
    const labels = clean.split('.');
    const useComp = this.compress && allowCompress;
    for (let i = 0; i < labels.length; i++) {
      const suffix = labels.slice(i).join('.').toLowerCase();
      if (useComp && this.suffixes.has(suffix)) {
        const ptr = this.suffixes.get(suffix);
        this.u16(0xc000 | ptr);
        return;
      }
      const pos = this.bytes.length;
      if (this.compress && pos < 0x3fff && !this.suffixes.has(suffix)) {
        this.suffixes.set(suffix, pos);
      }
      const lb = Buffer.from(labels[i], 'ascii');
      this.u8(lb.length);
      this.raw(lb);
    }
    this.u8(0);
  }

  rdata(rec) {
    const allowComp = this.compress && COMPRESSIBLE_RDATA.has(rec.rtype);
    const rdlenPos = this.bytes.length;
    this.u16(0);
    const start = this.bytes.length;
    const d = rec.rdata;
    switch (rec.rtype) {
      case RT.A:
        this.raw(d.octets);
        break;
      case RT.AAAA:
        this.raw(d.octets);
        break;
      case RT.NS:
      case RT.CNAME:
        this.name(d.target, allowComp);
        break;
      case RT.MX:
        this.u16(d.preference);
        this.name(d.exchange, allowComp);
        break;
      case RT.SOA:
        this.name(d.mname, allowComp);
        this.name(d.rname, allowComp);
        this.u32(d.serial);
        this.u32(d.refresh);
        this.u32(d.retry);
        this.u32(d.expire);
        this.u32(d.minimum);
        break;
      case RT.TXT:
        for (const chunk of d.strings) {
          const b = Buffer.from(chunk, 'ascii');
          this.u8(b.length);
          this.raw(b);
        }
        break;
      case RT.SRV:
        this.u16(d.priority);
        this.u16(d.weight);
        this.u16(d.port);
        this.name(d.target, false); // RFC 2782: SRV target must not be compressed
        break;
      case RT.CAA: {
        this.u8(d.flags);
        const tb = Buffer.from(d.tag, 'ascii');
        const vb = Buffer.from(d.value, 'ascii');
        this.u8(tb.length);
        this.raw(tb);
        this.raw(vb);
        break;
      }
      default:
        throw new Error(`unsupported rtype ${rec.rtype}`);
    }
    const rdlen = this.bytes.length - start;
    this.bytes[rdlenPos] = (rdlen >>> 8) & 0xff;
    this.bytes[rdlenPos + 1] = rdlen & 0xff;
  }

  record(rec) {
    this.name(rec.name, true);
    this.u16(rec.rtype);
    this.u16(rec.rclass);
    this.u32(rec.ttl);
    this.rdata(rec);
  }

  edns(ed, extRcodeHigh) {
    this.u8(0); // root
    this.u16(RT.OPT);
    this.u16(ed.udpPayload);
    const ttl = ((extRcodeHigh & 0xff) << 24) | ((ed.version & 0xff) << 16) | (ed.dnssecOk ? 0x8000 : 0);
    this.u32(ttl >>> 0);
    const rdlenPos = this.bytes.length;
    this.u16(0);
    const start = this.bytes.length;
    for (const opt of ed.options) {
      this.u16(opt.code);
      this.u16(opt.data.length);
      this.raw(opt.data);
    }
    const rdlen = this.bytes.length - start;
    this.bytes[rdlenPos] = (rdlen >>> 8) & 0xff;
    this.bytes[rdlenPos + 1] = rdlen & 0xff;
  }

  message(msg) {
    const arcount = msg.additionals.length + (msg.edns ? 1 : 0);
    this.u16(msg.id);
    const b2 =
      (msg.qr ? 0x80 : 0) |
      ((msg.opcode & 0x0f) << 3) |
      (msg.aa ? 0x04 : 0) |
      (msg.tc ? 0x02 : 0) |
      (msg.rd ? 0x01 : 0);
    const b3 =
      (msg.ra ? 0x80 : 0) |
      (msg.ad ? 0x20 : 0) |
      (msg.cd ? 0x10 : 0) |
      (msg.rcode & 0x0f);
    this.u8(b2);
    this.u8(b3);
    this.u16(msg.questions.length);
    this.u16(msg.answers.length);
    this.u16(msg.authorities.length);
    this.u16(arcount);

    for (const q of msg.questions) {
      this.name(q.name, true);
      this.u16(q.qtype);
      this.u16(q.qclass);
    }
    for (const r of msg.answers) this.record(r);
    for (const r of msg.authorities) this.record(r);
    for (const r of msg.additionals) this.record(r);
    if (msg.edns) {
      this.edns(msg.edns, (msg.rcode >>> 4) & 0xff);
    }
    return Buffer.from(this.bytes);
  }
}

function makeEcsV4(a, b, c, srcPrefix, scopePrefix) {
  const bytes = [0, 1, srcPrefix, scopePrefix];
  const alen = Math.ceil(srcPrefix / 8);
  const full = [a, b, c, 0];
  const mask = (srcPrefix % 8 === 0) ? 0xff : ((0xff << (8 - (srcPrefix % 8))) & 0xff);
  for (let i = 0; i < alen; i++) {
    bytes.push(i === alen - 1 ? (full[i] & mask) : full[i]);
  }
  return { code: 8, data: bytes };
}

function makeNsid(str) {
  return { code: 3, data: [...Buffer.from(str, 'ascii')] };
}

function makeCookie(rng, withServer) {
  const len = withServer ? 16 : 8;
  const data = [];
  for (let i = 0; i < len; i++) data.push(rng() & 0xff);
  return { code: 10, data };
}

function makePadding(len) {
  return { code: 12, data: new Array(len).fill(0) };
}

const ZONES = [
  'example.com.',
  'api.cloud-mesh.net.',
  'edge.service.org.',
  'cdn.payments.io.',
  'mail.corp-infra.dev.',
  'auth.platform.co.',
  'storage.eu-west.net.',
  'telemetry.k8s.local.',
];

const HOSTS = ['www', 'api', 'edge', 'gw', 'static', 'cdn', 'v2', 'ingest', 'metrics', 'login'];

function randIpv4(rng) {
  return [10 + (rng() % 200), rng() & 0xff, rng() & 0xff, 1 + (rng() % 250)];
}

function randIpv6(rng) {
  const out = [0x20, 0x01, 0x0d, 0xb8];
  for (let i = 4; i < 16; i++) out.push(rng() & 0xff);
  return out;
}

const rng = mulberry32(0x73d15001);
const messages = [];

// Generate 540 realistic DNS messages across 9 packet archetypes × 60 rounds (~105 KB)
for (let round = 0; round < 60; round++) {
  const zone = ZONES[round % ZONES.length];
  const host = `${HOSTS[rng() % HOSTS.length]}.${zone}`;
  const idBase = (round * 197 + 0x1021) & 0xffff;

  // 1. Standard Query + EDNS0 (ECS + Cookie)
  messages.push({
    id: (idBase + 1) & 0xffff,
    qr: false, opcode: 0, aa: false, tc: false, rd: true, ra: false, ad: true, cd: false, rcode: 0,
    questions: [{ name: host, qtype: (round % 2 === 0) ? RT.A : RT.AAAA, qclass: 1 }],
    answers: [],
    authorities: [],
    additionals: [],
    edns: {
      udpPayload: 1232,
      version: 0,
      dnssecOk: (round % 2 === 0),
      options: [
        makeEcsV4(198, 51, 100, 24, 0),
        makeCookie(rng, false),
      ],
    },
  });

  // 2. Chained CNAME -> multi-A + multi-AAAA response with heavy compression + OPT (NSID + Cookie)
  const cname1 = `lb-${round % 9}.global.${zone}`;
  const cname2 = `vip-${round % 5}.edge.${zone}`;
  messages.push({
    id: (idBase + 2) & 0xffff,
    qr: true, opcode: 0, aa: false, tc: false, rd: true, ra: true, ad: true, cd: false, rcode: 0,
    questions: [{ name: host, qtype: RT.A, qclass: 1 }],
    answers: [
      { name: host, rtype: RT.CNAME, rclass: 1, ttl: 300, rdata: { target: cname1 } },
      { name: cname1, rtype: RT.CNAME, rclass: 1, ttl: 120, rdata: { target: cname2 } },
      { name: cname2, rtype: RT.A, rclass: 1, ttl: 60, rdata: { octets: randIpv4(rng) } },
      { name: cname2, rtype: RT.A, rclass: 1, ttl: 60, rdata: { octets: randIpv4(rng) } },
      { name: cname2, rtype: RT.AAAA, rclass: 1, ttl: 60, rdata: { octets: randIpv6(rng) } },
    ],
    authorities: [
      { name: zone, rtype: RT.NS, rclass: 1, ttl: 3600, rdata: { target: `ns1.${zone}` } },
      { name: zone, rtype: RT.NS, rclass: 1, ttl: 3600, rdata: { target: `ns2.${zone}` } },
    ],
    additionals: [
      { name: `ns1.${zone}`, rtype: RT.A, rclass: 1, ttl: 3600, rdata: { octets: randIpv4(rng) } },
      { name: `ns2.${zone}`, rtype: RT.AAAA, rclass: 1, ttl: 3600, rdata: { octets: randIpv6(rng) } },
    ],
    edns: {
      udpPayload: 4096,
      version: 0,
      dnssecOk: true,
      options: [makeNsid(`edge-pop-${round % 16}`), makeCookie(rng, true)],
    },
  });

  // 3. MX response with multiple mail exchangers + glue A/AAAA
  messages.push({
    id: (idBase + 3) & 0xffff,
    qr: true, opcode: 0, aa: true, tc: false, rd: true, ra: true, ad: false, cd: false, rcode: 0,
    questions: [{ name: zone, qtype: RT.MX, qclass: 1 }],
    answers: [
      { name: zone, rtype: RT.MX, rclass: 1, ttl: 1800, rdata: { preference: 10, exchange: `mx1.${zone}` } },
      { name: zone, rtype: RT.MX, rclass: 1, ttl: 1800, rdata: { preference: 20, exchange: `mx2.${zone}` } },
      { name: zone, rtype: RT.MX, rclass: 1, ttl: 1800, rdata: { preference: 30, exchange: `mx-backup.${zone}` } },
    ],
    authorities: [],
    additionals: [
      { name: `mx1.${zone}`, rtype: RT.A, rclass: 1, ttl: 1800, rdata: { octets: randIpv4(rng) } },
      { name: `mx1.${zone}`, rtype: RT.AAAA, rclass: 1, ttl: 1800, rdata: { octets: randIpv6(rng) } },
      { name: `mx2.${zone}`, rtype: RT.A, rclass: 1, ttl: 1800, rdata: { octets: randIpv4(rng) } },
    ],
    edns: null,
  });

  // 4. Multi-chunk TXT (SPF + DMARC + DKIM) response + EDNS0 Padding
  messages.push({
    id: (idBase + 4) & 0xffff,
    qr: true, opcode: 0, aa: true, tc: false, rd: true, ra: true, ad: false, cd: false, rcode: 0,
    questions: [{ name: zone, qtype: RT.TXT, qclass: 1 }],
    answers: [
      {
        name: zone, rtype: RT.TXT, rclass: 1, ttl: 600,
        rdata: { strings: [`v=spf1 include:_spf.${zone.slice(0, -1)} ip4:198.51.100.0/24 ~all`] },
      },
      {
        name: zone, rtype: RT.TXT, rclass: 1, ttl: 600,
        rdata: {
          strings: [
            `v=DKIM1; k=rsa; t=s; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA`,
            `r0und${round}KeyMaterialPartTwoDeterministicBase64Payload9876543210==`,
          ],
        },
      },
      {
        name: `_dmarc.${zone}`, rtype: RT.TXT, rclass: 1, ttl: 3600,
        rdata: { strings: [`v=DMARC1; p=reject; pct=100; rua=mailto:dmarc@${zone.slice(0, -1)}`] },
      },
    ],
    authorities: [],
    additionals: [],
    edns: {
      udpPayload: 1232,
      version: 0,
      dnssecOk: false,
      options: [makePadding(16)],
    },
  });

  // 5. NXDOMAIN response with SOA in Authority section
  messages.push({
    id: (idBase + 5) & 0xffff,
    qr: true, opcode: 0, aa: true, tc: false, rd: true, ra: true, ad: false, cd: false, rcode: 3, // NXDOMAIN
    questions: [{ name: `missing-${round}.${zone}`, qtype: RT.A, qclass: 1 }],
    answers: [],
    authorities: [
      {
        name: zone, rtype: RT.SOA, rclass: 1, ttl: 900,
        rdata: {
          mname: `ns1.${zone}`,
          rname: `hostmaster.${zone}`,
          serial: 2026123000 + round,
          refresh: 7200,
          retry: 1800,
          expire: 1209600,
          minimum: 300,
        },
      },
    ],
    additionals: [],
    edns: {
      udpPayload: 1232,
      version: 0,
      dnssecOk: true,
      options: [],
    },
  });

  // 6. SRV service discovery response + target A/AAAA glue
  const srvOwner = `_grpc._tcp.${zone}`;
  messages.push({
    id: (idBase + 6) & 0xffff,
    qr: true, opcode: 0, aa: true, tc: false, rd: true, ra: true, ad: false, cd: false, rcode: 0,
    questions: [{ name: srvOwner, qtype: RT.SRV, qclass: 1 }],
    answers: [
      { name: srvOwner, rtype: RT.SRV, rclass: 1, ttl: 60, rdata: { priority: 10, weight: 60, port: 443, target: `rpc-a.${zone}` } },
      { name: srvOwner, rtype: RT.SRV, rclass: 1, ttl: 60, rdata: { priority: 10, weight: 40, port: 443, target: `rpc-b.${zone}` } },
      { name: srvOwner, rtype: RT.SRV, rclass: 1, ttl: 60, rdata: { priority: 20, weight: 100, port: 8443, target: `rpc-dr.${zone}` } },
    ],
    authorities: [],
    additionals: [
      { name: `rpc-a.${zone}`, rtype: RT.A, rclass: 1, ttl: 60, rdata: { octets: randIpv4(rng) } },
      { name: `rpc-b.${zone}`, rtype: RT.AAAA, rclass: 1, ttl: 60, rdata: { octets: randIpv6(rng) } },
    ],
    edns: null,
  });

  // 7. CAA certificate authorization response (issue, issuewild, iodef, critical flag)
  messages.push({
    id: (idBase + 7) & 0xffff,
    qr: true, opcode: 0, aa: true, tc: false, rd: true, ra: true, ad: true, cd: false, rcode: 0,
    questions: [{ name: zone, qtype: RT.CAA, qclass: 1 }],
    answers: [
      { name: zone, rtype: RT.CAA, rclass: 1, ttl: 3600, rdata: { flags: 0, tag: 'issue', value: 'letsencrypt.org' } },
      { name: zone, rtype: RT.CAA, rclass: 1, ttl: 3600, rdata: { flags: 128, tag: 'issuewild', value: 'pki.goog; cansignhttpexchanges=yes' } },
      { name: zone, rtype: RT.CAA, rclass: 1, ttl: 3600, rdata: { flags: 0, tag: 'iodef', value: `mailto:security@${zone.slice(0, -1)}` } },
    ],
    authorities: [],
    additionals: [],
    edns: {
      udpPayload: 1232,
      version: 0,
      dnssecOk: true,
      options: [makeEcsV4(203, 0, 113, 24, 24)],
    },
  });

  // 8. NS delegation referral (authority NS + glue A/AAAA)
  const subZone = `sub${round % 12}.${zone}`;
  messages.push({
    id: (idBase + 8) & 0xffff,
    qr: true, opcode: 0, aa: false, tc: false, rd: true, ra: false, ad: false, cd: false, rcode: 0,
    questions: [{ name: `app.${subZone}`, qtype: RT.AAAA, qclass: 1 }],
    answers: [],
    authorities: [
      { name: subZone, rtype: RT.NS, rclass: 1, ttl: 86400, rdata: { target: `ns1.${subZone}` } },
      { name: subZone, rtype: RT.NS, rclass: 1, ttl: 86400, rdata: { target: `ns2.${subZone}` } },
      { name: subZone, rtype: RT.NS, rclass: 1, ttl: 86400, rdata: { target: `ns3.${zone}` } },
    ],
    additionals: [
      { name: `ns1.${subZone}`, rtype: RT.A, rclass: 1, ttl: 86400, rdata: { octets: randIpv4(rng) } },
      { name: `ns2.${subZone}`, rtype: RT.AAAA, rclass: 1, ttl: 86400, rdata: { octets: randIpv6(rng) } },
      { name: `ns3.${zone}`, rtype: RT.A, rclass: 1, ttl: 86400, rdata: { octets: randIpv4(rng) } },
    ],
    edns: null,
  });

  // 9. Extended RCODE (BADVERS = 16) response with EDNS0
  messages.push({
    id: (idBase + 9) & 0xffff,
    qr: true, opcode: 0, aa: false, tc: false, rd: true, ra: true, ad: false, cd: false, rcode: 16, // BADVERS
    questions: [{ name: host, qtype: RT.SOA, qclass: 1 }],
    answers: [],
    authorities: [],
    additionals: [],
    edns: {
      udpPayload: 1232,
      version: 0,
      dnssecOk: false,
      options: [makeNsid('resolver-01')],
    },
  });
}

// Encode compressed wire packets into [len: u16 LE][packet] and compute exact oracle FNV-1a
const frameChunks = [];
let oracleHash = FNV_OFFSET;

for (const msg of messages) {
  const compressed = new WireWriter(true).message(msg);
  const canonicalUncompressed = new WireWriter(false).message(msg);
  if (compressed.length === 0 || compressed.length > 0xffff) {
    throw new Error(`bad packet len ${compressed.length}`);
  }
  const hdr = Buffer.alloc(2);
  hdr.writeUInt16LE(compressed.length, 0);
  frameChunks.push(hdr, compressed);

  // Exact same FNV-1a fold as Blood and Rust kernels
  const arcount = msg.additionals.length + (msg.edns ? 1 : 0);
  oracleHash = mix(oracleHash, msg.id);
  oracleHash = mix(oracleHash, msg.rcode);
  oracleHash = mix(oracleHash, msg.questions.length);
  oracleHash = mix(oracleHash, msg.answers.length);
  oracleHash = mix(oracleHash, msg.authorities.length);
  oracleHash = mix(oracleHash, arcount);

  for (const q of msg.questions) {
    oracleHash = mix(oracleHash, q.qtype);
    oracleHash = mix(oracleHash, q.qclass);
  }
  for (const r of msg.answers) {
    oracleHash = mix(oracleHash, r.rtype);
    oracleHash = mix(oracleHash, r.ttl);
  }
  for (const r of msg.authorities) {
    oracleHash = mix(oracleHash, r.rtype);
    oracleHash = mix(oracleHash, r.ttl);
  }
  for (const r of msg.additionals) {
    oracleHash = mix(oracleHash, r.rtype);
    oracleHash = mix(oracleHash, r.ttl);
  }
  oracleHash = mix(oracleHash, canonicalUncompressed.length);
  oracleHash = foldBytes(oracleHash, canonicalUncompressed);
}
oracleHash = mix(oracleHash, messages.length);

const payload = Buffer.concat(frameChunks);
const outPath = join(__dirname, 'fixture.bin');
writeFileSync(outPath, payload);

const sha = createHash('sha256').update(payload).digest('hex');
console.log(
  JSON.stringify(
    {
      slug: '73-dns-wire',
      packets: messages.length,
      bytes: payload.length,
      sha256: sha,
      oracle_fnv1a_hex: '0x' + oracleHash.toString(16).padStart(16, '0'),
      oracle_fnv1a_dec: oracleHash.toString(10),
    },
    null,
    2,
  ),
);
