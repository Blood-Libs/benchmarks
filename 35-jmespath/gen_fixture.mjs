#!/usr/bin/env node
// Deterministic fixture generator for 35-jmespath benchmark.
// Emits 1 rich AWS-style cloud service inventory JSON document (141 nested objects:
// 64 service instances with nested metrics + 4 clusters + 4 regions + account/owner + quotas)
// followed by 20 realistic JMESPath expressions separated by \x00.
//
// Parity invariants:
// - All JSON object keys are emitted in strictly alphabetical ASCII order.
// - Numbers are pure integers or exact dyadic fractions (.25 / .5 / .75); avg() targets
//   produce exact dyadic results (7.5 and 16.5).
// - All sort_by / max_by keys (`score`, `latency_ms`, `metrics.rps`, `capacity`) are strictly
//   unique across items so sorting and extrema have zero tie ambiguity.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const regions = ["ap-northeast-1", "eu-west-1", "sa-east-1", "us-east-1"];
const azLetters = ["a", "b", "c"];
const prefixes = ["api", "auth", "billing", "cache", "ingest", "queue", "search", "worker"];
const tiers = ["canary", "prod", "staging"];
const tagPool = ["arm64", "edge", "gpu", "mesh", "nvme", "pci", "public", "tls13"];
const cpuChoices = [2, 4, 8, 16];
const memChoices = [4, 8, 16, 32, 64];

const instances = [];
for (let i = 0; i < 64; i++) {
  const region = regions[i % regions.length];
  const az = `${region}${azLetters[i % azLetters.length]}`;
  const prefix = prefixes[i % prefixes.length];
  const id = `svc-${String(i).padStart(3, "0")}`;
  const name = `${prefix}-${region.slice(0, 2)}-${String(i).padStart(2, "0")}`;
  const active = i % 2 === 0;
  const tier = i % 4 === 0 ? "canary" : i % 2 === 0 ? "prod" : "staging";
  const cpu_cores = cpuChoices[i % cpuChoices.length];
  const mem_gb = memChoices[i % memChoices.length];
  // Exact multiples of 0.25
  const cost_qtr = 1 + (i % 12) * 0.25;
  // Strictly unique bijections on 0..63 (gcd(29,64)=1, gcd(17,64)=1, gcd(37,64)=1)
  const score = 100 + ((i * 29 + 7) % 64) * 5;
  const latency_ms = 15 + ((i * 17 + 3) % 64) * 2;
  const rps = 500 + ((i * 37 + 11) % 64) * 25;
  // For even i (active === true), i % 8 cycles equally over 0,2,4,6 -> p99_ms in {12, 15, 18, 21}, exact avg = 16.5
  const p99_ms = 12 + (i % 8) * 1.5;
  const errors = (i * 7 + 1) % 19;

  const alias = i % 5 === 0 ? `edge-alias-${i}` : null;
  const fallback_name = i % 3 === 0 ? `fb-${id}` : null;
  const tags = [
    `env:${tier}`,
    tagPool[i % tagPool.length],
    tagPool[(i * 3 + 2) % tagPool.length],
  ];

  // Keys strictly alphabetical ASCII order
  instances.push({
    active,
    alias,
    az,
    cost_qtr,
    cpu_cores,
    fallback_name,
    id,
    latency_ms,
    mem_gb,
    metrics: {
      errors,
      p99_ms,
      rps,
    },
    name,
    region,
    score,
    tags,
    tier,
  });
}

