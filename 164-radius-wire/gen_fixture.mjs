#!/usr/bin/env node
// Deterministic RADIUS AAA fixture generator + independent wire oracle for 164-radius-wire.
// Generates 600 real RFC 2865 / 2866 / 2869 / 5176 RADIUS packets (150 AAA sessions x 4 packets):
//   0: Access-Request (code 1)     — User-Password (1-2 MD5 blocks), IPv4, u32, strings, Message-Authenticator (HMAC-MD5)
//   1: Access-Accept (code 2)      — Response Authenticator (MD5), Message-Authenticator (HMAC-MD5), Reply-Message(s), 2x VSA (multi sub-TLV)
//   2: Accounting-Request (code 4) — Accounting Request Authenticator (MD5), Start/Interim/Stop, octets/packets/gigawords/timestamp
//   3: CoA-Request (code 43)       — CoA Request Authenticator (MD5, RFC 5176), Filter-Id, MikroTik VSA, timeouts, timestamp
//
// Framing: concatenated records of (pkt_len: u16_be, pkt_bytes[pkt_len]).
// Zero Math.random(), zero timestamps: 100% reproducible SHA-256 across runs.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const SHARED_SECRET = Buffer.from("blood-radius-bench-secret-2026", "ascii");
const NUM_SESSIONS = 150; // 150 x 4 = 600 RADIUS packets

// Deterministic xorshift32 PRNG
let rngState = 0x164a_7f31;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}
function nextBytes(n) {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    b[i] = nextU32() & 0xff;
  }
  return b;
}

// MD5 & HMAC-MD5 helpers
function md5(buf) {
  return crypto.createHash("md5").update(buf).digest();
}
function hmacMd5(key, buf) {
  return crypto.createHmac("md5", key).update(buf).digest();
}

// RFC 2865 §5.2 User-Password encryption
function encryptUserPassword(plaintextBuf, secret, reqAuth) {
  const paddedLen = plaintextBuf.length === 0 ? 16 : Math.ceil(plaintextBuf.length / 16) * 16;
  const out = Buffer.alloc(paddedLen);
  let prev = reqAuth;
  for (let off = 0; off < paddedLen; off += 16) {
    const pad = md5(Buffer.concat([secret, prev]));
    const block = Buffer.alloc(16);
    for (let k = 0; k < 16; k++) {
      const pb = off + k < plaintextBuf.length ? plaintextBuf[off + k] : 0;
      block[k] = pb ^ pad[k];
    }
    block.copy(out, off);
    prev = block;
  }
  return out;
}

// RFC 2865 §5.2 User-Password decryption (independent oracle)
function decryptUserPassword(cipherBuf, secret, reqAuth) {
  if (cipherBuf.length < 16 || cipherBuf.length > 128 || (cipherBuf.length & 15) !== 0) {
    throw new Error(`invalid User-Password length ${cipherBuf.length}`);
  }
  const out = Buffer.alloc(cipherBuf.length);
  let prev = reqAuth;
  for (let off = 0; off < cipherBuf.length; off += 16) {
    const pad = md5(Buffer.concat([secret, prev]));
    const chunk = cipherBuf.subarray(off, off + 16);
    for (let k = 0; k < 16; k++) {
      out[off + k] = chunk[k] ^ pad[k];
    }
    prev = chunk;
  }
  let end = out.length;
  while (end > 0 && out[end - 1] === 0) end--;
  return out.subarray(0, end);
}

// AVP builders
function avpRaw(type, valBuf) {
  if (valBuf.length > 253) throw new Error(`AVP ${type} too large: ${valBuf.length}`);
  const b = Buffer.alloc(2 + valBuf.length);
  b[0] = type;
  b[1] = 2 + valBuf.length;
  valBuf.copy(b, 2);
  return b;
}
function avpStr(type, str) {
  return avpRaw(type, Buffer.from(str, "utf8"));
}
function avpU32(type, val) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(val >>> 0, 0);
  return avpRaw(type, b);
}
function avpIpv4(type, a, b, c, d) {
  return avpRaw(type, Buffer.from([a & 0xff, b & 0xff, c & 0xff, d & 0xff]));
}
function avpVsa(vendorId, subTlvs) {
  const parts = [];
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32BE(vendorId >>> 0, 0);
  parts.push(hdr);
  for (const [vtype, vval] of subTlvs) {
    const vb = Buffer.isBuffer(vval) ? vval : Buffer.from(vval, "utf8");
    const sb = Buffer.alloc(2 + vb.length);
    sb[0] = vtype & 0xff;
    sb[1] = 2 + vb.length;
    vb.copy(sb, 2);
    parts.push(sb);
  }
  return avpRaw(26, Buffer.concat(parts));
}

