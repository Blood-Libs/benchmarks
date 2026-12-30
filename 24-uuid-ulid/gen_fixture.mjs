#!/usr/bin/env node
// Deterministic fixture generator for 24-uuid-ulid (Blood uuid_ulid vs Rust uuid + ulid).
// Layout:
//   Section 1: 5,000 UUID strings (hyphenated lower/upper, simple, braced, URN), \n-separated
//   \0
//   Section 2: 2,000 names for UUIDv3 (MD5) + UUIDv5 (SHA-1), \n-separated
//   \0
//   Section 3: 5,000 Crockford Base32 ULID strings (mixed case + I/L/O aliases), \n-separated

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));

let s = 0x5555_4944n; // "UUID"
function nextU64() {
  s = (s + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = s;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}

const HEX_LO = '0123456789abcdef';
const HEX_HI = '0123456789ABCDEF';
const CROCK = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function hexBytes(hi, lo, alpha) {
  let out = '';
  for (let i = 60n; i >= 0n; i -= 4n) out += alpha[Number((hi >> i) & 0xfn)];
  for (let i = 60n; i >= 0n; i -= 4n) out += alpha[Number((lo >> i) & 0xfn)];
  return out;
}

// Section 1: 5,000 UUIDs in all 5 canonical input representations
const uuids = [];
for (let i = 0; i < 5000; i++) {
  let hi = nextU64();
  let lo = nextU64();
  const ver = BigInt([1, 3, 4, 5, 6, 7, 8][i % 7]);
  hi = (hi & 0xffffffffffff0fffn) | (ver << 12n);
  lo = (lo & 0x3fffffffffffffffn) | 0x8000000000000000n;
  const form = i % 5;
  const h = hexBytes(hi, lo, form === 1 ? HEX_HI : HEX_LO);
  const hyph = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  if (form === 0 || form === 1) uuids.push(hyph);
  else if (form === 2) uuids.push(h);
  else if (form === 3) uuids.push(`{${hyph}}`);
  else uuids.push(`urn:uuid:${hyph}`);
}

// Section 2: 2,000 DNS/URL names for UUIDv3 (MD5) and UUIDv5 (SHA-1)
const names = [];
for (let i = 0; i < 2000; i++) {
  const n = nextU64().toString(16);
  names.push(`https://service-${i % 97}.tenant-${i % 41}.example.org/v2/resources/${i}/key-${n}`);
}

// Section 3: 5,000 ULIDs (never max random so increment() always succeeds)
const ulids = [];
for (let i = 0; i < 5000; i++) {
  const ts = 1700000000000n + BigInt(i * 137);
  const rHi = nextU64() & 0x7fffn; // bit 79 = 0 so increment never overflows
  const rLo = nextU64() & 0xffffffffffffff00n;
  const val = (ts << 80n) | (rHi << 64n) | rLo;
  let chars = new Array(26);
  let tmp = val;
  for (let k = 25; k >= 0; k--) {
    chars[k] = CROCK[Number(tmp & 31n)];
    tmp >>= 5n;
  }
  let str = chars.join('');
  if (i % 4 === 1) str = str.toLowerCase();
  ulids.push(str);
}

const payload = Buffer.from(uuids.join('\n') + '\0' + names.join('\n') + '\0' + ulids.join('\n'), 'utf8');
const outPath = join(DIR, 'fixture.bin');
writeFileSync(outPath, payload);
console.log(`wrote ${outPath} (${payload.length} bytes: 5000 uuids + 2000 names + 5000 ulids)`);
