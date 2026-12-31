#!/usr/bin/env node
// Deterministic fixture generator + independent MS-NLMP wire & crypto oracle for 172-ntlm-wire.
// Generates _bench/172-ntlm-wire/fixture.bin (~210 KiB) containing 300 real NTLMv2 sessions.
//
// Each session record is framed as:
//   t1_len: u16_be, t1_bytes[t1_len]         (Type 1 Negotiate, OEM domain + workstation + Version)
//   t2_len: u16_be, t2_bytes[t2_len]         (Type 2 Challenge, Unicode target_name + 6 AV_PAIRs + EOL + Version)
//   user_len: u8, user_utf8[user_len]
//   dom_len: u8, dom_utf8[dom_len]
//   pass_len: u8, pass_utf8[pass_len]
//   ws_len: u8, ws_utf8[ws_len]
//   client_challenge: [u8; 8]
//   timestamp: u64_le                        (Windows FILETIME, 100ns ticks since 1601-01-01)
//   t3_len: u16_be, t3_bytes[t3_len]         (Type 3 Authenticate NTLMv2, 72B header, LMv2 + NTv2 + SessionBaseKey)

import { createHash, createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const SESSION_COUNT = 300;

const NTLMSSP_MAGIC = Buffer.from([0x4e, 0x54, 0x4c, 0x4d, 0x53, 0x53, 0x50, 0x00]);

const FLAG_NEGOTIATE_UNICODE = 0x00000001;
const FLAG_NEGOTIATE_OEM = 0x00000002;
const FLAG_REQUEST_TARGET = 0x00000004;
const FLAG_NEGOTIATE_NTLM = 0x00000200;
const FLAG_NEGOTIATE_OEM_DOMAIN_SUPPLIED = 0x00001000;
const FLAG_NEGOTIATE_OEM_WORKSTATION_SUPPLIED = 0x00002000;
const FLAG_TARGET_TYPE_DOMAIN = 0x00010000;
const FLAG_NEGOTIATE_EXTENDED_SESSIONSECURITY = 0x00080000;
const FLAG_NEGOTIATE_TARGET_INFO = 0x00800000;
const FLAG_NEGOTIATE_VERSION = 0x02000000;
const FLAG_NEGOTIATE_128 = 0x20000000;
const FLAG_NEGOTIATE_56 = 0x80000000;

const NEG_FLAGS = (
  FLAG_NEGOTIATE_OEM |
  FLAG_REQUEST_TARGET |
  FLAG_NEGOTIATE_NTLM |
  FLAG_NEGOTIATE_OEM_DOMAIN_SUPPLIED |
  FLAG_NEGOTIATE_OEM_WORKSTATION_SUPPLIED |
  FLAG_NEGOTIATE_EXTENDED_SESSIONSECURITY |
  FLAG_NEGOTIATE_VERSION |
  FLAG_NEGOTIATE_128 |
  FLAG_NEGOTIATE_56
) >>> 0;

const CHAL_FLAGS = (
  FLAG_NEGOTIATE_UNICODE |
  FLAG_REQUEST_TARGET |
  FLAG_NEGOTIATE_NTLM |
  FLAG_TARGET_TYPE_DOMAIN |
  FLAG_NEGOTIATE_EXTENDED_SESSIONSECURITY |
  FLAG_NEGOTIATE_TARGET_INFO |
  FLAG_NEGOTIATE_VERSION |
  FLAG_NEGOTIATE_128 |
  FLAG_NEGOTIATE_56
) >>> 0;

const AUTH_FLAGS = (
  FLAG_NEGOTIATE_UNICODE |
  FLAG_NEGOTIATE_NTLM |
  FLAG_NEGOTIATE_EXTENDED_SESSIONSECURITY |
  FLAG_NEGOTIATE_TARGET_INFO |
  FLAG_NEGOTIATE_128 |
  FLAG_NEGOTIATE_56
) >>> 0;

// Deterministic Mulberry32 PRNG (no Math.random, no Date.now).
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

function randBytes(rng, len) {
  const out = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    out[i] = rng() & 0xff;
  }
  return out;
}

