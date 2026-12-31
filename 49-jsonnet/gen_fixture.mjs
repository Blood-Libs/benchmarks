#!/usr/bin/env node
// Deterministic fixture generator for 49-jsonnet benchmark (Google Jsonnet evaluation & minified JSON manifestation).
// Emits 12 realistic Jsonnet programs separated by `\x00`, exercising:
//   - Prototype object inheritance (`base + { ... }`, `self`, `super`, `$`, `+:`, `::` hidden fields)
//   - `local` helper functions with default parameters & object-level `local`s / `assert`s
//   - Array comprehensions & object comprehensions (including nested `for` + `if` guards)
//   - Standard library: `std.map`, `std.mapWithIndex`, `std.mapWithKey`, `std.filter`, `std.foldl`,
//     `std.join`, `std.split`, `std.format`, `std.mergePatch`, `std.manifestJsonMinified`,
//     `std.parseJson`, `std.set`, `std.uniq`, `std.sort`, `std.flattenArrays`, `std.objectFields`,
//     `std.objectHas`, `std.objectValues`, `std.prune`, `std.makeArray`, `std.range`, `std.slice`,
//     `std.reverse`, `std.count`, `std.member`, `std.base64`, `std.minArray`, `std.maxArray`,
//     `std.all`, `std.any`, `std.asciiLower`, `std.asciiUpper`, `std.floor`, `std.round`.
//
// All computed numbers are exact integers or exact short binary decimals so Blood `jsonnet`
// and Rust `jrsonnet` produce 100% byte-for-byte identical minified JSON with alphabetically sorted keys.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PROGRAMS = [
  // P01: Kubernetes Deployment & Service prototype inheritance (base + { ... }, self, super, +:, ::, $)
  `local baseService = {
  namespace:: 'prod-core',
  imageRepo:: 'registry.internal/platform',
  imageTag:: 'v2.4.1',
  port:: 8080,
  replicas: 2,
  env:: [
    { name: 'APP_ENV', value: 'production' },
    { name: 'LOG_FORMAT', value: 'json' },
  ],
  labels: {
    'app.kubernetes.io/managed-by': 'jsonnet',
    'app.kubernetes.io/part-of': 'checkout',
  },
  deployment: {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: {
      name: $.name,
      namespace: $.namespace,
      labels: $.labels,
    },
    spec: {
      replicas: $.replicas,
      template: {
        spec: {
          containers: [
            {
              name: $.name,
              image: std.format('%s/%s:%s', [$.imageRepo, $.name, $.imageTag]),
              ports: [{ containerPort: $.port }],
              env: $.env,
            },
          ],
        },
      },
    },
  },
  service: {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: {
      name: $.name,
      namespace: $.namespace,
    },
    spec: {
      ports: [{ port: 80, targetPort: $.port }],
      selector: { app: $.name },
    },
  },
};

local apiGateway = baseService + {
  name:: 'api-gateway',
  port:: 8443,
  replicas: 4,
  labels+: { app: $.name, tier: 'edge' },
  env+:: [{ name: 'TLS_ENABLED', value: 'true' }],
};

local orderWorker = baseService + {
  name:: 'order-worker',
  imageTag:: 'v2.5.0',
  replicas: 6,
  labels+: { app: $.name, tier: 'worker' },
  env+:: [
    { name: 'QUEUE_CONCURRENCY', value: '16' },
    { name: 'RETRY_MAX', value: '5' },
  ],
};

local billingWorker = orderWorker + {
  name:: 'billing-worker',
  replicas: super.replicas - 2,
  labels+: { app: $.name, compliance: 'pci' },
  env+:: [{ name: 'LEDGER_MODE', value: 'strict' }],
};

{
  items: [
    { deploy: apiGateway.deployment, svc: apiGateway.service },
    { deploy: orderWorker.deployment, svc: orderWorker.service },
    { deploy: billingWorker.deployment, svc: billingWorker.service },
  ],
  totalReplicas: apiGateway.replicas + orderWorker.replicas + billingWorker.replicas,
}`,

  // P02: Multi-environment cloud cluster config (local functions with default args, std.format, nested +:)
  `local baseCluster = {
  region: 'sa-east-1',
  cidrBase:: '10.40',
  network: {
    enableNat: true,
    flowLogs: true,
    mtu: 1500,
  },
  security: {
    kmsRotation: true,
    minTls: '1.3',
  },
};

local mkCluster = function(env, shardId, nodes=3, ha=false) baseCluster + {
  env: env,
  name: std.format('cluster-%s-%02d', [env, shardId]),
  dns: std.format('%s.%s.internal', [self.name, self.region]),
  cidr: std.format('%s.%d.0/24', [self.cidrBase, shardId * 10]),
  capacity: {
    nodes: nodes,
    ha: ha,
    maxPods: nodes * 110,
  },
  network+: {
    flowLogs: ha,
    egressTag: std.format('egress-%s-%02d', [env, shardId]),
  },
  security+: {
    auditLevel: if ha then 'full' else 'metadata',
  },
};

{
  dev: mkCluster('dev', 1),
  staging: mkCluster('staging', 2, nodes=5),
  prod: mkCluster('prod', 3, nodes=12, ha=true) + {
    region: 'us-east-1',
    network+: { mtu: 9001 },
  },
}`,

  // P03: Prometheus alerting rules (array & object comprehensions, std.filter, std.map, std.join)
  `local services = [
  { name: 'gateway', enabled: true, p99Ms: 120, errPct: 1, owners: ['edge', 'sre'] },
  { name: 'checkout', enabled: true, p99Ms: 250, errPct: 1, owners: ['payments', 'sre'] },
  { name: 'catalog', enabled: true, p99Ms: 180, errPct: 2, owners: ['search'] },
  { name: 'legacy-xml', enabled: false, p99Ms: 900, errPct: 5, owners: ['ops'] },
  { name: 'ledger', enabled: true, p99Ms: 100, errPct: 1, owners: ['finance', 'sre'] },
  { name: 'notifier', enabled: true, p99Ms: 400, errPct: 3, owners: ['messaging'] },
];

local active = std.filter(function(s) s.enabled, services);
local severities = [
  { level: 'warning', mult: 1, window: '5m' },
  { level: 'critical', mult: 2, window: '2m' },
];

local rules = [
  {
    alert: std.format('%sHighLatency_%s', [std.asciiUpper(s.name), std.asciiUpper(sev.level)]),
    expr: std.format('http_p99_ms{service="%s"} > %d', [s.name, s.p99Ms * sev.mult]),
    'for': sev.window,
    labels: {
      service: s.name,
      severity: sev.level,
      owners: std.join(',', s.owners),
    },
  }
  for s in active
  for sev in severities
];

{
  activeCount: std.length(active),
  ruleCount: std.length(rules),
  byService: {
    [s.name]: {
      ownerList: std.join('+', s.owners),
      sloMs: s.p99Ms,
      alertNames: std.map(function(sev) std.format('%s:%s', [s.name, sev.level]), severities),
    }
    for s in active
  },
  rules: rules,
}`,

  // P04: RBAC permission rollup (std.foldl, std.set, std.uniq, std.sort, std.flattenArrays)
  `local rolePerms = {
  viewer: ['orders:read', 'catalog:read', 'metrics:read'],
  editor: ['orders:read', 'orders:write', 'catalog:write'],
  auditor: ['audit:read', 'orders:read', 'billing:read'],
  operator: ['deploys:write', 'metrics:read', 'pods:restart'],
  billing: ['billing:read', 'billing:refund', 'orders:read'],
};

local teams = [
  { name: 'platform', roles: ['viewer', 'operator', 'auditor'] },
  { name: 'commerce', roles: ['viewer', 'editor', 'billing'] },
  { name: 'security', roles: ['auditor', 'viewer'] },
  { name: 'sre', roles: ['operator', 'viewer', 'editor'] },
];

local effectivePerms(roleList) =
  std.set(std.flattenArrays(std.map(function(r) rolePerms[r], roleList)));

local teamSummary = std.foldl(
  function(acc, t)
    local perms = effectivePerms(t.roles);
    acc + {
      [t.name]: {
        roles: std.sort(t.roles),
        permissions: perms,
        permCount: std.length(perms),
      },
    },
  teams,
  {},
);

local allPerms = std.uniq(std.sort(std.flattenArrays([
  teamSummary[k].permissions
  for k in std.objectFields(teamSummary)
])));

{
  teams: teamSummary,
  uniquePermissions: allPerms,
  totalUnique: std.length(allPerms),
}`,

  // P05: RFC 7396 std.mergePatch layered configuration cascade (including null deletions)
  `local baseConfig = {
  app: {
    name: 'payments-api',
    debug: true,
    timeoutMs: 5000,
    legacyEndpoint: 'http://old.internal:8080',
  },
  database: {
    host: 'localhost',
    port: 5432,
    pool: { min: 2, max: 10, idleSec: 60 },
    ssl: false,
  },
  cache: {
    enabled: false,
    ttlSec: 30,
    nodes: ['127.0.0.1:6379'],
  },
  features: {
    fastCheckout: false,
    betaUi: true,
    deprecatedV1: true,
  },
};

local regionPatch = {
  database: {
    host: 'pg-sa-east.internal',
    ssl: true,
    pool: { min: 8, max: 64 },
  },
  cache: {
    enabled: true,
    nodes: ['redis-1.sa-east:6379', 'redis-2.sa-east:6379'],
  },
};

local compliancePatch = {
  app: {
    debug: false,
    legacyEndpoint: null,
  },
  features: {
    deprecatedV1: null,
    auditTrail: true,
  },
};

local tenantPatch = {
  app: { timeoutMs: 2500 },
  cache: { ttlSec: 120 },
  features: { fastCheckout: true, betaUi: false },
};

local step1 = std.mergePatch(baseConfig, regionPatch);
local step2 = std.mergePatch(step1, compliancePatch);
local finalCfg = std.mergePatch(step2, tenantPatch);

assert !std.objectHas(finalCfg.app, 'legacyEndpoint');
assert !std.objectHas(finalCfg.features, 'deprecatedV1');
{
  final: finalCfg,
  topKeys: std.objectFields(finalCfg),
  featureKeys: std.objectFields(finalCfg.features),
}`,

  // P06: Embedded JSON serialization & parseJson roundtrip (std.manifestJsonMinified, std.parseJson)
  `local payloads = [
  { id: 'svc-1', port: 8080, flags: { canary: true, retries: 3 }, tags: ['edge', 'br'] },
  { id: 'svc-2', port: 8443, flags: { canary: false, retries: 5 }, tags: ['core', 'us'] },
  { id: 'svc-3', port: 9090, flags: { canary: true, retries: 2 }, tags: ['ops', 'eu'] },
  { id: 'svc-4', port: 7070, flags: { canary: false, retries: 4 }, tags: ['data', 'br'] },
];

local encoded = [
  {
    key: p.id + '.json',
    raw: std.manifestJsonMinified(p),
  }
  for p in payloads
];

local decoded = std.map(function(e) std.parseJson(e.raw), encoded);
assert decoded == payloads;

{
  kind: 'ConfigMap',
  data: {
    [e.key]: e.raw
    for e in encoded
  },
  verifiedIds: std.map(function(d) d.id, decoded),
  totalPorts: std.foldl(function(acc, d) acc + d.port, decoded, 0),
}`,

  // P07: FinOps cost allocation & department rollup (exact integer cents, std.foldl, std.mapWithIndex)
  `local workloads = [
  { id: 'w01', dept: 'platform', vcpu: 16, memGb: 64, hours: 720, tier: 'prod' },
  { id: 'w02', dept: 'platform', vcpu: 8, memGb: 32, hours: 720, tier: 'staging' },
  { id: 'w03', dept: 'commerce', vcpu: 32, memGb: 128, hours: 720, tier: 'prod' },
  { id: 'w04', dept: 'commerce', vcpu: 12, memGb: 48, hours: 360, tier: 'dev' },
  { id: 'w05', dept: 'data', vcpu: 64, memGb: 256, hours: 500, tier: 'prod' },
  { id: 'w06', dept: 'data', vcpu: 16, memGb: 64, hours: 240, tier: 'dev' },
  { id: 'w07', dept: 'security', vcpu: 8, memGb: 32, hours: 720, tier: 'prod' },
  { id: 'w08', dept: 'platform', vcpu: 24, memGb: 96, hours: 720, tier: 'prod' },
  { id: 'w09', dept: 'commerce', vcpu: 16, memGb: 64, hours: 720, tier: 'prod' },
  { id: 'w10', dept: 'data', vcpu: 32, memGb: 128, hours: 600, tier: 'staging' },
];

// Rate in integer cents per hour: 4 cents/vcpu + 1 cent/GB, 25% discount for non-prod
local workloadCostCents(w) =
  local hourly = w.vcpu * 4 + w.memGb;
  local gross = hourly * w.hours;
  if w.tier == 'prod' then gross else std.floor(gross * 3 / 4);

local itemized = std.mapWithIndex(
  function(i, w) {
    seq: i + 1,
    id: w.id,
    dept: w.dept,
    cents: workloadCostCents(w),
  },
  workloads,
);

local totalCents = std.foldl(function(acc, x) acc + x.cents, itemized, 0);

local byDept = std.foldl(
  function(acc, x)
    local prev = if std.objectHas(acc, x.dept) then acc[x.dept] else { cents: 0, count: 0 };
    acc + { [x.dept]: { cents: prev.cents + x.cents, count: prev.count + 1 } },
  itemized,
  {},
);

{
  totalCents: totalCents,
  prodWorkloads: std.length(std.filter(function(w) w.tier == 'prod', workloads)),
  byDept: std.mapWithKey(
    function(dept, info) info + {
      shareBps: std.round((info.cents * 10000) / totalCents),
    },
    byDept,
  ),
  top3: std.slice(itemized, 0, 3, 1),
}`,

  // P08: API Gateway route table & multi-level mixin inheritance (self/super, std.prune, std.objectFields)
  `local baseRoute = {
  methods: ['GET'],
  timeoutMs: 3000,
  middlewares: ['request_id', 'metrics'],
  auth: null,
  rateLimit: null,
  cors: null,
  summary: std.format('%s %s', [std.join('|', self.methods), self.path]),
};

local withJwt = {
  middlewares: super.middlewares + ['jwt_verify'],
  auth: { scheme: 'bearer', issuer: 'https://sso.internal' },
};

local withRateLimit(rpm) = {
  middlewares: super.middlewares + ['token_bucket'],
  rateLimit: { requestsPerMinute: rpm, burst: std.floor(rpm / 4) },
};

local withCors = {
  middlewares: super.middlewares + ['cors'],
  cors: { origins: ['https://app.example.com'], maxAgeSec: 600 },
};

local routes = {
  health: baseRoute + { path: '/healthz', timeoutMs: 500 },
  listOrders: baseRoute + withJwt + withRateLimit(600) + withCors + {
    path: '/v1/orders',
  },
  createOrder: baseRoute + withJwt + withRateLimit(120) + {
    path: '/v1/orders',
    methods: ['POST'],
    timeoutMs: 8000,
  },
  adminExport: baseRoute + withJwt + withRateLimit(20) + {
    path: '/v1/admin/export',
    methods: ['POST', 'GET'],
    timeoutMs: 30000,
    middlewares: super.middlewares + ['audit_log'],
  },
};

{
  routeNames: std.objectFields(routes),
  routes: std.prune(routes),
}`,

  // P09: CI/CD DAG pipeline matrix (nested array comprehensions, conditionals, std.format, std.join)
  `local targets = [
  { os: 'linux', arch: 'x64', runner: 'ubuntu-24.04', lto: true },
  { os: 'linux', arch: 'arm64', runner: 'ubuntu-arm64', lto: true },
  { os: 'wasm32', arch: 'unknown', runner: 'ubuntu-24.04', lto: true },
];
local profiles = ['dev', 'release'];

local buildJobs = [
  {
    id: std.format('build-%s-%s-%s', [t.os, t.arch, p]),
    stage: 'build',
    runner: t.runner,
    profile: p,
    flags: std.join(' ', std.filter(function(x) x != '', [
      '--target=' + t.os + '-' + t.arch,
      if p == 'release' then '--opt=3' else '--opt=0',
      if p == 'release' && t.lto then '--lto=thin' else '',
    ])),
  }
  for t in targets
  for p in profiles
  if !(t.os == 'wasm32' && p == 'dev')
];

local testJobs = [
  {
    id: 'test-' + j.id,
    stage: 'test',
    needs: [j.id],
    runner: j.runner,
  }
  for j in buildJobs
  if j.profile == 'release'
];

{
  jobCount: std.length(buildJobs) + std.length(testJobs),
  builds: buildJobs,
  tests: testJobs,
  releaseIds: std.map(function(j) j.id, testJobs),
}`,

  // P10: Feature-flag rollout & cohort generation (std.makeArray, std.range, std.slice, std.reverse, std.count, std.member, std.base64)
  `local buckets = std.makeArray(16, function(i) {
  bucket: i,
  cohort: if i < 2 then 'canary'
          else if i < 10 then 'active'
          else 'holdout',
  weight: (i % 4) + 1,
  token: std.base64(std.format('flag-v2:bucket=%02d', [i])),
});

local cohorts = std.map(function(b) b.cohort, buckets);
local evens = std.slice(std.range(0, 15), 0, 16, 2);

{
  bucketCount: std.length(buckets),
  canaryCount: std.count(cohorts, 'canary'),
  activeCount: std.count(cohorts, 'active'),
  holdoutCount: std.count(cohorts, 'holdout'),
  hasCanary: std.member(cohorts, 'canary'),
  evenIdsReversed: std.reverse(evens),
  sampleBuckets: std.slice(buckets, 0, 6, 1),
  totalWeight: std.foldl(function(acc, b) acc + b.weight, buckets, 0),
}`,

  // P11: Multi-region DNS & load-balancer pool generator (std.split, object comprehension with local, std.mergePatch)
  `local rawSpecs = [
  'sa-east-1|10.10.1.11:8443|100|primary',
  'sa-east-1|10.10.1.12:8443|100|primary',
  'us-east-1|10.20.2.21:8443|80|secondary',
  'us-east-1|10.20.2.22:8443|80|secondary',
  'eu-west-1|10.30.3.31:8443|60|dr',
];

local parsed = [
  local parts = std.split(s, '|');
  local hp = std.split(parts[1], ':');
  {
    region: parts[0],
    host: hp[0],
    port: std.parseInt(hp[1]),
    weight: std.parseInt(parts[2]),
    role: parts[3],
  }
  for s in rawSpecs
];

local regions = std.set(std.map(function(x) x.region, parsed));

local pools = {
  [r]: {
    local members = std.filter(function(x) x.region == r, parsed),
    region: r,
    endpoints: std.map(function(m) std.format('https://%s:%d', [m.host, m.port]), members),
    totalWeight: std.foldl(function(acc, m) acc + m.weight, members, 0),
    healthCheck: { path: '/health', intervalSec: 10 },
  }
  for r in regions
};

local patched = std.mergePatch(pools, {
  'eu-west-1': { healthCheck: { intervalSec: 30, standby: true } },
});

{
  regions: regions,
  pools: patched,
  endpointCount: std.length(parsed),
}`,

  // P12: Observability SLO report (std.mapWithKey, std.objectValues, std.minArray, std.maxArray, std.all, std.any, std.manifestJsonMinified)
  `local slos = {
  gateway: { targetBps: 9995, actualBps: 9997, latencyMs: 42 },
  checkout: { targetBps: 9990, actualBps: 9994, latencyMs: 95 },
  catalog: { targetBps: 9950, actualBps: 9981, latencyMs: 63 },
  billing: { targetBps: 9999, actualBps: 9999, latencyMs: 58 },
  search: { targetBps: 9950, actualBps: 9940, latencyMs: 118 },
};

local evaluated = std.mapWithKey(
  function(name, s) s + {
    service: name,
    marginBps: s.actualBps - s.targetBps,
    healthy: s.actualBps >= s.targetBps,
  },
  slos,
);

local vals = std.objectValues(evaluated);
local latencies = std.map(function(v) v.latencyMs, vals);
local margins = std.map(function(v) v.marginBps, vals);
local summary = {
  serviceCount: std.length(vals),
  allHealthy: std.all(std.map(function(v) v.healthy, vals)),
  anyBreached: std.any(std.map(function(v) !v.healthy, vals)),
  minLatencyMs: std.minArray(latencies),
  maxLatencyMs: std.maxArray(latencies),
  worstMarginBps: std.minArray(margins),
  bestMarginBps: std.maxArray(margins),
};

{
  evaluated: evaluated,
  summary: summary,
  digestJson: std.manifestJsonMinified(summary),
}`,
];

const payload = Buffer.from(PROGRAMS.join("\0"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(
  `wrote ${outPath}: ${payload.length} bytes (${PROGRAMS.length} Jsonnet programs)`
);
