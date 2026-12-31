#!/usr/bin/env node
// Deterministic fixture generator for 57-cddl benchmark (RFC 8610 CDDL JSON validation).
// Emits 1 realistic API/telemetry CDDL schema + 60 JSON instances (45 valid + 15 invalid),
// all separated by '\x00' (61 non-empty UTF-8 segments total).
//
// Parity invariants (Blood cddl vs Rust anweiss/cddl 0.11.0):
//   - Exercises maps, nested maps, arrays, prelude types (uint/int/tstr/bool/float),
//     optionals (?), occurrences (* and +), type choices (/), inclusive ranges (..),
//     and control operators (.size, .ge, .le).
//   - Every JSON float value carries an explicit non-zero fractional part (.25/.5/.75)
//     so JSON.stringify always emits a decimal point (parsed as Float, never Int, by
//     both serde_json and Blood's CborValue.from_json).
//   - Control operator targets match anweiss/cddl's typed numeric rules cleanly
//     (uint .le 60000, int .ge -500, float .ge 0.0, float .le 100.0, tstr .size ...).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TOTAL_INSTANCES = 60;

const SCHEMA = `; Telemetry API Event Envelope (RFC 8610)
telemetry-event = {
  schema-version: 1..4,
  service: tstr .size (3..32),
  env: tstr .size 4,
  severity: severity,
  trace-id: trace-id,
  ok: bool,
  status-code: 100..599,
  latency-ms: uint .le 60000,
  delta-offset: int .ge -500,
  cpu-load: float .ge 0.0,
  error-rate: float .le 100.0,
  host: host-info,
  tags: [ * tag ],
  samples: [ + sample ],
  ? region: region,
  ? note: tstr .size (1..64),
  ? retry-after: uint .le 3600
}

severity = "debug" / "info" / "warn" / "error"
region = "sa-east-1" / "us-east-1" / "eu-west-1" / "ap-northeast-1"
trace-id = uint / tstr .size (8..32)
tag = tstr .size (2..24)

host-info = {
  hostname: tstr .size (4..48),
  port: 1..65535,
  cores: uint .ge 1,
  ? rack: tstr .size (2..16)
}

sample = {
  metric: tstr .size (2..32),
  count: uint,
  temp-c: -40..125,
  value: float,
  ? unit: "ms" / "pct" / "mb" / "rps"
}
`;

const SERVICES = [
  "edge-gateway",
  "checkout-api",
  "ledger-writer",
  "search-index",
  "coupon-worker",
  "auth-verifier",
];
const ENVS = ["prod", "stag", "test"];
const SEVERITIES = ["debug", "info", "warn", "error"];
const REGIONS = ["sa-east-1", "us-east-1", "eu-west-1", "ap-northeast-1"];
const TAG_POOL = [
  "http2",
  "grpc",
  "tls13",
  "canary",
  "edge",
  "cache-hit",
  "batch-v2",
  "priority",
  "primary",
  "replica",
];
const METRICS = [
  "req_latency",
  "cpu_util",
  "heap_used",
  "queue_depth",
  "io_wait",
  "conn_pool",
];
const UNITS = ["ms", "pct", "mb", "rps"];
const STATUS_CODES = [200, 201, 204, 304, 400, 404, 429, 500, 502, 503];

// Helper guaranteeing non-zero fractional part so JSON.stringify always emits a decimal float.
function floatVal(whole, qIndex) {
  const fracs = [0.25, 0.5, 0.75];
  const f = fracs[Math.abs(qIndex) % fracs.length];
  return whole >= 0 ? whole + f : whole - f;
}

