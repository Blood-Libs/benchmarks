#!/usr/bin/env node
// Deterministic fixture generator for 50-ion benchmark (Amazon Ion 1.0 Text stream).
// Emits 1 valid Ion 1.0 UTF-8 text stream (~60 KiB) containing 80 annotated top-level
// telemetry event structs covering all 13 Ion 1.0 types, all 13 typed nulls, multiple
// annotations, nested structs/lists/s-expressions with operator symbols, exact decimals
// (including negative zero and scientific notation), IEEE-754 floats (dyadic finite,
// -0e0, +inf, -inf, nan), multi-precision/multi-offset timestamps, short & long strings
// with UTF-8 accents and escapes, quoted & unquoted symbols, Base64 blobs, and ASCII clobs.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TOTAL_EVENTS = 80;

const TOP_ANNOTATIONS = [
  "event",
  "event::v1",
  "audit::metric",
  "'telemetry.v2'::event",
];

const SERVICES = [
  "gateway-edge",
  "checkout-api",
  "ledger-core",
  "search-ranker",
  "dispatch-worker",
  "auth-signer",
];

const KINDS = [
  "'INFO'",
  "'WARN'",
  "'ERROR'",
  "DEBUG",
  "'high-priority'",
  "'br-sp'",
];

const REGIONS = ["sa-east-1", "us-east-1", "eu-west-1", "ap-northeast-1"];
const CLUSTERS = ["prod-br-01", "prod-br-02", "prod-us-04", "stage-eu-01"];
const TAG_POOL = [
  "ion",
  "binary",
  "stream",
  "edge",
  "produção",
  "latência",
  "canary",
  "v1.0",
  "br-sp",
  "telemetry",
];

const TYPED_NULLS = [
  "null",
  "null.bool",
  "null.int",
  "null.float",
  "null.decimal",
  "null.timestamp",
  "null.string",
  "null.symbol",
  "null.blob",
  "null.clob",
  "null.list",
  "null.sexp",
  "null.struct",
];

const CURRENCIES = ["usd", "brl", "eur"];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function pad3(n) {
  return String(n).padStart(3, "0");
}

function formatIntWithUnderscores(n) {
  const neg = n < 0;
  const s = String(Math.abs(n));
  if (s.length <= 3) return neg ? `-${s}` : s;
  const parts = [];
  for (let end = s.length; end > 0; end -= 3) {
    parts.push(s.slice(Math.max(0, end - 3), end));
  }
  parts.reverse();
  return (neg ? "-" : "") + parts.join("_");
}

function makeIdLiteral(i) {
  switch (i % 4) {
    case 0:
      return formatIntWithUnderscores(10_000_000 + i * 997);
    case 1:
      return formatIntWithUnderscores(-(50_000 + i * 131));
    case 2: {
      const val = (0x1a2b0000 + i * 0x107) >>> 0;
      const hi = ((val >>> 16) & 0xffff).toString(16).padStart(4, "0");
      const lo = (val & 0xffff).toString(16).padStart(4, "0");
      return `0x${hi}_${lo}`;
    }
    default: {
      const val = 0x800 + ((i * 37 + 13) & 0x7ff);
      const bin = val.toString(2).padStart(12, "0");
      return `0b${bin.slice(0, 4)}_${bin.slice(4, 8)}_${bin.slice(8, 12)}`;
    }
  }
}

function makeTimestamp(i) {
  const day = 1 + (i % 28);
  const hour = (8 + i * 3) % 24;
  const min = (i * 7) % 60;
  const sec = (i * 11) % 60;
  const ms = (i * 137 + 5) % 1000;
  switch (i % 8) {
    case 0:
      return `2026-05-${pad2(day)}T${pad2(hour)}:${pad2(min)}:${pad2(sec)}Z`;
    case 1:
      return `2026-05-${pad2(day)}T${pad2(hour)}:${pad2(min)}:${pad2(sec)}.${pad3(ms)}Z`;
    case 2:
      return `2026-05-${pad2(day)}T${pad2(hour)}:${pad2(min)}:${pad2(sec)}.${pad3(ms)}-03:00`;
    case 3:
      return `2026-05-${pad2(day)}T${pad2(hour)}:${pad2(min)}+02:00`;
    case 4:
      return `2026-05-${pad2(day)}T${pad2(hour)}:${pad2(min)}:${pad2(sec)}-00:00`;
    case 5:
      return `2026-05-${pad2(day)}T`;
    case 6:
      return `2026-${pad2(1 + (i % 12))}T`;
    default:
      return `${2020 + (i % 7)}T`;
  }
}

function makeDecimal(i) {
  const cur = CURRENCIES[i % CURRENCIES.length];
  switch (i % 6) {
    case 0: {
      const whole = 100 + i * 17;
      const cents = (i * 23 + 45) % 100;
      return `${cur}::${whole}.${pad2(cents)}`;
    }
    case 1: {
      const whole = 10 + i * 3;
      const mills = (i * 71 + 50) % 1000;
      return `${cur}::-${whole}.${pad3(mills)}`;
    }
    case 2:
      return `${cur}::0d0`;
    case 3:
      return `${cur}::-0.00`;
    case 4:
      return `${cur}::${4500 + i * 25}d-3`;
    default:
      return `${cur}::${12 + i}d2`;
  }
}

