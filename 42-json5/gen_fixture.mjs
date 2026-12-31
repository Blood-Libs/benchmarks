#!/usr/bin/env node
// Deterministic fixture generator for 42-json5 benchmark.
// Emits 32 realistic JSON5 1.0 documents separated by \0 (~65 KiB total):
//   - // single-line and /* multi-line */ comments
//   - trailing commas in objects and arrays
//   - unquoted identifier keys, single-quoted keys, double-quoted keys
//   - single-quoted strings, escaped double-quoted strings (\n, \t, \xNN, \uNNNN),
//     and backslash multi-line string continuations
//   - hexadecimal integers (0x..., 0X..., -0x...), explicit + signs, leading/trailing
//     decimal floats (.5, 5., -.75), and scientific notation with exact dyadic values
//   - strictly finite values (no Infinity/NaN/-0) for 1:1 serde_json::Value parity.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const regions = ["ap-northeast-1", "eu-west-1", "sa-east-1", "us-east-1"];
const envs = ["production", "staging", "canary", "sandbox"];
const protocols = ["http2", "grpc", "quic", "ws"];

function hex(n) {
  return (n >>> 0).toString(16).toUpperCase().padStart(6, "0");
}

function makeServiceConfig(i) {
  const region = regions[i % regions.length];
  const env = envs[i % envs.length];
  const proto = protocols[i % protocols.length];
  const port = 8000 + i * 32;
  const maskHex = `0x${hex(0x00A000 | (i * 0x137))}`;
  const maskUpper = `0X${hex(0x00FF00 | (i * 0x25))}`;
  const negHex = `-0x${(0x40 + i * 7).toString(16)}`;
  const fracLead = [".125", ".25", ".5", ".75", ".875"][i % 5];
  const trailFloat = `${3 + (i % 9)}.`;
  const negFrac = `-${[".25", ".5", ".75"][i % 3]}`;

  return `// Cluster service configuration #${i} (${region})
/*
 * Generated deterministic JSON5 workload document.
 * Covers comments, unquoted keys, hex literals, leading/trailing decimals,
 * single-quoted and multi-line strings, and trailing commas.
 */
{
  $schema: 'https://schemas.example.internal/service-v2.json',
  _revision: +${100 + i},
  active: ${i % 5 !== 0},
  auth: {
    /* Token verification settings */
    audience: 'svc-${String(i).padStart(2, "0")}.${region}',
    clockSkewSec: ${15 + (i % 4) * 5},
    issuer: "https://auth.${region}.example.net/v1",
    jwksPath: '/.well-known/jwks.json',
    optionalClient: ${i % 3 === 0 ? "null" : `'client-${i}'`},
  },
  banner: 'Service "edge-${i}" \\
running in ${env} (${region})',
  flags: {
    allowMask: ${maskHex},
    auditBits: ${maskUpper},
    deltaOffset: ${negHex},
    priority: +${1 + (i % 10)},
  },
  headers: {
    'x-cluster': 'edge-${String(i).padStart(2, "0")}',
    'x-env': '${env}',
    "x-escaped": "line1\\n\\t\\"quoted\\"\\\\\\x41\\u0042",
    'x-region': '${region}',
  },
  limits: {
    backoffFactor: ${fracLead},
    burstWindowSec: ${trailFloat},
    driftCorrection: ${negFrac},
    maxBatch: ${64 + (i % 8) * 32},
    queueCap: 1.5e2,
    sampleRatio: 2.5e-1,
  },
  listen: {
    host: '0.0.0.0',
    metricsPort: ${port + 1},
    port: ${port},
    protocol: '${proto}',
  },
  routes: [
    {
      cacheTtl: 0,
      method: 'GET',
      path: '/healthz',
      timeoutSec: .5,
    },
    {
      cacheTtl: ${120 + i * 10},
      method: 'GET',
      path: '/api/v2/catalog',
      timeoutSec: ${1 + (i % 4) * 0.25},
    },
    {
      cacheTtl: 0,
      method: 'POST',
      path: '/api/v2/dispatch',
      timeoutSec: ${2 + (i % 3) * 0.5},
    },
  ],
  tags: [
    '${env}',
    '${region}',
    '${proto}',
    'node-${i}',
  ],
}
`;
}

function makePipelineManifest(i) {
  const region = regions[(i + 1) % regions.length];
  const stages = [];
  for (let s = 0; s < 4; s++) {
    const w = ((s + 1) * 0.25 + (i % 4) * 0.125);
    const retries = s % 3;
    const enabled = (i + s) % 6 !== 0;
    stages.push(`    {
      // Stage ${s} of pipeline ${i}
      concurrency: +${2 << (s % 3)},
      enabled: ${enabled},
      id: 'stage_${i}_${s}',
      memoryMb: 0x${(256 + s * 128 + (i % 4) * 64).toString(16)},
      note: "step ${s} \\
weight=${w} region=${region}",
      retries: ${retries},
      threshold: ${s === 0 ? ".25" : s === 1 ? "4." : w},
    }`);
  }

  return `/* Pipeline manifest #${i} — JSON5 multi-stage spec */
{
  checkpoints: [
    { id: 0, offset: 0x0, ratio: .125, valid: true, },
    { id: 1, offset: 0x1000, ratio: .5, valid: true, },
    { id: 2, offset: 0x2800, ratio: .875, valid: ${i % 2 === 0}, },
  ],
  compression: {
    codec: 'zstd',
    level: +${1 + (i % 9)},
    minBytes: 0x400,
    ratioFloor: .75,
  },
  id: 'pipe-${String(i).padStart(2, "0")}',
  metadata: {
    'content-type': 'application/json5',
    owner: 'platform-eng',
    region: '${region}',
    releaseNote: 'Build #${i} \\
validated & "signed" \\
ready for rollout',
    retentionDays: ${30 + (i % 6) * 15},
  },
  metrics: {
    bias: -${[".125", ".25", ".5"][i % 3]},
    gain: ${2 + (i % 5)}.0,
    scale: 1.25e1,
    skew: -0x${(10 + i).toString(16)},
  },
  parent: ${i % 4 === 0 ? "null" : `'pipe-${String(i - 1).padStart(2, "0")}'`},
  stages: [
${stages.join(",\n")},
  ],
  version: [2, ${i % 10}, ${(i * 3) % 20},],
}
`;
}

const docs = [];
for (let i = 0; i < 32; i++) {
  docs.push(i % 2 === 0 ? makeServiceConfig(i) : makePipelineManifest(i));
}

const payload = Buffer.from(docs.join("\0"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(`wrote ${outPath}: ${payload.length} bytes (${docs.length} JSON5 documents)`);