function makeValidInstance(i) {
  const svc = SERVICES[i % SERVICES.length];
  const env = ENVS[i % ENVS.length];
  const severity = SEVERITIES[i % SEVERITIES.length];
  const traceId =
    i % 2 === 0
      ? 100000 + i * 7919
      : `tr-${String(i).padStart(4, "0")}-${svc.slice(0, 6)}`;
  const statusCode = STATUS_CODES[i % STATUS_CODES.length];
  const ok = statusCode < 400;
  const latencyMs = 15 + ((i * 977) % 55000);
  const deltaOffset = ((i * 67) % 900) - 450; // [-450, 449], always >= -500
  const cpuLoad = floatVal((i * 11) % 95, i); // [0.25, 94.75]
  const errorRate = floatVal((i * 7) % 45, i + 1); // [0.25, 44.75]

  const host = {
    hostname: `node-${String((i % 32) + 1).padStart(2, "0")}.${env}.internal`,
    port: 8000 + (i % 1200),
    cores: 2 + (i % 16) * 2,
  };
  if (i % 2 === 0) {
    host.rack = `rk-${String((i % 12) + 1).padStart(2, "0")}`;
  }

  const tagCount = i % 5; // 0..4 tags (exercises empty [] and multi-tag arrays)
  const tags = [];
  for (let t = 0; t < tagCount; t++) {
    tags.push(TAG_POOL[(i + t * 3) % TAG_POOL.length]);
  }

  const sampleCount = 2 + (i % 4); // 2..5 samples
  const samples = [];
  for (let s = 0; s < sampleCount; s++) {
    const sample = {
      metric: METRICS[(i + s) % METRICS.length],
      count: (i + 1) * 10 + s * 7,
      "temp-c": ((i * 13 + s * 19) % 150) - 35, // [-35, 114] within -40..125
      value: floatVal(((i * 5 + s * 17) % 80) - 10, i + s),
    };
    if ((i + s) % 2 === 0) {
      sample.unit = UNITS[(i + s) % UNITS.length];
    }
    samples.push(sample);
  }

  const obj = {
    "schema-version": 1 + (i % 4),
    service: svc,
    env,
    severity,
    "trace-id": traceId,
    ok,
    "status-code": statusCode,
    "latency-ms": latencyMs,
    "delta-offset": deltaOffset,
    "cpu-load": cpuLoad,
    "error-rate": errorRate,
    host,
    tags,
    samples,
  };

  if (i % 3 !== 0) {
    obj.region = REGIONS[i % REGIONS.length];
  }
  if (i % 2 === 1) {
    obj.note = `telemetry event #${i} from ${svc}`;
  }
  if (!ok && i % 2 === 0) {
    obj["retry-after"] = 30 + (i % 300);
  }

  return obj;
}

// 15 unambiguous RFC 8610 violations (one per invalid instance).
function makeInvalidInstance(i, badIdx) {
  const obj = makeValidInstance(i);
  switch (badIdx) {
    case 0:
      obj["schema-version"] = 5; // violates 1..4
      break;
    case 1:
      obj.service = "ab"; // violates tstr .size (3..32)
      break;
    case 2:
      obj.env = "production"; // violates tstr .size 4
      break;
    case 3:
      obj.severity = "critical"; // not in severity type choice
      break;
    case 4:
      obj["status-code"] = 600; // violates 100..599
      break;
    case 5:
      obj["latency-ms"] = 60001; // violates uint .le 60000
      break;
    case 6:
      obj["delta-offset"] = -501; // violates int .ge -500
      break;
    case 7:
      obj["cpu-load"] = -1.25; // violates float .ge 0.0
      break;
    case 8:
      obj["error-rate"] = 100.5; // violates float .le 100.0
      break;
    case 9:
      obj.ok = "yes"; // violates bool
      break;
    case 10:
      obj.samples = []; // violates [ + sample ]
      break;
    case 11:
      obj.samples[0]["temp-c"] = 130; // violates -40..125
      break;
    case 12:
      obj.samples[0].count = -1; // violates uint
      break;
    case 13:
      delete obj.service; // missing required member
      break;
    case 14:
      obj["unexpected-key"] = 42; // extra member in closed map
      break;
    default:
      throw new Error(`unexpected badIdx ${badIdx}`);
  }
  return obj;
}

const segments = [SCHEMA];
let validCount = 0;
let invalidCount = 0;

for (let i = 0; i < TOTAL_INSTANCES; i++) {
  if (i % 4 === 3) {
    const badIdx = Math.floor(i / 4); // 0..14
    segments.push(JSON.stringify(makeInvalidInstance(i, badIdx)));
    invalidCount++;
  } else {
    segments.push(JSON.stringify(makeValidInstance(i)));
    validCount++;
  }
}

const bytes = Buffer.from(segments.join("\0"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, bytes);
console.log(
  `wrote ${outPath}: ${bytes.length} bytes (1 CDDL schema + ${TOTAL_INSTANCES} JSON instances: ${validCount} valid, ${invalidCount} invalid)`
);
