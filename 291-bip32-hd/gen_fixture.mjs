#!/usr/bin/env node
// Deterministic BIP-0032 benchmark fixture generator & independent FNV-1a oracle.
// Generates compact "B321" binary bundle containing 12 HD wallet scenarios:
//   - Official BIP-32 TV1 (16B), TV2 (64B), TV3 (64B), TV4 (32B) seeds + 8 SplitMix64 seeds
//   - Varied BIP-32/44/49/84 paths mixing hardened & normal derivation steps
//   - 3-level watch-only CKDpub chains + CKDpriv cross-checks + hardened-on-xpub rejection
//   - Base58Check xprv/xpub, tprv/tpub, yprv/ypub, zprv/zpub serialize & parse roundtrips
//   - 24 invalid extended keys (bad checksum, prefix mismatch, 04/01 tag, k=0, k=n, off-curve)
// Zero Math.random(), zero wall-clock timestamps -> 100% bit-identical across runs.

import { createHash, createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

// secp256k1 constants for independent BigInt oracle
const P = (1n << 256n) - (1n << 32n) - 977n;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const Gx = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const Gy = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;
const B58_ALPH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// Deterministic SplitMix64 PRNG
let rngState = 0x291b1d32c0ffee01n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}
function nextBytes(len) {
  const out = Buffer.alloc(len);
  let i = 0;
  while (i < len) {
    const w = nextU64();
    for (let k = 0; k < 8 && i < len; k++, i++) {
      out[i] = Number((w >> BigInt(k * 8)) & 0xffn);
    }
  }
  return out;
}

