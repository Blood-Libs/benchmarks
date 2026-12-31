#!/usr/bin/env node
// Deterministic fixture generator for 38-avro benchmark (Apache Avro 1.11 OCF).
// Emits 1 valid Avro Object Container File (`Obj\x01`, codec "null", deterministic
// 16-byte sync marker) containing 120 `bench.avro.EventEnvelope` records split
// across 3 OCF data blocks (40 records per block).
//
// Map fields (`attrs: map<string>`) contain 0 or 1 entry per record so that
// Rust `HashMap<String, Value>` and Blood `Vec<(str, Value)>` re-encode
// bit-for-bit identical Avro binary datums with zero iteration-order drift.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const OCF_MAGIC = Buffer.from([0x4f, 0x62, 0x6a, 0x01]); // "Obj\x01"
const SYNC_MARKER = Buffer.from([
  0x10, 0x21, 0x32, 0x43, 0x54, 0x65, 0x76, 0x87,
  0x98, 0xa9, 0xba, 0xcb, 0xdc, 0xed, 0xfe, 0x0f,
]);

const SCHEMA_OBJ = {
  type: "record",
  name: "EventEnvelope",
  namespace: "bench.avro",
  doc: "Telemetry event envelope for 38-avro Blood vs Rust benchmark",
  fields: [
    { name: "id", type: "long" },
    { name: "ts_ms", type: "long" },
    {
      name: "level",
      type: {
        type: "enum",
        name: "LogLevel",
        symbols: ["DEBUG", "INFO", "WARN", "ERROR"],
      },
    },
    { name: "service", type: "string" },
    { name: "ok", type: "boolean" },
    { name: "latency_us", type: "int" },
    { name: "tags", type: { type: "array", items: "string" } },
    { name: "attrs", type: { type: "map", values: "string" } },
    { name: "payload", type: "bytes" },
    {
      name: "trace_id",
      type: { type: "fixed", name: "TraceId", size: 16 },
    },
    { name: "note", type: ["null", "string"], default: null },
  ],
};

function zigzagI64(n) {
  const v = BigInt(n);
  return ((v << 1n) ^ (v >> 63n)) & 0xffffffffffffffffn;
}

function encodeVarintU64(u) {
  let v = BigInt(u);
  const out = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}

function encodeLong(n) {
  return encodeVarintU64(zigzagI64(n));
}

function encodeInt(n) {
  return encodeLong(BigInt(n | 0));
}

function encodeBool(b) {
  return Buffer.from([b ? 1 : 0]);
}

function encodeBytes(buf) {
  return Buffer.concat([encodeLong(buf.length), buf]);
}

function encodeString(s) {
  return encodeBytes(Buffer.from(s, "utf8"));
}

function encodeStringArray(items) {
  if (items.length === 0) {
    return Buffer.from([0x00]);
  }
  const parts = [encodeLong(items.length)];
  for (const item of items) {
    parts.push(encodeString(item));
  }
  parts.push(Buffer.from([0x00]));
  return Buffer.concat(parts);
}

function encodeStringMap(entries) {
  if (entries.length === 0) {
    return Buffer.from([0x00]);
  }
  const parts = [encodeLong(entries.length)];
  for (const [k, v] of entries) {
    parts.push(encodeString(k), encodeString(v));
  }
  parts.push(Buffer.from([0x00]));
  return Buffer.concat(parts);
}

function encodeBytesMap(entries) {
  if (entries.length === 0) {
    return Buffer.from([0x00]);
  }
  const parts = [encodeLong(entries.length)];
  for (const [k, v] of entries) {
    parts.push(encodeString(k), encodeBytes(v));
  }
  parts.push(Buffer.from([0x00]));
  return Buffer.concat(parts);
}

const SERVICES = [
  "gateway-edge",
  "checkout-api",
  "ledger-core",
  "search-ranker",
  "dispatch-worker",
  "auth-signer",
];

const TAG_POOL = [
  "avro",
  "ocf",
  "stream",
  "edge",
  "produção",
  "latência",
  "canary",
  "v1.11",
  "br-sp",
  "telemetry",
];

const ATTR_KEYS = ["region", "cluster", "tenant", "release", "shard"];
const ATTR_VALS = [
  ["sa-east-1", "us-east-1", "eu-west-1", "ap-northeast-1"],
  ["prod-br-01", "prod-br-02", "prod-us-04", "stage-eu-01"],
  ["acme-corp", "nerd-core", "alpha-ops", "beta-labs"],
  ["v2.14.3", "v2.15.0", "v2.15.1", "v2.16.0-rc1"],
  ["shard-00", "shard-03", "shard-07", "shard-12"],
];

