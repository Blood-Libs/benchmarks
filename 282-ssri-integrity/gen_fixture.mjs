#!/usr/bin/env node
// Deterministic generator for 282-ssri-integrity benchmark fixture ("SRI1")
// + independent Node.js crypto parity oracle matching `ssri 9.2.0`.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const P1_TOTAL = 2_000;
const P1_VALID = 1_700;
const P1_INVALID = 300;

const P2_TOTAL = 120;
const P2_VALID = 96; // 80% valid, 20% tampered

// Mulberry32 deterministic PRNG (no Math.random, no clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function randRange(rng, max) {
  return rng() % max;
}

function randBytes(rng, len) {
  const out = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    out[i] = rng() & 0xff;
  }
  return out;
}

function shuffle(rng, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randRange(rng, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
}

// ---------------------------------------------------------------------------
// Digest & SRI Helpers
// ---------------------------------------------------------------------------

const ALG_RANK = new Map([
  ['sha512', 0],
  ['sha384', 1],
  ['sha256', 2],
  ['sha1', 3],
  ['xxh3', 4],
]);

const ALG_CODE = new Map([
  ['sha512', 512n],
  ['sha384', 384n],
  ['sha256', 256n],
  ['sha1', 1n],
  ['xxh3', 3n],
]);

function shaB64(alg, data) {
  return createHash(alg).update(data).digest('base64');
}

function makeHashToken(alg, rawBytes, opt = '') {
  return `${alg}-${rawBytes.toString('base64')}${opt}`;
}

function randomDigestBytes(rng, alg) {
  const size = alg === 'sha512' ? 64
    : alg === 'sha384' ? 48
    : alg === 'sha256' ? 32
    : alg === 'sha1' ? 20
    : 16;
  return randBytes(rng, size);
}

// ---------------------------------------------------------------------------
// Independent Oracle matching `ssri 9.2.0` (`src/hash.rs` + `src/integrity.rs`)
// ---------------------------------------------------------------------------

function oracleParseIntegrity(str) {
  const tokens = str.trim().length === 0 ? [] : str.trim().split(/\s+/);
  if (tokens.length === 0) return null;
  const hashes = [];
  for (const tok of tokens) {
    const firstDash = tok.indexOf('-');
    if (firstDash === -1) return null;
    const alg = tok.slice(0, firstDash);
    if (!ALG_RANK.has(alg)) return null;
    const rest = tok.slice(firstDash + 1);
    const secondDash = rest.indexOf('-');
    const digest = secondDash === -1 ? rest : rest.slice(0, secondDash);
    hashes.push({ alg, digest });
  }
  // Stable sort by algorithm strength (JS Array.prototype.sort is guaranteed stable since ES2019).
  hashes.sort((a, b) => ALG_RANK.get(a.alg) - ALG_RANK.get(b.alg));
  return hashes;
}

function oracleToHex(hashes) {
  const first = hashes[0];
  const raw = Buffer.from(first.digest, 'base64');
  return [first.alg, raw.toString('hex')];
}

function oracleFormat(hashes) {
  return hashes.map((h) => `${h.alg}-${h.digest}`).join(' ');
}

function oracleCheck(hashes, payload) {
  const strongest = hashes[0].alg;
  const expected = shaB64(strongest, payload);
  for (const h of hashes) {
    if (h.alg !== strongest) break;
    if (h.digest === expected) return strongest;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Build Phase 1 (2,000 SRI Strings: 1,700 valid + 300 invalid)
// ---------------------------------------------------------------------------

const rng = mulberry32(0x2825_5249);

const CT_OPTS = [
  '?ct=application/javascript',
  '?ct=text/javascript',
  '?ct=text/css',
  '?ct=application/wasm',
  '?foo=bar',
];

const WS_SEPS = [' ', '  ', '\t', ' \t ', '\n'];
const WS_PADS = ['', ' ', '  ', '\t', ' \n'];

const p1Records = [];

// Curated realistic Phase 1 valid strings (npm lockfile, W3C SRI <script>, multi-hash + ?ct=...)
const curatedValid = [
  'sha256-uU0nuZNNPgilLlLX2n2r+sSE7+N6U4DukIj3rOLvzek=',
  'sha512-MJ7MSJwS1utMxA9QyQLytNDtd+5RGnx6m808qG1M2G+YndNbxf9JlnDaNCVbRbDP2DDoH2Bdz33FVC6TrpzXbw==',
  'sha384-H8BRh8j48O9oYatfu5AZzq6A9RINhZO5H16dQZngK7T62em8MUt1FLm52t+eX6xO',
  '  sha256-qznLcsROx4GACP2dm0UCKCzCG+HiZ1guq6ZZDob/Tng=?ct=application/javascript sha384-H8BRh8j48O9oYatfu5AZzq6A9RINhZO5H16dQZngK7T62em8MUt1FLm52t+eX6xO  ',
  'sha1-Kq5sNclPz7QV2+lfQIuc6R7oRu0= sha256-uU0nuZNNPgilLlLX2n2r+sSE7+N6U4DukIj3rOLvzek= sha512-MJ7MSJwS1utMxA9QyQLytNDtd+5RGnx6m808qG1M2G+YndNbxf9JlnDaNCVbRbDP2DDoH2Bdz33FVC6TrpzXbw==',
  'sha256-LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ= sha256-uU0nuZNNPgilLlLX2n2r+sSE7+N6U4DukIj3rOLvzek=?foo=bar',
  'xxh3-maoG0wFHmNhgAcMkRo1Jfw==',
  '\tsha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=  sha512-z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg==\n',
];

for (const s of curatedValid) {
  p1Records.push(s);
}

while (p1Records.length < P1_VALID) {
  const kind = randRange(rng, 100);
  const sep = randRange(rng, 5) === 0 ? WS_SEPS[randRange(rng, WS_SEPS.length)] : ' ';
  const padL = randRange(rng, 5) === 0 ? WS_PADS[randRange(rng, WS_PADS.length)] : '';
  const padR = randRange(rng, 5) === 0 ? WS_PADS[randRange(rng, WS_PADS.length)] : '';
  const opt = randRange(rng, 2) === 0 ? CT_OPTS[randRange(rng, CT_OPTS.length)] : '';

  let s;
  if (kind < 30) {
    // npm lockfile single sha512
    s = makeHashToken('sha512', randomDigestBytes(rng, 'sha512'));
  } else if (kind < 55) {
    // <script integrity="sha384-...">
    s = makeHashToken('sha384', randomDigestBytes(rng, 'sha384'));
  } else if (kind < 76) {
    // single sha256
    s = makeHashToken('sha256', randomDigestBytes(rng, 'sha256'));
  } else if (kind < 86) {
    // unsorted sha256(?opt) + sha512 (strongest hash has clean base64)
    const t256 = makeHashToken('sha256', randomDigestBytes(rng, 'sha256'), opt);
    const t512 = makeHashToken('sha512', randomDigestBytes(rng, 'sha512'));
    s = randRange(rng, 2) === 0 ? `${t256}${sep}${t512}` : `${t512}${sep}${t256}`;
  } else if (kind < 94) {
    // unsorted sha256(?opt) + sha384
    const t256 = makeHashToken('sha256', randomDigestBytes(rng, 'sha256'), opt);
    const t384 = makeHashToken('sha384', randomDigestBytes(rng, 'sha384'));
    s = randRange(rng, 2) === 0 ? `${t256}${sep}${t384}` : `${t384}${sep}${t256}`;
  } else if (kind < 98) {
    // triple hash sha256 + sha384 + sha512
    const t256 = makeHashToken('sha256', randomDigestBytes(rng, 'sha256'), opt);
    const t384 = makeHashToken('sha384', randomDigestBytes(rng, 'sha384'));
    const t512 = makeHashToken('sha512', randomDigestBytes(rng, 'sha512'));
    s = `${t256}${sep}${t384}${sep}${t512}`;
  } else {
    // sha1 + sha256 or xxh3 + sha256
    const weak = randRange(rng, 2) === 0 ? 'sha1' : 'xxh3';
    const tw = makeHashToken(weak, randomDigestBytes(rng, weak), opt);
    const t256 = makeHashToken('sha256', randomDigestBytes(rng, 'sha256'));
    s = `${tw}${sep}${t256}`;
  }
  p1Records.push(`${padL}${s}${padR}`);
}

const curatedInvalid = [
  '',
  '   ',
  '\t\r\n',
  'sha256',
  'sha512',
  'md5-1B2M2Y8AsgTpgAmY7PhCfg==',
  'sha7-deadbeef==',
  'SHA256-uU0nuZNNPgilLlLX2n2r+sSE7+N6U4DukIj3rOLvzek=',
  'SHA512-MJ7MSJwS1utMxA9QyQLytNDtd+5RGnx6m808qG1M2G+YndNbxf9JlnDaNCVbRbDP2DDoH2Bdz33FVC6TrpzXbw==',
  'blake3-uU0nuZNNPgilLlLX2n2r+sSE7+N6U4DukIj3rOLvzek=',
  '-deadbeef',
  'not-a-hash',
  'sha256-uU0nuZNNPgilLlLX2n2r+sSE7+N6U4DukIj3rOLvzek= md5-deadbeef',
];

for (const s of curatedInvalid) {
  p1Records.push(s);
}

const BAD_ALGS = ['md5', 'sha224', 'sha7', 'SHA256', 'SHA384', 'SHA512', 'blake2b', 'blake3', 'crc32', 'xxh64'];
while (p1Records.length < P1_TOTAL) {
  const kind = randRange(rng, 5);
  if (kind === 0) {
    const ba = BAD_ALGS[randRange(rng, BAD_ALGS.length)];
    p1Records.push(`${ba}-${randBytes(rng, 16).toString('base64')}`);
  } else if (kind === 1) {
    p1Records.push(`sha256${randBytes(rng, 12).toString('hex')}`);
  } else if (kind === 2) {
    const good = makeHashToken('sha256', randomDigestBytes(rng, 'sha256'));
    const ba = BAD_ALGS[randRange(rng, BAD_ALGS.length)];
    p1Records.push(`${good} ${ba}-deadbeef`);
  } else if (kind === 3) {
    p1Records.push(WS_PADS[randRange(rng, WS_PADS.length)]);
  } else {
    p1Records.push(`invalid_token_${randRange(rng, 9999)}`);
  }
}

shuffle(rng, p1Records);

// Verify exact P1_VALID count via oracle
let verifiedP1Valid = 0;
for (const rec of p1Records) {
  if (oracleParseIntegrity(rec) !== null) verifiedP1Valid++;
}
if (verifiedP1Valid !== P1_VALID) {
  throw new Error(`Expected ${P1_VALID} valid P1 records, got ${verifiedP1Valid}`);
}

// ---------------------------------------------------------------------------
// Build Phase 2 (120 Real Payloads: 256 B .. 4,096 B, 96 valid / 24 tampered)
// ---------------------------------------------------------------------------

function makePayload(rng, len, idx) {
  const buf = Buffer.allocUnsafe(len);
  const header = `/* bundle-${idx} v1.${idx % 10}.${idx % 7} */\nexport const id = ${idx};\n`;
  const hbuf = Buffer.from(header, 'utf8');
  let pos = 0;
  while (pos < len && pos < hbuf.length) {
    buf[pos] = hbuf[pos];
    pos++;
  }
  // Fill remainder with deterministic printable ASCII / JSON-like JS body
  const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-+=:;,.{}[]()/\n';
  while (pos < len) {
    buf[pos] = charset.charCodeAt(rng() % charset.length);
    pos++;
  }
  return buf;
}

// Realistic payload sizes from 256 B to 4,096 B targeting total fixture ~230-250 KiB
const p2Sizes = [];
// Curated boundary sizes
const curatedSizes = [256, 256, 320, 384, 512, 512, 640, 768, 1024, 1536, 2048, 3072, 4096, 4096];
for (const sz of curatedSizes) p2Sizes.push(sz);
while (p2Sizes.length < P2_TOTAL) {
  const bucket = randRange(rng, 100);
  if (bucket < 78) {
    p2Sizes.push(256 + randRange(rng, 160)); // 256..415 B
  } else if (bucket < 93) {
    p2Sizes.push(416 + randRange(rng, 384)); // 416..799 B
  } else {
    p2Sizes.push(800 + randRange(rng, 1400)); // 800..2199 B
  }
}

const p2Records = [];
for (let i = 0; i < P2_TOTAL; i++) {
  const payload = makePayload(rng, p2Sizes[i], i);
  const valid = i < P2_VALID;
  const variant = i % 4;
  const d256 = shaB64('sha256', payload);
  const d384 = shaB64('sha384', payload);
  const d512 = shaB64('sha512', payload);

  let sri;
  let storedPayload = payload;
  if (valid) {
    if (variant === 0) {
      // sha256 + sha512 (unsorted)
      sri = `sha256-${d256} sha512-${d512}`;
    } else if (variant === 1) {
      // sha256 + sha384 (unsorted)
      sri = `sha256-${d256} sha384-${d384}`;
    } else if (variant === 2) {
      // sha384 + sha512 + bogus weaker sha256 (tests strongest-only match)
      sri = `sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= sha384-${d384} sha512-${d512}`;
    } else {
      // single sha256 or multi sha256 where second matches
      sri = i % 8 === 3
        ? `sha256-deadbeef sha256-${d256}`
        : `sha256-${d256}`;
    }
  } else {
    // 24 tampered cases: half tamper payload byte, half tamper strongest digest while leaving weaker sha256 valid
    if (i % 2 === 0) {
      sri = variant === 0
        ? `sha256-${d256} sha512-${d512}`
        : variant === 1
        ? `sha256-${d256} sha384-${d384}`
        : `sha512-${d512}`;
      storedPayload = Buffer.from(payload);
      const flipAt = randRange(rng, storedPayload.length);
      storedPayload[flipAt] ^= 0x01;
    } else {
      // Valid sha256, corrupted strongest sha512/sha384 -> MUST fail per W3C SRI §3.3.5
      const bad512 = (d512[0] === 'A' ? 'B' : 'A') + d512.slice(1);
      const bad384 = (d384[0] === 'A' ? 'B' : 'A') + d384.slice(1);
      sri = variant % 2 === 0
        ? `sha256-${d256} sha512-${bad512}`
        : `sha256-${d256} sha384-${bad384}`;
    }
  }
  p2Records.push({ sri, payload: storedPayload });
}

shuffle(rng, p2Records);

// ---------------------------------------------------------------------------
// Serialize Binary Bundle ("SRI1")
// ---------------------------------------------------------------------------

const chunks = [];
const hdr = Buffer.alloc(24);
hdr.write('SRI1', 0, 'ascii');
hdr.writeUInt32LE(P1_TOTAL, 4);
hdr.writeUInt32LE(P1_VALID, 8);
hdr.writeUInt32LE(P2_TOTAL, 12);
hdr.writeUInt32LE(P2_VALID, 16);
hdr.writeUInt32LE(0, 20);
chunks.push(hdr);

for (const s of p1Records) {
  const b = Buffer.from(s, 'utf8');
  if (b.length > 512) throw new Error(`P1 record too long: ${b.length}`);
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16LE(b.length, 0);
  chunks.push(lenBuf, b);
}

for (const rec of p2Records) {
  const sb = Buffer.from(rec.sri, 'utf8');
  if (sb.length > 512) throw new Error(`P2 SRI too long: ${sb.length}`);
  const meta = Buffer.alloc(4);
  meta.writeUInt16LE(sb.length, 0);
  meta.writeUInt16LE(rec.payload.length, 2);
  chunks.push(meta, sb, rec.payload);
}

const bundle = Buffer.concat(chunks);
writeFileSync(OUT_PATH, bundle);

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Parity Checksum Computation
// ---------------------------------------------------------------------------

const U64_MASK = (1n << 64n) - 1n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & U64_MASK;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & U64_MASK;
  }
  return h;
}

let h = FNV_OFFSET;
let p1Ok = 0n;
let p1Err = 0n;

for (const s of p1Records) {
  const parsed = oracleParseIntegrity(s);
  if (parsed !== null) {
    p1Ok += 1n;
    const alg = parsed[0].alg;
    const [hexAlg, hexStr] = oracleToHex(parsed);
    const canon = oracleFormat(parsed);
    const hexBytes = Buffer.from(hexStr, 'utf8');
    const canonBytes = Buffer.from(canon, 'utf8');

    h = mix(h, 1n);
    h = mix(h, ALG_CODE.get(alg));
    h = mix(h, ALG_CODE.get(hexAlg));
    h = foldBytes(mix(h, BigInt(hexBytes.length)), hexBytes);
    h = foldBytes(mix(h, BigInt(canonBytes.length)), canonBytes);
  } else {
    p1Err += 1n;
    h = mix(h, 0n);
  }
}

let p2Ok = 0n;
let p2Fail = 0n;

for (const rec of p2Records) {
  const parsed = oracleParseIntegrity(rec.sri);
  if (parsed === null) throw new Error('Invalid P2 SRI in fixture');
  const matched = oracleCheck(parsed, rec.payload);
  if (matched !== null) {
    p2Ok += 1n;
    h = mix(h, 1n);
    h = mix(h, ALG_CODE.get(matched));
  } else {
    p2Fail += 1n;
    h = mix(h, 0n);
  }
  const gen = `sha512-${shaB64('sha512', rec.payload)} sha256-${shaB64('sha256', rec.payload)}`;
  const genBytes = Buffer.from(gen, 'utf8');
  h = foldBytes(mix(h, BigInt(genBytes.length)), genBytes);
}

if (Number(p1Ok) !== P1_VALID || Number(p2Ok) !== P2_VALID) {
  throw new Error(`Count mismatch: p1Ok=${p1Ok}, p2Ok=${p2Ok}`);
}

h = mix(h, p1Ok);
h = mix(h, p1Err);
h = mix(h, p2Ok);
h = mix(h, p2Fail);
if (h === REJECTED) h = h ^ 1n;

const sha256 = createHash('sha256').update(bundle).digest('hex');
console.log(`Generated ${OUT_PATH}`);
console.log(`  size:     ${bundle.length} bytes (${(bundle.length / 1024).toFixed(2)} KiB)`);
console.log(`  sha256:   ${sha256}`);
console.log(`  phase1:   ${p1Ok} ok / ${p1Err} err (${P1_TOTAL} total)`);
console.log(`  phase2:   ${p2Ok} ok / ${p2Fail} fail (${P2_TOTAL} total)`);
console.log(`  checksum: 0x${h.toString(16).padStart(16, '0')} (${h.toString(10)})`);
