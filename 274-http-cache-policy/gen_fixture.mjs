#!/usr/bin/env node
// Deterministic generator for 274-http-cache-policy benchmark fixture ("HCP1")
// + independent literal JS oracle mirroring Rust `http-cache-semantics 3.0.0`.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Mulberry32 deterministic PRNG (zero ambient clock / Math.random).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];
const HEURISTICS_F32 = [
  Math.fround(0.1),
  Math.fround(0.25),
  Math.fround(0.0),
  Math.fround(0.05),
];

const WD_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function formatImfFixdate(unixSecs) {
  const d = new Date(unixSecs * 1000);
  const wd = WD_NAMES[d.getUTCDay()];
  const day = pad2(d.getUTCDate());
  const mon = MON_NAMES[d.getUTCMonth()];
  const yr = String(d.getUTCFullYear()).padStart(4, '0');
  const hh = pad2(d.getUTCHours());
  const mm = pad2(d.getUTCMinutes());
  const ss = pad2(d.getUTCSeconds());
  return `${wd}, ${day} ${mon} ${yr} ${hh}:${mm}:${ss} GMT`;
}

// ---------------------------------------------------------------------------
// Literal JS Oracle mirroring `http-cache-semantics 3.0.0` (src/lib.rs)
// ---------------------------------------------------------------------------

