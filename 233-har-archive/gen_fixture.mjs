#!/usr/bin/env node
// Deterministic W3C HTTP Archive (HAR v1.2) JSON fixture generator (~300 KiB).
// Uses Mulberry32 PRNG (no Math.random(), no wall-clock timestamps).
// Every floating-point timing value is an exact multiple of 0.25 ms for 100%
// IEEE-754 binary parity across Blood, Rust, and JS.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x2334_a712);
const HEX = '0123456789abcdef';

function randInt(max) {
  return Math.floor(rng() * max);
}

function randHex(len) {
  let s = '';
  for (let i = 0; i < len; i++) {
    s += HEX[randInt(16)];
  }
  return s;
}

function quarterMs(minQ, maxQ) {
  const q = minQ + randInt(maxQ - minQ + 1);
  return q * 0.25;
}

const HOSTS = [
  'app.example.test',
  'api.example.test',
  'cdn.example.test',
  'assets.example.test',
  'auth.example.test',
];

const API_PATHS = [
  '/api/v1/catalog/items',
  '/api/v1/cart/summary',
  '/api/v1/user/profile',
  '/api/v1/search/query',
  '/api/v1/orders/quote',
  '/api/v1/telemetry/events',
  '/api/v1/flags/evaluate',
  '/api/v1/recommendations/feed',
];

const ASSET_PATHS = [
  '/static/js/app.bundle.js',
  '/static/js/vendor.chunk.js',
  '/static/css/theme.min.css',
  '/static/img/hero-banner.webp',
  '/static/fonts/inter-var.woff2',
  '/static/svg/icons-sprite.svg',
];

const STATUS_TABLE = [
  { code: 200, text: 'OK' },
  { code: 200, text: 'OK' },
  { code: 200, text: 'OK' },
  { code: 200, text: 'OK' },
  { code: 200, text: 'OK' },
  { code: 200, text: 'OK' },
  { code: 201, text: 'Created' },
  { code: 204, text: 'No Content' },
  { code: 304, text: 'Not Modified' },
  { code: 404, text: 'Not Found' },
  { code: 503, text: 'Service Unavailable' },
];

const SERVER_IPS = [
  '198.51.100.10',
  '198.51.100.24',
  '203.0.113.15',
  '203.0.113.42',
  '192.0.2.88',
];

function formatTimestamp(baseSec, offsetMs) {
  const totalMs = baseSec * 1000 + offsetMs;
  const sec = Math.floor(totalMs / 1000) % 60;
  const min = Math.floor(totalMs / 60000) % 60;
  const ms = totalMs % 1000;
  const mm = String(min).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  const mmm = String(ms).padStart(3, '0');
  return `2026-04-16T14:${mm}:${ss}.${mmm}Z`;
}

const pages = [
  {
    startedDateTime: '2026-04-16T14:00:00.000Z',
    id: 'page_0',
    title: 'Example Storefront - Home',
    pageTimings: {
      onContentLoad: 412.25,
      onLoad: 1184.75,
    },
  },
  {
    startedDateTime: '2026-04-16T14:00:12.000Z',
    id: 'page_1',
    title: 'Example Storefront - Catalog Search',
    pageTimings: {
      onContentLoad: 298.5,
      onLoad: 842.0,
    },
  },
  {
    startedDateTime: '2026-04-16T14:00:24.000Z',
    id: 'page_2',
    title: 'Example Storefront - Checkout Summary',
    pageTimings: {
      onContentLoad: 356.75,
      onLoad: 964.5,
    },
  },
];

const ENTRY_COUNT = 144;
const entries = [];