// Pure RFC 1320 MD4 (Node 22 OpenSSL 3 disables legacy MD4 without --openssl-legacy-provider).
function md4(buf) {
  const bytes = Buffer.from(buf);
  const bitLen = BigInt(bytes.length) * 8n;
  const padLen = ((56 - ((bytes.length + 1) % 64)) + 64) % 64;
  const padded = Buffer.alloc(bytes.length + 1 + padLen + 8);
  bytes.copy(padded);
  padded[bytes.length] = 0x80;
  padded.writeBigUInt64LE(bitLen, padded.length - 8);

  let a0 = 0x67452301 >>> 0;
  let b0 = 0xefcdab89 >>> 0;
  let c0 = 0x98badcfe >>> 0;
  let d0 = 0x10325476 >>> 0;
  const rotl = (x, s) => ((x << s) | (x >>> (32 - s))) >>> 0;
  const f = (x, y, z) => ((x & y) | ((~x) & z)) >>> 0;
  const g = (x, y, z) => ((x & y) | (x & z) | (y & z)) >>> 0;
  const h = (x, y, z) => (x ^ y ^ z) >>> 0;

  const r2 = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15];
  const r3 = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];

  for (let off = 0; off < padded.length; off += 64) {
    const x = new Uint32Array(16);
    for (let i = 0; i < 16; i++) x[i] = padded.readUInt32LE(off + i * 4);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 16; i += 4) {
      a = rotl((a + f(b, c, d) + x[i]) >>> 0, 3);
      d = rotl((d + f(a, b, c) + x[i + 1]) >>> 0, 7);
      c = rotl((c + f(d, a, b) + x[i + 2]) >>> 0, 11);
      b = rotl((b + f(c, d, a) + x[i + 3]) >>> 0, 19);
    }
    for (let i = 0; i < 16; i += 4) {
      a = rotl((a + g(b, c, d) + x[r2[i]] + 0x5a827999) >>> 0, 3);
      d = rotl((d + g(a, b, c) + x[r2[i + 1]] + 0x5a827999) >>> 0, 5);
      c = rotl((c + g(d, a, b) + x[r2[i + 2]] + 0x5a827999) >>> 0, 9);
      b = rotl((b + g(c, d, a) + x[r2[i + 3]] + 0x5a827999) >>> 0, 13);
    }
    for (let i = 0; i < 16; i += 4) {
      a = rotl((a + h(b, c, d) + x[r3[i]] + 0x6ed9eba1) >>> 0, 3);
      d = rotl((d + h(a, b, c) + x[r3[i + 1]] + 0x6ed9eba1) >>> 0, 9);
      c = rotl((c + h(d, a, b) + x[r3[i + 2]] + 0x6ed9eba1) >>> 0, 11);
      b = rotl((b + h(c, d, a) + x[r3[i + 3]] + 0x6ed9eba1) >>> 0, 15);
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  const out = Buffer.alloc(16);
  out.writeUInt32LE(a0, 0);
  out.writeUInt32LE(b0, 4);
  out.writeUInt32LE(c0, 8);
  out.writeUInt32LE(d0, 12);
  return out;
}

function hmacMd5(key, ...chunks) {
  const h = createHmac('md5', key);
  for (const c of chunks) h.update(c);
  return h.digest();
}

function utf16le(str) {
  return Buffer.from(str, 'utf16le');
}

function secBuf(len, offset) {
  const b = Buffer.alloc(8);
  b.writeUInt16LE(len, 0);
  b.writeUInt16LE(len, 2);
  b.writeUInt32LE(offset, 4);
  return b;
}

function makeVersion(major, minor, build, rev) {
  const b = Buffer.alloc(8);
  b[0] = major;
  b[1] = minor;
  b.writeUInt16LE(build, 2);
  b[7] = rev;
  return b;
}

function avStr(id, str) {
  const val = utf16le(str);
  const hdr = Buffer.alloc(4);
  hdr.writeUInt16LE(id, 0);
  hdr.writeUInt16LE(val.length, 2);
  return Buffer.concat([hdr, val]);
}

function avU64(id, valBigInt) {
  const b = Buffer.alloc(12);
  b.writeUInt16LE(id, 0);
  b.writeUInt16LE(8, 2);
  b.writeBigUInt64LE(valBigInt, 4);
  return b;
}

function buildNegotiate(flags, domainStr, wsStr, verBuf) {
  const dom = Buffer.from(domainStr, 'utf8');
  const ws = Buffer.from(wsStr, 'utf8');
  const typeBuf = Buffer.alloc(4);
  typeBuf.writeUInt32LE(1, 0);
  const flBuf = Buffer.alloc(4);
  flBuf.writeUInt32LE(flags >>> 0, 0);
  const hdrLen = 40;
  return Buffer.concat([
    NTLMSSP_MAGIC,
    typeBuf,
    flBuf,
    secBuf(dom.length, hdrLen),
    secBuf(ws.length, hdrLen + dom.length),
    verBuf,
    dom,
    ws,
  ]);
}