const STATUS_CACHEABLE_BY_DEFAULT = new Set([200, 203, 204, 206, 300, 301, 308, 404, 405, 410, 414, 501]);
const UNDERSTOOD_STATUSES = new Set([200, 203, 204, 300, 301, 302, 303, 307, 308, 404, 405, 410, 414, 501]);
const HOP_BY_HOP = new Set([
  'date', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);
const EXCLUDED_304 = new Set(['content-length', 'content-encoding', 'transfer-encoding', 'content-range']);
const WARNING_113 = '113 - "rfc7234 5.5.4"';

function parseU64Strict(s) {
  if (!/^[0-9]+$/.test(s)) return null;
  const v = BigInt(s);
  if (v > 18446744073709551615n) return null;
  return v;
}

function parseHttpDateStrict(s) {
  const m = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat), ([0-9]{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ([0-9]{4}) ([0-9]{2}):([0-9]{2}):([0-9]{2}) (GMT|\+0000)$/.exec(s.trim());
  if (!m) return null;
  const mon = MON_NAMES.indexOf(m[3]);
  const yr = Number(m[4]);
  const day = Number(m[2]);
  const hh = Number(m[5]);
  const mm = Number(m[6]);
  const ss = Number(m[7]);
  if (hh > 23 || mm > 59 || ss > 59 || day < 1 || day > 31) return null;
  const ms = Date.UTC(yr, mon, day, hh, mm, ss);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== yr || dt.getUTCMonth() !== mon || dt.getUTCDate() !== day) return null;
  if (WD_NAMES[dt.getUTCDay()] !== m[1]) return null;
  return Math.floor(ms / 1000);
}

class HMap {
  constructor(entries = []) {
    this.map = new Map();
    for (const [k, v] of entries) this.append(k, v);
  }
  clone() {
    const out = new HMap();
    for (const [k, vals] of this.map) out.map.set(k, vals.slice());
    return out;
  }
  append(k, v) {
    const lk = k.toLowerCase();
    const arr = this.map.get(lk);
    if (arr) arr.push(v);
    else this.map.set(lk, [v]);
  }
  insert(k, v) {
    this.map.set(k.toLowerCase(), [v]);
  }
  remove(k) {
    this.map.delete(k.toLowerCase());
  }
  get(k) {
    const arr = this.map.get(k.toLowerCase());
    return arr && arr.length > 0 ? arr[0] : null;
  }
  getAll(k) {
    return this.map.get(k.toLowerCase()) || [];
  }
  contains(k) {
    return this.map.has(k.toLowerCase());
  }
  entries() {
    const out = [];
    for (const [k, vals] of this.map) {
      for (const v of vals) out.push([k, v]);
    }
    return out;
  }
}

function getAllComma(vals) {
  const out = [];
  for (const s of vals) {
    for (const part of s.split(',')) out.push(part.trim());
  }
  return out;
}

function parseCacheControlOracle(vals) {
  const cc = new Map();
  let isValid = true;
  for (const h of vals) {
    for (const part of h.split(',')) {
      if (part.trim().length === 0) continue;
      const eq = part.indexOf('=');
      const k = (eq === -1 ? part : part.slice(0, eq)).trim();
      if (k.length === 0) continue;
      const vRaw = eq === -1 ? null : part.slice(eq + 1).trim();
      if (cc.has(k)) {
        if (cc.get(k) !== vRaw) isValid = false;
      } else {
        const unq = vRaw === null ? null : vRaw.replace(/^"+|"+$/g, '');
        cc.set(k, unq);
      }
    }
  }
  if (!isValid) cc.set('must-revalidate', null);
  return cc;
}

function formatCacheControlOracle(cc) {
  const parts = [];
  for (const [k, v] of cc) {
    if (v === null) {
      parts.push(k);
    } else {
      const needsQuote = v.length === 0 || /[^A-Za-z0-9]/.test(v);
      parts.push(needsQuote ? `${k}="${v}"` : `${k}=${v}`);
    }
  }
  return parts.join(', ');
}

function copyWithoutHopByHop(inH) {
  const headers = new HMap();
  for (const [k, v] of inH.entries()) {
    if (!HOP_BY_HOP.has(k)) headers.insert(k, v);
  }
  for (const name of getAllComma(inH.getAll('connection'))) {
    if (name.length > 0) headers.remove(name);
  }
  const keptWarn = getAllComma(inH.getAll('warning')).filter(
    (w) => !w.trimStart().startsWith('1'),
  );
  const joined = keptWarn.join(', ');
  if (joined.length === 0) headers.remove('warning');
  else headers.insert('warning', joined);
  return headers;
}

function stripWeakW(s) {
  let out = s;
  while (out.startsWith('W/')) out = out.slice(2);
  return out;
}

class OraclePolicy {
  constructor(req, res, responseTime, opts) {
    this.uri = req.uri;
    this.method = req.method;
    this.status = res.status;
    this.req = req.headers.clone();
    this.res = res.headers.clone();
    this.responseTime = BigInt(responseTime);
    this.opts = opts;
    this.resCc = parseCacheControlOracle(this.res.getAll('cache-control'));
    this.reqCc = parseCacheControlOracle(this.req.getAll('cache-control'));

    if (opts.ignoreCargoCult && this.resCc.has('pre-check') && this.resCc.has('post-check')) {
      this.resCc.delete('pre-check');
      this.resCc.delete('post-check');
      this.resCc.delete('no-cache');
      this.resCc.delete('no-store');
      this.resCc.delete('must-revalidate');
      this.res.insert('cache-control', formatCacheControlOracle(this.resCc));
      this.res.remove('expires');
      this.res.remove('pragma');
    }
    if (!this.res.contains('cache-control')) {
      const pr = this.res.get('pragma');
      if (pr !== null && pr.includes('no-cache')) {
        this.resCc.set('no-cache', null);
      }
    }
  }

  hasExplicitExpiration() {
    return (
      (this.opts.shared && this.resCc.has('s-maxage')) ||
      this.resCc.has('max-age') ||
      this.res.contains('expires')
    );
  }

  allowsStoringAuthenticated() {
    return (
      this.resCc.has('must-revalidate') ||
      this.resCc.has('public') ||
      this.resCc.has('s-maxage')
    );
  }

  isStorable() {
    return (
      !this.reqCc.has('no-store') &&
      (this.method === 'GET' ||
        this.method === 'HEAD' ||
        (this.method === 'POST' && this.hasExplicitExpiration())) &&
      UNDERSTOOD_STATUSES.has(this.status) &&
      !this.resCc.has('no-store') &&
      (!this.opts.shared || !this.resCc.has('private')) &&
      (!this.opts.shared || !this.req.contains('authorization') || this.allowsStoringAuthenticated()) &&
      (this.res.contains('expires') ||
        this.resCc.has('max-age') ||
        (this.opts.shared && this.resCc.has('s-maxage')) ||
        this.resCc.has('public') ||
        STATUS_CACHEABLE_BY_DEFAULT.has(this.status))
    );
  }

  ageHeaderValue() {
    const raw = this.res.get('age');
    if (raw === null) return 0n;
    return parseU64Strict(raw) ?? 0n;
  }

  age(now) {
    const n = BigInt(now);
    const resident = n >= this.responseTime ? n - this.responseTime : 0n;
    return this.ageHeaderValue() + resident;
  }

  rawServerDate() {
    const raw = this.res.get('date');
    if (raw !== null) {
      const ts = parseHttpDateStrict(raw);
      if (ts !== null && ts >= 0) return BigInt(ts);
    }
    return this.responseTime;
  }

  maxAge() {
    if (!this.isStorable() || this.resCc.has('no-cache')) return 0n;
    if (
      this.opts.shared &&
      this.res.contains('set-cookie') &&
      !this.resCc.has('public') &&
      !this.resCc.has('immutable')
    ) {
      return 0n;
    }
    const firstVary = this.res.get('vary');
    if (firstVary !== null && firstVary.trim() === '*') return 0n;

    if (this.opts.shared) {
      if (this.resCc.has('proxy-revalidate')) return 0n;
      const sm = this.resCc.get('s-maxage');
      if (sm !== undefined && sm !== null) return parseU64Strict(sm) ?? 0n;
    }
    const ma = this.resCc.get('max-age');
    if (ma !== undefined && ma !== null) return parseU64Strict(ma) ?? 0n;

    const defaultMinTtl = this.resCc.has('immutable') ? BigInt(this.opts.immutableMinTtlSecs) : 0n;
    const serverDate = this.rawServerDate();

    const expRaw = this.res.get('expires');
    if (expRaw !== null) {
      const ts = parseHttpDateStrict(expRaw);
      if (ts === null) return 0n;
      const exp = BigInt(Math.max(0, ts));
      const delta = exp >= serverDate ? exp - serverDate : 0n;
      return defaultMinTtl > delta ? defaultMinTtl : delta;
    }

    const lmRaw = this.res.get('last-modified');
    if (lmRaw !== null) {
      const ts = parseHttpDateStrict(lmRaw);
      if (ts !== null) {
        const lm = BigInt(Math.max(0, ts));
        if (serverDate >= lm) {
          const diff = Number(serverDate - lm);
          const secsLeft = Math.trunc(diff * this.opts.cacheHeuristic);
          const h = BigInt(Math.max(0, secsLeft));
          return defaultMinTtl > h ? defaultMinTtl : h;
        }
      }
    }
    return defaultMinTtl;
  }

  timeToLive(now) {
    const ma = this.maxAge();
    const a = this.age(now);
    return ma > a ? ma - a : 0n;
  }

  isStale(now) {
    return this.maxAge() <= this.age(now);
  }

  varyMatches(req) {
    for (const name of getAllComma(this.res.getAll('vary'))) {
      if (name === '*') return false;
      const lower = name.trim().toLowerCase();
      if (lower.length === 0) continue;
      if (req.headers.get(lower) !== this.req.get(lower)) return false;
    }
    return true;
  }

  requestMatches(req) {
    const matches =
      req.uri === this.uri &&
      this.req.get('host') === req.headers.get('host') &&
      this.varyMatches(req);
    const exact = matches && this.method === req.method;
    return [exact, exact || req.method === 'HEAD'];
  }

  satisfiesWithoutRevalidation(reqHeaders, now) {
    const reqCc = parseCacheControlOracle(reqHeaders.getAll('cache-control'));
    const pr = reqHeaders.get('pragma');
    if (reqCc.has('no-cache') || (pr !== null && pr.includes('no-cache'))) return false;

    const rma = reqCc.get('max-age');
    if (rma !== undefined && rma !== null) {
      const parsed = parseU64Strict(rma);
      if (parsed !== null && this.age(now) > parsed) return false;
    }
    const rmf = reqCc.get('min-fresh');
    if (rmf !== undefined && rmf !== null) {
      const parsed = parseU64Strict(rmf);
      if (parsed !== null && this.timeToLive(now) < parsed) return false;
    }
    if (this.isStale(now)) {
      const hasMs = reqCc.has('max-stale');
      const msRaw = reqCc.get('max-stale');
      const msVal = msRaw !== undefined && msRaw !== null ? parseU64Strict(msRaw) : null;
      const allows =
        !this.resCc.has('must-revalidate') &&
        hasMs &&
        (msVal === null || msVal > this.age(now) - this.maxAge());
      if (!allows) return false;
    }
    return true;
  }

  cachedResponse(now) {
    const headers = copyWithoutHopByHop(this.res);
    const age = this.age(now);
    const day = 86400n;
    if (age > day && !this.hasExplicitExpiration() && this.maxAge() > day) {
      headers.append('warning', WARNING_113);
    }
    headers.insert('age', age.toString());
    headers.insert('date', formatImfFixdate(Number(now)));
    return { status: this.status, headers };
  }

  revalidationRequest(req) {
    const headers = copyWithoutHopByHop(req.headers);
    headers.remove('if-range');
    if (!this.isStorable()) {
      headers.remove('if-none-match');
      headers.remove('if-modified-since');
      return { method: this.method, uri: this.uri, headers };
    }
    const etag = this.res.get('etag');
    if (etag !== null) {
      const existing = getAllComma(headers.getAll('if-none-match'));
      headers.insert('if-none-match', [...existing, etag].join(', '));
    }
    const forbidsWeak =
      this.method !== 'GET' ||
      headers.contains('accept-ranges') ||
      headers.contains('if-match') ||
      headers.contains('if-unmodified-since');
    if (forbidsWeak) {
      headers.remove('if-modified-since');
      const strong = getAllComma(headers.getAll('if-none-match')).filter(
        (t) => !t.trimStart().startsWith('W/'),
      );
      if (strong.length === 0) headers.remove('if-none-match');
      else headers.insert('if-none-match', strong.join(', '));
    } else if (!headers.contains('if-modified-since')) {
      const lm = this.res.get('last-modified');
      if (lm !== null) headers.insert('if-modified-since', lm);
    }
    return { method: this.method, uri: this.uri, headers };
  }

  beforeRequest(req, now) {
    const [matches, mayRevalidate] = this.requestMatches(req);
    if (matches && this.satisfiesWithoutRevalidation(req.headers, now)) {
      return { fresh: true, response: this.cachedResponse(now) };
    }
    if (mayRevalidate) {
      return { fresh: false, matches, request: this.revalidationRequest(req) };
    }
    return { fresh: false, matches, request: { method: this.method, uri: this.uri, headers: req.headers.clone() } };
  }

  afterResponse(req, res, revalTime) {
    const oldEtag = this.res.get('etag')?.trim() ?? null;
    const oldLm = this.res.get('last-modified')?.trim() ?? null;
    const newEtag = res.headers.get('etag')?.trim() ?? null;
    const newLm = res.headers.get('last-modified')?.trim() ?? null;

    let matches = false;
    if (res.status !== 304) {
      matches = false;
    } else if (newEtag !== null && !newEtag.startsWith('W/')) {
      matches = (oldEtag !== null ? stripWeakW(oldEtag) : null) === newEtag;
    } else if (oldEtag !== null && newEtag !== null) {
      matches = stripWeakW(oldEtag) === stripWeakW(newEtag);
    } else if (oldLm !== null) {
      matches = oldLm === newLm;
    } else if (oldEtag === null && newEtag === null && oldLm === null && newLm === null) {
      matches = true;
    }

    let status = res.status;
    let mergedHeaders;
    if (matches) {
      mergedHeaders = new HMap();
      for (const [k, oldVal] of this.res.entries()) {
        const nv = res.headers.get(k);
        if (nv !== null && !EXCLUDED_304.has(k)) mergedHeaders.insert(k, nv);
        else mergedHeaders.insert(k, oldVal);
      }
      status = this.status;
    } else {
      mergedHeaders = res.headers.clone();
    }

    const newPolicy = new OraclePolicy(req, { status, headers: mergedHeaders }, revalTime, this.opts);
    const newResponse = newPolicy.cachedResponse(revalTime);
    return { notModified: matches && res.status === 304, policy: newPolicy, response: newResponse };
  }
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Parity Hasher (exact match with Blood & Rust kernels)
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const U64_MASK = (1n << 64n) - 1n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & U64_MASK)) * FNV_PRIME) & U64_MASK;
}

