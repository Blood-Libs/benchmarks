#!/usr/bin/env node
// Deterministic RFC 7208 SPFv1 record benchmark fixture generator for 90-dmarc-spf-dkim.
// Format: NUL-separated (0x00) UTF-8 RFC 7208 SPFv1 TXT records (no trailing NUL).
// Exercises all 7 active RFC 7208 mechanisms (ip4, ip6, a, mx, include, exists, all),
// all 4 qualifiers (+, -, ~, ?), dual CIDR notation (/v4, //v6, /v4//v6), macro-bearing
// domain-specs, and redirect=/exp= modifiers across realistic enterprise mail configurations.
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

const rng = mulberry32(0x905df001);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const INCLUDES = [
  '_spf.google.com',
  'spf.protection.outlook.com',
  'amazonses.com',
  'sendgrid.net',
  'spf.mtasv.net',
  'mailgun.org',
  '_spf.mx.cloudflare.net',
  'servers.mcsv.net',
  'spf.messagingengine.com',
  '_spf.salesforce.com',
  'mail.zendesk.com',
  'spf.mandrillapp.com',
  '_spf.atlassian.net',
  'spf.brevo.com',
  '_spf.stripe.com',
  'spf.github.com',
];

const DOMAINS = [
  'mail.example.com',
  'smtp.acme.io',
  'relay.corp.dev',
  'outbound.nerdofertas.com',
  'mx.cloud-ops.net',
  'mta.finserv.org',
  'gateway.eu-west.example.net',
  'edge.sa-east.example.org',
];

const EXISTS_SPECS = [
  '%{i}._spf.mta.example.com',
  '%{ir}.%{v}._spf.%{d}',
  '%{l}.%{o}._spf.corp.example.net',
  '%{h}._helo.auth.example.org',
  '%{i}._ip.%{d2}',
];

const IP4_PREFIXES = [null, 24, 22, 20, 16, 28, 32, 25];
const IP6_PREFIXES = [null, 32, 48, 56, 64, 96, 128];
const QUALS_NONFAIL = ['', '+', '~', '?'];
const ALL_QUALS = ['-all', '~all', '?all', '+all', 'all'];

function randIpv4() {
  const first = pick([18, 34, 40, 52, 54, 64, 74, 104, 138, 149, 167, 185, 192, 198, 203, 209]);
  const b = randInt(0, 255);
  const c = randInt(0, 255);
  const d = randInt(0, 254);
  return `${first}.${b}.${c}.${d}`;
}

function randIpv6(withPrefix) {
  const p0 = pick(['2001', '2400', '2606', '2607', '2800', '2a01', '2a05']);
  const p1 = pick(['db8', '4700', 'f8b0', 'cb00', '1450', '4f8', '67c']);
  const p2 = randInt(1, 0xffff).toString(16);
  const p3 = randInt(1, 0xffff).toString(16);
  if (withPrefix !== null && withPrefix <= 64) {
    return `${p0}:${p1}:${p2}:${p3}::`;
  }
  const p4 = randInt(1, 0xffff).toString(16);
  const p5 = randInt(1, 0xffff).toString(16);
  return `${p0}:${p1}:${p2}:${p3}::${p4}:${p5}`;
}

const N_RECORDS = 400;
const records = [];
let totalMechs = 0;

for (let i = 0; i < N_RECORDS; i++) {
  const terms = ['v=spf1'];

  // 2..4 ip4 mechanisms
  const nIp4 = randInt(2, 4);
  for (let k = 0; k < nIp4; k++) {
    const q = k === 0 ? '' : pick(QUALS_NONFAIL);
    const pfx = pick(IP4_PREFIXES);
    terms.push(`${q}ip4:${randIpv4()}${pfx !== null ? '/' + pfx : ''}`);
    totalMechs++;
  }

  // 1..3 ip6 mechanisms
  const nIp6 = randInt(1, 3);
  for (let k = 0; k < nIp6; k++) {
    const q = k === 0 ? '' : pick(['', '+', '?']);
    const pfx = pick(IP6_PREFIXES);
    terms.push(`${q}ip6:${randIpv6(pfx)}${pfx !== null ? '/' + pfx : ''}`);
    totalMechs++;
  }

  // 1..2 a / mx mechanisms covering all dual-CIDR forms
  const aMode = i % 6;
  if (aMode === 0) {
    terms.push('a');
  } else if (aMode === 1) {
    terms.push(`a:${pick(DOMAINS)}`);
  } else if (aMode === 2) {
    terms.push(`+a:${pick(DOMAINS)}/24`);
  } else if (aMode === 3) {
    terms.push(`a:${pick(DOMAINS)}/24//64`);
  } else if (aMode === 4) {
    terms.push(`a/24`);
  } else {
    terms.push(`a//48`);
  }
  totalMechs++;

  const mxMode = i % 5;
  if (mxMode === 0) {
    terms.push('mx');
  } else if (mxMode === 1) {
    terms.push(`mx:${pick(DOMAINS)}`);
  } else if (mxMode === 2) {
    terms.push(`mx/24`);
  } else if (mxMode === 3) {
    terms.push(`~mx:${pick(DOMAINS)}/24//48`);
  } else {
    terms.push(`mx:${pick(DOMAINS)}//64`);
  }
  totalMechs++;

  // 1..3 include mechanisms
  const nInc = randInt(1, 3);
  for (let k = 0; k < nInc; k++) {
    const inc = INCLUDES[(i + k * 5 + randInt(0, 3)) % INCLUDES.length];
    terms.push(`include:${inc}`);
    totalMechs++;
  }

  // Optional exists mechanism with RFC 7208 §7 macros
  if (i % 3 === 0) {
    const q = i % 6 === 0 ? '?' : '';
    terms.push(`${q}exists:${pick(EXISTS_SPECS)}`);
    totalMechs++;
  }

  // Optional exp= modifier (ignored by mailrs-spf, parsed & validated by both)
  if (i % 7 === 0) {
    terms.push(`exp=explain.${pick(DOMAINS)}`);
  }

  // Either redirect= modifier or terminal *all mechanism
  if (i % 8 === 0) {
    terms.push(`redirect=${pick(INCLUDES)}`);
  } else {
    terms.push(ALL_QUALS[i % ALL_QUALS.length]);
    totalMechs++;
  }

  records.push(terms.join(' '));
}

const out = Buffer.from(records.join('\0'), 'utf8');
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `90-dmarc-spf-dkim fixture.bin: ${out.length} bytes (${records.length} SPFv1 records, ${totalMechs} mechanisms), sha256=${sha}`
);