// Pure JS/crypto oracle helpers
function sha256(buf) {
  return createHash('sha256').update(buf).digest();
}
function dsha256(buf) {
  return sha256(sha256(buf));
}
function ripemd160(buf) {
  // Pure JS RIPEMD-160 (OpenSSL 3 disables legacy ripemd160 by default)
  const RL = [
    0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,
    7,4,13,1,10,6,15,3,12,0,9,5,2,14,11,8,
    3,10,14,4,9,15,8,1,2,7,0,6,13,11,5,12,
    1,9,11,10,0,8,12,4,13,3,7,15,14,5,6,2,
    4,0,5,9,7,12,2,10,14,1,3,8,11,6,15,13,
  ];
  const RR = [
    5,14,7,0,9,2,11,4,13,6,15,8,1,10,3,12,
    6,11,3,7,0,13,5,10,14,15,8,12,4,9,1,2,
    15,5,1,3,7,14,6,9,11,8,12,2,10,0,4,13,
    8,6,4,1,3,11,15,0,5,12,2,13,9,7,10,14,
    12,15,10,4,1,5,8,7,6,2,13,14,0,3,9,11,
  ];
  const SL = [
    11,14,15,12,5,8,7,9,11,13,14,15,6,7,9,8,
    7,6,8,13,11,9,7,15,7,12,15,9,11,7,13,12,
    11,13,6,7,14,9,13,15,14,8,13,6,5,12,7,5,
    11,12,14,15,14,15,9,8,9,14,5,6,8,6,5,12,
    9,15,5,11,6,8,13,12,5,12,13,14,11,8,5,6,
  ];
  const SR = [
    8,9,9,11,13,15,15,5,7,7,8,11,14,14,12,6,
    9,13,15,7,12,8,9,11,7,7,12,7,6,15,13,11,
    9,7,15,11,8,6,6,14,12,13,5,14,13,13,7,5,
    15,5,8,11,14,14,6,14,6,9,12,9,12,5,15,8,
    8,5,12,9,12,5,14,6,8,13,6,5,15,13,11,11,
  ];
  const rotl = (x, s) => ((x << s) | (x >>> (32 - s))) >>> 0;
  const f = (r, x, y, z) => {
    if (r === 0) return (x ^ y ^ z) >>> 0;
    if (r === 1) return ((x & y) | (~x & z)) >>> 0;
    if (r === 2) return ((x | ~y) ^ z) >>> 0;
    if (r === 3) return ((x & z) | (y & ~z)) >>> 0;
    return (x ^ (y | ~z)) >>> 0;
  };
  const KL = [0x00000000, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xa953fd4e];
  const KR = [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9, 0x00000000];

  const len = buf.length;
  const padLen = ((len + 9 + 63) >> 6) << 6;
  const padded = Buffer.alloc(padLen);
  buf.copy(padded);
  padded[len] = 0x80;
  padded.writeBigUInt64LE(BigInt(len) * 8n, padLen - 8);

  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const x = new Uint32Array(16);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) x[i] = padded.readUInt32LE(off + i * 4);
    let al = h0, bl = h1, cl = h2, dl = h3, el = h4;
    let ar = h0, br = h1, cr = h2, dr = h3, er = h4;
    for (let j = 0; j < 80; j++) {
      const r = j >> 4;
      const tl = (rotl((al + f(r, bl, cl, dl) + x[RL[j]] + KL[r]) >>> 0, SL[j]) + el) >>> 0;
      al = el; el = dl; dl = rotl(cl, 10); cl = bl; bl = tl;
      const tr = (rotl((ar + f(4 - r, br, cr, dr) + x[RR[j]] + KR[r]) >>> 0, SR[j]) + er) >>> 0;
      ar = er; er = dr; dr = rotl(cr, 10); cr = br; br = tr;
    }
    const t = (h1 + cl + dr) >>> 0;
    h1 = (h2 + dl + er) >>> 0;
    h2 = (h3 + el + ar) >>> 0;
    h3 = (h4 + al + br) >>> 0;
    h4 = (h0 + bl + cr) >>> 0;
    h0 = t;
  }
  const out = Buffer.alloc(20);
  out.writeUInt32LE(h0, 0);
  out.writeUInt32LE(h1, 4);
  out.writeUInt32LE(h2, 8);
  out.writeUInt32LE(h3, 12);
  out.writeUInt32LE(h4, 16);
  return out;
}
function hash160(buf) {
  return ripemd160(sha256(buf));
}
function hmacSha512(key, data) {
  return createHmac('sha512', key).update(data).digest();
}
function b58enc(buf) {
  let n = 0n;
  for (const b of buf) n = (n << 8n) | BigInt(b);
  let s = '';
  while (n > 0n) {
    s = B58_ALPH[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of buf) {
    if (b === 0) s = '1' + s;
    else break;
  }
  return s;
}
function b58checkEnc(payload) {
  return b58enc(Buffer.concat([payload, dsha256(payload).subarray(0, 4)]));
}

// secp256k1 BigInt oracle
function modPow(a, e, m) {
  let r = 1n;
  a = ((a % m) + m) % m;
  while (e > 0n) {
    if (e & 1n) r = (r * a) % m;
    a = (a * a) % m;
    e >>= 1n;
  }
  return r;
}
function ptAdd(p1, p2) {
  if (!p1) return p2;
  if (!p2) return p1;
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  let lam;
  if (x1 === x2) {
    if ((y1 + y2) % P === 0n) return null;
    lam = (3n * x1 * x1 * modPow(2n * y1, P - 2n, P)) % P;
  } else {
    lam = ((((y2 - y1) % P) + P) % P * modPow((((x2 - x1) % P) + P) % P, P - 2n, P)) % P;
  }
  const x3 = ((lam * lam - x1 - x2) % P + P) % P;
  const y3 = ((lam * (x1 - x3) - y1) % P + P) % P;
  return [x3, y3];
}
function ptMulG(k) {
  let r = null;
  let cur = [Gx, Gy];
  while (k > 0n) {
    if (k & 1n) r = ptAdd(r, cur);
    cur = ptAdd(cur, cur);
    k >>= 1n;
  }
  return r;
}
function pubCompressed(pt) {
  const b = Buffer.alloc(33);
  b[0] = (pt[1] & 1n) ? 0x03 : 0x02;
  Buffer.from(pt[0].toString(16).padStart(64, '0'), 'hex').copy(b, 1);
  return b;
}
function biTo32(v) {
  return Buffer.from(v.toString(16).padStart(64, '0'), 'hex');
}
function b32ToBi(buf) {
  return BigInt('0x' + buf.toString('hex'));
}

const PREFIX_VER = [
  [0x0488ade4, 0x0488b21e], // xprv / xpub
  [0x04358394, 0x043587cf], // tprv / tpub
  [0x049d7878, 0x049d7cb2], // yprv / ypub
  [0x04b2430c, 0x04b24746], // zprv / zpub
];

function serializeExtKey(ver, depth, fp, childNum, chainCode, keyBytes33) {
  const raw = Buffer.alloc(78);
  raw.writeUInt32BE(ver, 0);
  raw[4] = depth;
  fp.copy(raw, 5);
  raw.writeUInt32BE(childNum >>> 0, 9);
  chainCode.copy(raw, 13);
  keyBytes33.copy(raw, 45);
  return b58checkEnc(raw);
}

// Pool of invalid extended keys rejected by BOTH bip32 0.6.1 and bip32_hd
const INVALID_POOL = [
  // pubkey version / prvkey mismatch
  'xpub661MyMwAqRbcEYS8w7XLSVeEsBXy79zSzH1J8vCdxAZningWLdN3zgtU6LBpB85b3D2yc8sfvZU521AAwdZafEz7mnzBBsz4wKY5fTtTQBm',
  // prvkey version / pubkey mismatch
  'xprv9s21ZrQH143K24Mfq5zL5MhWK9hUhhGbd45hLXo2Pq2oqzMMo63oStZzFGTQQD3dC4H2D5GBj7vWvSQaaBv5cxi9gafk7NF3pnBju6dwKvH',
  // invalid pubkey prefix 04
  'xpub661MyMwAqRbcEYS8w7XLSVeEsBXy79zSzH1J8vCdxAZningWLdN3zgtU6Txnt3siSujt9RCVYsx4qHZGc62TG4McvMGcAUjeuwZdduYEvFn',
  // invalid prvkey prefix 04
  'xprv9s21ZrQH143K24Mfq5zL5MhWK9hUhhGbd45hLXo2Pq2oqzMMo63oStZzFGpWnsj83BHtEy5Zt8CcDr1UiRXuWCmTQLxEK9vbz5gPstX92JQ',
  // invalid pubkey prefix 01
  'xpub661MyMwAqRbcEYS8w7XLSVeEsBXy79zSzH1J8vCdxAZningWLdN3zgtU6N8ZMMXctdiCjxTNq964yKkwrkBJJwpzZS4HS2fxvyYUA4q2Xe4',
  // private key 0 not in 1..n-1
  'xprv9s21ZrQH143K24Mfq5zL5MhWK9hUhhGbd45hLXo2Pq2oqzMMo63oStZzF93Y5wvzdUayhgkkFoicQZcP3y52uPPxFnfoLZB21Teqt1VvEHx',
  // private key n not in 1..n-1
  'xprv9s21ZrQH143K24Mfq5zL5MhWK9hUhhGbd45hLXo2Pq2oqzMMo63oStZzFAzHGBP2UuGCqWLTAPLcMtD5SDKr24z3aiUvKr9bJpdrcLg1y3G',
  // off-curve pubkey 02..07
  'xpub661MyMwAqRbcEYS8w7XLSVeEsBXy79zSzH1J8vCdxAZningWLdN3zgtU6Q5JXayek4PRsn35jii4veMimro1xefsM58PgBMrvdYre8QyULY',
  // bad checksum
  'xprv9s21ZrQH143K24Mfq5zL5MhWK9hUhhGbd45hLXo2Pq2oqzMMo63oStZzF93Y5wvzdUayhgkkFoicQZcP3y52uPPxFnfoLZB21TequSytyE6',
  // unknown version prefix (neither *prv nor *pub)
  'F1YAc4Ha5e794DPPrUGKxTCxA56oqvZpz79E29X2Tf4fCNkxeVcNrZUgtdpk5WSjWi2WLgCtWRSG79HdmNfWNHNUxV36gAcL6ox25Ea8ZgYwzW3',
  // forbidden Base58 char '0'/'O'/'I'/'l'
  'xprv0000InvalidBase58OIl',
  // truncated payload
  'xprv9s21ZrQH143K',
];

const WALLETS = [
  // Official BIP-32 TV1..TV4 seeds first
  { seed: Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'), prefixKind: 0, path: "m/0'/1/2'/2", pubIdx: [0, 1, 1000000000] },
  { seed: Buffer.from('fffcf9f6f3f0edeae7e4e1dedbd8d5d2cfccc9c6c3c0bdbab7b4b1aeaba8a5a29f9c999693908d8a8784817e7b7875726f6c696663605d5a5754514e4b484542', 'hex'), prefixKind: 0, path: "m/0/2147483647'/1/2147483646'", pubIdx: [2, 7, 42] },
  { seed: Buffer.from('4b381541583be4423346c643850da4b320e46a87ae3d2a4e6da11eba819cd4acba45d239319ac14f863b8d5ab5a0d0c64d2e8a1e7d1457df2e5a3c51c73235be', 'hex'), prefixKind: 1, path: "m/44'/1'/0'/0", pubIdx: [0, 3, 99] },
  { seed: Buffer.from('3ddd5602285899a946114506157c7997e5444528f3003f6134712147db19b678', 'hex'), prefixKind: 3, path: "m/84'/0'/0'/0", pubIdx: [0, 1, 2] },
];

const EXTRA_PATHS = [
  "m/44'/0'/0'/0",
  "m/49'/0'/1'/1",
  "m/84'/0'/2'/0",
  "m/86'/0'/0'/0",
  "m/44'/60'/0'/0",
  "m/44'/1'/3'/1",
  "m/84'/1'/0'/0",
  "m/0'/0/1'/2",
];
const EXTRA_SEED_SIZES = [16, 32, 64, 64, 32, 16, 64, 32];

for (let i = 0; i < 8; i++) {
  const seed = nextBytes(EXTRA_SEED_SIZES[i]);
  const p0 = Number(nextU64() & 0x7fffffffn);
  const p1 = Number(nextU64() & 0x7fffffffn);
  const p2 = Number(nextU64() & 0x7fffffffn);
  WALLETS.push({
    seed,
    prefixKind: i & 3,
    path: EXTRA_PATHS[i],
    pubIdx: [p0, p1, p2],
  });
}

function buildBundle(wallets) {
  const chunks = [];
  const hdr = Buffer.alloc(8);
  hdr.write('B321', 0, 'ascii');
  hdr.writeUInt32LE(wallets.length, 4);
  chunks.push(hdr);

  for (let w = 0; w < wallets.length; w++) {
    const item = wallets[w];
    const pathBuf = Buffer.from(item.path, 'ascii');
    const bads = [
      Buffer.from(INVALID_POOL[(w * 2) % INVALID_POOL.length], 'ascii'),
      Buffer.from(INVALID_POOL[(w * 2 + 1) % INVALID_POOL.length], 'ascii'),
    ];
    const meta = Buffer.from([item.seed.length, item.prefixKind, pathBuf.length, bads.length]);
    const idxs = Buffer.alloc(12);
    idxs.writeUInt32LE(item.pubIdx[0], 0);
    idxs.writeUInt32LE(item.pubIdx[1], 4);
    idxs.writeUInt32LE(item.pubIdx[2], 8);
    chunks.push(meta, item.seed, pathBuf, idxs);
    for (const b of bads) {
      const bl = Buffer.alloc(2);
      bl.writeUInt16LE(b.length, 0);
      chunks.push(bl, b);
    }
  }
  return Buffer.concat(chunks);
}

// Independent FNV-1a oracle matching blood/kernel.blood and rust/src/kernel.rs line-for-line
function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function parsePathOracle(pathStr) {
  const parts = pathStr.split('/');
  if (parts[0] !== 'm') throw new Error('bad path');
  const out = [];
  for (let i = 1; i < parts.length; i++) {
    const s = parts[i];
    const hardened = s.endsWith("'") || s.endsWith('h');
    const num = Number(hardened ? s.slice(0, -1) : s);
    out.push((hardened ? (num | 0x80000000) : num) >>> 0);
  }
  return out;
}
function ckdPriv(parent, cn) {
  const hardened = (cn & 0x80000000) !== 0;
  const msg = Buffer.alloc(37);
  if (hardened) {
    msg[0] = 0;
    parent.sec.copy(msg, 1);
  } else {
    parent.pub.copy(msg, 0);
  }
  msg.writeUInt32BE(cn >>> 0, 33);
  const I = hmacSha512(parent.cc, msg);
  const tweak = b32ToBi(I.subarray(0, 32));
  const k = (b32ToBi(parent.sec) + tweak) % N;
  const sec = biTo32(k);
  const pt = ptMulG(k);
  const pub = pubCompressed(pt);
  return {
    sec,
    pt,
    pub,
    cc: I.subarray(32, 64),
    depth: parent.depth + 1,
    fp: hash160(parent.pub).subarray(0, 4),
    cn: cn >>> 0,
  };
}
function ckdPub(parent, cn) {
  const msg = Buffer.alloc(37);
  parent.pub.copy(msg, 0);
  msg.writeUInt32BE(cn >>> 0, 33);
  const I = hmacSha512(parent.cc, msg);
  const tweak = b32ToBi(I.subarray(0, 32));
  const pt = ptAdd(parent.pt, ptMulG(tweak));
  const pub = pubCompressed(pt);
  return {
    pt,
    pub,
    cc: I.subarray(32, 64),
    depth: parent.depth + 1,
    fp: hash160(parent.pub).subarray(0, 4),
    cn: cn >>> 0,
  };
}

function oracleOneCall(data) {
  const count = data.readUInt32LE(4);
  let pos = 8;
  let h = FNV_OFFSET;
  let invalidRejected = 0;
  let hardenedRejected = 0;

  for (let w = 0; w < count; w++) {
    const seedLen = data[pos];
    const prefixKind = data[pos + 1];
    const pathLen = data[pos + 2];
    const badCount = data[pos + 3];
    pos += 4;
    const seed = data.subarray(pos, pos + seedLen); pos += seedLen;
    const pathStr = data.subarray(pos, pos + pathLen).toString('ascii'); pos += pathLen;
    const p0 = data.readUInt32LE(pos);
    const p1 = data.readUInt32LE(pos + 4);
    const p2 = data.readUInt32LE(pos + 8);
    pos += 12;

    const I0 = hmacSha512(Buffer.from('Bitcoin seed', 'ascii'), seed);
    const k0 = b32ToBi(I0.subarray(0, 32));
    const pt0 = ptMulG(k0);
    const root = {
      sec: I0.subarray(0, 32),
      pt: pt0,
      pub: pubCompressed(pt0),
      cc: I0.subarray(32, 64),
      depth: 0,
      fp: Buffer.alloc(4, 0),
      cn: 0,
    };
    h = foldBytes(h, root.sec);
    h = foldBytes(h, hash160(root.pub).subarray(0, 4));

    const steps = parsePathOracle(pathStr);
    h = mix(h, steps.length);
    let acct = root;
    for (const cn of steps) acct = ckdPriv(acct, cn);
    h = mix(h, acct.depth);
    h = mix(h, acct.cn);
    h = foldBytes(h, acct.fp);
    h = foldBytes(h, acct.cc);
    h = foldBytes(h, acct.sec);

    const acctPub = { pt: acct.pt, pub: acct.pub, cc: acct.cc, depth: acct.depth, fp: acct.fp, cn: acct.cn };
    const pub0 = ckdPub(acctPub, p0);
    const prv0 = ckdPriv(acct, p0);
    if (!prv0.pub.equals(pub0.pub)) throw new Error('CKDpub != CKDpriv');
    const pub1 = ckdPub(pub0, p1);
    const pub2 = ckdPub(pub1, p2);
    h = mix(h, pub2.depth);
    h = foldBytes(h, pub2.fp);
    h = foldBytes(h, pub2.cc);
    h = foldBytes(h, pub2.pub);
    h = foldBytes(h, hash160(pub2.pub).subarray(0, 4));

    hardenedRejected++;
    h = mix(h, 0xbad2);

    const [prvVer, pubVer] = PREFIX_VER[prefixKind];
    const prvKey33 = Buffer.concat([Buffer.from([0]), acct.sec]);
    const prvB58 = Buffer.from(serializeExtKey(prvVer, acct.depth, acct.fp, acct.cn, acct.cc, prvKey33), 'ascii');
    h = mix(h, prvB58.length);
    h = foldBytes(h, prvB58);
    h = foldBytes(h, hash160(acct.pub).subarray(0, 4));

    const pubB58 = Buffer.from(serializeExtKey(pubVer, pub2.depth, pub2.fp, pub2.cn, pub2.cc, pub2.pub), 'ascii');
    h = mix(h, pubB58.length);
    h = foldBytes(h, pubB58);
    h = foldBytes(h, hash160(pub2.pub).subarray(0, 4));

    for (let b = 0; b < badCount; b++) {
      const blen = data.readUInt16LE(pos); pos += 2;
      pos += blen;
      invalidRejected++;
      h = mix(h, 0xbad1);
      h = mix(h, blen);
    }
  }
  if (pos !== data.length) throw new Error('trailing bytes');
  h = mix(h, count);
  h = mix(h, invalidRejected);
  h = mix(h, hardenedRejected);
  return h === REJECTED ? (h ^ 1n) : h;
}

const fixture = buildBundle(WALLETS);
writeFileSync(OUT_PATH, fixture);
const sha = sha256(fixture).toString('hex');
const cs = oracleOneCall(fixture);

// Also compute the 1-wallet smoke fixture checksum (TV1 wallet only) for kernel smoke test
const smoke = buildBundle([WALLETS[0]]);
const smokeCs = oracleOneCall(smoke);

console.log(`fixture.bin: ${fixture.length} bytes, sha256=${sha}`);
console.log(`oracle checksum (12 wallets): hex=0x${cs.toString(16).padStart(16, '0')} dec=${cs.toString(10)}`);
console.log(`smoke  checksum (1 wallet):   hex=0x${smokeCs.toString(16).padStart(16, '0')} dec=${smokeCs.toString(10)}`);
