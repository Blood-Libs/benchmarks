#!/usr/bin/env node
// Deterministic fixture generator for 16-whatwg-url (Blood whatwg_url vs Rust url crate).
// Produces _bench/16-whatwg-url/fixture.bin:
//   Section 1 (1,500 absolute URLs, \n-separated)
//   \0
//   Section 2 (800 base\trel resolution + query_pairs + mutation cases, \n-separated)

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

const rng = makeRng(0x57484154); // "WHAT"
const pick = (arr) => arr[rng() % arr.length];

const asciiHosts = [
  'api.example.com',
  'cdn-01.static.example.org',
  'shop.sub.example.net',
  'EDGE.Example.COM',
  'auth-v2.internal.example.io',
  'media.assets.example.dev',
  'search.catalog.example.com',
  'billing.payments.example.org',
];

const idnaHosts = [
  'café.example',
  'bücher.example',
  'münchen.example',
  'faß.example',
  'naïve.example',
  'résumé.example.org',
  'über.sub.example.net',
  'xn--caf-dma.example',
];

const ipHosts = [
  '192.168.1.42',
  '10.0.255.1',
  '0300.168.0x01.10',
  '127.1',
  '[::1]',
  '[2001:db8:0:0:1::1]',
  '[::ffff:192.0.2.128]',
  '[fe80::1ff:fe23:4567:890a]',
];

const paths = [
  '/v1/users/profile',
  '/api/v2/orders/../invoices/./2026/summary.json',
  '/a/b/c/../../d/./e/index.html',
  '/products/search/headphones%20pro/specs',
  '/docs/guide/getting%20started/intro',
  '/files/reports/Q4%202026/final_v2.csv',
  '/',
  '/blog/2026/12/url-standard-notes/',
];

const queries = [
  'q=hello+world&page=2&sort=price_asc&lang=en',
  'filter=active&tag=rust%20blood&limit=50&offset=100',
  'redirect=https%3A%2F%2Fexample.com%2Fcb&state=abc123&nonce=xyz',
  'a=1&b=two+words&c=caf%C3%A9&d=100%25',
  'utm_source=newsletter&utm_medium=email&utm_campaign=launch_2026',
  'ids=10&ids=20&ids=30&include=meta%2Cauthor',
  '',
];

const frags = ['section-1', 'top', 'L42-L88', 'details', ''];

const absUrls = [];
for (let i = 0; i < 1500; i++) {
  const kind = i % 10;
  if (kind < 5) {
    // Standard HTTP/HTTPS ASCII URLs with varied ports, auth, paths, queries, fragments
    const scheme = (i & 1) === 0 ? 'https' : 'http';
    const auth = i % 7 === 0 ? `user${i % 19}:pass%21${i % 97}@` : '';
    const host = pick(asciiHosts);
    const port = i % 5 === 0 ? (scheme === 'https' ? ':443' : ':80') : (i % 4 === 0 ? ':8443' : '');
    const p = pick(paths);
    const q = pick(queries);
    const f = pick(frags);
    absUrls.push(`${scheme}://${auth}${host}${port}${p}${q ? '?' + q : ''}${f ? '#' + f : ''}`);
  } else if (kind < 7) {
    // IDNA Unicode domain URLs
    const host = pick(idnaHosts);
    const port = i % 3 === 0 ? ':8080' : '';
    const p = pick(paths);
    const q = pick(queries);
    absUrls.push(`https://${host}${port}${p}${q ? '?' + q : ''}#idna-${i}`);
  } else if (kind < 9) {
    // IPv4 / IPv6 host URLs
    const host = pick(ipHosts);
    const port = i % 2 === 0 ? ':8080' : '';
    const p = pick(paths);
    const q = pick(queries);
    absUrls.push(`http://${host}${port}${p}${q ? '?' + q : ''}`);
  } else {
    // Non-HTTP special & opaque schemes
    const sub = i % 4;
    if (sub === 0) absUrls.push(`ws://${pick(asciiHosts)}:9000/stream/${i}?token=tok_${i}`);
    else if (sub === 1) absUrls.push(`ftp://mirror.example.org/pub/releases/v${i % 20}/archive.tar.gz`);
    else if (sub === 2) absUrls.push(`mailto:team-${i % 50}@example.org?subject=Report%20${i}`);
    else absUrls.push(`data:text/plain;charset=utf-8,hello%20world%20${i}`);
  }
}

const relTemplates = [
  '../sibling/page.html?ref=nav&x=1',
  './child/item.json?k=v+1&a=b',
  '/absolute/path/reset?page=1#top',
  '//cdn.example.net/assets/app.js?v=42',
  '?only=query&a=hello+world&b=caf%C3%A9',
  '#just-fragment',
  '../../deep/../resolved/doc.pdf?dl=1&name=file%201.pdf',
  'sub/dir/resource?alpha=1&beta=2&gamma=3#sec',
];

const relPairs = [];
for (let i = 0; i < 800; i++) {
  const host = i % 5 === 0 ? pick(idnaHosts) : pick(asciiHosts);
  const base = `https://${host}/app/v2/section${i % 12}/index.html?orig=1&lang=pt`;
  const rel = relTemplates[i % relTemplates.length];
  relPairs.push(`${base}\t${rel}`);
}

const payload = Buffer.from(absUrls.join('\n') + '\0' + relPairs.join('\n'), 'utf8');
const outPath = join(DIR, 'fixture.bin');
writeFileSync(outPath, payload);
console.log(`wrote ${outPath} (${payload.length} bytes, ${absUrls.length} abs + ${relPairs.length} rel)`);
