#!/usr/bin/env node
// Deterministic generator for 295-pem-rfc7468 benchmark fixture (realistic ~410 KiB
// multi-PEM trust store, TLS keys, encrypted RFC 1421 RSA keys, CSRs, CRLs, and PGP
// armor blocks) + independent JS parity oracle matching `pem 4.0.1`.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Mulberry32 deterministic PRNG (no Math.random, no clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const rng = mulberry32(0x2950_7468);
const pick = (arr) => arr[rng() % arr.length];
const randInt = (lo, hi) => lo + (rng() % (hi - lo + 1));

function genDerPayload(len) {
  // Emit a realistic ASN.1 DER SEQUENCE prefix (0x30 0x82 len_hi len_lo) + deterministic bytes
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    buf[i] = rng() & 0xff;
  }
  if (len >= 4) {
    const body = len - 4;
    buf[0] = 0x30;
    buf[1] = 0x82;
    buf[2] = (body >>> 8) & 0xff;
    buf[3] = body & 0xff;
  }
  return buf;
}

function encodePem(tag, headers, derBytes, lineEnding, lineWrap = 64) {
  const nl = lineEnding === 'CRLF' ? '\r\n' : '\n';
  const b64 = derBytes.toString('base64');
  let out = `-----BEGIN ${tag}-----${nl}`;
  if (headers.length > 0) {
    for (const h of headers) {
      out += `${h.trim()}${nl}`;
    }
    out += nl;
  }
  for (let i = 0; i < b64.length; i += lineWrap) {
    out += b64.slice(i, i + lineWrap) + nl;
  }
  out += `-----END ${tag}-----${nl}`;
  return out;
}

function hexBytes(n) {
  const HEX = '0123456789ABCDEF';
  let s = '';
  for (let i = 0; i < n; i++) {
    const b = rng() & 0xff;
    s += HEX[b >>> 4] + HEX[b & 0xf];
  }
  return s;
}

// ---------------------------------------------------------------------------
// Construct Realistic ~410 KiB Multi-PEM Bundle (240 PEM Blocks)
// ---------------------------------------------------------------------------

const CA_NAMES = [
  'ISRG Root X1',
  'DigiCert Global Root G2',
  'GlobalSign Root CA - R6',
  'Sectigo Public Server Authentication Root R46',
  'Google Trust Services Root R1',
  'Amazon Root CA 1',
  'Cloudflare Origin ECC CA',
  'Entrust Root Certification Authority - G4',
  'ZeroSSL RSA Domain Secure Site CA',
  'Buypass Class 3 Root CA',
];

const DOMAINS = [
  'api.example.org',
  'edge.service.internal',
  'payments.merchant.net',
  'auth.identity.io',
  'cdn.static-assets.dev',
  'mail.relay.example.com',
  'db-primary.cluster.local',
  'vpn-gw.corp.example.net',
];

const CIPHERS = ['AES-256-CBC', 'AES-128-CBC', 'DES-EDE3-CBC'];
const TOTAL_BLOCKS = 240;

const parts = [];
parts.push(
  '# Deterministic Multi-PEM Cryptographic Bundle (RFC 7468 + Legacy RFC 1421 + PGP Armor)\n' +
    '# Generated for 295-pem-rfc7468 parity benchmark (240 blocks, LF & CRLF mix).\n\n',
);

const stats = {
  blocks: 0,
  byTag: Object.create(null),
  withHeaders: 0,
  crlfBlocks: 0,
  lfBlocks: 0,
  packedBlocks: 0,
  proseHeaders: 0,
};