for (let i = 0; i < ENTRY_COUNT; i++) {
  const pageIdx = Math.floor((i * 3) / ENTRY_COUNT);
  const pageId = pages[pageIdx].id;
  const isPost = i % 5 === 3;
  const isPut = i % 17 === 11;
  const method = isPost ? 'POST' : isPut ? 'PUT' : 'GET';
  const isAsset = !isPost && !isPut && i % 2 === 0;
  const host = isAsset
    ? HOSTS[2 + (i % 2)]
    : isPost || isPut
      ? HOSTS[1]
      : HOSTS[i % HOSTS.length];
  const basePath = isAsset
    ? ASSET_PATHS[i % ASSET_PATHS.length]
    : API_PATHS[i % API_PATHS.length];
  const rev = `r${String(i).padStart(3, '0')}`;

  const queryString = [];
  if (!isAsset) {
    queryString.push({ name: 'page', value: String(1 + (i % 8)) });
    queryString.push({ name: 'sort', value: i % 2 === 0 ? 'relevance' : 'price_asc' });
    if (i % 3 === 0) {
      queryString.push({ name: 'region', value: 'us-east' });
    }
  } else {
    queryString.push({ name: 'v', value: rev });
  }
  const qsText = queryString.map((q) => `${q.name}=${q.value}`).join('&');
  const url = `https://${host}${basePath}?${qsText}`;
  const httpVersion = i % 6 === 0 ? 'HTTP/1.1' : 'HTTP/2.0';

  const reqHeaders = [
    { name: ':method', value: method },
    { name: ':scheme', value: 'https' },
    { name: ':authority', value: host },
    { name: ':path', value: `${basePath}?${qsText}` },
    { name: 'accept', value: isAsset ? '*/*' : 'application/json, text/plain, */*' },
    { name: 'accept-encoding', value: 'gzip, deflate, br' },
    { name: 'accept-language', value: 'en-US,en;q=0.9' },
    { name: 'user-agent', value: 'ExampleBrowser/124.0 (Linux; x86_64) WebEngine/537.36' },
  ];
  if (isPost || isPut) {
    reqHeaders.push({ name: 'content-type', value: 'application/json; charset=utf-8' });
    reqHeaders.push({ name: 'x-csrf-token', value: randHex(24) });
  } else if (i % 4 === 0) {
    reqHeaders.push({ name: 'if-none-match', value: `W/"${rev}-${randHex(8)}"` });
  }

  const reqCookies = [
    {
      name: 'sid',
      value: `s_${randHex(16)}`,
      path: '/',
      domain: host,
      httpOnly: true,
      secure: true,
    },
  ];
  if (i % 3 === 0) {
    reqCookies.push({
      name: 'prefs',
      value: `theme=dark&tz=UTC&p=${pageIdx}`,
      path: '/',
      domain: '.example.test',
      httpOnly: false,
      secure: true,
    });
  }

  let postData;
  let reqBodySize = 0;
  if (isPost || isPut) {
    const payload = JSON.stringify({
      requestId: `req-${rev}`,
      sku: `item-${1000 + i}`,
      quantity: 1 + (i % 4),
      currency: 'USD',
      checksum: randHex(16),
    });
    postData = {
      mimeType: 'application/json; charset=utf-8',
      text: payload,
    };
    reqBodySize = Buffer.byteLength(payload, 'utf8');
  }

  const statusEntry = isPost
    ? STATUS_TABLE[i % 11 === 0 ? 10 : 6]
    : isPut
      ? STATUS_TABLE[0]
      : STATUS_TABLE[i % STATUS_TABLE.length];

  const mimeType = isAsset
    ? basePath.endsWith('.js')
      ? 'application/javascript; charset=utf-8'
      : basePath.endsWith('.css')
        ? 'text/css; charset=utf-8'
        : basePath.endsWith('.svg')
          ? 'image/svg+xml'
          : 'application/octet-stream'
    : 'application/json; charset=utf-8';

  const resHeaders = [
    { name: ':status', value: String(statusEntry.code) },
    { name: 'content-type', value: mimeType },
    { name: 'date', value: 'Thu, 16 Apr 2026 14:00:10 GMT' },
    { name: 'server', value: 'example-edge/2.4' },
    { name: 'cache-control', value: isAsset ? 'public, max-age=31536000, immutable' : 'no-cache, private' },
    { name: 'etag', value: `W/"${rev}-${randHex(10)}"` },
    { name: 'vary', value: 'Accept-Encoding, Origin' },
    { name: 'strict-transport-security', value: 'max-age=31536000; includeSubDomains' },
    { name: 'x-content-type-options', value: 'nosniff' },
    { name: 'x-request-id', value: `tr-${randHex(16)}` },
  ];

  const resCookies = [];
  if (i % 9 === 0) {
    resCookies.push({
      name: 'edge_trace',
      value: randHex(12),
      path: '/',
      domain: host,
      expires: '2026-04-17T14:00:00.000Z',
      httpOnly: true,
      secure: true,
    });
  }

  let contentText;
  let contentSize = 0;
  let resBodySize = 0;
  if (statusEntry.code !== 204 && statusEntry.code !== 304) {
    if (isAsset) {
      contentText = `/* ${basePath} ${rev} ${randHex(48)} */`;
    } else {
      contentText = JSON.stringify({
        ok: statusEntry.code < 400,
        page: pageId,
        seq: i,
        items: [
          { id: i * 10 + 1, tag: `alpha-${i % 7}`, score: (i % 50) + 1 },
          { id: i * 10 + 2, tag: `beta-${i % 9}`, score: ((i * 3) % 50) + 1 },
        ],
        trace: randHex(16),
      });
    }
    contentSize = Buffer.byteLength(contentText, 'utf8');
    resBodySize = Math.max(16, Math.floor(contentSize * 0.75));
  }

  const content = {
    size: contentSize,
    mimeType,
  };
  if (contentText !== undefined) {
    content.text = contentText;
    if (contentSize > resBodySize) {
      content.compression = contentSize - resBodySize;
    }
  }

  const cache = {};
  if (statusEntry.code === 304 || i % 12 === 0) {
    cache.beforeRequest = {
      expires: '2026-04-16T15:00:00.000Z',
      lastAccess: '2026-04-16T13:59:40.000Z',
      eTag: `W/"${rev}"`,
      hitCount: 1 + (i % 6),
    };
  }
  if (isAsset && statusEntry.code === 200 && i % 8 === 0) {
    cache.afterRequest = {
      expires: '2026-05-16T14:00:00.000Z',
      lastAccess: '2026-04-16T14:00:15.000Z',
      eTag: `W/"${rev}-cached"`,
      hitCount: 1,
    };
  }

  // Exact multiples of 0.25 ms (exact IEEE-754 binary64 floats!)
  const reusedConn = i % 3 !== 0;
  const blocked = quarterMs(1, 16);
  const dns = reusedConn ? -1.0 : quarterMs(4, 48);
  const ssl = reusedConn ? -1.0 : quarterMs(8, 60);
  const connect = reusedConn ? -1.0 : ssl + quarterMs(8, 40);
  const send = quarterMs(1, 12);
  const wait = quarterMs(20, 480);
  const receive = quarterMs(2, 120);
  const totalTime =
    blocked +
    (dns > 0 ? dns : 0) +
    (connect > 0 ? connect : 0) +
    send +
    wait +
    receive;

  const entry = {
    pageref: pageId,
    startedDateTime: formatTimestamp(pageIdx * 12, (i % 48) * 175),
    time: totalTime,
    request: {
      method,
      url,
      httpVersion,
      cookies: reqCookies,
      headers: reqHeaders,
      queryString,
      ...(postData ? { postData } : {}),
      headersSize: 180 + randInt(160),
      bodySize: reqBodySize,
    },
    response: {
      status: statusEntry.code,
      statusText: statusEntry.text,
      httpVersion,
      cookies: resCookies,
      headers: resHeaders,
      content,
      redirectURL: '',
      headersSize: 240 + randInt(180),
      bodySize: resBodySize,
    },
    cache,
    timings: {
      blocked,
      dns,
      connect,
      send,
      wait,
      receive,
      ssl,
    },
    serverIPAddress: SERVER_IPS[i % SERVER_IPS.length],
    connection: String(51000 + (i % 16)),
  };

  if (i % 4 === 0) {
    entry._resourceType = isAsset ? 'script' : 'fetch';
    entry._priority = isAsset ? 'Medium' : 'High';
  }

  entries.push(entry);
}

const har = {
  log: {
    version: '1.2',
    creator: {
      name: 'ExampleDevTools',
      version: '124.0.6367',
    },
    browser: {
      name: 'ExampleBrowser',
      version: '124.0.6367',
    },
    pages,
    entries,
  },
};

const jsonText = JSON.stringify(har);
const buf = Buffer.from(jsonText, 'utf8');
writeFileSync(OUT_PATH, buf);

const sha256 = createHash('sha256').update(buf).digest('hex');
console.log(
  `generated ${OUT_PATH}: ${buf.length} bytes (${(buf.length / 1024).toFixed(2)} KiB), ` +
    `pages=${pages.length}, entries=${entries.length}, sha256=${sha256}`
);