function buildPacket(code, id, initAuth, avps, signMode, secret, reqAuthForResp) {
  // Locate AVP 80 (Message-Authenticator) offset if present
  let maValOff = -1;
  let offset = 20;
  for (const a of avps) {
    if (a[0] === 80) {
      if (a.length !== 18) throw new Error("bad MA len");
      maValOff = offset + 2;
    }
    offset += a.length;
  }
  const totalLen = offset;
  if (totalLen > 4096) throw new Error(`packet too long: ${totalLen}`);
  const pkt = Buffer.alloc(totalLen);
  pkt[0] = code;
  pkt[1] = id & 0xff;
  pkt.writeUInt16BE(totalLen, 2);
  initAuth.copy(pkt, 4, 0, 16);
  let pos = 20;
  for (const a of avps) {
    a.copy(pkt, pos);
    pos += a.length;
  }

  if (signMode === "access_request") {
    if (maValOff >= 0) {
      pkt.fill(0, maValOff, maValOff + 16);
      hmacMd5(secret, pkt).copy(pkt, maValOff);
    }
  } else if (signMode === "response") {
    reqAuthForResp.copy(pkt, 4, 0, 16);
    if (maValOff >= 0) {
      pkt.fill(0, maValOff, maValOff + 16);
      hmacMd5(secret, pkt).copy(pkt, maValOff);
    }
    const respAuth = md5(Buffer.concat([pkt.subarray(0, 4), reqAuthForResp, pkt.subarray(20), secret]));
    respAuth.copy(pkt, 4);
  } else if (signMode === "accounting_request") {
    pkt.fill(0, 4, 20);
    if (maValOff >= 0) {
      pkt.fill(0, maValOff, maValOff + 16);
      hmacMd5(secret, pkt).copy(pkt, maValOff);
    }
    const reqAuth = md5(Buffer.concat([pkt.subarray(0, 4), Buffer.alloc(16, 0), pkt.subarray(20), secret]));
    reqAuth.copy(pkt, 4);
  } else {
    throw new Error(`unknown signMode ${signMode}`);
  }
  return pkt;
}

const POP_NAMES = [
  "bng-core-gru01.edge.blood-isp.net",
  "bng-core-gig02.edge.blood-isp.net",
  "bng-core-bsb03.edge.blood-isp.net",
  "pe-edge-mia04.transit.blood-isp.net",
  "pe-edge-fra05.transit.blood-isp.net",
];
const POOLS = [
  "cgnat-residential-pool-alpha-v4",
  "cgnat-residential-pool-beta-v4",
  "dualstack-fiber-pool-enterprise-01",
  "corp-dedicated-static-pool-region-a",
];
const FILTERS = [
  "policy:qos-100m-sym-ingress-egress-v3",
  "policy:qos-500m-burst-business-v4",
  "policy:qos-1000m-fiber-gold-v2",
  "policy:walled-garden-captive-portal-v2",
];
const CONNECT_INFOS = [
  "CONNECT 1000Mbps Full-Duplex Ethernet IEEE802.3ab",
  "CONNECT 866Mbps 802.11ac VHT80 WPA3-Enterprise",
  "CONNECT 2400Mbps 802.11ax HE160 6GHz-Enterprise",
  "CONNECT 10000Mbps XGS-PON OLT-Chassis-04",
];
const GREETINGS = [
  "Welcome to Blood-ISP Broadband Network Gateway — AAA session authorized",
  "Authenticated via primary redundant RADIUS AAA cluster (RFC 2865/2869)",
  "Subscriber QoS profile, IPv4 pool, and vendor policies applied cleanly",
];