function makePayload(i) {
  const len = 48 + (i % 7) * 16; // 48..144 bytes
  const buf = Buffer.alloc(len);
  for (let j = 0; j < len; j++) {
    buf[j] = (i * 37 + j * 19 + 11) & 0xff;
  }
  return buf;
}

function makeTraceId(i) {
  const buf = Buffer.alloc(16);
  for (let j = 0; j < 16; j++) {
    buf[j] = ((i * 53 + j * 29 + 0xa5) ^ ((i + j) * 7)) & 0xff;
  }
  return buf;
}

function encodeEventRecord(i) {
  const id = 10_000_000n + BigInt(i) * 997n;
  const tsMs = 1_798_632_000_000n + BigInt(i) * 1357n;
  const levelIdx = i % 4; // 0=DEBUG, 1=INFO, 2=WARN, 3=ERROR
  const service = SERVICES[i % SERVICES.length];
  const ok = (i % 5) !== 3;
  const latencyUs = 120 + ((i * 733 + 41) % 48000);

  const tags =
    i % 10 === 0
      ? []
      : [
          TAG_POOL[i % TAG_POOL.length],
          TAG_POOL[(i * 3 + 1) % TAG_POOL.length],
          ...(i % 2 === 0 ? [TAG_POOL[(i * 5 + 2) % TAG_POOL.length]] : []),
          ...(i % 4 === 0 ? [TAG_POOL[(i * 7 + 3) % TAG_POOL.length]] : []),
        ];

  // 0 or 1 map entry per record guarantees 100% deterministic re-encoding
  // across Rust HashMap<String, Value> and Blood Vec<(str, Value)>.
  const attrs =
    i % 6 === 0
      ? []
      : (() => {
          const kIdx = i % ATTR_KEYS.length;
          const vList = ATTR_VALS[kIdx];
          return [[ATTR_KEYS[kIdx], vList[(i >>> 1) % vList.length]]];
        })();

  const payload = makePayload(i);
  const traceId = makeTraceId(i);

  // union ["null", "string"]: branch 0 = null, branch 1 = string
  const notePart =
    i % 3 === 0
      ? encodeLong(0)
      : Buffer.concat([
          encodeLong(1),
          encodeString(
            `evt #${String(i).padStart(3, "0")} on ${service} (ação ${ok ? "ok" : "retry"}, ${latencyUs}µs)`
          ),
        ]);

  return Buffer.concat([
    encodeLong(id),
    encodeLong(tsMs),
    encodeInt(levelIdx),
    encodeString(service),
    encodeBool(ok),
    encodeInt(latencyUs),
    encodeStringArray(tags),
    encodeStringMap(attrs),
    encodeBytes(payload),
    traceId,
    notePart,
  ]);
}

const schemaJson = JSON.stringify(SCHEMA_OBJ);
const header = Buffer.concat([
  OCF_MAGIC,
  encodeBytesMap([
    ["avro.schema", Buffer.from(schemaJson, "utf8")],
    ["avro.codec", Buffer.from("null", "utf8")],
    ["bench.producer", Buffer.from("38-avro-fixture", "utf8")],
  ]),
  SYNC_MARKER,
]);

const TOTAL_RECORDS = 120;
const BLOCK_COUNT = 3;
const RECORDS_PER_BLOCK = TOTAL_RECORDS / BLOCK_COUNT; // 40

const blocks = [];
for (let b = 0; b < BLOCK_COUNT; b++) {
  const start = b * RECORDS_PER_BLOCK;
  const datums = [];
  for (let k = 0; k < RECORDS_PER_BLOCK; k++) {
    datums.push(encodeEventRecord(start + k));
  }
  const blockPayload = Buffer.concat(datums);
  blocks.push(
    Buffer.concat([
      encodeLong(RECORDS_PER_BLOCK),
      encodeLong(blockPayload.length),
      blockPayload,
      SYNC_MARKER,
    ])
  );
}

const ocf = Buffer.concat([header, ...blocks]);
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, ocf);
console.log(
  `wrote ${outPath}: ${ocf.length} bytes (${TOTAL_RECORDS} records across ${BLOCK_COUNT} OCF blocks)`
);
