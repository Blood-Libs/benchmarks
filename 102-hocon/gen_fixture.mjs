#!/usr/bin/env node
// Deterministic HOCON benchmark fixture generator for 102-hocon (Blood vs Rust).
// Produces _bench/102-hocon/fixture.bin with zero Math.random() and zero wall-clock reads.
//
// Binary layout ("HOC1"):
//   [0..4]   ASCII magic "HOC1"
//   [4..8]   n_docs: u32 LE
//   Repeated n_docs times:
//     [doc_len: u32 LE][doc_utf8_bytes: doc_len]

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function buildDocs() {
  const rng = makeRng(0x1020_cafe);
  const docs = [];

  // Doc 1: Brace-omitted microservice config with deep path merges, substitutions, units, and comments
  docs.push(`# Core microservice configuration (brace-omitted HOCON)
// Region defaults shared across services
defaults {
  region = "us-east-1"
  host = "10.20.0.10"
  base-port = 8000
  retries = 3
  keepalive = true
}

limits {
  timeout = 250ms
  max_body = 16MiB
}

service {
  name = "orders-api"
  env = "production"
  endpoint = "https://"\${defaults.host}":"\${defaults.base-port}"/v2"
  region = \${?defaults.region}
  http {
    port = 8080
    workers = 16
    tls = true
    compression = "zstd"
  }
  db {
    host = "db-primary.internal"
    port = 5432
    pool-size = 32
    ssl-mode = "verify-full"
  }
}

// Deep merge additional fields and overrides via dotted paths
service.http.idle-timeout = 30s
service.http.max-connections = 4096
service.db.pool-size = 64
service.db.read-replicas = [
  "db-ro-1.internal"
  "db-ro-2.internal"
  "db-ro-3.internal"
]

service {
  metrics {
    enabled = true
    prefix = "orders_" \${defaults.region}
    sample-rate = 0.25
    histograms = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0]
  }
}
`);

  // Doc 2: Braced API gateway with object/array concatenation, self-reference, and += appends
  docs.push(`{
  # API Gateway topology
  common-headers = {
    "x-powered-by": "blood-edge"
    "x-frame-options": "DENY"
  }

  limits = {
    timeout = 30s
    max_body = 512kB
  }

  base-middlewares = ["request-id", "metrics"]
  middlewares = \${base-middlewares} ["auth", "rate-limit"]

  routes += {
    name = "users"
    prefix = "/api/v1/users"
    upstream = "users.svc.local"
    headers = \${common-headers} { "x-service": "users" }
    methods = ["GET", "POST", "PUT"]
  }
  routes += {
    name = "billing"
    prefix = "/api/v1/billing"
    upstream = "billing.svc.local"
    headers = \${common-headers} { "x-service": "billing" }
    methods = ["GET", "POST"]
  }
  routes += {
    name = "search"
    prefix = "/api/v1/search"
    upstream = "search.svc.local"
    headers = \${common-headers} { "x-service": "search" }
    methods = ["GET"]
  }

  extra-tags = ["edge", "v2"]
  extra-tags = \${extra-tags} ["canary", "eu-west"]

  appended-tags = ["edge", "v2"]
  appended-tags += "canary"
  appended-tags += "strict-tls"

  merged-policy = { rate: 1000, burst: 200 }
  merged-policy = \${merged-policy} { window-sec: 60, enforce: true }
}
`);

  // Doc 3: Escapes, UTF-16 surrogate pairs, multiline strings with trailing quotes, null/bools/floats
  docs.push(`// Observability & notification templates
limits {
  timeout = 5m
  max_body = 1.5KiB
}

templates {
  greeting = "hello \\"world\\"\\nline2\\t\\u00e9\\u4e2d\\ud83d\\ude03"
  escaped-path = "C:\\\\var\\\\log\\\\app\\/service.log"
  banner = """
  ======================================
  HOCON "Observability" Pipeline v2
  Supports raw \\n and \\t without escape
  ======================================
  """
  quoted-end = """ends with quote""""
  double-quoted-end = """ends with two"""""
}

scalars {
  zero = 0
  neg-int = -987654321
  big-int = 1234567890123
  pi = 3.141592653589793
  neg-flt = -0.000125
  sci-flt = 6.022e23
  flag-t = true
  flag-f = false
  empty-val = null
  unquoted-msg = hello world from hocon
  concat-msg = "prefix " "middle " 42 " tail"
  empty-obj = {}
  empty-arr = []
  mixed-arr = [1, -2, 3.5, true, false, null, "ok", { k: "v" }]
}
`);

  // Doc 4: Cluster & scheduler config with forward/backward substitutions and repeated self-ref array of objects
  docs.push(`# Cluster topology and scheduler
limits {
  timeout = 1.5h
  max_body = 2GB
}

cluster {
  datacenter = "dc-br-01"
  seed-banner = \${cluster.datacenter}"-cluster"
  forward-ref = \${late-value}
  late-mirror = \${?late-number}
}

late-value = "resolved-after-declaration"
late-number = 4096

workers = [
  { id: 1, role: "ingest", threads: 8 }
  { id: 2, role: "index", threads: 16 }
]
workers = \${workers} [
  { id: 3, role: "query", threads: 12 }
  { id: 4, role: "compact", threads: 4 }
]
workers = \${workers} [
  { id: 5, role: "monitor", threads: 2 }
]

scheduler {
  cron-jobs += { name: "cleanup", interval: 1d, enabled: true }
  cron-jobs += { name: "backup", interval: 6h, enabled: true }
  cron-jobs += { name: "audit", interval: 15m, enabled: false }
}
`);

  // Doc 5: Pure JSON-superset heavy numeric & nested catalog config
  const catalogItems = [];
  for (let i = 0; i < 36; i++) {
    const sku = `SKU-${String(1000 + i)}`;
    const price = ((rng() % 9500) + 100) / 4.0;
    const stock = (rng() % 500);
    const active = (rng() % 2) === 0;
    const w0 = (rng() % 100) - 50;
    const w1 = (rng() % 100) - 50;
    const w2 = (rng() % 100) - 50;
    catalogItems.push(
      `    {"sku": "${sku}", "price": ${price}, "stock": ${stock}, "active": ${active}, "weights": [${w0}, ${w1}, ${w2}], "meta": {"tier": ${(i % 4) + 1}, "note": null}}`
    );
  }
  docs.push(`{
  "limits": {
    "timeout": "2d",
    "max_body": "64MB"
  },
  "catalog": {
    "version": 7,
    "currency": "USD",
    "items": [
${catalogItems.join(",\n")}
    ]
  }
}
`);

  // Docs 6..12: 7 deterministic generated realistic multi-service enterprise configs
  const regions = ["us-east-1", "us-west-2", "eu-central-1", "sa-east-1", "ap-northeast-1"];
  const codecs = ["gzip", "zstd", "lz4", "br", "none"];
  const levels = ["trace", "debug", "info", "warn", "error"];
  const timeouts = ["100ms", "250ms", "500ms", "2s", "15s", "1m", "30m", "2h"];
  const sizes = ["4KiB", "64KiB", "512kB", "2MiB", "16MB", "128MiB", "1GB"];

  for (let d = 0; d < 7; d++) {
    const lines = [];
    const region = regions[d % regions.length];
    const docTimeout = timeouts[d % timeouts.length];
    const docMaxBody = sizes[d % sizes.length];
    const useBraces = (d % 2) === 0;

    if (useBraces) lines.push("{");
    lines.push(`# Generated service bundle #${d + 1}`);
    lines.push(`global {`);
    lines.push(`  cluster = "prod-${region}-${d + 1}"`);
    lines.push(`  domain = "svc-${d + 1}.internal"`);
    lines.push(`  base-port = ${9000 + d * 100}`);
    lines.push(`  log-level = "${levels[d % levels.length]}"`);
    lines.push(`}`);
    lines.push(`limits {`);
    lines.push(`  timeout = ${docTimeout}`);
    lines.push(`  max_body = ${docMaxBody}`);
    lines.push(`}`);
    lines.push(`base-labels = ["prod", "${region}"]`);
    lines.push(`shared-tls = { enabled: true, min-version: "1.3", ocsp: true }`);

    const nServices = 10;
    for (let s = 0; s < nServices; s++) {
      const port = 9000 + d * 100 + s;
      const workers = 2 + (rng() % 30);
      const ratio = ((rng() % 80) + 1) / 8.0;
      const codec = codecs[rng() % codecs.length];
      const enabled = (rng() % 3) !== 0;
      const svcName = `svc_${d}_${s}`;

      lines.push(`services.${svcName} {`);
      lines.push(`  id = ${d * 100 + s}`);
      lines.push(`  host = "${svcName}."\${global.domain}`);
      lines.push(`  url = "https://${svcName}."\${global.domain}":${port}/health"`);
      lines.push(`  port = ${port}`);
      lines.push(`  workers = ${workers}`);
      lines.push(`  ratio = ${ratio}`);
      lines.push(`  enabled = ${enabled}`);
      lines.push(`  codec = "${codec}"`);
      lines.push(`  tls = \${shared-tls} { sni: "${svcName}.edge" }`);
      lines.push(`  merged-labels = \${base-labels} ["${svcName}", "${codec}"]`);
      lines.push(`  labels = ["${svcName}", "${codec}"]`);
      lines.push(`  retry-delays-ms = [${10 + (rng() % 50)}, ${100 + (rng() % 100)}, ${500 + (rng() % 500)}]`);
      lines.push(`}`);
      // Second pass deep merge onto the same service via dotted paths
      lines.push(`services.${svcName}.observability.log-level = \${?global.log-level}`);
      lines.push(`services.${svcName}.observability.cluster = \${global.cluster}`);
      lines.push(`services.${svcName}.observability.tracing = ${(s % 2) === 0}`);
      lines.push(`services.${svcName}.labels += "tier-${(s % 3) + 1}"`);
      if (s % 4 === 0) {
        lines.push(`services.${svcName}.banner = """service ${svcName} on "${region}"\nport=${port}"""`);
      }
    }

    // Add a += audit log list per doc
    for (let k = 0; k < 4; k++) {
      lines.push(`audit-entries += { seq: ${k + 1}, code: ${200 + (rng() % 5) * 100}, tag: "ev-${d}-${k}" }`);
    }

    if (useBraces) lines.push("}");
    docs.push(lines.join("\n") + "\n");
  }

  return docs;
}

function main() {
  const docs = buildDocs();
  const encodedDocs = docs.map((s) => Buffer.from(s, "utf8"));
  let totalBytes = 8;
  for (const b of encodedDocs) {
    totalBytes += 4 + b.length;
  }

  const out = Buffer.alloc(totalBytes);
  out.write("HOC1", 0, 4, "ascii");
  out.writeUInt32LE(encodedDocs.length, 4);
  let off = 8;
  for (const b of encodedDocs) {
    out.writeUInt32LE(b.length, off);
    off += 4;
    b.copy(out, off);
    off += b.length;
  }

  fs.writeFileSync(OUT_PATH, out);
  const sha = crypto.createHash("sha256").update(out).digest("hex");
  console.log(`wrote ${OUT_PATH}: ${encodedDocs.length} docs, ${out.length} bytes, sha256=${sha}`);
}

main();