function buildChallenge(flags, targetNameStr, serverChall, targetInfo, verBuf) {
  const tname = utf16le(targetNameStr);
  const typeBuf = Buffer.alloc(4);
  typeBuf.writeUInt32LE(2, 0);
  const flBuf = Buffer.alloc(4);
  flBuf.writeUInt32LE(flags >>> 0, 0);
  const reserved = Buffer.alloc(8);
  const hdrLen = 56;
  return Buffer.concat([
    NTLMSSP_MAGIC,
    typeBuf,
    secBuf(tname.length, hdrLen),
    flBuf,
    serverChall,
    reserved,
    secBuf(targetInfo.length, hdrLen + tname.length),
    verBuf,
    tname,
    targetInfo,
  ]);
}

function computeNtlmV2AndBuildAuth(serverChall, targetInfo, user, domain, password, workstation, clientChall, timestamp) {
  const nt1 = md4(utf16le(password));
  const nt2 = hmacMd5(nt1, utf16le(user.toUpperCase() + domain));

  const tsBuf = Buffer.alloc(8);
  tsBuf.writeBigUInt64LE(timestamp, 0);
  const temp = Buffer.concat([
    Buffer.from([0x01, 0x01, 0, 0, 0, 0, 0, 0]),
    tsBuf,
    clientChall,
    Buffer.alloc(4),
    targetInfo,
    Buffer.alloc(4),
  ]);
  const ntProof = hmacMd5(nt2, serverChall, temp);
  const ntResp = Buffer.concat([ntProof, temp]);
  const lmResp = Buffer.concat([hmacMd5(nt2, serverChall, clientChall), clientChall]);
  const sessKey = hmacMd5(nt2, ntProof);

  const domBytes = utf16le(domain);
  const userBytes = utf16le(user);
  const wsBytes = utf16le(workstation);

  const hdrLen = 72;
  let off = hdrLen;
  const sbLm = secBuf(lmResp.length, off); off += lmResp.length;
  const sbNt = secBuf(ntResp.length, off); off += ntResp.length;
  const sbDom = secBuf(domBytes.length, off); off += domBytes.length;
  const sbUser = secBuf(userBytes.length, off); off += userBytes.length;
  const sbWs = secBuf(wsBytes.length, off); off += wsBytes.length;
  const sbSk = secBuf(sessKey.length, off); off += sessKey.length;

  const typeBuf = Buffer.alloc(4);
  typeBuf.writeUInt32LE(3, 0);
  const flBuf = Buffer.alloc(4);
  flBuf.writeUInt32LE(AUTH_FLAGS >>> 0, 0);
  const zeroVer = Buffer.alloc(8);

  const authBytes = Buffer.concat([
    NTLMSSP_MAGIC,
    typeBuf,
    sbLm,
    sbNt,
    sbDom,
    sbUser,
    sbWs,
    sbSk,
    flBuf,
    zeroVer,
    lmResp,
    ntResp,
    domBytes,
    userBytes,
    wsBytes,
    sessKey,
  ]);
  return { nt2, ntProof, lmResp, ntResp, sessKey, authBytes };
}

// ---------------------------------------------------------------------------
// Generate 300 Realistic Enterprise NTLMv2 Sessions
// ---------------------------------------------------------------------------

const DOMAINS = [
  { nb: 'CORP', dns: 'corp.example.net', tree: 'example.net' },
  { nb: 'AMER', dns: 'amer.corp.local', tree: 'corp.local' },
  { nb: 'EMEA', dns: 'emea.corp.local', tree: 'corp.local' },
  { nb: 'APAC', dns: 'apac.corp.local', tree: 'corp.local' },
  { nb: 'ENG', dns: 'eng.internal.io', tree: 'internal.io' },
  { nb: 'FINANCE', dns: 'fin.enterprise.org', tree: 'enterprise.org' },
];

const USERS = [
  'alice.smith', 'bob.jones', 'carol.white', 'dave.miller', 'eve.garcia',
  'frank.chen', 'grace.kim', 'heidi.silva', 'ivan.petrov', 'judy.sato',
  'svc_exchange', 'svc_backup', 'admin.ops', 'deploy.bot', 'sec.audit',
];

const PASSWORDS = [
  'CorrectHorse!2026', 'Tr0ub4dor&3#Ntlm', 'Autumn-Leaf-9472!',
  'P@ssw0rd_Corp#19', 'K9!mZx7qR2vL8pW4', 'EnterpriseAuth$88',
  'BlueSky*7721*Cloud', 'ZeroAlloc_Blood!26', 'NTLMv2-Wire-Bench1',
  'S3cur3-Domain-Key!',
];