for (let i = 0; i < TOTAL_BLOCKS; i++) {
  const roll = rng() % 100;
  let tag;
  let derLen;
  let headers = [];
  let lineEnding = rng() % 2 === 0 ? 'LF' : 'CRLF';
  let prose = '';
  let packed = false;
  let extraSpaces = false;

  if (roll < 36) {
    // 36%: X.509 Certificates (CA trust store & leaf certs, 850..2000 B DER)
    tag = 'CERTIFICATE';
    derLen = randInt(850, 2000);
    if (rng() % 3 !== 0) {
      const ca = pick(CA_NAMES);
      const dom = pick(DOMAINS);
      prose =
        `Bag Attributes\n` +
        `    friendlyName: ${ca} #${i}\n` +
        `subject=CN = ${dom}, O = Benchmark Trust Services\n` +
        `issuer=CN = ${ca}\n`;
      stats.proseHeaders++;
    } else {
      packed = true;
    }
  } else if (roll < 52) {
    // 16%: Unencrypted PKCS#1 / PKCS#8 Private Keys (600..1650 B DER)
    tag = rng() % 2 === 0 ? 'RSA PRIVATE KEY' : 'PRIVATE KEY';
    derLen = randInt(600, 1650);
    if (rng() % 2 === 0) {
      prose = `# Key material #${i} for ${pick(DOMAINS)} (non-production deterministic fixture)\n`;
      stats.proseHeaders++;
    }
  } else if (roll < 64) {
    // 12%: Legacy RFC 1421 Encrypted RSA Private Keys with Proc-Type & DEK-Info headers
    tag = 'RSA PRIVATE KEY';
    derLen = randInt(620, 1400);
    const cipher = pick(CIPHERS);
    const ivHex = hexBytes(cipher === 'DES-EDE3-CBC' ? 8 : 16);
    headers = ['Proc-Type: 4,ENCRYPTED', `DEK-Info: ${cipher},${ivHex}`];
    stats.withHeaders++;
  } else if (roll < 74) {
    // 10%: Certificate Signing Requests (450..1150 B DER)
    tag = 'CERTIFICATE REQUEST';
    derLen = randInt(450, 1150);
    prose = `# CSR for ${pick(DOMAINS)} serial=${10000 + i}\n`;
    stats.proseHeaders++;
  } else if (roll < 83) {
    // 9%: X.509 CRLs (1100..2600 B DER)
    tag = 'X509 CRL';
    derLen = randInt(1100, 2600);
  } else if (roll < 92) {
    // 9%: Public Keys & EC Private Keys (91..580 B DER)
    tag = pick(['PUBLIC KEY', 'RSA PUBLIC KEY', 'EC PRIVATE KEY', 'ENCRYPTED PRIVATE KEY']);
    derLen = randInt(91, 580);
    if (rng() % 3 === 0) {
      packed = true;
    }
  } else {
    // 8%: PGP ASCII Armor blocks (with RFC 1421-style Version/Comment headers, valid Base64 body)
    tag = rng() % 2 === 0 ? 'PGP PUBLIC KEY BLOCK' : 'PGP SIGNATURE';
    derLen = randInt(280, 950);
    headers = [
      'Version: GnuPG v2.4.5',
      `Comment: Keyring entry ${i} (${pick(DOMAINS)})`,
    ];
    stats.withHeaders++;
    if (rng() % 4 === 0) extraSpaces = true;
  }

  const der = genDerPayload(derLen);
  let block = encodePem(tag, headers, der, lineEnding, 64);

  // Occasionally exercise lenient whitespace stripping (spaces inside Base64) on a few blocks
  if (extraSpaces) {
    const nl = lineEnding === 'CRLF' ? '\r\n' : '\n';
    const lines = block.split(nl);
    // Insert a space between two interior Base64 lines
    if (lines.length > 6) {
      const mid = lines.length - 4;
      lines[mid] = '  ' + lines[mid] + ' ';
      block = lines.join(nl);
    }
  }

  if (prose) {
    parts.push(prose);
  }
  parts.push(block);
  if (!packed) {
    parts.push(lineEnding === 'CRLF' ? '\r\n' : '\n');
  } else {
    stats.packedBlocks++;
  }

  stats.blocks++;
  stats.byTag[tag] = (stats.byTag[tag] || 0) + 1;
  if (lineEnding === 'CRLF') stats.crlfBlocks++;
  else stats.lfBlocks++;
}

// Trailing explanatory comment (verifies both parsers stop cleanly after the last block)
parts.push('# End of deterministic PEM bundle.\n');

const bundleText = parts.join('');
const bundleBytes = Buffer.from(bundleText, 'utf8');

// ---------------------------------------------------------------------------
// Independent JS Parity Oracle mirroring `pem 4.0.1` (`src/parser.rs` & `src/lib.rs`)
// ---------------------------------------------------------------------------

function readUntil(buf, from, marker) {
  const idx = buf.indexOf(marker, from);
  if (idx === -1) return null;
  return { matchedStart: from, matchedEnd: idx, next: idx + marker.length };
}

function skipWs(buf, pos) {
  while (pos < buf.length) {
    const b = buf[pos];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) pos++;
    else break;
  }
  return pos;
}

