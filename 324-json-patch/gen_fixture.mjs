#!/usr/bin/env node
// Deterministic fixture generator for 324-json-patch benchmark (Blood vs Rust).
// No Math.random(), no Date/time — 100% deterministic binary output.
//
// Binary layout ("JP6B"):
//   [0..4]   magic "JP6B"
//   [4..8]   u32 LE n_patch
//   [8..12]  u32 LE n_merge
//   [12..16] u32 LE n_diff
//   Phase 1 (n_patch records):
//     u8 expect_ok (1 = must succeed, 0 = must fail & rollback atomically)
//     u32 LE doc_len,   [u8; doc_len]
//     u32 LE patch_len, [u8; patch_len]
//   Phase 2 (n_merge records):
//     u32 LE doc_len,   [u8; doc_len]
//     u32 LE patch_len, [u8; patch_len]
//   Phase 3 (n_diff records):
//     u32 LE left_len,  [u8; left_len]
//     u32 LE right_len, [u8; right_len]

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic PRNG (xorshift32) for reproducible realistic data.
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

// ---------------------------------------------------------------------------
// Realistic JSON Document Builders
// ---------------------------------------------------------------------------

function makeK8sDeployment(variant) {
  const services = ["checkout-api", "catalog-worker", "search-gateway", "billing-ledger"];
  const regions = ["sa-east-1", "us-east-1", "eu-west-1", "ap-south-1"];
  const svc = services[variant % services.length];
  const reg = regions[variant % regions.length];
  const envVars = [];
  for (let i = 0; i < 14; i++) {
    envVars.push({
      name: `SVC_CFG_${String(i).padStart(2, "0")}`,
      value: i % 3 === 0 ? `https://${svc}.${reg}.internal/v${(i % 4) + 1}` : `val-${variant}-${i * 17}`,
    });
  }
  const containers = [
    {
      name: svc,
      image: `registry.example.io/platform/${svc}:v2.${variant}.0`,
      imagePullPolicy: "IfNotPresent",
      ports: [
        { name: "http", containerPort: 8080, protocol: "TCP" },
        { name: "metrics", containerPort: 9090, protocol: "TCP" },
      ],
      env: envVars,
      resources: {
        requests: { cpu: "250m", memory: "512Mi" },
        limits: { cpu: "1000m", memory: "1Gi" },
      },
      livenessProbe: {
        httpGet: { path: "/healthz", port: 8080 },
        initialDelaySeconds: 15,
        periodSeconds: 10,
        timeoutSeconds: 2,
      },
    },
    {
      name: "otel-collector",
      image: "registry.example.io/infra/otel:0.98.0",
      ports: [{ name: "otlp", containerPort: 4317, protocol: "TCP" }],
      env: [
        { name: "OTEL_REGION", value: reg },
        { name: "OTEL_SAMPLE_RATE", value: "0.25" },
      ],
      resources: {
        requests: { cpu: "100m", memory: "128Mi" },
        limits: { cpu: "400m", memory: "256Mi" },
      },
    },
  ];
  return {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: {
      name: `${svc}-${reg}`,
      namespace: variant % 2 === 0 ? "production" : "staging",
      labels: {
        app: svc,
        tier: "backend",
        region: reg,
        deprecated: "legacy-v1",
      },
      annotations: {
        "kubernetes.io/change-cause": `rollout-${variant}`,
        "nginx.ingress.kubernetes.io/rewrite-target": "/$1",
        "platform.example.io/tier~canary": variant % 2 === 0 ? "enabled" : "disabled",
        "~01": 10 + variant,
      },
    },
    spec: {
      replicas: 3 + (variant % 5),
      revisionHistoryLimit: 10,
      selector: { matchLabels: { app: svc, region: reg } },
      strategy: {
        type: "RollingUpdate",
        rollingUpdate: { maxSurge: "25%", maxUnavailable: 0 },
      },
      template: {
        metadata: {
          labels: { app: svc, region: reg, version: `v2.${variant}` },
          annotations: { "prometheus.io/scrape": "true", "prometheus.io/port": "9090" },
        },
        spec: {
          serviceAccountName: `${svc}-sa`,
          terminationGracePeriodSeconds: 30,
          containers,
          tolerations: [
            { key: "workload/type", operator: "Equal", value: "compute", effect: "NoSchedule" },
          ],
        },
      },
    },
  };
}