function makeFloat(i) {
  // Finite floats are exact dyadic fractions (k / 16) so IEEE-754 f32/f64 and
  // 10000x quantization have zero rounding ambiguity across parsers.
  switch (i % 10) {
    case 0:
      return "1.5e0";
    case 1:
      return "-0.25e0";
    case 2:
      return `${12 + (i % 15)}.75e0`;
    case 3:
      return `${(i % 20) + 1}.125e0`;
    case 4:
      return `-${(i % 10) + 2}.625e0`;
    case 5:
      return "0e0";
    case 6:
      return "-0e0";
    case 7:
      return "+inf";
    case 8:
      return "-inf";
    default:
      return "nan";
  }
}

function makeBlobBase64(i) {
  const len = 72 + (i % 6) * 16; // 72..152 bytes -> ~96..204 Base64 chars
  const buf = Buffer.alloc(len);
  for (let j = 0; j < len; j++) {
    buf[j] = (i * 37 + j * 19 + 11) & 0xff;
  }
  return buf.toString("base64");
}

function makeSExp(i) {
  const a = (i % 9) + 1;
  const b = ((i * 3) % 11) + 2;
  switch (i % 4) {
    case 0:
      return `expr::(${a} + ${b})`;
    case 1:
      return `rule::(score >= ${50 + (i % 40)} && retries < ${(i % 4) + 2})`;
    case 2:
      return `calc::(+ ${a * 10} (* ${b} 4))`;
    default:
      return `pipe::(filter (latency <= ${200 + i * 5}) (region == 'sa-east-1'))`;
  }
}

function makeEvent(i) {
  const ann = TOP_ANNOTATIONS[i % TOP_ANNOTATIONS.length];
  const service = SERVICES[i % SERVICES.length];
  const kind = KINDS[i % KINDS.length];
  const ok = i % 5 !== 3;
  const region = REGIONS[i % REGIONS.length];
  const cluster = CLUSTERS[(i >>> 1) % CLUSTERS.length];
  const latencyUs = 120 + ((i * 733 + 41) % 48000);
  const retries = i % 4;
  const shard = `shard-${pad2(i % 16)}`;

  const tags = [
    TAG_POOL[i % TAG_POOL.length],
    TAG_POOL[(i * 3 + 1) % TAG_POOL.length],
    TAG_POOL[(i * 5 + 2) % TAG_POOL.length],
    ...(i % 2 === 0 ? [TAG_POOL[(i * 7 + 3) % TAG_POOL.length]] : []),
  ];
  const tagsLiteral = `[${tags.map((t) => `"${t}"`).join(", ")}]`;

  const metricsLiteral = `[${latencyUs}, ${latencyUs + 45}, ${retries * 100 + (i % 31)}, ${i * 17 - 120}]`;

  const clobLiteral = `{{"hdr: v1.0; svc=${service}; shard=${shard}\\nregion=${region}; trace=t-${pad3(i)}"}}`;
  const blobB64 = makeBlobBase64(i);
  const summaryLiteral =
    i % 3 === 0
      ? `'''event #${pad3(i)} on ${service}\ncluster=${cluster} ok=${ok}'''`
      : `"evt #${pad3(i)} on ${service} (ação ${ok ? "ok" : "retry"}, ${latencyUs}\\u00B5s)\\ncluster=\\"${cluster}\\""`;

  const noteLiteral =
    i % 3 === 2
      ? `diag::"record ${pad3(i)} verified on ${region}/${shard}"`
      : TYPED_NULLS[i % TYPED_NULLS.length];

  const comment = i % 10 === 0 ? `/* batch ${(i / 10) | 0}: events ${i}..${i + 9} */\n` : "";

  return `${comment}${ann}::{
  id: ${makeIdLiteral(i)},
  ts: ${makeTimestamp(i)},
  ok: ${ok},
  amount: ${makeDecimal(i)},
  score: ${makeFloat(i)},
  kind: ${kind},
  service: "${service}",
  tags: ${tagsLiteral},
  metrics: ${metricsLiteral},
  context: {
    region: '${region}',
    cluster: "${cluster}",
    shard: '${shard}',
    latency_us: ${latencyUs},
    retries: ${retries},
    headers: ${clobLiteral}
  },
  payload: sha256::{{${blobB64}}},
  meta: ${makeSExp(i)},
  summary: ${summaryLiteral},
  note: ${noteLiteral}
}`;
}

const parts = [
  "$ion_1_0",
  "// Deterministic Amazon Ion 1.0 Text fixture for 50-ion Blood vs Rust benchmark",
];

for (let i = 0; i < TOTAL_EVENTS; i++) {
  parts.push(makeEvent(i));
}

const text = parts.join("\n") + "\n";
const bytes = Buffer.from(text, "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, bytes);
console.log(
  `wrote ${outPath}: ${bytes.length} bytes (${TOTAL_EVENTS} annotated top-level Ion 1.0 elements)`
);