function generateFixture() {
  const chunks = [];
  let pktCount = 0;

  for (let s = 0; s < NUM_SESSIONS; s++) {
    const id = (s * 3 + 1) & 0xff;
    const reqAuth = nextBytes(16);
    const userName = `subscriber-${String(s).padStart(4, "0")}@tenant-realm-${s % 7}.blood-isp.net`;
    const pwStr =
      s % 3 === 0
        ? `pw#${s}_short!9` // 12-14B -> 1 MD5 block
        : s % 3 === 1
          ? `long-multi-block-secret-pass-${String(s).padStart(3, "0")}` // 32B -> 2 MD5 blocks
          : `three-block-enterprise-credential-passphrase-${String(s).padStart(3, "0")}`; // 48B -> 3 MD5 blocks
    const encPw = encryptUserPassword(Buffer.from(pwStr, "ascii"), SHARED_SECRET, reqAuth);

    const nasA = 10;
    const nasB = (s * 3) % 240;
    const nasC = (s * 7 + 1) % 250;
    const nasD = (s * 13 + 5) % 254 || 1;
    const nasPort = 1000 + s * 17;

    const ipA = 100;
    const ipB = 64 + (s % 64);
    const ipC = (s * 11 + 3) % 250;
    const ipD = (s * 19 + 7) % 254 || 1;

    const macTail = `${((s * 5) & 0xff).toString(16).padStart(2, "0")}-${((s * 13) & 0xff).toString(16).padStart(2, "0")}`;
    const calledStation = `AA-BB-CC-01-02-${(s & 0xff).toString(16).padStart(2, "0")}:CorpEnterpriseWiFi-5G`;
    const callingStation = `00-1A-2B-3C-${macTail}`.toUpperCase();
    const nasId = POP_NAMES[s % POP_NAMES.length];
    const nasPortType = s % 2 === 0 ? 15 : 19;
    const connInfo = CONNECT_INFOS[s % CONNECT_INFOS.length];
    const stateBytes = nextBytes(24);
    const classBytes = nextBytes(32);
    const sessId = `acct-session-${String(100000 + s)}-${(nextU32() & 0xffff).toString(16).padStart(4, "0")}`;
    const multiSessId = `multi-bundle-${String(50000 + (s >> 1))}`;
    const nasPortId = `chassis=0/slot=${s % 8}/subslot=${s % 4}/port=${s % 48}:svlan=${1000 + s}:cvlan=${200 + (s % 100)}`;
    const eventTs = 1735689600 + s * 97;

    // 1. Access-Request (code 1) — strictly ascending AVP types
    const accessReqAvps = [
      avpStr(1, userName),
      avpRaw(2, encPw),
      avpIpv4(4, nasA, nasB, nasC, nasD),
      avpU32(5, nasPort),
      avpU32(6, 2),
      avpU32(7, 1),
    ];
    if (s % 2 === 1) {
      accessReqAvps.push(avpRaw(24, stateBytes));
    }
    accessReqAvps.push(
      avpStr(30, calledStation),
      avpStr(31, callingStation),
      avpStr(32, nasId),
      avpU32(61, nasPortType),
      avpStr(77, connInfo),
      avpRaw(80, Buffer.alloc(16, 0)),
      avpStr(87, nasPortId),
    );
    const accessReq = buildPacket(
      1,
      id,
      reqAuth,
      accessReqAvps,
      "access_request",
      SHARED_SECRET,
      null,
    );

    // 2. Access-Accept (code 2) — strictly ascending AVP types
    const acceptAvps = [
      avpU32(6, 2),
      avpU32(7, 1),
      avpIpv4(8, ipA, ipB, ipC, ipD),
      avpIpv4(9, 255, 255, 255, 255),
      avpU32(12, s % 2 === 0 ? 1500 : 1492),
      avpStr(18, GREETINGS[s % GREETINGS.length]),
    ];
    if (s % 2 === 0) {
      acceptAvps.push(avpStr(18, `Quota tier ${s % 5}: unlimited-burstable-sla`));
    }
    acceptAvps.push(
      avpStr(22, `10.${200 + (s % 40)}.0.0/16 ${ipA}.${ipB}.${ipC}.${ipD} 10`),
      avpRaw(25, classBytes),
      avpVsa(9, [
        [1, `lcp:interface-config#1=service-policy input tier-${(s % 4) + 1}-${(s % 4 + 1) * 100}m`],
        [1, `lcp:interface-config#2=service-policy output tier-${(s % 4) + 1}-${(s % 4 + 1) * 100}m`],
      ]),
      avpVsa(4874, [
        [65, `ingress-acl-policy-region-${s % 16}`],
        [66, `egress-shaper-profile-tier-${s % 4}`],
      ]),
      avpU32(27, 3600 + (s % 8) * 1800),
      avpU32(28, 600 + (s % 5) * 60),
      avpRaw(80, Buffer.alloc(16, 0)),
      avpU32(85, 300),
      avpStr(88, POOLS[s % POOLS.length]),
    );
    const accessAcc = buildPacket(
      2,
      id,
      Buffer.alloc(16, 0),
      acceptAvps,
      "response",
      SHARED_SECRET,
      reqAuth,
    );

    // 3. Accounting-Request (code 4) — strictly ascending AVP types
    const acctStatus = s % 3 === 0 ? 1 : s % 3 === 1 ? 3 : 2; // Start, Interim-Update, Stop
    const acctAvps = [
      avpStr(1, userName),
      avpIpv4(4, nasA, nasB, nasC, nasD),
      avpU32(5, nasPort),
      avpIpv4(8, ipA, ipB, ipC, ipD),
      avpRaw(25, classBytes),
      avpStr(30, calledStation),
      avpStr(31, callingStation),
      avpStr(32, nasId),
      avpU32(40, acctStatus),
      avpU32(41, s % 15),
      avpU32(42, (nextU32() & 0x3fff_ffff) >>> 0),
      avpU32(43, (nextU32() & 0x7fff_ffff) >>> 0),
      avpStr(44, sessId),
      avpU32(45, 1),
      avpU32(46, acctStatus === 1 ? 0 : 120 + s * 43),
      avpU32(47, 500 + s * 131),
      avpU32(48, 800 + s * 211),
    ];
    if (acctStatus === 2) {
      acctAvps.push(avpU32(49, 1 + (s % 5))); // Acct-Terminate-Cause on Stop
    }
    acctAvps.push(
      avpStr(50, multiSessId),
      avpU32(52, s % 4),
      avpU32(53, (s * 3) % 12),
      avpU32(55, eventTs),
      avpU32(61, nasPortType),
      avpStr(77, connInfo),
      avpStr(87, nasPortId),
    );
    const acctReq = buildPacket(
      4,
      (id + 1) & 0xff,
      Buffer.alloc(16, 0),
      acctAvps,
      "accounting_request",
      SHARED_SECRET,
      null,
    );

    // 4. CoA-Request (code 43, RFC 5176) — strictly ascending AVP types
    const coaReq = buildPacket(
      43,
      (id + 2) & 0xff,
      Buffer.alloc(16, 0),
      [
        avpStr(1, userName),
        avpIpv4(4, nasA, nasB, nasC, nasD),
        avpIpv4(8, ipA, ipB, ipC, ipD),
        avpStr(11, FILTERS[s % FILTERS.length]),
        avpRaw(25, classBytes),
        avpVsa(14988, [
          [8, `${(s % 5 + 1) * 200}M/${(s % 5 + 1) * 200}M 0/0 0/0 8`],
          [19, `addr-list-gold-tier-${s % 8}`],
        ]),
        avpU32(27, 7200),
        avpU32(28, 900),
        avpStr(32, nasId),
        avpStr(44, sessId),
        avpU32(55, eventTs + 30),
        avpStr(87, nasPortId),
      ],
      "accounting_request",
      SHARED_SECRET,
      null,
    );

    for (const pkt of [accessReq, accessAcc, acctReq, coaReq]) {
      const lenBuf = Buffer.alloc(2);
      lenBuf.writeUInt16BE(pkt.length, 0);
      chunks.push(lenBuf, pkt);
      pktCount++;
    }
  }

  return { buf: Buffer.concat(chunks), pktCount };
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (exact FNV-1a 64-bit contract shared with Blood & Rust)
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
function foldVsa(h, val) {
  if (val.length < 4) throw new Error("short VSA");
  const vendorId = val.readUInt32BE(0);
  h = mix(h, vendorId);
  let p = 4;
  let subCnt = 0;
  while (p < val.length) {
    if (val.length - p < 2) throw new Error("short VSA sub");
    const vtype = val[p];
    const vlen = val[p + 1];
    if (vlen < 2 || p + vlen > val.length) throw new Error("bad VSA sub len");
    const subVal = val.subarray(p + 2, p + vlen);
    h = mix(h, vtype);
    h = mix(h, subVal.length);
    h = foldBytes(h, subVal);
    p += vlen;
    subCnt++;
  }
  return mix(h, subCnt);
}

function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let lastReqAuth = null;
  let cReq = 0, cAcc = 0, cAcct = 0, cCoa = 0;

  while (pos < data.length) {
    if (data.length - pos < 2) return REJECTED;
    const plen = data.readUInt16BE(pos);
    pos += 2;
    if (plen < 20 || plen > 4096 || pos + plen > data.length) return REJECTED;
    const pkt = data.subarray(pos, pos + plen);
    pos += plen;

    if (pkt.readUInt16BE(2) !== plen) return REJECTED;
    const code = pkt[0];
    const id = pkt[1];
    const auth = pkt.subarray(4, 20);

    h = mix(h, plen);
    h = mix(h, code);
    h = mix(h, id);
    h = foldBytes(h, auth);

    if (code === 1) {
      lastReqAuth = auth;
      h = mix(h, 1);
      cReq++;
    } else if (code === 2) {
      if (!lastReqAuth) return REJECTED;
      const expected = md5(Buffer.concat([pkt.subarray(0, 4), lastReqAuth, pkt.subarray(20), SHARED_SECRET]));
      if (!expected.equals(auth)) return REJECTED;
      h = mix(h, 2);
      cAcc++;
    } else if (code === 4 || code === 43) {
      const expected = md5(Buffer.concat([pkt.subarray(0, 4), Buffer.alloc(16, 0), pkt.subarray(20), SHARED_SECRET]));
      if (!expected.equals(auth)) return REJECTED;
      h = mix(h, code);
      if (code === 4) cAcct++;
      else cCoa++;
    } else {
      return REJECTED;
    }

    // Iterate AVPs in wire order (ascending attr_type)
    let ap = 20;
    let avpCount = 0;
    while (ap < plen) {
      if (plen - ap < 2) return REJECTED;
      const atype = pkt[ap];
      const alen = pkt[ap + 1];
      if (alen < 2 || ap + alen > plen) return REJECTED;
      const val = pkt.subarray(ap + 2, ap + alen);
      ap += alen;

      h = mix(h, atype);
      switch (atype) {
        case 1: case 11: case 18: case 22: case 30: case 31: case 32: case 44: case 50: case 77: case 87: case 88: {
          // UTF-8 string
          const s = val.toString("utf8");
          const sb = Buffer.from(s, "utf8");
          h = mix(h, sb.length);
          h = foldBytes(h, sb);
          break;
        }
        case 2: {
          const dec = decryptUserPassword(val, SHARED_SECRET, auth);
          h = mix(h, dec.length);
          h = foldBytes(h, dec);
          break;
        }
        case 4: case 8: case 9: {
          if (val.length !== 4) return REJECTED;
          h = foldBytes(h, val);
          break;
        }
        case 5: case 6: case 7: case 12: case 27: case 28:
        case 40: case 41: case 42: case 43: case 45: case 46: case 47: case 48: case 49:
        case 52: case 53: case 55: case 61: case 85: {
          if (val.length !== 4) return REJECTED;
          h = mix(h, val.readUInt32BE(0));
          break;
        }
        case 24: case 25: case 80: {
          h = mix(h, val.length);
          h = foldBytes(h, val);
          break;
        }
        case 26: {
          h = foldVsa(h, val);
          break;
        }
        default:
          return REJECTED;
      }
      avpCount++;
    }
    h = mix(h, avpCount);
  }

  const total = cReq + cAcc + cAcct + cCoa;
  if (total === 0) return REJECTED;
  h = mix(h, cReq);
  h = mix(h, cAcc);
  h = mix(h, cAcct);
  h = mix(h, cCoa);
  h = mix(h, total);
  return h === REJECTED ? (h ^ 1n) : h;
}

const { buf, pktCount } = generateFixture();
fs.writeFileSync(OUT_PATH, buf);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
const cs = oracleOneCall(buf);
if (cs === REJECTED) {
  throw new Error("Oracle returned REJECTED!");
}
console.log(`wrote ${OUT_PATH}`);
console.log(`packets=${pktCount} bytes=${buf.length} (${(buf.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256=${sha256}`);
console.log(`oracle_fnv1a_hex=0x${cs.toString(16).padStart(16, "0")}`);
console.log(`oracle_fnv1a_dec=${cs.toString(10)}`);
