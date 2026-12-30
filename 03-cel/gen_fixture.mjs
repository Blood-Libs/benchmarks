#!/usr/bin/env node
// Deterministic fixture generator for 03-cel benchmark.
// Format: <12_CEL_EXPRS_LF>\x00<150_TSV_CONTEXTS_LF>
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

let state = 0x2468ace1;
function nextU32() {
  state ^= (state << 13) >>> 0;
  state ^= state >>> 17;
  state ^= (state << 5) >>> 0;
  return state >>> 0;
}

const EXPRESSIONS = [
  "user.active && (user.role == 'admin' || user.role == 'editor') && req.method in ['GET', 'POST', 'PUT']",
  "req.path.startsWith('/api/v2/') && req.path.contains('/orders')",
  "req.path.matches('^/api/v[12]/[a-z]+/[0-9]{3,5}$')",
  "matches(user.region, '^(us|eu)-(east|west|central)-[12]$') && req.status >= 200 && req.status < 300",
  "scores.all(x, x >= limits.min_score && x <= 100)",
  "tags.exists(t, t.startsWith('prod') || t == 'canary')",
  "size(scores.filter(x, x >= 50 && x % 2 == 0))",
  "size(scores.map(x, x * 2 + 5).filter(y, y > 100))",
  "req.latency > limits.max_latency ? (req.latency - limits.max_latency) * 3 + req.quota / 10 : (limits.max_latency - req.latency) + req.status",
  "has(user.tier) && user.tier == 'enterprise' ? (req.quota < limits.max_quota ? 'allow-fast' : 'throttle-ent') : (req.quota < 500 ? 'allow-std' : 'deny-std')",
  "tags.map(t, size(t)).all(n, n >= 2 && n <= 12) && size(user) == 4 && size(req) == 5",
  "(user.role == 'admin' ? 100 : (user.role == 'editor' ? 50 : 10)) + scores[0] * 2 + scores[size(scores) - 1] - (req.status >= 400 ? 40 : 0) + ('vip' in tags ? 25 : 0)",
];

const ROLES = ['admin', 'editor', 'viewer', 'service', 'auditor'];
const REGIONS = ['us-east-1', 'us-west-2', 'eu-central-1', 'eu-west-1', 'ap-south-1', 'sa-east-1'];
const TIERS = ['enterprise', 'pro', 'starter', 'free'];
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const STATUSES = [200, 201, 204, 301, 400, 403, 404, 429, 500];
const PATH_TEMPLATES = [
  (n) => `/api/v2/orders/${1000 + (n % 8999)}`,
  (n) => `/api/v1/users/${100 + (n % 899)}`,
  (n) => `/api/v2/orders/export/${n}`,
  (n) => `/api/v2/catalog/${10000 + (n % 89999)}`,
  (n) => `/health/live/${n}`,
  (n) => `/api/v3/orders/${1000 + (n % 8999)}`,
];
const TAG_POOL = ['prod-a', 'prod-b', 'staging', 'canary', 'vip', 'edge', 'internal', 'v2', 'beta', 'eu'];

const ctxRows = [];
for (let i = 0; i < 150; i++) {
  const role = ROLES[nextU32() % ROLES.length];
  const region = REGIONS[nextU32() % REGIONS.length];
  const tier = TIERS[nextU32() % TIERS.length];
  const active = (nextU32() % 5 !== 0) ? '1' : '0';
  const path = PATH_TEMPLATES[nextU32() % PATH_TEMPLATES.length](i * 17 + (nextU32() % 97));
  const method = METHODS[nextU32() % METHODS.length];
  const status = STATUSES[nextU32() % STATUSES.length];
  const latency = 15 + (nextU32() % 580);
  const quota = 20 + (nextU32() % 1400);

  const scores = [];
  const allHigh = i % 3 === 0;
  for (let j = 0; j < 6; j++) {
    const sc = allHigh ? (22 + (nextU32() % 78)) : (5 + (nextU32() % 96));
    scores.push(String(sc));
  }

  const tags = [];
  const baseTag = nextU32() % TAG_POOL.length;
  for (let j = 0; j < 4; j++) {
    tags.push(TAG_POOL[(baseTag + j * 2) % TAG_POOL.length]);
  }

  ctxRows.push(
    [
      role,
      region,
      tier,
      active,
      path,
      method,
      String(status),
      String(latency),
      String(quota),
      scores.join(','),
      tags.join(','),
    ].join('\t'),
  );
}

const payload = Buffer.concat([
  Buffer.from(EXPRESSIONS.join('\n'), 'utf8'),
  Buffer.from([0]),
  Buffer.from(ctxRows.join('\n'), 'utf8'),
]);

const outPath = join(__dirname, 'fixture.bin');
writeFileSync(outPath, payload);
const sha = createHash('sha256').update(payload).digest('hex');
console.log(`03-cel fixture.bin: ${payload.length} bytes, sha256=${sha}`);
