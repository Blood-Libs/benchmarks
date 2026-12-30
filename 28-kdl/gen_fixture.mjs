#!/usr/bin/env node
// Deterministic fixture generator for 28-kdl benchmark (KDL v2.0.0).
// Emits 30 realistic KDL v2.0.0 configuration documents separated by \0 (~85 KiB total).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const regions = ["us-east-1", "eu-west-1", "sa-east-1", "ap-northeast-1"];
const envs = ["prod", "staging", "canary"];

const docs = [];
for (let i = 0; i < 30; i++) {
  const region = regions[i % regions.length];
  const env = envs[i % envs.length];
  const basePort = 8000 + i * 10;
  const doc = `// Service topology #${i} (${region}/${env})
/* Nested /* block comment */ metadata */
(topology)cluster "edge-${String(i).padStart(2, "0")}" region="${region}" env=${env} active=#true max-nodes=(u32)1_024 {
    /- deprecated-node "old" flag=#false {
        ignored 123
    }
    (service)gateway host="0.0.0.0" port=(u16)${basePort} tls=#true timeout=2.5 weight=1.75 /- old-opt=99 {
        listen #"0.0.0.0:${basePort}"# proto="h2"
        listen #"0.0.0.0:${basePort + 1}"# proto="h3" quic=#true
        mode 0o755 flags=0b1010_0101 mask=0xFF00_00FF
        note """
            Cluster ${i} gateway in ${region}.
            Managed by automated rollout pipeline.
            """
        routes {
            route "/healthz" method="GET" cache=#false retries=0 timeout=0.5
            route "/api/v1/items" method="GET" cache=#true ttl=(sec)300 retries=3 timeout=4.25
            route "/api/v1/orders" method="POST" auth="jwt" retries=2 timeout=8.5 body-limit=1_048_576
            route "/assets/static" method="GET" immutable=#true fallback=#null
        }
    }
    (storage)database "primary-${i}" engine="sqlite" pool-size=16 wal=#true {
        replica "read-${i}-a" host="10.0.${i}.11" lag-ms=1.25 readonly=#true
        replica "read-${i}-b" host="10.0.${i}.12" lag-ms=2.5 readonly=#true
        backup schedule="0 3 * * *" retention-days=30 compress="zstd" encrypt=#true
    }
    workers {
        worker "ingest" concurrency=8 queue="events" batch=256 backoff=0.25
        worker "index" concurrency=4 queue="search" batch=128 backoff=0.5
        worker "notify" concurrency=2 queue="alerts" batch=64 backoff=1.5
    }
    observability {
        metrics enabled=#true path="/metrics" interval=15
        tracing enabled=#true sample-rate=0.25 exporter="otlp"
        labels service="edge-${i}" region="${region}" owner="platform\\team"
    }
}
`;
  docs.push(doc);
}

const payload = Buffer.from(docs.join("\0"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(`wrote ${outPath}: ${payload.length} bytes (${docs.length} KDL v2.0.0 documents)`);