function foldBytes(h, str) {
  const buf = Buffer.from(str, 'utf8');
  h = mix(h, BigInt(buf.length));
  for (let i = 0; i < buf.length; i++) {
    h = mix(h, BigInt(buf[i]));
  }
  return h;
}

function foldOptHeader(h, hmap, name) {
  const v = hmap.get(name);
  if (v === null) return mix(h, 0n);
  h = mix(h, 1n);
  return foldBytes(h, v);
}

function foldDatePrefix25(h, hmap) {
  const v = hmap.get('date');
  if (v === null || v.length < 25) return mix(h, 0n);
  h = mix(h, 1n);
  return foldBytes(h, v.slice(0, 25));
}

function foldWarnings(h, hmap) {
  const all = hmap.getAll('warning');
  h = mix(h, BigInt(all.length));
  for (const w of all) h = foldBytes(h, w);
  return h;
}

function oracleHashAll(scenarios) {
  let h = FNV_OFFSET;
  let freshCount = 0n;
  let staleCount = 0n;
  let revalNotMod = 0n;
  let revalMod = 0n;

  for (const sc of scenarios) {
    const opts = {
      shared: sc.shared,
      cacheHeuristic: HEURISTICS_F32[sc.heuristicCode],
      immutableMinTtlSecs: sc.immTtlHours * 3600,
      ignoreCargoCult: sc.ignoreCargoCult,
    };
    const req1 = { method: METHODS[sc.req1.method], uri: sc.req1.uri, headers: new HMap(sc.req1.headers) };
    const res1 = { status: sc.res1.status, headers: new HMap(sc.res1.headers) };
    const req2 = { method: METHODS[sc.req2.method], uri: sc.req2.uri, headers: new HMap(sc.req2.headers) };

    const p = new OraclePolicy(req1, res1, sc.responseTime, opts);
    h = mix(h, p.isStorable() ? 1n : 0n);
    h = mix(h, p.age(sc.now));
    h = mix(h, p.timeToLive(sc.now));
    h = mix(h, p.isStale(sc.now) ? 1n : 0n);

    const br = p.beforeRequest(req2, sc.now);
    if (br.fresh) {
      freshCount += 1n;
      h = mix(h, 0x11n);
      h = mix(h, BigInt(br.response.status));
      h = foldOptHeader(h, br.response.headers, 'age');
      h = foldDatePrefix25(h, br.response.headers);
      h = foldWarnings(h, br.response.headers);
      h = foldOptHeader(h, br.response.headers, 'etag');
      h = foldOptHeader(h, br.response.headers, 'vary');
      h = foldOptHeader(h, br.response.headers, 'x-keep');
      let hopMask = 0n;
      if (br.response.headers.contains('connection')) hopMask |= 1n;
      if (br.response.headers.contains('keep-alive')) hopMask |= 2n;
      if (br.response.headers.contains('te')) hopMask |= 4n;
      if (br.response.headers.contains('transfer-encoding')) hopMask |= 8n;
      if (br.response.headers.contains('x-hop')) hopMask |= 16n;
      h = mix(h, hopMask);
    } else {
      staleCount += 1n;
      h = mix(h, br.matches ? 0x22n : 0x20n);
      h = foldOptHeader(h, br.request.headers, 'if-none-match');
      h = foldOptHeader(h, br.request.headers, 'if-modified-since');
      h = mix(h, br.request.headers.contains('if-range') ? 1n : 0n);
      h = mix(h, br.request.headers.contains('connection') ? 1n : 0n);
      h = mix(h, br.request.headers.contains('keep-alive') ? 1n : 0n);
      h = mix(h, br.request.headers.contains('x-hop') ? 1n : 0n);
      h = foldOptHeader(h, br.request.headers, 'x-client');
    }

    if (sc.res2 !== null) {
      const res2 = { status: sc.res2.status, headers: new HMap(sc.res2.headers) };
      const ar = p.afterResponse(req2, res2, sc.revalTime);
      if (ar.notModified) {
        revalNotMod += 1n;
        h = mix(h, 0x31n);
      } else {
        revalMod += 1n;
        h = mix(h, 0x30n);
      }
      h = mix(h, BigInt(ar.response.status));
      h = mix(h, ar.policy.isStorable() ? 1n : 0n);
      const tCheck = sc.revalTime + 15;
      h = mix(h, ar.policy.age(tCheck));
      h = mix(h, ar.policy.timeToLive(tCheck));
      h = mix(h, ar.policy.isStale(tCheck) ? 1n : 0n);
      h = foldOptHeader(h, ar.response.headers, 'age');
      h = foldDatePrefix25(h, ar.response.headers);
      h = foldOptHeader(h, ar.response.headers, 'etag');
      h = foldOptHeader(h, ar.response.headers, 'content-length');
      h = foldOptHeader(h, ar.response.headers, 'content-encoding');
      h = foldOptHeader(h, ar.response.headers, 'x-version');
      h = foldWarnings(h, ar.response.headers);
    }
  }

  h = mix(h, BigInt(scenarios.length));
  h = mix(h, freshCount);
  h = mix(h, staleCount);
  h = mix(h, revalNotMod);
  h = mix(h, revalMod);
  if (h === REJECTED) h ^= 1n;
  return { hash: h, freshCount, staleCount, revalNotMod, revalMod };
}