function makeOpenApiSpec(variant, wideSchemas) {
  const paths = {};
  const endpoints = [
    "/v1/orders/{orderId}",
    "/v1/orders/{orderId}/items",
    "/v1/users/{userId}/profile",
    "/v1/catalog~beta/products",
    "/v1/billing/invoices/{invoiceId}",
    "/v1/webhooks/events",
  ];
  for (let i = 0; i < endpoints.length; i++) {
    const ep = endpoints[i];
    paths[ep] = {
      get: {
        operationId: `get_${i}_${variant}`,
        summary: `Fetch resource ${ep}`,
        deprecated: false,
        parameters: [
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 100 } },
          { name: "cursor", in: "query", required: false, schema: { type: "string" } },
        ],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { "$ref": "#/components/schemas/Item00" } } } },
          "404": { description: "Not Found" },
        },
      },
      post: {
        operationId: `post_${i}_${variant}`,
        summary: `Mutate resource ${ep}`,
        responses: {
          "201": { description: "Created" },
          "400": { description: "Bad Request" },
        },
      },
    };
  }
  const schemas = {};
  const schemaCount = wideSchemas ? 72 : 12; // 72 exercises >64 BTreeMap promotion!
  for (let i = 0; i < schemaCount; i++) {
    const name = `Item${String(i).padStart(2, "0")}`;
    schemas[name] = {
      type: "object",
      required: ["id", "status"],
      properties: {
        id: { type: "string", format: "uuid" },
        status: { type: "string", enum: ["active", "pending", "archived"] },
        score: { type: "number", minimum: 0, maximum: 100.5 },
        seq: { type: "integer", default: i + variant },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: `Platform API v${variant + 1}`,
      version: `3.${variant}.0`,
      contact: { name: "API Team", email: "api@example.io" },
    },
    servers: [
      { url: `https://api-${variant}.example.io`, description: "Primary" },
      { url: "https://sandbox.example.io", description: "Sandbox" },
    ],
    tags: [
      { name: "orders", description: "Order management" },
      { name: "users", description: "User directory" },
      { name: "catalog", description: "Product catalog" },
    ],
    paths,
    components: {
      schemas,
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      },
    },
  };
}

function makeOrderProfile(variant) {
  const rng = makeRng(0x1357_2468 ^ (variant * 0x9e37_79b9));
  const items = [];
  const itemCount = 18 + (variant % 7);
  let subtotalQuarter = 0;
  for (let i = 0; i < itemCount; i++) {
    const qty = (rng() % 5) + 1;
    const priceQuarter = ((rng() % 400) + 20); // exact quarters -> binary64 exact!
    const unitPrice = priceQuarter * 0.25;
    subtotalQuarter += qty * priceQuarter;
    items.push({
      sku: `SKU-${variant}-${String(i).padStart(3, "0")}`,
      title: `Hardware Module #${i} / Rev ~${(i % 3) + 1}`,
      qty,
      unitPrice,
      taxable: i % 4 !== 0,
      tags: ["electronics", i % 2 === 0 ? "prime" : "standard", `batch-${i % 5}`],
    });
  }
  return {
    orderId: `ORD-2026-${10000 + variant}`,
    status: "pending",
    currency: "USD",
    customer: {
      id: `usr_${5000 + variant}`,
      name: `Customer ${variant}`,
      vip: variant % 2 === 0,
      tier: variant % 2 === 0 ? "gold" : "silver",
      addresses: [
        { kind: "shipping", city: "Sao Paulo", country: "BR", zip: "01310-100" },
        { kind: "billing", city: "Curitiba", country: "BR", zip: "80010-000" },
      ],
      preferences: {
        newsletter: true,
        smsAlerts: false,
        locale: "pt-BR",
        "notify/channel~primary": "email",
      },
    },
    items,
    totals: {
      subtotal: subtotalQuarter * 0.25,
      discount: -12.5,
      shipping: 0,
      itemCount,
    },
    audit: [
      { step: "created", actor: "web", seq: 1 },
      { step: "validated", actor: "fraud-engine", seq: 2 },
    ],
  };
}

