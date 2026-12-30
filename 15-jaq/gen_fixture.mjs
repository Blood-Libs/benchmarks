#!/usr/bin/env node
// Deterministic fixture generator for 15-jaq (Blood jaq vs Rust 01mf02/jaq).
// Produces _bench/15-jaq/fixture.bin:
//   <compact JSON document (200 nested orders, exact integers, UTF-8 names)>
//   \0
//   <10 varied jq filters, \n-separated>

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

const rng = makeRng(0x4a415131); // "JAQ1"
const pick = (arr) => arr[rng() % arr.length];

const customers = [
  { name: 'Alice Silva', country: 'BR' },
  { name: 'João Costa', country: 'BR' },
  { name: 'Sofía López', country: 'ES' },
  { name: 'Lukas Müller', country: 'DE' },
  { name: 'Renée Moreau', country: 'FR' },
  { name: 'Kenji Sato', country: 'JP' },
  { name: 'Priya Nair', country: 'IN' },
  { name: 'David Chen', country: 'US' },
  { name: 'Maya Brooks', country: 'US' },
  { name: 'André Pereira', country: 'BR' },
  { name: 'Clara Weber', country: 'DE' },
  { name: 'Elena García', country: 'ES' },
];

const cityCodes = ['NYC', 'SAO', 'BER', 'MAD', 'PAR', 'TYO', 'BLR', 'SFO'];
const tiers = ['vip', 'member', 'promo', 'standard'];
const statuses = ['paid', 'pending', 'shipped', 'refunded'];
const allTags = [
  'electronics',
  'featured',
  'q4',
  'gift',
  'fragile',
  'bulk',
  'eco',
  'clearance',
  'prime',
  'bundle',
];
const categories = [
  'audio',
  'compute',
  'mobile',
  'storage',
  'network',
  'display',
  'wearable',
  'power',
];

const orders = [];
for (let i = 0; i < 200; i++) {
  const id = 1001 + i;
  const numStr = String(i + 1).padStart(3, '0');
  const code = `ORD-${numStr}-${pick(cityCodes)}`;
  const cust = pick(customers);
  const tier = pick(tiers);
  const status = pick(statuses);
  const priority = (rng() % 5) + 1;
  const express = (rng() % 3) === 0;
  const shipping_cents = ((rng() % 57) + 8) * 50; // 400..3200

  const tagCount = 2 + (rng() % 2); // 2 or 3 distinct tags
  const tags = [];
  let tagStart = rng() % allTags.length;
  for (let t = 0; t < tagCount; t++) {
    tags.push(allTags[(tagStart + t * 3) % allTags.length]);
  }

  const itemCount = 2 + (rng() % 3); // 2..4 items
  const items = [];
  for (let j = 0; j < itemCount; j++) {
    const skuNum = 1000 + i * 10 + j;
    const category = categories[(rng() + j) % categories.length];
    const unit_cents = ((rng() % 490) + 10) * 100 - 10; // 990..49990
    const qty = (rng() % 6) + 1;
    items.push({
      sku: `SKU-${skuNum}`,
      category,
      unit_cents,
      qty,
    });
  }

  orders.push({
    id,
    code,
    customer: {
      name: cust.name,
      tier,
      country: cust.country,
    },
    status,
    priority,
    express,
    shipping_cents,
    tags,
    items,
  });
}

const doc = {
  store: 'nerd-market',
  region: 'us-east',
  currency: 'USD',
  tax_bps: 825,
  discounts: {
    vip: 15,
    member: 10,
    promo: 5,
    standard: 0,
  },
  orders,
};

const filters = [
  // 1. Filter + map + add + integer arithmetic
  '.orders | map(select(.status == "paid" and .express) | {id: .id, code: .code, sub: ([.items[] | .unit_cents * .qty] | add)}) | map(select(.sub >= 15000))',
  // 2. Multi-key sort_by with unique tie-breaker + slicing
  '.orders | sort_by([.priority, .shipping_cents, .id]) | .[:25] | map({id: .id, code: .code, prio: .priority, ship: .shipping_cents})',
  // 3. group_by + map + add + length
  '.orders | group_by(.status) | map({status: .[0].status, count: length, ship_sum: (map(.shipping_cents) | add)})',
  // 4. group_by nested field + reduce aggregations
  '.orders | group_by(.customer.country) | map({country: .[0].customer.country, orders: length, total_qty: (reduce .[].items[] as $it (0; . + $it.qty)), gross: (reduce .[].items[] as $it (0; . + ($it.unit_cents * $it.qty)))})',
  // 5. unique + array flattening + length
  '{tags: ([.orders[].tags[]] | unique), categories: ([.orders[].items[].category] | unique), tag_total: ([.orders[].tags[]] | length)}',
  // 6. keys + to_entries + from_entries + ascii_upcase
  '{root_keys: keys, order_keys: (.orders[0] | keys), promo_table: (.discounts | to_entries | map({key: (.key | ascii_upcase), value: (.value * 2 + 1)}) | from_entries)}',
  // 7. reduce building dynamic frequency map + canonical key sort via to_entries/from_entries
  '(reduce .orders[].items[] as $it ({}; .[$it.category] = ((.[$it.category] // 0) + $it.qty))) | to_entries | sort_by(.key) | from_entries',
  // 8. In-place |= updates (top-level and selective nested path)
  '.tax_bps |= (. + 75) | (.orders[] | select(.express) | .shipping_cents) |= (. + 250) | {tax_bps: .tax_bps, ship_total: ([.orders[].shipping_cents] | add), express_count: ([.orders[] | select(.express)] | length)}',
  // 9. String ops: startswith, split, join, ascii_downcase, ltrimstr, utf8bytelength
  '.orders | map(select(.code | startswith("ORD-0")) | {norm: (.code | split("-") | join("/") | ascii_downcase), sku_num: (.items[0].sku | ltrimstr("SKU-")), name_bytes: (.customer.name | utf8bytelength)})',
  // 10. Multi-output stream + modulo + all + max_by + tostring
  '.orders[] | select((.id % 5) == 0 and (.items | all(.qty >= 1))) | {id: .id, tier: .customer.tier, top_sku: (.items | max_by([.unit_cents, .sku]) | .sku), items_n: (.items | length), label: (.code + ":" + (.priority | tostring))}',
];

const jsonBytes = Buffer.from(JSON.stringify(doc), 'utf8');
const filterBytes = Buffer.from(filters.join('\n'), 'utf8');
const payload = Buffer.concat([jsonBytes, Buffer.from([0]), filterBytes]);

const outPath = join(DIR, 'fixture.bin');
writeFileSync(outPath, payload);
console.log(
  `wrote ${outPath}: ${payload.length} bytes (json=${jsonBytes.length}, filters=${filters.length}, orders=${orders.length})`
);