// ---------------------------------------------------------------------------
// Deterministic Scenario Corpus Generator (500 rich RFC 9111 scenarios)
// ---------------------------------------------------------------------------

const rng = mulberry32(0x274c_a11e);
const pick = (arr) => arr[rng() % arr.length];
const randRange = (lo, hi) => lo + (rng() % (hi - lo + 1));

const HOSTS = ['cdn.example.com', 'api.example.org', 'static.acme.test', 'edge.shop.example'];
const PATHS = [
  '/assets/app.bundle.js',
  '/assets/theme.css',
  '/api/v2/catalog?page=1&limit=20',
  '/api/v2/products/sku-9821',
  '/images/hero-2048.webp',
  '/feed/latest.json',
  '/docs/rfc9111/index.html',
  '/v1/search?q=cache&sort=pop',
];
const ENCODINGS = ['gzip', 'br', 'gzip, deflate', 'zstd'];
const LANGS = ['en-US', 'pt-BR', 'es-ES', 'ja-JP'];
const BASE_TS = 1_700_000_000;

function makeScenarios() {
  const scenarios = [];

  // 1. 20 canonical edge-case scenarios covering every tricky RFC 9111 rule
  const t0 = BASE_TS;
  // 1.1 Basic shared CDN s-maxage hit + hop-by-hop + Connection nominated strip
  scenarios.push({
    shared: true, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
    responseTime: t0, now: t0 + 120, revalTime: 0,
    req1: { method: 0, uri: '/assets/app.bundle.js', headers: [['host', 'cdn.example.com'], ['accept-encoding', 'br']] },
    res1: {
      status: 200,
      headers: [
        ['cache-control', 'public, max-age=60, s-maxage=600'],
        ['vary', 'Accept-Encoding'],
        ['etag', '"cdn-v1"'],
        ['connection', 'keep-alive, x-hop'],
        ['keep-alive', 'timeout=5'],
        ['te', 'trailers'],
        ['x-hop', 'internal-secret'],
        ['x-keep', 'public-ok'],
        ['warning', '110 - "stale", 299 - "origin-note"'],
      ],
    },
    req2: { method: 0, uri: '/assets/app.bundle.js', headers: [['host', 'cdn.example.com'], ['accept-encoding', 'br']] },
    res2: null,
  });

  // 1.2 Last-Modified 10% heuristic > 24h with age > 24h -> Warning 113!
  scenarios.push({
    shared: true, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
    responseTime: t0, now: t0 + 95_000, revalTime: 0,
    req1: { method: 0, uri: '/images/hero-2048.webp', headers: [['host', 'static.acme.test']] },
    res1: {
      status: 200,
      headers: [
        ['date', formatImfFixdate(t0)],
        ['last-modified', formatImfFixdate(t0 - 100 * 86400)],
        ['etag', '"img-100d"'],
        ['x-keep', 'heuristic-113'],
      ],
    },
    req2: { method: 0, uri: '/images/hero-2048.webp', headers: [['host', 'static.acme.test']] },
    res2: null,
  });

  // 1.3 PHP cargo-cult stripped when ignore_cargo_cult=true
  scenarios.push({
    shared: true, ignoreCargoCult: true, heuristicCode: 0, immTtlHours: 24,
    responseTime: t0, now: t0 + 50, revalTime: 0,
    req1: { method: 0, uri: '/docs/rfc9111/index.html', headers: [['host', 'cdn.example.com']] },
    res1: {
      status: 200,
      headers: [
        ['cache-control', 'no-store, no-cache, must-revalidate, post-check=0, pre-check=0'],
        ['pragma', 'no-cache'],
        ['expires', 'Thu, 19 Nov 1981 08:52:00 GMT'],
        ['date', formatImfFixdate(t0)],
        ['last-modified', formatImfFixdate(t0 - 50_000)],
        ['x-keep', 'cargo-rescued'],
      ],
    },
    req2: { method: 0, uri: '/docs/rfc9111/index.html', headers: [['host', 'cdn.example.com']] },
    res2: null,
  });

  // 1.4 304 Not Modified with strong ETag preserving content-length & content-encoding
  scenarios.push({
    shared: true, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
    responseTime: t0, now: t0 + 500, revalTime: t0 + 502,
    req1: { method: 0, uri: '/assets/theme.css', headers: [['host', 'cdn.example.com']] },
    res1: {
      status: 200,
      headers: [
        ['cache-control', 'public, max-age=120'],
        ['etag', '"css-v1"'],
        ['last-modified', formatImfFixdate(t0 - 3600)],
        ['content-length', '18432'],
        ['content-encoding', 'br'],
        ['x-version', '1'],
      ],
    },
    req2: {
      method: 0, uri: '/assets/theme.css',
      headers: [['host', 'cdn.example.com'], ['if-range', '"old"'], ['x-client', 'edge-1']],
    },
    res2: {
      status: 304,
      headers: [
        ['cache-control', 'public, max-age=900'],
        ['etag', '"css-v1"'],
        ['content-length', '0'],
        ['content-encoding', 'identity'],
        ['x-version', '2'],
      ],
    },
  });

  // 1.5 HEAD against cached GET -> matches=false, attaches If-None-Match
  scenarios.push({
    shared: true, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
    responseTime: t0, now: t0 + 10, revalTime: 0,
    req1: { method: 0, uri: '/feed/latest.json', headers: [['host', 'api.example.org']] },
    res1: {
      status: 200,
      headers: [['cache-control', 'public, max-age=300'], ['etag', '"feed-7"']],
    },
    req2: { method: 1, uri: '/feed/latest.json', headers: [['host', 'api.example.org'], ['x-client', 'probe']] },
    res2: null,
  });

  // 1.6 Conflicting duplicate max-age raises must-revalidate, blocking max-stale
  scenarios.push({
    shared: true, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
    responseTime: t0, now: t0 + 90, revalTime: 0,
    req1: { method: 0, uri: '/api/v2/catalog?page=1&limit=20', headers: [['host', 'api.example.org']] },
    res1: {
      status: 200,
      headers: [['cache-control', 'max-age=60, max-age=120'], ['etag', '"dup-1"']],
    },
    req2: {
      method: 0, uri: '/api/v2/catalog?page=1&limit=20',
      headers: [['host', 'api.example.org'], ['cache-control', 'max-stale=60']],
    },
    res2: null,
  });

  // 1.7 Weak validators stripped when request contains If-Match
  scenarios.push({
    shared: true, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
    responseTime: t0, now: t0 + 200, revalTime: t0 + 201,
    req1: { method: 0, uri: '/api/v2/products/sku-9821', headers: [['host', 'api.example.org']] },
    res1: {
      status: 200,
      headers: [
        ['cache-control', 'public, max-age=60'],
        ['etag', 'W/"weak-sku"'],
        ['last-modified', formatImfFixdate(t0 - 7200)],
        ['content-length', '512'],
        ['x-version', 'v1'],
      ],
    },
    req2: {
      method: 0, uri: '/api/v2/products/sku-9821',
      headers: [['host', 'api.example.org'], ['if-match', '"strong-req"'], ['if-none-match', '"strong-prev"']],
    },
    res2: {
      status: 304,
      headers: [['etag', '"weak-sku"'], ['cache-control', 'public, max-age=300'], ['x-version', 'v2']],
    },
  });

  // 1.8 Private cache with Authorization + Set-Cookie + private + s-maxage ignored
  scenarios.push({
    shared: false, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
    responseTime: t0, now: t0 + 40, revalTime: 0,
    req1: { method: 0, uri: '/api/v2/products/sku-9821', headers: [['host', 'api.example.org'], ['authorization', 'Bearer tok']] },
    res1: {
      status: 200,
      headers: [
        ['cache-control', 'private, max-age=180, s-maxage=10, proxy-revalidate'],
        ['set-cookie', 'sid=xyz'],
        ['x-keep', 'private-hit'],
      ],
    },
    req2: { method: 0, uri: '/api/v2/products/sku-9821', headers: [['host', 'api.example.org'], ['authorization', 'Bearer tok']] },
    res2: null,
  });

  // 1.9 Shared cache Set-Cookie without public -> max_age=0 (stale)
  scenarios.push({
    shared: true, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
    responseTime: t0, now: t0 + 5, revalTime: 0,
    req1: { method: 0, uri: '/feed/latest.json', headers: [['host', 'api.example.org']] },
    res1: {
      status: 200,
      headers: [['cache-control', 'max-age=600'], ['set-cookie', 'track=1'], ['etag', '"ck1"']],
    },
    req2: { method: 0, uri: '/feed/latest.json', headers: [['host', 'api.example.org']] },
    res2: null,
  });

  // 1.10 Vary: * forces max_age=0 and never matches
  scenarios.push({
    shared: true, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
    responseTime: t0, now: t0 + 5, revalTime: 0,
    req1: { method: 0, uri: '/v1/search?q=cache&sort=pop', headers: [['host', 'api.example.org']] },
    res1: {
      status: 200,
      headers: [['cache-control', 'public, max-age=600'], ['vary', '*'], ['etag', '"star"']],
    },
    req2: { method: 0, uri: '/v1/search?q=cache&sort=pop', headers: [['host', 'api.example.org']] },
    res2: null,
  });

  // 2. Generate 490 deterministic realistic scenarios across all 6 workload profiles
  const TOTAL = 500;
  while (scenarios.length < TOTAL) {
    const idx = scenarios.length;
    const roll = rng() % 100;
    const host = pick(HOSTS);
    const path = pick(PATHS);
    const enc1 = pick(ENCODINGS);
    const lang1 = pick(LANGS);
    const respTime = BASE_TS + randRange(0, 40_000_000);
    const hasReval = roll >= 78; // ~22% include full after_response revalidation

    if (roll < 26) {
      // Profile A: Shared CDN fresh & stale hits with Vary, Age, hop-by-hop, warnings
      const ma = randRange(30, 3600);
      const sma = randRange(60, 7200);
      const initAge = rng() % 3 === 0 ? randRange(0, 120) : 0;
      const elapsed = rng() % 3 === 0 ? sma + randRange(5, 300) : randRange(0, Math.max(1, sma - initAge - 1));
      const req1Hdrs = [['host', host], ['accept-encoding', enc1], ['accept-language', lang1]];
      const varyHdr = rng() % 2 === 0 ? 'Accept-Encoding' : 'Accept-Encoding, Accept-Language';
      const res1Hdrs = [
        ['cache-control', rng() % 2 === 0 ? `public, max-age=${ma}, s-maxage=${sma}` : `public, max-age=${ma}, immutable`],
        ['date', formatImfFixdate(respTime)],
        ['vary', varyHdr],
        ['etag', `"cdn-${idx}"`],
        ['x-keep', `v-${idx}`],
      ];
      if (initAge > 0) res1Hdrs.push(['age', String(initAge)]);
      if (rng() % 2 === 0) {
        res1Hdrs.push(['connection', 'keep-alive, x-hop']);
        res1Hdrs.push(['keep-alive', 'timeout=15']);
        res1Hdrs.push(['x-hop', `drop-${idx}`]);
      }
      if (rng() % 4 === 0) {
        res1Hdrs.push(['warning', '110 - "Response is Stale", 299 - "CDN-Note"']);
      }
      const varyMismatch = rng() % 6 === 0;
      const req2Hdrs = [
        ['host', host],
        ['accept-encoding', varyMismatch ? (enc1 === 'br' ? 'gzip' : 'br') : enc1],
        ['accept-language', lang1],
        ['x-client', `c-${idx}`],
      ];
      scenarios.push({
        shared: true, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
        responseTime: respTime, now: respTime + elapsed, revalTime: 0,
        req1: { method: 0, uri: path, headers: req1Hdrs },
        res1: { status: 200, headers: res1Hdrs },
        req2: { method: 0, uri: path, headers: req2Hdrs },
        res2: null,
      });
    } else if (roll < 42) {
      // Profile B: Private browser cache (private, Authorization, Set-Cookie, s-maxage ignored)
      const ma = randRange(60, 1800);
      const sma = randRange(10, 60);
      const elapsed = rng() % 3 === 0 ? ma + randRange(1, 200) : randRange(0, ma - 1);
      const req1Hdrs = [['host', host], ['authorization', `Bearer tok-${idx}`]];
      const res1Hdrs = [
        ['cache-control', rng() % 2 === 0 ? `private, max-age=${ma}, s-maxage=${sma}` : `private, proxy-revalidate, max-age=${ma}`],
        ['set-cookie', `session=s${idx}`],
        ['etag', `W/"priv-${idx}"`],
        ['last-modified', formatImfFixdate(respTime - 3600)],
        ['x-keep', `priv-${idx}`],
      ];
      scenarios.push({
        shared: false, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
        responseTime: respTime, now: respTime + elapsed, revalTime: 0,
        req1: { method: 0, uri: path, headers: req1Hdrs },
        res1: { status: 200, headers: res1Hdrs },
        req2: { method: 0, uri: path, headers: [['host', host], ['authorization', `Bearer tok-${idx}`], ['x-client', 'browser']] },
        res2: null,
      });
    } else if (roll < 58) {
      // Profile C: Expires + Last-Modified heuristic + immutable + Warning 113
      const hCode = rng() % 4;
      const mode = rng() % 4;
      const skew = randRange(0, 600);
      const res1Hdrs = [['date', formatImfFixdate(respTime - skew)], ['x-keep', `h-${idx}`]];
      let elapsed = randRange(10, 120_000);
      if (mode === 0) {
        // Valid future Expires
        const expDelta = randRange(300, 86400);
        res1Hdrs.push(['expires', formatImfFixdate(respTime - skew + expDelta)]);
        elapsed = rng() % 2 === 0 ? randRange(0, expDelta - 1) : expDelta + randRange(10, 500);
      } else if (mode === 1) {
        // Invalid Expires: 0
        res1Hdrs.push(['expires', '0']);
        res1Hdrs.push(['etag', `"exp0-${idx}"`]);
        elapsed = randRange(0, 60);
      } else if (mode === 2) {
        // Last-Modified heuristic (some > 24h triggering Warning 113!)
        const lmAge = rng() % 2 === 0 ? randRange(15, 120) * 86400 : randRange(3600, 86400);
        res1Hdrs.push(['last-modified', formatImfFixdate(respTime - skew - lmAge)]);
        elapsed = rng() % 2 === 0 ? 90_000 : randRange(10, 10_000);
      } else {
        // immutable with custom TTL hours
        res1Hdrs.push(['cache-control', 'immutable']);
        res1Hdrs.push(['etag', `"imm-${idx}"`]);
        elapsed = randRange(10, 100_000);
      }
      scenarios.push({
        shared: true, ignoreCargoCult: false, heuristicCode: hCode, immTtlHours: pick([1, 12, 24, 168]),
        responseTime: respTime, now: respTime + elapsed, revalTime: 0,
        req1: { method: 0, uri: path, headers: [['host', host]] },
        res1: { status: 200, headers: res1Hdrs },
        req2: { method: 0, uri: path, headers: [['host', host]] },
        res2: null,
      });
    } else if (roll < 70) {
      // Profile D: Request constraints (max-age, min-fresh, max-stale, no-cache, Pragma, URI/Host mismatch, cargo-cult)
      const kind = rng() % 7;
      const ma = 300;
      const req1Hdrs = [['host', host]];
      const res1Hdrs = [
        ['cache-control', kind === 5 ? `max-age=${ma}, must-revalidate` : `public, max-age=${ma}`],
        ['etag', `"reqc-${idx}"`],
        ['last-modified', formatImfFixdate(respTime - 86400)],
        ['x-keep', `rc-${idx}`],
      ];
      let req2Hdrs = [['host', host], ['x-client', `rc-${idx}`]];
      let req2Uri = path;
      let req2Method = 0;
      let elapsed = 100;
      let ignoreCargo = false;
      if (kind === 0) {
        req2Hdrs.push(['cache-control', rng() % 2 === 0 ? 'max-age=50' : 'max-age=150']);
      } else if (kind === 1) {
        req2Hdrs.push(['cache-control', rng() % 2 === 0 ? 'min-fresh=250' : 'min-fresh=150']);
      } else if (kind === 2) {
        elapsed = 350; // stale by 50s
        req2Hdrs.push(['cache-control', rng() % 2 === 0 ? 'max-stale=100' : 'max-stale=40']);
      } else if (kind === 3) {
        req2Hdrs.push(rng() % 2 === 0 ? ['cache-control', 'no-cache'] : ['pragma', 'no-cache']);
      } else if (kind === 4) {
        // URI or Host mismatch (passthrough)
        if (rng() % 2 === 0) req2Uri = '/different/resource';
        else req2Hdrs = [['host', 'other.invalid'], ['connection', 'keep-alive'], ['x-client', 'pass']];
      } else if (kind === 5) {
        elapsed = 350;
        req2Hdrs.push(['cache-control', 'max-stale']);
      } else {
        // HEAD revalidation or cargo-cult
        if (rng() % 2 === 0) {
          req2Method = 1; // HEAD
        } else {
          ignoreCargo = true;
          res1Hdrs[0] = ['cache-control', 'public, no-store, no-cache, must-revalidate, pre-check=0, post-check=0'];
          res1Hdrs.push(['expires', '0']);
          res1Hdrs.push(['pragma', 'no-cache']);
          elapsed = 1000;
        }
      }
      scenarios.push({
        shared: true, ignoreCargoCult: ignoreCargo, heuristicCode: 0, immTtlHours: 24,
        responseTime: respTime, now: respTime + elapsed, revalTime: 0,
        req1: { method: 0, uri: path, headers: req1Hdrs },
        res1: { status: 200, headers: res1Hdrs },
        req2: { method: req2Method, uri: req2Uri, headers: req2Hdrs },
        res2: null,
      });
    } else if (!hasReval) {
      // Profile E: Non-storable policies (no-store, private shared, auth shared, 206/500/302, PUT/POST)
      const kind = rng() % 6;
      let m1 = 0;
      let st1 = 200;
      const req1Hdrs = [['host', host]];
      const res1Hdrs = [['etag', `"ns-${idx}"`]];
      if (kind === 0) {
        res1Hdrs.push(['cache-control', 'no-store, max-age=3600']);
      } else if (kind === 1) {
        req1Hdrs.push(['cache-control', 'no-store']);
        res1Hdrs.push(['cache-control', 'public, max-age=3600']);
      } else if (kind === 2) {
        res1Hdrs.push(['cache-control', 'private, max-age=3600']);
      } else if (kind === 3) {
        req1Hdrs.push(['authorization', 'Bearer secret']);
        res1Hdrs.push(['cache-control', 'max-age=600']);
      } else if (kind === 4) {
        st1 = pick([206, 302, 401, 403, 500, 503]);
        if (st1 !== 302) res1Hdrs.push(['cache-control', 'public, max-age=600']);
      } else {
        m1 = pick([2, 3, 4]); // POST without expiry, PUT, DELETE
        if (m1 !== 2) res1Hdrs.push(['cache-control', 'public, max-age=600']);
      }
      scenarios.push({
        shared: true, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
        responseTime: respTime, now: respTime + 10, revalTime: 0,
        req1: { method: m1, uri: path, headers: req1Hdrs },
        res1: { status: st1, headers: res1Hdrs },
        req2: { method: m1, uri: path, headers: [['host', host], ['if-none-match', '"c-old"']] },
        res2: null,
      });
    } else {
      // Profile F: Full `after_response` revalidation round-trips (304 NotModified + 304 mismatch + 200 Modified)
      const rKind = rng() % 6;
      const elapsed = randRange(300, 900);
      const revalTime = respTime + elapsed + randRange(1, 5);
      const lm = formatImfFixdate(respTime - 7200);
      const req1Hdrs = [['host', host], ['accept-encoding', enc1]];
      const req2Hdrs = [['host', host], ['accept-encoding', enc1], ['x-client', `rv-${idx}`]];
      if (rng() % 3 === 0) req2Hdrs.push(['if-range', '"old-range"']);
      if (rng() % 4 === 0) req2Hdrs.push(['accept-ranges', 'bytes']);
      if (rng() % 4 === 1) req2Hdrs.push(['if-none-match', '"client-prev"']);

      const res1Hdrs = [
        ['cache-control', 'public, max-age=120'],
        ['date', formatImfFixdate(respTime)],
        ['content-length', String(1024 + (idx * 17) % 65536)],
        ['content-encoding', enc1 === 'br' ? 'br' : 'gzip'],
        ['x-version', 'v1'],
      ];
      let res2Status = 304;
      let res2Hdrs = [];

      if (rKind === 0) {
        // Strong ETag 304 match
        res1Hdrs.push(['etag', `"rv-${idx}"`]);
        res2Hdrs = [
          ['etag', `"rv-${idx}"`],
          ['cache-control', 'public, max-age=1200'],
          ['date', formatImfFixdate(revalTime)],
          ['content-length', '0'],
          ['content-encoding', 'identity'],
          ['x-version', 'v2'],
        ];
      } else if (rKind === 1) {
        // Weak stored ETag vs strong 304 ETag -> match
        res1Hdrs.push(['etag', `W/"rv-${idx}"`]);
        res2Hdrs = [
          ['etag', `"rv-${idx}"`],
          ['cache-control', 'public, max-age=600'],
          ['x-version', 'v2-w'],
        ];
      } else if (rKind === 2) {
        // Last-Modified only 304 match
        res1Hdrs.push(['last-modified', lm]);
        res2Hdrs = [
          ['last-modified', lm],
          ['cache-control', 'public, max-age=450'],
          ['x-version', 'v2-lm'],
        ];
      } else if (rKind === 3) {
        // Validatorless 304 match
        res2Hdrs = [
          ['cache-control', 'public, max-age=300'],
          ['x-version', 'v2-none'],
        ];
      } else if (rKind === 4) {
        // 304 mismatched ETag -> Modified!
        res1Hdrs.push(['etag', `"rv-${idx}-old"`]);
        res2Hdrs = [
          ['etag', `"rv-${idx}-new"`],
          ['cache-control', 'public, max-age=600'],
          ['x-version', 'v2-mismatch'],
        ];
      } else {
        // 200 OK full replacement -> Modified!
        res1Hdrs.push(['etag', `"rv-${idx}-old"`]);
        res2Status = 200;
        res2Hdrs = [
          ['etag', `"rv-${idx}-fresh"`],
          ['cache-control', 'public, max-age=1800'],
          ['content-length', '4096'],
          ['content-encoding', 'br'],
          ['x-version', 'v3-200'],
          ['warning', '110 - "drop", 299 - "new-body"'],
        ];
      }

      scenarios.push({
        shared: true, ignoreCargoCult: false, heuristicCode: 0, immTtlHours: 24,
        responseTime: respTime, now: respTime + elapsed, revalTime,
        req1: { method: 0, uri: path, headers: req1Hdrs },
        res1: { status: 200, headers: res1Hdrs },
        req2: { method: 0, uri: path, headers: req2Hdrs },
        res2: { status: res2Status, headers: res2Hdrs },
      });
    }
  }

  return scenarios;
}

