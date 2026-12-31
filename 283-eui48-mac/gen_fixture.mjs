#!/usr/bin/env node
// Deterministic generator for 283-eui48-mac benchmark fixture ("MAC1")
// + dual independent JS oracles verifying 100% parity between upstream
// `eui48 1.1.0` regex parsing and strict IEEE/Cisco/bare/0x parsing.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_COUNT = 800;
const VALID_TARGET = 600;
const INVALID_TARGET = 200;

// Mulberry32 deterministic PRNG (fixed seed; no Math.random, no clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// ---------------------------------------------------------------------------
// Oracle 1: Literal `eui48 1.1.0` (`src/lib.rs` `MacAddress::parse_str`)
// ---------------------------------------------------------------------------
function oracleEui48v110(s) {
  const byteLen = Buffer.byteLength(s, 'utf8');
  if (byteLen < 11 || byteLen > 17) return null;
  const re = /(?:0x)?([0-9a-fA-F]{1,2})[:.-]?/g;
  const out = new Uint8Array(6);
  let i = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (i < 6) {
      out[i] = parseInt(m[1], 16);
    }
    i++;
  }
  if (i !== 6) return null;
  return out;
}

// ---------------------------------------------------------------------------
// Oracle 2: Strict IEEE / Cisco / Bare / 0x Parser (`eui48_mac.parse_bytes`)
// ---------------------------------------------------------------------------
function hexVal(c) {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
  if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
  return -1;
}

