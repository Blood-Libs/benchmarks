#!/usr/bin/env node
// Deterministic fixture generator for 41-prql benchmark (PRQL 0.13+ -> multi-dialect SQL).
// Emits 35 realistic analytics/BI PRQL queries separated by `\x00`:
//   - 23 queries targeting `sql.postgres`
//   -  4 queries targeting `sql.sqlite`
//   -  4 queries targeting `sql.mysql`
//   -  4 queries targeting `sql.duckdb`
//
// Every query uses clean PRQL 0.13+ syntax (no dialect-ambiguous float `/` parens,
// no non-selected sort keys, no filter-before-join or derive-before-filter auto-CTE
// drift) so Blood `prql` and upstream Rust `prqlc` produce 100% identical canonical
// SQL token streams.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const QUERIES = [
  // 01: Core e-commerce filter (==, ||, &&, BETWEEN via in a..b, IN list, IS NOT NULL), select, sort, take
  `prql target:sql.postgres

from orders
filter status == 'paid' && (region == 'br' || region == 'us')
filter (amount | in 50..5000) && (channel | in ['web', 'mobile', 'partner'])
filter coupon_code != null
select {order_id, customer_id, region, channel, amount, created_at}
sort {-amount, +order_id}
take 25`,

  // 02: Chained derive arithmetic (+, -, *, %, // TRUNC, math.round ::numeric, math.abs)
  `prql target:sql.postgres

from order_lines
filter qty > 0 && unit_price >= 10
derive {
  gross_amt = unit_price * qty,
  net_amt = gross_amt - discount_amt,
  tax_amt = (net_amt * 0.08 | math.round 2),
  whole_packs = qty // 6,
  rem_units = qty % 6,
  abs_adj = (math.abs adjustment),
}
sort {-qty, +line_id}
take 50`,

  // 03: Multi-key group + full aggregate suite (count, count_distinct, sum, average, min, max, stddev) + HAVING
  `prql target:sql.postgres

from orders
filter status == 'paid' && created_at >= @2026-01-01
group {region, channel} (
  aggregate {
    order_cnt = count this,
    unique_buyers = count_distinct customer_id,
    total_rev = sum amount,
    avg_ticket = average amount,
    min_ticket = min amount,
    max_ticket = max amount,
    rev_stddev = stddev amount,
  }
)
filter total_rev > 10000 && order_cnt >= 20
sort {-total_rev, +region}
take 20`,

  // 04: Global aggregate with COALESCE inside sum, BOOL_AND (all), BOOL_OR (any), STRING_AGG (concat_array)
  `prql target:sql.postgres

from invoices
filter billing_country == 'BR' && issued_at >= @2026-01-01
derive {
  is_paid = paid_flag == true,
  is_overdue = overdue_days > 30,
}
aggregate {
  inv_cnt = count this,
  net_total = sum (amount - (discount ?? 0)),
  avg_amount = average amount,
  min_amount = min amount,
  max_amount = max amount,
  all_paid = all is_paid,
  any_overdue = any is_overdue,
  cities_joined = concat_array billing_city,
}`,

  // 05: Inner join (==self-equality) + group/aggregate + HAVING + sort + take
  `prql target:sql.postgres

from o = orders
join side:inner c = customers (==customer_id)
filter o.status == 'paid' && c.active == true
group {c.country, c.tier} (
  aggregate {
    orders_cnt = count this,
    buyers_cnt = count_distinct o.customer_id,
    gross_rev = sum (o.unit_price * o.qty),
    avg_order = average (o.unit_price * o.qty),
  }
)
filter gross_rev >= 5000
sort {-gross_rev, +c.country}
take 15`,

  // 06: Left outer join anti-join (unmatched accounts) + COALESCE (??) + select + sort + take
  `prql target:sql.postgres

from a = accounts
join side:left s = subscriptions (a.account_id == s.account_id)
filter s.sub_id == null && a.deleted_at == null
select {
  a.account_id,
  a.company_name,
  owner_email = a.contact_email ?? 'unassigned@example.com',
  a.created_at,
}
sort {-a.created_at, +a.account_id}
take 40`,

  // 07: Three-table star-schema join (INNER + LEFT) + category/region rollup
  `prql target:sql.postgres

from o = orders
join side:inner oi = order_items (o.order_id == oi.order_id)
join side:left p = products (oi.product_id == p.product_id)
filter o.status == 'paid' && oi.qty > 0
group {p.category, o.region} (
  aggregate {
    line_cnt = count this,
    units_sold = sum oi.qty,
    net_sales = sum (oi.unit_price * oi.qty - oi.discount_amt),
    min_unit = min oi.unit_price,
    max_unit = max oi.unit_price,
  }
)
sort {-net_sales}
take 30`,

  // 08: Multi-branch case [...] with explicit true default and implicit ELSE NULL
  `prql target:sql.postgres

from customers
filter deleted_at == null
select {
  customer_id,
  full_name,
  ltv_amount,
  segment = case [
    ltv_amount >= 50000 => 'enterprise',
    ltv_amount >= 10000 => 'mid_market',
    ltv_amount >= 1000 => 'smb',
    true => 'starter',
  ],
  risk_flag = case [
    churn_score >= 80 => 'critical',
    churn_score >= 50 => 'elevated',
  ],
}
sort {-ltv_amount, +customer_id}
take 50`,

  // 09: Conditional pivot aggregation using case [...] inside sum(...)
  `prql target:sql.postgres

from orders
filter created_at >= @2026-01-01
group {region} (
  aggregate {
    total_cnt = count this,
    paid_cnt = sum (case [status == 'paid' => 1, true => 0]),
    refund_cnt = sum (case [status == 'refunded' => 1, true => 0]),
    paid_rev = sum (case [status == 'paid' => amount, true => 0]),
    avg_order = average amount,
  }
)
sort {-paid_rev}`,

  // 10: Chained COALESCE (??), null filters, text.trim/lower, f-string CONCAT
  `prql target:sql.postgres

from users
filter email != null && banned_at == null
select {
  user_id,
  display_name = (nickname ?? full_name) ?? 'anonymous',
  contact_city = (billing_city ?? shipping_city) ?? 'unknown',
  credit_limit = (custom_limit ?? default_limit) ?? 500,
  email_norm = (email | text.trim | text.lower),
  badge = f"{country}-{tier}",
}
sort {+user_id}
take 100`,

  // 11: Single let CTE + outer group/aggregate + HAVING + sort + take
  `prql target:sql.postgres

let paid_orders = (
  from orders
  filter status == 'paid' && created_at >= @2026-01-01
  select {order_id, customer_id, region, amount}
)

from paid_orders
group {region} (
  aggregate {
    order_cnt = count this,
    total_rev = sum amount,
    avg_order = average amount,
  }
)
filter total_rev >= 25000
sort {-total_rev}
take 10`,

  // 12: Two let CTEs (filtered base + aggregated summary) joined with LEFT OUTER JOIN + COALESCE
  `prql target:sql.postgres

let active_customers = (
  from customers
  filter active == true
  select {customer_id, full_name, country, tier}
)

let customer_totals = (
  from orders
  filter status == 'paid'
  group {customer_id} (
    aggregate {
      order_cnt = count this,
      total_spend = sum amount,
    }
  )
)

from active_customers
join side:left customer_totals (active_customers.customer_id == customer_totals.customer_id)
select {
  active_customers.customer_id,
  active_customers.full_name,
  active_customers.country,
  orders_cnt = customer_totals.order_cnt ?? 0,
  spend = customer_totals.total_spend ?? 0,
}
sort {+active_customers.customer_id}
take 50`,

  // 13: Funnel CTE declared with into + distinct session/buyer counts
  `prql target:sql.postgres

from events
filter event_type == 'checkout_complete' && created_at >= @2026-01-01
select {session_id, user_id, channel, amount}
into completed_checkouts

from completed_checkouts
group {channel} (
  aggregate {
    sessions_cnt = count_distinct session_id,
    buyers_cnt = count_distinct user_id,
    gross_gmv = sum amount,
  }
)
sort {-gross_gmv}`,

  // 14: Scalar let constant + user-defined functions (positional & named default) + top_n transform
  `prql target:sql.postgres

let br_tax = 0.12
let with_tax = rate:0.08 val -> val * (1 + rate)
let line_net = price units disc -> price * units - disc
let top_n = n -> take n

from order_items
filter qty >= 2
select {
  item_id,
  sku,
  net_val = (line_net unit_price qty discount_amt),
  std_taxed = (with_tax unit_price),
  br_taxed = (with_tax rate:br_tax unit_price),
}
sort {+item_id}
top_n 30`,

  // 15: User-defined predicate & piped text/math helper functions
  `prql target:sql.postgres

let is_large = min_amt x -> x >= min_amt
let norm_code = col -> (col | text.trim | text.upper)
let round_money = col -> (col | math.round 2)

from payments
filter (is_large 250 amount) && status != 'failed'
select {
  payment_id,
  gateway_code = (gateway | norm_code),
  settled_amt = (amount - fee_amt | round_money),
  fee_rounded = (fee_amt | round_money),
}
sort {-payment_id}
take 40`,

  // 16: Ordered ranking & lag/lead window functions (row_number, rank, rank_dense, lag, lead)
  `prql target:sql.postgres

from employees
filter active == true
sort {-salary, +emp_id}
derive {
  rn = row_number this,
  rk = rank salary,
  drk = rank_dense salary,
  prev_sal = lag 1 salary,
  next_sal = lead 1 salary,
}`,

  // 17: Partitioned expanding cumulative window (group + sort + window expanding:true)
  `prql target:sql.postgres

from daily_sales
filter event_day >= @2026-01-01
group {region} (
  sort {event_day}
  window expanding:true (
    derive {
      running_rev = sum revenue,
      running_cnt = count this,
    }
  )
)`,

  // 18: Rolling 7-row, centered rows:-2..2, and range:-7..0 window frames
  `prql target:sql.postgres

from daily_metrics
filter metric_key == 'dau'
sort {event_day}
window rolling:7 (
  derive {
    sum_7d = sum metric_val,
    avg_7d = average metric_val,
  }
)
window rows:-2..2 (
  derive {
    smooth_5d = average metric_val,
  }
)
window range:-7..0 (
  derive {
    range_max = max metric_val,
  }
)`,

  // 19: Partitioned top-3 per region via named CTE + row_number + outer filter
  `prql target:sql.postgres

let ranked_sales = (
  from sales
  filter region != null
  select {region, sale_id, rep_name, revenue}
  group {region} (
    sort {-revenue, +sale_id}
    derive {
      rn = row_number this,
    }
  )
)

from ranked_sales
filter rn <= 3
select {region, rn, sale_id, rep_name, revenue}
sort {+region, +rn}`,

  // 20: Postgres native DISTINCT ON (latest login event per user)
  `prql target:sql.postgres

from user_events
filter event_type == 'login'
select {user_id, event_id, ip_country, created_at}
group {user_id} (
  sort {-created_at}
  take 1
)`,

  // 21: Postgres TIMESTAMPTZ, CURRENT_TIMESTAMP, ~ regex, DATE_TRUNC, TO_CHAR, INTERVAL, SUBSTR, CHAR_LENGTH
  `prql target:sql.postgres

from audit_logs
filter created_at >= @2026-01-15T08:00:00Z && created_at < date.now
filter (actor_email ~= '^svc_') && (action_path | text.starts_with '/api/v2')
select {
  log_id,
  actor_email,
  month_bucket = (created_at | date.trunc 'month'),
  day_label = (created_at | date.to_text '%Y-%m-%d'),
  next_audit = created_at + 7days,
  path_prefix = (action_path | text.extract 1 12),
  path_len = (action_path | text.length),
}
sort {+log_id}
take 100`,

  // 22: CAST (as REAL), math functions (floor, ceil, sqrt, pow **, round ::numeric), $1/$2 params, LIMIT/OFFSET
  `prql target:sql.postgres

from telemetry
filter tenant_id == $1 && latency_ms >= $2
select {
  req_id,
  latency_ms,
  lat_real = (latency_ms | as REAL),
  lat_floor = (math.floor latency_ms),
  lat_ceil = (math.ceil latency_ms),
  lat_sqrt = (math.sqrt latency_ms | math.round 3),
  lat_sq = (latency_ms ** 2),
  score_rounded = (score | math.round 2),
}
sort {-latency_ms, +req_id}
take 21..40`,

  // 23: Inline UNION ALL (append) combining regional order tables
  `prql target:sql.postgres

from orders_eu
filter status == 'paid'
select {order_id, customer_id, amount}
append (
  from orders_us
  filter status == 'paid'
  select {order_id, customer_id, amount}
)`,

  // 24: SQLite || concat, LIKE '%' || ... || '%', REGEXP, LENGTH, SUBSTRING, LOWER
  `prql target:sql.sqlite

from contacts
filter (email | text.contains '@acme') && (phone ~= '^55')
select {
  contact_id,
  full_label = f"{first_name} {last_name}",
  email_low = (email | text.lower),
  name_len = (first_name | text.length),
  code_part = (postal_code | text.extract 1 5),
}
sort {+contact_id}
take 30`,

  // 25: SQLite DATE(), DATETIME(), DATETIME(+7/+14 days), unbounded offset LIMIT i64::MAX OFFSET 50
  `prql target:sql.sqlite

from tasks
filter due_day >= @2026-03-01 && created_at >= @2026-01-15T09:30:00Z
select {
  task_id,
  title,
  due_day,
  reminder_at = created_at + 7days,
  followup_at = created_at + 2weeks,
}
sort {+due_day, +task_id}
take 51..`,

  // 26: SQLite group/aggregate with GROUP_CONCAT, MIN(...) > 0 (all), MAX(...) > 0 (any), HAVING
  `prql target:sql.sqlite

from shipments
filter shipped_day >= @2026-01-01
derive {
  is_delivered = delivered_flag == 1,
  is_delayed = transit_days > 10,
}
group {carrier} (
  aggregate {
    ship_cnt = count this,
    total_weight = sum weight_kg,
    avg_days = average transit_days,
    tags_csv = concat_array hub_code,
    all_delivered = all is_delivered,
    any_delayed = any is_delayed,
  }
)
filter ship_cnt >= 5
sort {-total_weight}
take 15`,

  // 27: SQLite LEFT OUTER JOIN, COALESCE (??), integer division (//), multi-branch case [...]
  `prql target:sql.sqlite

from i = inventory
join side:left w = warehouses (i.warehouse_id == w.warehouse_id)
filter i.stock_qty >= 0
select {
  i.sku,
  wh_name = w.warehouse_name ?? 'unassigned',
  full_cases = i.stock_qty // 12,
  stock_band = case [
    i.stock_qty == 0 => 'out_of_stock',
    i.stock_qty < 20 => 'low',
    true => 'healthy',
  ],
}
sort {+i.sku}
take 40`,

  // 28: MySQL backtick quoting, NOW(), REGEXP_LIKE(..., 'c'), MOD(), CHAR_LENGTH, CONCAT
  `prql target:sql.mysql

from \`order\`
filter created_at < date.now && (promo_code ~= '^VIP_')
select {
  order_id,
  \`my col\`,
  batch_rem = qty % 10,
  code_len = (promo_code | text.length),
  full_tag = f"{region}:{promo_code}",
}
sort {+order_id}
take 25`,

  // 29: MySQL DATE_FORMAT, TIMESTAMPDIFF, INTERVAL 30 DAY, unbounded offset LIMIT i64::MAX OFFSET 100
  `prql target:sql.mysql

from subscriptions
filter started_at >= @2026-01-01
select {
  sub_id,
  customer_id,
  start_str = (started_at | date.to_text '%Y-%m-%d'),
  active_days = (date.diff day started_at ended_at),
  renewal_at = started_at + 30days,
}
sort {+sub_id}
take 101..`,

  // 30: MySQL INNER JOIN + group/aggregate + ROUND(COALESCE(SUM(...), 0), 2) + HAVING
  `prql target:sql.mysql

from c = campaigns
join side:inner a = ad_events (c.campaign_id == a.campaign_id)
filter c.active == true && a.clicks > 0
group {c.channel, c.country} (
  aggregate {
    ev_cnt = count this,
    total_clicks = sum a.clicks,
    total_spend = (sum a.spend | math.round 2),
    avg_clicks = average a.clicks,
    min_spend = min a.spend,
    max_spend = max a.spend,
  }
)
filter total_clicks >= 100
sort {-total_clicks}
take 20`,

  // 31: MySQL let CTE + case [...] + partitioned expanding window SUM
  `prql target:sql.mysql

let monthly_rev = (
  from ledger_entries
  filter entry_type == 'credit'
  group {account_id, period_month} (
    aggregate {
      credit_sum = sum amount,
      entry_cnt = count this,
    }
  )
)

from monthly_rev
select {
  account_id,
  period_month,
  credit_sum,
  entry_cnt,
  tier_tag = case [
    credit_sum >= 10000 => 'gold',
    true => 'standard',
  ],
}
group {account_id} (
  sort {+period_month}
  window expanding:true (
    derive {
      ytd_credit = sum credit_sum,
    }
  )
)`,

  // 32: DuckDB DATE_TRUNC, strftime, datediff, INTERVAL, REGEXP_MATCHES, LENGTH, TRUNC (//)
  `prql target:sql.duckdb

from clickstream
filter event_ts >= @2026-01-01 && (page_url ~= '^/docs/')
select {
  event_id,
  day_bucket = (event_ts | date.trunc 'day'),
  day_str = (event_ts | date.to_text '%Y-%m-%d'),
  session_days = (date.diff day first_seen event_ts),
  expire_at = event_ts + 14days,
  url_len = (page_url | text.length),
  minute_slot = duration_sec // 60,
}
sort {+event_id}
take 50`,

  // 33: DuckDB INNER JOIN + native SELECT DISTINCT ON (latest price per product)
  `prql target:sql.duckdb

from p = products
join side:inner ph = price_history (p.product_id == ph.product_id)
filter p.active == true
select {p.product_id, p.sku, ph.unit_price, ph.effective_at}
group {p.product_id} (
  sort {-ph.effective_at}
  take 1
)`,

  // 34: DuckDB let CTE + partitioned expanding window (sum, row_number, lag 1)
  `prql target:sql.duckdb

let daily_totals = (
  from orders
  filter status == 'paid'
  group {country, order_day} (
    aggregate {
      daily_rev = sum amount,
      order_cnt = count this,
    }
  )
)

from daily_totals
select {country, order_day, daily_rev, order_cnt}
group {country} (
  sort {+order_day}
  window expanding:true (
    derive {
      cum_rev = sum daily_rev,
      day_seq = row_number this,
      prev_rev = lag 1 daily_rev,
    }
  )
)`,

  // 35: DuckDB SELECT DISTINCT in named CTE + user-defined function + outer sort/take
  `prql target:sql.duckdb

let gross_margin = price cost -> price - cost

let distinct_products = (
  from products
  filter active == true && unit_cost > 0
  select {country, category, sku, list_price, unit_cost}
  group {country, category, sku, list_price, unit_cost} (take 1)
)

from distinct_products
select {
  country,
  category,
  sku,
  margin = (gross_margin list_price unit_cost),
}
sort {+country, +category, +sku}
take 100`,
];

const payload = Buffer.from(QUERIES.join("\0"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(
  `wrote ${outPath}: ${payload.length} bytes (${QUERIES.length} PRQL queries across postgres/sqlite/mysql/duckdb)`
);