// ---------------------------------------------------------------------------
// Binary Serializer ("HCP1")
// ---------------------------------------------------------------------------

function serializeFixture(scenarios) {
  const chunks = [];
  const pushU8 = (v) => { const b = Buffer.alloc(1); b.writeUInt8(v, 0); chunks.push(b); };
  const pushU16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v, 0); chunks.push(b); };
  const pushU32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v, 0); chunks.push(b); };
  const pushU64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); chunks.push(b); };
  const pushStr = (s) => chunks.push(Buffer.from(s, 'utf8'));

  const pushHeaders = (hdrs) => {
    pushU8(hdrs.length);
    for (const [k, v] of hdrs) {
      const kb = Buffer.from(k, 'utf8');
      const vb = Buffer.from(v, 'utf8');
      pushU8(kb.length);
      pushU16(vb.length);
      chunks.push(kb, vb);
    }
  };
  const pushReq = (r) => {
    pushU8(r.method);
    const ub = Buffer.from(r.uri, 'utf8');
    pushU16(ub.length);
    chunks.push(ub);
    pushHeaders(r.headers);
  };
  const pushRes = (r) => {
    pushU16(r.status);
    pushHeaders(r.headers);
  };

  pushStr('HCP1');
  pushU32(scenarios.length);
  for (const sc of scenarios) {
    const flags =
      (sc.shared ? 1 : 0) |
      (sc.ignoreCargoCult ? 2 : 0) |
      (sc.res2 !== null ? 4 : 0);
    pushU8(flags);
    pushU8(sc.heuristicCode);
    pushU16(sc.immTtlHours);
    pushU64(sc.responseTime);
    pushU64(sc.now);
    pushU64(sc.revalTime);
    pushReq(sc.req1);
    pushRes(sc.res1);
    pushReq(sc.req2);
    if (sc.res2 !== null) pushRes(sc.res2);
  }
  return Buffer.concat(chunks);
}

const scenarios = makeScenarios();
const bin = serializeFixture(scenarios);
writeFileSync(OUT_PATH, bin);

const sha256 = createHash('sha256').update(bin).digest('hex');
const oracle = oracleHashAll(scenarios);

console.log(`fixture: ${OUT_PATH}`);
console.log(`bytes:   ${bin.length} (${(bin.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:  ${sha256}`);
console.log(`count:   ${scenarios.length} (fresh=${oracle.freshCount} stale=${oracle.staleCount} reval_not_mod=${oracle.revalNotMod} reval_mod=${oracle.revalMod})`);
console.log(`fnv1a64: 0x${oracle.hash.toString(16).padStart(16, '0')} (${oracle.hash.toString(10)})`);