function makeServiceConfig(variant) {
  const clusters = [];
  for (let i = 0; i < 10; i++) {
    clusters.push({
      name: `cluster-${i}`,
      weight: (i + 1) * 10,
      tls: true,
      timeoutMs: 1500 + i * 250,
      retries: { maxAttempts: 3, backoffMs: 50 * (i + 1), retryOn: ["5xx", "reset", "connect-failure"] },
      endpoints: [
        { host: `10.0.${variant}.${i + 1}`, port: 8443, healthy: true },
        { host: `10.0.${variant}.${i + 101}`, port: 8443, healthy: i % 3 !== 0 },
      ],
    });
  }
  return {
    env: variant % 2 === 0 ? "prod" : "staging",
    version: 10 + variant,
    flags: {
      enableFastPath: true,
      enableBetaRouting: false,
      strictValidation: true,
      legacyFallback: true,
      "route/canary~v2": false,
    },
    rateLimits: {
      defaultRps: 500 + variant * 50,
      burst: 1200,
      overrides: {
        "/api/v1/search": { rps: 200, burst: 400 },
        "/api/v1/checkout": { rps: 100, burst: 150 },
        "/api/v1/health": { rps: 5000, burst: 10000 },
      },
    },
    clusters,
    telemetry: {
      enabled: true,
      sampleRate: 0.125,
      sink: "otlp-grpc",
      tags: ["core", "edge", `rev-${variant}`],
    },
  };
}

// ---------------------------------------------------------------------------
// Build Phase 1 (RFC 6902 Patch + Atomic Rollback), Phase 2 (RFC 7396 Merge),
// and Phase 3 (Structural Diff + Round-Trip Verify)
// ---------------------------------------------------------------------------

const patchCases = [];

// 1..4: Valid K8s patches (exercising all 6 ops + ~0/~1 + "-" append + numeric test)
for (let v = 0; v < 4; v++) {
  const doc = makeK8sDeployment(v);
  const p = [
    { op: "test", path: "/spec/replicas", value: doc.spec.replicas },
    { op: "test", path: "/metadata/annotations/~001", value: doc.metadata.annotations["~01"] },
    { op: "replace", path: "/spec/replicas", value: doc.spec.replicas + 2 },
    { op: "replace", path: "/spec/template/spec/containers/0/image", value: `registry.example.io/platform/svc:v3.${v}.1` },
    { op: "add", path: "/metadata/annotations/platform.example.io~1rollout~0id", value: `rel-${v}-99` },
    { op: "replace", path: "/metadata/annotations/nginx.ingress.kubernetes.io~1rewrite-target", value: "/api/$1" },
    { op: "remove", path: "/metadata/labels/deprecated" },
    { op: "add", path: "/spec/template/spec/containers/0/env/-", value: { name: "RELEASE_CHANNEL", value: "stable" } },
    { op: "move", path: "/spec/template/spec/containers/0/env/0", from: "/spec/template/spec/containers/0/env/5" },
    { op: "copy", from: "/spec/template/spec/containers/0/resources", path: "/spec/template/spec/containers/1/resources" },
    { op: "add", path: "/spec/template/spec/containers/-", value: { name: "envoy-proxy", image: "envoy:1.30", ports: [{ containerPort: 15001 }] } },
    { op: "test", path: "/spec/template/spec/containers/2/name", value: "envoy-proxy" },
  ];
  patchCases.push({ expectOk: 1, doc, patch: p });
}

