#!/usr/bin/env node
// Deterministic fixture generator for 51-ini benchmark (INI parsing: Blood `ini` vs Rust `rust-ini`).
// Emits 20 realistic, multi-section INI configuration files separated by `\0` (~70 KB total):
// - General (root) section at top of every file
// - Whole-line `;` and `#` comments starting at column 1
// - 8-10 uniquely named sections per file in intentionally unsorted order
// - Both `=` and `:` key-value delimiters
// - Single-quoted `'...'` and double-quoted `"..."` values with `\n`, `\t`, `\r`, `\\`, `\"`, `\'` escapes
// - Unquoted values with internal escapes, numbers, URLs, paths, and UTF-8 text
// - Zero duplicate sections or duplicate keys within a section (100% parity with `rust-ini` default mode).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PROFILES = [
  { name: "edge-gateway", domain: "edge.internal", port: 8443, env: "production", region: "sa-east-1" },
  { name: "pg-pooler", domain: "db-pool.internal", port: 6432, env: "production", region: "us-east-1" },
  { name: "cache-shard", domain: "cache.internal", port: 6379, env: "production", region: "eu-west-1" },
  { name: "telemetry-hub", domain: "otel.internal", port: 4317, env: "staging", region: "sa-east-1" },
  { name: "cdn-router", domain: "cdn.internal", port: 8080, env: "production", region: "us-west-2" },
  { name: "ci-runner", domain: "ci.internal", port: 9100, env: "ops", region: "eu-central-1" },
  { name: "auth-broker", domain: "sso.internal", port: 8090, env: "production", region: "sa-east-1" },
  { name: "object-store", domain: "s3.internal", port: 9000, env: "production", region: "us-east-1" },
  { name: "smtp-relay", domain: "mail.internal", port: 2525, env: "production", region: "eu-west-1" },
  { name: "search-node", domain: "search.internal", port: 9200, env: "production", region: "sa-east-1" },
  { name: "event-broker", domain: "mq.internal", port: 9092, env: "production", region: "us-east-2" },
  { name: "cron-daemon", domain: "sched.internal", port: 7070, env: "ops", region: "sa-east-1" },
  { name: "billing-core", domain: "pay.internal", port: 8444, env: "production", region: "us-east-1" },
  { name: "flag-engine", domain: "flags.internal", port: 8181, env: "production", region: "eu-west-1" },
  { name: "olap-ingest", domain: "olap.internal", port: 8123, env: "staging", region: "us-west-2" },
  { name: "backup-vault", domain: "bkp.internal", port: 7443, env: "ops", region: "sa-east-1" },
  { name: "tls-ingress", domain: "tls.internal", port: 443, env: "production", region: "eu-central-1" },
  { name: "alert-router", domain: "alert.internal", port: 9093, env: "ops", region: "us-east-1" },
  { name: "media-worker", domain: "media.internal", port: 8200, env: "staging", region: "sa-east-1" },
  { name: "audit-ledger", domain: "audit.internal", port: 8600, env: "production", region: "us-east-1" },
];

const PT_NOTES = [
  "Configuração principal de produção em São Paulo",
  "Política de latência estável e validação determinística",
  "Replicação síncrona com verificação de integridade",
  "Monitoramento contínuo de métricas e auditoria",
  "Orquestração de filas sem alocação desnecessária",
];

