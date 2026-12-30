#!/usr/bin/env node
// Deterministic fixture generator for 30-promql benchmark (Prometheus PromQL 2.x/3.x).
// Emits 180 realistic PromQL production queries (newline-separated, ~18 KiB).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const services = ["api", "gateway", "checkout", "search", "billing", "worker"];
const regions = ["us-east", "eu-west", "sa-east", "ap-north"];
const windows = ["1m", "5m", "15m", "30m", "1h"];

const templates = [
  (i, svc, reg, win) =>
    `histogram_quantile(0.95, sum by (job, le) (rate(http_request_duration_seconds_bucket{code=~"2..",env!="dev",region="${reg}",service="${svc}"}[${win}])))`,
  (i, svc, reg, win) =>
    `sum without (instance) (irate(node_cpu_seconds_total{mode!="idle",region="${reg}"}[${win}])) / on (cluster) group_left (region) cluster_cpu_cores{env="prod"}`,
  (i, svc, reg, win) =>
    `topk(${5 + (i % 10)}, avg_over_time(process_resident_memory_bytes{job=~"${svc}|worker",region="${reg}"}[15m:30s] offset 5m))`,
  (i, svc, reg, win) =>
    `predict_linear(node_filesystem_free_bytes{mountpoint="/data",region="${reg}"}[${win}], 4 * 3600) < bool 0`,
  (i, svc, reg, win) =>
    `label_replace(up{job="${svc}",region="${reg}"}, "host", "$1", "instance", "([^:]+):.*")`,
  (i, svc, reg, win) =>
    `sum(increase(grpc_server_handled_total{grpc_code!="OK",service="${svc}"}[1h30m])) / sum(increase(grpc_server_handled_total{service="${svc}"}[1h30m])) * 100`,
  (i, svc, reg, win) =>
    `quantile by (service) (0.99, rate(db_query_seconds_sum{service="${svc}",region="${reg}"}[${win}]) / rate(db_query_seconds_count{service="${svc}",region="${reg}"}[${win}]))`,
  (i, svc, reg, win) =>
    `(sum by (job) (rate(http_requests_total{code=~"5..",job="${svc}"}[${win}])) unless on (job) maintenance_mode{job="${svc}"} == 1) or vector(0)`,
  (i, svc, reg, win) =>
    `max_over_time(rate(network_rx_bytes_total{iface=~"eth[0-9]+",region="${reg}"}[1m])[30m:1m] @ end()) - min_over_time(rate(network_rx_bytes_total{iface=~"eth[0-9]+",region="${reg}"}[1m])[30m:1m] @ start())`,
  (i, svc, reg, win) =>
    `count_values("version", build_info{service="${svc}",region="${reg}"}) + ignoring (version) group_left () (vector(0) * ${i % 7})`,
  (i, svc, reg, win) =>
    `clamp_min(clamp_max(deriv(queue_depth{queue="${svc}_${i % 4}"}[${win}]) * 60, 1000), -1000) + abs(vector(-2 ^ 3 + ${i % 13}))`,
  (i, svc, reg, win) =>
    `sum by (region, service) (changes(container_restarts_total{region="${reg}",service="${svc}"}[${win}]) > bool 2) and on (region) cluster_healthy{region="${reg}"} == 1`,
];

const lines = [];
for (let i = 0; i < 180; i++) {
  const svc = services[i % services.length];
  const reg = regions[i % regions.length];
  const win = windows[i % windows.length];
  lines.push(templates[i % templates.length](i, svc, reg, win));
}

const payload = Buffer.from(lines.join("\n"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(`wrote ${outPath}: ${payload.length} bytes (${lines.length} PromQL queries)`);