// 5..7: Valid OpenAPI patches (including wide 72-key schema object!)
for (let v = 0; v < 3; v++) {
  const doc = makeOpenApiSpec(v, v === 2);
  const p = [
    { op: "test", path: "/openapi", value: "3.1.0" },
    { op: "replace", path: "/info/version", value: `4.${v}.0` },
    { op: "add", path: "/servers/-", value: { url: "https://eu.example.io", description: "EU Mirror" } },
    { op: "replace", path: "/paths/~1v1~1catalog~0beta~1products/get/deprecated", value: true },
    { op: "copy", from: "/paths/~1v1~1webhooks~1events", path: "/paths/~1v2~1webhooks~1events" },
    { op: "remove", path: "/paths/~1v1~1webhooks~1events" },
    { op: "add", path: "/components/schemas/Item00/properties/etag", value: { type: "string" } },
    { op: "move", from: "/tags/2", path: "/tags/0" },
    { op: "add", path: "/x-generated-by", value: "json-patch-bench" },
    { op: "test", path: "/tags/0/name", value: "catalog" },
  ];
  patchCases.push({ expectOk: 1, doc, patch: p });
}

// 8..10: Valid Order Profile patches
for (let v = 0; v < 3; v++) {
  const doc = makeOrderProfile(v);
  const p = [
    { op: "test", path: "/status", value: "pending" },
    { op: "test", path: "/totals/shipping", value: 0.0 },
    { op: "replace", path: "/status", value: "confirmed" },
    { op: "add", path: "/items/-", value: { sku: `BONUS-${v}`, title: "Warranty Pack", qty: 1, unitPrice: 9.75, taxable: false, tags: ["addon"] } },
    { op: "remove", path: "/items/2" },
    { op: "move", from: "/customer/addresses/1", path: "/customer/addresses/0" },
    { op: "replace", path: "/customer/preferences/notify~1channel~0primary", value: "whatsapp" },
    { op: "copy", from: "/audit/0", path: "/audit/-" },
    { op: "replace", path: "/audit/2/step", value: "confirmed" },
    { op: "replace", path: "/audit/2/seq", value: 3 },
    { op: "replace", path: "/totals/discount", value: -25.0 },
  ];
  patchCases.push({ expectOk: 1, doc, patch: p });
}

// 11..12: Valid Service Config patches
for (let v = 0; v < 2; v++) {
  const doc = makeServiceConfig(v);
  const p = [
    { op: "test", path: "/flags/enableFastPath", value: true },
    { op: "replace", path: "/flags/route~1canary~0v2", value: true },
    { op: "remove", path: "/flags/legacyFallback" },
    { op: "replace", path: "/rateLimits/overrides/~1api~1v1~1search/rps", value: 350 },
    { op: "add", path: "/rateLimits/overrides/~1api~1v1~1export", value: { rps: 25, burst: 50 } },
    { op: "move", from: "/clusters/0", path: "/clusters/-" },
    { op: "copy", from: "/clusters/1/retries", path: "/clusters/2/retries" },
    { op: "add", path: "/telemetry/tags/-", value: "patched" },
  ];
  patchCases.push({ expectOk: 1, doc, patch: p });
}

