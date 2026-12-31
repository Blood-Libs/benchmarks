#!/usr/bin/env node
// Deterministic RFC 6238 TOTP & otpauth:// URI benchmark fixture generator for 83-totp-otp.
// Binary format:
//   [magic: 4 bytes = "TOTP"]
//   [n_timestamps: u32 LE]
//   [timestamps: n_timestamps * u64 LE]
//   [n_uris: u32 LE]
//   repeated n_uris times:
//     [uri_len: u16 LE][uri_utf8_bytes: uri_len]
// Pure deterministic Mulberry32 PRNG — zero Math.random(), zero wall-clock reads.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x83707401);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randBytes = (n) => {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.floor(rng() * 256);
  return out;
};

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(bytes) {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) {
    out += B32[(acc << (5 - bits)) & 31];
  }
  return out;
}

function pctEncode(s) {
  let out = '';
  const bs = Buffer.from(s, 'utf8');
  for (const b of bs) {
    const isUnreserved =
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      (b >= 0x30 && b <= 0x39) ||
      b === 0x2d || b === 0x2e || b === 0x5f || b === 0x7e;
    if (isUnreserved) {
      out += String.fromCharCode(b);
    } else {
      out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
    }
  }
  return out;
}

// 16 deterministic Unix timestamps spanning RFC 6238 Appendix B test vectors + modern 2020..2038 epochs
const TIMESTAMPS = [
  59n,
  1111111109n,
  1111111111n,
  1234567890n,
  1577836800n,
  1640995200n,
  1672531199n,
  1700000000n,
  1700000030n,
  1715000123n,
  1735689600n,
  1767225599n,
  1798761600n,
  1893456000n,
  2000000000n,
  2147483647n,
];

const ISSUERS = [
  'GitHub',
  'Cloudflare',
  'Acme Corp',
  'Nerd Ofertas',
  'FastMail',
  'AWS IAM',
  'Stripe Dashboard',
  'Linear Workspace',
  'Tailscale Net',
  'Supabase Cloud',
  'Grafana Labs',
  'Sentry Ops',
];

const DOMAINS = [
  'example.com',
  'acme.io',
  'corp.dev',
  'infra.org',
  'ops.net',
  'sec.cloud',
];

const USERS = [
  'alice',
  'bob.smith',
  'carol_ops',
  'dave+2fa',
  'eve-admin',
  'frank.eng',
  'grace.sec',
  'heidi.sre',
  'ivan%2Fprod',
  'judy.vault',
];

const ALGS = ['SHA1', 'SHA1', 'SHA256', 'SHA256', 'SHA512'];
const DIGITS = [6, 6, 7, 8];
const PERIODS = [30, 30, 60, 15, 45];
const SECRET_LENS = [16, 20, 20, 24, 32];

const N_URIS = 240;
const uris = [];

for (let i = 0; i < N_URIS; i++) {
  const alg = ALGS[i % ALGS.length];
  const digits = DIGITS[i % DIGITS.length];
  const period = PERIODS[i % PERIODS.length];
  const secLen = SECRET_LENS[i % SECRET_LENS.length];
  const secret = base32Encode(randBytes(secLen));

  const user = USERS[i % USERS.length];
  const dom = DOMAINS[Math.floor(i / USERS.length) % DOMAINS.length];
  const account = `${user}-${String(i).padStart(3, '0')}@${dom}`;

  const hasIssuer = i % 6 !== 5;
  const issuer = hasIssuer ? ISSUERS[i % ISSUERS.length] : null;
  const sep = i % 4 === 0 ? '%3A' : ':';

  const label = issuer
    ? `${pctEncode(issuer)}${sep}${pctEncode(account)}`
    : pctEncode(account);

  const params = [`secret=${secret}`];
  if (issuer && i % 5 !== 0) {
    params.push(`issuer=${pctEncode(issuer)}`);
  }
  if (alg !== 'SHA1' || i % 3 === 0) {
    params.push(`algorithm=${alg}`);
  }
  if (digits !== 6 || i % 4 === 1) {
    params.push(`digits=${digits}`);
  }
  if (period !== 30 || i % 5 === 2) {
    params.push(`period=${period}`);
  }

  uris.push(`otpauth://totp/${label}?${params.join('&')}`);
}

const uriBufs = uris.map((u) => Buffer.from(u, 'utf8'));
let totalBytes = 4 + 4 + TIMESTAMPS.length * 8 + 4;
for (const b of uriBufs) totalBytes += 2 + b.length;

const out = Buffer.allocUnsafe(totalBytes);
let off = 0;
out.write('TOTP', off, 'ascii');
off += 4;
out.writeUInt32LE(TIMESTAMPS.length, off);
off += 4;
for (const ts of TIMESTAMPS) {
  out.writeBigUInt64LE(ts, off);
  off += 8;
}
out.writeUInt32LE(uriBufs.length, off);
off += 4;
for (const b of uriBufs) {
  out.writeUInt16LE(b.length, off);
  off += 2;
  b.copy(out, off);
  off += b.length;
}

writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `83-totp-otp fixture.bin: ${out.length} bytes (${TIMESTAMPS.length} timestamps x ${uris.length} URIs = ${TIMESTAMPS.length * uris.length} TOTP codes), sha256=${sha}`
);