function buildIniDoc(p, idx) {
  const shard = 10 + idx;
  const note = PT_NOTES[idx % PT_NOTES.length];
  const lines = [];

  // General section (unnamed root)
  lines.push(`; Service configuration #${idx + 1}: ${p.name}`);
  lines.push(`# Generated deterministically for ${p.domain}`);
  lines.push(`service_name = ${p.name}`);
  lines.push(`environment : ${p.env}`);
  lines.push(`region = ${p.region}`);
  lines.push(`config_revision = 2026.${shard}.${(idx * 7) % 97}`);
  lines.push(`description = "${note}\\nCluster: ${p.name}\\tPort: ${p.port}"`);
  lines.push(`banner = 'Service ${p.name} (${p.env}) ready\\n\\tPath: C:\\\\srv\\\\${p.name}'`);
  lines.push(`win_root = C:\\\\opt\\\\services\\\\${p.name}`);
  lines.push("");

  // Intentionally unsorted section names to exercise canonical sorting
  lines.push(`[telemetry]`);
  lines.push(`; Metrics and tracing configuration`);
  lines.push(`otlp_endpoint = https://${p.domain}:${p.port + 100}/v1/traces`);
  lines.push(`sample_rate : 0.${15 + (idx % 75)}`);
  lines.push(`flush_interval_ms = ${500 + idx * 50}`);
  lines.push(`max_batch_size = ${256 + idx * 16}`);
  lines.push(`service_tag = "${p.name}-${p.region}"`);
  lines.push(`export_headers = "x-tenant=${p.name}\\nx-env=${p.env}\\tx-shard=${shard}"`);
  lines.push(`enable_histograms = true`);
  lines.push(`buckets_ms = 1,2,5,10,25,50,100,250,500,1000`);
  lines.push(`label_prefix = metric_${p.name.replace(/-/g, "_")}`);
  lines.push("");

  lines.push(`[network.listener]`);
  lines.push(`# Bind and socket tuning`);
  lines.push(`bind_addr = 0.0.0.0`);
  lines.push(`bind_port = ${p.port}`);
  lines.push(`backlog : ${1024 + idx * 64}`);
  lines.push(`tcp_nodelay = true`);
  lines.push(`tcp_keepalive_sec = ${30 + idx * 5}`);
  lines.push(`read_timeout_ms = ${4000 + idx * 100}`);
  lines.push(`write_timeout_ms = ${5000 + idx * 100}`);
  lines.push(`idle_timeout_sec = ${120 + idx * 10}`);
  lines.push(`max_connections = ${2000 + idx * 250}`);
  lines.push(`proxy_protocol_v2 = ${idx % 2 === 0 ? "true" : "false"}`);
  lines.push(`allowed_cidrs = "10.${shard}.0.0/16, 172.16.${idx}.0/24, 192.168.${idx}.0/24"`);
  lines.push("");

  lines.push(`[auth]`);
  lines.push(`; Token validation and RBAC policy`);
  lines.push(`issuer = https://auth.${p.domain}/realms/${p.env}`);
  lines.push(`audience : api://${p.name}`);
  lines.push(`jwks_cache_ttl_sec = ${300 + idx * 30}`);
  lines.push(`clock_skew_sec = 15`);
  lines.push(`require_mtls = ${idx % 3 === 0 ? "true" : "false"}`);
  lines.push(`header_name = "Authorization"`);
  lines.push(`cookie_name = 'sid_${p.name.replace(/-/g, "_")}'`);
  lines.push(`realm_prompt = "Access \\"${p.name}\\"\\t(${p.region})"`);
  lines.push(`audit_subject_tpl = subject\\trole\\taction\\nresource`);
  lines.push("");

  lines.push(`[database]`);
  lines.push(`# Primary and read-replica connection pool`);
  lines.push(`host = pg-${shard}.${p.domain}`);
  lines.push(`port = 5432`);
  lines.push(`dbname : ${p.name.replace(/-/g, "_")}_db`);
  lines.push(`username = svc_${p.name.replace(/-/g, "_")}`);
  lines.push(`sslmode = verify-full`);
  lines.push(`pool_min = ${4 + (idx % 6)}`);
  lines.push(`pool_max = ${32 + idx * 4}`);
  lines.push(`connect_timeout_ms = 2500`);
  lines.push(`statement_timeout_ms = ${15000 + idx * 500}`);
  lines.push(`application_name = "${p.name} [${p.env}/${p.region}]"`);
  lines.push(`search_path = "app,public"`);
  lines.push(`ca_cert_path = /etc/ssl/certs/${p.name}\\\\root-ca.pem`);
  lines.push("");

  lines.push(`[cache.l1]`);
  lines.push(`engine = lru-segmented`);
  lines.push(`max_entries = ${10000 + idx * 1024}`);
  lines.push(`max_bytes_mb : ${64 + idx * 8}`);
  lines.push(`default_ttl_sec = ${60 + idx * 15}`);
  lines.push(`negative_ttl_sec = 15`);
  lines.push(`key_namespace = '${p.name}:v2:${p.region}'`);
  lines.push(`compression = zstd`);
  lines.push(`eviction_batch = 64`);
  lines.push("");

  lines.push(`[logging]`);
  lines.push(`; Structured logging sinks and formatters`);
  lines.push(`level = ${idx % 4 === 0 ? "debug" : "info"}`);
  lines.push(`format : json`);
  lines.push(`sink = stderr`);
  lines.push(`file_path = "/var/log/${p.name}/runtime.log"`);
  lines.push(`rotate_max_mb = 128`);
  lines.push(`rotate_keep = 14`);
  lines.push(`line_template = "{{ts}}\\t{{lvl}}\\t{{msg}}\\n"`);
  lines.push(`redact_fields = "password,secret,token,authorization,api_key"`);
  lines.push(`include_span_id = true`);
  lines.push(`multiline_indent = '  |  '`);
  lines.push("");

  lines.push(`[limits.ratelimit]`);
  lines.push(`# Per-tenant token bucket settings`);
  lines.push(`enabled = true`);
  lines.push(`burst_capacity = ${200 + idx * 25}`);
  lines.push(`refill_per_sec = ${50 + idx * 10}`);
  lines.push(`window_sec : 60`);
  lines.push(`penalty_sec = 30`);
  lines.push(`exempt_tenants = "internal-health,ops-probe,canary-${shard}"`);
  lines.push(`response_body = "{\\"error\\":\\"rate_limited\\",\\"service\\":\\"${p.name}\\"}"`);
  lines.push("");

  lines.push(`[storage.wal]`);
  lines.push(`dir = /var/lib/${p.name}/wal`);
  lines.push(`segment_size_mb = ${16 + (idx % 4) * 16}`);
  lines.push(`sync_mode = fdatasync`);
  lines.push(`checksum_algo = crc32c`);
  lines.push(`retention_hours : ${24 + idx * 6}`);
  lines.push(`archive_cmd = "/usr/local/bin/wal-push --bucket s3://wal-${p.region}/${p.name} --file \\"%p\\""`);
  lines.push(`recovery_note = 'Restauração automática\\nSem intervenção manual'`);
  lines.push("");

  lines.push(`[feature_flags]`);
  lines.push(`; Rollout toggles for ${p.name}`);
  lines.push(`zero_copy_io = true`);
  lines.push(`adaptive_concurrency = ${idx % 2 === 1 ? "true" : "false"}`);
  lines.push(`strict_schema_v2 = true`);
  lines.push(`hedged_reads = ${idx % 3 === 1 ? "true" : "false"}`);
  lines.push(`canary_percent : ${(idx * 5) % 100}`);
  lines.push(`rollout_cohort = "cohort-${String(idx + 1).padStart(2, "0")}"`);
  lines.push("");

  // Include a clean empty section on every 4th file to exercise empty-section parity
  if (idx % 4 === 0) {
    lines.push(`[overrides.empty]`);
    lines.push(`; Intentionally empty override block`);
    lines.push("");
  }

  lines.push(`[alerts]`);
  lines.push(`pager_channel = "#ops-${p.name}"`);
  lines.push(`severity_default : warning`);
  lines.push(`slo_p99_ms = ${120 + idx * 15}`);
  lines.push(`slo_error_pct = 0.${1 + (idx % 5)}`);
  lines.push(`runbook_url = https://wiki.internal/runbooks/${p.name}`);
  lines.push(`summary_tpl = "[${p.env}] ${p.name}:\\n\\tCheck health at https://${p.domain}:${p.port}/health"`);
  lines.push("");

  return lines.join("\n");
}

const DOCS = PROFILES.map((p, idx) => buildIniDoc(p, idx));
const payload = Buffer.from(DOCS.join("\0"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(
  `wrote ${outPath}: ${payload.length} bytes (${DOCS.length} INI files, ~${Math.round(payload.length / DOCS.length)} B/file)`
);