// 13..16: Invalid patches (MUST fail & atomically roll back all earlier mutations!)
{
  // Case 13: K8s doc — 8 mutations then failing test at op 8
  const doc = makeK8sDeployment(5);
  const p = [
    { op: "replace", path: "/spec/replicas", value: 99 },
    { op: "remove", path: "/metadata/labels/deprecated" },
    { op: "add", path: "/spec/template/spec/containers/0/env/-", value: { name: "TMP", value: "1" } },
    { op: "move", from: "/spec/template/spec/containers/0/env/1", path: "/spec/template/spec/containers/0/env/-" },
    { op: "copy", from: "/metadata/annotations", path: "/metadata/backup_annotations" },
    { op: "replace", path: "/metadata/annotations/platform.example.io~1tier~0canary", value: "broken" },
    { op: "add", path: "/spec/extra", value: [1, 2, 3] },
    { op: "remove", path: "/spec/template/spec/containers/1" },
    { op: "test", path: "/spec/replicas", value: 12345 }, // FAILS at op 8 -> full rollback!
  ];
  patchCases.push({ expectOk: 0, doc, patch: p });

  // Case 14: OpenAPI wide 72-key doc — mutations on BTreeMap + invalid move into own child at op 5
  const doc2 = makeOpenApiSpec(4, true);
  const p2 = [
    { op: "replace", path: "/components/schemas/Item05/type", value: "array" },
    { op: "remove", path: "/components/schemas/Item60" },
    { op: "add", path: "/components/schemas/Item99", value: { type: "boolean" } },
    { op: "add", path: "/servers/-", value: { url: "https://rollback.example.io" } },
    { op: "move", from: "/info/contact", path: "/info/owner" },
    { op: "move", from: "/components", path: "/components/schemas/SelfLoop" }, // FAILS CannotMoveInsideItself at op 5!
  ];
  patchCases.push({ expectOk: 0, doc: doc2, patch: p2 });

  // Case 15: Order profile — mutations + add to nonexistent parent at op 5
  const doc3 = makeOrderProfile(6);
  const p3 = [
    { op: "replace", path: "/status", value: "cancelled" },
    { op: "add", path: "/items/0", value: { sku: "PREPEND", qty: 1 } },
    { op: "remove", path: "/items/3" },
    { op: "move", from: "/customer/tier", path: "/customer/oldTier" },
    { op: "replace", path: "/totals/shipping", value: 42.5 },
    { op: "add", path: "/does/not/exist", value: true }, // FAILS InvalidPointer at op 5!
  ];
  patchCases.push({ expectOk: 0, doc: doc3, patch: p3 });

  // Case 16: Service config — move child into parent + move into root, then failing test at op 4
  const doc4 = makeServiceConfig(7);
  const p4 = [
    { op: "replace", path: "/version", value: 999 },
    { op: "add", path: "/telemetry/tags/-", value: "ephemeral" },
    { op: "move", from: "/rateLimits/overrides", path: "/rateLimits" },
    { op: "move", from: "/telemetry", path: "" },
    { op: "test", path: "/enabled", value: false }, // FAILS TestFailed at op 4 -> restores whole root!
  ];
  patchCases.push({ expectOk: 0, doc: doc4, patch: p4 });
}

// Phase 2: 12 RFC 7396 Merge Patch cases
const mergeCases = [];
for (let v = 0; v < 3; v++) {
  mergeCases.push({
    doc: makeK8sDeployment(v + 10),
    patch: {
      metadata: {
        labels: { deprecated: null, release: `2026.${v}` },
        annotations: {
          "kubernetes.io/change-cause": `merged-rollout-${v}`,
          "~01": null,
          "platform.example.io/owner": "sre",
        },
      },
      spec: {
        replicas: 8 + v,
        strategy: { rollingUpdate: { maxUnavailable: 1, unused: null } },
      },
    },
  });
}
for (let v = 0; v < 3; v++) {
  mergeCases.push({
    doc: makeOpenApiSpec(v + 10, v === 1),
    patch: {
      info: { version: `5.${v}.0`, contact: { email: null, url: "https://example.io/support" } },
      servers: [{ url: "https://edge.example.io", description: "Global Edge" }],
      components: {
        schemas: {
          Item01: null,
          Item02: { description: "Updated schema", properties: { score: null, weight: { type: "number" } } },
          ItemNew: { type: "string", nullable: null },
        },
      },
    },
  });
}
for (let v = 0; v < 3; v++) {
  mergeCases.push({
    doc: makeOrderProfile(v + 10),
    patch: {
      status: "shipped",
      customer: {
        tier: "platinum",
        preferences: { smsAlerts: true, newsletter: null, theme: "dark" },
      },
      totals: { discount: -15.25, shipping: 12.75 },
      tracking: { carrier: "fedex", code: `TRK-${v}00`, notes: null },
    },
  });
}
for (let v = 0; v < 3; v++) {
  mergeCases.push({
    doc: makeServiceConfig(v + 10),
    patch: {
      version: 200 + v,
      flags: { legacyFallback: null, enableBetaRouting: true, "route/canary~v2": true },
      rateLimits: {
        defaultRps: 1000,
        overrides: {
          "/api/v1/health": null,
          "/api/v1/checkout": { rps: 250, burst: 500 },
        },
      },
      telemetry: { sampleRate: 0.5, tags: ["prod", "v2"] },
    },
  });
}

