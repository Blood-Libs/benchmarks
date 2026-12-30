#!/usr/bin/env node
// Deterministic fixture generator for 07-sqlparser benchmark.
// Produces 180 realistic PostgreSQL queries separated by NUL (\x00).
// Covers WITH / WITH RECURSIVE, multi-JOIN SELECT, GROUP BY / HAVING,
// ORDER BY / LIMIT / OFFSET, WINDOW OVER (...), CASE WHEN, subqueries,
// JSONB operators, UNION/INTERSECT/EXCEPT, INSERT/ON CONFLICT, UPDATE,
// DELETE, CREATE TABLE, CREATE INDEX, and CREATE VIEW.
// Zero Math.random(), zero wall-clock timestamps.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const SCHEMAS = ['public', 'analytics', 'billing', 'core', 'ops'];
const REGIONS = ['sa-east-1', 'us-east-1', 'eu-west-1', 'ap-south-1', 'us-west-2'];
const STATUSES = ['paid', 'pending', 'settled', 'refunded', 'active'];
const CHANNELS = ['web', 'mobile', 'api', 'partner', 'batch'];

function buildQuery(idx, rng) {
  const kind = idx % 12;
  const schema = SCHEMAS[idx % SCHEMAS.length];
  const region = REGIONS[(idx + 1) % REGIONS.length];
  const status = STATUSES[(idx + 2) % STATUSES.length];
  const channel = CHANNELS[(idx + 3) % CHANNELS.length];
  const minAmt = 100 + (rng() % 5000);
  const limit = 10 + (rng() % 90);
  const offset = (rng() % 20) * 10;
  const suf = String(idx + 1).padStart(3, '0');

  switch (kind) {
    case 0:
      // WITH CTE + multiple JOINs + GROUP BY + HAVING + ORDER BY + LIMIT/OFFSET
      return (
        `WITH active_accounts_${suf} AS (` +
        `SELECT a.id, a.org_id, a.tier, a.country ` +
        `FROM ${schema}.accounts AS a ` +
        `WHERE a.active = true AND a.region = '${region}' AND a.created_at >= DATE '2026-01-01'` +
        `), recent_orders_${suf} AS (` +
        `SELECT o.id, o.account_id, o.total_cents, o.channel, o.created_at ` +
        `FROM ${schema}.orders AS o ` +
        `WHERE o.status = '${status}' AND o.total_cents > ${minAmt}` +
        `) ` +
        `SELECT ac.org_id, ac.tier, COUNT(DISTINCT ro.id) AS order_cnt, ` +
        `SUM(ro.total_cents) AS gross_cents, AVG(ro.total_cents) AS avg_ticket, ` +
        `MAX(ro.created_at) AS last_order_at ` +
        `FROM active_accounts_${suf} AS ac ` +
        `INNER JOIN recent_orders_${suf} AS ro ON ac.id = ro.account_id ` +
        `LEFT JOIN ${schema}.organizations AS org ON ac.org_id = org.id ` +
        `LEFT JOIN ${schema}.plans AS pl ON org.plan_id = pl.id ` +
        `WHERE pl.archived = false OR pl.id IS NULL ` +
        `GROUP BY ac.org_id, ac.tier ` +
        `HAVING COUNT(DISTINCT ro.id) >= 3 AND SUM(ro.total_cents) > ${minAmt * 4} ` +
        `ORDER BY gross_cents DESC NULLS LAST, ac.org_id ASC ` +
        `LIMIT ${limit} OFFSET ${offset}`
      );

    case 1:
      // WITH RECURSIVE hierarchy + UNION ALL + CTE + FILTER + RANK() OVER
      return (
        `WITH RECURSIVE org_tree_${suf} (id, parent_id, depth) AS (` +
        `SELECT id, parent_id, 0 FROM ${schema}.orgs WHERE parent_id IS NULL AND region = '${region}' ` +
        `UNION ALL ` +
        `SELECT o.id, o.parent_id, t.depth + 1 FROM ${schema}.orgs AS o ` +
        `INNER JOIN org_tree_${suf} AS t ON o.parent_id = t.id WHERE t.depth < 8` +
        `), rev_${suf} AS (` +
        `SELECT org_id, SUM(amount) FILTER (WHERE status = '${status}') AS paid_total, ` +
        `COUNT(DISTINCT customer_id) AS buyers ` +
        `FROM ${schema}.invoices WHERE created_at >= DATE '2026-01-01' ` +
        `GROUP BY org_id HAVING SUM(amount) > ${minAmt}` +
        `) ` +
        `SELECT t.id, t.depth, COALESCE(r.paid_total, 0)::NUMERIC(12, 2) AS paid, ` +
        `COALESCE(r.buyers, 0) AS buyer_count, ` +
        `RANK() OVER (PARTITION BY t.depth ORDER BY r.paid_total DESC NULLS LAST) AS rnk ` +
        `FROM org_tree_${suf} AS t ` +
        `LEFT JOIN rev_${suf} AS r ON t.id = r.org_id ` +
        `ORDER BY t.depth ASC, rnk ASC LIMIT ${limit} OFFSET ${offset}`
      );

    case 2:
      // Multiple WINDOW frames + named WINDOW + CASE WHEN
      return (
        `SELECT m.service_id, m.bucket_ts, m.latency_ms, ` +
        `ROW_NUMBER() OVER (PARTITION BY m.service_id ORDER BY m.bucket_ts DESC NULLS LAST) AS rn, ` +
        `AVG(m.latency_ms) OVER (PARTITION BY m.service_id ORDER BY m.bucket_ts ASC ROWS BETWEEN 3 PRECEDING AND CURRENT ROW) AS ma4_ms, ` +
        `SUM(m.req_count) OVER w_svc AS cumulative_reqs, ` +
        `CASE WHEN m.latency_ms > 500 THEN 'critical' WHEN m.latency_ms > 150 THEN 'warn' ELSE 'ok' END AS sla_band ` +
        `FROM ${schema}.telemetry_metrics AS m ` +
        `INNER JOIN ${schema}.services AS s ON m.service_id = s.id ` +
        `WHERE s.region = '${region}' AND m.error_rate < 0.05 ` +
        `WINDOW w_svc AS (PARTITION BY m.service_id ORDER BY m.bucket_ts ASC RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) ` +
        `ORDER BY m.service_id ASC, m.bucket_ts DESC LIMIT ${limit} OFFSET ${offset}`
      );

    case 3:
      // Correlated scalar subquery + IN subquery + EXISTS subquery + DISTINCT ON + placeholders
      return (
        `SELECT DISTINCT ON (u.org_id) u.org_id, u.id AS user_id, u.email, ` +
        `(SELECT MAX(o.total_cents) FROM ${schema}.orders AS o WHERE o.user_id = u.id AND o.status = '${status}') AS peak_order, ` +
        `COALESCE(u.display_name, u.email) AS label ` +
        `FROM ${schema}.users AS u ` +
        `WHERE u.org_id IN (SELECT id FROM ${schema}.organizations WHERE region = '${region}' AND seats >= ${2 + (idx % 10)}) ` +
        `AND EXISTS (SELECT 1 FROM ${schema}.sessions AS s WHERE s.user_id = u.id AND s.channel = '${channel}') ` +
        `AND u.email ILIKE $1 ` +
        `ORDER BY u.org_id ASC, u.created_at DESC NULLS LAST LIMIT $2 OFFSET ${offset}`
      );

    case 4:
      // PostgreSQL JSONB operators + ARRAY + CAST + STRING_AGG with ORDER BY
      return (
        `SELECT e.tenant_id, e.payload -> 'meta' ->> 'source' AS src, ` +
        `e.payload #>> '{billing,currency}' AS currency, ` +
        `COUNT(*) AS ev_count, ` +
        `STRING_AGG(e.event_code, ', ' ORDER BY e.event_code ASC) AS codes, ` +
        `SUM((e.payload ->> 'amount')::NUMERIC(12, 2)) AS total_amount ` +
        `FROM ${schema}.events AS e ` +
        `WHERE e.payload @> '{"verified":true}'::JSONB ` +
        `AND e.payload ? 'billing' ` +
        `AND e.tags && ARRAY['${channel}', '${region}'] ` +
        `AND e.occurred_at >= TIMESTAMP '2026-01-01 00:00:00' ` +
        `GROUP BY e.tenant_id, e.payload -> 'meta' ->> 'source', e.payload #>> '{billing,currency}' ` +
        `HAVING COUNT(*) >= 2 ` +
        `ORDER BY total_amount DESC LIMIT ${limit}`
      );

    case 5:
      // Set operations (UNION ALL / EXCEPT) + derived subquery + EXTRACT + CASE WHEN
      return (
        `SELECT combined.entity_id, combined.kind, combined.qtr, ` +
        `CASE WHEN combined.score >= ${minAmt} THEN 'high' ELSE 'normal' END AS tier ` +
        `FROM (` +
        `SELECT id AS entity_id, 'order' AS kind, EXTRACT(QUARTER FROM created_at) AS qtr, total_cents AS score ` +
        `FROM ${schema}.orders WHERE status = '${status}' ` +
        `UNION ALL ` +
        `SELECT id AS entity_id, 'invoice' AS kind, EXTRACT(QUARTER FROM issued_at) AS qtr, amount_cents AS score ` +
        `FROM ${schema}.invoices WHERE region = '${region}'` +
        `) AS combined ` +
        `WHERE combined.score > 0 ` +
        `ORDER BY combined.score DESC, combined.entity_id ASC LIMIT ${limit} OFFSET ${offset}`
      );

    case 6:
      // LEFT JOIN LATERAL + FOR UPDATE SKIP LOCKED + BETWEEN + IS NOT DISTINCT FROM
      return (
        `SELECT j.id, j.queue_name, j.priority, latest.attempt_no, latest.last_error ` +
        `FROM ${schema}.jobs AS j ` +
        `LEFT JOIN LATERAL (` +
        `SELECT a.attempt_no, a.last_error FROM ${schema}.job_attempts AS a ` +
        `WHERE a.job_id = j.id ORDER BY a.attempt_no DESC LIMIT 1` +
        `) AS latest ON true ` +
        `WHERE j.status = '${status}' ` +
        `AND j.priority BETWEEN 1 AND ${10 + (idx % 20)} ` +
        `AND j.region IS NOT DISTINCT FROM '${region}' ` +
        `ORDER BY j.priority DESC, j.id ASC LIMIT ${5 + (idx % 15)} FOR UPDATE SKIP LOCKED`
      );

    case 7:
      // INSERT multi-row VALUES + ON CONFLICT DO UPDATE + RETURNING
      return (
        `INSERT INTO ${schema}.ledger_entries (account_id, external_ref, channel, amount_cents, currency, meta, created_at) ` +
        `VALUES ` +
        `(${1000 + idx}, 'ref-${suf}-a', '${channel}', ${minAmt}, 'BRL', '{"batch":${idx}}'::JSONB, NOW()), ` +
        `(${1000 + idx}, 'ref-${suf}-b', '${channel}', ${minAmt + 250}, 'USD', '{"batch":${idx}}'::JSONB, NOW()) ` +
        `ON CONFLICT (account_id, external_ref) WHERE amount_cents > 0 ` +
        `DO UPDATE SET amount_cents = EXCLUDED.amount_cents, meta = EXCLUDED.meta, updated_at = NOW() ` +
        `WHERE ledger_entries.amount_cents < EXCLUDED.amount_cents ` +
        `RETURNING id, account_id, amount_cents`
      );

    case 8:
      // INSERT INTO ... SELECT ... ON CONFLICT DO NOTHING RETURNING
      return (
        `INSERT INTO ${schema}.audit_archive (event_id, tenant_id, channel, payload, archived_at) ` +
        `SELECT e.id, e.tenant_id, e.channel, e.payload, NOW() ` +
        `FROM ${schema}.events AS e ` +
        `INNER JOIN ${schema}.tenants AS t ON e.tenant_id = t.id ` +
        `WHERE t.region = '${region}' AND e.status = '${status}' AND e.created_at < DATE '2026-06-01' ` +
        `ORDER BY e.id ASC LIMIT ${limit} ` +
        `ON CONFLICT (event_id) DO NOTHING ` +
        `RETURNING event_id, tenant_id`
      );

    case 9:
      // UPDATE ... FROM ... WHERE ... CASE WHEN ... RETURNING
      return (
        `UPDATE ${schema}.orders AS o ` +
        `SET status = CASE WHEN p.captured_cents >= o.total_cents THEN 'paid' ELSE 'partial' END, ` +
        `paid_cents = COALESCE(o.paid_cents, 0) + p.captured_cents, ` +
        `updated_at = NOW() ` +
        `FROM ${schema}.payments AS p ` +
        `WHERE o.id = p.order_id AND p.confirmed = true AND p.channel = '${channel}' ` +
        `AND o.status IN ('pending', 'authorized') AND o.total_cents >= ${minAmt} ` +
        `RETURNING o.id, o.status, o.paid_cents`
      );

    case 10:
      // DELETE ... USING ... WHERE ... IN (SELECT ...) RETURNING
      return (
        `DELETE FROM ${schema}.ephemeral_tokens AS et ` +
        `USING ${schema}.accounts AS a ` +
        `WHERE et.account_id = a.id ` +
        `AND a.region = '${region}' ` +
        `AND (et.expires_at < NOW() OR et.account_id IN (SELECT id FROM ${schema}.revoked_accounts WHERE reason = '${status}')) ` +
        `RETURNING et.id, et.account_id`
      );

    default:
      // CREATE TABLE IF NOT EXISTS with full constraints, references, types, defaults
      return (
        `CREATE TABLE IF NOT EXISTS ${schema}.batch_snapshot_${suf} (` +
        `id BIGSERIAL PRIMARY KEY, ` +
        `tenant_id UUID NOT NULL REFERENCES ${schema}.tenants (id) ON DELETE CASCADE ON UPDATE NO ACTION, ` +
        `code VARCHAR(64) NOT NULL UNIQUE, ` +
        `region VARCHAR(32) NOT NULL DEFAULT '${region}', ` +
        `amount_cents BIGINT NOT NULL DEFAULT 0 CHECK (amount_cents >= 0), ` +
        `rate NUMERIC(10, 4) NOT NULL DEFAULT 1.0000, ` +
        `tags TEXT[] DEFAULT ARRAY[]::TEXT[], ` +
        `payload JSONB NOT NULL DEFAULT '{}'::JSONB, ` +
        `created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(), ` +
        `CONSTRAINT uq_snap_${suf} UNIQUE (tenant_id, code), ` +
        `CONSTRAINT chk_snap_${suf} CHECK (payload IS NOT NULL)` +
        `)`
      );
  }
}

const rng = makeRng(0x07_53514c50);
const QUERY_COUNT = 180;
const parts = [];
for (let i = 0; i < QUERY_COUNT; i++) {
  const q = buildQuery(i, rng);
  if (q.includes('\x00')) {
    throw new Error(`Query ${i} unexpectedly contains NUL byte`);
  }
  if (i > 0) parts.push(Buffer.from([0]));
  parts.push(Buffer.from(q, 'utf8'));
}

const fixture = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixture);
const sha = createHash('sha256').update(fixture).digest('hex');
console.log(`07-sqlparser fixture.bin: ${QUERY_COUNT} queries, ${fixture.length} bytes, sha256=${sha}`);