const inventory = {
  account: {
    id: "acct-90421",
    org: "acme-cloud",
    owner: {
      email: "platform-ops@acme.example",
      team: "core-infra",
    },
    tier: "enterprise",
  },
  clusters: [
    { active: true, az_count: 3, budget_usd: 42000, name: "ap-core", primary_az: "ap-northeast-1a", region: "ap-northeast-1" },
    { active: true, az_count: 3, budget_usd: 56000, name: "eu-core", primary_az: "eu-west-1a", region: "eu-west-1" },
    { active: false, az_count: 2, budget_usd: 18500, name: "sa-edge", primary_az: "sa-east-1a", region: "sa-east-1" },
    { active: true, az_count: 4, budget_usd: 94000, name: "us-prime", primary_az: "us-east-1a", region: "us-east-1" },
  ],
  instances,
  quotas: {
    max_clusters: 12,
    max_cpu_cores: 2048,
    max_instances: 256,
    max_mem_gb: 8192,
    max_regions: 8,
  },
  regions: {
    "ap-northeast-1": { capacity: 1400, primary_az: "ap-northeast-1a", status: "healthy" },
    "eu-west-1": { capacity: 1850, primary_az: "eu-west-1a", status: "healthy" },
    "sa-east-1": { capacity: 620, primary_az: "sa-east-1a", status: "degraded" },
    "us-east-1": { capacity: 2600, primary_az: "us-east-1a", status: "healthy" },
  },
};

const expressions = [
  // 1. Deep path navigation
  "account.owner.email",
  // 2. Indexed path navigation
  "clusters[3].primary_az",
  // 3. Quoted identifier navigation
  'regions."us-east-1".primary_az',
  // 4. List wildcard projection
  "instances[*].name",
  // 5. Compound numeric + boolean filter
  "instances[?active && cpu_cores >= `8`].id",
  // 6. Filter with starts_with()
  "instances[?starts_with(name, 'api-')].name",
  // 7. Filter with contains() on array + logical OR
  "instances[?contains(tags, 'gpu') || tier == 'canary'].id",
  // 8. Negated filter + contains() on string + multiselect list
  "instances[?!active && contains(region, 'east')].[id, region, cpu_cores]",
  // 9. Flatten projection + pipe + slice
  "instances[*].tags[] | [0:24]",
  // 10. Stepped slice projection
  "instances[4:44:2].id",
  // 11. Reverse slice projection
  "clusters[::-1].name",
  // 12. Filtered multiselect list
  "instances[?tier == 'prod'].[id, name, cpu_cores, mem_gb, active]",
  // 13. Filtered multiselect hash (non-alphabetical key declaration to test canonical sort fold)
  "instances[?active && mem_gb >= `32`].{tier: tier, id: id, rps: metrics.rps, cost: cost_qtr}",
  // 14. sort_by() + pipe + slice + multiselect list
  "sort_by(instances, &score) | [:12].[id, score, region]",
  // 15. Filter + pipe + sort_by() + projection + join()
  "instances[?region == 'us-east-1'] | sort_by(@, &latency_ms) | [*].id | join(', ', @)",
  // 16. max_by() + multiselect hash
  "max_by(instances, &metrics.rps).{id: id, name: name, rps: metrics.rps}",
  // 17. Aggregations: avg(), sum(), length() in multiselect hash
  "{avg_cpu: avg(instances[*].cpu_cores), avg_p99: avg(instances[?active].metrics.p99_ms), count: length(instances), total_mem: sum(instances[*].mem_gb), total_rps: sum(instances[?active].metrics.rps)}",
  // 18. keys() and values() on objects
  "{quota_keys: keys(quotas), quota_vals: values(quotas), region_keys: keys(regions)}",
  // 19. map() + expref + not_null() across nullable fields
  "map(&not_null(alias, fallback_name, name), instances[:20])",
  // 20. Object wildcard + pipe + sort_by() + max_by() + length()
  "regions.* | sort_by(@, &capacity) | {azs: [*].primary_az, count: length(@), top_az: max_by(@, &capacity).primary_az}",
];

const jsonDoc = JSON.stringify(inventory);
const parts = [jsonDoc, ...expressions];
const payload = Buffer.from(parts.join("\0"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(
  `wrote ${outPath}: ${payload.length} bytes (json=${jsonDoc.length}B, ${expressions.length} JMESPath expressions, ${instances.length} instances)`
);