// Phase 3: 12 Structural Diff + Round-Trip Verify pairs
const diffCases = [];
for (let v = 0; v < 3; v++) {
  const left = makeK8sDeployment(v + 20);
  const right = makeK8sDeployment(v + 20);
  right.spec.replicas += 4;
  right.metadata.labels.env = "canary";
  delete right.metadata.labels.deprecated;
  right.metadata.annotations["kubernetes.io/change-cause"] = `diff-rev-${v}`;
  right.metadata.annotations["custom/key~esc"] = "ok";
  right.spec.template.spec.containers[0].env.pop();
  right.spec.template.spec.containers[0].env.pop();
  right.spec.template.spec.containers[0].env[3].value = "override-val";
  right.spec.template.spec.containers.push({ name: "log-shipper", image: "fluent:2.1" });
  diffCases.push({ left, right });
}
for (let v = 0; v < 3; v++) {
  const left = makeOpenApiSpec(v + 20, v === 2);
  const right = makeOpenApiSpec(v + 20, v === 2);
  right.info.version = `9.${v}.1`;
  delete right.paths["/v1/webhooks/events"];
  right.paths["/v2/streams/{id}"] = { get: { operationId: "stream", responses: { "200": { description: "OK" } } } };
  delete right.components.schemas.Item03;
  right.components.schemas.Item00.properties.version = { type: "integer" };
  right.components.schemas.ItemExtra = { type: "object", properties: { ok: { type: "boolean" } } };
  right.tags.pop();
  diffCases.push({ left, right });
}
for (let v = 0; v < 3; v++) {
  const left = makeOrderProfile(v + 20);
  const right = makeOrderProfile(v + 20);
  right.status = "delivered";
  right.customer.vip = !right.customer.vip;
  right.customer.addresses.push({ kind: "warehouse", city: "Campinas", country: "BR", zip: "13010-000" });
  right.items[0].qty += 2;
  right.items[1].unitPrice = 99.5;
  right.items.splice(4, 3);
  right.totals.shipping = 19.25;
  right.audit.push({ step: "delivered", actor: "courier", seq: 3 });
  diffCases.push({ left, right });
}
for (let v = 0; v < 3; v++) {
  const left = makeServiceConfig(v + 20);
  const right = makeServiceConfig(v + 20);
  right.version += 50;
  right.flags.enableBetaRouting = true;
  delete right.flags.legacyFallback;
  right.rateLimits.overrides["/api/v1/search"].rps = 750;
  delete right.rateLimits.overrides["/api/v1/health"];
  right.clusters[0].weight = 95;
  right.clusters[2].endpoints[1].healthy = true;
  right.clusters.pop();
  right.telemetry.tags.push("diff-verified");
  diffCases.push({ left, right });
}

// ---------------------------------------------------------------------------
// Serialize Binary Fixture
// ---------------------------------------------------------------------------

const chunks = [];
function pushU8(v) {
  const b = Buffer.allocUnsafe(1);
  b.writeUInt8(v, 0);
  chunks.push(b);
}
function pushU32(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(v >>> 0, 0);
  chunks.push(b);
}
function pushJson(obj) {
  const buf = Buffer.from(JSON.stringify(obj), "utf8");
  pushU32(buf.length);
  chunks.push(buf);
}

chunks.push(Buffer.from("JP6B", "ascii"));
pushU32(patchCases.length);
pushU32(mergeCases.length);
pushU32(diffCases.length);

for (const c of patchCases) {
  pushU8(c.expectOk);
  pushJson(c.doc);
  pushJson(c.patch);
}
for (const c of mergeCases) {
  pushJson(c.doc);
  pushJson(c.patch);
}
for (const c of diffCases) {
  pushJson(c.left);
  pushJson(c.right);
}

const outBuf = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, outBuf);

const sha256 = crypto.createHash("sha256").update(outBuf).digest("hex");
console.log(
  `Wrote ${OUT_PATH} (${outBuf.length} bytes, patch=${patchCases.length}, merge=${mergeCases.length}, diff=${diffCases.length}, sha256=${sha256})`
);