function buildFixture() {
  const rng = makeRng(0x172_2026);
  const chunks = [];

  for (let i = 0; i < SESSION_COUNT; i++) {
    const d = DOMAINS[i % DOMAINS.length];
    const dcNum = String((i % 12) + 1).padStart(2, '0');
    const dcNb = `DC${dcNum}`;
    const dcDns = `dc${dcNum}.${d.dns}`;
    const userBase = USERS[i % USERS.length];
    const user = i % 3 === 0 ? `${userBase}${i}` : userBase;
    const password = `${PASSWORDS[i % PASSWORDS.length]}-${i % 97}`;
    const ws = `WKSTN-${String(i + 1).padStart(3, '0')}`;

    const serverChall = randBytes(rng, 8);
    const clientChall = randBytes(rng, 8);
    // FILETIME around 2026-12-31 + deterministic offset per session
    const timestamp = 134116000000000000n + BigInt(i) * 10_000_000n * 37n + BigInt(rng() % 10_000_000);

    const cliVer = makeVersion(10, 0, 19041 + (i % 5), 15);
    const srvVer = makeVersion(10, 0, 20348 + (i % 3), 15);

    const t1 = buildNegotiate(NEG_FLAGS, d.nb, ws, cliVer);

    // Rich TargetInfo: 6 AV_PAIRs + MsvAvEOL (7 entries total)
    const targetInfo = Buffer.concat([
      avStr(1, dcNb),          // MsvAvNbComputerName
      avStr(2, d.nb),          // MsvAvNbDomainName
      avStr(3, dcDns),         // MsvAvDnsComputerName
      avStr(4, d.dns),         // MsvAvDnsDomainName
      avStr(5, d.tree),        // MsvAvDnsTreeName
      avU64(7, timestamp),     // MsvAvTimestamp
      Buffer.from([0, 0, 0, 0]), // MsvAvEOL
    ]);

    const t2 = buildChallenge(CHAL_FLAGS, d.nb, serverChall, targetInfo, srvVer);

    const { authBytes: t3 } = computeNtlmV2AndBuildAuth(
      serverChall,
      targetInfo,
      user,
      d.nb,
      password,
      ws,
      clientChall,
      timestamp,
    );

    const userBuf = Buffer.from(user, 'utf8');
    const domBuf = Buffer.from(d.nb, 'utf8');
    const passBuf = Buffer.from(password, 'utf8');
    const wsBuf = Buffer.from(ws, 'utf8');

    const t1Len = Buffer.alloc(2); t1Len.writeUInt16BE(t1.length, 0);
    const t2Len = Buffer.alloc(2); t2Len.writeUInt16BE(t2.length, 0);
    const t3Len = Buffer.alloc(2); t3Len.writeUInt16BE(t3.length, 0);
    const tsBuf = Buffer.alloc(8); tsBuf.writeBigUInt64LE(timestamp, 0);

    chunks.push(
      t1Len, t1,
      t2Len, t2,
      Buffer.from([userBuf.length]), userBuf,
      Buffer.from([domBuf.length]), domBuf,
      Buffer.from([passBuf.length]), passBuf,
      Buffer.from([wsBuf.length]), wsBuf,
      clientChall,
      tsBuf,
      t3Len, t3,
    );
  }

  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Wire & Crypto Oracle
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldSlice(h, buf) {
  return foldBytes(mix(h, buf.length), buf);
}

function readSecSlice(msg, at) {
  const len = msg.readUInt16LE(at);
  const off = msg.readUInt32LE(at + 4);
  if (len === 0) return Buffer.alloc(0);
  if (off + len > msg.length) throw new Error('OOB secbuf');
  return msg.subarray(off, off + len);
}

function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let sessions = 0;

  while (pos < data.length) {
    const t1Len = data.readUInt16BE(pos); pos += 2;
    const t1 = data.subarray(pos, pos + t1Len); pos += t1Len;

    const t2Len = data.readUInt16BE(pos); pos += 2;
    const t2 = data.subarray(pos, pos + t2Len); pos += t2Len;

    const uLen = data[pos++]; const userBuf = data.subarray(pos, pos + uLen); pos += uLen;
    const dLen = data[pos++]; const domBuf = data.subarray(pos, pos + dLen); pos += dLen;
    const pLen = data[pos++]; const passBuf = data.subarray(pos, pos + pLen); pos += pLen;
    const wLen = data[pos++]; const wsBuf = data.subarray(pos, pos + wLen); pos += wLen;

    const clientChall = data.subarray(pos, pos + 8); pos += 8;
    const timestamp = data.readBigUInt64LE(pos); pos += 8;

    const t3Len = data.readUInt16BE(pos); pos += 2;
    const t3 = data.subarray(pos, pos + t3Len); pos += t3Len;

    // 1. Parse & fold Type 1
    if (!t1.subarray(0, 8).equals(NTLMSSP_MAGIC) || t1.readUInt32LE(8) !== 1) return REJECTED;
    const f1 = t1.readUInt32LE(12);
    const d1 = readSecSlice(t1, 16);
    const w1 = readSecSlice(t1, 24);
    h = mix(h, 1);
    h = mix(h, f1);
    h = foldSlice(h, d1);
    h = foldSlice(h, w1);
    h = mix(h, t1[32]);
    h = mix(h, t1[33]);
    h = mix(h, t1.readUInt16LE(34));
    h = mix(h, t1[39]);

    // 2. Parse & fold Type 2
    if (!t2.subarray(0, 8).equals(NTLMSSP_MAGIC) || t2.readUInt32LE(8) !== 2) return REJECTED;
    const tn2 = Buffer.from(readSecSlice(t2, 12).toString('utf16le'), 'utf8');
    const f2 = t2.readUInt32LE(20);
    const sc2 = t2.subarray(24, 32);
    const ti2 = readSecSlice(t2, 40);
    h = mix(h, 2);
    h = mix(h, f2);
    h = foldBytes(h, sc2);
    h = foldSlice(h, tn2);
    h = mix(h, t2[48]);
    h = mix(h, t2[49]);
    h = mix(h, t2.readUInt16LE(50));
    h = mix(h, t2[55]);

    let tiPos = 0;
    let avCount = 0;
    while (tiPos < ti2.length) {
      const avId = ti2.readUInt16LE(tiPos);
      const avLen = ti2.readUInt16LE(tiPos + 2);
      const avVal = ti2.subarray(tiPos + 4, tiPos + 4 + avLen);
      tiPos += 4 + avLen;
      h = mix(h, avId);
      h = foldSlice(h, avVal);
      avCount++;
      if (avId === 0) break;
    }
    h = mix(h, avCount);

    // 3. Parse & fold Type 3
    if (!t3.subarray(0, 8).equals(NTLMSSP_MAGIC) || t3.readUInt32LE(8) !== 3) return REJECTED;
    const lm3 = readSecSlice(t3, 12);
    const nt3 = readSecSlice(t3, 20);
    const dom3 = Buffer.from(readSecSlice(t3, 28).toString('utf16le'), 'utf8');
    const usr3 = Buffer.from(readSecSlice(t3, 36).toString('utf16le'), 'utf8');
    const ws3 = Buffer.from(readSecSlice(t3, 44).toString('utf16le'), 'utf8');
    const sk3 = readSecSlice(t3, 52);
    const f3 = t3.readUInt32LE(60);

    h = mix(h, 3);
    h = mix(h, f3);
    h = foldSlice(h, dom3);
    h = foldSlice(h, usr3);
    h = foldSlice(h, ws3);
    h = foldSlice(h, lm3);
    h = foldSlice(h, nt3);
    h = foldSlice(h, sk3);

    // 4. Compute NTLMv2 crypto + rebuild Type 3 and assert exact parity with t3
    const built = computeNtlmV2AndBuildAuth(
      sc2,
      ti2,
      userBuf.toString('utf8'),
      domBuf.toString('utf8'),
      passBuf.toString('utf8'),
      wsBuf.toString('utf8'),
      clientChall,
      timestamp,
    );
    if (!built.authBytes.equals(t3)) return REJECTED;

    h = foldBytes(h, built.nt2);
    h = foldBytes(h, built.ntProof);
    h = foldBytes(h, built.lmResp);
    h = foldBytes(h, built.sessKey);
    h = foldSlice(h, built.authBytes);

    sessions++;
  }

  if (sessions === 0) return REJECTED;
  h = mix(h, sessions);
  return h === REJECTED ? (h ^ 1n) : h;
}

const fixture = buildFixture();
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash('sha256').update(fixture).digest('hex');
const cs = oracleOneCall(fixture);

console.log(`fixture: ${OUT_PATH}`);
console.log(`bytes:   ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`sessions:${SESSION_COUNT}`);
console.log(`sha256:  ${sha256}`);
console.log(`oracle:  0x${cs.toString(16).padStart(16, '0')} (${cs.toString(10)})`);
if (cs === REJECTED) {
  process.exit(1);
}