function oracleStrict(s) {
  const b = Buffer.from(s, 'utf8');
  const n = b.length;
  const out = new Uint8Array(6);
  if (n === 17) {
    const sep = b[2];
    if (sep !== 0x3a && sep !== 0x2d) return null;
    if (b[5] !== sep || b[8] !== sep || b[11] !== sep || b[14] !== sep) return null;
    for (let i = 0; i < 6; i++) {
      const hi = hexVal(b[i * 3]);
      const lo = hexVal(b[i * 3 + 1]);
      if (hi < 0 || lo < 0) return null;
      out[i] = (hi << 4) | lo;
    }
    return out;
  }
  if (n === 14) {
    if (b[0] === 0x30 && b[1] === 0x78) {
      for (let i = 0; i < 6; i++) {
        const hi = hexVal(b[2 + i * 2]);
        const lo = hexVal(b[3 + i * 2]);
        if (hi < 0 || lo < 0) return null;
        out[i] = (hi << 4) | lo;
      }
      return out;
    }
    if (b[4] !== 0x2e || b[9] !== 0x2e) return null;
    const pos = [0, 2, 5, 7, 10, 12];
    for (let i = 0; i < 6; i++) {
      const hi = hexVal(b[pos[i]]);
      const lo = hexVal(b[pos[i] + 1]);
      if (hi < 0 || lo < 0) return null;
      out[i] = (hi << 4) | lo;
    }
    return out;
  }
  if (n === 12) {
    for (let i = 0; i < 6; i++) {
      const hi = hexVal(b[i * 2]);
      const lo = hexVal(b[i * 2 + 1]);
      if (hi < 0 || lo < 0) return null;
      out[i] = (hi << 4) | lo;
    }
    return out;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Formatting Helpers (matching `eui48 1.1.0` & `eui48_mac`)
// ---------------------------------------------------------------------------
const HEX_LO = '0123456789abcdef';
const HEX_UP = '0123456789ABCDEF';

function byteHex(b, upper) {
  const lut = upper ? HEX_UP : HEX_LO;
  return lut[(b >> 4) & 0xf] + lut[b & 0xf];
}

function fmtCanonical(m) {
  return `${byteHex(m[0], false)}-${byteHex(m[1], false)}-${byteHex(m[2], false)}-${byteHex(m[3], false)}-${byteHex(m[4], false)}-${byteHex(m[5], false)}`;
}

function fmtHexString(m) {
  return `${byteHex(m[0], false)}:${byteHex(m[1], false)}:${byteHex(m[2], false)}:${byteHex(m[3], false)}:${byteHex(m[4], false)}:${byteHex(m[5], false)}`;
}

function fmtDotNotation(m) {
  return `${byteHex(m[0], false)}${byteHex(m[1], false)}.${byteHex(m[2], false)}${byteHex(m[3], false)}.${byteHex(m[4], false)}${byteHex(m[5], false)}`;
}

function applyCase(str, mode, rng, skipPrefix2) {
  if (mode === 0) return str; // lowercase
  if (mode === 1) {
    return skipPrefix2 ? '0x' + str.slice(2).toUpperCase() : str.toUpperCase();
  }
  // Mixed case
  let out = skipPrefix2 ? '0x' : '';
  const start = skipPrefix2 ? 2 : 0;
  for (let i = start; i < str.length; i++) {
    const ch = str[i];
    out += (rng() & 1) === 1 ? ch.toUpperCase() : ch;
  }
  return out;
}

function formatCandidate(bytes, fmtIdx, caseMode, rng) {
  if (fmtIdx === 0) {
    return applyCase(fmtHexString(bytes), caseMode, rng, false);
  }
  if (fmtIdx === 1) {
    return applyCase(fmtCanonical(bytes), caseMode, rng, false);
  }
  if (fmtIdx === 2) {
    return applyCase(fmtDotNotation(bytes), caseMode, rng, false);
  }
  if (fmtIdx === 3) {
    let bare = '';
    for (let i = 0; i < 6; i++) bare += byteHex(bytes[i], false);
    return applyCase(bare, caseMode, rng, false);
  }
  let hex0x = '0x';
  for (let i = 0; i < 6; i++) hex0x += byteHex(bytes[i], false);
  return applyCase(hex0x, caseMode, rng, true);
}

// ---------------------------------------------------------------------------
// Corpus Generation (9,000 Valid + 3,000 Invalid = 12,000 Records)
// ---------------------------------------------------------------------------
const rng = mulberry32(0x283e4801);

const REAL_OUIS = [
  [0x00, 0x0c, 0x29], // VMware
  [0x00, 0x50, 0x56], // VMware ESX
  [0x02, 0x42, 0xac], // Docker local
  [0x52, 0x54, 0x00], // QEMU/KVM local
  [0xdc, 0xa6, 0x32], // Raspberry Pi
  [0x3c, 0x5a, 0xb4], // Google
  [0xf0, 0x18, 0x98], // Apple
  [0x00, 0x1b, 0x21], // Intel
  [0x01, 0x00, 0x5e], // IPv4 multicast
  [0x33, 0x33, 0x00], // IPv6 multicast
  [0x06, 0x34, 0x56], // Locally administered unicast
  [0xfe, 0x00, 0x5e], // Local unicast high-byte
];

const CURATED_VALID = [
  '00:00:00:00:00:00',
  '00-00-00-00-00-00',
  '0000.0000.0000',
  '000000000000',
  '0x000000000000',
  'ff:ff:ff:ff:ff:ff',
  'FF-FF-FF-FF-FF-FF',
  'ffff.ffff.ffff',
  'FFFFFFFFFFFF',
  '0xFFFFFFFFFFFF',
  '12-34-56-AB-CD-EF',
  '12:34:56:AB:CD:EF',
  '1234.56AB.CDEF',
  '123456ABCDEF',
  '0x123456ABCDEF',
  '01:00:5e:00:00:fb',
  '01-00-5e-7f-ff-ff',
  '33:33:00:00:00:01',
  '33-33-ff-ab-cd-ef',
  '00:0c:29:68:22:3c',
  '02:42:ac:11:00:02',
  'FE:00:5E:AB:CD:EF',
  '11:24:56:AB:CD:EF',
  '06:34:56:AB:CD:EF',
];

const CURATED_INVALID = [
  '',
  '0',
  '12:34:56',
  'aa-bb-cc-dd',
  '1234567890',
  '1234567890ABCD',
  '1234567890ABCDEF',
  '01234567890ABCDEF',
  '0x1234567890ABCDE',
  '0x00:01:02:03:',
  '0x00:01:02:03:04:',
  '::::::::::::::',
  ':::::::::::::::::',
  '0x0x0x0x0x0x0x',
  '123456ABCDEF1',
  '12##45#67#89#AB#C#D',
  '0X123456789abc',
  '12:34-56.78:9a-gg',
  '12:34-56.78:9a-bc:de',
  '12-34:56.78:9a:',
  '12:34:56:78:9a:gg',
  'zz-34-56-78-9a-bc',
  '1234.5678.zzzz',
  '0x1234567890zz',
  '1234567890zz',
  '12:34:56:ff:fe:78:9a:bc',
  'fe80::1034:56ff:feab:cdef',
  'not-a-valid-mac-address-string',
];

const records = [];

// 1. Add curated valid cases
for (const s of CURATED_VALID) {
  records.push(s);
}

// 2. Generate remaining valid MACs up to VALID_TARGET
while (records.length < VALID_TARGET) {
  const bytes = new Uint8Array(6);
  const kind = rng() % 20;
  if (kind === 0) {
    // Nil
    bytes.fill(0);
  } else if (kind === 1) {
    // Broadcast
    bytes.fill(0xff);
  } else if (kind < 10) {
    // Realistic OUI + random NIC
    const oui = REAL_OUIS[rng() % REAL_OUIS.length];
    bytes[0] = oui[0];
    bytes[1] = oui[1];
    bytes[2] = oui[2];
    bytes[3] = rng() & 0xff;
    bytes[4] = rng() & 0xff;
    bytes[5] = rng() & 0xff;
  } else {
    // Full uniform random 48-bit MAC
    for (let i = 0; i < 6; i++) bytes[i] = rng() & 0xff;
  }

  // Format distribution: 25% colon, 25% hyphen, 18% dot, 16% bare, 16% 0x
  const r = rng() % 100;
  let fmtIdx;
  if (r < 25) fmtIdx = 0;
  else if (r < 50) fmtIdx = 1;
  else if (r < 68) fmtIdx = 2;
  else if (r < 84) fmtIdx = 3;
  else fmtIdx = 4;

  // Case distribution: 50% lower, 30% upper, 20% mixed
  const cr = rng() % 10;
  const caseMode = cr < 5 ? 0 : cr < 8 ? 1 : 2;
  records.push(formatCandidate(bytes, fmtIdx, caseMode, rng));
}

// 3. Add curated invalid cases
const invalids = [...CURATED_INVALID];

const BAD_HEX_PAIRS = ['gg', 'zz', 'xy', 'qq', 'mm', '!!', '??', '__'];
const GARBAGE_POOL = [
  'not-a-valid-mac-address-entry-in-arp-table',
  'invalid-ethernet-frame-header-payload-data',
  'ipv4-subnet-gateway=192.168.100.254/24-eth0',
  'ipv6-link-local=fe80::020c:29ff:fe68:223c',
  'hostname=edge-router-datacenter-01.internal',
  'interface=eth0-vlan4095-trunk-port-channel',
  'broadcast-domain-unknown-hardware-endpoint',
  'arp-cache-entry-incomplete-probe-timeout-rx',
];

function randByteHex() {
  return byteHex(rng() & 0xff, (rng() & 1) === 1);
}

while (invalids.length < INVALID_TARGET) {
  const cat = rng() % 7;
  let s;
  if (cat === 0) {
    // Mixed separators + overlong (20 bytes) or 5-octet mixed sep (14-17 bytes)
    const b0 = randByteHex(), b1 = randByteHex(), b2 = randByteHex(),
      b3 = randByteHex(), b4 = randByteHex(), b5 = randByteHex(), b6 = randByteHex();
    const sub = rng() % 3;
    if (sub === 0) s = `${b0}:${b1}-${b2}.${b3}:${b4}-${b5}:${b6}`;
    else if (sub === 1) s = `${b0}-${b1}:${b2}.${b3}-${b4}`;
    else s = `${b0}:${b1}-${b2}.${b3}:${b4}-${BAD_HEX_PAIRS[rng() % BAD_HEX_PAIRS.length]}`;
  } else if (cat === 1) {
    // Bad hex octet in colon or hyphen format (17 bytes, only 5 valid hex groups)
    const sep = (rng() & 1) === 0 ? ':' : '-';
    const octs = [randByteHex(), randByteHex(), randByteHex(), randByteHex(), randByteHex(), randByteHex()];
    octs[rng() % 6] = BAD_HEX_PAIRS[rng() % BAD_HEX_PAIRS.length];
    s = octs.join(sep);
  } else if (cat === 2) {
    // Bad hex in Cisco dot, bare, or 0x format (including uppercase 0X prefix)
    const sub = rng() % 4;
    const bad = BAD_HEX_PAIRS[rng() % BAD_HEX_PAIRS.length];
    if (sub === 0) s = `${randByteHex()}${randByteHex()}.${randByteHex()}${randByteHex()}.${bad}${bad}`;
    else if (sub === 1) s = `0X${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}`;
    else if (sub === 2) s = `0x${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${bad}`;
    else s = `${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${bad}`;
  } else if (cat === 3) {
    // Overlong: EUI-64 strings (23 bytes) or trailing garbage (20-26 bytes)
    const sep = (rng() & 1) === 0 ? ':' : '-';
    const sub = rng() % 2;
    if (sub === 0) {
      s = [randByteHex(), randByteHex(), randByteHex(), 'ff', 'fe', randByteHex(), randByteHex(), randByteHex()].join(sep);
    } else {
      s = `${randByteHex()}:${randByteHex()}:${randByteHex()}:${randByteHex()}:${randByteHex()}:${randByteHex()}:extra`;
    }
  } else if (cat === 4) {
    // Short truncated MACs (0..10 bytes)
    const sub = rng() % 4;
    if (sub === 0) s = `${randByteHex()}:${randByteHex()}:${randByteHex()}`;
    else if (sub === 1) s = `${randByteHex()}-${randByteHex()}-${randByteHex()}-${randByteHex()}`;
    else if (sub === 2) s = `${randByteHex()}${randByteHex()}.${randByteHex()}${randByteHex()}`;
    else s = `${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}`;
  } else if (cat === 5) {
    // Wrong byte counts in 11..=17 (7-8 hex bytes, separator-only, repeated 0x)
    const sub = rng() % 4;
    if (sub === 0) s = `${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}`;
    else if (sub === 1) s = `0x${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}${randByteHex()}`;
    else if (sub === 2) s = (rng() & 1) === 0 ? '::::::::::::::' : '-----------------';
    else s = `0x${randByteHex()}:${randByteHex()}:${randByteHex()}:${randByteHex()}:`;
  } else {
    // Realistic network/config garbage strings (22..32 bytes)
    const base = GARBAGE_POOL[rng() % GARBAGE_POOL.length];
    s = `${base}-${(rng() % 90 + 10).toString(10)}`;
  }

  // Strictly verify BOTH oracles reject this invalid candidate
  if (oracleStrict(s) === null && oracleEui48v110(s) === null) {
    invalids.push(s);
  }
}

for (const s of invalids) {
  records.push(s);
}

if (records.length !== TOTAL_COUNT) {
  throw new Error(`expected ${TOTAL_COUNT} records, got ${records.length}`);
}

// Deterministic Fisher-Yates shuffle
for (let i = records.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  const tmp = records[i];
  records[i] = records[j];
  records[j] = tmp;
}

// ---------------------------------------------------------------------------
// Pack "MAC1" Binary Bundle & Compute Dual-Verified FNV-1a 64-bit Checksum
// ---------------------------------------------------------------------------
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldAscii(h0, str) {
  let h = h0;
  for (let i = 0; i < str.length; i++) {
    h = ((h ^ BigInt(str.charCodeAt(i))) * FNV_PRIME) & MASK64;
  }
  return h;
}

const chunks = [];
const header = Buffer.alloc(16);
header.write('MAC1', 0, 'ascii');
header.writeUInt32LE(TOTAL_COUNT, 4);
header.writeUInt32LE(VALID_TARGET, 8);
header.writeUInt32LE(0, 12);
chunks.push(header);

let h = FNV_OFFSET;
let okCount = 0;
let errCount = 0;

for (let i = 0; i < records.length; i++) {
  const s = records[i];
  const raw = Buffer.from(s, 'utf8');
  if (raw.length > 255) {
    throw new Error(`record ${i} exceeds u8 length: ${raw.length}`);
  }
  const lenByte = Buffer.alloc(1);
  lenByte[0] = raw.length;
  chunks.push(lenByte, raw);

  const r1 = oracleStrict(s);
  const r2 = oracleEui48v110(s);
  if ((r1 === null) !== (r2 === null)) {
    throw new Error(`PARITY MISMATCH at record ${i}: ${JSON.stringify(s)} strict=${r1} eui48=${r2}`);
  }
  if (r1 !== null) {
    for (let k = 0; k < 6; k++) {
      if (r1[k] !== r2[k]) {
        throw new Error(`BYTE MISMATCH at record ${i}: ${JSON.stringify(s)}`);
      }
    }
    okCount++;
    const isUnicast = (r1[0] & 1) === 0;
    const isLocal = (r1[0] & 2) === 2;
    const isBroadcast =
      r1[0] === 0xff && r1[1] === 0xff && r1[2] === 0xff &&
      r1[3] === 0xff && r1[4] === 0xff && r1[5] === 0xff;
    const isNil =
      r1[0] === 0 && r1[1] === 0 && r1[2] === 0 &&
      r1[3] === 0 && r1[4] === 0 && r1[5] === 0;
    const flags =
      (isUnicast ? 1n : 0n) |
      (isLocal ? 2n : 0n) |
      (isBroadcast ? 4n : 0n) |
      (isNil ? 8n : 0n);

    h = mix(h, 1n);
    h = mix(h, flags);

    const c = fmtCanonical(r1);
    h = foldAscii(mix(h, BigInt(c.length)), c);

    const x = fmtHexString(r1);
    h = foldAscii(mix(h, BigInt(x.length)), x);

    const d = fmtDotNotation(r1);
    h = foldAscii(mix(h, BigInt(d.length)), d);
  } else {
    errCount++;
    h = mix(h, 0n);
  }
}

if (okCount !== VALID_TARGET || errCount !== INVALID_TARGET) {
  throw new Error(`count mismatch: ok=${okCount} err=${errCount}`);
}

h = mix(h, BigInt(okCount));
h = mix(h, BigInt(errCount));
if (h === REJECTED) h ^= 1n;

const bundle = Buffer.concat(chunks);
writeFileSync(OUT_PATH, bundle);
const sha256 = createHash('sha256').update(bundle).digest('hex');

console.log(`wrote ${OUT_PATH}`);
console.log(`bytes: ${bundle.length} (${(bundle.length / 1024).toFixed(2)} KiB)`);
console.log(`records: ${TOTAL_COUNT} (valid=${okCount}, invalid=${errCount})`);
console.log(`sha256: ${sha256}`);
console.log(`checksum_hex: 0x${h.toString(16).padStart(16, '0')}`);
console.log(`checksum_dec: ${h.toString(10)}`);