function oracleParseMany(buf) {
  const BEGIN = Buffer.from('-----BEGIN ', 'ascii');
  const END = Buffer.from('-----END ', 'ascii');
  const DASH5 = Buffer.from('-----', 'ascii');
  const LFLF = Buffer.from('\n\n', 'ascii');
  const CRLF2 = Buffer.from('\r\n\r\n', 'ascii');

  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const rBegin = readUntil(buf, pos, BEGIN);
    if (!rBegin) break;
    const rTag = readUntil(buf, rBegin.next, DASH5);
    if (!rTag) break;
    const payloadStart = skipWs(buf, rTag.next);
    const rEnd = readUntil(buf, payloadStart, END);
    if (!rEnd) break;
    const rEndTag = readUntil(buf, rEnd.next, DASH5);
    if (!rEndTag) break;
    const nextPos = skipWs(buf, rEndTag.next);

    const tag = buf.subarray(rTag.matchedStart, rTag.matchedEnd).toString('utf8');
    const endTag = buf.subarray(rEndTag.matchedStart, rEndTag.matchedEnd).toString('utf8');
    if (tag.length === 0 || tag !== endTag) {
      throw new Error(`Tag mismatch: ${tag} vs ${endTag}`);
    }

    const payload = buf.subarray(payloadStart, rEnd.matchedEnd);
    let rawHeaders = Buffer.alloc(0);
    let rawData = payload;
    const lfIdx = payload.indexOf(LFLF);
    if (lfIdx !== -1) {
      rawHeaders = payload.subarray(0, lfIdx);
      rawData = payload.subarray(lfIdx + 2);
    } else {
      const crlfIdx = payload.indexOf(CRLF2);
      if (crlfIdx !== -1) {
        rawHeaders = payload.subarray(0, crlfIdx);
        rawData = payload.subarray(crlfIdx + 4);
      }
    }

    const stripped = rawData.toString('utf8').replace(/\s+/g, '');
    const der = Buffer.from(stripped, 'base64');
    if (der.toString('base64') !== stripped) {
      throw new Error(`Non-canonical Base64 in block ${out.length} (${tag})`);
    }

    const headerLines = [];
    if (rawHeaders.length > 0) {
      const hstr = rawHeaders.toString('utf8');
      const rawLines = hstr.replace(/\r\n/g, '\n').split('\n');
      if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '' && hstr.endsWith('\n')) {
        rawLines.pop();
      }
      for (const hl of rawLines) {
        const colon = hl.indexOf(':');
        if (colon === -1) throw new Error(`Invalid header line: ${hl}`);
        headerLines.push({
          raw: hl,
          key: hl.slice(0, colon).trim(),
          value: hl.slice(colon + 1).trim(),
        });
      }
    }

    out.push({ tag, headers: headerLines, der });
    pos = nextPos;
  }
  return out;
}

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = (1n << 64n) - 1n;

const mix = (h, v) => ((h ^ v) * FNV_PRIME) & MASK64;
const foldBytes = (h, buf) => {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
};

const parsed = oracleParseMany(bundleBytes);
if (parsed.length !== TOTAL_BLOCKS) {
  throw new Error(`Expected ${TOTAL_BLOCKS} blocks, oracle parsed ${parsed.length}`);
}

let h = FNV_OFFSET;
let totalDer = 0n;
let totalEnc = 0n;
let maxDer = 0;
let maxEnc = 0;

for (let idx = 0; idx < parsed.length; idx++) {
  const item = parsed[idx];
  const tagBuf = Buffer.from(item.tag, 'utf8');
  h = mix(h, BigInt(tagBuf.length));
  h = foldBytes(h, tagBuf);

  let hdrCount = 0n;
  for (const hdr of item.headers) {
    hdrCount += 1n;
    const kb = Buffer.from(hdr.key, 'utf8');
    const vb = Buffer.from(hdr.value, 'utf8');
    h = mix(h, BigInt(kb.length));
    h = foldBytes(h, kb);
    h = mix(h, BigInt(vb.length));
    h = foldBytes(h, vb);
  }
  h = mix(h, hdrCount);

  totalDer += BigInt(item.der.length);
  if (item.der.length > maxDer) maxDer = item.der.length;
  h = mix(h, BigInt(item.der.length));
  h = foldBytes(h, item.der);

  const le = (idx & 1) === 0 ? 'LF' : 'CRLF';
  const reencStr = encodePem(
    item.tag,
    item.headers.map((x) => x.raw),
    item.der,
    le,
    64,
  );
  const reencBuf = Buffer.from(reencStr, 'utf8');
  totalEnc += BigInt(reencBuf.length);
  if (reencBuf.length > maxEnc) maxEnc = reencBuf.length;
  h = mix(h, BigInt(reencBuf.length));
  h = foldBytes(h, reencBuf);
}

h = mix(h, BigInt(parsed.length));
h = mix(h, totalDer);
h = mix(h, totalEnc);
if (h === REJECTED) h ^= 1n;

writeFileSync(OUT_PATH, bundleBytes);
const sha256 = createHash('sha256').update(bundleBytes).digest('hex');

console.log(
  JSON.stringify(
    {
      fixture: OUT_PATH,
      bytes: bundleBytes.length,
      kib: Number((bundleBytes.length / 1024).toFixed(2)),
      sha256,
      blocks: parsed.length,
      total_der_bytes: Number(totalDer),
      total_reencoded_bytes: Number(totalEnc),
      max_der_bytes: maxDer,
      max_reencoded_bytes: maxEnc,
      stats,
      checksum_hex: '0x' + h.toString(16).padStart(16, '0'),
      checksum_dec: h.toString(10),
    },
    null,
    2,
  ),
);
